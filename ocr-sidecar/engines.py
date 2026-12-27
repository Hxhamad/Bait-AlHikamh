"""Stage 2: Script-routed non-LLM / non-VLM OCR engine manager.

Routing:
- Arabic script (ar, fa, ur, ota, ps) -> Kraken + OpenITI .mlmodel
  (fallback: Tesseract -> RapidOCR ONNX)
- Latin script (en, fr, de, es, la, it, pt, nl, tr) -> Kraken latin_best.mlmodel (if present)
  -> Tesseract 5 LSTM (if installed) -> RapidOCR ONNX
- Other scripts -> RapidOCR ONNX -> Tesseract
"""

from __future__ import annotations

import os
import re
import shutil
import sys
import threading
import time
from pathlib import Path

import numpy as np
from PIL import Image

from preprocess import binarize_for_tesseract

PIPELINE_VERSION = "2"

# Cap OpenMP / BLAS / OpenCV thread pools to prevent CPU oversubscription under concurrency
_THREAD_CAP = max(1, int(os.environ.get("OCR_THREADS", "2") or "2"))
for _env_var in (
    "OMP_THREAD_LIMIT",
    "OMP_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
):
    os.environ.setdefault(_env_var, str(_THREAD_CAP))


def _get_tesseract_timeout_cap() -> int:
    try:
        val = int(os.environ.get("OCR_TESSERACT_TIMEOUT_S", "60") or "60")
    except ValueError:
        val = 60
    return max(5, min(80, val))
try:
    import cv2

    cv2.setNumThreads(_THREAD_CAP)
except Exception:
    pass

MODELS_DIR = Path(__file__).resolve().parent / "models"

ARABIC_LANGS = {"ar", "ara", "fa", "fas", "per", "ur", "urd", "ota", "ps", "pus"}
LATIN_LANGS = {
    "en", "eng", "fr", "fra", "fre", "de", "deu", "ger",
    "es", "spa", "la", "lat", "it", "ita", "pt", "por",
    "nl", "nld", "dut", "tr", "tur",
}

TESS_LANG_MAP = {
    "ar": "ara", "ara": "ara",
    "fa": "fas", "fas": "fas", "per": "fas",
    "ur": "urd", "urd": "urd",
    "ota": "ota",
    "ps": "pus", "pus": "pus",
    "en": "eng", "eng": "eng",
    "fr": "fra", "fra": "fra", "fre": "fra",
    "de": "deu", "deu": "deu", "ger": "deu",
    "es": "spa", "spa": "spa",
    "la": "lat", "lat": "lat",
    "it": "ita", "ita": "ita",
    "pt": "por", "por": "por",
    "nl": "nld", "nld": "nld", "dut": "nld",
    "tr": "tur", "tur": "tur",
    "ru": "rus", "rus": "rus",
    "el": "ell", "ell": "ell", "gre": "ell",
    "he": "heb", "heb": "heb",
}

_TOKEN_SPAN_RE = re.compile(r"\S+")


def normalize_lang_code(lang: str = "ar") -> str:
    return (lang or "ar").strip().lower().split("-")[0]


def resolve_script(lang: str = "ar", script: str = "auto") -> str:
    s = (script or "auto").strip().lower()
    if s in {"arabic", "latin", "other"}:
        return s
    norm = normalize_lang_code(lang)
    if norm in ARABIC_LANGS:
        return "arabic"
    if norm in LATIN_LANGS:
        return "latin"
    return "other"


