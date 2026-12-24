import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown } from '../core/citations.mjs';
import {
  extractXmlBlocks,
  extractXmlTagText,
  fetchJsonSafe,
  fetchTextSafe,
  stripHtmlAndXml,
} from '../core/http-utils.mjs';
import { DOI_RE, formatAuthors, makeEvidenceItem, normalizeDoi, withConnectorResilience } from './connector-kit.mjs';

const EUROPEPMC_URL_RE = /^https:\/\/europepmc\.org\/article\/[A-Z]+\/[A-Za-z0-9._-]+$/;
const CLINICALTRIALS_URL_RE = /^https:\/\/clinicaltrials\.gov\/study\/NCT\d+$/;
const OPENFDA_URL_RE = /^https:\/\/(?:open\.fda\.gov\/apis\/(?:drug\/label|food\/enforcement)\/|dailymed\.nlm\.nih\.gov\/dailymed\/drugInfo\.cfm\?setid=[A-Za-z0-9-]+)$/;

function extractJatsAuthors(xml) {
  const contribs = extractXmlBlocks(xml, 'contrib');
  const names = [];
  for (const c of contribs) {
    if (!/\bcontrib-type\s*=\s*["']author["']/i.test(c) && contribs.length > 1) {
      // Allow unnamed author blocks only if surname exists
    }
    const surname = extractXmlTagText(c, 'surname');
    const given = extractXmlTagText(c, 'given-names');
    const full = [given, surname].filter(Boolean).join(' ').trim();
    if (full) names.push(full);
    if (names.length >= 8) break;
  }
  return formatAuthors(names, 6);
}

function extractJatsYear(xml) {
  const pubDates = extractXmlBlocks(xml, 'pub-date');
  for (const pd of pubDates) {
    const yr = extractXmlTagText(pd, 'year');
    if (/^\d{4}$/.test(yr)) return yr;
  }
  const fallback = extractXmlTagText(xml, 'year');
  return /^\d{4}$/.test(fallback) ? fallback : '';
}

export const europepmcConnector = {
  id: 'europepmc',
  nameAr: 'Europe PMC (وصول مفتوح طبي)',
  groupAr: 'الطب والصحة والتجارب السريرية',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (10 طلبات/ث) — يغطي MEDLINE والنص الكامل XML للوصول المفتوح',
  allowedCitationPatterns: [EUROPEPMC_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ Europe PMC: استخدم مصطلحات طبية إنجليزية دقيقة. حافظ على القيم الإحصائية (p-value, CI, HR, OR) ومعرّفات PMID/PMCID حرفيًا.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('EUROPEPMC_API_URL', 'https://www.ebi.ac.uk/europepmc/webservices/rest');
    const params = new URLSearchParams({
      query: String(query || '').trim(),
      format: 'json',
      pageSize: String(Math.min(Math.max(limit, 1), 8)),
      resultType: 'core',
    });
    return withConnectorResilience({
      id: 'europepmc',
      cache,
      cacheKey: `epmc:s:${params.toString()}`,
      ttlMs: 5 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}/search?${params.toString()}`, {}, { label: 'Europe PMC', signal });
        const rows = Array.isArray(data?.resultList?.result) ? data.resultList.result : [];
        const items = rows.map((r) => {
          const src = String(r.source || 'MED').toUpperCase();
          const id = String(r.id || r.pmid || '').trim();
          const pmcid = String(r.pmcid || '').trim();
          const doi = normalizeDoi(r.doi);
          const pmcUrl = /^PMC\d+$/.test(pmcid) ? `https://europepmc.org/article/PMC/${pmcid}` : null;
          const srcUrl = id ? `https://europepmc.org/article/${src}/${id}` : null;
          const doiUrl = doi ? `https://doi.org/${doi}` : null;
          const url = pmcUrl || srcUrl || doiUrl || null;
          const alternateUrls = [...new Set([pmcUrl, srcUrl, doiUrl].filter((u) => u && u !== url))];
          const title = stripHtmlAndXml(r.title || id);
          const abstract = stripHtmlAndXml(r.abstractText || '');
          const year = String(r.pubYear || '');
          return makeEvidenceItem({
            id: `europepmc:${pmcid || `${src}:${id}`}`,
            recordId: pmcid || `${src}:${id}`,
            serverId: 'europepmc',
            serverNameAr: 'Europe PMC',
            title,
            author: stripHtmlAndXml(r.authorString || ''),
            year,
            venue: stripHtmlAndXml(r.journalInfo?.journal?.title || r.journalTitle || ''),
            lang: 'en',
            text: (abstract || title).slice(0, 1800),
            openAccess: r.isOpenAccess === 'Y' || Boolean(pmcid),
            canOpenFull: Boolean(pmcid || id),
            identifiers: { pmid: r.pmid || '', pmcid, doi },
            alternateUrls,
            citation: buildCitationMarkdown(`${title.slice(0, 55)}${year ? ` (${year})` : ''}`, url, [EUROPEPMC_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: Number(data?.hitCount || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    const base = resolveConnectorBaseUrl('EUROPEPMC_API_URL', 'https://www.ebi.ac.uk/europepmc/webservices/rest');
    return withConnectorResilience({
      id: 'europepmc',
      cache,
      cacheKey: `epmc:o:${cleanId}`,
      ttlMs: 10 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        if (/^PMC\d+$/.test(cleanId)) {
          try {
            const { text: xml } = await fetchTextSafe(
              `${base}/${cleanId}/fullTextXML`,
              {},
              { label: 'Europe PMC', signal, timeoutMs: 16_000, maxBytes: 1_500_000 }
            );
            const title = extractXmlTagText(xml, 'article-title') || cleanId;
            const author = extractJatsAuthors(xml);
            const year = extractJatsYear(xml);
            const venue = extractXmlTagText(xml, 'journal-title') || 'Europe PMC Open Access Full Text';
            const abstractText = extractXmlTagText(xml, 'abstract');
            const bodyXml = extractXmlBlocks(xml, 'body')[0] || '';
            const paragraphs = extractXmlBlocks(bodyXml, 'p').slice(0, 18).map((p) => stripHtmlAndXml(p)).filter(Boolean);
            const fullText = [abstractText ? `Abstract:\n${abstractText}` : '', ...paragraphs].filter(Boolean).join('\n\n').slice(0, 9000);
            if (fullText) {
              return {
                id: `europepmc:${cleanId}`,
                recordId: cleanId,
                serverId: 'europepmc',
                serverNameAr: 'Europe PMC',
                title,
                originalTitle: title,
                author,
                year,
                venue,
                lang: 'en',
                text: fullText,
                originalText: fullText,
                footnotes: `نص مفتوح الوصول (PMCID: ${cleanId}).`,
                metadata: { pmcid: cleanId },
                citation: buildCitationMarkdown(`${title.slice(0, 55)} (${cleanId})`, `https://europepmc.org/article/PMC/${cleanId}`, [EUROPEPMC_URL_RE]),
              };
            }
          } catch {
            // Fall through to core JSON metadata lookup below
          }
        }
        const queryTerm = /^PMC\d+$/.test(cleanId) ? `PMCID:${cleanId}` : `EXT_ID:${cleanId.split(':').pop()}`;
        const { data } = await fetchJsonSafe(`${base}/search?query=${encodeURIComponent(queryTerm)}&format=json&resultType=core&pageSize=1`, {}, { label: 'Europe PMC', signal });
        const r = data?.resultList?.result?.[0];
        if (!r) throw Object.assign(new Error('لم يُعثر على المقالة في Europe PMC.'), { status: 404 });
        const src = String(r.source || 'MED').toUpperCase();
        const recId = String(r.id || r.pmid || '').trim();
        const pmcid = String(r.pmcid || '').trim();
        const doi = normalizeDoi(r.doi);
        const pmcUrl = /^PMC\d+$/.test(pmcid) ? `https://europepmc.org/article/PMC/${pmcid}` : null;
        const srcUrl = recId ? `https://europepmc.org/article/${src}/${recId}` : null;
        const doiUrl = doi ? `https://doi.org/${doi}` : null;
        const url = pmcUrl || srcUrl || doiUrl || null;
        const alternateUrls = [...new Set([pmcUrl, srcUrl, doiUrl].filter((u) => u && u !== url))];
        const title = stripHtmlAndXml(r.title || recId);
        const abstract = stripHtmlAndXml(r.abstractText || 'لا يتوفر نص كامل مفتوح لهذه المقالة.');
        return {
          id: `europepmc:${cleanId}`,
          recordId: cleanId,
          serverId: 'europepmc',
          serverNameAr: 'Europe PMC',
          title,
          originalTitle: title,
          author: stripHtmlAndXml(r.authorString || ''),
          year: String(r.pubYear || ''),
          venue: stripHtmlAndXml(r.journalInfo?.journal?.title || r.journalTitle || ''),
          lang: 'en',
          text: abstract,
          originalText: abstract,
          footnotes: r.isOpenAccess === 'Y' ? 'وصول مفتوح' : 'ملخص وبيانات وصفية فقط (قد يكون النص الكامل خلف جدار دفع)',
          metadata: { pmid: r.pmid || '', pmcid, doi },
          alternateUrls,
          citation: buildCitationMarkdown(`${title.slice(0, 55)}`, url, [EUROPEPMC_URL_RE, DOI_RE]),
        };
      },
    });
  },
};

export const clinicaltrialsConnector = {
  id: 'clinicaltrials',
  nameAr: 'ClinicalTrials.gov (التجارب السريرية)',
  groupAr: 'الطب والصحة والتجارب السريرية',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (REST API v2)',
  allowedCitationPatterns: [CLINICALTRIALS_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty'],
  systemGuidance: 'لـ ClinicalTrials.gov: أثبت رقم NCT وحالة التجربة (Recruiting/Completed...) والنتائج المسجلة دون استنتاج فعالية علاجية غير مذكورة.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('CLINICALTRIALS_API_URL', 'https://clinicaltrials.gov/api/v2');
    const params = new URLSearchParams({
      'query.term': String(query || '').trim(),
      pageSize: String(Math.min(Math.max(limit, 1), 8)),
    });
    return withConnectorResilience({
      id: 'clinicaltrials',
      cache,
      cacheKey: `ct:s:${params.toString()}`,
      ttlMs: 10 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}/studies?${params.toString()}`, {}, { label: 'ClinicalTrials.gov', signal });
        const studies = Array.isArray(data?.studies) ? data.studies : [];
        const items = studies.map((st) => {
          const ps = st.protocolSection || {};
          const nctId = String(ps.identificationModule?.nctId || '').trim();
          const url = /^NCT\d+$/.test(nctId) ? `https://clinicaltrials.gov/study/${nctId}` : null;
          const title = ps.identificationModule?.briefTitle || ps.identificationModule?.officialTitle || nctId;
          const status = ps.statusModule?.overallStatus || '';
          const conditions = (ps.conditionsModule?.conditions || []).slice(0, 4).join(', ');
          const text = [
            status ? `Status: ${status}` : '',
            conditions ? `Conditions: ${conditions}` : '',
            ps.descriptionModule?.briefSummary || '',
          ].filter(Boolean).join('\n').slice(0, 1600);
          return makeEvidenceItem({
            id: `clinicaltrials:${nctId}`,
            recordId: nctId,
            serverId: 'clinicaltrials',
            serverNameAr: 'ClinicalTrials.gov',
            title,
            author: ps.sponsorCollaboratorsModule?.leadSponsor?.name || '',
            year: String(ps.statusModule?.startDateStruct?.date || '').slice(0, 4),
            venue: `ClinicalTrials.gov (${nctId})`,
            lang: 'en',
            text,
            openAccess: true,
            canOpenFull: Boolean(nctId),
            identifiers: { nctId, status },
            citation: buildCitationMarkdown(`${title.slice(0, 48)} (${nctId})`, url, [CLINICALTRIALS_URL_RE]),
          });
        });
        return { items, totalHits: Number(data?.totalCount || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const nctId = String(id || '').trim().toUpperCase();
    if (!/^NCT\d+$/.test(nctId)) throw Object.assign(new Error('معرّف التجربة NCT غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('CLINICALTRIALS_API_URL', 'https://clinicaltrials.gov/api/v2');
    return withConnectorResilience({
      id: 'clinicaltrials',
      cache,
      cacheKey: `ct:o:${nctId}`,
      ttlMs: 15 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        const { data: st } = await fetchJsonSafe(`${base}/studies/${nctId}`, {}, { label: 'ClinicalTrials.gov', signal });
        const ps = st?.protocolSection || {};
        const title = ps.identificationModule?.officialTitle || ps.identificationModule?.briefTitle || nctId;
        const text = [
          `NCT ID: ${nctId}`,
          `Status: ${ps.statusModule?.overallStatus || ''}`,
          ps.descriptionModule?.briefSummary ? `Summary:\n${ps.descriptionModule.briefSummary}` : '',
          ps.descriptionModule?.detailedDescription ? `Detailed Description:\n${ps.descriptionModule.detailedDescription}` : '',
          ps.eligibilityModule?.eligibilityCriteria ? `Eligibility:\n${ps.eligibilityModule.eligibilityCriteria}` : '',
        ].filter(Boolean).join('\n\n').slice(0, 8000);
        return {
          id: `clinicaltrials:${nctId}`,
          recordId: nctId,
          serverId: 'clinicaltrials',
          serverNameAr: 'ClinicalTrials.gov',
          title,
          originalTitle: title,
          author: ps.sponsorCollaboratorsModule?.leadSponsor?.name || '',
          year: String(ps.statusModule?.startDateStruct?.date || '').slice(0, 4),
          venue: 'ClinicalTrials.gov',
          lang: 'en',
          text,
          originalText: text,
          footnotes: `آخر تحديث: ${ps.statusModule?.lastUpdatePostDateStruct?.date || 'غير محدد'}`,
          metadata: { nctId, status: ps.statusModule?.overallStatus || '' },
          citation: buildCitationMarkdown(`${title.slice(0, 48)} (${nctId})`, `https://clinicaltrials.gov/study/${nctId}`, [CLINICALTRIALS_URL_RE]),
        };
      },
    });
  },
};

function buildOpenFdaSearchExpr(query, isFood) {
  const raw = String(query || '').trim();
  if (!raw) return '';
  if (raw.includes(':')) return raw;
  const escaped = raw.replace(/["'()\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!escaped) return '';
  return isFood
    ? `product_description:"${escaped}"+reason_for_recall:"${escaped}"`
    : `openfda.generic_name:"${escaped}"+openfda.brand_name:"${escaped}"+indications_and_usage:"${escaped}"`;
}

export const openfdaConnector = {
  id: 'openfda',
  nameAr: 'openFDA (الأدوية وسلامة الغذاء)',
  groupAr: 'الطب والصحة والتجارب السريرية',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  optionalKeyEnvName: 'OPENFDA_API_KEY',
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (240 طلبًا/دقيقة)',
  allowedCitationPatterns: [OPENFDA_URL_RE],
  supportsOpen: false,
  supportedFilters: ['difficulty'],
  systemGuidance: 'لـ openFDA: نشرات أدوية وتنبيهات سلامة أغذية أمريكية؛ ليست بديلًا عن الاستشارة الطبية أو اللوائح المحلية.',
  async search({ query, limit = 4, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('OPENFDA_API_URL', 'https://api.fda.gov');
    const apiKey = (process.env.OPENFDA_API_KEY || '').trim();
    const isFood = filters.openfdaEndpoint === 'food';
    const endpoint = isFood ? 'food/enforcement.json' : 'drug/label.json';
    const expr = buildOpenFdaSearchExpr(query, isFood);
    if (!expr) return { items: [], totalHits: 0, cached: false, latencyMs: 0 };
    const maxRows = Math.min(Math.max(limit, 1), 6);
    const keySuffix = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : '';
    const buildUrl = (searchExpr) => `${base}/${endpoint}?search=${searchExpr}&limit=${maxRows}${keySuffix}`;
    return withConnectorResilience({
      id: 'openfda',
      cache,
      cacheKey: `openfda:${endpoint}:${String(query || '').trim().toLowerCase()}:${maxRows}`,
      ttlMs: 10 * 60_000,
      signal,
      fetcher: async () => {
        let data;
        try {
          ({ data } = await fetchJsonSafe(buildUrl(encodeURIComponent(expr).replace(/%2B/gi, '+')), {}, { label: 'openFDA', secretToRedact: apiKey, signal }));
        } catch (err) {
          if (err?.status === 404) return { items: [], totalHits: 0 };
          throw err;
        }
        const rows = Array.isArray(data?.results) ? data.results : [];
        const items = rows.map((r, i) => {
          if (isFood) {
            const title = r.product_description?.slice(0, 100) || `Recall ${r.recall_number || i + 1}`;
            const text = [
              r.reason_for_recall ? `Reason: ${r.reason_for_recall}` : '',
              r.classification ? `Class: ${r.classification}` : '',
              r.status ? `Status: ${r.status}` : '',
            ].filter(Boolean).join('\n').slice(0, 1400);
            return makeEvidenceItem({
              id: `openfda:food:${r.recall_number || i}`,
              recordId: r.recall_number || i,
              serverId: 'openfda',
              serverNameAr: 'openFDA',
              title,
              author: r.recalling_firm || 'FDA',
              year: String(r.report_date || '').slice(0, 4),
              venue: 'openFDA Food Enforcement',
              lang: 'en',
              text,
              openAccess: true,
              canOpenFull: false,
              identifiers: { recallNumber: r.recall_number || '' },
              citation: buildCitationMarkdown(`FDA Recall ${r.recall_number || ''}`.trim(), 'https://open.fda.gov/apis/food/enforcement/', [OPENFDA_URL_RE]),
            });
          }
          const brand = r.openfda?.brand_name?.[0] || '';
          const generic = r.openfda?.generic_name?.[0] || '';
          const setId = r.set_id && /^[A-Za-z0-9-]+$/.test(r.set_id) ? r.set_id : '';
          const url = setId ? `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${setId}` : 'https://open.fda.gov/apis/drug/label/';
          const title = [brand, generic].filter(Boolean).join(' / ') || `FDA Drug Label ${i + 1}`;
          const text = [
            r.indications_and_usage?.[0] ? `Indications: ${stripHtmlAndXml(r.indications_and_usage[0]).slice(0, 700)}` : '',
            r.warnings?.[0] ? `Warnings: ${stripHtmlAndXml(r.warnings[0]).slice(0, 500)}` : '',
          ].filter(Boolean).join('\n\n') || title;
          return makeEvidenceItem({
            id: `openfda:drug:${setId || i}`,
            recordId: setId || i,
            serverId: 'openfda',
            serverNameAr: 'openFDA',
            title,
            author: r.openfda?.manufacturer_name?.[0] || 'FDA',
            year: String(r.effective_time || '').slice(0, 4),
            venue: 'openFDA Drug Label',
            lang: 'en',
            text,
            openAccess: true,
            canOpenFull: false,
            identifiers: { setId },
            citation: buildCitationMarkdown(`FDA: ${title.slice(0, 50)}`, url, [OPENFDA_URL_RE]),
          });
        });
        return { items, totalHits: Number(data?.meta?.results?.total || items.length) };
      },
    });
  },
};

export const healthConnectors = [
  europepmcConnector,
  clinicaltrialsConnector,
  openfdaConnector,
];
