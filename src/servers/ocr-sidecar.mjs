import { createLruCache } from '../core/cache.mjs';
import { getOcrSidecarConfig, isAllowedLocalSidecarUrl, resolveConnectorBaseUrl } from '../core/config.mjs';
import {
  DEFAULT_USER_AGENT,
  normalizeUpstreamError,
  readResponseBufferWithLimit,
  waitForUpstreamRetry,
  withUpstreamTimeout,
} from '../core/http-utils.mjs';

const IA_ID_RE = /^[A-Za-z0-9._-]{2,120}$/;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const OCR_RESULT_TTL_MS = 6 * 60 * 60_000;
const EMPTY_OCR_TTL_MS = 30_000;
const HEALTH_TTL_MS = 30_000;
const HEALTH_FAIL_TTL_MS = 5_000;
const HEALTH_BUSY_GRACE_MS = 120_000;
const IA_FETCH_MAX_RETRIES = 2;
const IA_RETRY_DELAYS_MS = [350, 800];

const ALLOWED_RASTER_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/tiff',
  'image/gif',
  'image/bmp',
  'image/jp2',
  'image/x-jp2',
]);

const ocrPageCache = createLruCache(120);
const inFlightOcr = new Map();
let cachedHealth = null;
let lastHealthy = null;

function parseStrictPage(page) {
  let pageNum;
  if (typeof page === 'number') {
    if (!Number.isInteger(page)) {
      throw Object.assign(new Error('رقم الصفحة غير صالح (0 إلى 9999).'), { status: 400 });
    }
    pageNum = page;
  } else if (typeof page === 'string') {
    const trimmed = page.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw Object.assign(new Error('رقم الصفحة غير صالح (0 إلى 9999).'), { status: 400 });
    }
    pageNum = Number.parseInt(trimmed, 10);
  } else {
    throw Object.assign(new Error('رقم الصفحة غير صالح (0 إلى 9999).'), { status: 400 });
  }
  if (!Number.isInteger(pageNum) || pageNum < 0 || pageNum > 9999) {
    throw Object.assign(new Error('رقم الصفحة غير صالح (0 إلى 9999).'), { status: 400 });
  }
  return pageNum;
}

