import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown, trimLabelAtBoundary } from '../core/citations.mjs';
import {
  decodeHtmlEntities,
  detectTextLanguage,
  fetchJsonSafe,
  fetchTextWithAllowedHosts,
  stripHtmlAndXml,
} from '../core/http-utils.mjs';
import { DOI_RE, formatAuthors, makeEvidenceItem, mapIso639Lang, normalizeDoi, resolveSortAndYearFrom, withConnectorResilience } from './connector-kit.mjs';
import {
  CORE_UNAVAILABLE_RE,
  extractGrobidTeiFullText,
  fetchPmcJatsByPmcid,
  isAllowedOpenAlexContentUrl,
  rebuildOpenAlexAbstract,
  resolveFullTextByDoi,
  trimAtBoundary,
} from './fulltext-kit.mjs';

const OPENALEX_URL_RE = /^https:\/\/openalex\.org\/W\d+$/;
const CORE_URL_RE = /^https:\/\/core\.ac\.uk\/(?:works|outputs)\/\d+$/;

function classifyOpenAlexSourceTier(w) {
  const workType = String(w?.type || '').trim().toLowerCase();
  if (workType === 'dissertation') return 'thesis';
  if (workType === 'preprint') return 'preprint';
  if (workType === 'paratext' || workType === 'erratum') return 'unvetted_upload';
  const sourceType = String(w?.primary_location?.source?.type || '').trim().toLowerCase();
  if (['article', 'review', 'book-chapter'].includes(workType) && sourceType === 'journal') {
    return 'peer_reviewed';
  }
  return 'academic_repository';
}

