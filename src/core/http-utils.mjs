import { lookup as defaultDnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

export const DEFAULT_USER_AGENT = 'BaitAlHikamh/0.3 (academic read-only research proxy; https://github.com/Hxhamad/Bait-AlHikamh)';
const ERROR_BODY_MAX_BYTES = 16 * 1024;
const SENSITIVE_HEADER_NAMES = new Set(['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'x-access-token']);
const SENSITIVE_QUERY_KEYS = new Set(['api_key', 'key', 'apikey', 'access_token']);

export function sanitizeErrorText(msg, secretToRedact = '') {
  let out = String(msg || 'حدث خطأ غير متوقع');
  if (secretToRedact) {
    out = out.split(secretToRedact).join('[REDACTED]');
    const encoded = encodeURIComponent(secretToRedact);
    if (encoded && encoded !== secretToRedact) {
      out = out.split(encoded).join('[REDACTED]');
    }
  }
  return out
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\bToken\s+[A-Za-z0-9._-]{8,}/gi, 'Token [REDACTED]')
    .replace(/([?&])(?:api_key|key)=[^&\s]+/gi, '$1key=[REDACTED]')
    .replace(/api_key=[A-Za-z0-9._-]{6,}/gi, 'api_key=[REDACTED]')
    .replace(/x-api-key[:=]\s*\S+/gi, 'x-api-key=[REDACTED]')
    .slice(0, 300);
}

export function normalizeUpstreamError(err, secretToRedact = '') {
  const message = typeof err === 'string' ? err : err?.message;
  const interrupted = err?.name === 'AbortError' || err?.name === 'TimeoutError'
    || /operation was aborted|timed?\s*out/i.test(String(message || ''))
    || /^UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT$/.test(err?.cause?.code || '');
  const error = new Error(interrupted
    ? 'انقطع الاتصال أو انتهت مهلة الطلب مؤقتًا. أعد المحاولة بعد لحظات.'
    : sanitizeErrorText(message, secretToRedact));
  if (interrupted) error.status = 504;
  else if (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599) error.status = err.status;
  if (typeof err?.code === 'string' || typeof err?.code === 'number') error.code = err.code;
  if (Number.isFinite(err?.retryAfterMs)) error.retryAfterMs = err.retryAfterMs;
  return error;
}

export async function withUpstreamTimeout(signal, timeoutMs, request) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('انتهت مهلة الطلب.', 'TimeoutError')), timeoutMs);
  timer.unref?.();
  try {
    const result = await request(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } catch (err) {
    throw controller.signal.aborted ? controller.signal.reason : err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export async function waitForUpstreamRetry(ms, signal) {
  try {
    await delay(ms, undefined, { signal });
  } catch (err) {
    throw normalizeUpstreamError(signal?.aborted ? signal.reason : err);
  }
}

export async function readResponseBufferWithLimit(res, maxBytes, { truncate = false } = {}) {
  const limit = Math.max(0, Number(maxBytes) || 0);
  const clHeader = res.headers?.get?.('content-length');
  if (!truncate && clHeader !== null && clHeader !== undefined && clHeader !== '') {
    const contentLength = Number(clHeader);
    if (Number.isFinite(contentLength) && contentLength > limit) {
      await res.body?.cancel?.().catch(() => {});
      throw Object.assign(new Error('حجم الاستجابة تجاوز الحد الآمن المسموح به.'), {
        status: 502,
        code: 'BODY_TOO_LARGE',
      });
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    let truncated = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const nextTotal = total + value.byteLength;
        if (nextTotal > limit) {
          if (!truncate) {
            await reader.cancel().catch(() => {});
            throw Object.assign(new Error('حجم الاستجابة تجاوز الحد الآمن المسموح به.'), {
              status: 502,
              code: 'BODY_TOO_LARGE',
            });
          }
          const keep = Math.max(0, limit - total);
          if (keep > 0) {
            chunks.push(value.subarray(0, keep));
            total += keep;
          }
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(value);
        total = nextTotal;
      }
    } finally {
      reader.releaseLock();
    }
    const buffer = Buffer.concat(chunks, total);
    return { buffer, truncated, byteLength: buffer.byteLength };
  }

  const fallback = Buffer.from(await res.arrayBuffer());
  if (fallback.byteLength > limit) {
    if (!truncate) {
      throw Object.assign(new Error('حجم الاستجابة تجاوز الحد الآمن المسموح به.'), {
        status: 502,
        code: 'BODY_TOO_LARGE',
      });
    }
    const sliced = fallback.subarray(0, limit);
    return { buffer: sliced, truncated: true, byteLength: sliced.byteLength };
  }
  return { buffer: fallback, truncated: false, byteLength: fallback.byteLength };
}

export async function readResponseTextWithLimit(res, maxBytes, { truncate = true } = {}) {
  const { buffer, truncated, byteLength } = await readResponseBufferWithLimit(res, maxBytes, { truncate });
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  return { text, truncated, byteLength };
}

function cleanHostLiteral(hostname) {
  return String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
}

function isLoopbackHost(hostname) {
  const h = cleanHostLiteral(hostname);
  return h === '127.0.0.1'
    || h === 'localhost'
    || h.endsWith('.localhost')
    || h === '::1'
    || h === '0:0:0:0:0:0:0:1'
    || h.startsWith('127.');
}

function isPrivateIpv4Octets(a, b) {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateOrLoopbackHost(hostname) {
  const h = cleanHostLiteral(hostname);
  if (!h) return true;
  if (isLoopbackHost(h)) return true;
  if (h === '0.0.0.0' || h === '::' || h === '0:0:0:0:0:0:0:0') return true;
  // IPv4-mapped IPv6 in hex form (e.g. ::ffff:7f00:1)
  const hexMapped = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hexMapped) {
    const hi = Number.parseInt(hexMapped[1], 16);
    const a = (hi >> 8) & 0xff;
    const b = hi & 0xff;
    return isPrivateIpv4Octets(a, b);
  }
  // IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d) or plain IPv4
  let v4Candidate = h;
  if (h.startsWith('::ffff:')) v4Candidate = h.slice(7);
  else if (h.startsWith('::') && h.includes('.')) v4Candidate = h.slice(2);
  const ipv4Match = v4Candidate.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    return isPrivateIpv4Octets(Number(ipv4Match[1]), Number(ipv4Match[2]));
  }
  if (h.includes(':')) {
    if (/^(?:fc|fd|fe8|fe9|fea|feb)/i.test(h)) return true;
  }
  return false;
}

const PASS_THROUGH_DNS_CODES = new Set(['ENOTFOUND', 'EAI_NONAME', 'EAI_AGAIN', 'EAI_NODATA']);

export async function assertResolvedHostIsPublic(hostname, {
  label = 'المصدر الأكاديمي',
  allowPrivate = false,
  isRedirect = false,
  dnsLookup = defaultDnsLookup,
} = {}) {
  const cleanHost = cleanHostLiteral(hostname);
  if (allowPrivate) return;
  const code = isRedirect ? 'DISALLOWED_REDIRECT' : 'DISALLOWED_HOST';
  const errMsg = isRedirect
    ? `رُفضت إعادة التوجيه من ${label} لنطاق داخلي غير معتمد.`
    : `رابط ${label} يحيل إلى عنوان داخلي غير مسموح به أمنيًا.`;
  if (!cleanHost || isPrivateOrLoopbackHost(cleanHost)) {
    throw Object.assign(new Error(errMsg), { status: 403, code });
  }
  if (isIP(cleanHost) !== 0) return;

  let records;
  try {
    records = await dnsLookup(cleanHost, { all: true, verbatim: true });
  } catch (err) {
    if (err && PASS_THROUGH_DNS_CODES.has(err.code)) return;
    throw err;
  }
  const list = Array.isArray(records) ? records : (records ? [records] : []);
  for (const rec of list) {
    const addr = typeof rec === 'string' ? rec : rec?.address;
    if (addr && isPrivateOrLoopbackHost(addr)) {
      throw Object.assign(new Error(errMsg), { status: 403, code });
    }
  }
}

function normalizeHeadersObject(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof headers.forEach === 'function') {
    headers.forEach((v, k) => { out[k] = v; });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) out[k] = v;
    return out;
  }
  return { ...headers };
}

function stripCrossOriginHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (SENSITIVE_HEADER_NAMES.has(k.toLowerCase())) continue;
    out[k] = v;
  }
  return out;
}

function stripHeadersForGet(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const lower = k.toLowerCase();
    if (lower === 'content-type' || lower === 'content-length') continue;
    out[k] = v;
  }
  return out;
}

function stripSensitiveQueryParams(urlObj) {
  const toDelete = [];
  for (const key of urlObj.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) toDelete.push(key);
  }
  for (const key of toDelete) {
    urlObj.searchParams.delete(key);
  }
}

export async function fetchTextSafe(url, init = {}, {
  timeoutMs = 12_000,
  signal,
  label = 'المصدر الأكاديمي',
  secretToRedact = '',
  maxBytes = 2_500_000,
  maxRedirects = 4,
  dnsLookup = defaultDnsLookup,
} = {}) {
  let currentUrl = String(url || '').trim();
  let initialUrlObj;
  try {
    initialUrlObj = new URL(currentUrl);
  } catch {
    throw Object.assign(new Error(`رابط ${label} غير صالح.`), { status: 400 });
  }
  if (initialUrlObj.protocol !== 'https:' && initialUrlObj.protocol !== 'http:') {
    throw Object.assign(new Error(`رابط ${label} غير مسموح به أمنيًا.`), { status: 403, code: 'DISALLOWED_PROTOCOL' });
  }
  const startedPrivate = isPrivateOrLoopbackHost(initialUrlObj.hostname);
  let reqHeaders = {
    'User-Agent': DEFAULT_USER_AGENT,
    ...normalizeHeadersObject(init.headers),
  };
  let reqInit = { ...init };

  try {
    return await withUpstreamTimeout(signal, timeoutMs, async (requestSignal) => {
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const currentUrlObj = new URL(currentUrl);
        if (!startedPrivate) {
          await assertResolvedHostIsPublic(currentUrlObj.hostname, {
            label,
            allowPrivate: false,
            isRedirect: hop > 0,
            dnsLookup,
          });
        }
        const res = await fetch(currentUrl, {
          ...reqInit,
          redirect: 'manual',
          headers: reqHeaders,
          signal: requestSignal,
        });
        if (res.status === 304) {
          await res.body?.cancel?.().catch(() => {});
          return { text: '', status: 304, headers: res.headers, truncated: false, finalUrl: currentUrl };
        }
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          await res.body?.cancel?.().catch(() => {});
          if (!loc || hop >= maxRedirects) {
            throw Object.assign(new Error(`تجاوز ${label} حدّ إعادة التوجيه المسموح.`), { status: 502, code: 'REDIRECT_LIMIT' });
          }
          let nextUrlObj;
          try {
            nextUrlObj = new URL(loc, currentUrl);
          } catch {
            throw Object.assign(new Error(`عنوان إعادة التوجيه من ${label} غير صالح.`), { status: 502, code: 'INVALID_REDIRECT' });
          }
          if (nextUrlObj.protocol !== 'https:' && nextUrlObj.protocol !== 'http:') {
            throw Object.assign(new Error(`رُفضت إعادة التوجيه من ${label} لبروتوكول غير معتمد.`), { status: 403, code: 'DISALLOWED_REDIRECT' });
          }
          if (currentUrlObj.protocol === 'https:' && nextUrlObj.protocol === 'http:') {
            throw Object.assign(new Error(`رُفضت إعادة التوجيه من ${label} لخفض الحماية (HTTPS→HTTP).`), { status: 403, code: 'DISALLOWED_REDIRECT' });
          }
          if (!startedPrivate && isPrivateOrLoopbackHost(nextUrlObj.hostname)) {
            throw Object.assign(new Error(`رُفضت إعادة التوجيه من ${label} لنطاق داخلي غير معتمد.`), { status: 403, code: 'DISALLOWED_REDIRECT' });
          }
          if (nextUrlObj.origin !== currentUrlObj.origin) {
            reqHeaders = stripCrossOriginHeaders(reqHeaders);
            stripSensitiveQueryParams(nextUrlObj);
          }
          if (res.status === 303 && reqInit.method && reqInit.method.toUpperCase() !== 'GET' && reqInit.method.toUpperCase() !== 'HEAD') {
            reqInit = { ...reqInit, method: 'GET' };
            delete reqInit.body;
            reqHeaders = stripHeadersForGet(reqHeaders);
          }
          currentUrl = nextUrlObj.toString();
          continue;
        }
        if (!res.ok) {
          const { text: errText } = await readResponseTextWithLimit(res, ERROR_BODY_MAX_BYTES, { truncate: true }).catch(() => ({ text: '' }));
          const msg = res.status === 429
            ? `بلغنا حدّ الطلبات المؤقت لدى ${label}. أعد المحاولة بعد قليل.`
            : `تعذّر الاتصال بـ ${label} (${res.status}).`;
          const err = new Error(sanitizeErrorText(msg, secretToRedact));
          err.status = res.status;
          if (errText && errText.length < 240 && !/<!doctype|<html/i.test(errText)) {
            err.detail = sanitizeErrorText(errText, secretToRedact);
          }
          throw err;
        }
        const { text, truncated } = await readResponseTextWithLimit(res, maxBytes, { truncate: true });
        return { text, status: res.status, headers: res.headers, truncated, finalUrl: currentUrl };
      }
      throw Object.assign(new Error(`تجاوز ${label} حدّ إعادة التوجيه المسموح.`), { status: 502, code: 'REDIRECT_LIMIT' });
    });
  } catch (err) {
    const error = normalizeUpstreamError(err, secretToRedact);
    if (error.status || signal?.aborted) throw error;
    throw Object.assign(new Error(`تعذّر الاتصال بـ ${label} مؤقتًا. أعد المحاولة بعد لحظات.`), { status: 502 });
  }
}

