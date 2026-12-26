import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown, trimLabelAtBoundary } from '../core/citations.mjs';
import {
  decodeHtmlEntities,
  detectTextLanguage,
  extractXmlBlocks,
  extractXmlTagText,
  fetchJsonSafe,
  fetchTextSafe,
  fetchTextWithAllowedHosts,
  stripHtmlAndXml,
} from '../core/http-utils.mjs';
import { formatAuthors, makeEvidenceItem, mapIso639Lang, withConnectorResilience } from './connector-kit.mjs';
import { cleanGutenbergPlainText, cleanInternetArchiveOcrText, extractInternetArchiveOcrWithPage, scoreOcrReadability, stripBoilerplateAndOrderForms } from './fulltext-kit.mjs';

const GUTENBERG_URL_RE = /^https:\/\/www\.gutenberg\.org\/ebooks\/\d+$/;
const TURATH_URL_RE = /^https:\/\/app\.turath\.io\/book\/\d+(?:\?page=\d+)?$/;
const IA_URL_RE = /^https:\/\/archive\.org\/details\/[A-Za-z0-9._-]+(?:\/page\/n?\d+(?:\/mode\/1up)?)?$/;

function isAllowedGutenbergTxtUrl(urlStr) {
  const candidate = String(urlStr || '').trim();
  if (!candidate) return false;
  const override = (process.env.GUTENBERG_TXT_URL || '').trim().replace(/\/$/, '');
  if (override && candidate.startsWith(`${override}/`)) return true;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    if (h !== 'www.gutenberg.org' && h !== 'aleph.gutenberg.org' && h !== 'gutenberg.pglaf.org') return false;
    return /^\/(?:cache\/epub\/\d+\/pg\d+|files\/\d+\/[^\s<>"]+|dirs\/[^\s<>"]+)\.txt(?:\.utf-8)?$/i.test(u.pathname);
  } catch {
    return false;
  }
}

function isAllowedIaDownloadUrl(urlStr) {
  const candidate = String(urlStr || '').trim();
  if (!candidate) return false;
  const apiOverride = (process.env.INTERNET_ARCHIVE_API_URL || '').trim().replace(/\/$/, '');
  if (apiOverride && candidate.startsWith(`${apiOverride}/`)) return true;
  const insideOverride = (process.env.INTERNET_ARCHIVE_INSIDE_URL || '').trim().replace(/\/$/, '');
  if (insideOverride && candidate.startsWith(`${insideOverride}/`)) return true;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    if (h === 'archive.org') {
      return /^\/(?:download|metadata|serve)\/[^\s<>"]+$/i.test(u.pathname);
    }
    return /^[a-z0-9-]+\.(?:[a-z0-9-]+\.)?archive\.org$/i.test(h);
  } catch {
    return false;
  }
}

function parseTurathMeta(rawMeta) {
  if (!rawMeta) return {};
  if (typeof rawMeta === 'object') return rawMeta;
  try {
    return JSON.parse(String(rawMeta));
  } catch {
    return {};
  }
}

function extractGutenbergEntry(entryXml) {
  const idText = extractXmlTagText(entryXml, 'id');
  const m = idText.match(/\/ebooks\/(\d+)(?:\.opds)?$/);
  if (!m) return null;
  const ebookId = m[1];
  const title = extractXmlTagText(entryXml, 'title') || `Project Gutenberg #${ebookId}`;
  const contentAuthor = extractXmlTagText(entryXml, 'content');
  const authorBlock = extractXmlBlocks(entryXml, 'author')[0] || '';
  const authorTagName = authorBlock ? extractXmlTagText(authorBlock, 'name') : '';
  const author = (contentAuthor && contentAuthor !== 'Project Gutenberg' ? contentAuthor : authorTagName).trim();
  return { ebookId, title, author };
}

