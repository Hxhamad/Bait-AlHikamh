import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown, encodeUrlParens } from '../core/citations.mjs';
import { detectTextLanguage, fetchJsonSafe, stripHtmlAndXml } from '../core/http-utils.mjs';
import { DOI_RE, formatAuthors, makeEvidenceItem, normalizeDoi, withConnectorResilience } from './connector-kit.mjs';
import { resolveFullTextByDoi } from './fulltext-kit.mjs';

const DOAJ_URL_RE = /^https:\/\/doaj\.org\/article\/[A-Za-z0-9_-]+$/;
const OPENAIRE_URL_RE = /^https:\/\/explore\.openaire\.eu\/search\/result\?pid=(?:[A-Za-z0-9._:/-]|%[0-9A-Fa-f]{2})+$/;
const HAL_URL_RE = /^https:\/\/(?:hal\.science|hal\.archives-ouvertes\.fr)\/[A-Za-z0-9._-]+(?:v\d+)?$/;
const WIKIPEDIA_URL_RE = /^https:\/\/(?:ar|en)\.wikipedia\.org\/wiki\/[^\s<>"]+$/;
const WIKISOURCE_AR_URL_RE = /^https:\/\/ar\.wikisource\.org\/wiki\/[^\s<>"]+$/;

function depthFootnote(resolved, fallbackNote) {
  if (resolved?.found) {
    if (resolved.fullTextSource === 'pmc_jats') return 'نص كامل مفتوح الوصول مسترجع عبر NCBI PMC بالاعتماد على معرّف DOI.';
    if (resolved.fullTextSource === 'openalex_tei') return 'نص كامل مفتوح الوصول مسترجع عبر OpenAlex TEI XML بالاعتماد على معرّف DOI.';
    if (resolved.fullTextSource === 'core_fulltext') return 'نص كامل مفتوح الوصول مسترجع عبر CORE بالاعتماد على معرّف DOI.';
    return 'نص كامل مفتوح الوصول مسترجع عبر معرّف DOI.';
  }
  return fallbackNote;
}

export const doajConnector = {
  id: 'doaj',
  nameAr: 'DOAJ (مجلات الوصول المفتوح)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['ar', 'en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — يضم مجلات عربية وإنجليزية محكّمة مع حلّ DOI للنص الكامل عند توفره',
  allowedCitationPatterns: [DOAJ_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ DOAJ: يقبل الاستعلامات العربية والإنجليزية معًا، ويغطي مجلات محكّمة مفتوحة الوصول. استخدم academic_open عند توفر DOI لمحاولة جلب النص الكامل.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('DOAJ_API_URL', 'https://doaj.org/api');
    const q = String(query || '').trim();
    const pageSize = Math.min(Math.max(limit, 1), 8);
    return withConnectorResilience({
      id: 'doaj',
      cache,
      cacheKey: `doaj:s:${q}:${pageSize}`,
      ttlMs: 5 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}/search/articles/${encodeURIComponent(q)}?pageSize=${pageSize}`, {}, { label: 'DOAJ', signal });
        const rawItems = Array.isArray(data?.results) ? data.results : [];
        const items = rawItems.map((row) => {
          const bj = row.bibjson || {};
          const title = stripHtmlAndXml(bj.title || '');
          const abstract = stripHtmlAndXml(bj.abstract || '');
          const doiObj = (bj.identifier || []).find((x) => x.type === 'doi');
          const doi = normalizeDoi(doiObj?.id);
          const url = doi ? `https://doi.org/${doi}` : (row.id ? `https://doaj.org/article/${row.id}` : null);
          const year = String(bj.year || '');
          const venue = stripHtmlAndXml(bj.journal?.title || '');
          const journalLang = Array.isArray(bj.journal?.language) ? String(bj.journal.language[0] || '').toLowerCase() : '';
          const lang = journalLang === 'ar' ? 'ar' : detectTextLanguage(`${title} ${abstract}`, 'en');
          const text = abstract || `${title}${venue ? ` — ${venue}` : ''}.`;
          return makeEvidenceItem({
            id: `doaj:${row.id || doi}`,
            recordId: row.id || doi,
            serverId: 'doaj',
            serverNameAr: 'DOAJ',
            title,
            author: formatAuthors((bj.author || []).map((a) => a.name)),
            year,
            venue,
            lang,
            text,
            openAccess: true,
            canOpenFull: Boolean(doi),
            contentDepth: 'abstract_only',
            identifiers: { doi, doajId: row.id || '' },
            citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [DOAJ_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: Number(data?.total || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw Object.assign(new Error('معرّف مقالة DOAJ غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('DOAJ_API_URL', 'https://doaj.org/api');
    const directDoi = cleanId.toLowerCase().startsWith('doi:')
      ? normalizeDoi(cleanId.slice(4))
      : (cleanId.startsWith('10.') ? normalizeDoi(cleanId) : '');
    return withConnectorResilience({
      id: 'doaj',
      cache,
      cacheKey: `doaj:o:${cleanId}`,
      ttlMs: 10 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        let title = directDoi || cleanId;
        let author = '';
        let year = '';
        let venue = 'DOAJ';
        let abstract = '';
        let doi = directDoi;
        let url = directDoi ? `https://doi.org/${directDoi}` : null;
        let lang = 'en';
        if (!directDoi) {
          if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleanId)) {
            throw Object.assign(new Error('معرّف مقالة DOAJ غير صالح.'), { status: 400 });
          }
          const { data } = await fetchJsonSafe(`${base}/articles/${encodeURIComponent(cleanId)}`, {}, { label: 'DOAJ', signal });
          const bj = data?.bibjson || {};
          title = stripHtmlAndXml(bj.title || cleanId);
          abstract = stripHtmlAndXml(bj.abstract || '');
          const doiObj = (bj.identifier || []).find((x) => x.type === 'doi');
          doi = normalizeDoi(doiObj?.id);
          url = doi ? `https://doi.org/${doi}` : `https://doaj.org/article/${cleanId}`;
          author = formatAuthors((bj.author || []).map((a) => a.name), 8);
          year = String(bj.year || '');
          venue = stripHtmlAndXml(bj.journal?.title || 'DOAJ');
          const journalLang = Array.isArray(bj.journal?.language) ? String(bj.journal.language[0] || '').toLowerCase() : '';
          lang = journalLang === 'ar' ? 'ar' : detectTextLanguage(`${title} ${abstract}`, 'en');
        }
        const resolved = doi ? await resolveFullTextByDoi(doi, { cache, signal }) : { found: false };
        const bodyText = resolved?.found ? resolved.text : (abstract || 'ملخص غير متاح لهذا السجل في DOAJ.');
        return {
          id: `doaj:${cleanId}`,
          recordId: cleanId,
          serverId: 'doaj',
          serverNameAr: 'DOAJ',
          title,
          originalTitle: title,
          author,
          year,
          venue,
          lang,
          text: bodyText,
          originalText: bodyText,
          contentDepth: resolved?.found ? 'full_text' : 'abstract_only',
          ...(resolved?.found ? { fullTextSource: resolved.fullTextSource } : {}),
          footnotes: depthFootnote(resolved, 'ملخص فقط — لم يُعثر على نص كامل مفتوح قابل للتحليل عبر DOI.'),
          metadata: { doi, doajId: directDoi ? '' : cleanId },
          citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [DOAJ_URL_RE, DOI_RE]),
        };
      },
    });
  },
};

export const openaireConnector = {
  id: 'openaire',
  nameAr: 'OpenAIRE Graph v2',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['ar', 'en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — يغطي الإنتاج البحثي العربي والعالمي مع حلّ DOI للنص الكامل عند توفره',
  allowedCitationPatterns: [OPENAIRE_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ OpenAIRE: يدعم العربية والإنجليزية للأوراق ومجموعات البيانات. استخدم academic_open عند توفر DOI لمحاولة جلب النص الكامل.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('OPENAIRE_API_URL', 'https://api.openaire.eu');
    const params = new URLSearchParams({
      search: String(query || '').trim(),
      pageSize: String(Math.min(Math.max(limit, 1), 8)),
    });
    return withConnectorResilience({
      id: 'openaire',
      cache,
      cacheKey: `openaire:s:${params.toString()}`,
      ttlMs: 5 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}/graph/v2/researchProducts?${params.toString()}`, {}, { label: 'OpenAIRE', signal });
        const rows = Array.isArray(data?.results) ? data.results : [];
        const items = rows.map((r) => {
          const title = stripHtmlAndXml(r.mainTitle || '');
          const desc = stripHtmlAndXml(Array.isArray(r.descriptions) ? r.descriptions.join(' ') : r.descriptions || '');
          const doiPid = (r.pids || []).find((p) => String(p.scheme || '').toLowerCase() === 'doi');
          const doi = normalizeDoi(doiPid?.value);
          const url = doi
            ? `https://doi.org/${doi}`
            : (r.id ? `https://explore.openaire.eu/search/result?pid=${encodeURIComponent(r.id)}` : null);
          const year = String(r.publicationDate || '').slice(0, 4);
          const text = (desc || `${title}${year ? ` (${year})` : ''}.`).slice(0, 1200);
          return makeEvidenceItem({
            id: `openaire:${r.id || doi}`,
            recordId: r.id || doi,
            serverId: 'openaire',
            serverNameAr: 'OpenAIRE',
            title,
            author: formatAuthors((r.authors || []).map((a) => a.fullName || [a.name, a.surname].filter(Boolean).join(' '))),
            year,
            venue: stripHtmlAndXml(r.container?.name || r.publisher || ''),
            lang: detectTextLanguage(`${title} ${desc}`, 'en'),
            text,
            openAccess: String(r.bestAccessRight?.label || '').toLowerCase().includes('open'),
            canOpenFull: Boolean(doi),
            contentDepth: 'abstract_only',
            identifiers: { doi, openaireId: r.id || '' },
            citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [OPENAIRE_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: Number(data?.header?.numFound || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw Object.assign(new Error('معرّف سجل OpenAIRE غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('OPENAIRE_API_URL', 'https://api.openaire.eu');
    const directDoi = cleanId.toLowerCase().startsWith('doi:')
      ? normalizeDoi(cleanId.slice(4))
      : (cleanId.startsWith('10.') ? normalizeDoi(cleanId) : '');
    return withConnectorResilience({
      id: 'openaire',
      cache,
      cacheKey: `openaire:o:${cleanId}`,
      ttlMs: 10 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        const lookupParam = directDoi ? `pid=${encodeURIComponent(directDoi)}` : `id=${encodeURIComponent(cleanId)}`;
        const { data } = await fetchJsonSafe(`${base}/graph/v2/researchProducts?${lookupParam}&pageSize=1`, {}, { label: 'OpenAIRE', signal }).catch(() => ({ data: {} }));
        const r = Array.isArray(data?.results) ? data.results[0] : null;
        if (!r && !directDoi) {
          throw Object.assign(new Error('لم يُعثر على السجل في OpenAIRE.'), { status: 404 });
        }
        const title = stripHtmlAndXml(r?.mainTitle || directDoi || cleanId);
        const abstract = stripHtmlAndXml(Array.isArray(r?.descriptions) ? r.descriptions.join(' ') : r?.descriptions || '');
        const doiPid = (r?.pids || []).find((p) => String(p.scheme || '').toLowerCase() === 'doi');
        const doi = directDoi || normalizeDoi(doiPid?.value);
        const url = doi
          ? `https://doi.org/${doi}`
          : (r?.id ? `https://explore.openaire.eu/search/result?pid=${encodeURIComponent(r.id)}` : null);
        const year = String(r?.publicationDate || '').slice(0, 4);
        const author = formatAuthors((r?.authors || []).map((a) => a.fullName || [a.name, a.surname].filter(Boolean).join(' ')), 8);
        const venue = stripHtmlAndXml(r?.container?.name || r?.publisher || 'OpenAIRE');
        const resolved = doi ? await resolveFullTextByDoi(doi, { cache, signal }) : { found: false };
        const bodyText = resolved?.found ? resolved.text : (abstract || `${title}${year ? ` (${year})` : ''}.`);
        return {
          id: `openaire:${r?.id || doi || cleanId}`,
          recordId: cleanId,
          serverId: 'openaire',
          serverNameAr: 'OpenAIRE',
          title,
          originalTitle: title,
          author,
          year,
          venue,
          lang: detectTextLanguage(`${title} ${abstract}`, 'en'),
          text: bodyText,
          originalText: bodyText,
          contentDepth: resolved?.found ? 'full_text' : 'abstract_only',
          ...(resolved?.found ? { fullTextSource: resolved.fullTextSource } : {}),
          footnotes: depthFootnote(resolved, 'ملخص فقط — لم يُعثر على نص كامل مفتوح قابل للتحليل عبر DOI.'),
          metadata: { doi, openaireId: r?.id || '' },
          citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [OPENAIRE_URL_RE, DOI_RE]),
        };
      },
    });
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
  rateLimitNote: 'مجاني بلا مفتاح — أرشيف مفتوح مع حلّ DOI للنص الكامل عند توفره',
  allowedCitationPatterns: [HAL_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ HAL: مرّر مصطلحات إنجليزية أو فرنسية واضحة للوصول للأوراق والملخصات المفتوحة. استخدم academic_open عند توفر DOI.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('HAL_API_URL', 'https://api.archives-ouvertes.fr');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      rows: String(Math.min(Math.max(limit, 1), 8)),
      wt: 'json',
      fl: 'docid,halId_s,title_s,authFullName_s,abstract_s,uri_s,producedDateY_i,language_s,doiId_s,journalTitle_s',
    });
    return withConnectorResilience({
      id: 'hal',
      cache,
      cacheKey: `hal:s:${params.toString()}`,
      ttlMs: 5 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}/search/?${params.toString()}`, {}, { label: 'HAL', signal });
        const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
        const items = docs.map((d) => {
          const title = stripHtmlAndXml(Array.isArray(d.title_s) ? d.title_s[0] : d.title_s || '');
          const abstract = stripHtmlAndXml(Array.isArray(d.abstract_s) ? d.abstract_s[0] : d.abstract_s || '');
          const doi = normalizeDoi(d.doiId_s);
          const halId = String(d.halId_s || '').trim();
          const uri = String(d.uri_s || '').trim();
          const url = doi ? `https://doi.org/${doi}` : (uri.startsWith('https://') ? uri : (halId ? `https://hal.science/${halId}` : null));
          const year = String(d.producedDateY_i || '');
          const lang = Array.isArray(d.language_s) && d.language_s[0] ? String(d.language_s[0]).slice(0, 2) : detectTextLanguage(`${title} ${abstract}`, 'en');
          const text = (abstract || `${title}${year ? ` (${year})` : ''}.`).slice(0, 1400);
          return makeEvidenceItem({
            id: `hal:${halId || d.docid}`,
            recordId: halId || d.docid,
            serverId: 'hal',
            serverNameAr: 'HAL',
            title,
            author: formatAuthors(d.authFullName_s || []),
            year,
            venue: stripHtmlAndXml(d.journalTitle_s || 'HAL Open Archive'),
            lang,
            text,
            openAccess: true,
            canOpenFull: Boolean(doi),
            contentDepth: 'abstract_only',
            identifiers: { doi, halId },
            citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [HAL_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: Number(data?.response?.numFound || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw Object.assign(new Error('معرّف وثيقة HAL غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('HAL_API_URL', 'https://api.archives-ouvertes.fr');
    const directDoi = cleanId.toLowerCase().startsWith('doi:')
      ? normalizeDoi(cleanId.slice(4))
      : (cleanId.startsWith('10.') ? normalizeDoi(cleanId) : '');
    return withConnectorResilience({
      id: 'hal',
      cache,
      cacheKey: `hal:o:${cleanId}`,
      ttlMs: 10 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        if (!directDoi && !/^[A-Za-z0-9._-]{3,64}$/.test(cleanId)) {
          throw Object.assign(new Error('معرّف وثيقة HAL غير صالح.'), { status: 400 });
        }
        const queryExpr = directDoi ? `doiId_s:"${directDoi}"` : `halId_s:"${cleanId}"`;
        const params = new URLSearchParams({
          q: queryExpr,
          rows: '1',
          wt: 'json',
          fl: 'docid,halId_s,title_s,authFullName_s,abstract_s,uri_s,producedDateY_i,language_s,doiId_s,journalTitle_s',
        });
        const { data } = await fetchJsonSafe(`${base}/search/?${params.toString()}`, {}, { label: 'HAL', signal }).catch(() => ({ data: {} }));
        const d = Array.isArray(data?.response?.docs) ? data.response.docs[0] : null;
        if (!d && !directDoi) {
          throw Object.assign(new Error('لم يُعثر على الوثيقة في HAL.'), { status: 404 });
        }
        const title = stripHtmlAndXml(Array.isArray(d?.title_s) ? d.title_s[0] : d?.title_s || directDoi || cleanId);
        const abstract = stripHtmlAndXml(Array.isArray(d?.abstract_s) ? d.abstract_s[0] : d?.abstract_s || '');
        const doi = directDoi || normalizeDoi(d?.doiId_s);
        const halId = String(d?.halId_s || '').trim();
        const uri = String(d?.uri_s || '').trim();
        const url = doi ? `https://doi.org/${doi}` : (uri.startsWith('https://') ? uri : (halId ? `https://hal.science/${halId}` : null));
        const year = String(d?.producedDateY_i || '');
        const lang = Array.isArray(d?.language_s) && d.language_s[0] ? String(d.language_s[0]).slice(0, 2) : detectTextLanguage(`${title} ${abstract}`, 'en');
        const resolved = doi ? await resolveFullTextByDoi(doi, { cache, signal }) : { found: false };
        const bodyText = resolved?.found ? resolved.text : (abstract || `${title}${year ? ` (${year})` : ''}.`);
        return {
          id: `hal:${halId || d?.docid || cleanId}`,
          recordId: halId || cleanId,
          serverId: 'hal',
          serverNameAr: 'HAL',
          title,
          originalTitle: title,
          author: formatAuthors(d?.authFullName_s || [], 8),
          year,
          venue: stripHtmlAndXml(d?.journalTitle_s || 'HAL Open Archive'),
          lang,
          text: bodyText,
          originalText: bodyText,
          contentDepth: resolved?.found ? 'full_text' : 'abstract_only',
          ...(resolved?.found ? { fullTextSource: resolved.fullTextSource } : {}),
          footnotes: depthFootnote(resolved, 'ملخص فقط — لم يُعثر على نص كامل مفتوح قابل للتحليل عبر DOI.'),
          metadata: { doi, halId },
          citation: buildCitationMarkdown(`${title.slice(0, 60)}${year ? ` (${year})` : ''}`, url, [HAL_URL_RE, DOI_RE]),
        };
      },
    });
  },
};

function createWikimediaConnector({ id, nameAr, groupAr, envUrlVar, defaultBaseUrlForLang, allowedPatterns, defaultLang, guidance, supportedFilters = ['difficulty'] }) {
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
    supportedFilters,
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
      return withConnectorResilience({
        id,
        cache,
        cacheKey: `${id}:s:${targetLang}:${params.toString()}`,
        ttlMs: 10 * 60_000,
        signal,
        fetcher: async () => {
          const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: nameAr, signal });
          const rows = Array.isArray(data?.query?.search) ? data.query.search : [];
          const host = id === 'wikisource_ar' ? 'https://ar.wikisource.org' : `https://${targetLang}.wikipedia.org`;
          const items = rows.map((r) => {
            const title = stripHtmlAndXml(r.title || '');
            const snippet = stripHtmlAndXml(r.snippet || '');
            const encoded = encodeUrlParens(encodeURIComponent(String(r.title || '').replace(/\s+/g, '_')));
            return makeEvidenceItem({
              id: `${id}:${targetLang}:${r.pageid}`,
              recordId: `${targetLang}:${r.pageid}`,
              serverId: id,
              serverNameAr: nameAr,
              title,
              venue: nameAr,
              lang: targetLang,
              layer: 'secondary',
              text: snippet,
              openAccess: true,
              canOpenFull: Boolean(r.pageid),
              contentDepth: 'abstract_only',
              identifiers: { pageid: r.pageid, lang: targetLang },
              citation: buildCitationMarkdown(title.slice(0, 60), `${host}/wiki/${encoded}`, allowedPatterns),
            });
          });
          return { items, totalHits: Number(data?.query?.searchinfo?.totalhits || items.length) };
        },
      });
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
      return withConnectorResilience({
        id,
        cache,
        cacheKey: `${id}:o:${targetLang}:${pageId}`,
        ttlMs: 15 * 60_000,
        asRecord: true,
        signal,
        fetcher: async () => {
          const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: nameAr, signal });
          const page = data?.query?.pages?.[pageId] || {};
          const title = stripHtmlAndXml(page.title || pageId);
          const text = String(page.extract || '').trim() || 'لا يتوفر نص مستخرج لهذه الصفحة.';
          const host = id === 'wikisource_ar' ? 'https://ar.wikisource.org' : `https://${targetLang}.wikipedia.org`;
          const encoded = encodeUrlParens(encodeURIComponent(String(page.title || '').replace(/\s+/g, '_')));
          const url = page.fullurl?.startsWith('https://') ? encodeUrlParens(page.fullurl) : `${host}/wiki/${encoded}`;
          return {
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
            contentDepth: page.extract ? 'full_text' : 'abstract_only',
            footnotes: '',
            metadata: { pageid: Number(pageId), lang: targetLang },
            citation: buildCitationMarkdown(title.slice(0, 60), url, allowedPatterns),
          };
        },
      });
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
  supportedFilters: ['difficulty'],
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
  supportedFilters: ['difficulty', 'author', 'work'],
  guidance: 'لويكي مصدر العربي: مصدر نصوص تراثية ومخطوطات عربية مفتوحة؛ استخدم الاستعلام العربي الأصيل.',
});

export const backboneConnectors = [
  doajConnector,
  openaireConnector,
  halConnector,
  wikipediaConnector,
  wikisourceArConnector,
];