export async function fetchJsonSafe(url, init = {}, opts = {}) {
  const { text, status, headers } = await fetchTextSafe(url, init, opts);
  try {
    return { data: text ? JSON.parse(text) : {}, status, headers };
  } catch {
    throw Object.assign(new Error(`استجابة غير متوقعة من ${opts.label || 'المصدر الأكاديمي'}.`), { status: 502 });
  }
}

function isUrlMatchingAllowlist(urlStr, allowedUrlRe, { allowLocalHttp = false } = {}) {
  try {
    const u = new URL(urlStr);
    const isLocalHttp = allowLocalHttp && u.protocol === 'http:' && isLoopbackHost(u.hostname);
    if (u.protocol !== 'https:' && !isLocalHttp) return false;
  } catch {
    return false;
  }
  if (typeof allowedUrlRe === 'function') return Boolean(allowedUrlRe(urlStr));
  if (allowedUrlRe instanceof RegExp) return allowedUrlRe.test(urlStr);
  return false;
}

export async function fetchTextWithAllowedHosts(url, allowedUrlRe, init = {}, {
  timeoutMs = 15_000,
  signal,
  label = 'المصدر الأكاديمي',
  secretToRedact = '',
  maxBytes = 2_500_000,
  maxRedirects = 3,
  dnsLookup = defaultDnsLookup,
} = {}) {
  let currentUrl = String(url || '').trim();
  let allowLocalHttp = false;
  try {
    const initial = new URL(currentUrl);
    allowLocalHttp = initial.protocol === 'http:' && isLoopbackHost(initial.hostname);
  } catch {
    throw Object.assign(new Error(`رابط ${label} غير مسموح به أمنيًا.`), { status: 403, code: 'DISALLOWED_HOST' });
  }
  if (!isUrlMatchingAllowlist(currentUrl, allowedUrlRe, { allowLocalHttp })) {
    throw Object.assign(new Error(`رابط ${label} غير مسموح به أمنيًا.`), { status: 403, code: 'DISALLOWED_HOST' });
  }
  let reqHeaders = {
    'User-Agent': DEFAULT_USER_AGENT,
    ...normalizeHeadersObject(init.headers),
  };
  let reqInit = { ...init };

  try {
    return await withUpstreamTimeout(signal, timeoutMs, async (requestSignal) => {
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const currentUrlObj = new URL(currentUrl);
        const hopIsLocalHttp = allowLocalHttp && currentUrlObj.protocol === 'http:' && isLoopbackHost(currentUrlObj.hostname);
        if (!hopIsLocalHttp) {
          await assertResolvedHostIsPublic(currentUrlObj.hostname, {
            label,
            allowPrivate: false,
            isRedirect: hop > 0,
            dnsLookup,
          });
        }
        const res = await fetch(currentUrl, {
          ...reqInit,
          redirect: 'manual',
          headers: reqHeaders,
          signal: requestSignal,
        });
        if (res.status === 304) {
          await res.body?.cancel?.().catch(() => {});
          return { text: '', status: 304, headers: res.headers, truncated: false, finalUrl: currentUrl };
        }
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          await res.body?.cancel?.().catch(() => {});
          if (!loc || hop >= maxRedirects) {
            throw Object.assign(new Error(`تجاوز ${label} حدّ إعادة التوجيه المسموح.`), { status: 502, code: 'REDIRECT_LIMIT' });
          }
          let nextUrlObj;
          try {
            nextUrlObj = new URL(loc, currentUrl);
          } catch {
            throw Object.assign(new Error(`عنوان إعادة التوجيه من ${label} غير صالح.`), { status: 502, code: 'INVALID_REDIRECT' });
          }
          if (currentUrlObj.protocol === 'https:' && nextUrlObj.protocol === 'http:') {
            throw Object.assign(new Error(`رُفضت إعادة التوجيه من ${label} لخفض الحماية (HTTPS→HTTP).`), { status: 403, code: 'DISALLOWED_REDIRECT' });
          }
          const nextUrl = nextUrlObj.toString();
          if (!isUrlMatchingAllowlist(nextUrl, allowedUrlRe, { allowLocalHttp })) {
            throw Object.assign(new Error(`رُفضت إعادة التوجيه من ${label} لنطاق غير معتمد.`), { status: 403, code: 'DISALLOWED_REDIRECT' });
          }
          if (nextUrlObj.origin !== currentUrlObj.origin) {
            reqHeaders = stripCrossOriginHeaders(reqHeaders);
            stripSensitiveQueryParams(nextUrlObj);
          }
          if (res.status === 303 && reqInit.method && reqInit.method.toUpperCase() !== 'GET' && reqInit.method.toUpperCase() !== 'HEAD') {
            reqInit = { ...reqInit, method: 'GET' };
            delete reqInit.body;
            reqHeaders = stripHeadersForGet(reqHeaders);
          }
          currentUrl = nextUrlObj.toString();
          continue;
        }
        if (!res.ok) {
          const { text: errText } = await readResponseTextWithLimit(res, ERROR_BODY_MAX_BYTES, { truncate: true }).catch(() => ({ text: '' }));
          const msg = res.status === 429
            ? `بلغنا حدّ الطلبات المؤقت لدى ${label}. أعد المحاولة بعد قليل.`
            : `تعذّر الاتصال بـ ${label} (${res.status}).`;
          const err = new Error(sanitizeErrorText(msg, secretToRedact));
          err.status = res.status;
          if (errText && errText.length < 240 && !/<!doctype|<html/i.test(errText)) {
            err.detail = sanitizeErrorText(errText, secretToRedact);
          }
          throw err;
        }
        const { text, truncated } = await readResponseTextWithLimit(res, maxBytes, { truncate: true });
        return { text, status: res.status, headers: res.headers, truncated, finalUrl: currentUrl };
      }
      throw Object.assign(new Error(`تجاوز ${label} حدّ إعادة التوجيه المسموح.`), { status: 502, code: 'REDIRECT_LIMIT' });
    });
  } catch (err) {
    const error = normalizeUpstreamError(err, secretToRedact);
    if (error.status || signal?.aborted) throw error;
    throw Object.assign(new Error(`تعذّر الاتصال بـ ${label} مؤقتًا. أعد المحاولة بعد لحظات.`), { status: 502 });
  }
}

