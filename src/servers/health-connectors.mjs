import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown } from '../core/citations.mjs';
import {
  fetchJsonSafe,
  fetchTextSafe,
  stripHtmlAndXml,
} from '../core/http-utils.mjs';
import { DOI_RE, makeEvidenceItem, normalizeDoi, withConnectorResilience } from './connector-kit.mjs';
import { extractJatsFullText, fetchPmcJatsByPmcid, resolveFullTextByDoi } from './fulltext-kit.mjs';

const EUROPEPMC_URL_RE = /^https:\/\/europepmc\.org\/article\/[A-Z]+\/[A-Za-z0-9._-]+$/;
const CLINICALTRIALS_URL_RE = /^https:\/\/clinicaltrials\.gov\/study\/NCT\d+$/;
const OPENFDA_URL_RE = /^https:\/\/(?:open\.fda\.gov\/apis\/(?:drug\/label|food\/enforcement)\/|dailymed\.nlm\.nih\.gov\/dailymed\/drugInfo\.cfm\?setid=[A-Za-z0-9-]+)$/;

export const europepmcConnector = {
  id: 'europepmc',
  nameAr: 'Europe PMC (وصول مفتوح طبي)',
  groupAr: 'الطب والصحة والتجارب السريرية',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (10 طلبات/ث) — يغطي MEDLINE والنص الكامل XML مع احتياط NCBI PMC',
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
            contentDepth: 'abstract_only',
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
              { label: 'Europe PMC', signal, timeoutMs: 8_000, maxBytes: 1_800_000 }
            );
            const parsed = extractJatsFullText(xml, { maxChars: 12_000 });
            if (parsed.text) {
              return {
                id: `europepmc:${cleanId}`,
                recordId: cleanId,
                serverId: 'europepmc',
                serverNameAr: 'Europe PMC',
                title: parsed.title || cleanId,
                originalTitle: parsed.title || cleanId,
                author: parsed.author,
                year: parsed.year,
                venue: parsed.venue || 'Europe PMC Open Access Full Text',
                lang: 'en',
                text: parsed.text,
                originalText: parsed.text,
                contentDepth: 'full_text',
                fullTextSource: 'europepmc_jats',
                footnotes: `نص كامل مفتوح الوصول (PMCID: ${cleanId}).`,
                metadata: { pmcid: cleanId },
                citation: buildCitationMarkdown(`${(parsed.title || cleanId).slice(0, 55)} (${cleanId})`, `https://europepmc.org/article/PMC/${cleanId}`, [EUROPEPMC_URL_RE]),
              };
            }
          } catch (err) {
            if (signal?.aborted) throw err;
            // Automatic fast fallback to NCBI PMC efetch JATS XML when EBI times out or fails
          }
          try {
            const pmc = await fetchPmcJatsByPmcid(cleanId, { cache, signal });
            if (pmc?.found) {
              const title = pmc.title || cleanId;
              return {
                id: `europepmc:${cleanId}`,
                recordId: cleanId,
                serverId: 'europepmc',
                serverNameAr: 'Europe PMC',
                title,
                originalTitle: title,
                author: pmc.author || '',
                year: pmc.year || '',
                venue: pmc.venue || 'PubMed Central Open Access Full Text',
                lang: 'en',
                text: pmc.text,
                originalText: pmc.text,
                contentDepth: 'full_text',
                fullTextSource: 'pmc_jats',
                footnotes: `نص كامل مفتوح الوصول مسترجع عبر احتياط NCBI PMC (PMCID: ${cleanId}).`,
                metadata: { pmcid: cleanId },
                citation: buildCitationMarkdown(`${title.slice(0, 55)} (${cleanId})`, `https://europepmc.org/article/PMC/${cleanId}`, [EUROPEPMC_URL_RE]),
              };
            }
          } catch (err) {
            if (signal?.aborted) throw err;
            // Fall through to metadata JSON lookup below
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
        const resolved = doi
          ? await resolveFullTextByDoi(doi, { cache, signal }).catch((err) => {
            if (signal?.aborted) throw err;
            return { found: false };
          })
          : { found: false };
        const hasFull = Boolean(resolved?.found);
        const bodyText = hasFull ? resolved.text : abstract;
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
          text: bodyText,
          originalText: bodyText,
          contentDepth: hasFull ? 'full_text' : 'abstract_only',
          ...(hasFull ? { fullTextSource: resolved.fullTextSource } : {}),
          footnotes: hasFull
            ? `نص كامل مفتوح الوصول مسترجع عبر احتياط DOI (${resolved.fullTextSource}).`
            : (r.isOpenAccess === 'Y' ? 'ملخص فقط — لم يُستخرج نص كامل لهذا المعرّف.' : 'ملخص وبيانات وصفية فقط (قد يكون النص الكامل خلف جدار دفع).'),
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
            contentDepth: 'abstract_only',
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
          contentDepth: 'full_text',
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

const OPENFDA_LABEL_SECTIONS = [
  ['boxed_warning', 'Boxed Warning'],
  ['indications_and_usage', 'Indications and Usage'],
  ['dosage_and_administration', 'Dosage and Administration'],
  ['contraindications', 'Contraindications'],
  ['warnings_and_cautions', 'Warnings and Precautions'],
  ['warnings', 'Warnings'],
  ['adverse_reactions', 'Adverse Reactions'],
  ['drug_interactions', 'Drug Interactions'],
  ['use_in_specific_populations', 'Use in Specific Populations'],
  ['clinical_pharmacology', 'Clinical Pharmacology'],
];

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
  rateLimitNote: 'مجاني بلا مفتاح (240 طلبًا/دقيقة) — يفتح أقسام نشرة الدواء الكاملة عبر set_id',
  allowedCitationPatterns: [OPENFDA_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty'],
  systemGuidance: 'لـ openFDA: نشرات أدوية وتنبيهات سلامة أغذية أمريكية؛ استخدم academic_open بـ set_id لقراءة الجرعات وموانع الاستخدام والتحذيرات الكاملة. ليست بديلًا عن الاستشارة الطبية.',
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
              contentDepth: 'structured_record',
              identifiers: { recallNumber: r.recall_number || '' },
              citation: buildCitationMarkdown(`FDA Recall ${r.recall_number || ''}`.trim(), 'https://open.fda.gov/apis/food/enforcement/', [OPENFDA_URL_RE]),
            });
          }
          const brand = r.openfda?.brand_name?.[0] || '';
          const generic = r.openfda?.generic_name?.[0] || '';
          const setId = r.set_id && /^[A-Za-z0-9-]+$/.test(r.set_id) ? r.set_id : '';
          const url = setId ? `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${setId}` : 'https://open.fda.gov/apis/drug/label/';
          const namePair = [brand, generic].filter(Boolean).join(' / ');
          const title = namePair || `FDA Drug Label ${setId || i + 1}`;
          const citeLabel = namePair.slice(0, 50) || `Drug Label (${setId ? setId.slice(0, 8) : i + 1})`;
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
            canOpenFull: Boolean(setId),
            contentDepth: 'abstract_only',
            identifiers: { setId },
            citation: buildCitationMarkdown(`FDA: ${citeLabel}`, url, [OPENFDA_URL_RE]),
          });
        });
        return { items, totalHits: Number(data?.meta?.results?.total || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const setId = String(id || '').trim();
    if (!/^[A-Za-z0-9-]{8,64}$/.test(setId)) {
      throw Object.assign(new Error('معرّف نشرة الدواء set_id غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('OPENFDA_API_URL', 'https://api.fda.gov');
    const apiKey = (process.env.OPENFDA_API_KEY || '').trim();
    const keySuffix = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : '';
    return withConnectorResilience({
      id: 'openfda',
      cache,
      cacheKey: `openfda:o:${setId}`,
      ttlMs: 15 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        const searchExpr = encodeURIComponent(`set_id:"${setId}"`);
        const { data } = await fetchJsonSafe(
          `${base}/drug/label.json?search=${searchExpr}&limit=1${keySuffix}`,
          {},
          { label: 'openFDA', secretToRedact: apiKey, signal }
        );
        const r = data?.results?.[0];
        if (!r) throw Object.assign(new Error('لم يُعثر على نشرة الدواء في openFDA.'), { status: 404 });
        const brand = r.openfda?.brand_name?.[0] || '';
        const generic = r.openfda?.generic_name?.[0] || '';
        const namePair = [brand, generic].filter(Boolean).join(' / ');
        const title = namePair || `FDA Drug Label ${setId}`;
        const citeLabel = namePair.slice(0, 50) || `Drug Label (${setId.slice(0, 8)})`;
        const sections = [];
        for (const [key, label] of OPENFDA_LABEL_SECTIONS) {
          const val = Array.isArray(r[key]) ? r[key].join('\n') : r[key];
          if (!val) continue;
          const cleaned = stripHtmlAndXml(String(val));
          if (cleaned) sections.push(`## ${label}\n${cleaned.slice(0, 2200)}`);
        }
        const fullText = (sections.join('\n\n') || title).slice(0, 12_000);
        const url = `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${setId}`;
        return {
          id: `openfda:drug:${setId}`,
          recordId: setId,
          serverId: 'openfda',
          serverNameAr: 'openFDA',
          title,
          originalTitle: title,
          author: r.openfda?.manufacturer_name?.[0] || 'FDA',
          year: String(r.effective_time || '').slice(0, 4),
          venue: 'openFDA Drug Label',
          lang: 'en',
          text: fullText,
          originalText: fullText,
          contentDepth: sections.length ? 'full_text' : 'structured_record',
          ...(sections.length ? { fullTextSource: 'openfda_label' } : {}),
          footnotes: `نشرة رسمية مسترجعة من openFDA (set_id: ${setId}). لا تُعد بديلًا عن الاستشارة الطبية.`,
          metadata: { setId },
          citation: buildCitationMarkdown(`FDA: ${citeLabel}`, url, [OPENFDA_URL_RE]),
        };
      },
    });
  },
};

export const healthConnectors = [
  europepmcConnector,
  clinicaltrialsConnector,
  openfdaConnector,
];