function isAllowedIaImageUrl(urlStr) {
  const candidate = String(urlStr || '').trim();
  if (!candidate) return false;
  let u;
  try {
    u = new URL(candidate);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;

  const override = (process.env.INTERNET_ARCHIVE_API_URL || '').trim().replace(/\/$/, '');
  if (override) {
    try {
      const ov = new URL(override);
      if (!ov.username && !ov.password && u.origin === ov.origin) {
        const ovPath = ov.pathname.replace(/\/$/, '');
        if (!ovPath || u.pathname === ovPath || u.pathname.startsWith(`${ovPath}/`)) {
          return true;
        }
      }
    } catch {
      // Ignore malformed override URL
    }
  }

  if (u.protocol !== 'https:') return false;
  if (u.hostname === 'archive.org') {
    return u.pathname.startsWith('/download/') || u.pathname.startsWith('/serve/');
  }
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.archive\.org$/i.test(u.hostname);
}

function isTransientIaError(err) {
  const status = Number(err?.status || 0);
  if (status === 429 || status === 502 || status === 503 || status === 504) return true;
  if (err?.code === 'NOT_MODIFIED' || err?.code === 'REDIRECT_LIMIT' || err?.code === 'DISALLOWED_HOST' || err?.code === 'DISALLOWED_REDIRECT') {
    return false;
  }
  const msg = String(err?.message || '').toLowerCase();
  return err?.name === 'TypeError' || /terminated|fetch failed|econnreset|etimedout|socket hang up/.test(msg);
}

function buildSidecarHeaders(token, extra = {}) {
  const headers = {
    'User-Agent': DEFAULT_USER_AGENT,
    ...extra,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function getOcrSidecarHealth({ signal } = {}) {
  const { url: sidecarUrl, token, configured } = getOcrSidecarConfig();
  if (!configured || !sidecarUrl || !isAllowedLocalSidecarUrl(sidecarUrl)) {
    return { configured: false, ok: false };
  }
  const ttl = cachedHealth?.ok ? HEALTH_TTL_MS : HEALTH_FAIL_TTL_MS;
  if (cachedHealth && cachedHealth.url === sidecarUrl && Date.now() - cachedHealth.checkedAt < ttl) {
    const { checkedAt: _c, url: _u, ...pub } = cachedHealth;
    return pub;
  }
  try {
    const health = await withUpstreamTimeout(signal, 3_000, async (reqSignal) => {
      const res = await fetch(`${sidecarUrl}/health`, {
        headers: buildSidecarHeaders(token),
        signal: reqSignal,
      });
      if (!res.ok) {
        const mappedStatus = res.status === 401 || res.status === 403 ? 502 : res.status;
        return { configured: true, ok: false, status: mappedStatus };
      }
      const data = await res.json();
      const pipelineVersion = String(data?.pipeline_version || data?.pipelineVersion || '1');
      return {
        configured: true,
        ok: Boolean(data?.ok),
        device: data?.device || 'cpu',
        pipelineVersion,
        engines: data?.engines || {},
        models: Array.isArray(data?.models) ? data.models : [],
      };
    });
    const now = Date.now();
    cachedHealth = { ...health, url: sidecarUrl, checkedAt: now };
    if (health.ok) {
      lastHealthy = { ...health, url: sidecarUrl, checkedAt: now };
    }
    return health;
  } catch {
    const now = Date.now();
    // Preserve last healthy status briefly during active in-flight OCR so UI does not flap
    if (
      inFlightOcr.size > 0
      && lastHealthy
      && lastHealthy.url === sidecarUrl
      && now - lastHealthy.checkedAt < HEALTH_BUSY_GRACE_MS
    ) {
      const { checkedAt: _c, url: _u, ...pub } = lastHealthy;
      return { ...pub, busy: true };
    }
    const fail = { configured: true, ok: false };
    cachedHealth = { ...fail, url: sidecarUrl, checkedAt: now };
    return fail;
  }
}

async function fetchIaPageImageOnce(currentUrl, cleanId, pageNum, reqSignal) {
  let url = currentUrl;
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetch(url, {
      redirect: 'manual',
      headers: { 'User-Agent': DEFAULT_USER_AGENT },
      signal: reqSignal,
    });
    if (res.status === 304) {
      await res.body?.cancel().catch(() => {});
      throw Object.assign(new Error('لم يُعِد أرشيف الإنترنت محتوى الصورة المطلوبة (304).'), {
        status: 502,
        code: 'NOT_MODIFIED',
      });
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc || hop >= 3) {
        throw Object.assign(new Error('تجاوز أرشيف الإنترنت حد إعادة التوجيه.'), { status: 502, code: 'REDIRECT_LIMIT' });
      }
      const nextUrl = new URL(loc, url).toString();
      if (!isAllowedIaImageUrl(nextUrl)) {
        throw Object.assign(new Error('رُفضت إعادة التوجيه لنطاق غير معتمد.'), { status: 403, code: 'DISALLOWED_REDIRECT' });
      }
      url = nextUrl;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      const mappedStatus = (res.status === 401 || res.status === 403) ? 404 : res.status;
      const errMsg = mappedStatus === 404
        ? 'صورة هذه الصفحة غير متاحة في أرشيف الإنترنت.'
        : `تعذّر جلب صورة الصفحة من أرشيف الإنترنت (${mappedStatus}).`;
      throw Object.assign(new Error(errMsg), { status: mappedStatus });
    }
    const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_RASTER_MIMES.has(ct)) {
      await res.body?.cancel().catch(() => {});
      throw Object.assign(new Error('الاستجابة المستلمة ليست صورة نقطية صالحة.'), { status: 502 });
    }
    const clRaw = res.headers.get('content-length');
    if (clRaw && /^\d+$/.test(clRaw.trim())) {
      const cl = Number.parseInt(clRaw.trim(), 10);
      if (cl > MAX_IMAGE_BYTES) {
        await res.body?.cancel().catch(() => {});
        throw Object.assign(new Error('حجم صورة الصفحة يتجاوز الحد الآمن (6 ميجابايت).'), { status: 413 });
      }
    }
    let buf;
    try {
      const out = await readResponseBufferWithLimit(res, MAX_IMAGE_BYTES, { truncate: false });
      buf = out.buffer;
    } catch (err) {
      if (err?.code === 'BODY_TOO_LARGE') {
        throw Object.assign(new Error('حجم صورة الصفحة يتجاوز الحد الآمن (6 ميجابايت).'), { status: 413 });
      }
      throw err;
    }
    if (!buf || buf.byteLength === 0) {
      throw Object.assign(new Error('صورة الصفحة المستلمة فارغة.'), { status: 502 });
    }
    return {
      base64: Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).toString('base64'),
      contentType: ct,
      bytes: buf.byteLength,
      pageScanUrl: `https://archive.org/details/${encodeURIComponent(cleanId)}/page/n${pageNum}/mode/1up`,
    };
  }
  throw Object.assign(new Error('تجاوز أرشيف الإنترنت حد إعادة التوجيه.'), { status: 502, code: 'REDIRECT_LIMIT' });
}

