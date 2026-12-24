import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown } from '../core/citations.mjs';
import {
  extractXmlBlocks,
  extractXmlTagText,
  fetchJsonSafe,
  fetchTextSafe,
  stripHtmlAndXml,
} from '../core/http-utils.mjs';

const ARXIV_ID_RE = /^(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/[0-9]{7})(?:v\d+)?$/;
const ARXIV_URL_RE = /^https:\/\/arxiv\.org\/abs\/(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/[0-9]{7})(?:v\d+)?$/;
const NVD_URL_RE = /^https:\/\/nvd\.nist\.gov\/vuln\/detail\/CVE-\d{4}-\d{4,}$/;
const OSTI_URL_RE = /^https:\/\/www\.osti\.gov\/biblio\/\d+$/;
const DOI_RE = /^https:\/\/doi\.org\/10\.\d{4,9}\/[^\s<>"]+$/;
const PUBCHEM_URL_RE = /^https:\/\/pubchem\.ncbi\.nlm\.nih\.gov\/compound\/\d+$/;
const GBIF_URL_RE = /^https:\/\/www\.gbif\.org\/species\/\d+$/;
const USGS_URL_RE = /^https:\/\/pubs\.usgs\.gov\/publication\/[A-Za-z0-9._-]+$/;

function buildArxivSearchExpr(query) {
  const tokens = String(query || '')
    .replace(/[()[\]{}"'^~*?:\\/+!-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !/^(AND|OR|ANDNOT|NOT)$/i.test(w))
    .slice(0, 8);
  if (!tokens.length) return '';
  if (tokens.length === 1) return `all:${tokens[0]}`;
  return `(${tokens.map((w) => `all:${w}`).join(' AND ')})`;
}

function parseArxivFeed(xml) {
  const entries = extractXmlBlocks(xml, 'entry');
  return entries.map((entry) => {
    const rawId = extractXmlTagText(entry, 'id');
    const idMatch = rawId.match(/abs\/([A-Za-z0-9._/-]+?)(?:v\d+)?$/);
    const arxivId = idMatch ? idMatch[1] : rawId.split('/').pop();
    const versionMatch = rawId.match(/v\d+$/);
    const canonicalId = `${arxivId}${versionMatch ? versionMatch[0] : ''}`;
    const url = ARXIV_ID_RE.test(canonicalId) ? `https://arxiv.org/abs/${canonicalId}` : null;
    const title = extractXmlTagText(entry, 'title');
    const summary = extractXmlTagText(entry, 'summary');
    const published = extractXmlTagText(entry, 'published');
    const year = published.slice(0, 4);
    const authors = extractXmlBlocks(entry, 'author').map((b) => extractXmlTagText(b, 'name')).filter(Boolean);
    const authorStr = authors.length <= 4 ? authors.join(', ') : `${authors.slice(0, 4).join(', ')} وآخرون`;
    return {
      id: `arxiv:${canonicalId}`,
      recordId: canonicalId,
      serverId: 'arxiv',
      serverNameAr: 'arXiv',
      title,
      originalTitle: title,
      author: authorStr,
      year,
      venue: 'arXiv (Preprint)',
      lang: 'en',
      layer: 'main',
      text: summary,
      originalText: summary,
      openAccess: true,
      canOpenFull: Boolean(canonicalId),
      identifiers: { arxivId: canonicalId },
      citation: buildCitationMarkdown(`${title.slice(0, 55)} (arXiv:${canonicalId})`, url, [ARXIV_URL_RE]),
      sourceType: 'opened',
    };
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
  rateLimitNote: 'مجاني بلا مفتاح — يستخدم arxiv.org/api/query مع ذاكرة مؤقتة (مسودات علمية Preprints)',
  allowedCitationPatterns: [ARXIV_URL_RE],
  supportsOpen: true,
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
    const cacheKey = `arxiv:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { text } = await fetchTextSafe(`${base}?${params.toString()}`, {}, { label: 'arXiv', signal, timeoutMs: 18_000 });
    const items = parseArxivFeed(text);
    const out = { items, totalHits: items.length, cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const arxivId = String(id || '').trim();
    if (!ARXIV_ID_RE.test(arxivId)) {
      throw Object.assign(new Error('معرّف arXiv غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('ARXIV_API_URL', 'https://arxiv.org/api/query');
    const cacheKey = `arxiv:o:${arxivId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { text } = await fetchTextSafe(`${base}?id_list=${encodeURIComponent(arxivId)}`, {}, { label: 'arXiv', signal, timeoutMs: 18_000 });
    const first = parseArxivFeed(text)[0];
    if (!first) throw Object.assign(new Error('لم يُعثر على هذه الورقة في arXiv.'), { status: 404 });
    const record = { ...first, footnotes: 'ملاحظة: هذه مسودة علمية (Preprint) على arXiv؛ تحقق من حالة التحكيم والنشر النهائي.', metadata: first.identifiers };
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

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
  rateLimitNote: 'مجاني بلا مفتاح (5 طلبات/30ث؛ مفتاح NVD_API_KEY الاختياري يرفع الحد)',
  allowedCitationPatterns: [NVD_URL_RE],
  supportsOpen: true,
  systemGuidance: 'لـ NIST NVD: أثبت معرّف CVE ودرجة CVSS وشدة الخطورة وتاريخ النشر حرفيًا.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('NVD_API_URL', 'https://services.nvd.nist.gov/rest/json/cves/2.0');
    const apiKey = (process.env.NVD_API_KEY || '').trim();
    const params = new URLSearchParams({
      keywordSearch: String(query || '').trim(),
      resultsPerPage: String(Math.min(Math.max(limit, 1), 8)),
    });
    const cacheKey = `nvd:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {
      headers: apiKey ? { apiKey } : {},
    }, { label: 'NIST NVD', secretToRedact: apiKey, signal });
    const vulns = Array.isArray(data?.vulnerabilities) ? data.vulnerabilities : [];
    const items = vulns.map((v) => {
      const cve = v.cve || {};
      const cveId = String(cve.id || '').trim();
      const url = /^CVE-\d{4}-\d{4,}$/.test(cveId) ? `https://nvd.nist.gov/vuln/detail/${cveId}` : null;
      const descEn = (cve.descriptions || []).find((d) => d.lang === 'en')?.value || cve.descriptions?.[0]?.value || '';
      const cvss31 = cve.metrics?.cvssMetricV31?.[0]?.cvssData;
      const cvss30 = cve.metrics?.cvssMetricV30?.[0]?.cvssData;
      const cvss2 = cve.metrics?.cvssMetricV2?.[0]?.cvssData;
      const metric = cvss31 || cvss30 || cvss2;
      const cvssText = metric ? `CVSS ${metric.version || ''}: ${metric.baseScore} (${metric.baseSeverity || ''})` : '';
      const year = String(cve.published || '').slice(0, 4);
      const text = [descEn, cvssText].filter(Boolean).join('\n');
      return {
        id: `nvd:${cveId}`,
        recordId: cveId,
        serverId: 'nvd',
        serverNameAr: 'NIST NVD',
        title: `${cveId}${cvssText ? ` — ${cvssText}` : ''}`,
        originalTitle: cveId,
        author: cve.sourceIdentifier || 'NIST NVD',
        year,
        venue: 'NVD CVE Database',
        lang: 'en',
        layer: 'main',
        text,
        originalText: text,
        openAccess: true,
        canOpenFull: Boolean(cveId),
        identifiers: { cveId, cvss: metric?.baseScore ?? null },
        citation: buildCitationMarkdown(cveId, url, [NVD_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.totalResults || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const cveId = String(id || '').trim().toUpperCase();
    if (!/^CVE-\d{4}-\d{4,}$/.test(cveId)) throw Object.assign(new Error('معرّف CVE غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('NVD_API_URL', 'https://services.nvd.nist.gov/rest/json/cves/2.0');
    const apiKey = (process.env.NVD_API_KEY || '').trim();
    const cacheKey = `nvd:o:${cveId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}?cveId=${encodeURIComponent(cveId)}`, {
      headers: apiKey ? { apiKey } : {},
    }, { label: 'NIST NVD', secretToRedact: apiKey, signal });
    const cve = data?.vulnerabilities?.[0]?.cve;
    if (!cve) throw Object.assign(new Error('لم يُعثر على الثغرة في NVD.'), { status: 404 });
    const descEn = (cve.descriptions || []).find((d) => d.lang === 'en')?.value || '';
    const metric = cve.metrics?.cvssMetricV31?.[0]?.cvssData || cve.metrics?.cvssMetricV30?.[0]?.cvssData || cve.metrics?.cvssMetricV2?.[0]?.cvssData;
    const refs = (cve.references || []).slice(0, 6).map((r) => r.url).filter(Boolean).join('\n');
    const record = {
      id: `nvd:${cveId}`,
      recordId: cveId,
      serverId: 'nvd',
      serverNameAr: 'NIST NVD',
      title: cveId,
      originalTitle: cveId,
      author: cve.sourceIdentifier || 'NIST NVD',
      year: String(cve.published || '').slice(0, 4),
      venue: 'NVD CVE Database',
      lang: 'en',
      text: `${descEn}${metric ? `\n\nCVSS ${metric.version || ''}: ${metric.baseScore} (${metric.baseSeverity || ''})\nVector: ${metric.vectorString || ''}` : ''}`,
      originalText: `${descEn}${metric ? `\n\nCVSS ${metric.version || ''}: ${metric.baseScore} (${metric.baseSeverity || ''})\nVector: ${metric.vectorString || ''}` : ''}`,
      footnotes: refs ? `مراجع رسمية مسجّلة:\n${refs}` : '',
      metadata: { cveId, published: cve.published || '', status: cve.vulnStatus || '' },
      citation: buildCitationMarkdown(cveId, `https://nvd.nist.gov/vuln/detail/${cveId}`, [NVD_URL_RE]),
    };
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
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
  rateLimitNote: 'مجاني بلا مفتاح — يرسل Accept: application/json',
  allowedCitationPatterns: [OSTI_URL_RE, DOI_RE],
  supportsOpen: true,
  systemGuidance: 'لـ OSTI.GOV: تقارير وزارة الطاقة الأمريكية في الطاقة والبترول والهندسة والفيزياء.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('OSTI_API_URL', 'https://www.osti.gov/api/v1/records');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      rows: String(Math.min(Math.max(limit, 1), 8)),
    });
    const cacheKey = `osti:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    }, { label: 'OSTI.GOV', signal });
    const rows = Array.isArray(data) ? data : [];
    const items = rows.map((r) => {
      const ostiId = String(r.osti_id || '').trim();
      const doi = String(r.doi || '').trim();
      const url = doi ? `https://doi.org/${doi}` : (/^\d+$/.test(ostiId) ? `https://www.osti.gov/biblio/${ostiId}` : null);
      const title = stripHtmlAndXml(r.title || ostiId);
      const desc = stripHtmlAndXml(r.description || '');
      const year = String(r.publication_date || r.entry_date || '').slice(0, 4);
      const authors = Array.isArray(r.authors) ? r.authors.slice(0, 4).join(', ') : '';
      return {
        id: `osti:${ostiId}`,
        recordId: ostiId,
        serverId: 'osti',
        serverNameAr: 'OSTI.GOV',
        title,
        originalTitle: title,
        author: authors,
        year,
        venue: r.product_type || 'OSTI Technical Report',
        lang: 'en',
        layer: 'main',
        text: (desc || title).slice(0, 1400),
        originalText: (desc || title).slice(0, 1400),
        openAccess: true,
        canOpenFull: Boolean(ostiId),
        identifiers: { ostiId, doi },
        citation: buildCitationMarkdown(`${title.slice(0, 55)}${year ? ` (${year})` : ''}`, url, [OSTI_URL_RE, DOI_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: items.length, cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 5 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const ostiId = String(id || '').trim();
    if (!/^\d+$/.test(ostiId)) throw Object.assign(new Error('معرّف OSTI غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('OSTI_API_URL', 'https://www.osti.gov/api/v1/records');
    const cacheKey = `osti:o:${ostiId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/${ostiId}`, {
      headers: { Accept: 'application/json' },
    }, { label: 'OSTI.GOV', signal });
    const r = Array.isArray(data) ? data[0] : data;
    if (!r) throw Object.assign(new Error('لم يُعثر على سجل OSTI.'), { status: 404 });
    const doi = String(r.doi || '').trim();
    const url = doi ? `https://doi.org/${doi}` : `https://www.osti.gov/biblio/${ostiId}`;
    const title = stripHtmlAndXml(r.title || ostiId);
    const desc = stripHtmlAndXml(r.description || 'لا يتوفر ملخص مطوّل.');
    const record = {
      id: `osti:${ostiId}`,
      recordId: ostiId,
      serverId: 'osti',
      serverNameAr: 'OSTI.GOV',
      title,
      originalTitle: title,
      author: Array.isArray(r.authors) ? r.authors.slice(0, 8).join(', ') : '',
      year: String(r.publication_date || r.entry_date || '').slice(0, 4),
      venue: r.product_type || 'OSTI.GOV',
      lang: 'en',
      text: desc,
      originalText: desc,
      footnotes: r.report_number ? `رقم التقرير: ${r.report_number}` : '',
      metadata: { ostiId, doi },
      citation: buildCitationMarkdown(title.slice(0, 60), url, [OSTI_URL_RE, DOI_RE]),
    };
    cache?.set(cacheKey, record, 10 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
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
  supportsOpen: true,
  systemGuidance: 'لـ PubChem: مرّر اسم المركّب الكيميائي بالإنجليزية (مثل aspirin أو caffeine) وأثبت الصيغة الجزيئية وCID حرفيًا.',
  async search({ query, signal, cache }) {
    const base = resolveConnectorBaseUrl('PUBCHEM_API_URL', 'https://pubchem.ncbi.nlm.nih.gov/rest/pug');
    const name = String(query || '').trim();
    const cacheKey = `pubchem:s:${name.toLowerCase()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(
      `${base}/compound/name/${encodeURIComponent(name)}/property/Title,MolecularFormula,MolecularWeight,IUPACName,ConnectivitySMILES/JSON`,
      {},
      { label: 'PubChem', signal }
    );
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
      return {
        id: `pubchem:${cid}`,
        recordId: cid,
        serverId: 'pubchem',
        serverNameAr: 'PubChem',
        title,
        originalTitle: title,
        author: 'NCBI PubChem',
        year: '',
        venue: 'PubChem PUG REST',
        lang: 'en',
        layer: 'main',
        text,
        originalText: text,
        openAccess: true,
        canOpenFull: Boolean(cid),
        identifiers: { cid, formula: p.MolecularFormula || '' },
        citation: buildCitationMarkdown(`${title} (CID:${cid})`, url, [PUBCHEM_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: items.length, cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 15 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const cid = String(id || '').trim();
    if (!/^\d+$/.test(cid)) throw Object.assign(new Error('معرّف PubChem CID غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('PUBCHEM_API_URL', 'https://pubchem.ncbi.nlm.nih.gov/rest/pug');
    const cacheKey = `pubchem:o:${cid}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const [propRes, descRes] = await Promise.all([
      fetchJsonSafe(`${base}/compound/cid/${cid}/property/Title,MolecularFormula,MolecularWeight,IUPACName,ConnectivitySMILES/JSON`, {}, { label: 'PubChem', signal }),
      fetchJsonSafe(`${base}/compound/cid/${cid}/description/JSON`, {}, { label: 'PubChem', signal }).catch(() => ({ data: {} })),
    ]);
    const p = propRes.data?.PropertyTable?.Properties?.[0] || {};
    const infoList = descRes.data?.InformationList?.Information || [];
    const descs = infoList.map((x) => x.Description).filter(Boolean).slice(0, 4).join('\n\n');
    const title = p.Title || `CID ${cid}`;
    const propsText = [
      `CID: ${cid}`,
      p.MolecularFormula ? `Molecular Formula: ${p.MolecularFormula}` : '',
      p.MolecularWeight ? `Molecular Weight: ${p.MolecularWeight} g/mol` : '',
      p.IUPACName ? `IUPAC Name: ${p.IUPACName}` : '',
      p.ConnectivitySMILES ? `SMILES: ${p.ConnectivitySMILES}` : '',
    ].filter(Boolean).join('\n');
    const fullText = descs ? `${propsText}\n\n${descs}` : propsText;
    const record = {
      id: `pubchem:${cid}`,
      recordId: cid,
      serverId: 'pubchem',
      serverNameAr: 'PubChem',
      title,
      originalTitle: title,
      author: 'NCBI PubChem',
      year: '',
      venue: 'PubChem',
      lang: 'en',
      text: fullText,
      originalText: fullText,
      footnotes: '',
      metadata: { cid, formula: p.MolecularFormula || '' },
      citation: buildCitationMarkdown(`${title} (CID:${cid})`, `https://pubchem.ncbi.nlm.nih.gov/compound/${cid}`, [PUBCHEM_URL_RE]),
    };
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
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
  supportsOpen: true,
  systemGuidance: 'لـ GBIF: استخدم الاسم العلمي اللاتيني أو الإنجليزي للنوع وحافظ على التصنيف الحيوي حرفيًا.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('GBIF_API_URL', 'https://api.gbif.org/v1');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      limit: String(Math.min(Math.max(limit, 1), 8)),
    });
    const cacheKey = `gbif:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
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
      return {
        id: `gbif:${key}`,
        recordId: key,
        serverId: 'gbif',
        serverNameAr: 'GBIF',
        title,
        originalTitle: title,
        author: r.authorship || 'GBIF',
        year: '',
        venue: 'GBIF Backbone Taxonomy',
        lang: 'en',
        layer: 'main',
        text,
        originalText: text,
        openAccess: true,
        canOpenFull: Boolean(key),
        identifiers: { gbifKey: key },
        citation: buildCitationMarkdown(title.slice(0, 60), url, [GBIF_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.count || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const key = String(id || '').trim();
    if (!/^\d+$/.test(key)) throw Object.assign(new Error('معرّف GBIF غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('GBIF_API_URL', 'https://api.gbif.org/v1');
    const cacheKey = `gbif:o:${key}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const [spRes, descRes] = await Promise.all([
      fetchJsonSafe(`${base}/species/${key}`, {}, { label: 'GBIF', signal }),
      fetchJsonSafe(`${base}/species/${key}/descriptions`, {}, { label: 'GBIF', signal }).catch(() => ({ data: {} })),
    ]);
    const r = spRes.data || {};
    const title = r.scientificName || r.canonicalName || `GBIF ${key}`;
    const taxonomy = [r.kingdom, r.phylum, r.class, r.order, r.family, r.genus, r.species].filter(Boolean).join(' > ');
    const descs = (descRes.data?.results || []).slice(0, 3).map((d) => stripHtmlAndXml(d.description || '')).filter(Boolean).join('\n\n');
    const baseText = `Scientific Name: ${title}\nRank: ${r.rank || ''}\nStatus: ${r.taxonomicStatus || ''}\nTaxonomy: ${taxonomy}`;
    const text = descs ? `${baseText}\n\n${descs}` : baseText;
    const record = {
      id: `gbif:${key}`,
      recordId: key,
      serverId: 'gbif',
      serverNameAr: 'GBIF',
      title,
      originalTitle: title,
      author: r.authorship || 'GBIF',
      year: '',
      venue: 'GBIF',
      lang: 'en',
      text,
      originalText: text,
      footnotes: '',
      metadata: { gbifKey: key },
      citation: buildCitationMarkdown(title.slice(0, 60), `https://www.gbif.org/species/${key}`, [GBIF_URL_RE]),
    };
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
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
  systemGuidance: 'لـ USGS: منشورات المسح الجيولوجي الأمريكي لعلوم الأرض والزلازل والمياه والمناخ.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('USGS_API_URL', 'https://pubs.er.usgs.gov/pubs-services/publication/');
    const maxRows = Math.min(Math.max(Number(limit) || 5, 1), 8);
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      page_size: String(maxRows),
    });
    const cacheKey = `usgs:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: 'USGS', signal });
    const rows = (Array.isArray(data?.records) ? data.records : []).slice(0, maxRows);
    const items = rows.map((r) => {
      const indexId = String(r.indexId || r.id || '').trim();
      const doi = String(r.doi || '').trim();
      const url = doi ? `https://doi.org/${doi}` : (/^[A-Za-z0-9._-]+$/.test(indexId) ? `https://pubs.usgs.gov/publication/${indexId}` : null);
      const title = stripHtmlAndXml(r.title || r.text || indexId);
      const abstract = stripHtmlAndXml(r.docAbstract || '');
      const year = String(r.publicationYear || '');
      const text = abstract || `${title}${year ? ` (${year})` : ''}.`;
      return {
        id: `usgs:${indexId}`,
        recordId: indexId,
        serverId: 'usgs',
        serverNameAr: 'USGS',
        title,
        originalTitle: title,
        author: 'U.S. Geological Survey',
        year,
        venue: r.publicationType?.text || 'USGS Publication',
        lang: 'en',
        layer: 'main',
        text: text.slice(0, 1400),
        originalText: text.slice(0, 1400),
        openAccess: true,
        canOpenFull: false,
        identifiers: { indexId, doi },
        citation: buildCitationMarkdown(`${title.slice(0, 55)}${year ? ` (${year})` : ''}`, url, [USGS_URL_RE, DOI_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.recordCount || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 5 * 60_000);
    return out;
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
