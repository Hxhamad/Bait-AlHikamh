import { waitForUpstreamRetry } from '../core/http-utils.mjs';

export const DOI_RE = /^https:\/\/doi\.org\/10\.\d{4,9}\/[^\s<>"]+$/;

export function normalizeDoi(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '')
    .trim();
  return /^10\.\d{4,9}\/[^\s<>"]+$/.test(cleaned) ? cleaned : '';
}

export function formatAuthors(list, max = 4) {
  const arr = (Array.isArray(list) ? list : []).filter(Boolean);
  if (arr.length <= max) return arr.join(', ');
  return `${arr.slice(0, max).join(', ')} وآخرون`;
}

export function makeEvidenceItem({
  id,
  recordId,
  serverId,
  serverNameAr,
  title,
  author = '',
  year = '',
  venue = '',
  lang = 'en',
  layer = 'main',
  text = '',
  openAccess = true,
  canOpenFull = false,
  contentDepth = 'abstract_only',
  fullTextSource = '',
  identifiers = {},
  alternateUrls = [],
  citation = null,
}) {
  return {
    id,
    recordId: String(recordId || ''),
    serverId,
    serverNameAr,
    title,
    originalTitle: title,
    author,
    year: String(year || ''),
    venue,
    lang,
    layer,
    text,
    originalText: text,
    openAccess: Boolean(openAccess),
    canOpenFull: Boolean(canOpenFull),
    contentDepth: contentDepth || 'abstract_only',
    ...(fullTextSource ? { fullTextSource: String(fullTextSource) } : {}),
    identifiers,
    ...(alternateUrls.length ? { alternateUrls } : {}),
    citation,
    sourceType: 'opened',
  };
}

const CIRCUIT_FAIL_THRESHOLD = 3;
const CIRCUIT_OPEN_MS = 45_000;
const inFlight = new Map();
const circuitState = new Map();
const lastCallAt = new Map();

function getCircuit(id) {
  let st = circuitState.get(id);
  if (!st) {
    st = { failures: 0, openUntil: 0 };
    circuitState.set(id, st);
  }
  return st;
}

function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export function resetConnectorResilience() {
  inFlight.clear();
  circuitState.clear();
  lastCallAt.clear();
}

export async function withConnectorResilience({
  id,
  cache,
  cacheKey,
  ttlMs = 5 * 60_000,
  minIntervalMs = 0,
  signal,
  asRecord = false,
  fetcher,
}) {
  const hit = cache?.get(cacheKey);
  if (hit) {
    return asRecord
      ? { record: hit, cached: true, latencyMs: 0 }
      : { ...hit, cached: true, latencyMs: 0 };
  }

  const circuit = getCircuit(id);
  if (circuit.openUntil > Date.now()) {
    throw Object.assign(
      new Error(`المصدر «${id}» متوقف مؤقتًا بعد عدة أخطاء متتالية. أعد المحاولة بعد قليل.`),
      { status: 503, code: 'CIRCUIT_OPEN' }
    );
  }

  if (inFlight.has(cacheKey) && !signal?.aborted) {
    const shared = await raceWithSignal(inFlight.get(cacheKey), signal);
    return asRecord
      ? { record: shared, cached: true, latencyMs: 0 }
      : { ...shared, cached: true, latencyMs: 0 };
  }

  const started = Date.now();
  const runPromise = (async () => {
    if (minIntervalMs > 0) {
      const prev = lastCallAt.get(id) || 0;
      const waitMs = prev + minIntervalMs - Date.now();
      if (waitMs > 0) {
        await waitForUpstreamRetry(waitMs, signal);
      }
      lastCallAt.set(id, Date.now());
    }

    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const value = await fetcher();
        circuit.failures = 0;
        circuit.openUntil = 0;
        if (value !== undefined && value !== null) {
          cache?.set(cacheKey, value, ttlMs);
        }
        return value;
      } catch (err) {
        lastErr = err;
        const status = err?.status;
        const isTransient = status === 429 || status === 503;
        if (attempt === 0 && isTransient && !signal?.aborted) {
          const retryMs = Math.min(Math.max(Number(err?.retryAfterMs) || 800, 150), 2_500);
          await waitForUpstreamRetry(retryMs, signal);
          continue;
        }
        const countsForCircuit = status === 429 || status === 504 || (status >= 500 && status <= 599);
        if (countsForCircuit && !signal?.aborted) {
          circuit.failures += 1;
          if (circuit.failures >= CIRCUIT_FAIL_THRESHOLD) {
            circuit.openUntil = Date.now() + CIRCUIT_OPEN_MS;
          }
        }
        throw err;
      }
    }
    throw lastErr;
  })();

  inFlight.set(cacheKey, runPromise);
  try {
    const value = await runPromise;
    const latencyMs = Date.now() - started;
    return asRecord
      ? { record: value, cached: false, latencyMs }
      : { ...value, cached: false, latencyMs };
  } finally {
    if (inFlight.get(cacheKey) === runPromise) {
      inFlight.delete(cacheKey);
    }
  }
}
