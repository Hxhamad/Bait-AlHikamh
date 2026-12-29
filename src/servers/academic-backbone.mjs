import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown, encodeUrlParens, trimLabelAtBoundary } from '../core/citations.mjs';
import { detectTextLanguage, fetchJsonSafe, stripHtmlAndXml } from '../core/http-utils.mjs';
import { DOI_RE, formatAuthors, makeEvidenceItem, mapIso639Lang, normalizeDoi, resolveSortAndYearFrom, withConnectorResilience } from './connector-kit.mjs';
import {
  extractWikimediaParsedHtmlText,
  fetchArxivHtmlFullText,
  fetchPmcJatsByPmcid,
  resolveFullTextByDoi,
  selectRelevantExcerpt,
  trimAtBoundary,
} from './fulltext-kit.mjs';

const DOAJ_URL_RE = /^https:\/\/doaj\.org\/article\/[A-Za-z0-9_-]+$/;
const OPENAIRE_URL_RE = /^https:\/\/explore\.openaire\.eu\/search\/result\?pid=(?:[A-Za-z0-9._:/-]|%[0-9A-Fa-f]{2})+$/;
const HAL_URL_RE = /^https:\/\/(?:hal\.science|hal\.archives-ouvertes\.fr)\/[A-Za-z0-9._-]+(?:v\d+)?$/;
const WIKIPEDIA_URL_RE = /^https:\/\/(?:ar|en)\.wikipedia\.org\/wiki\/[^\s<>"]+$/;
const WIKISOURCE_AR_URL_RE = /^https:\/\/ar\.wikisource\.org\/wiki\/[^\s<>"]+$/;
const WIKISOURCE_EN_URL_RE = /^https:\/\/en\.wikisource\.org\/wiki\/[^\s<>"]+$/;
const WIKIBOOKS_URL_RE = /^https:\/\/(?:ar|en)\.wikibooks\.org\/wiki\/[^\s<>"]+$/;
const ARXIV_ID_EXTRACT_RE = /^(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/[0-9]{7})(?:v\d+)?$/;

function depthFootnote(resolved, fallbackNote) {
  if (resolved?.found) {
    if (resolved.fullTextSource === 'pmc_jats') return 'نص كامل مفتوح الوصول مسترجع عبر NCBI PMC بالاعتماد على معرّف DOI/PMCID.';
    if (resolved.fullTextSource === 'arxiv_html') return 'نص كامل مفتوح الوصول مسترجع من نسخة arXiv HTML الرسمية.';
    if (resolved.fullTextSource === 'openalex_tei') return 'نص كامل مفتوح الوصول مسترجع عبر OpenAlex TEI XML بالاعتماد على معرّف DOI.';
    if (resolved.fullTextSource === 'core_fulltext') return 'نص كامل مفتوح الوصول مسترجع عبر CORE بالاعتماد على معرّف DOI.';
    return 'نص كامل مفتوح الوصول مسترجع عبر معرّف DOI.';
  }
  return fallbackNote;
}

function normalizeArxivId(raw) {
  const clean = String(raw || '').trim().replace(/^arxiv:/i, '');
  return ARXIV_ID_EXTRACT_RE.test(clean) ? clean : '';
}

function normalizePmcId(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  if (/^PMC\d+$/.test(clean)) return clean;
  return '';
}

function extractOpenAireExtraIds(r) {
  const allPids = [
    ...(Array.isArray(r?.pids) ? r.pids : []),
    ...((Array.isArray(r?.instances) ? r.instances : []).flatMap((inst) => (Array.isArray(inst?.pids) ? inst.pids : []))),
  ];
  let arxivId = '';
  let pmcid = '';
  for (const p of allPids) {
    const scheme = String(p?.scheme || '').toLowerCase();
    const val = String(p?.value || '').trim();
    if (!arxivId && scheme === 'arxiv') arxivId = normalizeArxivId(val);
    if (!pmcid && (scheme === 'pmc' || scheme === 'pmcid')) pmcid = normalizePmcId(val);
  }
  return { arxivId, pmcid };
}

async function resolveMultiIdFullText({ pmcid = '', arxivId = '', doi = '', cache, signal }) {
  if (pmcid) {
    const pmcRes = await fetchPmcJatsByPmcid(pmcid, { cache, signal }).catch((err) => {
      if (signal?.aborted) throw err;
      return { found: false };
    });
    if (pmcRes?.found) return pmcRes;
  }
  if (arxivId) {
    const arxivRes = await fetchArxivHtmlFullText(arxivId, { cache, signal });
    if (arxivRes?.found) return arxivRes;
  }
  if (doi) {
    return resolveFullTextByDoi(doi, { cache, signal, skipArxivHtml: Boolean(arxivId) });
  }
  return { found: false };
}

function sanitizeDoajQuery(raw) {
  let s = String(raw || '');
  const phrases = [];
  s = s.replace(/"([^"]{2,80})"/g, (_m, inner) => {
    const cleanInner = inner.replace(/[()[\]{}^~*?:\\/+!]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanInner) return ' ';
    const idx = phrases.push(`"${cleanInner}"`) - 1;
    return ` __DOAJ_PH_${idx}__ `;
  });
  s = s
    .replace(/[()[\]{}"'^~*?:\\/+!]/g, ' ')
    .replace(/\b(?:AND|OR|NOT)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.replace(/__DOAJ_PH_(\d+)__/g, (_m, idx) => phrases[Number(idx)] || '').replace(/\s+/g, ' ').trim();
}

function escapeLuceneQuoted(val) {
  return String(val || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function isMatchingHost(urlStr, expectedBaseUrl) {
  try {
    const candidate = new URL(urlStr);
    const expected = new URL(expectedBaseUrl);
    return candidate.protocol === 'https:'
      && !candidate.username
      && !candidate.password
      && candidate.hostname.toLowerCase() === expected.hostname.toLowerCase();
  } catch {
    return false;
  }
}

function classifyOpenAireSourceTier(r) {
  const tokens = [
    r?.subType,
    r?.resourceType?.name,
    r?.resourceType?.label,
    r?.type,
    ...(Array.isArray(r?.types) ? r.types : []),
    ...(Array.isArray(r?.instances) ? r.instances.map((i) => i?.type) : []),
  ].filter(Boolean).map((v) => String(v).toLowerCase()).join(' | ');
  if (/doctoral thesis|master thesis|bachelor thesis|dissertation|\bthesis\b|thèse/.test(tokens)) return 'thesis';
  if (/pre[- ]?print/.test(tokens)) return 'preprint';
  if (/conference\s*(?:object|abstract|paper|proceeding)|meeting abstract/.test(tokens)) return 'conference_abstract';
  if (/erratum|retract/.test(tokens)) return 'unvetted_upload';
  if (/\barticle\b/.test(tokens) && r?.container?.name) return 'peer_reviewed';
  return 'academic_repository';
}

function classifyHalSourceTier(d) {
  const dt = String(d?.docType_s || '').trim().toUpperCase();
  if (dt === 'THESE' || dt === 'HDR' || dt === 'MEM' || /THESIS|DISSERTATION|THÈSE/i.test(dt)) return 'thesis';
  if (dt === 'UNDEFINED' || dt === 'PREPRINT' || /PRE[- ]?PRINT|WORKING/i.test(dt)) return 'preprint';
  if (dt === 'COMM' || /CONFERENCE|ABSTRACT|CONGRESS/i.test(dt)) return 'conference_abstract';
  if (dt === 'ERRATUM' || /RETRACT/i.test(dt)) return 'unvetted_upload';
  if (dt === 'ART' || dt === 'JOURNAL_ARTICLE') return 'peer_reviewed';
  return 'academic_repository';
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
  async search({ query, limit = 5, sort, yearFrom, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('DOAJ_API_URL', 'https://doaj.org/api');
    const { effectiveSort, effectiveYearFrom } = resolveSortAndYearFrom({ sort, yearFrom, filters });
    const q = sanitizeDoajQuery(query);
    if (!q) return { items: [], totalHits: 0, cached: false, latencyMs: 0 };
    const effectiveQuery = effectiveYearFrom ? `(${q}) AND bibjson.year:[${effectiveYearFrom} TO *]` : q;
    const pageSize = Math.min(Math.max(limit, 1), 8);
    const sortParam = effectiveSort === 'recent' ? '&sort=bibjson.year:desc' : '';
    return withConnectorResilience({
      id: 'doaj',
      cache,
      cacheKey: `doaj:s:${effectiveQuery}:${pageSize}:${effectiveSort}`,
      ttlMs: 5 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}/search/articles/${encodeURIComponent(effectiveQuery)}?pageSize=${pageSize}${sortParam}`, {}, { label: 'DOAJ', signal });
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
          const lang = mapIso639Lang(bj.journal?.language) || detectTextLanguage(`${title} ${abstract}`, 'en');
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
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [DOAJ_URL_RE, DOI_RE]),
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
          lang = mapIso639Lang(bj.journal?.language) || detectTextLanguage(`${title} ${abstract}`, 'en');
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
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [DOAJ_URL_RE, DOI_RE]),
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
  async search({ query, limit = 5, sort, yearFrom, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('OPENAIRE_API_URL', 'https://api.openaire.eu');
    const { effectiveSort, effectiveYearFrom } = resolveSortAndYearFrom({ sort, yearFrom, filters });
    const params = new URLSearchParams({
      search: String(query || '').trim(),
      pageSize: String(Math.min(Math.max(limit, 1), 8)),
      type: 'publication',
    });
    if (effectiveYearFrom) {
      params.set('fromPublicationDate', `${effectiveYearFrom}-01-01`);
    }
    if (effectiveSort === 'recent') {
      params.set('sortBy', 'publicationdate DESC');
    }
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
          const { arxivId, pmcid } = extractOpenAireExtraIds(r);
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
            openAccess: String(r.bestAccessRight?.label || '').toLowerCase().includes('open') || Boolean(arxivId || pmcid),
            canOpenFull: Boolean(doi || arxivId || pmcid),
            contentDepth: 'abstract_only',
            sourceTier: classifyOpenAireSourceTier(r),
            identifiers: {
              doi,
              openaireId: r.id || '',
              ...(arxivId ? { arxivId } : {}),
              ...(pmcid ? { pmcid } : {}),
              ...(r.subType ? { subType: String(r.subType) } : {}),
            },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [OPENAIRE_URL_RE, DOI_RE]),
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
        const { data } = await fetchJsonSafe(`${base}/graph/v2/researchProducts?${lookupParam}&pageSize=1`, {}, { label: 'OpenAIRE', signal }).catch((err) => {
          if (signal?.aborted) throw err;
          if (err?.status === 404 && directDoi) return { data: {} };
          throw err;
        });
        const r = Array.isArray(data?.results) ? data.results[0] : null;
        if (!r && !directDoi) {
          throw Object.assign(new Error('لم يُعثر على السجل في OpenAIRE.'), { status: 404 });
        }
        const title = stripHtmlAndXml(r?.mainTitle || directDoi || cleanId);
        const abstract = stripHtmlAndXml(Array.isArray(r?.descriptions) ? r.descriptions.join(' ') : r?.descriptions || '');
        const doiPid = (r?.pids || []).find((p) => String(p.scheme || '').toLowerCase() === 'doi');
        const doi = directDoi || normalizeDoi(doiPid?.value);
        const { arxivId, pmcid } = extractOpenAireExtraIds(r);
        const url = doi
          ? `https://doi.org/${doi}`
          : (r?.id ? `https://explore.openaire.eu/search/result?pid=${encodeURIComponent(r.id)}` : null);
        const year = String(r?.publicationDate || '').slice(0, 4);
        const author = formatAuthors((r?.authors || []).map((a) => a.fullName || [a.name, a.surname].filter(Boolean).join(' ')), 8);
        const venue = stripHtmlAndXml(r?.container?.name || r?.publisher || 'OpenAIRE');
        const resolved = await resolveMultiIdFullText({ pmcid, arxivId, doi, cache, signal });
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
          metadata: { doi, openaireId: r?.id || '', ...(arxivId ? { arxivId } : {}), ...(pmcid ? { pmcid } : {}) },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [OPENAIRE_URL_RE, DOI_RE]),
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
  rateLimitNote: 'مجاني بلا مفتاح — أرشيف مفتوح مع حلّ DOI وarXiv للنص الكامل عند توفره',
  allowedCitationPatterns: [HAL_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ HAL: مرّر مصطلحات إنجليزية أو فرنسية واضحة للوصول للأوراق والملخصات المفتوحة. استخدم academic_open عند توفر DOI أو معرّف arXiv.',
  async search({ query, limit = 5, sort, yearFrom, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('HAL_API_URL', 'https://api.archives-ouvertes.fr');
    const { effectiveSort, effectiveYearFrom } = resolveSortAndYearFrom({ sort, yearFrom, filters });
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      rows: String(Math.min(Math.max(limit, 1), 8)),
      wt: 'json',
      fq: '-docType_s:(POSTER OR SLIDE OR IMG OR VIDEO OR SOUND OR SOFTWARE)',
      fl: 'docid,halId_s,docType_s,title_s,authFullName_s,abstract_s,uri_s,producedDateY_i,language_s,doiId_s,arxivId_s,pubmedCentralId_s,journalTitle_s',
    });
    if (effectiveYearFrom) {
      params.append('fq', `producedDateY_i:[${effectiveYearFrom} TO *]`);
    }
    if (effectiveSort === 'recent') {
      params.set('sort', 'producedDateY_i desc');
    }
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
          const arxivId = normalizeArxivId(d.arxivId_s);
          const pmcid = normalizePmcId(d.pubmedCentralId_s);
          const halId = String(d.halId_s || '').trim();
          const uri = String(d.uri_s || '').trim();
          const url = doi ? `https://doi.org/${doi}` : (uri.startsWith('https://') ? uri : (halId ? `https://hal.science/${halId}` : null));
          const year = String(d.producedDateY_i || '');
          const lang = mapIso639Lang(d.language_s) || detectTextLanguage(`${title} ${abstract}`, 'en');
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
            canOpenFull: Boolean(doi || arxivId || pmcid),
            contentDepth: 'abstract_only',
            sourceTier: classifyHalSourceTier(d),
            identifiers: {
              doi,
              halId,
              ...(arxivId ? { arxivId } : {}),
              ...(pmcid ? { pmcid } : {}),
              ...(d.docType_s ? { docType: String(d.docType_s) } : {}),
            },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [HAL_URL_RE, DOI_RE]),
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
        const queryExpr = directDoi
          ? `doiId_s:"${escapeLuceneQuoted(directDoi)}"`
          : `halId_s:"${escapeLuceneQuoted(cleanId)}"`;
        const params = new URLSearchParams({
          q: queryExpr,
          rows: '1',
          wt: 'json',
          fl: 'docid,halId_s,title_s,authFullName_s,abstract_s,uri_s,producedDateY_i,language_s,doiId_s,arxivId_s,pubmedCentralId_s,journalTitle_s',
        });
        const { data } = await fetchJsonSafe(`${base}/search/?${params.toString()}`, {}, { label: 'HAL', signal }).catch((err) => {
          if (signal?.aborted) throw err;
          if (err?.status === 404 && directDoi) return { data: {} };
          throw err;
        });
        const d = Array.isArray(data?.response?.docs) ? data.response.docs[0] : null;
        if (!d && !directDoi) {
          throw Object.assign(new Error('لم يُعثر على الوثيقة في HAL.'), { status: 404 });
        }
        const title = stripHtmlAndXml(Array.isArray(d?.title_s) ? d.title_s[0] : d?.title_s || directDoi || cleanId);
        const abstract = stripHtmlAndXml(Array.isArray(d?.abstract_s) ? d.abstract_s[0] : d?.abstract_s || '');
        const doi = directDoi || normalizeDoi(d?.doiId_s);
        const arxivId = normalizeArxivId(d?.arxivId_s);
        const pmcid = normalizePmcId(d?.pubmedCentralId_s);
        const halId = String(d?.halId_s || '').trim();
        const uri = String(d?.uri_s || '').trim();
        const url = doi ? `https://doi.org/${doi}` : (uri.startsWith('https://') ? uri : (halId ? `https://hal.science/${halId}` : null));
        const year = String(d?.producedDateY_i || '');
        const lang = mapIso639Lang(d?.language_s) || detectTextLanguage(`${title} ${abstract}`, 'en');
        const resolved = await resolveMultiIdFullText({ pmcid, arxivId, doi, cache, signal });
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
          metadata: { doi, halId, ...(arxivId ? { arxivId } : {}), ...(pmcid ? { pmcid } : {}) },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [HAL_URL_RE, DOI_RE]),
        };
      },
    });
  },
};

function createWikimediaConnector({
  id,
  nameAr,
  groupAr,
  envUrlVar,
  envUrlVarByLang = null,
  defaultBaseUrlForLang,
  hostForLang,
  allowedPatterns,
  languages = ['ar', 'en'],
  defaultLang,
  guidance,
  supportedFilters = ['difficulty'],
}) {
  const resolveTargetLang = (rawLang, queryText = '') => {
    if (languages.length === 1) return languages[0];
    if (rawLang === 'en' && languages.includes('en')) return 'en';
    if (rawLang === 'ar' && languages.includes('ar')) return 'ar';
    if (queryText) {
      const detected = detectTextLanguage(queryText, defaultLang);
      if (languages.includes(detected)) return detected;
    }
    return defaultLang;
  };
  const resolveApiBase = (targetLang) => {
    const langEnvVar = envUrlVarByLang?.[targetLang];
    if (langEnvVar && (process.env[langEnvVar] || '').trim()) {
      return resolveConnectorBaseUrl(langEnvVar, defaultBaseUrlForLang(targetLang));
    }
    const rawSingle = (process.env[envUrlVar] || '').trim();
    if (rawSingle && rawSingle.includes('{lang}')) {
      return rawSingle.replace(/\{lang\}/g, targetLang).replace(/\/$/, '');
    }
    return resolveConnectorBaseUrl(envUrlVar, defaultBaseUrlForLang(targetLang));
  };
  return {
    id,
    nameAr,
    groupAr,
    transport: 'rest',
    languages: [...languages],
    needsKey: false,
    envKeyName: null,
    isAvailable: () => true,
    rateLimitNote: 'مجاني بلا مفتاح (MediaWiki API مع احتياط action=parse للصفحات المضمّنة)',
    allowedCitationPatterns: allowedPatterns,
    supportsOpen: true,
    supportedFilters,
    systemGuidance: guidance,
    async search({ query, limit = 5, lang = null, signal, cache }) {
      const targetLang = resolveTargetLang(lang, query);
      const base = resolveApiBase(targetLang);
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
          const host = hostForLang(targetLang);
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
              citation: buildCitationMarkdown(trimLabelAtBoundary(title, 76), `${host}/wiki/${encoded}`, allowedPatterns),
            });
          });
          return { items, totalHits: Number(data?.query?.searchinfo?.totalhits || items.length) };
        },
      });
    },
    async open({ id: rawId, query = '', signal, cache }) {
      const parts = String(rawId || '').split(':');
      if (parts.length === 2 && languages.length === 1 && parts[0] !== languages[0]) {
        throw Object.assign(new Error(`رمز اللغة «${parts[0]}» غير متوافق مع ${nameAr}.`), { status: 400 });
      }
      const targetLang = parts.length === 2
        ? resolveTargetLang(parts[0])
        : resolveTargetLang(defaultLang);
      const pageId = parts.length === 2 ? parts[1] : parts[0];
      if (!/^\d+$/.test(pageId)) {
        throw Object.assign(new Error('معرّف الصفحة غير صالح.'), { status: 400 });
      }
      const base = resolveApiBase(targetLang);
      const cleanQuery = String(query || '').trim();
      const params = new URLSearchParams({
        action: 'query',
        prop: 'extracts|info',
        inprop: 'url',
        explaintext: '1',
        redirects: '1',
        pageids: pageId,
        format: 'json',
      });
      return withConnectorResilience({
        id,
        cache,
        cacheKey: `${id}:o:${targetLang}:${pageId}${cleanQuery ? `:${cleanQuery.toLowerCase().slice(0, 60)}` : ''}`,
        ttlMs: 15 * 60_000,
        asRecord: true,
        signal,
        fetcher: async () => {
          const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: nameAr, signal });
          const pagesObj = data?.query?.pages && typeof data.query.pages === 'object' ? data.query.pages : {};
          const page = pagesObj[pageId] || Object.values(pagesObj)[0] || {};
          const resolvedPageId = /^\d+$/.test(String(page.pageid || '')) ? String(page.pageid) : pageId;
          let title = stripHtmlAndXml(page.title || pageId);
          let finalText = String(page.extract || '').trim();
          let usedParse = false;

          // Transcluded Wikisource/Wikibooks chapters and poetry templates often return empty or title-only `extract` from TextExtracts
          if (finalText.length < 180) {
            try {
              const parseParams = new URLSearchParams({
                action: 'parse',
                pageid: resolvedPageId,
                prop: 'text|displaytitle',
                format: 'json',
              });
              const { data: parseData } = await fetchJsonSafe(`${base}?${parseParams.toString()}`, {}, { label: nameAr, signal });
              const rawHtml = parseData?.parse?.text?.['*'] || '';
              const parsedText = extractWikimediaParsedHtmlText(rawHtml, { maxChars: 12_000 });
              if (parsedText.length > finalText.length) {
                finalText = parsedText;
                usedParse = true;
              }
              const displayTitle = stripHtmlAndXml(parseData?.parse?.displaytitle || '');
              if (displayTitle && (!title || title === pageId)) {
                title = displayTitle;
              }
            } catch (err) {
              if (signal?.aborted) throw err;
            }
          }

          if (finalText.length > 12_000) {
            finalText = cleanQuery
              ? selectRelevantExcerpt(finalText, cleanQuery, 12_000)
              : trimAtBoundary(finalText, 12_000);
          }

          const hasFull = finalText.length >= 40;
          const fullTextSource = usedParse
            ? 'wikimedia_parse'
            : (String(page.extract || '').trim() ? 'wikimedia_extract' : '');
          const host = hostForLang(targetLang);
          const encoded = encodeUrlParens(encodeURIComponent(String(page.title || title).replace(/\s+/g, '_')));
          const url = page.fullurl && isMatchingHost(page.fullurl, host)
            ? encodeUrlParens(page.fullurl)
            : `${host}/wiki/${encoded}`;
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
            text: finalText || 'لا يتوفر نص مستخرج لهذه الصفحة.',
            originalText: finalText || 'لا يتوفر نص مستخرج لهذه الصفحة.',
            contentDepth: hasFull ? 'full_text' : 'abstract_only',
            ...(fullTextSource ? { fullTextSource } : {}),
            footnotes: usedParse ? 'نص كامل مستخرج عبر action=parse للصفحة المضمّنة.' : '',
            metadata: { pageid: Number(resolvedPageId), lang: targetLang },
            citation: buildCitationMarkdown(trimLabelAtBoundary(title, 76), url, allowedPatterns),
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
  envUrlVarByLang: { ar: 'WIKIPEDIA_AR_API_URL', en: 'WIKIPEDIA_EN_API_URL' },
  defaultBaseUrlForLang: (lang) => `https://${lang}.wikipedia.org/w/api.php`,
  hostForLang: (lang) => `https://${lang}.wikipedia.org`,
  allowedPatterns: [WIKIPEDIA_URL_RE],
  languages: ['ar', 'en'],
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
  hostForLang: () => 'https://ar.wikisource.org',
  allowedPatterns: [WIKISOURCE_AR_URL_RE],
  languages: ['ar'],
  defaultLang: 'ar',
  supportedFilters: ['difficulty', 'author', 'work'],
  guidance: 'لويكي مصدر العربي: مصدر نصوص تراثية ومخطوطات عربية مفتوحة؛ استخدم الاستعلام العربي الأصيل.',
});