export const gutenbergConnector = {
  id: 'gutenberg',
  nameAr: 'مشروع غوتنبرغ (كتب كلاسيكية كاملة)',
  groupAr: 'الكتب والمقررات المفتوحة',
  transport: 'rest',
  languages: ['en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — يتيح النص الكامل UTF-8 لأكثر من 70,000 كتاب في الملكية العامة',
  allowedCitationPatterns: [GUTENBERG_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لمشروع غوتنبرغ: مكتبة كتب كلاسيكية في الملكية العامة (فلسفة، تاريخ، أدب، علوم قديمة). استخدم مصطلحات إنجليزية دقيقة وافتح الكتاب عبر academic_open لاستخلاص الفصول ذات الصلة.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('GUTENBERG_OPDS_URL', 'https://www.gutenberg.org');
    const cleanQuery = String(query || '').trim();
    const maxRows = Math.min(Math.max(Number(limit) || 5, 1), 8);
    return withConnectorResilience({
      id: 'gutenberg',
      cache,
      cacheKey: `gutenberg:s:${cleanQuery}:${maxRows}`,
      ttlMs: 15 * 60_000,
      minIntervalMs: 250,
      signal,
      fetcher: async () => {
        const { text: xml } = await fetchTextSafe(
          `${base}/ebooks/search.opds/?query=${encodeURIComponent(cleanQuery)}`,
          { headers: { Accept: 'application/atom+xml, application/xml, text/xml' } },
          { label: 'Project Gutenberg', signal, timeoutMs: 14_000 }
        );
        const entries = extractXmlBlocks(xml, 'entry');
        const items = [];
        for (const entryXml of entries) {
          if (items.length >= maxRows) break;
          const parsed = extractGutenbergEntry(entryXml);
          if (!parsed) continue;
          const { ebookId, title, author } = parsed;
          cache?.set(`gutenberg:meta:${ebookId}`, { title, author }, 30 * 60_000);
          const url = `https://www.gutenberg.org/ebooks/${ebookId}`;
          items.push(makeEvidenceItem({
            id: `gutenberg:${ebookId}`,
            recordId: ebookId,
            serverId: 'gutenberg',
            serverNameAr: 'غوتنبرغ',
            title,
            author,
            venue: 'Project Gutenberg',
            lang: detectTextLanguage(`${title} ${author}`, 'en'),
            text: `${title}${author ? ` — ${author}` : ''} (Project Gutenberg #${ebookId}).`,
            openAccess: true,
            canOpenFull: true,
            contentDepth: 'metadata_only',
            identifiers: { gutenbergId: ebookId },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)} (Gutenberg #${ebookId})`, url, [GUTENBERG_URL_RE]),
          }));
        }
        return { items, totalHits: items.length };
      },
    });
  },
  async open({ id, query = '', signal, cache }) {
    const ebookId = String(id || '').trim();
    if (!/^\d{1,7}$/.test(ebookId)) {
      throw Object.assign(new Error('معرّف كتاب غوتنبرغ غير صالح.'), { status: 400 });
    }
    const opdsBase = resolveConnectorBaseUrl('GUTENBERG_OPDS_URL', 'https://www.gutenberg.org');
    const txtBase = resolveConnectorBaseUrl('GUTENBERG_TXT_URL', 'https://www.gutenberg.org');
    const cleanQuery = String(query || '').trim();
    return withConnectorResilience({
      id: 'gutenberg',
      cache,
      cacheKey: `gutenberg:o:${ebookId}:${cleanQuery.toLowerCase().slice(0, 80)}`,
      ttlMs: 20 * 60_000,
      minIntervalMs: 250,
      asRecord: true,
      signal,
      fetcher: async () => {
        let meta = cache?.get(`gutenberg:meta:${ebookId}`) || null;
        if (!meta) {
          try {
            const { text: opdsXml } = await fetchTextSafe(
              `${opdsBase}/ebooks/${ebookId}.opds`,
              { headers: { Accept: 'application/atom+xml, application/xml, text/xml' } },
              { label: 'Project Gutenberg', signal, timeoutMs: 10_000 }
            );
            const rawTitle = extractXmlTagText(opdsXml, 'title') || `Project Gutenberg #${ebookId}`;
            const authorBlock = extractXmlBlocks(opdsXml, 'author')[0] || '';
            const authorTagName = authorBlock ? extractXmlTagText(authorBlock, 'name') : '';
            const byMatch = rawTitle.match(/^(.+?)\s+by\s+(.+)$/i);
            const title = (authorTagName ? rawTitle : (byMatch ? byMatch[1] : rawTitle)).trim() || rawTitle;
            const author = (authorTagName || (byMatch ? byMatch[2] : '')).trim();
            meta = { title, author };
            cache?.set(`gutenberg:meta:${ebookId}`, meta, 30 * 60_000);
          } catch (err) {
            if (signal?.aborted) throw err;
            meta = { title: `Project Gutenberg #${ebookId}`, author: '' };
          }
        }

        const txtUrl = `${txtBase}/cache/epub/${ebookId}/pg${ebookId}.txt`;
        const { text: rawTxt, truncated } = await fetchTextWithAllowedHosts(
          txtUrl,
          isAllowedGutenbergTxtUrl,
          {},
          { label: 'Project Gutenberg', signal, timeoutMs: 15_000, maxBytes: 1_500_000 }
        );
        const cleanedText = cleanGutenbergPlainText(rawTxt, { query: cleanQuery, maxChars: 12_000 });
        const hasFull = cleanedText.length >= 100;
        const url = `https://www.gutenberg.org/ebooks/${ebookId}`;
        return {
          id: `gutenberg:${ebookId}`,
          recordId: ebookId,
          serverId: 'gutenberg',
          serverNameAr: 'غوتنبرغ',
          title: meta.title,
          originalTitle: meta.title,
          author: meta.author,
          year: '',
          venue: 'Project Gutenberg',
          lang: detectTextLanguage(`${meta.title} ${cleanedText.slice(0, 600)}`, 'en'),
          text: hasFull ? cleanedText : 'تعذّر استخراج نص مقروء من هذا الكتاب في مشروع غوتنبرغ.',
          originalText: hasFull ? cleanedText : 'تعذّر استخراج نص مقروء من هذا الكتاب في مشروع غوتنبرغ.',
          contentDepth: hasFull ? 'full_text' : 'metadata_only',
          ...(hasFull ? { fullTextSource: 'gutenberg_txt' } : {}),
          footnotes: hasFull
            ? `نص كامل مستخرج من نسخة UTF-8 في مشروع غوتنبرغ${cleanQuery ? ' مع انتقاء الفصول الأقرب للاستعلام' : ''}${truncated ? ' (مقتطع عند حد الحجم الآمن)' : ''}.`
            : '',
          metadata: { gutenbergId: ebookId },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(meta.title, 72)} (Gutenberg #${ebookId})`, url, [GUTENBERG_URL_RE]),
        };
      },
    });
  },
};

