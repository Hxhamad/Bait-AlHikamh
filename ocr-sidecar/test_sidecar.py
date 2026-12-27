"""Unit tests for Bait Al-Hikamh OCR sidecar (security guards, preprocessing, postprocessing)."""

from __future__ import annotations

import base64
import http.client
import io
import json
import os
import struct
import sys
import threading
import unittest
import zlib
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image

SIDECAR_DIR = Path(__file__).resolve().parent
if str(SIDECAR_DIR) not in sys.path:
    sys.path.insert(0, str(SIDECAR_DIR))

import engines  # noqa: E402
import postprocess  # noqa: E402
import preprocess  # noqa: E402
import server as sidecar_server  # noqa: E402


def _make_png_bytes(width: int = 80, height: int = 60, color: int = 240) -> bytes:
    arr = np.full((height, width), color, dtype=np.uint8)
    arr[20:40, 10:70] = 20
    im = Image.fromarray(arr, mode="L")
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _make_png_ihdr_bomb(width: int, height: int) -> bytes:
    """Construct a tiny PNG whose IHDR header claims huge dimensions."""
    def _chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    idat = zlib.compress(b"\x00")
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")


class TestPreprocess(unittest.TestCase):
    def test_validate_accepts_valid_png(self) -> None:
        raw = _make_png_bytes(120, 90)
        w, h, fmt = preprocess.validate_image_bytes(raw)
        self.assertEqual((w, h, fmt), (120, 90, "PNG"))

    def test_validate_rejects_svg_and_garbage(self) -> None:
        with self.assertRaises(ValueError):
            preprocess.validate_image_bytes(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>")
        with self.assertRaises(ValueError):
            preprocess.validate_image_bytes(b"not an image at all")
        with self.assertRaises(ValueError):
            preprocess.validate_image_bytes(b"")

    def test_validate_rejects_pixel_bomb_and_oversized_dim(self) -> None:
        with self.assertRaises(ValueError):
            preprocess.validate_image_bytes(_make_png_ihdr_bomb(9000, 100))
        with self.assertRaises(ValueError):
            preprocess.validate_image_bytes(_make_png_ihdr_bomb(7000, 6000))  # 42M > 35M

    def test_vectorized_despeckle(self) -> None:
        img = np.full((30, 30), 255, dtype=np.uint8)
        img[5, 5] = 0  # 1px speck -> should be removed
        img[15:18, 15:18] = 0  # 9px stroke -> should survive
        cleaned = preprocess._despeckle_tiny_blobs(img, max_area=1)
        self.assertEqual(int(cleaned[5, 5]), 255)
        self.assertEqual(int(cleaned[16, 16]), 0)

    def test_need_binary_false_skips_sauvola(self) -> None:
        raw = _make_png_bytes(100, 80)
        res = preprocess.preprocess_page_image(raw, target_min_width=100, need_binary=False)
        self.assertFalse(res["is_binary"])
        self.assertIs(res["binary"], res["gray"])

        res_bin = preprocess.preprocess_page_image(raw, target_min_width=100, need_binary=True)
        self.assertTrue(res_bin["is_binary"])
        unique_vals = set(np.unique(res_bin["binary"]).tolist())
        self.assertTrue(unique_vals.issubset({0, 255}))

    def test_narrow_tall_upscale_capped_at_4000(self) -> None:
        raw = _make_png_bytes(100, 3000)
        res = preprocess.preprocess_page_image(raw, target_min_width=1600, need_binary=False)
        self.assertLessEqual(res["height"], 4000)
        self.assertLessEqual(res["width"], 4000)

    def test_downscales_oversized_scan_with_env_caps(self) -> None:
        raw = _make_png_bytes(2400, 3000)
        with mock.patch.dict(
            os.environ,
            {"OCR_MAX_OCR_WIDTH": "1400", "OCR_MAX_OCR_HEIGHT": "2200", "OCR_FAST_DESKEW": "1"},
            clear=False,
        ):
            res = preprocess.preprocess_page_image(raw, need_binary=False)
        self.assertLessEqual(res["width"], 1400)
        self.assertLessEqual(res["height"], 2200)


class TestEngines(unittest.TestCase):
    def test_omp_thread_limit_is_set(self) -> None:
        self.assertIn("OMP_THREAD_LIMIT", os.environ)
        self.assertTrue(os.environ["OMP_THREAD_LIMIT"].strip().isdigit())

    def test_tesseract_timeout_raises_timeout_error(self) -> None:
        mgr = object.__new__(engines.OcrEngineManager)
        mgr.tesseract_available = True
        mgr.kraken_available = False
        mgr.kraken_model_paths = {}
        mgr.rapidocr_available = False
        pre = {
            "gray": np.full((60, 80), 240, dtype=np.uint8),
            "binary": np.full((60, 80), 255, dtype=np.uint8),
            "is_binary": True,
        }
        with mock.patch.object(
            engines.OcrEngineManager,
            "_run_tesseract",
            side_effect=RuntimeError("Tesseract process timeout"),
        ):
            with self.assertRaises(TimeoutError):
                mgr.route_and_recognize(pre, lang="en", script="latin")


class TestPostprocess(unittest.TestCase):
    def test_no_arabic_corruption_without_kenlm(self) -> None:
        words = ["الخبر", "بيت", "فضل", "العمر", "قتل", "تعد", "عبر"]
        with mock.patch.object(postprocess, "_KENLM_AR", None):
            out = postprocess.postprocess_ocr_text(
                " ".join(words),
                script="arabic",
                lang="ar",
                word_confidences=[0.5] * len(words),
            )
        self.assertEqual(out["text"], " ".join(words))
        self.assertEqual(out["corrections_count"], 0)
        self.assertFalse(out["used_kenlm"])

    def test_preserves_arabic_harakat(self) -> None:
        sample = "كِتَابٌ مُهِمٌّ فِي الْعِلْمِ"
        with mock.patch.object(postprocess, "_KENLM_AR", None):
            out = postprocess.postprocess_ocr_text(sample, script="arabic", lang="ar")
        self.assertEqual(out["text"], sample)

    def test_split_al_merge_respects_confidence_and_alignment(self) -> None:
        lex = {"الكتاب"}
        # Low confidence: merges and stores min(c1, c2) without shifting following token conf
        pairs_low = [("ال", 0.6), ("كتاب", 0.8), ("العمر", 0.95)]
        merged, count = postprocess._merge_split_al(pairs_low, lex, conf_threshold=0.90)
        self.assertEqual(count, 1)
        self.assertEqual(merged, [("الكتاب", 0.6), ("العمر", 0.95)])

        # High confidence: does not merge
        pairs_high = [("ال", 0.95), ("كتاب", 0.92), ("العمر", 0.5)]
        merged2, count2 = postprocess._merge_split_al(pairs_high, lex, conf_threshold=0.90)
        self.assertEqual(count2, 0)
        self.assertEqual(merged2, pairs_high)

    def test_latin_preserves_all_caps_and_mixed_case(self) -> None:
        self.assertEqual(postprocess._apply_case_template("THE", "the"), "THE")
        self.assertEqual(postprocess._apply_case_template("Canon", "canon"), "Canon")
        self.assertEqual(postprocess._apply_case_template("LaTeX", "latex"), "LaTeX")
        self.assertEqual(postprocess._apply_case_template("RN", "m"), "M")

        # Without KenLM, Latin tokens (including ALL-CAPS / mixed-case) stay untouched
        sample = "THE RN LaTeX MacOS clisease"
        with mock.patch.object(postprocess, "_KENLM_EN", None):
            out = postprocess.postprocess_ocr_text(
                sample,
                script="latin",
                lang="en",
                word_confidences=[0.4] * 5,
            )
        self.assertEqual(out["text"], sample)
        self.assertEqual(out["corrections_count"], 0)

    def test_lexicon_hygiene(self) -> None:
        self.assertNotIn("أيضًا", postprocess.DEFAULT_AR_LEXICON)
        # Ensure AR_DOT_PAIRS is strictly symmetric and drops aggressive ا/ل/ك, م/ص swaps
        self.assertNotIn("ل", postprocess.AR_DOT_PAIRS.get("ا", set()))
        self.assertNotIn("ص", postprocess.AR_DOT_PAIRS.get("م", set()))
        for ch, alts in postprocess.AR_DOT_PAIRS.items():
            for alt in alts:
                self.assertIn(ch, postprocess.AR_DOT_PAIRS[alt])


class TestHttpServerGuards(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), sidecar_server.OcrHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=5)

    def _request(self, method: str, path: str, body: bytes | None = None, headers: dict[str, str] | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
        finally:
            conn.close()

    def test_health_includes_pipeline_version(self) -> None:
        with mock.patch.dict(os.environ, {"OCR_SIDECAR_TOKEN": ""}, clear=False):
            status, data = self._request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertTrue(data.get("ok"))
        self.assertEqual(data.get("pipeline_version"), "2")

    def test_host_header_guard(self) -> None:
        with mock.patch.dict(os.environ, {"OCR_ALLOW_REMOTE_HOST": "0", "OCR_SIDECAR_TOKEN": ""}, clear=False):
            status, data = self._request("GET", "/health", headers={"Host": "evil.example.com"})
        self.assertEqual(status, 403)
        self.assertIn("error", data)

    def test_bearer_token_auth_guard(self) -> None:
        with mock.patch.dict(os.environ, {"OCR_SIDECAR_TOKEN": "top-secret-token"}, clear=False):
            s_missing, _ = self._request("GET", "/health")
            s_wrong, _ = self._request("GET", "/health", headers={"Authorization": "Bearer wrong"})
            s_ok, data = self._request("GET", "/health", headers={"Authorization": "Bearer top-secret-token"})
        self.assertEqual(s_missing, 401)
        self.assertEqual(s_wrong, 401)
        self.assertEqual(s_ok, 200)
        self.assertTrue(data.get("ok"))

    def test_content_type_guard(self) -> None:
        with mock.patch.dict(os.environ, {"OCR_SIDECAR_TOKEN": ""}, clear=False):
            status, _ = self._request(
                "POST",
                "/ocr",
                body=b"{}",
                headers={"Content-Type": "text/plain"},
            )
        self.assertEqual(status, 415)

    def test_non_dict_json_rejected(self) -> None:
        with mock.patch.dict(os.environ, {"OCR_SIDECAR_TOKEN": ""}, clear=False):
            for payload in (b"[]", b'"hello"', b"123"):
                status, _ = self._request(
                    "POST",
                    "/ocr",
                    body=payload,
                    headers={"Content-Type": "application/json"},
                )
                self.assertEqual(status, 400)

    def test_preprocess_false_still_validates_image_bytes(self) -> None:
        svg_b64 = base64.b64encode(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>").decode("ascii")
        bomb_b64 = base64.b64encode(_make_png_ihdr_bomb(9000, 100)).decode("ascii")
        with mock.patch.dict(os.environ, {"OCR_SIDECAR_TOKEN": ""}, clear=False):
            for bad_b64 in (svg_b64, bomb_b64):
                body = json.dumps({"imageBase64": bad_b64, "preprocess": False}).encode("utf-8")
                status, data = self._request(
                    "POST",
                    "/ocr",
                    body=body,
                    headers={"Content-Type": "application/json"},
                )
                self.assertEqual(status, 400)
                self.assertIn("error", data)

    def test_busy_semaphore_returns_503(self) -> None:
        img_b64 = base64.b64encode(_make_png_bytes(40, 30)).decode("ascii")
        body = json.dumps({"imageBase64": img_b64}).encode("utf-8")
        # Acquire all slots to simulate saturated sidecar
        held = 0
        while sidecar_server.INFER_SEMAPHORE.acquire(blocking=False):
            held += 1
        try:
            with (
                mock.patch.dict(os.environ, {"OCR_SIDECAR_TOKEN": ""}, clear=False),
                mock.patch.object(sidecar_server, "QUEUE_TIMEOUT_S", 0.05),
            ):
                status, data = self._request(
                    "POST",
                    "/ocr",
                    body=body,
                    headers={"Content-Type": "application/json"},
                )
            self.assertEqual(status, 503)
            self.assertIn("busy", data.get("error", "").lower())
        finally:
            for _ in range(held):
                sidecar_server.INFER_SEMAPHORE.release()


if __name__ == "__main__":
    unittest.main(verbosity=2)
