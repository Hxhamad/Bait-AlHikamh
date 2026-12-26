import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown, trimLabelAtBoundary } from '../core/citations.mjs';
import {
  fetchJsonSafe,
  fetchTextSafe,
  stripHtmlAndXml,
} from '../core/http-utils.mjs';
import { DOI_RE, makeEvidenceItem, normalizeDoi, resolveSortAndYearFrom, withConnectorResilience } from './connector-kit.mjs';
import { extractJatsFullText, fetchPmcJatsByPmcid, resolveFullTextByDoi } from './fulltext-kit.mjs';

const EUROPEPMC_URL_RE = /^https:\/\/europepmc\.org\/article\/[A-Z]+\/[A-Za-z0-9._-]+$/;
const CLINICALTRIALS_URL_RE = /^https:\/\/clinicaltrials\.gov\/study\/NCT\d+$/;
const OPENFDA_URL_RE = /^https:\/\/(?:open\.fda\.gov\/apis\/(?:drug\/label|food\/enforcement)\/|dailymed\.nlm\.nih\.gov\/dailymed\/drugInfo\.cfm\?setid=[A-Za-z0-9-]+)$/;

const EUROPEPMC_EVIDENCE_RANKS = [
  [/retracted publication|retraction notice/i, 'retracted', 0, 'unvetted_upload'],
  [/published erratum|erratum|corrigendum/i, 'erratum', 0, 'unvetted_upload'],
  [/meeting abstract|congress|conference abstract/i, 'meeting_abstract', 1, 'conference_abstract'],
  [/systematic review|meta-analysis/i, 'systematic_review', 6, 'peer_reviewed'],
  [/practice guideline|guideline/i, 'guideline', 5, 'peer_reviewed'],
  [/randomized controlled trial|clinical trial/i, 'rct', 4, 'peer_reviewed'],
  [/observational|cohort|case-control/i, 'observational', 3, 'peer_reviewed'],
  [/preprint/i, 'preprint', 1, 'preprint'],
  [/editorial|letter|comment/i, 'editorial', 0, 'academic_repository'],
  [/journal article|review/i, 'journal_article', 2, 'peer_reviewed'],
];

const EUROPEPMC_NOISE_EXCLUSION_CLAUSE = 'NOT (PUB_TYPE:"Meeting Abstracts" OR PUB_TYPE:"Published Erratum" OR PUB_TYPE:"Retracted Publication")';
const EUROPEPMC_EXPLICIT_NOISE_RE = /\b(?:erratum|errata|retracted|retraction|meeting\s+abstracts?|congress|conference\s+abstracts?)\b/i;

