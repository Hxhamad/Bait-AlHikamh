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

const ARXIV_ID_RE = /^(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/[0-9]{7})(?:v\d+)?$/;
const ARXIV_URL_RE = /^https:\/\/arxiv\.org\/abs\/(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/[0-9]{7})(?:v\d+)?$/;
const NVD_URL_RE = /^https:\/\/nvd\.nist\.gov\/vuln\/detail\/CVE-\d{4}-\d{4,}$/;
const OSTI_URL_RE = /^https:\/\/www\.osti\.gov\/biblio\/\d+$/;
const PUBCHEM_URL_RE = /^https:\/\/pubchem\.ncbi\.nlm\.nih\.gov\/compound\/\d+$/;
const GBIF_URL_RE = /^https:\/\/www\.gbif\.org\/species\/\d+$/;
const USGS_URL_RE = /^https:\/\/pubs\.usgs\.gov\/publication\/[A-Za-z0-9._-]+$/;

const ARXIV_STOPWORDS = new Set([
  'in', 'of', 'for', 'the', 'and', 'or', 'andnot', 'not', 'with', 'on', 'to',
  'by', 'from', 'at', 'is', 'are', 'as', 'about', 'into', 'via', 'using',
]);

function buildArxivSearchExpr(query) {
  const tokens = String(query || '')
    .replace(/[()[\]{}"'^~*?:\\/+!-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !ARXIV_STOPWORDS.has(w.toLowerCase()))
    .slice(0, 8);
  if (!tokens.length) return '';
  if (tokens.length === 1) return `all:${tokens[0]}`;
  return `(${tokens.map((w) => `all:${w}`).join(' AND ')})`;
}

function parseArxivFeed(xml) {
  return extractXmlBlocks(xml, 'entry').map((entry) => {
    const rawId = extractXmlTagText(entry, 'id');
    const idMatch = rawId.match(/abs\/([A-Za-z0-9._/-]+?)(?:v\d+)?$/);
    const arxivId = idMatch ? idMatch[1] : rawId.split('/').pop();
    const versionMatch = rawId.match(/v\d+$/);
    const canonicalId = `${arxivId}${versionMatch ? versionMatch[0] : ''}`;
    const url = ARXIV_ID_RE.test(canonicalId) ? `https://arxiv.org/abs/${canonicalId}` : null;
    const title = extractXmlTagText(entry, 'title');
    const summary = extractXmlTagText(entry, 'summary');
    const year = extractXmlTagText(entry, 'published').slice(0, 4);
    const authors = extractXmlBlocks(entry, 'author').map((b) => extractXmlTagText(b, 'name')).filter(Boolean);
    return makeEvidenceItem({
      id: `arxiv:${canonicalId}`,
      recordId: canonicalId,
      serverId: 'arxiv',
      serverNameAr: 'arXiv',
      title,
      author: formatAuthors(authors),
      year,
      venue: 'arXiv (Preprint)',
      lang: 'en',
      text: summary,
      openAccess: true,
      canOpenFull: false,
      identifiers: { arxivId: canonicalId },
      citation: buildCitationMarkdown(`${title.slice(0, 55)} (arXiv:${canonicalId})`, url, [ARXIV_URL_RE]),
    });
  });
}

export const arxivConnector = {
  id: 'arxiv',
  nameAr: 'arXiv (الرياضيات والفيزياء والحوسبة)',
  groupAr: 'العلوم والهندسة والطاقة والأرض',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — مسودات علمية أولية (Preprints)',
  allowedCitationPatterns: [ARXIV_URL_RE],
  supportsOpen: false,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ arXiv: مسودات بحثية أولية (Preprints) وليست بالضرورة محكّمة؛ استخدم مصطلحات إنجليزية دقيقة واذكر معرّف arXiv.',
  async search({ query, limit = 5, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('ARXIV_API_URL', 'https://arxiv.org/api/query');
    const queryExpr = buildArxivSearchExpr(query);
    if (!queryExpr) return { items: [], totalHits: 0, cached: false, latencyMs: 0 };
    const catExpr = filters.arxivCategory ? ` AND (${filters.arxivCategory})` : '';
    const params = new URLSearchParams({
      search_query: `${queryExpr}${catExpr}`,
      start: '0',
      max_results: String(Math.min(Math.max(limit, 1), 8)),
    });
    return withConnectorResilience({
      id: 'arxiv',
      cache,
      cacheKey: `arxiv:s:${params.toString()}`,
      ttlMs: 10 * 60_000,
      minIntervalMs: 350,
      signal,
      fetcher: async () => {
        const { text } = await fetchTextSafe(`${base}?${params.toString()}`, {}, { label: 'arXiv', signal, timeoutMs: 18_000 });
        const items = parseArxivFeed(text);
        return { items, totalHits: items.length };
      },
    });
  },
};

function resolveCvssMetric(metrics = {}) {
  const v31 = metrics.cvssMetricV31?.[0]?.cvssData;
  if (v31) return { version: v31.version || '3.1', score: v31.baseScore, severity: v31.baseSeverity || '' };
  const v30 = metrics.cvssMetricV30?.[0]?.cvssData;
  if (v30) return { version: v30.version || '3.0', score: v30.baseScore, severity: v30.baseSeverity || '' };
  const v2Entry = metrics.cvssMetricV2?.[0];
  if (v2Entry?.cvssData) {
    const score = Number(v2Entry.cvssData.baseScore);
    const derived = score >= 7 ? 'HIGH' : (score >= 4 ? 'MEDIUM' : 'LOW');
    return {
      version: v2Entry.cvssData.version || '2.0',
      score: v2Entry.cvssData.baseScore,
      severity: v2Entry.baseSeverity || v2Entry.cvssData.baseSeverity || (Number.isFinite(score) ? derived : ''),
    };
  }
  return null;
}

export const nvdConnector = {
  id: 'nvd',
  nameAr: 'NIST NVD (ثغرات CVE 2.0)',
  groupAr: 'العلوم والهندسة والطاقة والأرض',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  optionalKeyEnvName: 'NVD_API_KEY',
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (5 طلبات/30ث)',
  allowedCitationPatterns: [NVD_URL_RE],
  supportsOpen: false,
  supportedFilters: ['difficulty'],
  systemGuidance: 'لـ NIST NVD: أثبت معرّف CVE ودرجة CVSS وشدة الخطورة وتاريخ النشر حرفيًا.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('NVD_API_URL', 'https://services.nvd.nist.gov/rest/json/cves/2.0');
    const apiKey = (process.env.NVD_API_KEY || '').trim();
    const maxRows = Math.min(Math.max(limit, 1), 8);
    const params = new URLSearchParams({
      keywordSearch: String(query || '').trim(),
      resultsPerPage: String(Math.max(maxRows, 10)),
      noRejected: '',
    });
    return withConnectorResilience({
      id: 'nvd',
      cache,
      cacheKey: `nvd:s:${params.toString()}:${maxRows}`,
      ttlMs: 10 * 60_000,
      minIntervalMs: 600,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {
          headers: apiKey ? { apiKey } : {},
        }, { label: 'NIST NVD', secretToRedact: apiKey, signal });
        const vulns = (Array.isArray(data?.vulnerabilities) ? data.vulnerabilities : [])
          .sort((a, b) => String(b?.cve?.published || '').localeCompare(String(a?.cve?.published || '')))
          .slice(0, maxRows);
        const items = vulns.map((v) => {
          const cve = v.cve || {};
          const cveId = String(cve.id || '').trim();
          const url = /^CVE-\d{4}-\d{4,}$/.test(cveId) ? `https://nvd.nist.gov/vuln/detail/${cveId}` : null;
          const descEn = (cve.descriptions || []).find((d) => d.lang === 'en')?.value || cve.descriptions?.[0]?.value || '';
          const metric = resolveCvssMetric(cve.metrics);
          const cvssText = metric
            ? `CVSS ${metric.version}: ${metric.score}${metric.severity ? ` (${metric.severity})` : ''}`
            : '';
          const year = String(cve.published || '').slice(0, 4);
          return makeEvidenceItem({
            id: `nvd:${cveId}`,
            recordId: cveId,
            serverId: 'nvd',
            serverNameAr: 'NIST NVD',
            title: `${cveId}${cvssText ? ` — ${cvssText}` : ''}`,
            author: cve.sourceIdentifier || 'NIST NVD',
            year,
            venue: 'NVD CVE Database',
            lang: 'en',
            text: [descEn, cvssText].filter(Boolean).join('\n'),
            openAccess: true,
            canOpenFull: false,
            identifiers: { cveId, cvss: metric?.score ?? null, severity: metric?.severity || '' },
            citation: buildCitationMarkdown(cveId, url, [NVD_URL_RE]),
          });
        });
        return { items, totalHits: Number(data?.totalResults || items.length) };
      },
    });
  },
};

