import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown } from '../core/citations.mjs';
import {
  extractXmlBlocks,
  extractXmlTagText,
  fetchJsonSafe,
  fetchTextSafe,
  stripHtmlAndXml,
} from '../core/http-utils.mjs';

const EUROPEPMC_URL_RE = /^https:\/\/europepmc\.org\/article\/[A-Z]+\/[A-Za-z0-9._-]+$/;
const PUBMED_URL_RE = /^https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/\d+\/?$/;
const CLINICALTRIALS_URL_RE = /^https:\/\/clinicaltrials\.gov\/study\/NCT\d+$/;
const WHO_URL_RE = /^https:\/\/www\.who\.int\/data\/gho\/data\/indicators\/indicator-details\/GHO\/[A-Za-z0-9_.-]+$/;
const OPENFDA_URL_RE = /^https:\/\/(?:open\.fda\.gov\/apis\/(?:drug\/label|food\/enforcement)\/|dailymed\.nlm\.nih\.gov\/dailymed\/drugInfo\.cfm\?setid=[A-Za-z0-9-]+)$/;
const DOI_RE = /^https:\/\/doi\.org\/10\.\d{4,9}\/[^\s<>"]+$/;

export const europepmcConnector = {
  id: 'europepmc',
  nameAr: 'Europe PMC (وصول مفتوح طبي)',
  groupAr: 'الطب والصحة العامة والتجارب السريرية',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (10 طلبات/ث) — يدعم النص الكامل XML لأبحاث الوصول المفتوح',
  allowedCitationPatterns: [EUROPEPMC_URL_RE, DOI_RE],
  supportsOpen: true,
  systemGuidance: 'لـ Europe PMC: استخدم مصطلحات طبية إنجليزية دقيقة. حافظ على القيم الإحصائية (p-value, CI, HR, OR) ومعرّفات PMID/PMCID حرفيًا.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('EUROPEPMC_API_URL', 'https://www.ebi.ac.uk/europepmc/webservices/rest');
    const params = new URLSearchParams({
      query: String(query || '').trim(),
      format: 'json',
      pageSize: String(Math.min(Math.max(limit, 1), 8)),
      resultType: 'core',
    });
    const cacheKey = `epmc:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/search?${params.toString()}`, {}, { label: 'Europe PMC', signal });
    const rows = Array.isArray(data?.resultList?.result) ? data.resultList.result : [];
    const items = rows.map((r) => {
      const src = String(r.source || 'MED').toUpperCase();
      const id = String(r.id || r.pmid || '').trim();
      const pmcid = String(r.pmcid || '').trim();
      const doi = String(r.doi || '').trim();
      const pmcUrl = /^PMC\d+$/.test(pmcid) ? `https://europepmc.org/article/PMC/${pmcid}` : null;
      const srcUrl = id ? `https://europepmc.org/article/${src}/${id}` : null;
      const doiUrl = doi ? `https://doi.org/${doi}` : null;
      const url = pmcUrl || srcUrl || doiUrl || null;
      const alternateUrls = [...new Set([pmcUrl, srcUrl, doiUrl].filter((u) => u && u !== url))];
      const title = stripHtmlAndXml(r.title || id);
      const abstract = stripHtmlAndXml(r.abstractText || '');
      const year = String(r.pubYear || '');
      const venue = stripHtmlAndXml(r.journalInfo?.journal?.title || r.journalTitle || '');
      return {
        id: `europepmc:${pmcid || `${src}:${id}`}`,
        recordId: pmcid || `${src}:${id}`,
        serverId: 'europepmc',
        serverNameAr: 'Europe PMC',
        title,
        originalTitle: title,
        author: stripHtmlAndXml(r.authorString || ''),
        year,
        venue,
        lang: 'en',
        layer: 'main',
        text: (abstract || title).slice(0, 1800),
        originalText: (abstract || title).slice(0, 1800),
        openAccess: r.isOpenAccess === 'Y' || Boolean(pmcid),
        canOpenFull: Boolean(pmcid || id),
        identifiers: { pmid: r.pmid || '', pmcid, doi },
        alternateUrls,
        citation: buildCitationMarkdown(`${title.slice(0, 55)}${year ? ` (${year})` : ''}`, url, [EUROPEPMC_URL_RE, DOI_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.hitCount || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 5 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    const base = resolveConnectorBaseUrl('EUROPEPMC_API_URL', 'https://www.ebi.ac.uk/europepmc/webservices/rest');
    const cacheKey = `epmc:o:${cleanId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    if (/^PMC\d+$/.test(cleanId)) {
      try {
        const { text: xml } = await fetchTextSafe(`${base}/${cleanId}/fullTextXML`, {}, { label: 'Europe PMC', signal, maxBytes: 1_500_000 });
        const title = extractXmlTagText(xml, 'article-title') || cleanId;
        const abstractText = extractXmlTagText(xml, 'abstract');
        const bodyXml = extractXmlBlocks(xml, 'body')[0] || '';
        const paragraphs = extractXmlBlocks(bodyXml, 'p').slice(0, 18).map((p) => stripHtmlAndXml(p)).filter(Boolean);
        const fullText = [abstractText ? `Abstract:\n${abstractText}` : '', ...paragraphs].filter(Boolean).join('\n\n').slice(0, 9000);
        if (fullText) {
          const record = {
            id: `europepmc:${cleanId}`,
            recordId: cleanId,
            serverId: 'europepmc',
            serverNameAr: 'Europe PMC',
            title,
            originalTitle: title,
            author: '',
            year: '',
            venue: 'Europe PMC Open Access Full Text',
            lang: 'en',
            text: fullText,
            originalText: fullText,
            footnotes: `نص مفتوح الوصول (PMCID: ${cleanId}).`,
            metadata: { pmcid: cleanId },
            citation: buildCitationMarkdown(`${title.slice(0, 55)} (${cleanId})`, `https://europepmc.org/article/PMC/${cleanId}`, [EUROPEPMC_URL_RE]),
          };
          cache?.set(cacheKey, record, 10 * 60_000);
          return { record, cached: false, latencyMs: Date.now() - started };
        }
      } catch {
        // Fall through to metadata search lookup below
      }
    }
    const queryTerm = /^PMC\d+$/.test(cleanId) ? `PMCID:${cleanId}` : `EXT_ID:${cleanId.split(':').pop()}`;
    const { data } = await fetchJsonSafe(`${base}/search?query=${encodeURIComponent(queryTerm)}&format=json&resultType=core&pageSize=1`, {}, { label: 'Europe PMC', signal });
    const r = data?.resultList?.result?.[0];
    if (!r) throw Object.assign(new Error('لم يُعثر على المقالة في Europe PMC.'), { status: 404 });
    const src = String(r.source || 'MED').toUpperCase();
    const recId = String(r.id || r.pmid || '').trim();
    const pmcid = String(r.pmcid || '').trim();
    const doi = String(r.doi || '').trim();
    const pmcUrl = /^PMC\d+$/.test(pmcid) ? `https://europepmc.org/article/PMC/${pmcid}` : null;
    const srcUrl = recId ? `https://europepmc.org/article/${src}/${recId}` : null;
    const doiUrl = doi ? `https://doi.org/${doi}` : null;
    const url = pmcUrl || srcUrl || doiUrl || null;
    const alternateUrls = [...new Set([pmcUrl, srcUrl, doiUrl].filter((u) => u && u !== url))];
    const title = stripHtmlAndXml(r.title || recId);
    const abstract = stripHtmlAndXml(r.abstractText || 'لا يتوفر نص كامل مفتوح لهذه المقالة.');
    const record = {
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
    cache?.set(cacheKey, record, 10 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const pubmedConnector = {
  id: 'pubmed',
  nameAr: 'PubMed (المكتبة الوطنية للطب)',
  groupAr: 'الطب والصحة العامة والتجارب السريرية',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  optionalKeyEnvName: 'NCBI_API_KEY',
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (3 طلبات/ث؛ مفتاح NCBI_API_KEY الاختياري يرفعها إلى 10/ث)',
  allowedCitationPatterns: [PUBMED_URL_RE],
  supportsOpen: true,
  systemGuidance: 'لـ PubMed: استخدم مصطلحات طبية إنجليزية أو MeSH. حافظ على الأرقام ونتائج الدراسات وPMID بدقة كاملة.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('PUBMED_API_URL', 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils');
    const apiKey = (process.env.NCBI_API_KEY || '').trim();
    const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : '';
    const retmax = Math.min(Math.max(limit, 1), 6);
    const cacheKey = `pubmed:s:${String(query || '').trim()}:${retmax}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data: searchData } = await fetchJsonSafe(
      `${base}/esearch.fcgi?db=pubmed&term=${encodeURIComponent(String(query || '').trim())}&retmax=${retmax}&retmode=json${keyParam}`,
      {},
      { label: 'PubMed', secretToRedact: apiKey, signal }
    );
    const ids = (searchData?.esearchresult?.idlist || []).filter((x) => /^\d+$/.test(String(x)));
    if (!ids.length) {
      return { items: [], totalHits: 0, cached: false, latencyMs: Date.now() - started };
    }
    const { text: xml } = await fetchTextSafe(
      `${base}/efetch.fcgi?db=pubmed&id=${ids.join(',')}&retmode=xml${keyParam}`,
      {},
      { label: 'PubMed', secretToRedact: apiKey, signal }
    );
    const articles = extractXmlBlocks(xml, 'PubmedArticle');
    const items = articles.map((art) => {
      const pmid = extractXmlTagText(art, 'PMID');
      const title = extractXmlTagText(art, 'ArticleTitle') || `PMID ${pmid}`;
      const abstractParts = extractXmlBlocks(art, 'AbstractText').map((t) => stripHtmlAndXml(t)).filter(Boolean);
      const abstract = abstractParts.join(' ');
      const journal = extractXmlTagText(art, 'Title');
      const year = extractXmlTagText(art, 'Year');
      const authors = extractXmlBlocks(art, 'Author').slice(0, 4).map((a) => {
        const last = extractXmlTagText(a, 'LastName');
        const init = extractXmlTagText(a, 'Initials');
        return [last, init].filter(Boolean).join(' ');
      }).filter(Boolean);
      const url = /^\d+$/.test(pmid) ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : null;
      return {
        id: `pubmed:${pmid}`,
        recordId: pmid,
        serverId: 'pubmed',
        serverNameAr: 'PubMed',
        title,
        originalTitle: title,
        author: authors.join(', '),
        year,
        venue: journal,
        lang: 'en',
        layer: 'main',
        text: (abstract || title).slice(0, 1800),
        originalText: (abstract || title).slice(0, 1800),
        openAccess: false,
        canOpenFull: Boolean(pmid),
        identifiers: { pmid },
        citation: buildCitationMarkdown(`${title.slice(0, 50)} (PMID:${pmid})`, url, [PUBMED_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(searchData?.esearchresult?.count || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const pmid = String(id || '').trim();
    if (!/^\d+$/.test(pmid)) throw Object.assign(new Error('معرّف PMID غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('PUBMED_API_URL', 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils');
    const apiKey = (process.env.NCBI_API_KEY || '').trim();
    const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : '';
    const cacheKey = `pubmed:o:${pmid}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { text: xml } = await fetchTextSafe(
      `${base}/efetch.fcgi?db=pubmed&id=${pmid}&retmode=xml${keyParam}`,
      {},
      { label: 'PubMed', secretToRedact: apiKey, signal }
    );
    const art = extractXmlBlocks(xml, 'PubmedArticle')[0];
    if (!art) throw Object.assign(new Error('لم يُعثر على المقالة في PubMed.'), { status: 404 });
    const title = extractXmlTagText(art, 'ArticleTitle') || `PMID ${pmid}`;
    const abstract = extractXmlBlocks(art, 'AbstractText').map((t) => stripHtmlAndXml(t)).filter(Boolean).join('\n\n') || 'لا يتوفر ملخص مسجّل.';
    const mesh = extractXmlBlocks(art, 'DescriptorName').slice(0, 10).map((m) => stripHtmlAndXml(m)).filter(Boolean);
    const record = {
      id: `pubmed:${pmid}`,
      recordId: pmid,
      serverId: 'pubmed',
      serverNameAr: 'PubMed',
      title,
      originalTitle: title,
      author: extractXmlBlocks(art, 'Author').slice(0, 8).map((a) => [extractXmlTagText(a, 'LastName'), extractXmlTagText(a, 'Initials')].filter(Boolean).join(' ')).filter(Boolean).join(', '),
      year: extractXmlTagText(art, 'Year'),
      venue: extractXmlTagText(art, 'Title'),
      lang: 'en',
      text: abstract,
      originalText: abstract,
      footnotes: mesh.length ? `مصطلحات MeSH: ${mesh.join('، ')}` : 'ملخص رسمي من PubMed (قد يكون النص الكامل لدى الناشر).',
      metadata: { pmid },
      citation: buildCitationMarkdown(`${title.slice(0, 50)} (PMID:${pmid})`, `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`, [PUBMED_URL_RE]),
    };
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const clinicaltrialsConnector = {
  id: 'clinicaltrials',
  nameAr: 'ClinicalTrials.gov (التجارب السريرية)',
  groupAr: 'الطب والصحة العامة والتجارب السريرية',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (REST API v2)',
  allowedCitationPatterns: [CLINICALTRIALS_URL_RE],
  supportsOpen: true,
  systemGuidance: 'لـ ClinicalTrials.gov: أثبت رقم NCT وحالة التجربة (Recruiting/Completed...) والنتائج المسجلة دون استنتاج فعالية علاجية غير مذكورة.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('CLINICALTRIALS_API_URL', 'https://clinicaltrials.gov/api/v2');
    const params = new URLSearchParams({
      'query.term': String(query || '').trim(),
      pageSize: String(Math.min(Math.max(limit, 1), 8)),
    });
    const cacheKey = `ct:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/studies?${params.toString()}`, {}, { label: 'ClinicalTrials.gov', signal });
    const studies = Array.isArray(data?.studies) ? data.studies : [];
    const items = studies.map((st) => {
      const ps = st.protocolSection || {};
      const nctId = String(ps.identificationModule?.nctId || '').trim();
      const url = /^NCT\d+$/.test(nctId) ? `https://clinicaltrials.gov/study/${nctId}` : null;
      const title = ps.identificationModule?.briefTitle || ps.identificationModule?.officialTitle || nctId;
      const status = ps.statusModule?.overallStatus || '';
      const summary = ps.descriptionModule?.briefSummary || '';
      const conditions = (ps.conditionsModule?.conditions || []).slice(0, 4).join(', ');
      const sponsor = ps.sponsorCollaboratorsModule?.leadSponsor?.name || '';
      const text = [
        status ? `Status: ${status}` : '',
        conditions ? `Conditions: ${conditions}` : '',
        summary,
      ].filter(Boolean).join('\n');
      return {
        id: `clinicaltrials:${nctId}`,
        recordId: nctId,
        serverId: 'clinicaltrials',
        serverNameAr: 'ClinicalTrials.gov',
        title,
        originalTitle: title,
        author: sponsor,
        year: String(ps.statusModule?.startDateStruct?.date || '').slice(0, 4),
        venue: `ClinicalTrials.gov (${nctId})`,
        lang: 'en',
        layer: 'main',
        text: text.slice(0, 1600),
        originalText: text.slice(0, 1600),
        openAccess: true,
        canOpenFull: Boolean(nctId),
        identifiers: { nctId, status },
        citation: buildCitationMarkdown(`${title.slice(0, 48)} (${nctId})`, url, [CLINICALTRIALS_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.totalCount || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const nctId = String(id || '').trim().toUpperCase();
    if (!/^NCT\d+$/.test(nctId)) throw Object.assign(new Error('معرّف التجربة NCT غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('CLINICALTRIALS_API_URL', 'https://clinicaltrials.gov/api/v2');
    const cacheKey = `ct:o:${nctId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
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
    const record = {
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
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const whoGhoConnector = {
  id: 'who_gho',
  nameAr: 'WHO GHO (مرصد الصحة العالمية)',
  groupAr: 'الطب والصحة العامة والتجارب السريرية',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (OData API)',
  allowedCitationPatterns: [WHO_URL_RE],
  supportsOpen: true,
  systemGuidance: 'لـ WHO GHO: مرّر كلمة إنجليزية بسيطة مثل malaria أو diabetes أو maternal؛ افتح المؤشر لجلب أحدث القيم الرقمية.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('WHO_GHO_API_URL', 'https://ghoapi.azureedge.net/api');
    const safeTerm = String(query || '').toLowerCase().replace(/'/g, "''").trim();
    const top = Math.min(Math.max(limit, 1), 8);
    const urlStr = `${base}/Indicator?$filter=${encodeURIComponent(`contains(tolower(IndicatorName),'${safeTerm}')`)}&$top=${top}`;
    const cacheKey = `who:s:${safeTerm}:${top}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(urlStr, {}, { label: 'WHO GHO', signal });
    const rows = Array.isArray(data?.value) ? data.value : [];
    const items = rows.map((r) => {
      const code = String(r.IndicatorCode || '').trim();
      const name = String(r.IndicatorName || code).trim();
      const url = /^[A-Za-z0-9_.-]+$/.test(code) ? `https://www.who.int/data/gho/data/indicators/indicator-details/GHO/${code}` : null;
      return {
        id: `who_gho:${code}`,
        recordId: code,
        serverId: 'who_gho',
        serverNameAr: 'WHO GHO',
        title: name,
        originalTitle: name,
        author: 'World Health Organization',
        year: '',
        venue: `WHO Indicator (${code})`,
        lang: 'en',
        layer: 'main',
        text: `Indicator Code: ${code}\nIndicator Name: ${name}`,
        originalText: `Indicator Code: ${code}\nIndicator Name: ${name}`,
        openAccess: true,
        canOpenFull: Boolean(code),
        identifiers: { indicatorCode: code },
        citation: buildCitationMarkdown(`WHO: ${code}`, url, [WHO_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: items.length, cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 15 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const code = String(id || '').trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(code)) throw Object.assign(new Error('رمز مؤشر WHO غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('WHO_GHO_API_URL', 'https://ghoapi.azureedge.net/api');
    const cacheKey = `who:o:${code}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/${encodeURIComponent(code)}?$orderby=TimeDim%20desc&$top=12`, {}, { label: 'WHO GHO', signal });
    const values = Array.isArray(data?.value) ? data.value : [];
    const lines = values.map((v) => `${v.SpatialDim || 'GLOBAL'} (${v.TimeDim || '—'}): ${v.Value ?? v.NumericValue ?? '—'}`);
    const text = lines.length ? `Recent WHO GHO Observations (${code}):\n${lines.join('\n')}` : `لا تتوفر قياسات مسجّلة حاليًا للمؤشر ${code}.`;
    const record = {
      id: `who_gho:${code}`,
      recordId: code,
      serverId: 'who_gho',
      serverNameAr: 'WHO GHO',
      title: `WHO Indicator ${code}`,
      originalTitle: code,
      author: 'World Health Organization',
      year: '',
      venue: 'WHO Global Health Observatory',
      lang: 'en',
      text,
      originalText: text,
      footnotes: 'قراءات رسمية مباشرة من مرصد الصحة العالمية (WHO GHO).',
      metadata: { indicatorCode: code },
      citation: buildCitationMarkdown(`WHO: ${code}`, `https://www.who.int/data/gho/data/indicators/indicator-details/GHO/${code}`, [WHO_URL_RE]),
    };
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const openfdaConnector = {
  id: 'openfda',
  nameAr: 'openFDA (الأدوية وسلامة الغذاء)',
  groupAr: 'الطب والصحة العامة والتجارب السريرية',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  optionalKeyEnvName: 'OPENFDA_API_KEY',
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (240 طلبًا/دقيقة؛ مفتاح OPENFDA_API_KEY اختياري)',
  allowedCitationPatterns: [OPENFDA_URL_RE],
  supportsOpen: false,
  systemGuidance: 'لـ openFDA: نشرات أدوية وتنبيهات سلامة أغذية أمريكية؛ ليست بديلًا عن الاستشارة الطبية أو اللوائح المحلية.',
  async search({ query, limit = 4, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('OPENFDA_API_URL', 'https://api.fda.gov');
    const apiKey = (process.env.OPENFDA_API_KEY || '').trim();
    const isFood = filters.openfdaEndpoint === 'food';
    const endpoint = isFood ? 'food/enforcement.json' : 'drug/label.json';
    const params = new URLSearchParams({
      search: String(query || '').trim(),
      limit: String(Math.min(Math.max(limit, 1), 6)),
    });
    if (apiKey) params.set('api_key', apiKey);
    const cacheKey = `openfda:${endpoint}:${String(query || '').trim()}:${limit}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/${endpoint}?${params.toString()}`, {}, { label: 'openFDA', secretToRedact: apiKey, signal });
    const rows = Array.isArray(data?.results) ? data.results : [];
    const items = rows.map((r, i) => {
      if (isFood) {
        const title = r.product_description?.slice(0, 100) || `Recall ${r.recall_number || i + 1}`;
        const text = [
          r.reason_for_recall ? `Reason: ${r.reason_for_recall}` : '',
          r.classification ? `Class: ${r.classification}` : '',
          r.status ? `Status: ${r.status}` : '',
        ].filter(Boolean).join('\n');
        return {
          id: `openfda:food:${r.recall_number || i}`,
          recordId: String(r.recall_number || i),
          serverId: 'openfda',
          serverNameAr: 'openFDA',
          title,
          originalTitle: title,
          author: r.recalling_firm || 'FDA',
          year: String(r.report_date || '').slice(0, 4),
          venue: 'openFDA Food Enforcement',
          lang: 'en',
          layer: 'main',
          text: text.slice(0, 1400),
          originalText: text.slice(0, 1400),
          openAccess: true,
          canOpenFull: false,
          identifiers: { recallNumber: r.recall_number || '' },
          citation: buildCitationMarkdown(`FDA Recall ${r.recall_number || ''}`.trim(), 'https://open.fda.gov/apis/food/enforcement/', [OPENFDA_URL_RE]),
          sourceType: 'opened',
        };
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
      return {
        id: `openfda:drug:${setId || i}`,
        recordId: setId || String(i),
        serverId: 'openfda',
        serverNameAr: 'openFDA',
        title,
        originalTitle: title,
        author: r.openfda?.manufacturer_name?.[0] || 'FDA',
        year: String(r.effective_time || '').slice(0, 4),
        venue: 'openFDA Drug Label',
        lang: 'en',
        layer: 'main',
        text,
        originalText: text,
        openAccess: true,
        canOpenFull: false,
        identifiers: { setId },
        citation: buildCitationMarkdown(`FDA: ${title.slice(0, 50)}`, url, [OPENFDA_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.meta?.results?.total || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
};

export const healthConnectors = [
  europepmcConnector,
  pubmedConnector,
  clinicaltrialsConnector,
  whoGhoConnector,
  openfdaConnector,
];
