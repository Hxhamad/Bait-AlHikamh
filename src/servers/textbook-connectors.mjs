import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown, trimLabelAtBoundary } from '../core/citations.mjs';
import {
  fetchJsonSafe,
  fetchTextWithAllowedHosts,
  stripHtmlAndXml,
} from '../core/http-utils.mjs';
import { makeEvidenceItem, withConnectorResilience } from './connector-kit.mjs';
import { extractLibreTextsHtmlFullText, extractOpenStaxPageData } from './fulltext-kit.mjs';

const LIBRETEXTS_URL_RE = /^https:\/\/(?:commons|[a-z0-9-]{2,20})\.libretexts\.org\/[^\s<>"]+$/;
const OPENSTAX_URL_RE = /^https:\/\/openstax\.org\/(?:details\/books|books)\/[A-Za-z0-9._-]+(?:\/pages\/[A-Za-z0-9._-]+)?\/?(?:\?[^\s<>"]*)?(?:#[^\s<>"]*)?$/;

const SKIP_TOC_URL_RE = /Table_of_Contents|Front_Matter|Back_Matter|InfoPage|TitlePage|\/Index(?:$|[/?#])|\/Glossary(?:$|[/?#])/i;
const STOP_TERMS = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'what', 'how', 'book', 'introduction']);

function isAllowedLibreTextsUrl(urlStr) {
  const candidate = String(urlStr || '').trim();
  if (!candidate) return false;
  const commonsOverride = (process.env.LIBRETEXTS_COMMONS_URL || '').trim().replace(/\/$/, '');
  if (commonsOverride && candidate.startsWith(`${commonsOverride}/`)) return true;
  const pageOverride = (process.env.LIBRETEXTS_PAGE_URL || '').trim().replace(/\/$/, '');
  if (pageOverride && candidate.startsWith(`${pageOverride}/`)) return true;
  return LIBRETEXTS_URL_RE.test(candidate);
}

function isAllowedOpenStaxUrl(urlStr) {
  const candidate = String(urlStr || '').trim();
  if (!candidate) return false;
  const override = (process.env.OPENSTAX_API_URL || '').trim().replace(/\/$/, '');
  if (override && candidate.startsWith(`${override}/`)) return true;
  return OPENSTAX_URL_RE.test(candidate);
}

function tokenizeQuery(query) {
  return [...new Set(
    String(query || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && !STOP_TERMS.has(t))
  )].slice(0, 12);
}

function scoreTextByTerms(text, terms) {
  if (!terms.length) return 0;
  const lower = String(text || '').toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (lower.includes(term)) {
      score += term.length >= 5 ? 3 : 2;
    } else if (term.length >= 5 && lower.includes(term.slice(0, 4))) {
      score += 1;
    }
  }
  return score;
}

function flattenLibreTextsToc(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  const children = Array.isArray(node.children) ? node.children : [];
  if (children.length > 0) {
    for (const child of children) flattenLibreTextsToc(child, out);
  } else if (node.url && !SKIP_TOC_URL_RE.test(String(node.url))) {
    out.push({
      id: String(node.id || ''),
      title: stripHtmlAndXml(node.title || ''),
      url: String(node.url || '').trim(),
    });
  }
  return out;
}