export async function fetchIaPageImageBase64(identifier, page = 0, { signal } = {}) {
  const cleanId = String(identifier || '').trim();
  const pageNum = parseStrictPage(page);
  if (!IA_ID_RE.test(cleanId)) {
    throw Object.assign(new Error('معرّف كتاب أرشيف الإنترنت غير صالح.'), { status: 400 });
  }

  const base = resolveConnectorBaseUrl('INTERNET_ARCHIVE_API_URL', 'https://archive.org');
  const initialUrl = `${base}/download/${encodeURIComponent(cleanId)}/page/n${pageNum}.jpg`;
  if (!isAllowedIaImageUrl(initialUrl)) {
    throw Object.assign(new Error('رابط صورة الصفحة غير مسموح به أمنيًا.'), { status: 403, code: 'DISALLOWED_HOST' });
  }

  return withUpstreamTimeout(signal, 45_000, async (reqSignal) => {
    let lastErr;
    for (let attempt = 0; attempt <= IA_FETCH_MAX_RETRIES; attempt++) {
      try {
        return await fetchIaPageImageOnce(initialUrl, cleanId, pageNum, reqSignal);
      } catch (err) {
        lastErr = err;
        if (attempt >= IA_FETCH_MAX_RETRIES || reqSignal.aborted || !isTransientIaError(err)) {
          throw err;
        }
        await waitForUpstreamRetry(IA_RETRY_DELAYS_MS[attempt] || 800, reqSignal);
      }
    }
    throw lastErr;
  });
}

function raceWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(normalizeUpstreamError(signal.reason));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(normalizeUpstreamError(signal.reason));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function runSidecarOcrForIaPage({
  identifier,
  page = 0,
  lang = 'ar',
  script = 'auto',
  forceRefresh = false,
  signal,
} = {}) {
  const { url: sidecarUrl, token, configured } = getOcrSidecarConfig();
  if (!configured || !sidecarUrl || !isAllowedLocalSidecarUrl(sidecarUrl)) {
    const err = new Error('خادم OCR المحلي غير مضبوط (أضف OCR_SIDECAR_URL=http://127.0.0.1:8787).');
    err.code = 'OCR_SIDECAR_NOT_CONFIGURED';
    err.status = 400;
    throw err;
  }

  const cleanId = String(identifier || '').trim();
  const pageNum = parseStrictPage(page);
  if (!IA_ID_RE.test(cleanId)) {
    throw Object.assign(new Error('معرّف كتاب أرشيف الإنترنت غير صالح.'), { status: 400 });
  }
  const safeLang = String(lang || 'ar').trim().toLowerCase().slice(0, 12) || 'ar';
  const safeScript = ['auto', 'arabic', 'latin', 'other'].includes(String(script || '').trim().toLowerCase())
    ? String(script).trim().toLowerCase()
    : 'auto';

  const versionHint = (cachedHealth && cachedHealth.url === sidecarUrl && cachedHealth.pipelineVersion)
    ? cachedHealth.pipelineVersion
    : '2';
  const cacheKey = `ocr-sidecar:${sidecarUrl}:v${versionHint}:${cleanId}:${pageNum}:${safeLang}:${safeScript}`;

  if (!forceRefresh) {
    const hit = ocrPageCache.get(cacheKey);
    if (hit) {
      return { ...hit, cached: true, latencyMs: 0 };
    }
    const existing = inFlightOcr.get(cacheKey);
    if (existing) {
      return raceWithAbort(existing, signal);
    }
  }

  let runPromise;
  runPromise = (async () => {
    try {
      const started = Date.now();
      const img = await fetchIaPageImageBase64(cleanId, pageNum, { signal });

      let ocrData;
      try {
        ocrData = await withUpstreamTimeout(signal, 90_000, async (reqSignal) => {
          const res = await fetch(`${sidecarUrl}/ocr`, {
            method: 'POST',
            headers: buildSidecarHeaders(token, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              imageBase64: img.base64,
              lang: safeLang,
              script: safeScript,
              preprocess: true,
              postprocess: true,
            }),
            signal: reqSignal,
          });
          if (!res.ok) {
            await res.body?.cancel().catch(() => {});
            const status = (res.status === 401 || res.status === 403)
              ? 502
              : (res.status >= 400 && res.status < 600 ? res.status : 502);
            const msg = res.status === 503
              ? 'خادم OCR المحلي مشغول حاليًا. أعد المحاولة بعد لحظات.'
              : (res.status === 401 || res.status === 403)
                ? 'فشلت مصادقة خادم OCR المحلي. تحقّق من OCR_SIDECAR_TOKEN.'
                : `تعذّرت معالجة OCR محليًا (${status}).`;
            throw Object.assign(new Error(msg), { status });
          }
          return res.json();
        });
      } catch (err) {
        throw normalizeUpstreamError(err);
      }

      const text = String(ocrData?.text || '');
      const pipelineVersion = String(ocrData?.pipelineVersion || ocrData?.pipeline_version || versionHint);
      const result = {
        identifier: cleanId,
        page: pageNum,
        pageScanUrl: img.pageScanUrl,
        imageBytes: img.bytes,
        pipelineVersion,
        text,
        rawText: String(ocrData?.rawText || ''),
        engine: String(ocrData?.engine || ''),
        modelName: String(ocrData?.modelName || ''),
        script: String(ocrData?.script || safeScript),
        avgConfidence: Number(ocrData?.avgConfidence || 0),
        correctionsCount: Number(ocrData?.correctionsCount || 0),
        usedKenlm: Boolean(ocrData?.usedKenlm),
        deskewDeg: Number(ocrData?.deskewDeg || 0),
        timings: ocrData?.timings || {},
        cached: false,
        latencyMs: Date.now() - started,
      };
      const finalKey = `ocr-sidecar:${sidecarUrl}:v${pipelineVersion}:${cleanId}:${pageNum}:${safeLang}:${safeScript}`;
      const ttl = text.trim() ? OCR_RESULT_TTL_MS : EMPTY_OCR_TTL_MS;
      ocrPageCache.set(finalKey, result, ttl);
      if (finalKey !== cacheKey) {
        ocrPageCache.set(cacheKey, result, ttl);
      }
      return result;
    } finally {
      if (!forceRefresh && inFlightOcr.get(cacheKey) === runPromise) {
        inFlightOcr.delete(cacheKey);
      }
    }
  })();

  if (!forceRefresh) {
    inFlightOcr.set(cacheKey, runPromise);
  }
  return runPromise;
}