export const wikisourceEnConnector = createWikimediaConnector({
  id: 'wikisource_en',
  nameAr: 'ويكي مصدر الإنجليزي (كتب ووثائق أصلية)',
  groupAr: 'الكتب والمقررات المفتوحة',
  envUrlVar: 'WIKISOURCE_EN_API_URL',
  defaultBaseUrlForLang: () => 'https://en.wikisource.org/w/api.php',
  hostForLang: () => 'https://en.wikisource.org',
  allowedPatterns: [WIKISOURCE_EN_URL_RE],
  languages: ['en'],
  defaultLang: 'en',
  supportedFilters: ['difficulty', 'author', 'work'],
  guidance: 'لويكي مصدر الإنجليزي: نصوص كتب ووثائق تاريخية وعلمية أصلية مفتوحة؛ استخدم مصطلحات إنجليزية دقيقة وافتح الفصول عبر academic_open.',
});

export const wikibooksConnector = createWikimediaConnector({
  id: 'wikibooks',
  nameAr: 'ويكي الكتب (مقررات مفتوحة — عربي وإنجليزي)',
  groupAr: 'الكتب والمقررات المفتوحة',
  envUrlVar: 'WIKIBOOKS_API_URL',
  envUrlVarByLang: { ar: 'WIKIBOOKS_AR_API_URL', en: 'WIKIBOOKS_EN_API_URL' },
  defaultBaseUrlForLang: (lang) => `https://${lang}.wikibooks.org/w/api.php`,
  hostForLang: (lang) => `https://${lang}.wikibooks.org`,
  allowedPatterns: [WIKIBOOKS_URL_RE],
  languages: ['ar', 'en'],
  defaultLang: 'ar',
  supportedFilters: ['difficulty', 'author', 'work'],
  guidance: 'لويكي الكتب: مقررات وكتب تعليمية مفتوحة بالعربية والإنجليزية (مرّر lang=ar أو lang=en). تعامل معها كشروح تعليمية مساندة.',
});

export const backboneConnectors = [
  doajConnector,
  openaireConnector,
  halConnector,
  wikipediaConnector,
  wikisourceArConnector,
  wikisourceEnConnector,
  wikibooksConnector,
];
