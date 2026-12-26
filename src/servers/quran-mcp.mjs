import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown } from '../core/citations.mjs';
import {
  normalizeUpstreamError,
  readResponseTextWithLimit,
  withUpstreamTimeout,
} from '../core/http-utils.mjs';
import { withConnectorResilience } from './connector-kit.mjs';

export const ALLOWED_QURAN_MCP_TOOLS = new Set([
  'search_quran',
  'fetch_quran',
  'search_tafsir',
  'fetch_tafsir',
]);

export const QURAN_ALLOWED_PATTERNS = [/^https:\/\/quran\.com\/\d{1,3}\/\d{1,3}$/];

const MAX_QURAN_RESPONSE_BYTES = 1_000_000;
let rpcCounter = 100;

function getQuranMcpUrl() {
  return resolveConnectorBaseUrl('QURAN_MCP_URL', 'https://quran.ai/mcp');
}

function parseSseJsonRpc(raw, expectedId) {
  const dataLines = String(raw || '')
    .split(/\r?\n/)
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
    .filter((l) => l && l !== '[DONE]');
  let fallback = null;
  for (let i = dataLines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(dataLines[i]);
      if (!parsed || typeof parsed !== 'object') continue;
      if (expectedId !== undefined && parsed.id === expectedId) return parsed;
      if (!fallback && ('result' in parsed || 'error' in parsed)) fallback = parsed;
    } catch {
      // Skip heartbeat or non-JSON SSE events
    }
  }
  if (fallback) return fallback;
  throw Object.assign(new Error('استجابة بثّ فارغة أو غير صالحة من خادم القرآن.'), { status: 502 });
}

export async function callQuranMcpTool(toolName, args, { timeoutMs = 12_000, signal } = {}) {
  if (!ALLOWED_QURAN_MCP_TOOLS.has(toolName)) {
    throw Object.assign(new Error(`أداة القرآن غير مسموحة في وضع القراءة فقط: ${toolName}`), { status: 403 });
  }
  const url = getQuranMcpUrl();
  const reqId = ++rpcCounter;
  try {
    return await withUpstreamTimeout(signal, timeoutMs, async (requestSignal) => {
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream',
          'User-Agent': 'BaitAlHikamh/0.3 (academic read-only research proxy)',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: reqId,
          method: 'tools/call',
          params: { name: toolName, arguments: args },
        }),
        signal: requestSignal,
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        throw Object.assign(new Error('رُفضت إعادة التوجيه من خادم القرآن.'), { status: 403, code: 'DISALLOWED_REDIRECT' });
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw Object.assign(new Error(`تعذّر الاتصال بخادم القرآن (${res.status}).`), { status: res.status });
      }
      const { text: raw } = await readResponseTextWithLimit(res, MAX_QURAN_RESPONSE_BYTES, { truncate: false });
      let payload;
      if (res.headers.get('content-type')?.includes('text/event-stream')) {
        payload = parseSseJsonRpc(raw, reqId);
      } else {
        payload = JSON.parse(raw);
      }
      if (payload.error || payload.result?.isError) {
        const msg = payload.error?.message || payload.result?.content?.[0]?.text || 'خطأ من خادم القرآن';
        throw Object.assign(new Error(String(msg).slice(0, 220)), { status: 502 });
      }
      const text = payload.result?.content?.[0]?.text || '{}';
      try {
        return JSON.parse(text);
      } catch {
        return { rawText: text };
      }
    });
  } catch (err) {
    const error = normalizeUpstreamError(err);
    if (error.status || signal?.aborted) throw error;
    throw Object.assign(new Error('تعذّر الاتصال بخادم القرآن والتفسير مؤقتًا.'), { status: 502 });
  }
}

function extractQuranEditionEntries(results) {
  const entries = [];
  if (Array.isArray(results)) {
    for (const item of results) {
      const text = String(item?.text || '').trim();
      if (!text) continue;
      entries.push({
        edition: String(item?.edition || item?.source || item?.edition_id || 'تفسير').trim(),
        text,
      });
    }
    return entries;
  }
  if (results && typeof results === 'object') {
    for (const [editionKey, value] of Object.entries(results)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          const text = String(item?.text || '').trim();
          if (!text) continue;
          entries.push({
            edition: String(item?.edition || item?.source || editionKey || 'تفسير').trim(),
            text,
          });
        }
      } else if (value && typeof value === 'object') {
        const text = String(value.text || '').trim();
        if (!text) continue;
        entries.push({
          edition: String(value.edition || value.source || editionKey || 'تفسير').trim(),
          text,
        });
      }
    }
  }
  return entries;
}

