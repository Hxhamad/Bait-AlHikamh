import { getServerConfig, resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown, encodeUrlParens } from '../core/citations.mjs';
import { detectTextLanguage, fetchJsonSafe, stripHtmlAndXml } from '../core/http-utils.mjs';

const DOI_RE = /^https:\/\/doi\.org\/10\.\d{4,9}\/[^\s<>"]+$/;
const DOAJ_URL_RE = /^https:\/\/doaj\.org\/article\/[A-Za-z0-9_-]+$/;
const OPENAIRE_URL_RE = /^https:\/\/explore\.openaire\.eu\/search\/result\?pid=(?:[A-Za-z0-9._:/-]|%[0-9A-Fa-f]{2})+$/;
const HAL_URL_RE = /^https:\/\/(?:hal\.science|hal\.archives-ouvertes\.fr)\/[A-Za-z0-9._-]+(?:v\d+)?$/;
const OPENLIBRARY_URL_RE = /^https:\/\/openlibrary\.org\/works\/OL\d+W$/;
const WIKIPEDIA_URL_RE = /^https:\/\/(?:ar|en)\.wikipedia\.org\/wiki\/[^\s<>"]+$/;
const WIKISOURCE_AR_URL_RE = /^https:\/\/ar\.wikisource\.org\/wiki\/[^\s<>"]+$/;
const OPENALEX_URL_RE = /^https:\/\/openalex\.org\/W\d+$/;
const S2_URL_RE = /^https:\/\/www\.semanticscholar\.org\/paper\/[A-Za-z0-9_-]+$/;

function rebuildOpenAlexAbstract(indexObj) {
  if (!indexObj || typeof indexObj !== 'object') return '';
  const words = [];
  for (const [word, positions] of Object.entries(indexObj)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (Number.isInteger(pos) && pos >= 0 && pos < 1500) {
        words[pos] = word;
      }
    }
  }
  return words.filter(Boolean).join(' ').trim();
}

function formatAuthors(list, max = 4) {
  const arr = (Array.isArray(list) ? list : []).filter(Boolean);
  if (arr.length <= max) return arr.join(', ');
  return `${arr.slice(0, max).join(', ')} وآخرون`;
}

export const crossrefConnector = {
  id: 'crossref',
  nameAr: 'Crossref (المراجع وDOI)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (5 طلبات/ث، أو 10/ث مع CROSSREF_MAILTO)',
  allowedCitationPatterns: [DOI_RE],
  supportsOpen: true,
  systemGuidance: 'لـ Crossref: استخدم مصطلحات أكاديمية إنجليزية دقيقة. غالبًا يعيد بيانات وصفية وملخصات فقط؛ لا تفترض قراءة النص الكامل.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('CROSSREF_API_URL', 'https://api.crossref.org');
    const mailto = getServerConfig().CROSSREF_MAILTO;
    const params = new URLSearchParams({
      query: String(query || '').trim(),
      rows: String(Math.min(Math.max(limit, 1), 8)),
      select: 'DOI,title,author,published,abstract,URL,container-title',
    });
    if (mailto) params.set('mailto', mailto);
    const cacheKey = `crossref:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/works?${params.toString()}`, {}, { label: 'Crossref', signal, timeoutMs: 14_000 });
    const rawItems = Array.isArray(data?.message?.items) ? data.message.items : [];
    const items = rawItems.map((it) => {
      const doi = String(it.DOI || '').trim();
      const url = doi ? `https://doi.org/${doi}` : null;
      const title = stripHtmlAndXml(Array.isArray(it.title) ? it.title[0] : it.title || doi);
      const authors = formatAuthors((it.author || []).map((a) => [a.given, a.family].filter(Boolean).join(' ')));
      const year = String(it.published?.['date-parts']?.[0]?.[0] || '');
      const venue = stripHtmlAndXml(Array.isArray(it['container-title']) ? it['container-title'][0] : '');
      const abstract = stripHtmlAndXml(it.abstract || '');
      const text = abstract || `${title}${venue ? ` — ${venue}` : ''}${year ? ` (${year})` : ''}. [ملخص غير متاح في Crossref؛ بيانات وصفية موثّقة فقط]`;
      const citeLabel = `${title.slice(0, 60)}${year ? ` (${year})` : ''}`;
      return {
        id: `crossref:${doi}`,
        recordId: doi,
        serverId: 'crossref',
        serverNameAr: 'Crossref',
        title,
        originalTitle: title,
        author: authors,
        year,
        venue,
        lang: detectTextLanguage(`${title} ${abstract}`, 'en'),
        layer: 'main',
        text,
        originalText: text,
        openAccess: false,
        canOpenFull: Boolean(doi),
        identifiers: { doi },
        citation: buildCitationMarkdown(citeLabel, url, [DOI_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.message?.['total-results'] || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 5 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const doi = String(id || '').trim();
    if (!/^10\.\d{4,9}\/[^\s<>"]+$/.test(doi)) {
      throw Object.assign(new Error('معرّف DOI غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('CROSSREF_API_URL', 'https://api.crossref.org');
    const cacheKey = `crossref:o:${doi}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/works/${encodeURIComponent(doi)}`, {}, { label: 'Crossref', signal });
    const it = data?.message || {};
    const title = stripHtmlAndXml(Array.isArray(it.title) ? it.title[0] : it.title || doi);
    const authors = formatAuthors((it.author || []).map((a) => [a.given, a.family].filter(Boolean).join(' ')), 8);
    const year = String(it.published?.['date-parts']?.[0]?.[0] || '');
    const venue = stripHtmlAndXml(Array.isArray(it['container-title']) ? it['container-title'][0] : '');
    const abstract = stripHtmlAndXml(it.abstract || '');
    const text = abstract || 'لا يتوفر ملخص مفتوح لهذا السجل في Crossref. تم توثيق البيانات الوصفية والمعرّف الرقمي فقط.';
    const record = {
      id: `crossref:${doi}`,
      recordId: doi,
      serverId: 'crossref',
      serverNameAr: 'Crossref',
      title,
      originalTitle: title,
      author: authors,
      year,
      venue,
      lang: detectTextLanguage(`${title} ${abstract}`, 'en'),
      text,
      originalText: text,
      footnotes: it.publisher ? `الناشر: ${it.publisher}${it.volume ? ` · المجلد: ${it.volume}` : ''}${it.page ? ` · الصفحات: ${it.page}` : ''}` : '',
      metadata: { doi, publisher: it.publisher || '', type: it.type || '' },
      citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, `https://doi.org/${doi}`, [DOI_RE]),
    };
    cache?.set(cacheKey, record, 10 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const doajConnector = {
  id: 'doaj',
  nameAr: 'DOAJ (مجلات الوصول المفتوح)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['ar', 'en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — يضم مجلات عربية وإنجليزية محكّمة مفتوحة الوصول',
  allowedCitationPatterns: [DOAJ_URL_RE, DOI_RE],
  supportsOpen: true,
  systemGuidance: 'لـ DOAJ: يقبل الاستعلامات العربية والإنجليزية معًا، ويغطي مجلات محكّمة مفتوحة الوصول.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('DOAJ_API_URL', 'https://doaj.org/api');
    const q = String(query || '').trim();
    const pageSize = Math.min(Math.max(limit, 1), 8);
    const cacheKey = `doaj:s:${q}:${pageSize}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/search/articles/${encodeURIComponent(q)}?pageSize=${pageSize}`, {}, { label: 'DOAJ', signal });
    const rawItems = Array.isArray(data?.results) ? data.results : [];
    const items = rawItems.map((row) => {
      const bj = row.bibjson || {};
      const title = stripHtmlAndXml(bj.title || '');
      const abstract = stripHtmlAndXml(bj.abstract || '');
      const doiObj = (bj.identifier || []).find((x) => x.type === 'doi');
      const doi = doiObj?.id ? String(doiObj.id).trim() : '';
      const url = doi ? `https://doi.org/${doi}` : (row.id ? `https://doaj.org/article/${row.id}` : null);
      const authors = formatAuthors((bj.author || []).map((a) => a.name));
      const year = String(bj.year || '');
      const venue = stripHtmlAndXml(bj.journal?.title || '');
      const journalLang = Array.isArray(bj.journal?.language) ? String(bj.journal.language[0] || '').toLowerCase() : '';
      const lang = journalLang === 'ar' ? 'ar' : detectTextLanguage(`${title} ${abstract}`, 'en');
      const text = abstract || `${title}${venue ? ` — ${venue}` : ''}.`;
      return {
        id: `doaj:${row.id || doi}`,
        recordId: String(row.id || ''),
        serverId: 'doaj',
        serverNameAr: 'DOAJ',
        title,
        originalTitle: title,
        author: authors,
        year,
        venue,
        lang,
        layer: 'main',
        text,
        originalText: text,
        openAccess: true,
        canOpenFull: Boolean(row.id),
        identifiers: { doi, doajId: row.id || '' },
        citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [DOAJ_URL_RE, DOI_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.total || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 5 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleanId)) {
      throw Object.assign(new Error('معرّف مقالة DOAJ غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('DOAJ_API_URL', 'https://doaj.org/api');
    const cacheKey = `doaj:o:${cleanId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/articles/${encodeURIComponent(cleanId)}`, {}, { label: 'DOAJ', signal });
    const bj = data?.bibjson || {};
    const title = stripHtmlAndXml(bj.title || '');
    const abstract = stripHtmlAndXml(bj.abstract || '');
    const doiObj = (bj.identifier || []).find((x) => x.type === 'doi');
    const doi = doiObj?.id ? String(doiObj.id).trim() : '';
    const url = doi ? `https://doi.org/${doi}` : `https://doaj.org/article/${cleanId}`;
    const year = String(bj.year || '');
    const venue = stripHtmlAndXml(bj.journal?.title || '');
    const record = {
      id: `doaj:${cleanId}`,
      recordId: cleanId,
      serverId: 'doaj',
      serverNameAr: 'DOAJ',
      title,
      originalTitle: title,
      author: formatAuthors((bj.author || []).map((a) => a.name), 8),
      year,
      venue,
      lang: detectTextLanguage(`${title} ${abstract}`, 'en'),
      text: abstract || 'لا يوجد ملخص موسّع لهذا السجل في DOAJ.',
      originalText: abstract || 'لا يوجد ملخص موسّع لهذا السجل في DOAJ.',
      footnotes: (bj.keywords || []).length ? `الكلمات المفتاحية: ${bj.keywords.join('، ')}` : '',
      metadata: { doi, doajId: cleanId },
      citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [DOAJ_URL_RE, DOI_RE]),
    };
    cache?.set(cacheKey, record, 10 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const openaireConnector = {
  id: 'openaire',
  nameAr: 'OpenAIRE Graph v2',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — يغطي الإنتاج البحثي الأوروبي والعالمي المفتوح',
  allowedCitationPatterns: [OPENAIRE_URL_RE, DOI_RE],
  supportsOpen: false,
  systemGuidance: 'لـ OpenAIRE: استخدم استعلامًا إنجليزيًا مركزًا للوصول إلى الأوراق البحثية ومجموعات البيانات.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('OPENAIRE_API_URL', 'https://api.openaire.eu');
    const params = new URLSearchParams({
      search: String(query || '').trim(),
      pageSize: String(Math.min(Math.max(limit, 1), 8)),
    });
    const cacheKey = `openaire:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/graph/v2/researchProducts?${params.toString()}`, {}, { label: 'OpenAIRE', signal });
    const rows = Array.isArray(data?.results) ? data.results : [];
    const items = rows.map((r) => {
      const title = stripHtmlAndXml(r.mainTitle || '');
      const desc = stripHtmlAndXml(Array.isArray(r.descriptions) ? r.descriptions.join(' ') : r.descriptions || '');
      const doiPid = (r.pids || []).find((p) => String(p.scheme || '').toLowerCase() === 'doi');
      const doi = doiPid?.value ? String(doiPid.value).trim() : '';
      const url = doi
        ? `https://doi.org/${doi}`
        : (r.id ? `https://explore.openaire.eu/search/result?pid=${encodeURIComponent(r.id)}` : null);
      const year = String(r.publicationDate || '').slice(0, 4);
      const authors = formatAuthors((r.authors || []).map((a) => a.fullName || [a.name, a.surname].filter(Boolean).join(' ')));
      const text = desc || `${title}${year ? ` (${year})` : ''}.`;
      return {
        id: `openaire:${r.id || doi}`,
        recordId: String(r.id || ''),
        serverId: 'openaire',
        serverNameAr: 'OpenAIRE',
        title,
        originalTitle: title,
        author: authors,
        year,
        venue: stripHtmlAndXml(r.container?.name || r.publisher || ''),
        lang: detectTextLanguage(`${title} ${desc}`, 'en'),
        layer: 'main',
        text: text.slice(0, 1200),
        originalText: text.slice(0, 1200),
        openAccess: String(r.bestAccessRight?.label || '').toLowerCase().includes('open'),
        canOpenFull: false,
        identifiers: { doi, openaireId: r.id || '' },
        citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [OPENAIRE_URL_RE, DOI_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.header?.numFound || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 5 * 60_000);
    return out;
  },
};

export const halConnector = {
  id: 'hal',
  nameAr: 'HAL (الأرشيف الأكاديمي المفتوح)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — أرشيف مفتوح في العلوم والإنسانيات والقانون والهندسة',
  allowedCitationPatterns: [HAL_URL_RE, DOI_RE],
  supportsOpen: false,
  systemGuidance: 'لـ HAL: مرّره مصطلحات إنجليزية أو فرنسية واضحة للوصول للأوراق والملخصات المفتوحة.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('HAL_API_URL', 'https://api.archives-ouvertes.fr');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      rows: String(Math.min(Math.max(limit, 1), 8)),
      wt: 'json',
      fl: 'docid,halId_s,title_s,authFullName_s,abstract_s,uri_s,producedDateY_i,language_s,doiId_s,journalTitle_s',
    });
    const cacheKey = `hal:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/search/?${params.toString()}`, {}, { label: 'HAL', signal });
    const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
    const items = docs.map((d) => {
      const title = stripHtmlAndXml(Array.isArray(d.title_s) ? d.title_s[0] : d.title_s || '');
      const abstract = stripHtmlAndXml(Array.isArray(d.abstract_s) ? d.abstract_s[0] : d.abstract_s || '');
      const doi = String(d.doiId_s || '').trim();
      const halId = String(d.halId_s || '').trim();
      const uri = String(d.uri_s || '').trim();
      const url = doi ? `https://doi.org/${doi}` : (uri.startsWith('https://') ? uri : (halId ? `https://hal.science/${halId}` : null));
      const year = String(d.producedDateY_i || '');
      const authors = formatAuthors(d.authFullName_s || []);
      const lang = Array.isArray(d.language_s) && d.language_s[0] ? String(d.language_s[0]).slice(0, 2) : detectTextLanguage(`${title} ${abstract}`, 'en');
      const text = abstract || `${title}${year ? ` (${year})` : ''}.`;
      return {
        id: `hal:${halId || d.docid}`,
        recordId: String(halId || d.docid || ''),
        serverId: 'hal',
        serverNameAr: 'HAL',
        title,
        originalTitle: title,
        author: authors,
        year,
        venue: stripHtmlAndXml(d.journalTitle_s || 'HAL Open Archive'),
        lang,
        layer: 'main',
        text: text.slice(0, 1400),
        originalText: text.slice(0, 1400),
        openAccess: true,
        canOpenFull: false,
        identifiers: { doi, halId },
        citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [HAL_URL_RE, DOI_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.response?.numFound || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 5 * 60_000);
    return out;
  },
};

export const openlibraryConnector = {
  id: 'openlibrary',
  nameAr: 'Open Library (الكتب والطبعات)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['en', 'ar', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — فهرس كتب ومؤلفات وطبعات تاريخية',
  allowedCitationPatterns: [OPENLIBRARY_URL_RE],
  supportsOpen: true,
  systemGuidance: 'لـ Open Library: استخدمه لتوثيق الكتب وسنوات الطباعة والمؤلفين.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('OPENLIBRARY_API_URL', 'https://openlibrary.org');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      limit: String(Math.min(Math.max(limit, 1), 8)),
      fields: 'key,title,author_name,first_publish_year,subject,first_sentence',
    });
    const cacheKey = `ol:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/search.json?${params.toString()}`, {}, { label: 'Open Library', signal });
    const docs = Array.isArray(data?.docs) ? data.docs : [];
    const items = docs.map((d) => {
      const workKey = String(d.key || '').trim();
      const url = /^\/works\/OL\d+W$/.test(workKey) ? `https://openlibrary.org${workKey}` : null;
      const title = stripHtmlAndXml(d.title || '');
      const authors = formatAuthors(d.author_name || []);
      const year = String(d.first_publish_year || '');
      const firstSentence = Array.isArray(d.first_sentence) ? d.first_sentence[0] : (d.first_sentence || '');
      const subjects = Array.isArray(d.subject) ? d.subject.slice(0, 6).join(', ') : '';
      const text = [firstSentence, subjects ? `Subjects: ${subjects}` : ''].filter(Boolean).join('\n\n') || `${title} — ${authors} (${year})`;
      return {
        id: `openlibrary:${workKey.replace('/works/', '')}`,
        recordId: workKey.replace('/works/', ''),
        serverId: 'openlibrary',
        serverNameAr: 'Open Library',
        title,
        originalTitle: title,
        author: authors,
        year,
        venue: 'Open Library',
        lang: detectTextLanguage(`${title} ${firstSentence}`, 'en'),
        layer: 'main',
        text,
        originalText: text,
        openAccess: true,
        canOpenFull: Boolean(url),
        identifiers: { workKey },
        citation: buildCitationMarkdown(`${title.slice(0, 55)}${year ? ` (${year})` : ''}`, url, [OPENLIBRARY_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.numFound || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const workId = String(id || '').replace(/^\/works\//, '').trim();
    if (!/^OL\d+W$/.test(workId)) {
      throw Object.assign(new Error('معرّف الكتاب في Open Library غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('OPENLIBRARY_API_URL', 'https://openlibrary.org');
    const cacheKey = `ol:o:${workId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/works/${workId}.json`, {}, { label: 'Open Library', signal });
    const desc = typeof data?.description === 'string' ? data.description : (data?.description?.value || '');
    const title = stripHtmlAndXml(data?.title || workId);
    const url = `https://openlibrary.org/works/${workId}`;
    const subjects = Array.isArray(data?.subjects) ? data.subjects.slice(0, 12).join(', ') : '';
    const text = stripHtmlAndXml(desc) || 'لا يتوفر وصف مطوّل للعمل في Open Library.';
    const record = {
      id: `openlibrary:${workId}`,
      recordId: workId,
      serverId: 'openlibrary',
      serverNameAr: 'Open Library',
      title,
      originalTitle: title,
      author: '',
      year: String(data?.first_publish_date || '').slice(0, 10),
      venue: 'Open Library',
      lang: detectTextLanguage(`${title} ${text}`, 'en'),
      text,
      originalText: text,
      footnotes: subjects ? `الموضوعات: ${subjects}` : '',
      metadata: { workId },
      citation: buildCitationMarkdown(title.slice(0, 55), url, [OPENLIBRARY_URL_RE]),
    };
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

function createWikimediaConnector({ id, nameAr, groupAr, envUrlVar, defaultBaseUrlForLang, allowedPatterns, defaultLang, guidance }) {
  return {
    id,
    nameAr,
    groupAr,
    transport: 'rest',
    languages: id === 'wikisource_ar' ? ['ar'] : ['ar', 'en'],
    needsKey: false,
    envKeyName: null,
    isAvailable: () => true,
    rateLimitNote: 'مجاني بلا مفتاح (MediaWiki API)',
    allowedCitationPatterns: allowedPatterns,
    supportsOpen: true,
    systemGuidance: guidance,
    async search({ query, limit = 5, lang = null, signal, cache }) {
      const targetLang = id === 'wikisource_ar' ? 'ar' : (lang === 'en' ? 'en' : defaultLang);
      const base = resolveConnectorBaseUrl(envUrlVar, defaultBaseUrlForLang(targetLang));
      const params = new URLSearchParams({
        action: 'query',
        list: 'search',
        srsearch: String(query || '').trim(),
        format: 'json',
        srlimit: String(Math.min(Math.max(limit, 1), 8)),
      });
      const cacheKey = `${id}:s:${targetLang}:${params.toString()}`;
      const hit = cache?.get(cacheKey);
      if (hit) return { ...hit, cached: true, latencyMs: 0 };

      const started = Date.now();
      const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: nameAr, signal });
      const rows = Array.isArray(data?.query?.search) ? data.query.search : [];
      const host = id === 'wikisource_ar' ? 'https://ar.wikisource.org' : `https://${targetLang}.wikipedia.org`;
      const items = rows.map((r) => {
        const title = stripHtmlAndXml(r.title || '');
        const snippet = stripHtmlAndXml(r.snippet || '');
        const encoded = encodeUrlParens(encodeURIComponent(String(r.title || '').replace(/\s+/g, '_')));
        const url = `${host}/wiki/${encoded}`;
        return {
          id: `${id}:${targetLang}:${r.pageid}`,
          recordId: `${targetLang}:${r.pageid}`,
          serverId: id,
          serverNameAr: nameAr,
          title,
          originalTitle: title,
          author: '',
          year: '',
          venue: nameAr,
          lang: targetLang,
          layer: 'secondary',
          text: snippet,
          originalText: snippet,
          openAccess: true,
          canOpenFull: Boolean(r.pageid),
          identifiers: { pageid: r.pageid, lang: targetLang },
          citation: buildCitationMarkdown(title.slice(0, 60), url, allowedPatterns),
          sourceType: 'opened',
        };
      });
      const out = { items, totalHits: Number(data?.query?.searchinfo?.totalhits || items.length), cached: false, latencyMs: Date.now() - started };
      cache?.set(cacheKey, out, 10 * 60_000);
      return out;
    },
    async open({ id: rawId, signal, cache }) {
      const parts = String(rawId || '').split(':');
      const targetLang = id === 'wikisource_ar' ? 'ar' : (parts.length === 2 && parts[0] === 'en' ? 'en' : 'ar');
      const pageId = parts.length === 2 ? parts[1] : parts[0];
      if (!/^\d+$/.test(pageId)) {
        throw Object.assign(new Error('معرّف الصفحة غير صالح.'), { status: 400 });
      }
      const base = resolveConnectorBaseUrl(envUrlVar, defaultBaseUrlForLang(targetLang));
      const params = new URLSearchParams({
        action: 'query',
        prop: 'extracts|info',
        inprop: 'url',
        explaintext: '1',
        exchars: '6000',
        pageids: pageId,
        format: 'json',
      });
      const cacheKey = `${id}:o:${targetLang}:${pageId}`;
      const hit = cache?.get(cacheKey);
      if (hit) return { record: hit, cached: true, latencyMs: 0 };

      const started = Date.now();
      const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: nameAr, signal });
      const page = data?.query?.pages?.[pageId] || {};
      const title = stripHtmlAndXml(page.title || pageId);
      const text = String(page.extract || '').trim() || 'لا يتوفر نص مستخرج لهذه الصفحة.';
      const host = id === 'wikisource_ar' ? 'https://ar.wikisource.org' : `https://${targetLang}.wikipedia.org`;
      const encoded = encodeUrlParens(encodeURIComponent(String(page.title || '').replace(/\s+/g, '_')));
      const url = page.fullurl?.startsWith('https://') ? encodeUrlParens(page.fullurl) : `${host}/wiki/${encoded}`;
      const record = {
        id: `${id}:${targetLang}:${pageId}`,
        recordId: `${targetLang}:${pageId}`,
        serverId: id,
        serverNameAr: nameAr,
        title,
        originalTitle: title,
        author: '',
        year: '',
        venue: nameAr,
        lang: targetLang,
        text,
        originalText: text,
        footnotes: '',
        metadata: { pageid: Number(pageId), lang: targetLang },
        citation: buildCitationMarkdown(title.slice(0, 60), url, allowedPatterns),
      };
      cache?.set(cacheKey, record, 15 * 60_000);
      return { record, cached: false, latencyMs: Date.now() - started };
    },
  };
}

export const wikipediaConnector = createWikimediaConnector({
  id: 'wikipedia',
  nameAr: 'ويكيبيديا (العربية والإنجليزية)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  envUrlVar: 'WIKIPEDIA_API_URL',
  defaultBaseUrlForLang: (lang) => `https://${lang}.wikipedia.org/w/api.php`,
  allowedPatterns: [WIKIPEDIA_URL_RE],
  defaultLang: 'ar',
  guidance: 'لويكيبيديا: مرجع موسوعي مساند للتأطير المبدئي فقط؛ لا تُقدّمه كبديل عن الأبحاث المحكّمة.',
});

export const wikisourceArConnector = createWikimediaConnector({
  id: 'wikisource_ar',
  nameAr: 'ويكي مصدر العربي',
  groupAr: 'التراث العربي والدراسات الإسلامية',
  envUrlVar: 'WIKISOURCE_AR_API_URL',
  defaultBaseUrlForLang: () => 'https://ar.wikisource.org/w/api.php',
  allowedPatterns: [WIKISOURCE_AR_URL_RE],
  defaultLang: 'ar',
  guidance: 'لويكي مصدر العربي: مصدر نصوص تراثية ومخطوطات عربية مفتوحة؛ استخدم الاستعلام العربي الأصيل.',
});

// Optional-Key Connectors (gracefully disabled when API key is absent in .env)
export const openalexConnector = {
  id: 'openalex',
  nameAr: 'OpenAlex (مفتاح مجاني اختياري)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['en', 'ar', 'multi'],
  needsKey: true,
  envKeyName: 'OPENALEX_API_KEY',
  isAvailable: () => Boolean((process.env.OPENALEX_API_KEY || '').trim()),
  rateLimitNote: 'سياسة 2026: مفتاح مجاني يمنح $1/يوم (~1000 بحث يوميًا)؛ يُعطّل تلقائيًا عند غياب المفتاح',
  allowedCitationPatterns: [OPENALEX_URL_RE, DOI_RE],
  supportsOpen: true,
  systemGuidance: 'لـ OpenAlex: فهرس علمي ضخم للأوراق والاقتباسات؛ استخدم مصطلحات أكاديمية إنجليزية دقيقة.',
  async search({ query, limit = 5, signal, cache }) {
    const apiKey = (process.env.OPENALEX_API_KEY || '').trim();
    if (!apiKey) throw Object.assign(new Error('يتطلب OpenAlex مفتاح OPENALEX_API_KEY المجاني.'), { status: 400 });
    const base = resolveConnectorBaseUrl('OPENALEX_API_URL', 'https://api.openalex.org');
    const params = new URLSearchParams({
      search: String(query || '').trim(),
      'per-page': String(Math.min(Math.max(limit, 1), 8)),
      api_key: apiKey,
    });
    const cacheKey = `openalex:s:${String(query || '').trim()}:${limit}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/works?${params.toString()}`, {}, { label: 'OpenAlex', secretToRedact: apiKey, signal });
    const rows = Array.isArray(data?.results) ? data.results : [];
    const items = rows.map((w) => {
      const title = stripHtmlAndXml(w.title || w.display_name || '');
      const abstract = rebuildOpenAlexAbstract(w.abstract_inverted_index);
      const oaId = String(w.id || '').split('/').pop();
      const doiUrl = w.doi && String(w.doi).startsWith('https://doi.org/') ? String(w.doi) : null;
      const url = doiUrl || (oaId ? `https://openalex.org/${oaId}` : null);
      const year = String(w.publication_year || '');
      const authors = formatAuthors((w.authorships || []).map((a) => a.author?.display_name));
      const text = abstract || `${title}${year ? ` (${year})` : ''}.`;
      return {
        id: `openalex:${oaId}`,
        recordId: oaId,
        serverId: 'openalex',
        serverNameAr: 'OpenAlex',
        title,
        originalTitle: title,
        author: authors,
        year,
        venue: stripHtmlAndXml(w.primary_location?.source?.display_name || ''),
        lang: w.language === 'ar' ? 'ar' : detectTextLanguage(`${title} ${abstract}`, 'en'),
        layer: 'main',
        text: text.slice(0, 1400),
        originalText: text.slice(0, 1400),
        openAccess: Boolean(w.open_access?.is_oa),
        canOpenFull: Boolean(oaId),
        identifiers: { openalexId: oaId, doi: doiUrl ? doiUrl.replace('https://doi.org/', '') : '' },
        citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [OPENALEX_URL_RE, DOI_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.meta?.count || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 5 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const apiKey = (process.env.OPENALEX_API_KEY || '').trim();
    if (!apiKey) throw Object.assign(new Error('يتطلب OpenAlex مفتاح OPENALEX_API_KEY المجاني.'), { status: 400 });
    const oaId = String(id || '').trim();
    if (!/^W\d+$/.test(oaId)) throw Object.assign(new Error('معرّف OpenAlex غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('OPENALEX_API_URL', 'https://api.openalex.org');
    const cacheKey = `openalex:o:${oaId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data: w } = await fetchJsonSafe(`${base}/works/${oaId}?api_key=${encodeURIComponent(apiKey)}`, {}, { label: 'OpenAlex', secretToRedact: apiKey, signal });
    const title = stripHtmlAndXml(w.title || w.display_name || oaId);
    const abstract = rebuildOpenAlexAbstract(w.abstract_inverted_index) || 'لا يتوفر ملخص مفتوح لهذا السجل.';
    const url = w.doi?.startsWith('https://doi.org/') ? w.doi : `https://openalex.org/${oaId}`;
    const record = {
      id: `openalex:${oaId}`,
      recordId: oaId,
      serverId: 'openalex',
      serverNameAr: 'OpenAlex',
      title,
      originalTitle: title,
      author: formatAuthors((w.authorships || []).map((a) => a.author?.display_name), 8),
      year: String(w.publication_year || ''),
      venue: stripHtmlAndXml(w.primary_location?.source?.display_name || ''),
      lang: w.language === 'ar' ? 'ar' : detectTextLanguage(`${title} ${abstract}`, 'en'),
      text: abstract,
      originalText: abstract,
      footnotes: w.cited_by_count !== undefined ? `عدد الاستشهادات المسجلة: ${w.cited_by_count}` : '',
      metadata: { openalexId: oaId, citedByCount: w.cited_by_count },
      citation: buildCitationMarkdown(title.slice(0, 60), url, [OPENALEX_URL_RE, DOI_RE]),
    };
    cache?.set(cacheKey, record, 10 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const semanticScholarConnector = {
  id: 'semantic_scholar',
  nameAr: 'Semantic Scholar (مفتاح مجاني اختياري)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['en'],
  needsKey: true,
  envKeyName: 'SEMANTIC_SCHOLAR_API_KEY',
  isAvailable: () => Boolean((process.env.SEMANTIC_SCHOLAR_API_KEY || '').trim()),
  rateLimitNote: 'مفتاح مجاني اختياري (1 طلب/ث)؛ يُعطّل تلقائيًا عند غياب المفتاح لتجنّب 429',
  allowedCitationPatterns: [S2_URL_RE, DOI_RE],
  supportsOpen: false,
  systemGuidance: 'لـ Semantic Scholar: استخدم مصطلحات علمية إنجليزية دقيقة.',
  async search({ query, limit = 5, signal, cache }) {
    const apiKey = (process.env.SEMANTIC_SCHOLAR_API_KEY || '').trim();
    if (!apiKey) throw Object.assign(new Error('يتطلب Semantic Scholar مفتاح SEMANTIC_SCHOLAR_API_KEY.'), { status: 400 });
    const base = resolveConnectorBaseUrl('SEMANTIC_SCHOLAR_API_URL', 'https://api.semanticscholar.org');
    const params = new URLSearchParams({
      query: String(query || '').trim(),
      limit: String(Math.min(Math.max(limit, 1), 8)),
      fields: 'paperId,title,abstract,year,authors,venue,externalIds,url,isOpenAccess',
    });
    const cacheKey = `s2:s:${String(query || '').trim()}:${limit}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/graph/v1/paper/search?${params.toString()}`, {
      headers: { 'x-api-key': apiKey },
    }, { label: 'Semantic Scholar', secretToRedact: apiKey, signal });
    const rows = Array.isArray(data?.data) ? data.data : [];
    const items = rows.map((p) => {
      const title = stripHtmlAndXml(p.title || '');
      const abstract = stripHtmlAndXml(p.abstract || '');
      const doi = p.externalIds?.DOI ? String(p.externalIds.DOI).trim() : '';
      const url = doi ? `https://doi.org/${doi}` : (p.paperId ? `https://www.semanticscholar.org/paper/${p.paperId}` : null);
      const year = String(p.year || '');
      return {
        id: `semantic_scholar:${p.paperId}`,
        recordId: String(p.paperId || ''),
        serverId: 'semantic_scholar',
        serverNameAr: 'Semantic Scholar',
        title,
        originalTitle: title,
        author: formatAuthors((p.authors || []).map((a) => a.name)),
        year,
        venue: stripHtmlAndXml(p.venue || ''),
        lang: 'en',
        layer: 'main',
        text: (abstract || title).slice(0, 1400),
        originalText: (abstract || title).slice(0, 1400),
        openAccess: Boolean(p.isOpenAccess),
        canOpenFull: false,
        identifiers: { doi, paperId: p.paperId || '' },
        citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [S2_URL_RE, DOI_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.total || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 5 * 60_000);
    return out;
  },
};

export const backboneConnectors = [
  crossrefConnector,
  doajConnector,
  openaireConnector,
  halConnector,
  openlibraryConnector,
  wikipediaConnector,
  wikisourceArConnector,
  openalexConnector,
  semanticScholarConnector,
];
