FROM node:22-bookworm-slim

# Set INCLUDE_KRAKEN=1 on hosts with >= 2 GB RAM (adds CPU PyTorch + Kraken Arabic model)
ARG INCLUDE_KRAKEN=0

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# System dependencies: Python venv, Tesseract 5 LSTM (Arabic + Latin packs), OpenCV runtime libs
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-venv \
      python3-pip \
      ca-certificates \
      curl \
      openssl \
      libgl1 \
      libglib2.0-0 \
      tesseract-ocr \
      tesseract-ocr-ara \
      tesseract-ocr-eng \
      tesseract-ocr-fra \
      tesseract-ocr-deu \
      tesseract-ocr-spa \
      tesseract-ocr-lat \
    && rm -rf /var/lib/apt/lists/*

# Non-root UID 1000 user
RUN useradd -m -u 1000 user

WORKDIR /app

COPY ocr-sidecar/requirements.txt ocr-sidecar/download_models.py /app/ocr-sidecar/

# Default build fits cleanly in Render Free (512 MB RAM) using OpenCV + Pillow + Tesseract 5 LSTM.
# Optional INCLUDE_KRAKEN=1 installs CPU PyTorch + RapidOCR + Kraken arabic_best.mlmodel.
RUN python3 -m venv /opt/ocr-venv \
    && /opt/ocr-venv/bin/pip install --upgrade pip \
    && if [ "$INCLUDE_KRAKEN" = "1" ]; then \
         /opt/ocr-venv/bin/pip install --index-url https://download.pytorch.org/whl/cpu torch \
         && /opt/ocr-venv/bin/pip install -r /app/ocr-sidecar/requirements.txt kraken \
         && /opt/ocr-venv/bin/python /app/ocr-sidecar/download_models.py; \
       else \
         /opt/ocr-venv/bin/pip install "numpy>=1.26" "opencv-python-headless>=4.10" "pillow>=10.0" "pytesseract>=0.3.13"; \
       fi

# Copy application & OCR sidecar sources (zero npm dependencies!)
COPY package.json server.mjs ./
COPY src ./src
COPY public ./public
COPY ocr-sidecar ./ocr-sidecar
COPY deploy/render/start.sh /app/deploy/render/start.sh

RUN chmod +x /app/deploy/render/start.sh \
    && chown -R user:user /app /opt/ocr-venv

USER user

ENV HOME=/home/user \
    HOST=0.0.0.0 \
    PORT=10000

EXPOSE 10000

CMD ["bash", "/app/deploy/render/start.sh"]
