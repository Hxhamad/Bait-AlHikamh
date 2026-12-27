"""Stage 1: Language-agnostic image validation & OpenCV preprocessing.

Applies:
1. Magic-byte, pixel-bomb (MAX_IMAGE_PIXELS=35M), and max-dimension (MAX_DIM=8000)
   header validation via Pillow before decoding (also runs when preprocess=false).
2. EXIF-aware grayscale decoding.
3. Outer dark margin / binding gutter trimming (conservative, max 10% per side).
4. Lanczos-4 upscaling toward 300-DPI-equivalent width, capped at <= 4000px per axis.
5. Adaptive-threshold coarse-to-fine projection deskew on dilated text-line bars
   across [-12, +12] degrees with median paper-tone border fill.
6. On-demand (need_binary=True) Sauvola binarization (window=31, k=0.16, R=128)
   and vectorized connected-component despeckling (area <= 1 px only).
"""

from __future__ import annotations

import io
import os
import time
import warnings

import cv2
import numpy as np
from PIL import Image, ImageOps

MAX_IMAGE_PIXELS = 35_000_000
MAX_DIM = 8000
MAX_UPSCALE_DIM = 4000
ALLOWED_PIL_FORMATS = {"JPEG", "PNG", "WEBP", "TIFF", "GIF", "BMP", "JPEG2000"}

Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS


def _env_int(name: str, default: int, lo: int, hi: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        val = int(raw)
    except ValueError:
        return default
    return max(lo, min(hi, val))


def _has_valid_magic_bytes(raw: bytes) -> bool:
    if len(raw) < 12:
        return False
    if raw.startswith(b"\xff\xd8\xff"):
        return True  # JPEG
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return True  # PNG
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return True  # GIF
    if raw.startswith(b"BM"):
        return True  # BMP
    if raw.startswith((b"II*\x00", b"MM\x00*")):
        return True  # TIFF
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return True  # WebP
    if raw.startswith(b"\x00\x00\x00\x0cjP  \r\n\x87\n") or raw.startswith(b"\xff\x4f\xff\x51"):
        return True  # JPEG 2000 / codestream
    return False


def validate_image_bytes(raw: bytes) -> tuple[int, int, str]:
    """Validate image magic bytes, format, dimensions, and pixel count without full decode."""
    if not isinstance(raw, (bytes, bytearray)) or not raw:
        raise ValueError("Image bytes are empty or invalid")
    data = bytes(raw)
    if not _has_valid_magic_bytes(data):
        raise ValueError("Unsupported or invalid image format")

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as im:
                fmt = (im.format or "").upper()
                if fmt not in ALLOWED_PIL_FORMATS:
                    raise ValueError("Unsupported image format")
                width, height = im.size
    except Image.DecompressionBombError as exc:
        raise ValueError("Image exceeds maximum allowed pixel count") from exc
    except Image.DecompressionBombWarning as exc:
        raise ValueError("Image exceeds maximum allowed pixel count") from exc
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("Failed to inspect image header") from exc

    if width <= 0 or height <= 0:
        raise ValueError("Invalid image dimensions")
    if width > MAX_DIM or height > MAX_DIM:
        raise ValueError(f"Image dimension exceeds maximum allowed ({MAX_DIM}px)")
    if width * height > MAX_IMAGE_PIXELS:
        raise ValueError(f"Image pixel count exceeds maximum allowed ({MAX_IMAGE_PIXELS})")
    return int(width), int(height), fmt


def decode_grayscale_image(image_bytes: bytes) -> np.ndarray:
    """Validate header, apply EXIF orientation safely, and decode to uint8 grayscale."""
    validate_image_bytes(image_bytes)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(image_bytes)) as im:
                try:
                    im = ImageOps.exif_transpose(im)
                except Exception:
                    pass
                gray_pil = im.convert("L")
                gray = np.asarray(gray_pil, dtype=np.uint8).copy()
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise ValueError("Image exceeds maximum allowed pixel count") from exc
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("Failed to decode image bytes") from exc

    if gray.size == 0 or gray.ndim != 2:
        raise ValueError("Decoded image is empty")
    return gray


def _trim_dark_margins(gray: np.ndarray, max_frac: float = 0.10, dark_thresh: float = 48.0) -> np.ndarray:
    h, w = gray.shape[:2]
    max_y = int(h * max_frac)
    max_x = int(w * max_frac)

    top = 0
    while top < max_y and float(np.mean(gray[top, :])) < dark_thresh:
        top += 1
    bottom = h
    while (h - bottom) < max_y and bottom > top + 64 and float(np.mean(gray[bottom - 1, :])) < dark_thresh:
        bottom -= 1
    left = 0
    while left < max_x and float(np.mean(gray[top:bottom, left])) < dark_thresh:
        left += 1
    right = w
    while (w - right) < max_x and right > left + 64 and float(np.mean(gray[top:bottom, right - 1])) < dark_thresh:
        right -= 1

    if bottom - top < h * 0.65 or right - left < w * 0.65:
        return gray
    return gray[top:bottom, left:right]


def _sauvola_binarize(gray: np.ndarray, window: int = 31, k: float = 0.16, r: float = 128.0) -> np.ndarray:
    if window % 2 == 0:
        window += 1
    gray_f = gray.astype(np.float32)
    # Fast box-filter local mean & variance (equivalent to integral-image Sauvola)
    mean = cv2.boxFilter(gray_f, ddepth=-1, ksize=(window, window), normalize=True, borderType=cv2.BORDER_REPLICATE)
    mean_sq = cv2.boxFilter(gray_f * gray_f, ddepth=-1, ksize=(window, window), normalize=True, borderType=cv2.BORDER_REPLICATE)
    variance = np.maximum(mean_sq - mean * mean, 0.0)
    std = np.sqrt(variance)
    thresh = mean * (1.0 + k * ((std / r) - 1.0))
    return np.where(gray_f > thresh, 255, 0).astype(np.uint8)