export const openalexConnector = {
  id: 'openalex',
  nameAr: 'OpenAlex (فهرس علمي ونص كامل TEI — مفتاح مجاني اختياري)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['ar', 'en', 'multi'],
  needsKey: true,
  envKeyName: 'OPENALEX_API_KEY',
  isAvailable: () => Boolean((process.env.OPENALEX_API_KEY || '').trim()),
  rateLimitNote: 'مفتاح مجاني اختياري ($1/يوم) — يوفر النص الكامل GROBID TEI XML لأكثر من 70 مليون عمل مفتوح',
  allowedCitationPatterns: [OPENALEX_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ OpenAlex: فهرس علمي شامل مع نص كامل TEI XML للأعمال المفتوحة؛ استخدم مصطلحات علمية إنجليزية دقيقة وافتح النتائج ذات has_content عبر academic_open.',
  async search({ query, limit = 5, sort, yearFrom, filters = {}, signal, cache }) {
    const apiKey = (process.env.OPENALEX_API_KEY || '').trim();
    if (!apiKey) {
      throw Object.assign(new Error('يتطلب OpenAlex مفتاح OPENALEX_API_KEY المجاني.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('OPENALEX_API_URL', 'https://api.openalex.org');
    const { effectiveSort, effectiveYearFrom } = resolveSortAndYearFrom({ sort, yearFrom, filters });
    const cleanQuery = String(query || '').trim();
    const perPage = String(Math.min(Math.max(Number(limit) || 5, 1), 8));
    const typeFilter = String(filters?.openalexTypes || '').trim();
    const filterParts = [typeFilter ? `has_content.grobid_xml:true,type:${typeFilter}` : 'has_content.grobid_xml:true'];
    const fallbackFilterParts = [];
    if (effectiveYearFrom) {
      filterParts.push(`from_publication_date:${effectiveYearFrom}-01-01`);
      fallbackFilterParts.push(`from_publication_date:${effectiveYearFrom}-01-01`);
    }
    if (filters?.author) {
      const authorFilter = `raw_author_name.search:${String(filters.author).replace(/[,]/g, ' ').trim()}`;
      filterParts.push(authorFilter);
      fallbackFilterParts.push(authorFilter);
    }
    if (filters?.work) {
      const workFilter = `title.search:${String(filters.work).replace(/[,]/g, ' ').trim()}`;
      filterParts.push(workFilter);
      fallbackFilterParts.push(workFilter);
    }
    const primaryFilter = filterParts.join(',');
    const selectFields = 'id,doi,type,title,display_name,publication_year,language,authorships,primary_location,open_access,abstract_inverted_index,cited_by_count,has_content,content_urls';
    const params = new URLSearchParams({
      search: cleanQuery,
      'per-page': perPage,
      filter: primaryFilter,
      select: selectFields,
    });
    const fallbackParams = new URLSearchParams({
      search: cleanQuery,
      'per-page': perPage,
      ...(fallbackFilterParts.length ? { filter: fallbackFilterParts.join(',') } : {}),
      select: selectFields,
    });
    if (effectiveSort === 'recent') {
      params.set('sort', 'publication_year:desc');
      fallbackParams.set('sort', 'publication_year:desc');
    } else if (effectiveSort === 'cited') {
      params.set('sort', 'cited_by_count:desc');
      fallbackParams.set('sort', 'cited_by_count:desc');
    }
    const authHeaders = { Authorization: `Bearer ${apiKey}` };
    return withConnectorResilience({
      id: 'openalex',
      cache,
      cacheKey: `openalex:s:${cleanQuery}:${perPage}:${typeFilter}:${effectiveSort}:${effectiveYearFrom || ''}:${filters?.author || ''}:${filters?.work || ''}`,
      ttlMs: 5 * 60_000,
      signal,
      fetcher: async () => {
        let { data } = await fetchJsonSafe(`${base}/works?${params.toString()}`, { headers: authHeaders }, {
          label: 'OpenAlex',
          secretToRedact: apiKey,
          signal,
          timeoutMs: 14_000,
        });
        let rows = Array.isArray(data?.results) ? data.results : [];
        if (rows.length === 0) {
          ({ data } = await fetchJsonSafe(`${base}/works?${fallbackParams.toString()}`, { headers: authHeaders }, {
            label: 'OpenAlex',
            secretToRedact: apiKey,
            signal,
            timeoutMs: 14_000,
          }));
          rows = Array.isArray(data?.results) ? data.results : [];
        }
        const items = rows.map((w) => {
          const title = stripHtmlAndXml(w.title || w.display_name || '');
          const abstract = rebuildOpenAlexAbstract(w.abstract_inverted_index);
          const oaId = String(w.id || '').split('/').pop() || '';
          const doi = normalizeDoi(w.doi);
          const url = doi ? `https://doi.org/${doi}` : (/^W\d+$/.test(oaId) ? `https://openalex.org/${oaId}` : null);
          const year = String(w.publication_year || '');
          const lang = mapIso639Lang(w.language) || detectTextLanguage(`${title} ${abstract}`, 'en');
          const hasGrobidXml = Boolean(w.has_content?.grobid_xml && w.content_urls?.grobid_xml);
          return makeEvidenceItem({
            id: `openalex:${oaId}`,
            recordId: oaId,
            serverId: 'openalex',
            serverNameAr: 'OpenAlex',
            title,
            author: formatAuthors((w.authorships || []).map((a) => a.author?.display_name)),
            year,
            venue: stripHtmlAndXml(w.primary_location?.source?.display_name || ''),
            lang,
            text: (abstract || `${title}${year ? ` (${year})` : ''}.`).slice(0, 1400),
            openAccess: Boolean(w.open_access?.is_oa || hasGrobidXml),
            canOpenFull: Boolean(hasGrobidXml || /^W\d+$/.test(oaId)),
            contentDepth: 'abstract_only',
            sourceTier: classifyOpenAlexSourceTier(w),
            identifiers: {
              openalexId: oaId,
              doi,
              hasGrobidXml,
              ...(w.type ? { workType: String(w.type) } : {}),
              ...(w.cited_by_count !== undefined ? { citedByCount: w.cited_by_count } : {}),
            },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [OPENALEX_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: Number(data?.meta?.count || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const apiKey = (process.env.OPENALEX_API_KEY || '').trim();
    if (!apiKey) {
      throw Object.assign(new Error('يتطلب OpenAlex مفتاح OPENALEX_API_KEY المجاني.'), { status: 400 });
    }
    const oaId = String(id || '').trim();
    if (!/^W\d+$/.test(oaId)) {
      throw Object.assign(new Error('معرّف OpenAlex غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('OPENALEX_API_URL', 'https://api.openalex.org');
    const authHeaders = { Authorization: `Bearer ${apiKey}` };
    return withConnectorResilience({
      id: 'openalex',
      cache,
      cacheKey: `openalex:o:${oaId}`,
      ttlMs: 15 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        const params = new URLSearchParams({
          select: 'id,doi,title,display_name,publication_year,language,authorships,primary_location,open_access,abstract_inverted_index,cited_by_count,has_content,content_urls,ids',
        });
        const { data: w } = await fetchJsonSafe(`${base}/works/${oaId}?${params.toString()}`, { headers: authHeaders }, {
          label: 'OpenAlex',
          secretToRedact: apiKey,
          signal,
        });
        const title = stripHtmlAndXml(w?.title || w?.display_name || oaId);
        const abstract = rebuildOpenAlexAbstract(w?.abstract_inverted_index);
        const doi = normalizeDoi(w?.doi);
        const url = doi ? `https://doi.org/${doi}` : `https://openalex.org/${oaId}`;
        const year = String(w?.publication_year || '');
        const author = formatAuthors((w?.authorships || []).map((a) => a.author?.display_name), 8);
        const venue = stripHtmlAndXml(w?.primary_location?.source?.display_name || '');
        const lang = mapIso639Lang(w?.language) || detectTextLanguage(`${title} ${abstract}`, 'en');

        let fullText = '';
        let fullTextSource = '';
        const teiUrl = w?.has_content?.grobid_xml ? String(w?.content_urls?.grobid_xml || '').trim() : '';
        if (teiUrl && isAllowedOpenAlexContentUrl(teiUrl)) {
          try {
            const { text: teiXml } = await fetchTextWithAllowedHosts(
              teiUrl,
              isAllowedOpenAlexContentUrl,
              { headers: authHeaders },
              { label: 'OpenAlex Fulltext', secretToRedact: apiKey, signal, timeoutMs: 14_000, maxBytes: 1_800_000 }
            );
            const parsed = extractGrobidTeiFullText(teiXml, { maxChars: 12_000 });
            if (parsed.length >= 150) {
              fullText = parsed;
              fullTextSource = 'openalex_tei';
            }
          } catch (err) {
            if (signal?.aborted) throw err;
            if (err?.code === 'DISALLOWED_REDIRECT' || err?.code === 'DISALLOWED_HOST') throw err;
          }
        }

        if (!fullText) {
          const pmcidRaw = String(w?.ids?.pmcid || '').split('/').pop() || '';
          if (/^PMC\d+$/i.test(pmcidRaw)) {
            try {
              const pmc = await fetchPmcJatsByPmcid(pmcidRaw, { cache, signal });
              if (pmc?.found) {
                fullText = pmc.text;
                fullTextSource = 'pmc_jats';
              }
            } catch (err) {
              if (signal?.aborted) throw err;
            }
          } else if (doi) {
            const resolved = await resolveFullTextByDoi(doi, { cache, signal });
            if (resolved?.found) {
              fullText = resolved.text;
              fullTextSource = resolved.fullTextSource;
            }
          }
        }

        const hasFull = Boolean(fullText);
        const bodyText = hasFull ? fullText : (abstract || 'لا يتوفر ملخص مفتوح لهذا السجل في OpenAlex.');
        const notes = [
          hasFull
            ? (fullTextSource === 'openalex_tei'
              ? 'نص كامل مفتوح الوصول مستخرج من GROBID TEI XML على OpenAlex.'
              : 'نص كامل مفتوح الوصول مسترجع بالاعتماد على معرّف DOI/PMCID.')
            : 'ملخص وبيانات وصفية فقط — لا يتوفر نص كامل مفتوح في OpenAlex لهذا العمل.',
          w?.cited_by_count !== undefined ? `عدد الاستشهادات المسجلة: ${w.cited_by_count}` : '',
        ].filter(Boolean).join(' · ');

        return {
          id: `openalex:${oaId}`,
          recordId: oaId,
          serverId: 'openalex',
          serverNameAr: 'OpenAlex',
          title,
          originalTitle: title,
          author,
          year,
          venue,
          lang,
          text: bodyText,
          originalText: bodyText,
          contentDepth: hasFull ? 'full_text' : 'abstract_only',
          ...(hasFull ? { fullTextSource } : {}),
          footnotes: notes,
          metadata: { openalexId: oaId, doi, citedByCount: w?.cited_by_count },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [OPENALEX_URL_RE, DOI_RE]),
        };
      },
    });
  },
};

export const coreConnector = {
  id: 'core',
  nameAr: 'CORE (مستودع الأبحاث الكاملة — مفتاح مجاني اختياري)',
  groupAr: 'العمود الفقري الأكاديمي المفتوح',
  transport: 'rest',
  languages: ['en', 'ar', 'multi'],
  needsKey: true,
  envKeyName: 'CORE_API_KEY',
  isAvailable: () => Boolean((process.env.CORE_API_KEY || '').trim()),
  rateLimitNote: 'مفتاح مجاني غير تجاري اختياري — يتيح البحث في النص الكامل لأكثر من 200 مليون ورقة مفتوحة',
  allowedCitationPatterns: [CORE_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ CORE: يجمع النصوص الكاملة من المستودعات الجامعية العالمية؛ استخدم academic_open لجلب النص الكامل للأوراق المناسبة.',
  async search({ query, limit = 5, sort, yearFrom, filters = {}, signal, cache }) {
    const apiKey = (process.env.CORE_API_KEY || '').trim();
    if (!apiKey) {
      throw Object.assign(new Error('يتطلب CORE مفتاح CORE_API_KEY المجاني.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('CORE_API_URL', 'https://api.core.ac.uk/v3');
    const { effectiveSort, effectiveYearFrom } = resolveSortAndYearFrom({ sort, yearFrom, filters });
    const cleanQuery = String(query || '').trim();
    const maxRows = String(Math.min(Math.max(Number(limit) || 5, 1), 8));
    const qParts = [cleanQuery];
    if (effectiveYearFrom) qParts.push(`yearPublished>=${effectiveYearFrom}`);
    if (filters?.author) qParts.push(`authors:"${String(filters.author).replace(/["\\]/g, '').trim()}"`);
    if (filters?.work) qParts.push(`title:"${String(filters.work).replace(/["\\]/g, '').trim()}"`);
    const qStr = qParts.filter(Boolean).join(' AND ');
    const params = new URLSearchParams({
      format: 'json',
      q: qStr,
      limit: maxRows,
    });
    if (effectiveSort === 'recent') {
      params.set('sort', 'yearPublished:desc');
    } else if (effectiveSort === 'cited') {
      params.set('sort', 'citationCount:desc');
    }
    return withConnectorResilience({
      id: 'core',
      cache,
      cacheKey: `core:s:${qStr}:${maxRows}:${effectiveSort}`,
      ttlMs: 10 * 60_000,
      minIntervalMs: 250,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(
          `${base}/search/works?${params.toString()}`,
          { headers: { Authorization: `Bearer ${apiKey}` } },
          { label: 'CORE', secretToRedact: apiKey, signal, timeoutMs: 14_000 }
        );
        const rows = Array.isArray(data?.results) ? data.results : [];
        const items = rows.map((w) => {
          const workId = String(w.id || '').trim();
          const doi = normalizeDoi(w.doi);
          const url = doi
            ? `https://doi.org/${doi}`
            : (/^\d+$/.test(workId) ? `https://core.ac.uk/works/${workId}` : null);
          const title = stripHtmlAndXml(w.title || `CORE ${workId}`);
          const abstract = stripHtmlAndXml(w.abstract || '');
          const rawFt = decodeHtmlEntities(String(w.fullText || '')).replace(/\r\n/g, '\n').trim();
          const hasUsableFt = Boolean(rawFt && rawFt.length >= 120 && !CORE_UNAVAILABLE_RE.test(rawFt));
          if (hasUsableFt && /^\d+$/.test(workId)) {
            cache?.set(`core:ft:${workId}`, trimAtBoundary(rawFt, 12_000), 20 * 60_000);
          }
          const year = String(w.yearPublished || '');
          const authors = formatAuthors((w.authors || []).map((a) => (typeof a === 'string' ? a : a?.name)).filter(Boolean));
          const venue = stripHtmlAndXml(w.journals?.[0]?.title || w.publisher || 'CORE Open Access');
          const snippet = (abstract || (hasUsableFt ? rawFt.slice(0, 1200) : '') || `${title}${year ? ` (${year})` : ''}.`).slice(0, 1400);
          return makeEvidenceItem({
            id: `core:${workId || doi}`,
            recordId: workId,
            serverId: 'core',
            serverNameAr: 'CORE',
            title,
            author: authors,
            year,
            venue,
            lang: detectTextLanguage(`${title} ${abstract}`, 'en'),
            text: snippet,
            openAccess: true,
            canOpenFull: Boolean(/^\d+$/.test(workId)),
            contentDepth: 'abstract_only',
            identifiers: { coreId: workId, doi, hasCachedFullText: hasUsableFt },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [CORE_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: Number(data?.totalHits || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const apiKey = (process.env.CORE_API_KEY || '').trim();
    if (!apiKey) {
      throw Object.assign(new Error('يتطلب CORE مفتاح CORE_API_KEY المجاني.'), { status: 400 });
    }
    const workId = String(id || '').trim();
    if (!/^\d+$/.test(workId)) {
      throw Object.assign(new Error('معرّف CORE غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('CORE_API_URL', 'https://api.core.ac.uk/v3');
    return withConnectorResilience({
      id: 'core',
      cache,
      cacheKey: `core:o:${workId}`,
      ttlMs: 15 * 60_000,
      minIntervalMs: 250,
      asRecord: true,
      signal,
      fetcher: async () => {
        const cachedFt = cache?.get(`core:ft:${workId}`) || '';
        const { data: w } = await fetchJsonSafe(
          `${base}/works/${encodeURIComponent(workId)}`,
          { headers: { Authorization: `Bearer ${apiKey}` } },
          { label: 'CORE', secretToRedact: apiKey, signal, timeoutMs: 14_000 }
        ).catch((err) => {
          if (signal?.aborted) throw err;
          if (cachedFt) return { data: { id: workId } };
          throw err;
        });
        const doi = normalizeDoi(w?.doi);
        const url = doi ? `https://doi.org/${doi}` : `https://core.ac.uk/works/${workId}`;
        const title = stripHtmlAndXml(w?.title || `CORE ${workId}`);
        const abstract = stripHtmlAndXml(w?.abstract || '');
        const rawFt = decodeHtmlEntities(String(w?.fullText || '')).replace(/\r\n/g, '\n').trim();
        const freshFt = rawFt && rawFt.length >= 120 && !CORE_UNAVAILABLE_RE.test(rawFt)
          ? trimAtBoundary(rawFt, 12_000)
          : '';
        const fullText = freshFt || cachedFt;
        const hasFull = Boolean(fullText);
        const year = String(w?.yearPublished || '');
        const authors = formatAuthors((w?.authors || []).map((a) => (typeof a === 'string' ? a : a?.name)).filter(Boolean), 8);
        const venue = stripHtmlAndXml(w?.journals?.[0]?.title || w?.publisher || 'CORE Open Access');
        const bodyText = hasFull ? fullText : (abstract || 'لا يتوفر نص كامل متاح لهذا السجل في CORE.');
        return {
          id: `core:${workId}`,
          recordId: workId,
          serverId: 'core',
          serverNameAr: 'CORE',
          title,
          originalTitle: title,
          author: authors,
          year,
          venue,
          lang: detectTextLanguage(`${title} ${bodyText.slice(0, 500)}`, 'en'),
          text: bodyText,
          originalText: bodyText,
          contentDepth: hasFull ? 'full_text' : 'abstract_only',
          ...(hasFull ? { fullTextSource: 'core_fulltext' } : {}),
          footnotes: hasFull
            ? 'نص كامل مفتوح الوصول مسترجع من مستودع CORE.'
            : 'ملخص فقط — لم تُتح واجهة CORE النص الكامل لهذا العمل.',
          metadata: { coreId: workId, doi },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 76)}${year ? ` (${year})` : ''}`, url, [CORE_URL_RE, DOI_RE]),
        };
      },
    });
  },
};

export const fulltextConnectors = [
  openalexConnector,
  coreConnector,
];
