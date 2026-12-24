import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown } from '../core/citations.mjs';
import { normalizeUpstreamError, withUpstreamTimeout } from '../core/http-utils.mjs';

export const ALLOWED_QURAN_MCP_TOOLS = new Set([
  'search_quran',
  'fetch_quran',
  'search_tafsir',
  'fetch_tafsir',
]);

export const QURAN_ALLOWED_PATTERNS = [/^https:\/\/quran\.com\/\d{1,3}\/\d{1,3}$/];

let rpcCounter = 100;

function getQuranMcpUrl() {
  return resolveConnectorBaseUrl('QURAN_MCP_URL', 'https://quran.ai/mcp');
}

export async function callQuranMcpTool(toolName, args, { timeoutMs = 12_000, signal } = {}) {
  if (!ALLOWED_QURAN_MCP_TOOLS.has(toolName)) {
    throw Object.assign(new Error(`أداة القرآن غير مسموحة في وضع القراءة فقط: ${toolName}`), { status: 403 });
  }
  const url = getQuranMcpUrl();
  try {
    return await withUpstreamTimeout(signal, timeoutMs, async (requestSignal) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream',
          'User-Agent': 'BaitAlHikamh/0.3 (academic read-only research proxy)',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++rpcCounter,
          method: 'tools/call',
          params: { name: toolName, arguments: args },
        }),
        signal: requestSignal,
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw Object.assign(new Error(`تعذّر الاتصال بخادم القرآن (${res.status}).`), { status: res.status });
      }
      const raw = await res.text();
      let payload;
      if (res.headers.get('content-type')?.includes('text/event-stream')) {
        const last = raw.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean).at(-1);
        payload = JSON.parse(last || '{}');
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
    const cacheKey = `quran:search:${JSON.stringify(args)}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, items: hit.items.slice(0, limit), cached: true, latencyMs: 0 };

    const started = Date.now();
    // Do NOT pass `limit` — quran.ai/mcp rejects unexpected keyword arguments
    const data = await callQuranMcpTool('search_quran', args, { signal });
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
        sourceType: 'opened',
        contentDepth: 'full_text',
      };
    });
    const out = { items, totalHits: rows.length, cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return { ...out, items: items.slice(0, limit) };
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    if (!/^\d{1,3}:\d{1,3}$/.test(cleanId)) {
      throw Object.assign(new Error('مرجع الآية غير صالح (الصيغة المطلوبة: سورة:آية مثل 2:153).'), { status: 400 });
    }
    const [surahStr, ayahStr] = cleanId.split(':');
    const cacheKey = `quran:tafsir:${cleanId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const [ayahRes, tafsirRes] = await Promise.all([
      callQuranMcpTool('fetch_quran', { ayahs: cleanId }, { signal }).catch(() => ({})),
      callQuranMcpTool('fetch_tafsir', { ayahs: cleanId, editions: 'ar' }, { signal }).catch(() => ({})),
    ]);
    const url = `https://quran.com/${Number(surahStr)}/${Number(ayahStr)}`;
    const ayahList = extractQuranEditionEntries(ayahRes?.results);
    const ayahText = ayahList.length
      ? ayahList.map((e) => e.text).join('\n')
      : String(ayahRes?.text || ayahRes?.rawText || '').trim();
    const tafsirList = extractQuranEditionEntries(tafsirRes?.results);
    const tafsirEntries = tafsirList.length
      ? tafsirList.slice(0, 4).map((t) => `[${t.edition}]\n${t.text}`).join('\n\n')
      : String(tafsirRes?.text || tafsirRes?.rawText || '').trim();
    const title = `القرآن الكريم — آية ${cleanId}`;
    const record = {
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
      text: ayahText || tafsirEntries || 'تعذّر استخراج نص الآية.',
      originalText: ayahText || tafsirEntries || 'تعذّر استخراج نص الآية.',
      footnotes: tafsirEntries || '',
      contentDepth: 'full_text',
      metadata: { ayahKey: cleanId },
      citation: buildCitationMarkdown(title, url, QURAN_ALLOWED_PATTERNS),
    };
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};