export const ostiConnector = {
  id: 'osti',
  nameAr: 'OSTI.GOV (الطاقة والهندسة)',
  groupAr: 'العلوم والهندسة والطاقة والأرض',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — تقارير وزارة الطاقة الأمريكية',
  allowedCitationPatterns: [OSTI_URL_RE, DOI_RE],
  supportsOpen: false,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ OSTI.GOV: تقارير وزارة الطاقة الأمريكية في الطاقة والبترول والهندسة والفيزياء.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('OSTI_API_URL', 'https://www.osti.gov/api/v1/records');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      rows: String(Math.min(Math.max(limit, 1), 8)),
    });
    return withConnectorResilience({
      id: 'osti',
      cache,
      cacheKey: `osti:s:${params.toString()}`,
      ttlMs: 5 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {
          headers: { Accept: 'application/json' },
        }, { label: 'OSTI.GOV', signal });
        const rows = Array.isArray(data) ? data : [];
        const items = rows.map((r) => {
          const ostiId = String(r.osti_id || '').trim();
          const doi = normalizeDoi(r.doi);
          const url = doi ? `https://doi.org/${doi}` : (/^\d+$/.test(ostiId) ? `https://www.osti.gov/biblio/${ostiId}` : null);
          const title = stripHtmlAndXml(r.title || ostiId);
          const desc = stripHtmlAndXml(r.description || '');
          const year = String(r.publication_date || r.entry_date || '').slice(0, 4);
          return makeEvidenceItem({
            id: `osti:${ostiId}`,
            recordId: ostiId,
            serverId: 'osti',
            serverNameAr: 'OSTI.GOV',
            title,
            author: formatAuthors(r.authors || []),
            year,
            venue: r.product_type || 'OSTI Technical Report',
            lang: 'en',
            text: (desc || title).slice(0, 1400),
            openAccess: true,
            canOpenFull: false,
            identifiers: { ostiId, doi },
            citation: buildCitationMarkdown(`${title.slice(0, 55)}${year ? ` (${year})` : ''}`, url, [OSTI_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: items.length };
      },
    });
  },
};

export const pubchemConnector = {
  id: 'pubchem',
  nameAr: 'PubChem (الكيمياء والمركّبات)',
  groupAr: 'العلوم والهندسة والطاقة والأرض',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (PUG REST API)',
  allowedCitationPatterns: [PUBCHEM_URL_RE],
  supportsOpen: false,
  supportedFilters: ['difficulty'],
  systemGuidance: 'لـ PubChem: مرّر اسم المركّب الكيميائي بالإنجليزية (مثل aspirin أو caffeine) وأثبت الصيغة الجزيئية وCID حرفيًا.',
  async search({ query, signal, cache }) {
    const base = resolveConnectorBaseUrl('PUBCHEM_API_URL', 'https://pubchem.ncbi.nlm.nih.gov/rest/pug');
    const name = String(query || '').replace(/[؟?!.,،؛:]+$/g, '').trim();
    if (!name) return { items: [], totalHits: 0, cached: false, latencyMs: 0 };
    return withConnectorResilience({
      id: 'pubchem',
      cache,
      cacheKey: `pubchem:s:${name.toLowerCase()}`,
      ttlMs: 15 * 60_000,
      signal,
      fetcher: async () => {
        let data;
        try {
          ({ data } = await fetchJsonSafe(
            `${base}/compound/name/${encodeURIComponent(name)}/property/Title,MolecularFormula,MolecularWeight,IUPACName,ConnectivitySMILES/JSON`,
            {},
            { label: 'PubChem', signal }
          ));
        } catch (err) {
          if (err?.status === 404 || err?.status === 400) return { items: [], totalHits: 0 };
          throw err;
        }
        const props = Array.isArray(data?.PropertyTable?.Properties) ? data.PropertyTable.Properties.slice(0, 5) : [];
        const items = props.map((p) => {
          const cid = String(p.CID || '');
          const url = /^\d+$/.test(cid) ? `https://pubchem.ncbi.nlm.nih.gov/compound/${cid}` : null;
          const title = p.Title || name;
          const text = [
            `CID: ${cid}`,
            p.MolecularFormula ? `Molecular Formula: ${p.MolecularFormula}` : '',
            p.MolecularWeight ? `Molecular Weight: ${p.MolecularWeight} g/mol` : '',
            p.IUPACName ? `IUPAC Name: ${p.IUPACName}` : '',
            p.ConnectivitySMILES ? `SMILES: ${p.ConnectivitySMILES}` : '',
          ].filter(Boolean).join('\n');
          return makeEvidenceItem({
            id: `pubchem:${cid}`,
            recordId: cid,
            serverId: 'pubchem',
            serverNameAr: 'PubChem',
            title,
            author: 'NCBI PubChem',
            venue: 'PubChem PUG REST',
            lang: 'en',
            text,
            openAccess: true,
            canOpenFull: false,
            identifiers: { cid, formula: p.MolecularFormula || '' },
            citation: buildCitationMarkdown(`${title} (CID:${cid})`, url, [PUBCHEM_URL_RE]),
          });
        });
        return { items, totalHits: items.length };
      },
    });
  },
};

export const gbifConnector = {
  id: 'gbif',
  nameAr: 'GBIF (التنوع الحيوي والتصنيف)',
  groupAr: 'العلوم والهندسة والطاقة والأرض',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (GBIF Species API)',
  allowedCitationPatterns: [GBIF_URL_RE],
  supportsOpen: false,
  supportedFilters: ['difficulty'],
  systemGuidance: 'لـ GBIF: استخدم الاسم العلمي اللاتيني أو الإنجليزي للنوع وحافظ على التصنيف الحيوي حرفيًا.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('GBIF_API_URL', 'https://api.gbif.org/v1');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      limit: String(Math.min(Math.max(limit, 1), 8)),
    });
    return withConnectorResilience({
      id: 'gbif',
      cache,
      cacheKey: `gbif:s:${params.toString()}`,
      ttlMs: 10 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}/species/search?${params.toString()}`, {}, { label: 'GBIF', signal });
        const rows = Array.isArray(data?.results) ? data.results : [];
        const items = rows.map((r) => {
          const key = String(r.key || r.nubKey || '').trim();
          const url = /^\d+$/.test(key) ? `https://www.gbif.org/species/${key}` : null;
          const title = r.scientificName || r.canonicalName || `GBIF ${key}`;
          const taxonomy = [r.kingdom, r.phylum, r.class, r.order, r.family, r.genus].filter(Boolean).join(' > ');
          const text = [
            `Canonical Name: ${r.canonicalName || title}`,
            r.rank ? `Rank: ${r.rank}` : '',
            r.taxonomicStatus ? `Status: ${r.taxonomicStatus}` : '',
            taxonomy ? `Taxonomy: ${taxonomy}` : '',
          ].filter(Boolean).join('\n');
          return makeEvidenceItem({
            id: `gbif:${key}`,
            recordId: key,
            serverId: 'gbif',
            serverNameAr: 'GBIF',
            title,
            author: r.authorship || 'GBIF',
            venue: 'GBIF Backbone Taxonomy',
            lang: 'en',
            text,
            openAccess: true,
            canOpenFull: false,
            identifiers: { gbifKey: key },
            citation: buildCitationMarkdown(title.slice(0, 60), url, [GBIF_URL_RE]),
          });
        });
        return { items, totalHits: Number(data?.count || items.length) };
      },
    });
  },
};

