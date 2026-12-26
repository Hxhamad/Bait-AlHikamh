# Bait Al-Hikamh Non-LLM OCR Sidecar

Script-routed classical/neural OCR pipeline with zero LLMs and zero VLMs:

1. **Stage 1 (`preprocess.py`):** Magic-byte & pixel-bomb header validation (`MAX_IMAGE_PIXELS=35M`, `MAX_DIM=8000`), EXIF transpose, outer dark margin trim, Lanczos-4 upscaling (capped at `<= 4000px`), adaptive-threshold coarse-to-fine deskew (`[-12, +12]` deg) with median paper-tone fill, and on-demand Sauvola binarization (`k=0.16`) + vectorized despeckling (`max_area=1`) when Tesseract needs binary input.
2. **Stage 2 (`engines.py`):**
   - **Arabic script (`ar`, `fa`, `ur`, `ota`, `ps`)** -> **Kraken** + OpenITI `arabic_best.mlmodel` (fallback: Tesseract -> RapidOCR ONNX).
   - **Latin script (`en`, `fr`, `de`, `es`, `la`, `it`, `pt`, `nl`)** -> **Kraken** (`latin_best.mlmodel`, if installed) -> **Tesseract 5 LSTM** -> **RapidOCR ONNX**.
   - **Other scripts** -> **RapidOCR ONNX** -> **Tesseract**.
3. **Stage 3 (`postprocess.py`):** Arabic presentation-form normalization, bidi/tatweel cleanup, confidence-aware split `ال` repair, and conservative KenLM-gated dot/confusion correction (never blindly mutates valid words when KenLM is absent). Latin replacements are similarly confidence- and KenLM-gated while preserving ALL-CAPS and mixed-case tokens.

## Recommended Setup (WSL2 Ubuntu on Windows)

```bash
# Optional: install Tesseract 5 and language packs for fallback & Latin scripts
sudo apt-get update && sudo apt-get install -y \
  tesseract-ocr tesseract-ocr-ara tesseract-ocr-eng \
  tesseract-ocr-fra tesseract-ocr-deu tesseract-ocr-spa tesseract-ocr-lat

uv venv --python 3.12 ~/.bait-ocr-venv
uv pip install --python ~/.bait-ocr-venv/bin/python -r requirements.txt kraken
~/.bait-ocr-venv/bin/python download_models.py
# Optional: also download all_arabic_scripts / latin_best models if available
# ~/.bait-ocr-venv/bin/python download_models.py --all

OCR_HOST=127.0.0.1 OCR_PORT=8787 ~/.bait-ocr-venv/bin/python server.py
```

### Windows PowerShell Launcher

Use `start-sidecar.ps1` to launch the WSL2 sidecar bound to loopback (`127.0.0.1:8787`). If `$env:OCR_SIDECAR_TOKEN` is set in your PowerShell session, it is forwarded securely via `WSLENV`:

```powershell
# Optional shared secret (recommended on shared machines)
$env:OCR_SIDECAR_TOKEN="your-random-secret"
.\ocr-sidecar\start-sidecar.ps1
```

Then start Bait Al-Hikamh with:
```powershell
$env:OCR_SIDECAR_URL="http://127.0.0.1:8787"
node server.mjs
```

## Security & Tuning Environment Variables

- `OCR_HOST`: Bind address (default: `127.0.0.1`). Keep bound to loopback; do not expose to `0.0.0.0`.
- `OCR_PORT`: Listening port (default: `8787`).
- `OCR_SIDECAR_TOKEN`: Optional bearer token required on `/health` and `/ocr` (verified with constant-time comparison). Set the same value in both the sidecar and the Node.js server.
- `OCR_ALLOW_REMOTE_HOST`: Set to `1` only if you intentionally run behind a trusted reverse proxy with non-loopback `Host` headers (default: off; loopback only).
- `OCR_MAX_CONCURRENT`: Bounded concurrent OCR inference slots (default: `2`; returns `503` when busy).
- `OCR_DEADLINE_S`: Per-request deadline enforced between pipeline stages (default: `75`).
- `OCR_THREADS`: Thread cap for OpenMP/BLAS/OpenCV/PyTorch (default: `2`).
- `OCR_KENLM_AR_PATH` / `OCR_KENLM_EN_PATH`: Optional KenLM n-gram model paths to enable statistical confusion correction.

## CUDA PyTorch Notes (Optional GPU Acceleration)

The default `pip`/`uv` install uses CPU PyTorch on WSL2. To enable NVIDIA GPU acceleration inside WSL2 (requires the Windows NVIDIA driver with WSL2 CUDA support):

```bash
uv pip install --python ~/.bait-ocr-venv/bin/python --reinstall \
  torch --index-url https://download.pytorch.org/whl/cu124
```

Verify `/health` reports `"device": "cuda:0"`.

## Tests

```bash
~/.bait-ocr-venv/bin/python -m unittest /mnt/c/Users/Hamad/Bait-AlHikamh/ocr-sidecar/test_sidecar.py
```