const ENTITY_MAP = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
  ['ndash', '–'],
  ['mdash', '—'],
  ['lsquo', '‘'],
  ['rsquo', '’'],
  ['ldquo', '“'],
  ['rdquo', '”'],
  ['hellip', '…'],
  ['le', '≤'],
  ['ge', '≥'],
  ['ne', '≠'],
  ['approx', '≈'],
  ['asymp', '≈'],
  ['equiv', '≡'],
  ['plusmn', '±'],
  ['times', '×'],
  ['divide', '÷'],
  ['minus', '−'],
  ['middot', '·'],
  ['deg', '°'],
  ['prime', '′'],
  ['Prime', '″'],
  ['micro', 'µ'],
  ['para', '¶'],
  ['sect', '§'],
  ['bull', '•'],
  ['copy', '©'],
  ['reg', '®'],
  ['trade', '™'],
  ['infin', '∞'],
  ['sum', '∑'],
  ['prod', '∏'],
  ['radic', '√'],
  ['int', '∫'],
  ['part', '∂'],
  ['nabla', '∇'],
  ['forall', '∀'],
  ['exist', '∃'],
  ['empty', '∅'],
  ['isin', '∈'],
  ['notin', '∉'],
  ['sub', '⊂'],
  ['sup', '⊃'],
  ['sube', '⊆'],
  ['supe', '⊇'],
  ['larr', '←'],
  ['rarr', '→'],
  ['harr', '↔'],
  ['uarr', '↑'],
  ['darr', '↓'],
  // Greek lowercase
  ['alpha', 'α'], ['beta', 'β'], ['gamma', 'γ'], ['delta', 'δ'],
  ['epsilon', 'ε'], ['zeta', 'ζ'], ['eta', 'η'], ['theta', 'θ'],
  ['iota', 'ι'], ['kappa', 'κ'], ['lambda', 'λ'], ['mu', 'μ'],
  ['nu', 'ν'], ['xi', 'ξ'], ['omicron', 'ο'], ['pi', 'π'],
  ['rho', 'ρ'], ['sigmaf', 'ς'], ['sigma', 'σ'], ['tau', 'τ'],
  ['upsilon', 'υ'], ['phi', 'φ'], ['chi', 'χ'], ['psi', 'ψ'],
  ['omega', 'ω'],
  // Greek uppercase
  ['Alpha', 'Α'], ['Beta', 'Β'], ['Gamma', 'Γ'], ['Delta', 'Δ'],
  ['Epsilon', 'Ε'], ['Zeta', 'Ζ'], ['Eta', 'Η'], ['Theta', 'Θ'],
  ['Iota', 'Ι'], ['Kappa', 'Κ'], ['Lambda', 'Λ'], ['Mu', 'Μ'],
  ['Nu', 'Ν'], ['Xi', 'Ξ'], ['Omicron', 'Ο'], ['Pi', 'Π'],
  ['Rho', 'Ρ'], ['Sigma', 'Σ'], ['Tau', 'Τ'], ['Upsilon', 'Υ'],
  ['Phi', 'Φ'], ['Chi', 'Χ'], ['Psi', 'Ψ'], ['Omega', 'Ω'],
]);