export const turathConnector = {
  id: 'turath',
  nameAr: 'تراث (مكتبة التراث العربي — JSON)',
  groupAr: 'التراث العربي والدراسات الإسلامية',
  transport: 'rest',
  languages: ['ar'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — واجهة JSON سريعة للكتب التراثية العربية وصفحاتها (احتياط ومساند للشاملة)',
  allowedCitationPatterns: [TURATH_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لتراث: مكتبة عربية كلاسيكية سريعة بصيغة JSON. استخدم الكلمات العربية المجردة، وافتح الصفحة عبر academic_open بالمعرّف book_id:page_id، وميّز الجزء ورقم الصفحة والعناوين الفرعية.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('TURATH_API_URL', 'https://api.turath.io');
    const cleanQuery = String(query || '').trim();
    const maxRows = Math.min(Math.max(Number(limit) || 5, 1), 8);
    const params = new URLSearchParams({ q: cleanQuery, ver: '3' });
    return withConnectorResilience({
      id: 'turath',
      cache,
      cacheKey: `turath:s:${cleanQuery}:${maxRows}`,
      ttlMs: 5 * 60_000,
      minIntervalMs: 300,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}/search?${params.toString()}`, {}, { label: 'Turath', signal, timeoutMs: 12_000 });
        const rows = Array.isArray(data?.data) ? data.data.slice(0, maxRows) : [];
        const items = [];
        for (const row of rows) {
          const bookId = String(row?.book_id || '').trim();
          const meta = parseTurathMeta(row?.meta);
          const pageId = String(meta.page_id ?? meta.page ?? '1').trim();
          if (!/^\d{1,8}$/.test(bookId) || !/^\d{1,7}$/.test(pageId)) continue;
          const bookName = stripHtmlAndXml(meta.book_name || `كتاب #${bookId}`);
          const authorName = stripHtmlAndXml(meta.author_name || '');
          const snippet = stripHtmlAndXml(row?.snip || '');
          const vol = meta.vol ? String(meta.vol) : '';
          const page = meta.page ? String(meta.page) : pageId;
          const locLabel = vol ? `${vol}/${page}` : `ص ${page}`;
          const url = `https://app.turath.io/book/${bookId}?page=${pageId}`;
          items.push(makeEvidenceItem({
            id: `turath:${bookId}:${pageId}`,
            recordId: `${bookId}:${pageId}`,
            serverId: 'turath',
            serverNameAr: 'تراث',
            title: bookName,
            author: authorName,
            venue: `تراث (${locLabel})`,
            lang: 'ar',
            text: snippet || bookName,
            openAccess: true,
            canOpenFull: true,
            contentDepth: 'abstract_only',
            identifiers: { bookId, pageId, vol, page },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(bookName, 72)} (${locLabel})`, url, [TURATH_URL_RE]),
          }));
        }
        return { items, totalHits: Number(data?.count || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const m = String(id || '').trim().match(/^(\d{1,8}):(\d{1,7})$/);
    if (!m) {
      throw Object.assign(new Error('معرّف صفحة تراث غير صالح (المتوقع book_id:page_id).'), { status: 400 });
    }
    const [, bookId, pageId] = m;
    const base = resolveConnectorBaseUrl('TURATH_API_URL', 'https://api.turath.io');
    return withConnectorResilience({
      id: 'turath',
      cache,
      cacheKey: `turath:o:${bookId}:${pageId}`,
      ttlMs: 15 * 60_000,
      minIntervalMs: 300,
      asRecord: true,
      signal,
      fetcher: async () => {
        const params = new URLSearchParams({ book_id: bookId, pg: pageId, ver: '3' });
        const { data } = await fetchJsonSafe(`${base}/page?${params.toString()}`, {}, { label: 'Turath', signal, timeoutMs: 12_000 });
        const meta = parseTurathMeta(data?.meta);
        const bookName = stripHtmlAndXml(meta.book_name || `كتاب #${bookId}`);
        const authorName = stripHtmlAndXml(meta.author_name || '');
        const vol = meta.vol ? String(meta.vol) : '';
        const page = meta.page ? String(meta.page) : pageId;
        const headings = Array.isArray(meta.headings) ? meta.headings.map((h) => stripHtmlAndXml(h)).filter(Boolean) : [];
        const rawText = decodeHtmlEntities(String(data?.text || '')
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/p>/gi, '\n\n')
          .replace(/<[^>]+>/g, '')
          .replace(/\r\n/g, '\n'))
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        const hasFull = rawText.length >= 20;
        const locLabel = vol ? `${vol}/${page}` : `ص ${page}`;
        const notes = [
          vol ? `الجزء ${vol} · ص ${page}` : `ص ${page}`,
          headings.length ? `المسار: ${headings.join(' ← ')}` : '',
        ].filter(Boolean).join(' — ');
        const url = `https://app.turath.io/book/${bookId}?page=${pageId}`;
        return {
          id: `turath:${bookId}:${pageId}`,
          recordId: `${bookId}:${pageId}`,
          serverId: 'turath',
          serverNameAr: 'تراث',
          title: bookName,
          originalTitle: bookName,
          author: authorName,
          year: '',
          venue: `تراث (${locLabel})`,
          lang: 'ar',
          text: hasFull ? rawText : 'لا يتوفر نص لهذه الصفحة في مكتبة تراث.',
          originalText: hasFull ? rawText : 'لا يتوفر نص لهذه الصفحة في مكتبة تراث.',
          contentDepth: hasFull ? 'full_text' : 'abstract_only',
          ...(hasFull ? { fullTextSource: 'turath_page' } : {}),
          footnotes: notes,
          metadata: { bookId, pageId, vol, page, headings },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(bookName, 72)} (${locLabel})`, url, [TURATH_URL_RE]),
        };
      },
    });
  },
};

function normalizeIaField(val) {
  if (Array.isArray(val)) return val.map((x) => stripHtmlAndXml(x)).filter(Boolean).join(', ');
  return stripHtmlAndXml(val || '');
}

function detectIaLang(rawLang, textSample) {
  const mapped = mapIso639Lang(rawLang);
  if (mapped) return mapped;
  return detectTextLanguage(textSample, 'en');
}

function sanitizeIaQuery(raw) {
  let s = String(raw || '');
  // Preserve valid balanced quoted phrases while stripping dangerous Lucene metacharacters
  const phrases = [];
  s = s.replace(/"([^"]{2,80})"/g, (_m, inner) => {
    const cleanInner = inner.replace(/[()[\]{}^~*?:\\/+!&]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanInner) return ' ';
    const idx = phrases.push(`"${cleanInner}"`) - 1;
    return ` __PHRASE_${idx}__ `;
  });
  s = s
    .replace(/[()[\]{}"'^~*?:\\/+!&]/g, ' ')
    .replace(/(^|\s)-(?=\s|$)/g, ' ')
    .replace(/\b(?:AND|OR|NOT)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.replace(/__PHRASE_(\d+)__/g, (_m, idx) => phrases[Number(idx)] || '').replace(/\s+/g, ' ').trim();
}

function isAllowedIaHost(host) {
  return /^[a-z0-9-]+\.(?:[a-z0-9-]+\.)?archive\.org$/i.test(String(host || '').trim());
}

function extractJsonpObject(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return null;
  if (s.startsWith('{')) {
    try { return JSON.parse(s); } catch { /* fall through */ }
  }
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace <= firstBrace) return null;
  return JSON.parse(s.slice(firstBrace, lastBrace + 1));
}

const IA_TRUSTED_COLLECTIONS = new Set([
  'americana', 'university_press', 'biodiversity', 'arxiv', 'gutenberg',
  'europeanlibraries', 'torontouniversity', 'mitpress', 'oxford', 'cambridge',
  'arabic_books', 'arabicbooks', 'islamic', 'islamicstudies', 'alazhar',
  'alexandrina', 'bibliothecaalexandrina', 'digitallibraryindia', 'medicalheritagelibrary',
  'toronto', 'california', 'cornell', 'harvard', 'princeton', 'yale', 'stanford',
  'smithsonian', 'library_of_congress', 'nationallibraryofscotland', 'wellcomelibrary',
]);

const IA_EXPLICIT_GOV_RE = /\b(?:cia|foia|declassified|espionage|intelligence\s+agency|intelligence\s+community|cold\s+war)\b|استخبارات|مخابرات|سري\s+للغاية|وثائق\s+مفرج/i;
const IA_SLOP_TITLE_RE = /\b(?:canon|copilot\s+essay|god\s+dammit|self-?published|fan\s*fiction|conspiracy)\b/i;

function scoreIaDocument(doc, queryTerms = [], { rawQuery = '' } = {}) {
  const title = normalizeIaField(doc?.title).toLowerCase();
  const subjectsRaw = doc?.subject;
  const subjects = (Array.isArray(subjectsRaw) ? subjectsRaw.join(' ') : String(subjectsRaw || '')).toLowerCase();
  const desc = normalizeIaField(doc?.description).toLowerCase();
  const publisher = normalizeIaField(doc?.publisher).trim();
  const collections = (Array.isArray(doc?.collection) ? doc.collection : [doc?.collection]).filter(Boolean).map((c) => String(c).toLowerCase());
  const downloads = Math.max(0, Number(doc?.downloads) || 0);
  const year = Number.parseInt(normalizeIaField(doc?.year).slice(0, 4), 10) || 0;
  const addedStr = String(doc?.addeddate || doc?.publicdate || '').trim();
  const addedTs = addedStr ? Date.parse(addedStr) : NaN;
  const currentYear = new Date().getFullYear();
  const isRecentUpload = (Number.isFinite(addedTs) && (Date.now() - addedTs) < 540 * 86_400_000)
    || year >= currentYear - 1;
  const ocrStr = String(doc?.ocr || '').trim();

  let score = 0;
  let titleHits = 0;
  let subjectHits = 0;
  let descHits = 0;
  for (const term of queryTerms) {
    const t = term.toLowerCase();
    if (title.includes(t)) {
      titleHits += 1;
      score += 6;
    }
    if (subjects.includes(t)) {
      subjectHits += 1;
      score += 4;
    } else if (desc.includes(t)) {
      descHits += 1;
      score += 1;
    }
  }
  const cleanPhrase = String(rawQuery || '').replace(/"/g, '').trim().toLowerCase();
  if (cleanPhrase && cleanPhrase.includes(' ') && (title.includes(cleanPhrase) || subjects.includes(cleanPhrase))) {
    score += 6;
  }
  if (queryTerms.length > 0 && titleHits === 0 && subjectHits === 0 && descHits === 0) {
    score -= 5;
  }

  // Provenance / authority signals
  const hasTrustedCollection = collections.some((c) => IA_TRUSTED_COLLECTIONS.has(c) || /university|library|museum|press|archive_of|academic|islamic|arabic/i.test(c));
  if (hasTrustedCollection) score += 4;
  if (publisher) score += 2;
  if (downloads > 0) score += Math.min(8, Math.log10(downloads + 1) * 2);

  // Neutral OCR quality nudge (NEVER penalize classic ABBYY monographs below empty OCR uploads!)
  if (/tesseract\s*5/i.test(ocrStr)) score += 2;
  else if (/tesseract\s*4/i.test(ocrStr)) score += 1;

  // Detect likely unvetted recent self-uploads ("AI slop")
  const looksLikeUnvettedSlop = (isRecentUpload && !publisher && downloads < 20 && !ocrStr && !hasTrustedCollection)
    || (!hasTrustedCollection && !publisher && IA_SLOP_TITLE_RE.test(title));
  if (looksLikeUnvettedSlop) score -= 6;

  const isGovMemo = collections.some((c) => c === 'cia-readingroom' || c === 'foia');
  if (isGovMemo && !IA_EXPLICIT_GOV_RE.test(rawQuery)) score -= 12;

  const sourceTier = (hasTrustedCollection || publisher || downloads >= 100 || ocrStr) && !looksLikeUnvettedSlop
    ? 'archival'
    : 'unvetted_upload';
  return { score: Number(score.toFixed(2)), sourceTier };
}

function filterQueryForBookLang(query, bookLang) {
  const clean = String(query || '').trim();
  if (!clean) return '';
  const hasArabic = /[\u0600-\u06FF]/.test(clean);
  // Preserve Greek/math symbols and 1-char uppercase technical variables (e.g. C, R, α, β, λ, π)
  const latinTokens = clean.match(/[A-Za-z0-9\u0370-\u03FF\u2200-\u22FF][A-Za-z0-9'\u0370-\u03FF\u2200-\u22FF-]{0,}/g)
    ?.filter((t) => t.length >= 2 || /^[A-Z\u0370-\u03FF\u2200-\u22FF]$/.test(t)) || [];
  if (bookLang !== 'ar' && hasArabic && latinTokens.length > 0) {
    return [...new Set(latinTokens)].slice(0, 10).join(' ');
  }
  const arabicTokens = clean.match(/[\u0600-\u06FF]{2,}/g) || [];
  if (bookLang === 'ar' && hasArabic && latinTokens.length > 0 && arabicTokens.length > 0) {
    return [...new Set(arabicTokens)].slice(0, 10).join(' ');
  }
  return clean;
}

export const internetArchiveConnector = {
  id: 'internet_archive',
  nameAr: 'أرشيف الإنترنت (كتب ومخطوطات رقمية)',
  groupAr: 'الكتب والمقررات المفتوحة',
  transport: 'rest',
  languages: ['ar', 'en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — يقيّد البحث بالعنوان والموضوع، ويستبعد ملفات CIA/FOIA غير المطلوبة، ويرتّب النتائج بالموثوقية والصلة لا بالـ OCR وحده',
  allowedCitationPatterns: [IA_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لأرشيف الإنترنت: احذر من الألفاظ المشتركة (مثل intelligence بمعنى الاستخبارات vs artificial intelligence)، ومرّر عبارات دقيقة مقتبسة عند الحاجة. في الموضوعات العالمية ابحث بالإنجليزية والعربية معًا، ونبّه الطالب إذا كانت دقة OCR منخفضة.',
  async search({ query, limit = 5, lang = null, signal, cache }) {
    const base = resolveConnectorBaseUrl('INTERNET_ARCHIVE_API_URL', 'https://archive.org');
    const cleanQuery = String(query || '').trim();
    const safeQuery = sanitizeIaQuery(cleanQuery);
    if (!safeQuery) return { items: [], totalHits: 0, cached: false, latencyMs: 0 };
    const maxRows = Math.min(Math.max(Number(limit) || 5, 1), 8);
    const fetchRows = Math.min(maxRows * 3, 20);
    const normalizedLang = lang === 'ar' || lang === 'en' || lang === 'all' ? lang : '';
    const langClause = normalizedLang === 'all'
      ? ''
      : normalizedLang === 'ar'
        ? ' AND language:(Arabic OR ara)'
        : normalizedLang === 'en'
          ? ' AND language:(English OR eng)'
          : (detectTextLanguage(safeQuery, 'en') === 'ar' ? ' AND language:(Arabic OR ara)' : '');
    const cacheLangTag = normalizedLang || (langClause ? 'ar-auto' : 'all-auto');
    const excludeGovClause = IA_EXPLICIT_GOV_RE.test(cleanQuery)
      ? ''
      : ' AND NOT collection:cia-readingroom AND NOT collection:foia';
    const baseCore = `mediatype:texts AND format:("DjVuTXT") AND NOT access-restricted-item:true${excludeGovClause}`;
    const scopedQuery = `((title:(${safeQuery}) OR subject:(${safeQuery})) OR (${safeQuery})) AND ${baseCore}`;
    const fallbackQuery = `(${safeQuery}) AND ${baseCore}`;
    const buildParams = (qStr) => {
      const p = new URLSearchParams({ q: qStr, rows: String(fetchRows), output: 'json' });
      for (const field of ['identifier', 'title', 'creator', 'year', 'language', 'description', 'ocr', 'collection', 'subject', 'publisher', 'downloads', 'addeddate', 'publicdate']) {
        p.append('fl[]', field);
      }
      return p;
    };
    const queryTerms = cleanQuery
      .replace(/["()[\]{}]/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    return withConnectorResilience({
      id: 'internet_archive',
      cache,
      cacheKey: `ia:s:${cacheLangTag}:${cleanQuery}:${maxRows}`,
      ttlMs: 10 * 60_000,
      minIntervalMs: 300,
      signal,
      fetcher: async () => {
        let langFallbackUsed = false;
        let { data } = await fetchJsonSafe(
          `${base}/advancedsearch.php?${buildParams(`${scopedQuery}${langClause}`).toString()}`,
          {},
          { label: 'Internet Archive', signal, timeoutMs: 14_000 }
        );
        let docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
        if (docs.length === 0 && langClause) {
          langFallbackUsed = true;
          ({ data } = await fetchJsonSafe(
            `${base}/advancedsearch.php?${buildParams(fallbackQuery).toString()}`,
            {},
            { label: 'Internet Archive', signal, timeoutMs: 14_000 }
          ));
          docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
        }
        const ranked = docs
          .map((d, idx) => {
            const scored = scoreIaDocument(d, queryTerms, { rawQuery: cleanQuery });
            return { d, idx, rank: scored.score, sourceTier: scored.sourceTier };
          })
          .sort((a, b) => (b.rank - a.rank) || (a.idx - b.idx))
          .slice(0, maxRows);

        const items = [];
        for (const { d, rank, sourceTier } of ranked) {
          const identifier = String(d?.identifier || '').trim();
          if (!/^[A-Za-z0-9._-]{2,120}$/.test(identifier)) continue;
          const title = normalizeIaField(d.title) || identifier;
          const author = Array.isArray(d.creator) ? formatAuthors(d.creator) : normalizeIaField(d.creator);
          const desc = normalizeIaField(d.description);
          const year = normalizeIaField(d.year).slice(0, 4);
          const ocrEngine = normalizeIaField(d.ocr);
          const publisher = normalizeIaField(d.publisher);
          const downloads = Number(d.downloads) || 0;
          const itemLang = detectIaLang(d.language, `${title} ${desc}`);
          const url = `https://archive.org/details/${identifier}`;
          items.push(makeEvidenceItem({
            id: `internet_archive:${identifier}`,
            recordId: identifier,
            serverId: 'internet_archive',
            serverNameAr: 'أرشيف الإنترنت',
            title,
            author,
            year,
            venue: publisher || 'Internet Archive',
            lang: itemLang,
            text: (stripBoilerplateAndOrderForms(desc) || `${title}${author ? ` — ${author}` : ''}${year ? ` (${year})` : ''}.`).slice(0, 1200),
            openAccess: true,
            canOpenFull: true,
            contentDepth: 'metadata_only',
            sourceTier,
            relevanceScore: rank,
            identifiers: {
              iaIdentifier: identifier,
              ...(ocrEngine ? { ocrEngine } : {}),
              ...(downloads ? { downloads } : {}),
              ...(langFallbackUsed ? { langFallbackUsed: true } : {}),
            },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [IA_URL_RE]),
          }));
        }
        return { items, totalHits: Number(data?.response?.numFound || items.length) };
      },
    });
  },
  async open({ id, query = '', signal, cache }) {
    const identifier = String(id || '').trim();
    if (!/^[A-Za-z0-9._-]{2,120}$/.test(identifier)) {
      throw Object.assign(new Error('معرّف عنصر أرشيف الإنترنت غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('INTERNET_ARCHIVE_API_URL', 'https://archive.org');
    const cleanQuery = String(query || '').trim();
    return withConnectorResilience({
      id: 'internet_archive',
      cache,
      cacheKey: `ia:o:${identifier}:${cleanQuery.toLowerCase().slice(0, 80)}`,
      ttlMs: 15 * 60_000,
      minIntervalMs: 300,
      asRecord: true,
      signal,
      fetcher: async () => {
        const { data: metaResp } = await fetchJsonSafe(
          `${base}/metadata/${encodeURIComponent(identifier)}`,
          {},
          { label: 'Internet Archive', signal, timeoutMs: 12_000 }
        );
        const md = metaResp?.metadata || {};
        const title = normalizeIaField(md.title) || identifier;
        const author = Array.isArray(md.creator) ? formatAuthors(md.creator, 6) : normalizeIaField(md.creator);
        const year = normalizeIaField(md.year || md.date).slice(0, 4);
        const desc = normalizeIaField(md.description);
        const lang = detectIaLang(md.language, `${title} ${desc}`);
        const url = `https://archive.org/details/${identifier}`;

        let finalText = '';
        let fullTextSource = '';
        let footnoteNote = '';
        let pageScanUrl = '';
        let firstMatchedPage = null;
        let matchedPages = [];
        const ocrEngine = normalizeIaField(md.ocr);
        const targetedQuery = filterQueryForBookLang(cleanQuery, lang);

        // Path A: inside.php targeted search-inside-book snippets (fast, low bandwidth)
        const files = Array.isArray(metaResp?.files) ? metaResp.files : [];
        const hasHocrOrAbbyy = files.some((f) => /_hocr\.html$|_abbyy\.gz$/i.test(String(f?.name || '')));
        const insideOverride = (process.env.INTERNET_ARCHIVE_INSIDE_URL || '').trim().replace(/\/$/, '');
        const d1Host = String(metaResp?.d1 || '').trim();
        const dirPath = String(metaResp?.dir || '').trim();
        if (targetedQuery && hasHocrOrAbbyy && dirPath.startsWith('/') && (insideOverride || isAllowedIaHost(d1Host))) {
          const insideBase = insideOverride || `https://${d1Host}`;
          const insideParams = new URLSearchParams({
            item_id: identifier,
            doc: identifier,
            path: dirPath,
            q: targetedQuery,
          });
          try {
            const { text: insideRaw } = await fetchTextWithAllowedHosts(
              `${insideBase}/fulltext/inside.php?${insideParams.toString()}`,
              isAllowedIaDownloadUrl,
              {},
              { label: 'Internet Archive', signal, timeoutMs: 8_000, maxBytes: 400_000 }
            );
            const insideJson = extractJsonpObject(insideRaw);
            const matches = Array.isArray(insideJson?.matches) ? insideJson.matches : [];
            if (matches.length > 0) {
              const seenPages = new Set();
              let firstNumericPage = null;
              const parts = matches.slice(0, 12).map((mt) => {
                const pg = mt?.par?.[0]?.page ?? mt?.page ?? '';
                if (/^\d+$/.test(String(pg))) {
                  const pgNum = Number(pg);
                  if (firstNumericPage === null) firstNumericPage = pgNum;
                  if (seenPages.size < 3) seenPages.add(pgNum);
                }
                const rawSnippet = stripHtmlAndXml(String(mt?.text || '').replace(/\{\{\{([^}]+)\}\}\}/g, '$1'));
                const cleanedSnippet = cleanInternetArchiveOcrText(rawSnippet, { maxChars: 2_000 });
                if (!cleanedSnippet || scoreOcrReadability(cleanedSnippet).level === 'low') return '';
                return `${pg !== '' ? `[ص ${pg}] ` : ''}${cleanedSnippet}`;
              }).filter(Boolean);
              if (firstNumericPage !== null) {
                firstMatchedPage = firstNumericPage;
                matchedPages = [...seenPages];
                pageScanUrl = `https://archive.org/details/${identifier}/page/n${firstNumericPage}/mode/1up`;
              }
              const assembled = parts.join('\n\n').slice(0, 12_000);
              if (assembled.length >= 80) {
                finalText = assembled;
                fullTextSource = 'ia_search_inside';
                footnoteNote = 'مقتطفات مطابقة مستخرجة مباشرةً من داخل الكتاب عبر بحث Internet Archive (OCR).';
              }
            }
          } catch (err) {
            if (signal?.aborted) throw err;
            if (err?.code === 'DISALLOWED_REDIRECT' || err?.code === 'DISALLOWED_HOST') throw err;
          }
        }

        // Path B: prefer born-digital original .txt, then OCR derivative (_djvu.txt)
        if (!finalText) {
          const isReadableTxt = (f) => {
            const n = String(f?.name || '').toLowerCase();
            return n.endsWith('.txt') && !n.endsWith('_meta.txt') && !n.endsWith('_files.txt');
          };
          const txtFile = files.find((f) => f?.source === 'original' && isReadableTxt(f))
            || files.find((f) => String(f?.name || '').toLowerCase().endsWith('_djvu.txt'))
            || files.find(isReadableTxt);
          if (txtFile?.name) {
            const encodedFileName = String(txtFile.name).split('/').map((seg) => encodeURIComponent(seg)).join('/');
            const dlUrl = `${base}/download/${encodeURIComponent(identifier)}/${encodedFileName}`;
            try {
              const { text: rawOcr, truncated } = await fetchTextWithAllowedHosts(
                dlUrl,
                isAllowedIaDownloadUrl,
                {},
                { label: 'Internet Archive', signal, timeoutMs: 15_000, maxBytes: 1_200_000 }
              );
              const { text: cleanedOcr, matchedPage } = extractInternetArchiveOcrWithPage(rawOcr, { query: targetedQuery, maxChars: 12_000 });
              if (cleanedOcr.length >= 80) {
                finalText = cleanedOcr;
                fullTextSource = 'ia_djvutxt';
                if (Number.isInteger(matchedPage) && matchedPage >= 0) {
                  firstMatchedPage = matchedPage;
                  matchedPages = [matchedPage];
                  pageScanUrl = `https://archive.org/details/${identifier}/page/n${matchedPage}/mode/1up`;
                } else {
                  pageScanUrl = `https://archive.org/details/${identifier}/page/n0/mode/1up`;
                }
                footnoteNote = `نص مستخرج من ملف ${txtFile.source === 'original' ? 'النص الأصلي' : 'التعرف الضوئي (OCR: _djvu.txt)'}${truncated ? ' — مقتطع عند حد الحجم الآمن' : ''}${ocrEngine ? ` · المحرك: ${ocrEngine}` : ''}.`;
              }
            } catch (err) {
              if (signal?.aborted) throw err;
              if (err?.code === 'DISALLOWED_REDIRECT' || err?.code === 'DISALLOWED_HOST') throw err;
              if (err?.status === 401 || err?.status === 403) {
                footnoteNote = 'ملف النص في أرشيف الإنترنت مقيّد الوصول أو يتطلب استعارة رقمية — عُرضت البيانات الوصفية فقط.';
              } else {
                throw err;
              }
            }
          }
        }

        const hasFull = Boolean(finalText);
        const readability = hasFull ? scoreOcrReadability(finalText) : null;
        if (readability?.level === 'low') {
          footnoteNote = `${footnoteNote ? `${footnoteNote} ` : ''}تنبيه: نص OCR منخفض الدقة — يُنصح باستخدام «تنقيح نص OCR» أو مراجعة صورة الصفحة الأصلية في أرشيف الإنترنت قبل الاقتباس.`;
        }
        const contentDepth = !hasFull
          ? 'metadata_only'
          : (readability?.level === 'low' ? 'metadata_only' : 'full_text');
        const bodyText = hasFull ? finalText : (desc || 'لا يتوفر نص رقمي قابل للقراءة لهذا العنصر في أرشيف الإنترنت.');
        const alternateUrls = pageScanUrl && IA_URL_RE.test(pageScanUrl) ? [pageScanUrl] : [];
        return {
          id: `internet_archive:${identifier}`,
          recordId: identifier,
          serverId: 'internet_archive',
          serverNameAr: 'أرشيف الإنترنت',
          title,
          originalTitle: title,
          author,
          year,
          venue: 'Internet Archive',
          lang: hasFull ? detectIaLang(md.language, `${title} ${finalText.slice(0, 600)}`) : lang,
          text: bodyText,
          originalText: bodyText,
          contentDepth,
          ...(fullTextSource ? { fullTextSource } : {}),
          footnotes: footnoteNote || 'بيانات وصفية فقط — لم يتوفر نص OCR مستخرج لهذا العنصر.',
          ...(alternateUrls.length ? { alternateUrls } : {}),
          metadata: {
            iaIdentifier: identifier,
            ...(ocrEngine ? { ocrEngine } : {}),
            ...(pageScanUrl ? { pageScanUrl } : {}),
            ...(firstMatchedPage !== null ? { firstMatchedPage } : {}),
            ...(matchedPages.length ? { matchedPages } : {}),
            ...(readability ? {
              ocrQuality: readability.level,
              ocrScore: Number(readability.score.toFixed(2)),
              isReversedArabic: readability.isReversedArabic,
            } : {}),
          },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [IA_URL_RE]),
        };
      },
    });
  },
};

export const bookConnectors = [
  gutenbergConnector,
  turathConnector,
  internetArchiveConnector,
];
