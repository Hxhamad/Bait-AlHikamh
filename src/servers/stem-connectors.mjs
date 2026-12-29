import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown, trimLabelAtBoundary } from '../core/citations.mjs';
import {
  extractXmlBlocks,
  extractXmlTagText,
  fetchJsonSafe,
  fetchTextSafe,
  fetchTextWithAllowedHosts,
  stripHtmlAndXml,
  waitForUpstreamRetry,
} from '../core/http-utils.mjs';
import { DOI_RE, formatAuthors, makeEvidenceItem, normalizeDoi, withConnectorResilience } from './connector-kit.mjs';
import { extractArxivHtmlFullText, extractJatsFullText, isAllowedArxivHtmlUrl, resolveFullTextByDoi } from './fulltext-kit.mjs';

export const ARXIV_MIN_INTERVAL_MS = 3_000;
export const ARXIV_API_DEFAULT_URL = 'https://export.arxiv.org/api/query';

const ARXIV_ID_RE = /^(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/[0-9]{7})(?:v\d+)?$/;
const ARXIV_URL_RE = /^https:\/\/arxiv\.org\/abs\/(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/[0-9]{7})(?:v\d+)?$/;
const NVD_URL_RE = /^https:\/\/nvd\.nist\.gov\/vuln\/detail\/CVE-\d{4}-\d{4,}$/;
const OSTI_URL_RE = /^https:\/\/www\.osti\.gov\/biblio\/\d+$/;
const PUBCHEM_URL_RE = /^https:\/\/pubchem\.ncbi\.nlm\.nih\.gov\/compound\/\d+$/;
const GBIF_URL_RE = /^https:\/\/www\.gbif\.org\/species\/\d+$/;
const USGS_URL_RE = /^https:\/\/pubs\.usgs\.gov\/publication\/[A-Za-z0-9._-]+$/;

function isAllowedUsgsXmlUrl(urlStr) {
  const candidate = String(urlStr || '').trim();
  if (!candidate) return false;
  const override = (process.env.USGS_XML_URL || '').trim().replace(/\/$/, '');
  if (override && candidate.startsWith(`${override}/`)) return true;
  try {
    const u = new URL(candidate);
    return u.protocol === 'https:'
      && !u.username
      && !u.password
      && u.hostname.toLowerCase() === 'pubs.usgs.gov'
      && /\.xml$/i.test(u.pathname);
  } catch {
    return false;
  }
}

