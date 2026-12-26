"""Local HTTP sidecar for non-LLM / non-VLM script-routed OCR.

Endpoints:
- GET  /health -> engine, model & pipeline status
- POST /ocr    -> { imageBase64, lang?, script?, preprocess?, postprocess? }
"""

from __future__ import annotations

import base64
import hmac
import json
import os
import signal
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from engines import PIPELINE_VERSION, OcrEngineManager
from postprocess import postprocess_ocr_text
from preprocess import decode_grayscale_image, preprocess_page_image

MAX_BODY_BYTES = 10 * 1024 * 1024
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
MAX_CONCURRENT = max(1, int(os.environ.get("OCR_MAX_CONCURRENT", "2") or "2"))
QUEUE_TIMEOUT_S = max(0.1, float(os.environ.get("OCR_QUEUE_TIMEOUT_S", "2.0") or "2.0"))

ENGINE_MGR = OcrEngineManager()
INFER_SEMAPHORE = threading.BoundedSemaphore(MAX_CONCURRENT)


def _extract_host_name(host_header: str) -> str:
    raw = (host_header or "").strip().lower()
    if not raw:
        return ""
    if raw.startswith("["):
        end = raw.find("]")
        if end == -1:
            return ""
        return raw[1:end]
    return raw.rsplit(":", 1)[0]


def _is_host_allowed(host_header: str) -> bool:
    if os.environ.get("OCR_ALLOW_REMOTE_HOST", "").strip() == "1":
        return True
    return _extract_host_name(host_header) in LOOPBACK_HOSTS


def _is_authorized(auth_header: str) -> bool:
    expected = os.environ.get("OCR_SIDECAR_TOKEN", "").strip()
    if not expected:
        return True
    raw = (auth_header or "").strip()
    if not raw.lower().startswith("bearer "):
        return False
    provided = raw[7:].strip()
    if not provided:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


class OcrHandler(BaseHTTPRequestHandler):
    server_version = f"BaitAlHikamhOCR/{PIPELINE_VERSION}"
    timeout = 15

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        print(f"[ocr-sidecar] {self.address_string()} {format % args}", flush=True)

    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            pass

    def _check_guards(self) -> bool:
        if not _is_host_allowed(self.headers.get("Host", "")):
            self._send_json(403, {"error": "Forbidden host"})
            return False
        if not _is_authorized(self.headers.get("Authorization", "")):
            self._send_json(401, {"error": "Unauthorized"})
            return False
        return True

    def do_GET(self) -> None:  # noqa: N802
        if not self._check_guards():
            return
        if self.path.split("?")[0] == "/health":
            self._send_json(200, {"ok": True, "pipeline_version": PIPELINE_VERSION, **ENGINE_MGR.health()})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:  # noqa: N802
        if not self._check_guards():
            return
        if self.path.split("?")[0] != "/ocr":
            self._send_json(404, {"error": "Not found"})
            return

        content_type = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            self._send_json(415, {"error": "Content-Type must be application/json"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid Content-Length"})
            return
        if length <= 0 or length > MAX_BODY_BYTES:
            self._send_json(413 if length > MAX_BODY_BYTES else 400, {"error": "Body size out of range"})
            return

        try:
            raw_body = self.rfile.read(length)
        except (TimeoutError, OSError):
            self._send_json(408, {"error": "Request body read timed out"})
            return
        if len(raw_body) != length:
            self._send_json(400, {"error": "Incomplete request body"})
            return

        try:
            body = json.loads(raw_body.decode("utf-8"))
        except Exception:
            self._send_json(400, {"error": "Invalid JSON body"})
            return
        if not isinstance(body, dict):
            self._send_json(400, {"error": "JSON body must be an object"})
            return

        b64 = str(body.get("imageBase64") or "").strip()
        if not b64:
            self._send_json(400, {"error": "imageBase64 is required"})
            return
        if "," in b64 and b64.startswith("data:"):
            b64 = b64.split(",", 1)[1]
        try:
            image_bytes = base64.b64decode(b64, validate=True)
        except Exception:
            self._send_json(400, {"error": "Invalid base64 image"})
            return

        lang = str(body.get("lang") or "ar").strip()[:12]
        script = str(body.get("script") or "auto").strip()[:16]
        do_pre = bool(body.get("preprocess", True))
        do_post = bool(body.get("postprocess", True))

        if not INFER_SEMAPHORE.acquire(timeout=QUEUE_TIMEOUT_S):
            self._send_json(503, {"error": "OCR sidecar busy, try again shortly"})
            return

        t0 = time.perf_counter()
        try:
            need_binary = ENGINE_MGR.needs_binary(lang=lang, script=script)
            if do_pre:
                pre = preprocess_page_image(image_bytes, need_binary=need_binary)
            else:
                # Always run magic-byte, header dimension, and pixel-bomb validation
                img = decode_grayscale_image(image_bytes)
                pre = {
                    "gray": img,
                    "binary": img,
                    "is_binary": False,
                    "deskew_deg": 0.0,
                    "width": int(img.shape[1]),
                    "height": int(img.shape[0]),
                    "ms": 0,
                }

            rec = ENGINE_MGR.route_and_recognize(pre, lang=lang, script=script)

            t_post = time.perf_counter()
            if do_post:
                post = postprocess_ocr_text(
                    rec["raw_text"],
                    script=rec["script"],
                    lang=lang,
                    word_confidences=rec.get("word_confidences"),
                )
            else:
                post = {"text": rec["raw_text"], "corrections_count": 0, "used_kenlm": False}
            post_ms = int((time.perf_counter() - t_post) * 1000)
            total_ms = int((time.perf_counter() - t0) * 1000)

            self._send_json(
                200,
                {
                    "pipelineVersion": PIPELINE_VERSION,
                    "text": post["text"],
                    "rawText": rec["raw_text"],
                    "engine": rec["engine"],
                    "modelName": rec["model_name"],
                    "script": rec["script"],
                    "avgConfidence": rec["avg_confidence"],
                    "correctionsCount": post["corrections_count"],
                    "usedKenlm": post["used_kenlm"],
                    "deskewDeg": pre["deskew_deg"],
                    "width": pre["width"],
                    "height": pre["height"],
                    "latencyMs": total_ms,
                    "timings": {
                        "preprocessMs": pre["ms"],
                        "ocrMs": rec["ocr_ms"],
                        "postprocessMs": post_ms,
                    },
                },
            )
        except ValueError as exc:
            print(f"[ocr-sidecar] validation error: {exc}", file=sys.stderr, flush=True)
            self._send_json(400, {"error": str(exc)})
        except TimeoutError:
            print("[ocr-sidecar] inference deadline exceeded", file=sys.stderr, flush=True)
            self._send_json(504, {"error": "OCR processing timed out"})
        except Exception:
            traceback.print_exc(file=sys.stderr)
            sys.stderr.flush()
            self._send_json(500, {"error": "Internal OCR processing error"})
        finally:
            INFER_SEMAPHORE.release()


def main() -> None:
    host = os.environ.get("OCR_HOST", "127.0.0.1").strip() or "127.0.0.1"
    port = int(os.environ.get("OCR_PORT", "8787"))
    server = ThreadingHTTPServer((host, port), OcrHandler)
    stop_started = threading.Event()

    def _handle_stop(signum, _frame) -> None:
        if stop_started.is_set():
            return
        stop_started.set()
        print(f"[ocr-sidecar] received signal {signum}, shutting down...", flush=True)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    print(f"[ocr-sidecar] listening on http://{host}:{port} | health={ENGINE_MGR.health()}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