function classifyEuropePmcEvidence(row) {
  const pubTypes = []
    .concat(row?.pubTypeList?.pubType || [])
    .map((p) => String(p || '').trim())
    .filter(Boolean);
  const joined = pubTypes.join(' | ');
  const isPpr = String(row?.source || '').toUpperCase() === 'PPR';
  for (const [re, level, rank, tier] of EUROPEPMC_EVIDENCE_RANKS) {
    if (re.test(joined)) {
      const resolvedTier = (isPpr && tier !== 'unvetted_upload' && tier !== 'conference_abstract') ? 'preprint' : tier;
      const resolvedLevel = (isPpr && tier !== 'unvetted_upload' && tier !== 'conference_abstract') ? 'preprint' : level;
      const resolvedRank = (isPpr && tier !== 'unvetted_upload' && tier !== 'conference_abstract') ? 1 : rank;
      return { evidenceLevel: resolvedLevel, evidenceRank: resolvedRank, sourceTier: resolvedTier, pubTypes: pubTypes.slice(0, 4) };
    }
  }
  return {
    evidenceLevel: isPpr ? 'preprint' : 'journal_article',
    evidenceRank: isPpr ? 1 : 2,
    sourceTier: isPpr ? 'preprint' : 'peer_reviewed',
    pubTypes: pubTypes.slice(0, 4),
  };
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
  rateLimitNote: 'مجاني بلا مفتاح (10 طلبات/ث) — يغطي MEDLINE والنص الكامل XML مع احتياط NCBI PMC',
  allowedCitationPatterns: [EUROPEPMC_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ Europe PMC: استخدم مصطلحات طبية إنجليزية دقيقة. حافظ على القيم الإحصائية (p-value, CI, HR, OR) ومعرّفات PMID/PMCID حرفيًا.',
  async search({ query, limit = 5, sort, yearFrom, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('EUROPEPMC_API_URL', 'https://www.ebi.ac.uk/europepmc/webservices/rest');
    const { effectiveSort, effectiveYearFrom } = resolveSortAndYearFrom({ sort, yearFrom, filters });
    const rawQuery = String(query || '').trim();
    const queryParts = [];
    if (rawQuery) {
      const needsWrap = Boolean(effectiveYearFrom || (!EUROPEPMC_EXPLICIT_NOISE_RE.test(rawQuery) && !/PUB_TYPE:/i.test(rawQuery)));
      queryParts.push(needsWrap ? `(${rawQuery})` : rawQuery);
    }
    if (effectiveYearFrom && !/(?:FIRST_PDATE|PUB_YEAR):/i.test(rawQuery)) {
      queryParts.push(`AND FIRST_PDATE:[${effectiveYearFrom} TO *]`);
    }
    if (rawQuery && !EUROPEPMC_EXPLICIT_NOISE_RE.test(rawQuery) && !/PUB_TYPE:/i.test(rawQuery)) {
      queryParts.push(EUROPEPMC_NOISE_EXCLUSION_CLAUSE);
    }
    const effectiveQuery = queryParts.join(' ').replace(/^AND\s+/i, '').trim();
    const params = new URLSearchParams({
      query: effectiveQuery,
      format: 'json',
      pageSize: String(Math.min(Math.max(limit, 1), 8)),
      resultType: 'core',
    });
    if (effectiveSort === 'recent') {
      params.set('sort', 'P_PDATE_D desc');
    } else if (effectiveSort === 'cited') {
      params.set('sort', 'CITED desc');
    }
    const currentYear = new Date().getFullYear();
    return withConnectorResilience({
      id: 'europepmc',
      cache,
      cacheKey: `epmc:s:${params.toString()}`,
      ttlMs: 5 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}/search?${params.toString()}`, {}, { label: 'Europe PMC', signal });
        const rows = Array.isArray(data?.resultList?.result) ? data.resultList.result : [];
        const scoredRows = rows.map((r, idx) => {
          const ev = classifyEuropePmcEvidence(r);
          const cites = Number(r.citedByCount) || 0;
          const pubYearNum = Number.parseInt(String(r.pubYear || ''), 10);
          const age = Number.isFinite(pubYearNum) && pubYearNum > 1900 ? Math.max(0, currentYear - pubYearNum) : 20;
          const isNoise = ev.sourceTier === 'unvetted_upload' || ev.sourceTier === 'conference_abstract';
          const relevancePts = Math.max(0, rows.length - idx) * 2.5;
          const evidencePts = ev.evidenceRank * 4;
          const recencyPts = Math.max(0, 12 - age * 0.8);
          const citePts = Math.min(6, Math.log10(cites + 1) * 1.8);
          const noisePenalty = isNoise ? -25 : 0;
          const blendedScore = Number((relevancePts + evidencePts + recencyPts + citePts + noisePenalty).toFixed(2));
          return { r, idx, ev, cites, isNoise, blendedScore };
        });
        const rankedRows = effectiveSort === 'relevance'
          ? scoredRows.sort((a, b) => (b.blendedScore - a.blendedScore) || (a.idx - b.idx))
          : scoredRows.sort((a, b) => (Number(a.isNoise) - Number(b.isNoise)) || (a.idx - b.idx));
        const items = rankedRows.map(({ r, ev, cites, blendedScore }) => {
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
            sourceTier: ev.sourceTier,
            relevanceScore: blendedScore,
            identifiers: { pmid: r.pmid || '', pmcid, doi, evidenceLevel: ev.evidenceLevel, citedByCount: cites, ...(ev.pubTypes.length ? { pubTypes: ev.pubTypes } : {}) },
            alternateUrls,
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)}${year ? ` (${year})` : ''}`, url, [EUROPEPMC_URL_RE, DOI_RE]),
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
                citation: buildCitationMarkdown(`${trimLabelAtBoundary(parsed.title || cleanId, 72)} (${cleanId})`, `https://europepmc.org/article/PMC/${cleanId}`, [EUROPEPMC_URL_RE]),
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
                citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)} (${cleanId})`, `https://europepmc.org/article/PMC/${cleanId}`, [EUROPEPMC_URL_RE]),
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
          citation: buildCitationMarkdown(trimLabelAtBoundary(title, 72), url, [EUROPEPMC_URL_RE, DOI_RE]),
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
          const phases = Array.isArray(ps.designModule?.phases) ? ps.designModule.phases.join(', ') : '';
          const studyType = ps.designModule?.studyType || '';
          const enrollment = ps.designModule?.enrollmentInfo?.count;
          const hasResults = Boolean(st.hasResults);
          const conditions = (ps.conditionsModule?.conditions || []).slice(0, 4).join(', ');
          const text = [
            status ? `Status: ${status}` : '',
            studyType || phases ? `Design: ${[studyType, phases].filter(Boolean).join(' · ')}` : '',
            Number.isFinite(Number(enrollment)) ? `Enrollment: ${enrollment}` : '',
            hasResults ? 'Results Posted: Yes' : '',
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
            identifiers: { nctId, status, ...(phases ? { phases } : {}), hasResults },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 68)} (${nctId})`, url, [CLINICALTRIALS_URL_RE]),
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
        const arms = (ps.armsInterventionsModule?.interventions || [])
          .slice(0, 6)
          .map((iv) => `${iv.type ? `${iv.type}: ` : ''}${iv.name || ''}`.trim())
          .filter(Boolean);
        const primaryOutcomes = (ps.outcomesModule?.primaryOutcomes || [])
          .slice(0, 4)
          .map((o) => `- ${o.measure || ''}${o.timeFrame ? ` (${o.timeFrame})` : ''}`)
          .filter(Boolean);
        const outcomeMeasures = (st?.resultsSection?.outcomeMeasuresModule?.outcomeMeasures || [])
          .slice(0, 3)
          .map((m) => `- ${m.title || ''}${m.type ? ` [${m.type}]` : ''}`)
          .filter(Boolean);
        const text = [
          `NCT ID: ${nctId}`,
          `Status: ${ps.statusModule?.overallStatus || ''}`,
          ps.designModule?.studyType ? `Study Type: ${ps.designModule.studyType}` : '',
          ps.designModule?.phases?.length ? `Phases: ${ps.designModule.phases.join(', ')}` : '',
          arms.length ? `Interventions:\n${arms.map((a) => `- ${a}`).join('\n')}` : '',
          ps.descriptionModule?.briefSummary ? `Summary:\n${ps.descriptionModule.briefSummary}` : '',
          primaryOutcomes.length ? `Primary Outcomes:\n${primaryOutcomes.join('\n')}` : '',
          outcomeMeasures.length ? `Posted Results Summary:\n${outcomeMeasures.join('\n')}` : '',
          ps.descriptionModule?.detailedDescription ? `Detailed Description:\n${ps.descriptionModule.detailedDescription}` : '',
          ps.eligibilityModule?.eligibilityCriteria ? `Eligibility:\n${ps.eligibilityModule.eligibilityCriteria}` : '',
        ].filter(Boolean).join('\n\n').slice(0, 10_000);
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
          contentDepth: 'structured_record',
          footnotes: `آخر تحديث: ${ps.statusModule?.lastUpdatePostDateStruct?.date || 'غير محدد'}`,
          metadata: { nctId, status: ps.statusModule?.overallStatus || '' },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 68)} (${nctId})`, `https://clinicaltrials.gov/study/${nctId}`, [CLINICALTRIALS_URL_RE]),
        };
      },
    });
  },
};

