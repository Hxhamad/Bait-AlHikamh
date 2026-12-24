import { setTimeout as delay } from 'node:timers/promises';

export const DEFAULT_USER_AGENT = 'BaitAlHikamh/0.3 (academic read-only research proxy; https://github.com/Hxhamad/Bait-AlHikamh)';

export function sanitizeErrorText(msg, secretToRedact = '') {
  let out = String(msg || 'حدث خطأ غير متوقع');
  if (secretToRedact) {
    out = out.split(secretToRedact).join('[REDACTED]');
  }
  return out
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\bToken\s+[A-Za-z0-9._-]{8,}/gi, 'Token [REDACTED]')
    .replace(/api_key=[A-Za-z0-9._-]{6,}/gi, 'api_key=[REDACTED]')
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

export async function fetchTextSafe(url, init = {}, {
  timeoutMs = 12_000,
  signal,
  label = 'المصدر الأكاديمي',
  secretToRedact = '',
  maxBytes = 2_500_000,
} = {}) {
  try {
    return await withUpstreamTimeout(signal, timeoutMs, async (requestSignal) => {
      const res = await fetch(url, {
        ...init,
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          ...(init.headers || {}),
        },
        signal: requestSignal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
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
      const text = await res.text();
      if (text.length > maxBytes) {
        return { text: text.slice(0, maxBytes), status: res.status, headers: res.headers, truncated: true };
      }
      return { text, status: res.status, headers: res.headers, truncated: false };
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

function isUrlMatchingAllowlist(urlStr, allowedUrlRe) {
  try {
    const u = new URL(urlStr);
    const isLocalHttp = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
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
} = {}) {
  let currentUrl = String(url || '').trim();
  if (!isUrlMatchingAllowlist(currentUrl, allowedUrlRe)) {
    throw Object.assign(new Error(`رابط ${label} غير مسموح به أمنيًا.`), { status: 403, code: 'DISALLOWED_HOST' });
  }
  try {
    return await withUpstreamTimeout(signal, timeoutMs, async (requestSignal) => {
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const res = await fetch(currentUrl, {
          ...init,
          redirect: 'manual',
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            ...(init.headers || {}),
          },
          signal: requestSignal,
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          await res.body?.cancel().catch(() => {});
          if (!loc || hop >= maxRedirects) {
            throw Object.assign(new Error(`تجاوز ${label} حدّ إعادة التوجيه المسموح.`), { status: 502, code: 'REDIRECT_LIMIT' });
          }
          let nextUrl;
          try {
            nextUrl = new URL(loc, currentUrl).toString();
          } catch {
            throw Object.assign(new Error(`عنوان إعادة التوجيه من ${label} غير صالح.`), { status: 502, code: 'INVALID_REDIRECT' });
          }
          if (!isUrlMatchingAllowlist(nextUrl, allowedUrlRe)) {
            throw Object.assign(new Error(`رُفضت إعادة التوجيه من ${label} لنطاق غير معتمد.`), { status: 403, code: 'DISALLOWED_REDIRECT' });
          }
          currentUrl = nextUrl;
          continue;
        }
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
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
        // Stream-read up to maxBytes to avoid buffering oversized upstream bodies in memory
        let text = '';
        let truncated = false;
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let bytesRead = 0;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              bytesRead += value.byteLength;
              if (bytesRead > maxBytes) {
                const keep = Math.max(0, value.byteLength - (bytesRead - maxBytes));
                if (keep > 0) text += decoder.decode(value.subarray(0, keep), { stream: true });
                truncated = true;
                await reader.cancel().catch(() => {});
                break;
              }
              text += decoder.decode(value, { stream: true });
            }
            text += decoder.decode();
          } finally {
            reader.releaseLock();
          }
        } else {
          const raw = await res.text();
          truncated = raw.length > maxBytes;
          text = truncated ? raw.slice(0, maxBytes) : raw;
        }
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
    return ENTITY_MAP.get(ent.toLowerCase()) ?? full;
  });
}

export function stripHtmlAndXml(str) {
  const input = String(str || '');
  if (!input) return '';
  let out = '';
  let inTag = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '<') {
      inTag = true;
      out += ' ';
      continue;
    }
    if (ch === '>') {
      inTag = false;
      continue;
    }
    if (!inTag) out += ch;
  }
  return decodeHtmlEntities(out).replace(/\s+/g, ' ').trim();
}

export function extractXmlTagText(xml, tagName) {
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?>`, 'i');
  const closeRe = new RegExp(`</${tagName}>`, 'i');
  const mOpen = openRe.exec(xml);
  if (!mOpen) return '';
  const afterOpen = xml.slice(mOpen.index + mOpen[0].length);
  const mClose = closeRe.exec(afterOpen);
  if (!mClose) return '';
  return stripHtmlAndXml(afterOpen.slice(0, mClose.index));
}

export function extractXmlBlocks(xml, tagName) {
  const blocks = [];
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?>`, 'gi');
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
  const text = String(str || '');
  if (!text) return fallback;
  const arabicChars = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const latinChars = (text.match(/[A-Za-z]/g) || []).length;
  if (arabicChars > 0 && arabicChars >= latinChars * 0.4) return 'ar';
  return fallback;
}