export const libretextsConnector = {
  id: 'libretexts',
  nameAr: 'LibreTexts (مقررات جامعية مفتوحة)',
  groupAr: 'الكتب والمقررات المفتوحة',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — أكثر من 4,200 مقرر جامعي مفتوح مع جلب فصول HTML الكاملة عبر TOC',
  allowedCitationPatterns: [LIBRETEXTS_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ LibreTexts: مقررات جامعية مفتوحة في الرياضيات والفيزياء والكيمياء والأحياء والهندسة والطب والأعمال. استخدم مصطلحات إنجليزية دقيقة وافتح المقرر عبر academic_open لقراءة الفصل الأنسب.',
  async search({ query, limit = 5, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('LIBRETEXTS_COMMONS_URL', 'https://commons.libretexts.org');
    const cleanQuery = String(query || '').trim();
    const maxRows = Math.min(Math.max(Number(limit) || 5, 1), 8);
    const params = new URLSearchParams({ searchQuery: cleanQuery, limit: String(maxRows) });
    if (filters?.libretextsLibrary) {
      params.set('library', String(filters.libretextsLibrary));
    }
    return withConnectorResilience({
      id: 'libretexts',
      cache,
      cacheKey: `lt:s:${params.toString()}`,
      ttlMs: 15 * 60_000,
      minIntervalMs: 250,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(
          `${base}/api/v1/search/books-v2?${params.toString()}`,
          {},
          { label: 'LibreTexts', signal, timeoutMs: 14_000 }
        );
        const books = Array.isArray(data?.results)
          ? data.results
          : (Array.isArray(data?.books) ? data.books : []);
        const items = [];
        for (const b of books) {
          const bookId = String(b?.bookID || '').trim();
          if (!/^[a-z0-9]{2,16}-\d{1,8}$/.test(bookId)) continue;
          const title = stripHtmlAndXml(b.title || bookId);
          const author = stripHtmlAndXml(b.author || '');
          const library = stripHtmlAndXml(b.library || 'commons');
          const venue = `LibreTexts (${library})`;
          const url = `https://commons.libretexts.org/book/${bookId}`;
          cache?.set(`lt:meta:${bookId}`, { title, author, library }, 30 * 60_000);
          items.push(makeEvidenceItem({
            id: `libretexts:${bookId}`,
            recordId: bookId,
            serverId: 'libretexts',
            serverNameAr: 'LibreTexts',
            title,
            author,
            venue,
            lang: 'en',
            text: `${title}${b.affiliation ? ` — ${stripHtmlAndXml(b.affiliation)}` : ''}${b.course ? ` (${stripHtmlAndXml(b.course)})` : ''}.`,
            openAccess: true,
            canOpenFull: true,
            contentDepth: 'metadata_only',
            identifiers: { bookID: bookId, library },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)} (${bookId})`, url, [LIBRETEXTS_URL_RE]),
          }));
        }
        return { items, totalHits: Number(data?.numResults ?? data?.numTotal ?? items.length) };
      },
    });
  },
  async open({ id, query = '', signal, cache }) {
    const bookId = String(id || '').trim();
    if (!/^[a-z0-9]{2,16}-\d{1,8}$/.test(bookId)) {
      throw Object.assign(new Error('معرّف مقرر LibreTexts غير صالح.'), { status: 400 });
    }
    const started = Date.now();
    const base = resolveConnectorBaseUrl('LIBRETEXTS_COMMONS_URL', 'https://commons.libretexts.org');
    const cleanQuery = String(query || '').trim();
    const tocData = await withConnectorResilience({
      id: 'libretexts',
      cache,
      cacheKey: `lt:toc:${bookId}`,
      ttlMs: 20 * 60_000,
      minIntervalMs: 250,
      asRecord: true,
      signal,
      fetcher: async (upstreamSignal) => {
        const { data } = await fetchJsonSafe(
          `${base}/api/v1/commons/book/${encodeURIComponent(bookId)}/toc`,
          {},
          { label: 'LibreTexts', signal: upstreamSignal || signal, timeoutMs: 14_000 }
        );
        return data?.toc || {};
      },
    });

    const leaves = flattenLibreTextsToc(tocData.record, []);
    if (!leaves.length) {
      throw Object.assign(new Error('لا يتوفر فهرس فصول قابل للفتح لهذا المقرر في LibreTexts.'), { status: 404 });
    }
    const terms = tokenizeQuery(cleanQuery);
    const ranked = leaves.map((leaf, idx) => {
      let decodedUrl = leaf.url;
      try { decodedUrl = decodeURIComponent(leaf.url); } catch {}
      return {
        leaf,
        idx,
        score: scoreTextByTerms(`${leaf.title} ${decodedUrl}`, terms),
      };
    });
    ranked.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
    const chosen = ranked[0].leaf;

    const chapterRes = await withConnectorResilience({
      id: 'libretexts',
      cache,
      cacheKey: `lt:chapter:${chosen.url}`,
      ttlMs: 20 * 60_000,
      minIntervalMs: 250,
      asRecord: true,
      signal,
      fetcher: async (upstreamSignal) => {
        const { text: html } = await fetchTextWithAllowedHosts(
          chosen.url,
          isAllowedLibreTextsUrl,
          {},
          { label: 'LibreTexts', signal: upstreamSignal || signal, timeoutMs: 14_000, maxBytes: 900_000 }
        );
        return extractLibreTextsHtmlFullText(html, { maxChars: 12_000 });
      },
    });
    const chapterText = String(chapterRes.record || '');
    const hasFull = chapterText.length >= 120;
    const bookMeta = cache?.get(`lt:meta:${bookId}`) || {};
    const bookUrl = `https://commons.libretexts.org/book/${bookId}`;
    const displayTitle = chosen.title
      ? (bookMeta.title ? `${bookMeta.title} — ${chosen.title}` : chosen.title)
      : (bookMeta.title || bookId);

    const citationUrl = isAllowedLibreTextsUrl(chosen.url) && chosen.url.startsWith('https://')
      ? chosen.url
      : bookUrl;

    return {
      record: {
        id: `libretexts:${bookId}`,
        recordId: bookId,
        serverId: 'libretexts',
        serverNameAr: 'LibreTexts',
        title: displayTitle,
        originalTitle: displayTitle,
        author: bookMeta.author || '',
        year: '',
        venue: bookMeta.library ? `LibreTexts (${bookMeta.library})` : 'LibreTexts',
        lang: 'en',
        text: hasFull ? chapterText : 'تعذّر استخراج نص كافٍ من هذا الفصل في LibreTexts.',
        originalText: hasFull ? chapterText : 'تعذّر استخراج نص كافٍ من هذا الفصل في LibreTexts.',
        contentDepth: hasFull ? 'full_text' : 'metadata_only',
        ...(hasFull ? { fullTextSource: 'libretexts_html' } : {}),
        footnotes: hasFull
          ? `فصل كامل مستخرج من مقرر LibreTexts (${chosen.title || bookId}).`
          : '',
        metadata: { bookID: bookId, chapterUrl: chosen.url },
        alternateUrls: [bookUrl],
        citation: buildCitationMarkdown(trimLabelAtBoundary(displayTitle, 76), citationUrl, [LIBRETEXTS_URL_RE]),
      },
      cached: Boolean(tocData.cached && chapterRes.cached),
      latencyMs: Date.now() - started,
    };
  },
};

async function getOpenStaxCatalog({ base, signal, cache }) {
  const res = await withConnectorResilience({
    id: 'openstax',
    cache,
    cacheKey: `openstax:catalog:${base}`,
    ttlMs: 60 * 60_000,
    minIntervalMs: 250,
    asRecord: true,
    signal,
    fetcher: async (upstreamSignal) => {
      const params = new URLSearchParams({
        type: 'books.Book',
        fields: 'title,slug,cnx_id,webview_rex_link',
        limit: '200',
      });
      const { data } = await fetchJsonSafe(
        `${base}/apps/cms/api/v2/pages/?${params.toString()}`,
        {},
        { label: 'OpenStax', signal: upstreamSignal || signal, timeoutMs: 14_000 }
      );
      const items = Array.isArray(data?.items) ? data.items : [];
      return items
        .map((it) => {
          const slug = String(it?.meta?.slug || it?.slug || '').trim();
          const title = stripHtmlAndXml(it?.title || slug);
          const subjects = Array.isArray(it?.subjects)
            ? it.subjects.map((s) => (typeof s === 'string' ? s : s?.name || '')).filter(Boolean)
            : [];
          const rexLink = String(it?.webview_rex_link || '').trim();
          return { slug, title, subjects, rexLink };
        })
        .filter((b) => /^[a-z0-9-]{2,80}$/.test(b.slug));
    },
  });
  return { items: Array.isArray(res.record) ? res.record : [], cached: Boolean(res.cached) };
}

async function fetchOpenStaxPageCached({ url, cache, signal }) {
  const res = await withConnectorResilience({
    id: 'openstax',
    cache,
    cacheKey: `openstax:page:${url}`,
    ttlMs: 30 * 60_000,
    minIntervalMs: 250,
    asRecord: true,
    signal,
    fetcher: async (upstreamSignal) => {
      const { text: html } = await fetchTextWithAllowedHosts(
        url,
        isAllowedOpenStaxUrl,
        {},
        { label: 'OpenStax', signal: upstreamSignal || signal, timeoutMs: 14_000, maxBytes: 1_200_000 }
      );
      return extractOpenStaxPageData(html, { maxChars: 12_000 });
    },
  });
  return { data: res.record, cached: Boolean(res.cached) };
}

export const openstaxConnector = {
  id: 'openstax',
  nameAr: 'OpenStax (كتب جامعية محكّمة مفتوحة)',
  groupAr: 'الكتب والمقررات المفتوحة',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — 130 كتابًا جامعيًا محكّمًا مع استخراج فصول SSR HTML الكاملة',
  allowedCitationPatterns: [OPENSTAX_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ OpenStax: كتب جامعية محكّمة ومفتوحة في التفاضل والفيزياء والكيمياء والأحياء والاقتصاد والتاريخ والتمريض والأعمال. استخدم مصطلحات إنجليزية دقيقة وافتح الفصل عبر academic_open.',
  async search({ query, limit = 5, signal, cache }) {
    const started = Date.now();
    const base = resolveConnectorBaseUrl('OPENSTAX_API_URL', 'https://openstax.org');
    const cleanQuery = String(query || '').trim();
    const maxRows = Math.min(Math.max(Number(limit) || 5, 1), 8);
    const catalogRes = await getOpenStaxCatalog({ base, signal, cache });
    const catalog = catalogRes.items;
    let allCached = catalogRes.cached;
    const terms = tokenizeQuery(cleanQuery);

    const rankedBooks = catalog
      .map((book) => ({
        book,
        score: scoreTextByTerms(`${book.title} ${book.slug.replace(/-/g, ' ')} ${book.subjects.join(' ')}`, terms),
      }))
      .filter((entry) => entry.score > 0 || !terms.length)
      .sort((a, b) => b.score - a.score);

    const topBooks = rankedBooks.slice(0, 2);
    if (!topBooks.length) {
      return { items: [], totalHits: 0, cached: allCached, latencyMs: Date.now() - started };
    }
    const items = [];

    for (const { book } of topBooks) {
      if (items.length >= maxRows) break;
      const startUrl = book.rexLink && isAllowedOpenStaxUrl(book.rexLink)
        ? book.rexLink
        : `${base}/books/${book.slug}/pages/1-introduction`;
      let matchedSections = [];
      try {
        const pageRes = await fetchOpenStaxPageCached({ url: startUrl, cache, signal });
        allCached = allCached && pageRes.cached;
        matchedSections = (pageRes.data.sections || [])
          .map((sec, idx) => ({ sec, idx, score: scoreTextByTerms(`${sec.title} ${sec.slug.replace(/-/g, ' ')}`, terms) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
          .slice(0, Math.max(1, maxRows - items.length));
      } catch (err) {
        if (signal?.aborted) throw err;
        if (err?.code === 'DISALLOWED_REDIRECT' || err?.code === 'DISALLOWED_HOST') throw err;
      }

      if (matchedSections.length > 0) {
        for (const { sec } of matchedSections) {
          if (items.length >= maxRows) break;
          const recordId = `${book.slug}/${sec.slug}`;
          const url = `https://openstax.org/books/${book.slug}/pages/${sec.slug}`;
          items.push(makeEvidenceItem({
            id: `openstax:${recordId}`,
            recordId,
            serverId: 'openstax',
            serverNameAr: 'OpenStax',
            title: `${book.title} — ${sec.title}`,
            venue: 'OpenStax Peer-Reviewed Textbook',
            lang: 'en',
            text: `Section "${sec.title}" from ${book.title}${book.subjects.length ? ` (${book.subjects.join(', ')})` : ''}.`,
            openAccess: true,
            canOpenFull: true,
            contentDepth: 'abstract_only',
            identifiers: { bookSlug: book.slug, pageSlug: sec.slug },
            alternateUrls: [`https://openstax.org/details/books/${book.slug}`],
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(sec.title, 52)} — ${trimLabelAtBoundary(book.title, 36)}`, url, [OPENSTAX_URL_RE]),
          }));
        }
      } else {
        const url = `https://openstax.org/details/books/${book.slug}`;
        items.push(makeEvidenceItem({
          id: `openstax:${book.slug}`,
          recordId: book.slug,
          serverId: 'openstax',
          serverNameAr: 'OpenStax',
          title: book.title,
          venue: 'OpenStax Peer-Reviewed Textbook',
          lang: 'en',
          text: `${book.title}${book.subjects.length ? ` — ${book.subjects.join(', ')}` : ''}.`,
          openAccess: true,
          canOpenFull: true,
          contentDepth: 'metadata_only',
          identifiers: { bookSlug: book.slug },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(book.title, 72)} (OpenStax)`, url, [OPENSTAX_URL_RE]),
        }));
      }
    }

    return { items, totalHits: rankedBooks.length || items.length, cached: allCached, latencyMs: Date.now() - started };
  },
  async open({ id, query = '', signal, cache }) {
    const started = Date.now();
    const rawId = String(id || '').trim();
    const m = rawId.match(/^([a-z0-9-]{2,80})(?:\/([a-z0-9-]{1,100}))?$/);
    if (!m) {
      throw Object.assign(new Error('معرّف كتاب أو فصل OpenStax غير صالح.'), { status: 400 });
    }
    const [, bookSlug, explicitPageSlug] = m;
    const base = resolveConnectorBaseUrl('OPENSTAX_API_URL', 'https://openstax.org');
    const cleanQuery = String(query || '').trim();

    let pageSlug = explicitPageSlug || '';
    let bookTitle = bookSlug;
    let parsed = null;
    let allCached = true;

    if (!pageSlug) {
      const catalogRes = await getOpenStaxCatalog({ base, signal, cache }).catch((err) => {
        if (signal?.aborted) throw err;
        if (err?.status && err.status !== 404) throw err;
        return { items: [], cached: false };
      });
      allCached = allCached && catalogRes.cached;
      const bookEntry = catalogRes.items.find((b) => b.slug === bookSlug);
      if (bookEntry?.title) bookTitle = bookEntry.title;
      const introUrl = bookEntry?.rexLink && isAllowedOpenStaxUrl(bookEntry.rexLink)
        ? bookEntry.rexLink
        : `${base}/books/${bookSlug}/pages/1-introduction`;
      const introRes = await fetchOpenStaxPageCached({ url: introUrl, cache, signal });
      allCached = allCached && introRes.cached;
      const introData = introRes.data;
      if (introData.bookTitle) bookTitle = introData.bookTitle;
      const terms = tokenizeQuery(cleanQuery);
      const sections = introData.sections || [];
      if (sections.length) {
        const ranked = sections
          .map((sec, idx) => ({ sec, idx, score: scoreTextByTerms(`${sec.title} ${sec.slug.replace(/-/g, ' ')}`, terms) }))
          .sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
        if (terms.length > 0 && ranked[0].score === 0) {
          const url = `https://openstax.org/details/books/${bookSlug}`;
          return {
            record: {
              id: `openstax:${bookSlug}`,
              recordId: bookSlug,
              serverId: 'openstax',
              serverNameAr: 'OpenStax',
              title: bookTitle,
              originalTitle: bookTitle,
              author: '',
              year: '',
              venue: 'OpenStax Peer-Reviewed Textbook',
              lang: 'en',
              text: `لم يُعثر على فصل يطابق «${cleanQuery}» داخل كتاب ${bookTitle}. يمكنك فتح فهرس الكتاب مباشرةً للاطلاع على فصوله.`,
              originalText: `No chapter matching "${cleanQuery}" was found in ${bookTitle}.`,
              contentDepth: 'metadata_only',
              footnotes: `https://openstax.org/details/books/${bookSlug}`,
              metadata: { bookSlug, noMatchingChapter: true },
              citation: buildCitationMarkdown(`${trimLabelAtBoundary(bookTitle, 72)} (OpenStax)`, url, [OPENSTAX_URL_RE]),
            },
            cached: allCached,
            latencyMs: Date.now() - started,
          };
        }
        pageSlug = ranked[0].sec.slug;
      } else {
        pageSlug = '1-introduction';
        parsed = introData;
      }
    }

    if (!parsed) {
      const pageRes = await fetchOpenStaxPageCached({
        url: `${base}/books/${bookSlug}/pages/${pageSlug}`,
        cache,
        signal,
      });
      allCached = allCached && pageRes.cached;
      parsed = pageRes.data;
      if (parsed.bookTitle) bookTitle = parsed.bookTitle;
    }

    const sectionTitle = parsed.sections?.find((s) => s.slug === pageSlug)?.title || pageSlug.replace(/-/g, ' ');
    const displayTitle = `${bookTitle} — ${sectionTitle}`;
    const hasFull = parsed.text.length >= 120;
    const canonicalUrl = `https://openstax.org/books/${bookSlug}/pages/${pageSlug}`;
    const bookDetailsUrl = `https://openstax.org/details/books/${bookSlug}`;

    return {
      record: {
        id: `openstax:${bookSlug}/${pageSlug}`,
        recordId: `${bookSlug}/${pageSlug}`,
        serverId: 'openstax',
        serverNameAr: 'OpenStax',
        title: displayTitle,
        originalTitle: displayTitle,
        author: 'OpenStax',
        year: '',
        venue: 'OpenStax Peer-Reviewed Textbook',
        lang: 'en',
        text: hasFull ? parsed.text : 'تعذّر استخراج نص كافٍ من هذا الفصل في OpenStax.',
        originalText: hasFull ? parsed.text : 'تعذّر استخراج نص كافٍ من هذا الفصل في OpenStax.',
        contentDepth: hasFull ? 'full_text' : 'metadata_only',
        ...(hasFull ? { fullTextSource: 'openstax_html' } : {}),
        footnotes: hasFull ? `فصل كامل مستخرج من كتاب OpenStax المحكّم (${bookTitle}).` : '',
        metadata: { bookSlug, pageSlug },
        alternateUrls: [bookDetailsUrl],
        citation: buildCitationMarkdown(`${trimLabelAtBoundary(sectionTitle, 52)} — ${trimLabelAtBoundary(bookTitle, 36)}`, canonicalUrl, [OPENSTAX_URL_RE]),
      },
      cached: allCached,
      latencyMs: Date.now() - started,
    };
  },
};

export const textbookConnectors = [
  libretextsConnector,
  openstaxConnector,
];