export function decodeHtmlEntities(str) {
  return String(str || '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, ent) => {
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const code = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (ent.startsWith('#')) {
      const code = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return ENTITY_MAP.get(ent) ?? ENTITY_MAP.get(ent.toLowerCase()) ?? full;
  });
}

export function stripHtmlAndXml(str) {
  const input = String(str || '');
  if (!input) return '';
  const cleaned = input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, ' $1 ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<\/?[a-zA-Z!/?][^>]*>/g, ' ');
  return decodeHtmlEntities(cleaned).replace(/\s+/g, ' ').trim();
}

export function extractXmlTagText(xml, tagName) {
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?(?<!\\/)>`, 'i');
  const closeRe = new RegExp(`</${tagName}\\s*>`, 'i');
  const mOpen = openRe.exec(xml);
  if (!mOpen) return '';
  const afterOpen = xml.slice(mOpen.index + mOpen[0].length);
  const mClose = closeRe.exec(afterOpen);
  if (!mClose) return '';
  return stripHtmlAndXml(afterOpen.slice(0, mClose.index));
}

export function extractXmlBlocks(xml, tagName) {
  const blocks = [];
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?(?<!\\/)>`, 'gi');
  const closeTag = `</${tagName}>`;
  const lower = xml.toLowerCase();
  let match;
  while ((match = openRe.exec(xml)) !== null) {
    const start = match.index + match[0].length;
    const end = lower.indexOf(closeTag.toLowerCase(), start);
    if (end === -1) break;
    blocks.push(xml.slice(start, end));
    openRe.lastIndex = end + closeTag.length;
  }
  return blocks;
}

export function detectTextLanguage(str, fallback = 'en') {
  const raw = String(str || '');
  if (!raw) return fallback;
  const text = raw.normalize('NFKC');
  const arabicChars = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const latinChars = (text.match(/[A-Za-z]/g) || []).length;
  const persianUrduChars = (text.match(/[پچژگےٹڈڑ]/g) || []).length;
  if (arabicChars > 0 && arabicChars >= latinChars * 0.4) {
    if (persianUrduChars > 0) return 'fa';
    return 'ar';
  }
  if (latinChars > 0 && latinChars > arabicChars) return 'en';
  return fallback;
}