const INN_USAN_MAP = {
  paracetamol: 'acetaminophen',
  adrenaline: 'epinephrine',
  noradrenaline: 'norepinephrine',
  salbutamol: 'albuterol',
  lignocaine: 'lidocaine',
  frusemide: 'furosemide',
  pethidine: 'meperidine',
  ciclosporin: 'cyclosporine',
  sulphamethoxazole: 'sulfamethoxazole',
  bendrofluazide: 'bendroflumethiazide',
  glibenclamide: 'glyburide',
  isoprenaline: 'isoproterenol',
  levothyroxine: 'levothyroxine sodium',
  oestradiol: 'estradiol',
  oestrogen: 'estrogen',
  haemoglobin: 'hemoglobin',
  phenobarbitone: 'phenobarbital',
  amoxycillin: 'amoxicillin',
  cephalexin: 'cefalexin',
  rifampicin: 'rifampin',
};

function resolveDrugSynonym(rawQuery) {
  const lower = String(rawQuery || '').trim().toLowerCase();
  if (INN_USAN_MAP[lower]) return INN_USAN_MAP[lower];
  for (const [inn, usan] of Object.entries(INN_USAN_MAP)) {
    if (new RegExp(`\\b${inn}\\b`, 'i').test(lower)) {
      return lower.replace(new RegExp(`\\b${inn}\\b`, 'gi'), usan);
    }
  }
  return '';
}