class OcrEngineManager:
    def __init__(self) -> None:
        self.device = "cpu"
        self.kraken_available = False
        self.kraken_models: dict[str, object] = {}
        self.kraken_model_paths: dict[str, Path] = {}
        self.tesseract_available = False
        self.rapidocr_available = False
        self._rapidocr = None
        self._load_lock = threading.Lock()
        self._infer_locks = {
            "kraken": threading.Lock(),
            "tesseract": threading.Lock(),
            "rapidocr": threading.Lock(),
        }
        self._init_engines()

    def _init_engines(self) -> None:
        # 1. Kraken (with optional CUDA)
        try:
            import kraken  # type: ignore  # noqa: F401
            import torch  # type: ignore

            try:
                torch.set_num_threads(_THREAD_CAP)
            except Exception:
                pass
            self.device = "cuda:0" if torch.cuda.is_available() else "cpu"
            self.kraken_available = True
            for key, filename in [
                ("arabic", "arabic_best.mlmodel"),
                ("all_arabic", "all_arabic_scripts.mlmodel"),
                ("latin", "latin_best.mlmodel"),
            ]:
                p = MODELS_DIR / filename
                if p.is_file():
                    self.kraken_model_paths[key] = p
        except Exception:
            self.kraken_available = False

        # 2. Tesseract 5 binary
        if shutil.which("tesseract"):
            try:
                import pytesseract  # type: ignore  # noqa: F401

                self.tesseract_available = True
            except Exception:
                self.tesseract_available = False

        # 3. RapidOCR ONNX (non-LLM PP-OCRv4/v5)
        try:
            from rapidocr_onnxruntime import RapidOCR  # type: ignore

            self._rapidocr = RapidOCR()
            self.rapidocr_available = True
        except Exception:
            self.rapidocr_available = False

    def health(self) -> dict:
        return {
            "pipeline_version": PIPELINE_VERSION,
            "device": self.device,
            "engines": {
                "kraken": self.kraken_available,
                "tesseract": self.tesseract_available,
                "rapidocr": self.rapidocr_available,
            },
            "models": sorted(p.name for p in self.kraken_model_paths.values()),
        }

    def _pick_arabic_kraken_key(self, norm_lang: str) -> str:
        if norm_lang in {"fa", "fas", "per", "ur", "urd", "ota", "ps", "pus"} and "all_arabic" in self.kraken_model_paths:
            return "all_arabic"
        if "arabic" in self.kraken_model_paths:
            return "arabic"
        if "all_arabic" in self.kraken_model_paths:
            return "all_arabic"
        return ""

    def _candidate_plan(self, lang: str = "ar", script: str = "auto") -> tuple[str, list[tuple[str, str]]]:
        resolved_script = resolve_script(lang, script)
        norm_lang = normalize_lang_code(lang)
        plan: list[tuple[str, str]] = []

        if resolved_script == "arabic":
            model_key = self._pick_arabic_kraken_key(norm_lang)
            if self.kraken_available and model_key:
                plan.append(("kraken", model_key))
            if self.tesseract_available:
                plan.append(("tesseract", norm_lang or "ar"))
            if self.rapidocr_available:
                plan.append(("rapidocr", "ppocr"))
        elif resolved_script == "latin":
            if self.kraken_available and "latin" in self.kraken_model_paths:
                plan.append(("kraken", "latin"))
            if self.tesseract_available:
                plan.append(("tesseract", norm_lang or "en"))
            if self.rapidocr_available:
                plan.append(("rapidocr", "ppocr"))
        else:
            if self.rapidocr_available:
                plan.append(("rapidocr", "ppocr"))
            if self.tesseract_available:
                plan.append(("tesseract", norm_lang or "en"))

        return resolved_script, plan

    def needs_binary(self, lang: str = "ar", script: str = "auto") -> bool:
        """Return True only when the primary selected engine is Tesseract."""
        _, plan = self._candidate_plan(lang, script)
        return bool(plan) and plan[0][0] == "tesseract"

    def _get_kraken_model(self, model_key: str):
        model = self.kraken_models.get(model_key)
        if model is not None:
            return model
        with self._load_lock:
            model = self.kraken_models.get(model_key)
            if model is not None:
                return model
            path = self.kraken_model_paths.get(model_key)
            if not path:
                return None
            from kraken.lib import models as kmodels  # type: ignore

            model = kmodels.load_any(str(path), device=self.device)
            self.kraken_models[model_key] = model
            return model

    def _run_kraken(self, gray: np.ndarray, model_key: str) -> dict:
        from kraken import blla, rpred  # type: ignore

        model = self._get_kraken_model(model_key)
        if model is None:
            raise RuntimeError(f"Kraken model {model_key} not available")

        lines: list[str] = []
        all_char_confs: list[float] = []
        word_confs: list[float] = []

        with self._infer_locks["kraken"]:
            # blla neural segmenter operates on grayscale converted to RGB; rpred uses grayscale
            pil_rgb = Image.fromarray(gray).convert("RGB")
            seg = blla.segment(pil_rgb, device=self.device)
            rec_img = Image.fromarray(gray)
            for record in rpred.rpred(model, rec_img, seg):
                raw_pred = record.prediction or ""
                pred = raw_pred.strip()
                if not pred:
                    continue
                lines.append(pred)
                rc = [float(c) for c in (record.confidences or [])]
                all_char_confs.extend(rc)
                if rc and len(rc) == len(raw_pred):
                    for m in _TOKEN_SPAN_RE.finditer(raw_pred):
                        span = rc[m.start():m.end()]
                        word_confs.append(round(sum(span) / len(span), 4) if span else 0.0)
                else:
                    line_avg = round(sum(rc) / len(rc), 4) if rc else 0.0
                    for _tok in pred.split():
                        word_confs.append(line_avg)

        avg_conf = (
            float(sum(all_char_confs) / len(all_char_confs))
            if all_char_confs
            else (float(sum(word_confs) / len(word_confs)) if word_confs else 0.0)
        )
        return {
            "raw_text": "\n".join(lines),
            "avg_confidence": round(avg_conf, 4),
            "engine": "kraken",
            "model_name": self.kraken_model_paths[model_key].name,
            "word_confidences": word_confs,
        }

    def _run_tesseract(self, binary: np.ndarray, lang: str = "eng", timeout_s: int | None = None) -> dict:
        import pytesseract  # type: ignore

        norm = normalize_lang_code(lang)
        tlang = TESS_LANG_MAP.get(norm, "eng")
        pil_img = Image.fromarray(binary)
        raw_psm = os.environ.get("OCR_TESSERACT_PSM", "3").strip()
        psm = raw_psm if raw_psm in {"3", "4", "6", "11"} else "3"
        cfg = f"--oem 1 --psm {psm}"
        cap = _get_tesseract_timeout_cap()
        effective_timeout = cap if timeout_s is None else max(1, min(cap, int(timeout_s)))

        with self._infer_locks["tesseract"]:
            data = pytesseract.image_to_data(
                pil_img,
                lang=tlang,
                config=cfg,
                output_type=pytesseract.Output.DICT,
                timeout=effective_timeout,
            )

        lines_map: dict[tuple[int, int, int], list[str]] = {}
        word_confs: list[float] = []
        for i, txt in enumerate(data.get("text", [])):
            t = str(txt or "").strip()
            if not t:
                continue
            key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
            lines_map.setdefault(key, []).append(t)
            c = float(data["conf"][i])
            word_confs.append(round(max(0.0, c / 100.0) if c >= 0 else 0.0, 4))

        raw_text = "\n".join(" ".join(v) for v in lines_map.values())
        avg_conf = float(sum(word_confs) / len(word_confs)) if word_confs else 0.0
        return {
            "raw_text": raw_text,
            "avg_confidence": round(avg_conf, 4),
            "engine": "tesseract5",
            "model_name": f"{tlang}.traineddata",
            "word_confidences": word_confs,
        }

    def _run_rapidocr(self, gray: np.ndarray) -> dict:
        if self._rapidocr is None:
            raise RuntimeError("RapidOCR not available")

        with self._infer_locks["rapidocr"]:
            result, _ = self._rapidocr(gray)

        lines: list[str] = []
        confs: list[float] = []
        word_confs: list[float] = []
        if result:
            for item in result:
                txt = str(item[1] or "").strip()
                score = float(item[2]) if len(item) > 2 else 0.0
                if txt:
                    lines.append(txt)
                    confs.append(score)
                    rounded = round(score, 4)
                    for _tok in txt.split():
                        word_confs.append(rounded)

        avg_conf = float(sum(confs) / len(confs)) if confs else 0.0
        return {
            "raw_text": "\n".join(lines),
            "avg_confidence": round(avg_conf, 4),
            "engine": "rapidocr_onnx",
            "model_name": "ppocr_onnx",
            "word_confidences": word_confs,
        }

    def route_and_recognize(
        self,
        preprocessed: dict,
        lang: str = "ar",
        script: str = "auto",
        deadline_s: float | None = None,
    ) -> dict:
        t0 = time.monotonic()
        if deadline_s is None:
            deadline_s = float(os.environ.get("OCR_DEADLINE_S", "75") or "75")
        deadline_at = t0 + max(1.0, deadline_s)
        tess_cap = _get_tesseract_timeout_cap()

        resolved_script, plan = self._candidate_plan(lang, script)
        if not plan:
            raise RuntimeError("No OCR engine available on sidecar")

        gray = preprocessed["gray"]
        binary = preprocessed.get("binary")
        is_binary = bool(preprocessed.get("is_binary", False))

        out = None
        last_err: Exception | None = None
        timed_out = False
        for engine_name, arg in plan:
            remaining = deadline_at - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("OCR deadline exceeded")
            try:
                if engine_name == "kraken":
                    out = self._run_kraken(gray, arg)
                elif engine_name == "tesseract":
                    if not is_binary or binary is None:
                        binary = binarize_for_tesseract(gray)
                        is_binary = True
                    out = self._run_tesseract(
                        binary,
                        lang=arg,
                        timeout_s=int(min(float(tess_cap), max(1.0, remaining))),
                    )
                elif engine_name == "rapidocr":
                    out = self._run_rapidocr(gray)
                if out is not None:
                    break
            except Exception as exc:
                last_err = exc
                if isinstance(exc, TimeoutError) or "timeout" in str(exc).lower():
                    timed_out = True
                print(
                    f"[ocr-sidecar] engine={engine_name} failed ({type(exc).__name__}: {exc}), trying fallback",
                    file=sys.stderr,
                    flush=True,
                )

        if out is None:
            if last_err is not None:
                if timed_out:
                    raise TimeoutError(f"OCR engine timed out: {last_err}") from last_err
                raise RuntimeError(f"All OCR engines failed: {last_err}") from last_err
            raise RuntimeError("No OCR engine available on sidecar")

        if time.monotonic() > deadline_at:
            raise TimeoutError("OCR deadline exceeded")

        out["script"] = resolved_script
        out["ocr_ms"] = int((time.monotonic() - t0) * 1000)
        return out