const PREFERRED_TAFSIRS = [
  ['ابن كثير', 'تفسير ابن كثير'],
  ['ibn kathir', 'تفسير ابن كثير'],
  ['الطبري', 'تفسير الطبري'],
  ['tabari', 'تفسير الطبري'],
  ['القرطبي', 'تفسير القرطبي'],
  ['qurtubi', 'تفسير القرطبي'],
  ['البغوي', 'تفسير البغوي'],
  ['baghawi', 'تفسير البغوي'],
  ['السعدي', 'تفسير السعدي'],
  ['saddi', 'تفسير السعدي'],
  ['saadi', 'تفسير السعدي'],
  ['التحرير والتنوير', 'التحرير والتنوير'],
  ['الميسر', 'التفسير الميسر'],
  ['muyassar', 'التفسير الميسر'],
];

function rankTafsirEdition(edition) {
  const lower = String(edition || '').toLowerCase();
  for (let i = 0; i < PREFERRED_TAFSIRS.length; i++) {
    if (lower.includes(PREFERRED_TAFSIRS[i][0].toLowerCase())) {
      return { rank: PREFERRED_TAFSIRS.length - i, label: PREFERRED_TAFSIRS[i][1] };
    }
  }
  const clean = String(edition || '').trim();
  return { rank: 0, label: clean && clean !== 'تفسير' ? clean : 'تفسير عربي' };
}