def _despeckle_tiny_blobs(binary: np.ndarray, max_area: int = 1) -> np.ndarray:
    inv = (binary == 0).astype(np.uint8)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(inv, connectivity=8)
    out = binary.copy()
    if num_labels <= 1:
        return out
    rm = stats[:, cv2.CC_STAT_AREA] <= max_area
    rm[0] = False
    out[rm[labels]] = 255
    return out


def binarize_for_tesseract(gray: np.ndarray) -> np.ndarray:
    """Apply tuned Sauvola binarization (k=0.16) and conservative despeckling (max_area=1)."""
    binary = _sauvola_binarize(gray, window=31, k=0.16, r=128.0)
    return _despeckle_tiny_blobs(binary, max_area=1)


def _estimate_skew_angle(gray: np.ndarray) -> float:
    h, w = gray.shape[:2]
    scale = min(1.0, 700.0 / max(w, 1))
    small = cv2.resize(gray, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)

    # Adaptive Gaussian threshold handles uneven illumination and dark binding gutters
    bw = cv2.adaptiveThreshold(
        small,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        31,
        15,
    )
    # Dilate horizontally to join characters into text-line bars
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (25, 3))
    lines = cv2.dilate(bw, kernel, iterations=1)
    if cv2.countNonZero(lines) < 200:
        return 0.0

    sh, sw = lines.shape[:2]
    center = (sw * 0.5, sh * 0.5)

    def _score_angle(angle: float) -> float:
        mat = cv2.getRotationMatrix2D(center, angle, 1.0)
        rot = cv2.warpAffine(lines, mat, (sw, sh), flags=cv2.INTER_NEAREST, borderValue=0)
        proj = np.sum(rot > 0, axis=1).astype(np.float64)
        return float(np.var(proj))

    fast_deskew = os.environ.get("OCR_FAST_DESKEW", "").strip() == "1"
    coarse_step = 3 if fast_deskew else 2
    fine_half = 1.5 if fast_deskew else 2.0
    step = 0.5 if fast_deskew else 0.25

    # Coarse-to-fine search over [-12, +12] degrees rotating the dilated line bars
    best_angle = 0.0
    best_score = -1.0
    for angle in range(-12, 13, coarse_step):
        score = _score_angle(float(angle))
        if score > best_score:
            best_score = score
            best_angle = float(angle)

    fine_start = max(-12.0, best_angle - fine_half)
    fine_end = min(12.0, best_angle + fine_half)
    cur = fine_start
    while cur <= fine_end + 1e-9:
        score = _score_angle(cur)
        if score > best_score:
            best_score = score
            best_angle = cur
        cur += step

    return float(max(-12.0, min(12.0, best_angle)))


def preprocess_page_image(
    image_bytes: bytes,
    target_min_width: int | None = None,
    need_binary: bool = False,
) -> dict:
    t0 = time.perf_counter()
    gray = decode_grayscale_image(image_bytes)
    gray = _trim_dark_margins(gray)

    effective_min_width = (
        _env_int("OCR_TARGET_MIN_WIDTH", 1600, 600, 2400)
        if target_min_width is None
        else int(target_min_width)
    )
    max_ocr_w = _env_int("OCR_MAX_OCR_WIDTH", MAX_UPSCALE_DIM, 800, MAX_UPSCALE_DIM)
    max_ocr_h = _env_int("OCR_MAX_OCR_HEIGHT", MAX_UPSCALE_DIM, 800, MAX_UPSCALE_DIM)

    h, w = gray.shape[:2]
    # Downscale oversized scans before upscaling, deskew, or Sauvola to keep CPU & RAM bounded
    if w > 0 and h > 0 and (w > max_ocr_w or h > max_ocr_h):
        down_scale = min(float(max_ocr_w) / float(w), float(max_ocr_h) / float(h))
        new_w = max(1, int(round(w * down_scale)))
        new_h = max(1, int(round(h * down_scale)))
        gray = cv2.resize(gray, (new_w, new_h), interpolation=cv2.INTER_AREA)
        h, w = gray.shape[:2]

    cap_w = min(MAX_UPSCALE_DIM, max_ocr_w)
    cap_h = min(MAX_UPSCALE_DIM, max_ocr_h)
    if w < effective_min_width and w > 0 and h > 0:
        # Cap narrow-tall upscaling so neither axis exceeds configured limits
        scale = min(
            2.5,
            float(effective_min_width) / float(w),
            float(cap_w) / float(w),
            float(cap_h) / float(h),
        )
        if scale > 1.01:
            new_w = max(1, min(cap_w, int(round(w * scale))))
            new_h = max(1, min(cap_h, int(round(h * scale))))
            gray = cv2.resize(gray, (new_w, new_h), interpolation=cv2.INTER_LANCZOS4)

    angle = _estimate_skew_angle(gray)
    if abs(angle) >= 0.4:
        gh, gw = gray.shape[:2]
        paper_tone = int(np.median(gray))
        mat = cv2.getRotationMatrix2D((gw * 0.5, gh * 0.5), angle, 1.0)
        gray = cv2.warpAffine(
            gray,
            mat,
            (gw, gh),
            flags=cv2.INTER_CUBIC,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=paper_tone,
        )

    if need_binary:
        binary = binarize_for_tesseract(gray)
        is_binary = True
    else:
        binary = gray
        is_binary = False

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "gray": gray,
        "binary": binary,
        "is_binary": is_binary,
        "deskew_deg": round(angle, 2),
        "width": int(gray.shape[1]),
        "height": int(gray.shape[0]),
        "ms": elapsed_ms,
    }
