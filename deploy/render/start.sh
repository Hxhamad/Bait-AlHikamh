#!/usr/bin/env bash
set -euo pipefail

# Lightweight Render Free (512 MB RAM) entrypoint:
# runs loopback-only OpenCV + Tesseract 5 OCR sidecar (127.0.0.1:8787)
# and Bait-AlHikamh Node.js server (0.0.0.0:${PORT}) in one container.

export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-10000}"
export TRUST_PROXY="${TRUST_PROXY:-true}"
export TRUST_PROXY_HOPS="${TRUST_PROXY_HOPS:-1}"

export LLM_PROVIDER="${LLM_PROVIDER:-meta}"
export LLM_MODEL="${LLM_MODEL:-muse-ember-1.1}"
export LLM_BASE_URL="${LLM_BASE_URL:-https://api.meta.ai/v1}"

export DAILY_HYBRID_LIMIT="${DAILY_HYBRID_LIMIT:-100}"
export DAILY_TRANSLATE_LIMIT="${DAILY_TRANSLATE_LIMIT:-150}"
export AUTO_OCR_MAX_PAGES="${AUTO_OCR_MAX_PAGES:-1}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=220}"

# Internal loopback-only OCR sidecar authenticated with a per-container random Bearer token
export OCR_HOST="127.0.0.1"
export OCR_PORT="8787"
export OCR_MAX_CONCURRENT="${OCR_MAX_CONCURRENT:-1}"
export OCR_THREADS="${OCR_THREADS:-1}"
export OMP_THREAD_LIMIT="${OMP_THREAD_LIMIT:-${OCR_THREADS}}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-${OCR_THREADS}}"
export OCR_TARGET_MIN_WIDTH="${OCR_TARGET_MIN_WIDTH:-1100}"
export OCR_MAX_OCR_WIDTH="${OCR_MAX_OCR_WIDTH:-1400}"
export OCR_MAX_OCR_HEIGHT="${OCR_MAX_OCR_HEIGHT:-2200}"
export OCR_FAST_DESKEW="${OCR_FAST_DESKEW:-1}"
export OCR_TESSERACT_TIMEOUT_S="${OCR_TESSERACT_TIMEOUT_S:-65}"
export OCR_DEADLINE_S="${OCR_DEADLINE_S:-75}"
if [[ -z "${OCR_SIDECAR_TOKEN:-}" ]]; then
  OCR_SIDECAR_TOKEN="$(openssl rand -hex 32)"
fi
export OCR_SIDECAR_TOKEN
export OCR_SIDECAR_URL="http://127.0.0.1:${OCR_PORT}"

OCR_PID=""
NODE_PID=""

cleanup() {
  if [[ -n "$NODE_PID" ]] && kill -0 "$NODE_PID" 2>/dev/null; then
    kill -TERM "$NODE_PID" 2>/dev/null || true
  fi
  if [[ -n "$OCR_PID" ]] && kill -0 "$OCR_PID" 2>/dev/null; then
    kill -TERM "$OCR_PID" 2>/dev/null || true
  fi
  wait "$NODE_PID" 2>/dev/null || true
  wait "$OCR_PID" 2>/dev/null || true
}
trap cleanup SIGTERM SIGINT

echo "[render-start] Launching OCR sidecar on ${OCR_HOST}:${OCR_PORT}..."
/opt/ocr-venv/bin/python /app/ocr-sidecar/server.py &
OCR_PID=$!

for _ in $(seq 1 15); do
  if curl -fsS -H "Authorization: Bearer ${OCR_SIDECAR_TOKEN}" "http://127.0.0.1:${OCR_PORT}/health" >/dev/null 2>&1; then
    echo "[render-start] OCR sidecar is healthy."
    break
  fi
  if ! kill -0 "$OCR_PID" 2>/dev/null; then
    echo "[render-start] WARN: OCR sidecar exited early; Node server will continue without local OCR."
    OCR_PID=""
    break
  fi
  sleep 1
done

echo "[render-start] Launching Bait-AlHikamh Node server on ${HOST}:${PORT}..."
node /app/server.mjs &
NODE_PID=$!

wait "$NODE_PID"
EXIT_CODE=$?
cleanup
exit "$EXIT_CODE"