export const quranMcpConnector = {
  id: 'quran_mcp',
  nameAr: 'القرآن والتفسير (MCP)',
  groupAr: 'التراث العربي والدراسات الإسلامية',
  transport: 'mcp',
  languages: ['ar', 'en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'خادم Streamable HTTP MCP مجاني — مقيّد بأربع أدوات قراءة فقط',
  allowedCitationPatterns: QURAN_ALLOWED_PATTERNS,
  supportsOpen: true,
  supportedFilters: ['difficulty'],
  systemGuidance: 'للقرآن والتفسير: انقل الآيات بالرسم العثماني حرفيًا، ولا تستخدم إلا أدوات القراءة (quran_search / quran_tafsir)، وأثبت رقم السورة والآية مع الرابط.',
  async search({ query, limit = 5, surah = null, signal, cache }) {
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery) return { items: [], totalHits: 0, cached: false, latencyMs: 0 };
    const args = { query: cleanQuery };
    if (Number.isInteger(surah) && surah >= 1 && surah <= 114) args.surah = surah;
    const res = await withConnectorResilience({
      id: 'quran_mcp',
      cache,
      cacheKey: `quran:search:${JSON.stringify(args)}`,
      ttlMs: 10 * 60_000,
      signal,
      fetcher: async (upstreamSignal) => {
        // Do NOT pass `limit` — quran.ai/mcp rejects unexpected keyword arguments
        const data = await callQuranMcpTool('search_quran', args, { signal: upstreamSignal || signal });
        const rows = Array.isArray(data?.results) ? data.results.slice(0, 8) : [];
        const items = rows.map((r) => {
          const sNum = Number(r.surah);
          const aNum = Number(r.ayah);
          const ayahKey = r.ayah_key || `${sNum}:${aNum}`;
          const url = Number.isInteger(sNum) && Number.isInteger(aNum) ? `https://quran.com/${sNum}/${aNum}` : null;
          const title = `القرآن الكريم — آية ${ayahKey}`;
          const text = String(r.text || '').trim();
          return {
            id: `quran_mcp:${ayahKey}`,
            recordId: ayahKey,
            serverId: 'quran_mcp',
            serverNameAr: 'القرآن والتفسير',
            title,
            originalTitle: title,
            author: '',
            year: '',
            venue: 'القرآن الكريم',
            lang: 'ar',
            layer: 'main',
            text,
            originalText: text,
            openAccess: true,
            canOpenFull: true,
            identifiers: { ayahKey, surah: sNum, ayah: aNum },
            citation: buildCitationMarkdown(title, url, QURAN_ALLOWED_PATTERNS),
            sourceType: 'search_hit',
            contentDepth: 'abstract_only',
          };
        });
        return { items, totalHits: rows.length };
      },
    });
    return { ...res, items: res.items.slice(0, limit) };
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    if (!/^\d{1,3}:\d{1,3}$/.test(cleanId)) {
      throw Object.assign(new Error('مرجع الآية غير صالح (الصيغة المطلوبة: سورة:آية مثل 2:153).'), { status: 400 });
    }
    const [surahStr, ayahStr] = cleanId.split(':');
    return withConnectorResilience({
      id: 'quran_mcp',
      cache,
      cacheKey: `quran:tafsir:${cleanId}`,
      ttlMs: 15 * 60_000,
      asRecord: true,
      signal,
      fetcher: async (upstreamSignal) => {
        const effectiveSignal = upstreamSignal || signal;
        const [ayahSettled, tafsirSettled] = await Promise.allSettled([
          callQuranMcpTool('fetch_quran', { ayahs: cleanId }, { signal: effectiveSignal }),
          callQuranMcpTool('fetch_tafsir', { ayahs: cleanId, editions: 'ar' }, { signal: effectiveSignal }),
        ]);
        if (effectiveSignal?.aborted) {
          throw normalizeUpstreamError(effectiveSignal.reason || new DOMException('Aborted', 'AbortError'));
        }
        const ayahErr = ayahSettled.status === 'rejected' ? ayahSettled.reason : null;
        const tafsirErr = tafsirSettled.status === 'rejected' ? tafsirSettled.reason : null;
        if (ayahErr && tafsirErr) {
          throw ayahErr;
        }
        const ayahRes = ayahSettled.status === 'fulfilled' ? ayahSettled.value : {};
        const tafsirRes = tafsirSettled.status === 'fulfilled' ? tafsirSettled.value : {};
        const url = `https://quran.com/${Number(surahStr)}/${Number(ayahStr)}`;
        const ayahList = extractQuranEditionEntries(ayahRes?.results);
        const ayahText = ayahList.length
          ? ayahList.map((e) => e.text).join('\n')
          : String(ayahRes?.text || ayahRes?.rawText || '').trim();
        const tafsirList = extractQuranEditionEntries(tafsirRes?.results)
          .map((t, idx) => {
            const ranked = rankTafsirEdition(t.edition);
            return { ...t, idx, rank: ranked.rank, label: ranked.label };
          })
          .sort((a, b) => (b.rank - a.rank) || (a.idx - b.idx));
        const tafsirEntries = tafsirList.length
          ? tafsirList.slice(0, 4).map((t) => `[${t.label}]\n${t.text}`).join('\n\n')
          : String(tafsirRes?.text || tafsirRes?.rawText || '').trim();
        if (!ayahText && !tafsirEntries) {
          throw ayahErr || tafsirErr || Object.assign(new Error('تعذّر استخراج نص الآية أو تفسيرها من خادم القرآن.'), { status: 502 });
        }
        const title = `القرآن الكريم — آية ${cleanId}`;
        // Never conflate human tafsir with the Quranic verse text in bodyText
        const bodyText = ayahText || 'تعذّر جلب نص الآية من خادم القرآن — أُرفق التفسير في قسم الملاحظات فقط.';
        return {
          id: `quran_mcp:${cleanId}`,
          recordId: cleanId,
          serverId: 'quran_mcp',
          serverNameAr: 'القرآن والتفسير',
          title,
          originalTitle: title,
          author: '',
          year: '',
          venue: 'القرآن الكريم',
          lang: 'ar',
          text: bodyText,
          originalText: bodyText,
          footnotes: tafsirEntries || '',
          contentDepth: ayahText ? 'full_text' : 'abstract_only',
          metadata: { ayahKey: cleanId, ayahMissing: !ayahText },
          citation: buildCitationMarkdown(title, url, QURAN_ALLOWED_PATTERNS),
        };
      },
    });
  },
};
