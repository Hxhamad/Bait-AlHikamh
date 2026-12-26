import { waitForUpstreamRetry } from '../core/http-utils.mjs';

export const DOI_RE = /^https:\/\/doi\.org\/10\.\d{4,9}\/[^\s<>"]+$/;

const ISO639_TO_LANG = new Map([
  ['ar', 'ar'], ['ara', 'ar'], ['arabic', 'ar'],
  ['en', 'en'], ['eng', 'en'], ['english', 'en'],
  ['fr', 'fr'], ['fra', 'fr'], ['fre', 'fr'], ['french', 'fr'],
  ['de', 'de'], ['deu', 'de'], ['ger', 'de'], ['german', 'de'],
  ['es', 'es'], ['spa', 'es'], ['spanish', 'es'],
  ['fa', 'fa'], ['fas', 'fa'], ['per', 'fa'], ['persian', 'fa'], ['farsi', 'fa'],
  ['ur', 'ur'], ['urd', 'ur'], ['urdu', 'ur'],
  ['tr', 'tr'], ['tur', 'tr'], ['turkish', 'tr'],
  ['la', 'la'], ['lat', 'la'], ['latin', 'la'],
  ['it', 'it'], ['ita', 'it'], ['italian', 'it'],
  ['pt', 'pt'], ['por', 'pt'], ['portuguese', 'pt'],
  ['ru', 'ru'], ['rus', 'ru'], ['russian', 'ru'],
  ['zh', 'zh'], ['zho', 'zh'], ['chi', 'zh'], ['chinese', 'zh'],
  ['ja', 'ja'], ['jpn', 'ja'], ['japanese', 'ja'],
  ['nl', 'nl'], ['nld', 'nl'], ['dut', 'nl'], ['dutch', 'nl'],
  ['he', 'he'], ['heb', 'he'], ['hebrew', 'he'],
  ['id', 'id'], ['ind', 'id'], ['indonesian', 'id'],
  ['ms', 'ms'], ['msa', 'ms'], ['may', 'ms'], ['malay', 'ms'],
]);

export function mapIso639Lang(raw) {
  const values = Array.isArray(raw) ? raw : [raw];
  for (const val of values) {
    const tokens = String(val || '').toLowerCase().split(/[\s,;/|-]+/).filter(Boolean);
    for (const tok of tokens) {
      const mapped = ISO639_TO_LANG.get(tok);
      if (mapped) return mapped;
    }
  }
  return '';
}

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

export const DEFAULT_SOURCE_TIER = {
  shamela: 'primary_heritage',
  quran_mcp: 'primary_heritage',
  turath: 'primary_heritage',
  wikisource_ar: 'primary_heritage',
  wikisource_en: 'primary_heritage',
  openfda: 'official_regulatory',
  clinicaltrials: 'official_regulatory',
  nvd: 'official_regulatory',
  usgs: 'official_regulatory',
  worldbank: 'official_regulatory',
  pubchem: 'official_regulatory',
  gbif: 'official_regulatory',
  europepmc: 'peer_reviewed',
  doaj: 'peer_reviewed',
  openstax: 'peer_reviewed',
  libretexts: 'peer_reviewed',
  eric: 'peer_reviewed',
  openalex: 'academic_repository',
  osti: 'peer_reviewed',
  arxiv: 'academic_repository',
  hal: 'academic_repository',
  openaire: 'academic_repository',
  core: 'academic_repository',
  gutenberg: 'archival',
  met_museum: 'archival',
  internet_archive: 'archival',
  wikipedia: 'encyclopedic',
  wikibooks: 'encyclopedic',
};

export const SOURCE_TIER_RANK = {
  primary_heritage: 6,
  official_regulatory: 5,
  peer_reviewed: 5,
  academic_repository: 4,
  thesis: 3,
  preprint: 3,
  archival: 3,
  encyclopedic: 2,
  conference_abstract: 1,
  unvetted_upload: 1,
};

export function resolveSortAndYearFrom({ sort, yearFrom, filters } = {}) {
  const rawSort = String(sort || filters?.sort || 'relevance').trim().toLowerCase();
  const effectiveSort = rawSort === 'recent' || rawSort === 'cited' ? rawSort : 'relevance';
  const rawYear = yearFrom ?? filters?.yearFrom ?? null;
  const parsedYear = rawYear === null || rawYear === '' ? NaN : Number.parseInt(String(rawYear), 10);
  const effectiveYearFrom = Number.isInteger(parsedYear) && parsedYear >= 1900 && parsedYear <= 2100 ? parsedYear : null;
  return { effectiveSort, effectiveYearFrom };
}

export const CONTENT_DEPTH_RANK = {
  full_text: 4,
  structured_record: 3,
  abstract_only: 2,
  metadata_only: 1,
};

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
  sourceTier = '',
  sourceType = 'search_hit',
  relevanceScore = null,
  identifiers = {},
  alternateUrls = [],
  citation = null,
}) {
  const resolvedTier = sourceTier || DEFAULT_SOURCE_TIER[serverId] || 'archival';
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
    sourceTier: resolvedTier,
    ...(relevanceScore !== null && Number.isFinite(Number(relevanceScore)) ? { relevanceScore: Number(relevanceScore) } : {}),
    ...(fullTextSource ? { fullTextSource: String(fullTextSource) } : {}),
    identifiers,
    ...(alternateUrls.length ? { alternateUrls } : {}),
    citation,
    sourceType: sourceType || 'search_hit',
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

function raceEntryWithSignal(entry, signal) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'));
  }
  entry.subscribers += 1;
  let released = false;
  const release = (aborted, reason) => {
    if (released) return;
    released = true;
    entry.subscribers = Math.max(0, entry.subscribers - 1);
    if (aborted && !entry.done && entry.subscribers === 0) {
      entry.controller.abort(reason || new DOMException('Aborted', 'AbortError'));
    }
  };
  if (!signal) {
    return entry.promise.finally(() => release(false));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      const reason = signal.reason || new DOMException('Aborted', 'AbortError');
      release(true, reason);
      reject(reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        release(false);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        release(false);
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

  if (inFlight.has(cacheKey)) {
    if (signal?.aborted) {
      throw signal.reason || new DOMException('Aborted', 'AbortError');
    }
    const existing = inFlight.get(cacheKey);
    const shared = await raceEntryWithSignal(existing, signal);
    return asRecord
      ? { record: shared, cached: true, latencyMs: 0 }
      : { ...shared, cached: true, latencyMs: 0 };
  }

  if (signal?.aborted) {
    throw signal.reason || new DOMException('Aborted', 'AbortError');
  }

  const started = Date.now();
  const entry = {
    promise: null,
    controller: new AbortController(),
    subscribers: 0,
    done: false,
  };

  let reservedWaitMs = 0;
  if (minIntervalMs > 0) {
    const now = Date.now();
    const prev = lastCallAt.get(id) || 0;
    const nextAt = Math.max(now, prev + minIntervalMs);
    lastCallAt.set(id, nextAt);
    reservedWaitMs = Math.max(0, nextAt - now);
  }

  const runPromise = (async () => {
    try {
      if (reservedWaitMs > 0) {
        await waitForUpstreamRetry(reservedWaitMs, entry.controller.signal);
      }

      let lastErr;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const value = await fetcher(entry.controller.signal);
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
          if (attempt === 0 && isTransient && !entry.controller.signal.aborted) {
            const retryMs = Math.min(Math.max(Number(err?.retryAfterMs) || 800, 150), 2_500);
            await waitForUpstreamRetry(retryMs, entry.controller.signal);
            continue;
          }
          const countsForCircuit = status === 429 || status === 504 || (status >= 500 && status <= 599);
          if (countsForCircuit && !entry.controller.signal.aborted) {
            circuit.failures += 1;
            if (circuit.failures >= CIRCUIT_FAIL_THRESHOLD) {
              circuit.openUntil = Date.now() + CIRCUIT_OPEN_MS;
            }
          }
          throw err;
        }
      }
      throw lastErr;
    } finally {
      entry.done = true;
      if (inFlight.get(cacheKey) === entry) {
        inFlight.delete(cacheKey);
      }
    }
  })();

  // Attach a no-op rejection handler on the shared promise so subscriber aborts never cause unhandledRejection
  runPromise.catch(() => {});
  entry.promise = runPromise;
  inFlight.set(cacheKey, entry);

  const value = await raceEntryWithSignal(entry, signal);
  const latencyMs = Date.now() - started;
  return asRecord
    ? { record: value, cached: false, latencyMs }
    : { ...value, cached: false, latencyMs };
}
