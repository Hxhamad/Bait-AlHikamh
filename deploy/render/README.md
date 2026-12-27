# Render Free Deployment Guide ($0, No Credit Card)

Deploys **100% of Bait-AlHikamh** inside Render's Free tier (`512 MB RAM`, no credit card required):
- **Node.js 22 (`0.0.0.0:${PORT}`)** — all 28 connectors, Meta Muse Ember 1.1, translation, full-text retrieval, AI OCR cleaning.
- **Python `ocr-sidecar/` (`127.0.0.1:8787`)** — loopback-only with an auto-generated Bearer token, OpenCV preprocessing + **Tesseract 5 LSTM** (`ara`, `eng`, `fra`, `deu`, `spa`, `lat`).

*(Hosts with `>= 2 GB RAM` can pass `--build-arg INCLUDE_KRAKEN=1` to also include CPU PyTorch + RapidOCR + Kraken `arabic_best.mlmodel`.)*

## 3-Click Deploy
1. Open https://dashboard.render.com and sign in with **GitHub** (no credit card needed).
2. Click **New → Blueprint** and select **`Hxhamad/Bait-AlHikamh`**.
3. Paste your **`META_API_KEY`** when prompted, then click **Apply**.

Render automatically builds the Docker image, issues a free HTTPS URL (`https://bait-alhikamh.onrender.com`), checks `/api/health`, and auto-redeploys on future pushes to `main`.

## Notes
- **Optional keys:** You can later add `OPENALEX_API_KEY`, `NCBI_API_KEY`, or `CROSSREF_MAILTO` under **Environment** in the Render dashboard.
- **Free tier sleep:** Services spin down after 15 minutes of zero traffic and wake automatically (~30–50s) on the next visit. In-memory caches and daily caps reset on wake (your Meta account spend limit continues protecting you).