function findUsgsPublicationXmlUrl(links) {
  if (!Array.isArray(links)) return '';
  for (const link of links) {
    const rawUrl = String(link?.url || '').trim().replace(/^http:\/\/pubs\.usgs\.gov\//i, 'https://pubs.usgs.gov/');
    const typeText = String(link?.type?.text || '').trim();
    if (isAllowedUsgsXmlUrl(rawUrl) && (/xml/i.test(typeText) || /\.xml$/i.test(rawUrl))) {
      return rawUrl;
    }
  }
  return '';
}

const ARXIV_STOPWORDS = new Set([
  'a', 'i', 'in', 'of', 'for', 'the', 'and', 'or', 'andnot', 'not', 'with', 'on', 'to',
  'by', 'from', 'at', 'is', 'are', 'as', 'about', 'into', 'via', 'using',
]);

function buildArxivSearchExpr(query, { operator = 'AND' } = {}) {
  let raw = String(query || '');
  const clauses = [];
  raw = raw.replace(/"([^"]{2,80})"/g, (_m, inner) => {
    const cleanInner = inner.replace(/[()[\]{}^~*?:\\/+!]/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanInner) clauses.push(`all:"${cleanInner}"`);
    return ' ';
  });
  // Preserve classic CS/math notation tokens before stripping operator punctuation
  raw = raw.replace(/\bC\+\+/gi, ' __TOK_CPP__ ').replace(/\bC#/gi, ' __TOK_CSHARP__ ').replace(/\bA\*/g, ' __TOK_ASTAR__ ');
  const tokens = raw
    .replace(/[()[\]{}"'^~*?:\\/+!]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, '').trim())
    .filter((w) => {
      if (!w) return false;
      if (w.startsWith('__TOK_')) return true;
      if (ARXIV_STOPWORDS.has(w.toLowerCase())) return false;
      return w.length >= 2 || /^[A-Za-z0-9]$/.test(w);
    })
    .slice(0, 8);
  const toClause = (w) => {
    if (w === '__TOK_CPP__') return 'all:"C++"';
    if (w === '__TOK_CSHARP__') return 'all:"C#"';
    if (w === '__TOK_ASTAR__') return 'all:"A*"';
    return w.includes('-') ? `all:"${w}"` : `all:${w}`;
  };
  for (const w of tokens) clauses.push(toClause(w));
  if (!clauses.length) return '';
  if (clauses.length === 1) return clauses[0];
  return `(${clauses.join(` ${operator} `)})`;
}

function parseArxivFeed(xml) {
  return extractXmlBlocks(xml, 'entry')
    .filter((entry) => !/arxiv\.org\/api\/errors/i.test(extractXmlTagText(entry, 'id')))
    .map((entry) => {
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
      canOpenFull: Boolean(ARXIV_ID_RE.test(canonicalId)),
      contentDepth: 'abstract_only',
      identifiers: { arxivId: canonicalId },
      citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)} (arXiv:${canonicalId})`, url, [ARXIV_URL_RE]),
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
  rateLimitNote: 'مجاني بلا مفتاح — مسودات علمية أولية مع النص الكامل HTML عند توفره',
  allowedCitationPatterns: [ARXIV_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ arXiv: مسودات بحثية أولية (Preprints) وليست بالضرورة محكّمة؛ استخدم academic_open لجلب النص الكامل HTML عند توفره واذكر معرّف arXiv.',
  async search({ query, limit = 5, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('ARXIV_API_URL', ARXIV_API_DEFAULT_URL);
    const queryExpr = buildArxivSearchExpr(query);
    if (!queryExpr) return { items: [], totalHits: 0, cached: false, latencyMs: 0 };
    const catExpr = filters.arxivCategory ? ` AND (${filters.arxivCategory})` : '';
    const maxResults = String(Math.min(Math.max(limit, 1), 8));
    const params = new URLSearchParams({
      search_query: `${queryExpr}${catExpr}`,
      start: '0',
      max_results: maxResults,
      sortBy: 'relevance',
      sortOrder: 'descending',
    });
    return withConnectorResilience({
      id: 'arxiv',
      cache,
      cacheKey: `arxiv:s:${params.toString()}`,
      ttlMs: 10 * 60_000,
      minIntervalMs: ARXIV_MIN_INTERVAL_MS,
      signal,
      fetcher: async (upstreamSignal) => {
        const effSignal = upstreamSignal || signal;
        let { text } = await fetchTextSafe(`${base}?${params.toString()}`, {}, { label: 'arXiv', signal: effSignal, timeoutMs: 18_000 });
        let items = parseArxivFeed(text);
        if (items.length === 0 && queryExpr.includes(' AND ')) {
          const orExpr = buildArxivSearchExpr(query, { operator: 'OR' });
          if (orExpr && orExpr !== queryExpr) {
            await waitForUpstreamRetry(ARXIV_MIN_INTERVAL_MS, effSignal);
            const orParams = new URLSearchParams(params);
            orParams.set('search_query', `${orExpr}${catExpr}`);
            ({ text } = await fetchTextSafe(`${base}?${orParams.toString()}`, {}, { label: 'arXiv', signal: effSignal, timeoutMs: 18_000 }));
            items = parseArxivFeed(text);
          }
        }
        const totalMatch = extractXmlTagText(text, 'opensearch:totalResults');
        const totalHits = /^\d+$/.test(totalMatch) ? Number(totalMatch) : items.length;
        return { items, totalHits };
      },
    });
  },
  async open({ id, signal, cache }) {
    const arxivId = String(id || '').trim();
    if (!ARXIV_ID_RE.test(arxivId)) {
      throw Object.assign(new Error('معرّف arXiv غير صالح.'), { status: 400 });
    }
    const apiBase = resolveConnectorBaseUrl('ARXIV_API_URL', ARXIV_API_DEFAULT_URL);
    const htmlBase = resolveConnectorBaseUrl('ARXIV_HTML_URL', 'https://arxiv.org/html');
    return withConnectorResilience({
      id: 'arxiv',
      cache,
      cacheKey: `arxiv:o:${arxivId}`,
      ttlMs: 15 * 60_000,
      minIntervalMs: ARXIV_MIN_INTERVAL_MS,
      asRecord: true,
      signal,
      fetcher: async () => {
        const encodedId = encodeURIComponent(arxivId).replace(/%2F/gi, '/');
        const [metaResult, htmlResult] = await Promise.all([
          fetchTextSafe(`${apiBase}?id_list=${encodeURIComponent(arxivId)}`, {}, { label: 'arXiv', signal, timeoutMs: 14_000 })
            .then((r) => parseArxivFeed(r.text)[0] || null)
            .catch(() => null),
          fetchTextWithAllowedHosts(`${htmlBase}/${encodedId}`, isAllowedArxivHtmlUrl, {}, {
            label: 'arXiv HTML',
            signal,
            timeoutMs: 14_000,
            maxBytes: 1_800_000,
          }).catch(() => null),
        ]);
        if (signal?.aborted) throw signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' });
        const htmlText = htmlResult?.text ? extractArxivHtmlFullText(htmlResult.text, { maxChars: 12_000 }) : '';
        if (!metaResult && !htmlText) {
          throw Object.assign(new Error('لم يُعثر على هذه الورقة في arXiv.'), { status: 404 });
        }
        let fullText = htmlText.length >= 500 ? htmlText : '';
        let fullTextSource = fullText ? 'arxiv_html' : '';
        if (!fullText) {
          const baseArxivId = arxivId.replace(/v\d+$/i, '');
          if (/^\d{4}\.\d{4,5}$/.test(baseArxivId)) {
            const resolved = await resolveFullTextByDoi(`10.48550/arXiv.${baseArxivId}`, { cache, signal, skipArxivHtml: true }).catch((err) => {
              if (signal?.aborted) throw err;
              return { found: false };
            });
            if (resolved?.found) {
              fullText = resolved.text;
              fullTextSource = resolved.fullTextSource;
            }
          }
        }
        const hasFull = Boolean(fullText);
        const bodyText = hasFull ? fullText : (metaResult?.text || 'لا يتوفر نص HTML لهذه الورقة على arXiv.');
        const title = metaResult?.title || `arXiv:${arxivId}`;
        const url = `https://arxiv.org/abs/${arxivId}`;
        const noteText = hasFull
          ? (fullTextSource === 'arxiv_html'
            ? 'نص كامل مستخرج من نسخة arXiv HTML الرسمية (مسودة علمية Preprint — تحقّق من حالة التحكيم).'
            : `نص كامل مفتوح الوصول مسترجع عبر احتياط DOI (${fullTextSource}) لورقة arXiv (مسودة علمية Preprint — تحقّق من حالة التحكيم).`)
          : 'ملخص فقط — لا تتوفر نسخة HTML رسمية أو نص كامل مفتوح لهذه الورقة.';
        return {
          id: `arxiv:${arxivId}`,
          recordId: arxivId,
          serverId: 'arxiv',
          serverNameAr: 'arXiv',
          title,
          originalTitle: title,
          author: metaResult?.author || '',
          year: metaResult?.year || '',
          venue: 'arXiv (Preprint)',
          lang: 'en',
          text: bodyText,
          originalText: bodyText,
          contentDepth: hasFull ? 'full_text' : 'abstract_only',
          ...(hasFull ? { fullTextSource } : {}),
          footnotes: noteText,
          metadata: { arxivId },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)} (arXiv:${arxivId})`, url, [ARXIV_URL_RE]),
        };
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
  async search({ query, limit = 5, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('NVD_API_URL', 'https://services.nvd.nist.gov/rest/json/cves/2.0');
    const apiKey = (process.env.NVD_API_KEY || '').trim();
    const maxRows = Math.min(Math.max(limit, 1), 8);
    const cleanQuery = String(query || '').trim();
    const isExactCve = /CVE-\d{4}-\d{4,}/i.test(cleanQuery);
    const fetchSize = isExactCve ? Math.max(maxRows, 10) : Math.min(Math.max(maxRows * 5, 50), 100);
    const params = new URLSearchParams({
      keywordSearch: cleanQuery,
      resultsPerPage: String(fetchSize),
    });
    if (filters?.cvssV3Severity && /^(?:LOW|MEDIUM|HIGH|CRITICAL)$/i.test(String(filters.cvssV3Severity))) {
      params.set('cvssV3Severity', String(filters.cvssV3Severity).toUpperCase());
    }
    return withConnectorResilience({
      id: 'nvd',
      cache,
      cacheKey: `nvd:s:${params.toString()}:${maxRows}`,
      ttlMs: 10 * 60_000,
      minIntervalMs: 600,
      signal,
      fetcher: async (upstreamSignal) => {
        const effectiveSignal = upstreamSignal || signal;
        const headers = apiKey ? { apiKey } : {};
        let { data } = await fetchJsonSafe(`${base}?${params.toString()}`, { headers }, {
          label: 'NIST NVD',
          secretToRedact: apiKey,
          signal: effectiveSignal,
        });
        let rawVulns = Array.isArray(data?.vulnerabilities) ? data.vulnerabilities : [];
        const totalResults = Number(data?.totalResults || rawVulns.length);
        // NVD returns CVEs oldest-first; merge page-1 sample with trailing recent window so critical classic CVEs stay visible
        if (!isExactCve && totalResults > rawVulns.length && !effectiveSignal?.aborted) {
          const tailParams = new URLSearchParams(params);
          tailParams.set('startIndex', String(Math.max(0, totalResults - fetchSize)));
          try {
            const tail = await fetchJsonSafe(`${base}?${tailParams.toString()}`, { headers }, {
              label: 'NIST NVD',
              secretToRedact: apiKey,
              signal: effectiveSignal,
            });
            const tailVulns = Array.isArray(tail?.data?.vulnerabilities) ? tail.data.vulnerabilities : [];
            if (tailVulns.length) {
              const seenIds = new Set();
              const merged = [];
              for (const entry of [...tailVulns, ...rawVulns]) {
                const cid = String(entry?.cve?.id || '');
                if (!cid || seenIds.has(cid)) continue;
                seenIds.add(cid);
                merged.push(entry);
              }
              rawVulns = merged;
            }
          } catch (err) {
            if (effectiveSignal?.aborted) throw err;
          }
        }
        const sevRank = (v) => {
          const s = String(resolveCvssMetric(v?.cve?.metrics)?.severity || '').toUpperCase();
          return s === 'CRITICAL' ? 4 : s === 'HIGH' ? 3 : s === 'MEDIUM' ? 2 : s === 'LOW' ? 1 : 0;
        };
        const vulns = rawVulns
          .sort((a, b) => (
            String(b?.cve?.published || '').localeCompare(String(a?.cve?.published || ''))
            || (sevRank(b) - sevRank(a))
          ))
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
            contentDepth: 'structured_record',
            identifiers: { cveId, cvss: metric?.score ?? null, severity: metric?.severity || '' },
            citation: buildCitationMarkdown(cveId, url, [NVD_URL_RE]),
          });
        });
        return { items, totalHits: Number(data?.totalResults || items.length) };
      },
    });
  },
};

function doiFullTextNote(resolved) {
  if (resolved?.found) {
    if (resolved.fullTextSource === 'usgs_bits_xml') return 'نص كامل مفتوح الوصول مستخرج من ملف XML الرسمي (BITS) لمنشور المسح الجيولوجي الأمريكي USGS.';
    if (resolved.fullTextSource === 'arxiv_html') return 'نص كامل مفتوح الوصول مسترجع من نسخة arXiv HTML الرسمية بالاعتماد على معرّف DOI.';
    if (resolved.fullTextSource === 'pmc_jats') return 'نص كامل مفتوح الوصول مسترجع عبر NCBI PMC بالاعتماد على معرّف DOI.';
    if (resolved.fullTextSource === 'openalex_tei') return 'نص كامل مفتوح الوصول مسترجع عبر OpenAlex TEI XML بالاعتماد على معرّف DOI.';
    if (resolved.fullTextSource === 'core_fulltext') return 'نص كامل مفتوح الوصول مسترجع عبر CORE بالاعتماد على معرّف DOI.';
    return 'نص كامل مفتوح الوصول مسترجع عبر معرّف DOI.';
  }
  return 'ملخص فقط — لم يُعثر على نص كامل مفتوح قابل للتحليل عبر DOI.';
}

export const ostiConnector = {
  id: 'osti',
  nameAr: 'OSTI.GOV (الطاقة والهندسة)',
  groupAr: 'العلوم والهندسة والطاقة والأرض',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — تقارير وزارة الطاقة الأمريكية مع حلّ DOI عند توفره',
  allowedCitationPatterns: [OSTI_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ OSTI.GOV: تقارير وزارة الطاقة الأمريكية في الطاقة والبترول والهندسة والفيزياء. استخدم academic_open عند توفر DOI.',
  async search({ query, limit = 5, filters = {}, signal, cache }) {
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
            canOpenFull: Boolean(doi),
            contentDepth: 'abstract_only',
            identifiers: { ostiId, doi },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)}${year ? ` (${year})` : ''}`, url, [OSTI_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: items.length };
      },
    });
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw Object.assign(new Error('معرّف سجل OSTI غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('OSTI_API_URL', 'https://www.osti.gov/api/v1/records');
    const directDoi = cleanId.toLowerCase().startsWith('doi:')
      ? normalizeDoi(cleanId.slice(4))
      : (cleanId.startsWith('10.') ? normalizeDoi(cleanId) : '');
    return withConnectorResilience({
      id: 'osti',
      cache,
      cacheKey: `osti:o:${cleanId}`,
      ttlMs: 10 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        let r = null;
        if (!directDoi) {
          if (!/^\d+$/.test(cleanId)) throw Object.assign(new Error('معرّف OSTI غير صالح.'), { status: 400 });
          const { data } = await fetchJsonSafe(`${base}/${encodeURIComponent(cleanId)}`, {
            headers: { Accept: 'application/json' },
          }, { label: 'OSTI.GOV', signal });
          r = Array.isArray(data) ? data[0] : data;
          if (!r) throw Object.assign(new Error('لم يُعثر على سجل OSTI.'), { status: 404 });
        }
        const ostiId = String(r?.osti_id || (directDoi ? '' : cleanId)).trim();
        const doi = directDoi || normalizeDoi(r?.doi);
        const url = doi ? `https://doi.org/${doi}` : (/^\d+$/.test(ostiId) ? `https://www.osti.gov/biblio/${ostiId}` : null);
        const title = stripHtmlAndXml(r?.title || directDoi || cleanId);
        const desc = stripHtmlAndXml(r?.description || '');
        const year = String(r?.publication_date || r?.entry_date || '').slice(0, 4);
        const resolved = doi ? await resolveFullTextByDoi(doi, { cache, signal }) : { found: false };
        const bodyText = resolved?.found ? resolved.text : (desc || `${title}${year ? ` (${year})` : ''}.`);
        return {
          id: `osti:${ostiId || cleanId}`,
          recordId: cleanId,
          serverId: 'osti',
          serverNameAr: 'OSTI.GOV',
          title,
          originalTitle: title,
          author: formatAuthors(r?.authors || [], 8),
          year,
          venue: r?.product_type || 'OSTI.GOV',
          lang: 'en',
          text: bodyText,
          originalText: bodyText,
          contentDepth: resolved?.found ? 'full_text' : 'abstract_only',
          ...(resolved?.found ? { fullTextSource: resolved.fullTextSource } : {}),
          footnotes: doiFullTextNote(resolved),
          metadata: { ostiId, doi },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)}${year ? ` (${year})` : ''}`, url, [OSTI_URL_RE, DOI_RE]),
        };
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
  supportsOpen: true,
  supportedFilters: ['difficulty'],
  systemGuidance: 'لـ PubChem: مرّر اسم المركّب الكيميائي بالإنجليزية (مثل aspirin أو caffeine) وأثبت الصيغة الجزيئية وCID ورموز GHS للسمية عند فتح السجل.',
  async search({ query, signal, cache }) {
    const base = resolveConnectorBaseUrl('PUBCHEM_API_URL', 'https://pubchem.ncbi.nlm.nih.gov/rest/pug');
    const name = String(query || '')
      .replace(/[/\\?#]/g, ' ')
      .replace(/[؟?!.,،؛:]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!name || /^\.+$/.test(name) || /[\u0600-\u06FF]/.test(name)) {
      return { items: [], totalHits: 0, cached: false, latencyMs: 0 };
    }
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
            canOpenFull: Boolean(/^\d+$/.test(cid)),
            contentDepth: 'structured_record',
            identifiers: { cid, formula: p.MolecularFormula || '' },
            citation: buildCitationMarkdown(`${title} (CID:${cid})`, url, [PUBCHEM_URL_RE]),
          });
        });
        return { items, totalHits: items.length };
      },
    });
  },
  async open({ id, signal, cache }) {
    const cid = String(id || '').trim();
    if (!/^\d{1,12}$/.test(cid)) {
      throw Object.assign(new Error('معرّف المركّب CID غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('PUBCHEM_API_URL', 'https://pubchem.ncbi.nlm.nih.gov/rest/pug');
    const viewBase = base.replace(/\/pug\/?$/i, '/pug_view');
    return withConnectorResilience({
      id: 'pubchem',
      cache,
      cacheKey: `pubchem:o:${cid}`,
      ttlMs: 20 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        const [{ data: propData }, ghsData] = await Promise.all([
          fetchJsonSafe(`${base}/compound/cid/${cid}/property/Title,MolecularFormula,MolecularWeight,IUPACName,ConnectivitySMILES/JSON`, {}, { label: 'PubChem', signal }),
          fetchJsonSafe(`${viewBase}/data/compound/${cid}/JSON?heading=GHS+Classification`, {}, { label: 'PubChem GHS', signal })
            .then((r) => r.data)
            .catch(() => null),
        ]);
        const p = propData?.PropertyTable?.Properties?.[0];
        if (!p) throw Object.assign(new Error('لم يُعثر على المركّب في PubChem.'), { status: 404 });
        const ghsStrings = [];
        const walkInfo = (node) => {
          if (!node || ghsStrings.length >= 12) return;
          if (Array.isArray(node.Information)) {
            for (const info of node.Information) {
              const vals = info?.Value?.StringWithMarkup || [];
              for (const v of vals) {
                const s = String(v?.String || '').trim();
                if (s && ghsStrings.length < 12) ghsStrings.push(s);
              }
            }
          }
          if (Array.isArray(node.Section)) {
            for (const sub of node.Section) walkInfo(sub);
          }
        };
        walkInfo(ghsData?.Record);
        const title = p.Title || `CID:${cid}`;
        const text = [
          `CID: ${cid}`,
          p.MolecularFormula ? `Molecular Formula: ${p.MolecularFormula}` : '',
          p.MolecularWeight ? `Molecular Weight: ${p.MolecularWeight} g/mol` : '',
          p.IUPACName ? `IUPAC Name: ${p.IUPACName}` : '',
          p.ConnectivitySMILES ? `SMILES: ${p.ConnectivitySMILES}` : '',
          ghsStrings.length ? `\nGHS Hazard & Safety:\n${[...new Set(ghsStrings)].map((s) => `- ${s}`).join('\n')}` : '',
        ].filter(Boolean).join('\n');
        const url = `https://pubchem.ncbi.nlm.nih.gov/compound/${cid}`;
        return {
          id: `pubchem:${cid}`,
          recordId: cid,
          serverId: 'pubchem',
          serverNameAr: 'PubChem',
          title,
          originalTitle: title,
          author: 'NCBI PubChem',
          year: '',
          venue: 'PubChem PUG REST / View',
          lang: 'en',
          text,
          originalText: text,
          contentDepth: 'structured_record',
          footnotes: ghsStrings.length ? 'يتضمن بيانات التصنيف والسلامة الكيميائية (GHS).' : 'بيانات بنيوية وفيزيائية رسمية من PubChem.',
          metadata: { cid, formula: p.MolecularFormula || '' },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)} (CID:${cid})`, url, [PUBCHEM_URL_RE]),
        };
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
  async search({ query, limit = 5, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('GBIF_API_URL', 'https://api.gbif.org/v1');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      status: 'ACCEPTED',
      limit: String(Math.min(Math.max(limit, 1), 8)),
    });
    return withConnectorResilience({
      id: 'gbif',
      cache,
      cacheKey: `gbif:s:${params.toString()}`,
      ttlMs: 10 * 60_000,
      signal,
      fetcher: async () => {
        let { data } = await fetchJsonSafe(`${base}/species/search?${params.toString()}`, {}, { label: 'GBIF', signal });
        let rows = Array.isArray(data?.results) ? data.results : [];
        if (rows.length === 0) {
          const fallbackParams = new URLSearchParams({
            q: String(query || '').trim(),
            limit: String(Math.min(Math.max(limit, 1), 8)),
          });
          ({ data } = await fetchJsonSafe(`${base}/species/search?${fallbackParams.toString()}`, {}, { label: 'GBIF', signal }));
          rows = Array.isArray(data?.results) ? data.results : [];
        }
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
            contentDepth: 'structured_record',
            identifiers: { gbifKey: key },
            citation: buildCitationMarkdown(trimLabelAtBoundary(title, 76), url, [GBIF_URL_RE]),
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
  rateLimitNote: 'مجاني بلا مفتاح — منشورات المسح الجيولوجي مع حلّ DOI عند توفره',
  allowedCitationPatterns: [USGS_URL_RE, DOI_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty'],
  systemGuidance: 'لـ USGS: منشورات المسح الجيولوجي الأمريكي لعلوم الأرض والزلازل والمياه والمناخ. استخدم academic_open عند توفر DOI.',
  async search({ query, limit = 5, filters = {}, signal, cache }) {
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
          const xmlUrl = findUsgsPublicationXmlUrl(r.links);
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
            canOpenFull: Boolean(doi || xmlUrl),
            contentDepth: 'abstract_only',
            identifiers: { indexId, doi, ...(xmlUrl ? { xmlUrl } : {}) },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)}${year ? ` (${year})` : ''}`, url, [USGS_URL_RE, DOI_RE]),
          });
        });
        return { items, totalHits: Number(data?.recordCount || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw Object.assign(new Error('معرّف منشور USGS غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('USGS_API_URL', 'https://pubs.usgs.gov/pubs-services/publication/');
    const directDoi = cleanId.toLowerCase().startsWith('doi:')
      ? normalizeDoi(cleanId.slice(4))
      : (cleanId.startsWith('10.') ? normalizeDoi(cleanId) : '');
    return withConnectorResilience({
      id: 'usgs',
      cache,
      cacheKey: `usgs:o:${cleanId}`,
      ttlMs: 10 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        let r = null;
        if (!directDoi) {
          if (!/^[A-Za-z0-9._-]{2,80}$/.test(cleanId)) {
            throw Object.assign(new Error('معرّف منشور USGS غير صالح.'), { status: 400 });
          }
          const singleUrl = `${base.replace(/\/$/, '')}/${encodeURIComponent(cleanId)}`;
          const { data } = await fetchJsonSafe(singleUrl, {}, { label: 'USGS', signal }).catch((err) => {
            if (signal?.aborted) throw err;
            if (err?.status === 404) return { data: null };
            throw err;
          });
          r = data?.records?.[0] || data || null;
          if (!r || (!r.title && !r.indexId && !r.id)) {
            throw Object.assign(new Error('لم يُعثر على منشور USGS.'), { status: 404 });
          }
        }
        const indexId = String(r?.indexId || r?.id || (directDoi ? '' : cleanId)).trim();
        const doi = directDoi || normalizeDoi(r?.doi);
        const xmlUrl = findUsgsPublicationXmlUrl(r?.links);
        const url = doi ? `https://doi.org/${doi}` : (/^[A-Za-z0-9._-]+$/.test(indexId) ? `https://pubs.usgs.gov/publication/${indexId}` : null);
        const title = stripHtmlAndXml(r?.title || r?.text || directDoi || cleanId);
        const abstract = stripHtmlAndXml(r?.docAbstract || '');
        const year = String(r?.publicationYear || '');
        let resolved = { found: false };
        if (xmlUrl) {
          try {
            const { text: xml } = await fetchTextWithAllowedHosts(
              xmlUrl,
              isAllowedUsgsXmlUrl,
              {},
              { label: 'USGS XML', signal, timeoutMs: 14_000, maxBytes: 1_800_000 }
            );
            const parsed = extractJatsFullText(xml, { maxChars: 12_000 });
            if (parsed.text && parsed.text.length >= 200) {
              resolved = { found: true, text: parsed.text, fullTextSource: 'usgs_bits_xml' };
            }
          } catch (err) {
            if (signal?.aborted) throw err;
            if (err?.code === 'DISALLOWED_REDIRECT' || err?.code === 'DISALLOWED_HOST') throw err;
          }
        }
        if (!resolved.found && doi) {
          resolved = await resolveFullTextByDoi(doi, { cache, signal });
        }
        const bodyText = resolved?.found ? resolved.text : (abstract || `${title}${year ? ` (${year})` : ''}.`);
        return {
          id: `usgs:${indexId || cleanId}`,
          recordId: cleanId,
          serverId: 'usgs',
          serverNameAr: 'USGS',
          title,
          originalTitle: title,
          author: 'U.S. Geological Survey',
          year,
          venue: r?.publicationType?.text || 'USGS Publication',
          lang: 'en',
          text: bodyText,
          originalText: bodyText,
          contentDepth: resolved?.found ? 'full_text' : 'abstract_only',
          ...(resolved?.found ? { fullTextSource: resolved.fullTextSource } : {}),
          footnotes: doiFullTextNote(resolved),
          metadata: { indexId, doi, ...(xmlUrl ? { xmlUrl } : {}) },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)}${year ? ` (${year})` : ''}`, url, [USGS_URL_RE, DOI_RE]),
        };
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