export const usgsConnector = {
  id: 'usgs',
  nameAr: 'USGS (الجيولوجيا وعلوم الأرض)',
  groupAr: 'العلوم والهندسة والطاقة والأرض',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (USGS Publications Warehouse)',
  allowedCitationPatterns: [USGS_URL_RE, DOI_RE],
  supportsOpen: false,
  supportedFilters: ['difficulty'],
  systemGuidance: 'لـ USGS: منشورات المسح الجيولوجي الأمريكي لعلوم الأرض والزلازل والمياه والمناخ.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('USGS_API_URL', 'https://pubs.usgs.gov/pubs-services/publication/');
    const maxRows = Math.min(Math.max(Number(limit) || 5, 1), 8);
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      page_size: String(maxRows),
    });
    return withConnectorResilience({
      id: 'usgs',
      cache,
      cacheKey: `usgs:s:${params.toString()}`,
      ttlMs: 5 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: 'USGS', signal });
        const rows = (Array.isArray(data?.records) ? data.records : []).slice(0, maxRows);
        const items = rows.map((r) => {
          const indexId = String(r.indexId || r.id || '').trim();
          const doi = normalizeDoi(r.doi);
          const url = doi ? `https://doi.org/${doi}` : (/^[A-Za-z0-9._-]+$/.test(indexId) ? `https://pubs.usgs.gov/publication/${indexId}` : null);
          const title = stripHtmlAndXml(r.title || r.text || indexId);
          const abstract = stripHtmlAndXml(r.docAbstract || '');
          const year = String(r.publicationYear || '');
          return makeEvidenceItem({
            id: `usgs:${indexId}`,
            recordId: indexId,
            serverId: 'usgs',
            serverNameAr: 'USGS',
            title,
            author: 'U.S. Geological Survey',
            year,
            venue: r.publicationType?.text || 'USGS Publication',
            lang: 'en',
            text: (abstract || `${title}${year ? ` (${year})` : ''}.`).slice(0, 1400),
            openAccess: true,
            canOpenFull: false,
            identifiers: { indexId, doi },
            citation: buildCitationMarkdown(`${title.slice(0, 55)}${year ? ` (${year})` : ''}`, url, [USGS_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: Number(data?.recordCount || items.length) };
      },
    });
  },
};

export const stemConnectors = [
  arxivConnector,
  nvdConnector,
  ostiConnector,
  pubchemConnector,
  gbifConnector,
  usgsConnector,
];