const OPENFDA_ALLOWED_FIELD_RE = /(?:^|[\s+(])(?:openfda\.[a-z_]+|set_id|id|effective_time|indications_and_usage|boxed_warning|warnings|warnings_and_cautions|contraindications|dosage_and_administration|adverse_reactions|drug_interactions|use_in_specific_populations|clinical_pharmacology|purpose|active_ingredient|product_description|reason_for_recall|classification|status|recalling_firm|recall_number|report_date|state|distribution_pattern):/i;

function buildOpenFdaSearchExpr(query, isFood) {
  const raw = String(query || '').trim();
  if (!raw) return '';
  if (raw.includes(':') && OPENFDA_ALLOWED_FIELD_RE.test(raw)) return raw;
  const escaped = raw.replace(/["'()\\:]/g, ' ').replace(/\s+/g, ' ').trim();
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
          if (err?.status === 404) {
            const altQuery = !isFood ? resolveDrugSynonym(query) : '';
            const altExpr = altQuery ? buildOpenFdaSearchExpr(altQuery, false) : '';
            if (altExpr && altExpr !== expr) {
              try {
                ({ data } = await fetchJsonSafe(buildUrl(encodeURIComponent(altExpr).replace(/%2B/gi, '+')), {}, { label: 'openFDA', secretToRedact: apiKey, signal }));
              } catch (err2) {
                if (err2?.status === 404) return { items: [], totalHits: 0 };
                throw err2;
              }
            } else {
              return { items: [], totalHits: 0 };
            }
          } else {
            throw err;
          }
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
            r.boxed_warning?.[0] ? `BOXED WARNING: ${stripHtmlAndXml(r.boxed_warning[0]).slice(0, 1200)}` : '',
            r.contraindications?.[0] ? `Contraindications: ${stripHtmlAndXml(r.contraindications[0]).slice(0, 450)}` : '',
            r.dosage_and_administration?.[0] ? `Dosage: ${stripHtmlAndXml(r.dosage_and_administration[0]).slice(0, 450)}` : '',
            r.indications_and_usage?.[0] ? `Indications: ${stripHtmlAndXml(r.indications_and_usage[0]).slice(0, 500)}` : '',
            (r.warnings_and_cautions?.[0] || r.warnings?.[0]) ? `Warnings: ${stripHtmlAndXml(r.warnings_and_cautions?.[0] || r.warnings[0]).slice(0, 400)}` : '',
            r.adverse_reactions?.[0] ? `Adverse Reactions: ${stripHtmlAndXml(r.adverse_reactions[0]).slice(0, 350)}` : '',
            r.drug_interactions?.[0] ? `Interactions: ${stripHtmlAndXml(r.drug_interactions[0]).slice(0, 350)}` : '',
          ].filter(Boolean).join('\n\n').slice(0, 2600) || title;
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
          const sectionCap = (key === 'boxed_warning' || key === 'contraindications' || key === 'dosage_and_administration') ? 4000 : 2200;
          if (cleaned) sections.push(`## ${label}\n${cleaned.slice(0, sectionCap)}`);
        }
        const fullText = (sections.join('\n\n') || title).slice(0, 18_000);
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
