import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown, trimLabelAtBoundary } from '../core/citations.mjs';
import { fetchJsonSafe, fetchTextWithAllowedHosts, stripHtmlAndXml } from '../core/http-utils.mjs';
import { formatAuthors, makeEvidenceItem, withConnectorResilience } from './connector-kit.mjs';
import { cleanWorldBankPlainText } from './fulltext-kit.mjs';

const ERIC_URL_RE = /^https:\/\/eric\.ed\.gov\/\?id=(?:ED|EJ)\d+$/;
const WORLDBANK_URL_RE = /^https:\/\/documents\.worldbank\.org\/curated\/[a-z]{2}\/\d+\/?[A-Za-z0-9._-]*$/;
const MET_URL_RE = /^https:\/\/www\.metmuseum\.org\/art\/collection\/search\/\d+$/;

function isAllowedWorldBankTxtUrl(urlStr) {
  const override = (process.env.WORLDBANK_TXT_URL || '').trim().replace(/\/$/, '');
  if (override && String(urlStr || '').startsWith(`${override}/`)) return true;
  return /^https:\/\/documents\d?\.worldbank\.org\/curated\/[a-z]{2}\/\d+\/(?:text|txt)\/[^\s<>"]+\.txt$/i.test(String(urlStr || ''));
}

function upgradeWorldBankUrl(raw) {
  return String(raw || '').trim().replace(/^http:\/\/(documents\d?\.worldbank\.org\/)/i, 'https://$1');
}

function upgradeWorldBankTxtUrl(raw) {
  return upgradeWorldBankUrl(raw)
    .replace(/^(https:\/\/documents\d?\.worldbank\.org\/curated\/[a-z]{2}\/\d+)\/text\//i, '$1/txt/');
}

export const ericConnector = {
  id: 'eric',
  nameAr: 'ERIC (التربية والمناهج)',
  groupAr: 'التربية والاقتصاد والفنون',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (يعيد JSON بترويسة text/plain — ملخصات فقط)',
  allowedCitationPatterns: [ERIC_URL_RE],
  supportsOpen: false,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'لـ ERIC: قاعدة وزارة التعليم الأمريكية للأبحاث التربوية؛ استخدم مصطلحات إنجليزية مثل curriculum أو special education. تعيد ملخصات فقط.',
  async search({ query, limit = 5, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('ERIC_API_URL', 'https://api.ies.ed.gov/eric/');
    const parts = [String(query || '').trim()].filter(Boolean);
    if (filters?.author) parts.push(`author:"${String(filters.author).replace(/"/g, '').trim()}"`);
    if (filters?.work) parts.push(`title:"${String(filters.work).replace(/"/g, '').trim()}"`);
    const params = new URLSearchParams({
      search: parts.join(' '),
      rows: String(Math.min(Math.max(limit, 1), 8)),
      format: 'json',
    });
    return withConnectorResilience({
      id: 'eric',
      cache,
      cacheKey: `eric:s:${params.toString()}`,
      ttlMs: 10 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: 'ERIC', signal });
        const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
        const items = docs.map((d) => {
          const id = String(d.id || '').trim();
          const url = /^(?:ED|EJ)\d+$/.test(id) ? `https://eric.ed.gov/?id=${id}` : null;
          const title = stripHtmlAndXml(d.title || id);
          const desc = stripHtmlAndXml(d.description || '');
          return makeEvidenceItem({
            id: `eric:${id}`,
            recordId: id,
            serverId: 'eric',
            serverNameAr: 'ERIC',
            title,
            author: formatAuthors(d.author || []),
            year: String(d.publicationdateyear || ''),
            venue: stripHtmlAndXml(d.source || 'ERIC'),
            lang: 'en',
            text: (desc || title).slice(0, 1600),
            openAccess: Boolean(d.e_fulltextauth),
            canOpenFull: false,
            contentDepth: 'abstract_only',
            identifiers: { ericId: id },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 68)} (${id})`, url, [ERIC_URL_RE]),
          });
        });
        return { items, totalHits: Number(data?.response?.numFound || items.length) };
      },
    });
  },
};

export const worldbankConnector = {
  id: 'worldbank',
  nameAr: 'البنك الدولي (تقارير وأبحاث v3)',
  groupAr: 'التربية والاقتصاد والفنون',
  transport: 'rest',
  languages: ['en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — يتيح النص الكامل txt عند توفره',
  allowedCitationPatterns: [WORLDBANK_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author', 'work'],
  systemGuidance: 'للبنك الدولي: يغطي تقارير الاقتصاد والمالية والتنمية والتمويل الإسلامي والنقل؛ استخدم academic_open لجلب النص الكامل للتقرير عند توفره.',
  async search({ query, limit = 5, filters = {}, signal, cache }) {
    const base = resolveConnectorBaseUrl('WORLDBANK_API_URL', 'https://search.worldbank.org/api/v3/wds');
    const qParts = [String(query || '').trim(), String(filters?.work || '').trim(), String(filters?.author || '').trim()].filter(Boolean);
    const params = new URLSearchParams({
      format: 'json',
      qterm: qParts.join(' '),
      rows: String(Math.min(Math.max(limit, 1), 8)),
      fl: 'id,display_title,url,txturl,abstracts,docdt,docty,authors',
    });
    return withConnectorResilience({
      id: 'worldbank',
      cache,
      cacheKey: `wb:s:${params.toString()}`,
      ttlMs: 10 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: 'World Bank', signal });
        const docsObj = data?.documents && typeof data.documents === 'object' ? data.documents : {};
        const docs = Object.values(docsObj).filter((d) => d && d.id && d.display_title);
        const items = docs.map((d) => {
          const title = stripHtmlAndXml(d.display_title || '');
          const rawUrl = upgradeWorldBankUrl(d.url);
          const abstract = stripHtmlAndXml(d.abstracts?.['cdata!'] || d.abstract?.['cdata!'] || '');
          const authors = d.authors && typeof d.authors === 'object'
            ? formatAuthors(Object.values(d.authors).map((a) => a?.author))
            : '';
          const year = String(d.docdt || '').slice(0, 4);
          return makeEvidenceItem({
            id: `worldbank:${d.id}`,
            recordId: d.id,
            serverId: 'worldbank',
            serverNameAr: 'البنك الدولي',
            title,
            author: authors,
            year,
            venue: d.docty || 'World Bank Report',
            lang: 'en',
            text: (abstract || `${title}${d.docty ? ` — ${d.docty}` : ''}${year ? ` (${year})` : ''}.`).slice(0, 1600),
            openAccess: true,
            canOpenFull: Boolean(d.txturl || d.id),
            contentDepth: 'abstract_only',
            identifiers: { wbDocId: String(d.id) },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)}${year ? ` (${year})` : ''}`, rawUrl, [WORLDBANK_URL_RE]),
          });
        });
        return { items, totalHits: Number(data?.total || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const wbId = String(id || '').trim();
    if (!/^\d{4,16}$/.test(wbId)) {
      throw Object.assign(new Error('معرّف تقرير البنك الدولي غير صالح.'), { status: 400 });
    }
    const base = resolveConnectorBaseUrl('WORLDBANK_API_URL', 'https://search.worldbank.org/api/v3/wds');
    return withConnectorResilience({
      id: 'worldbank',
      cache,
      cacheKey: `wb:o:${wbId}`,
      ttlMs: 15 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        const params = new URLSearchParams({
          format: 'json',
          id: wbId,
          fl: 'id,display_title,url,txturl,abstracts,docdt,docty,authors',
        });
        const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: 'World Bank', signal });
        const docsObj = data?.documents && typeof data.documents === 'object' ? data.documents : {};
        const d = Object.values(docsObj).find((entry) => entry && String(entry.id) === wbId)
          || Object.values(docsObj).find((entry) => entry && entry.id && entry.display_title);
        if (!d) throw Object.assign(new Error('لم يُعثر على هذا التقرير في البنك الدولي.'), { status: 404 });

        const title = stripHtmlAndXml(d.display_title || wbId);
        const rawUrl = upgradeWorldBankUrl(d.url);
        const txtUrl = upgradeWorldBankTxtUrl(d.txturl);
        const abstract = stripHtmlAndXml(d.abstracts?.['cdata!'] || d.abstract?.['cdata!'] || '');
        const authors = d.authors && typeof d.authors === 'object'
          ? formatAuthors(Object.values(d.authors).map((a) => a?.author), 8)
          : '';
        const year = String(d.docdt || '').slice(0, 4);

        let fullText = '';
        if (txtUrl && isAllowedWorldBankTxtUrl(txtUrl)) {
          try {
            const { text: rawTxt } = await fetchTextWithAllowedHosts(txtUrl, isAllowedWorldBankTxtUrl, {}, {
              label: 'World Bank Fulltext',
              signal,
              timeoutMs: 14_000,
              maxBytes: 1_200_000,
            });
            fullText = cleanWorldBankPlainText(rawTxt, { maxChars: 12_000 });
          } catch (err) {
            if (signal?.aborted) throw err;
            // Re-throw explicit SSRF / host rejection; otherwise fall back gracefully to abstract
            if (err?.code === 'DISALLOWED_REDIRECT' || err?.code === 'DISALLOWED_HOST') {
              throw err;
            }
          }
        }

        const hasFullText = fullText.length >= 120;
        const bodyText = hasFullText
          ? fullText
          : (abstract || `${title}${d.docty ? ` — ${d.docty}` : ''}${year ? ` (${year})` : ''}.`);
        return {
          id: `worldbank:${d.id}`,
          recordId: String(d.id),
          serverId: 'worldbank',
          serverNameAr: 'البنك الدولي',
          title,
          originalTitle: title,
          author: authors,
          year,
          venue: d.docty || 'World Bank Report',
          lang: 'en',
          text: bodyText,
          originalText: bodyText,
          contentDepth: hasFullText ? 'full_text' : 'abstract_only',
          ...(hasFullText ? { fullTextSource: 'worldbank_txt' } : {}),
          footnotes: hasFullText
            ? 'نص التقرير الكامل مستخرج من ملف text الرسمي للبنك الدولي.'
            : 'ملخص فقط — لا يتوفر ملف نصي كامل قابل للفتح لهذا التقرير.',
          metadata: { wbDocId: String(d.id) },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 72)}${year ? ` (${year})` : ''}`, rawUrl, [WORLDBANK_URL_RE]),
        };
      },
    });
  },
};

export const metMuseumConnector = {
  id: 'met_museum',
  nameAr: 'متحف المتروبوليتان (v1.1)',
  groupAr: 'التربية والاقتصاد والفنون',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (/v1.1/search)',
  allowedCitationPatterns: [MET_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'author'],
  systemGuidance: 'لمتحف المتروبوليتان: يوثّق الأعمال الفنية والآثار والمخطوطات؛ أثبت رقم القطعة والفترة التاريخية والمادة الخام.',
  async search({ query, limit = 4, signal, cache }) {
    const base = resolveConnectorBaseUrl('MET_API_URL', 'https://collectionapi.metmuseum.org/public/collection');
    const maxItems = Math.min(Math.max(limit, 1), 4);
    return withConnectorResilience({
      id: 'met_museum',
      cache,
      cacheKey: `met:s:${String(query || '').trim()}:${maxItems}`,
      ttlMs: 15 * 60_000,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(
          `${base}/v1.1/search?q=${encodeURIComponent(String(query || '').trim())}&limit=${maxItems}`,
          {},
          { label: 'The Met Museum', signal }
        );
        const ids = (Array.isArray(data?.objectIDs) ? data.objectIDs : []).filter((x) => Number.isInteger(Number(x))).slice(0, maxItems);
        const objects = await Promise.all(ids.map((objId) =>
          fetchJsonSafe(`${base}/v1/objects/${objId}`, {}, { label: 'The Met Museum', signal, timeoutMs: 8_000 })
            .then((r) => r.data)
            .catch((err) => {
              if (signal?.aborted) throw err;
              if (err?.status === 404) return null;
              throw err;
            })
        ));
        const items = objects.filter(Boolean).map((o) => {
          const objId = String(o.objectID);
          const url = `https://www.metmuseum.org/art/collection/search/${objId}`;
          const title = o.title || `Met Object ${objId}`;
          const text = [
            o.department ? `Department: ${o.department}` : '',
            o.culture ? `Culture: ${o.culture}` : '',
            o.period ? `Period: ${o.period}` : '',
            o.objectDate ? `Date: ${o.objectDate}` : '',
            o.medium ? `Medium: ${o.medium}` : '',
            o.creditLine ? `Credit: ${o.creditLine}` : '',
          ].filter(Boolean).join('\n');
          return makeEvidenceItem({
            id: `met_museum:${objId}`,
            recordId: objId,
            serverId: 'met_museum',
            serverNameAr: 'المتروبوليتان',
            title,
            author: o.artistDisplayName || '',
            year: String(o.objectDate || ''),
            venue: o.department || 'The Met Collection',
            lang: 'en',
            text: text || title,
            openAccess: Boolean(o.isPublicDomain),
            canOpenFull: true,
            contentDepth: 'structured_record',
            identifiers: { objectID: objId },
            citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 68)} (Met #${objId})`, url, [MET_URL_RE]),
          });
        });
        return { items, totalHits: Number(data?.total || items.length) };
      },
    });
  },
  async open({ id, signal, cache }) {
    const objId = String(id || '').trim();
    if (!/^\d+$/.test(objId)) throw Object.assign(new Error('رقم القطعة المتحفية غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('MET_API_URL', 'https://collectionapi.metmuseum.org/public/collection');
    return withConnectorResilience({
      id: 'met_museum',
      cache,
      cacheKey: `met:o:${objId}`,
      ttlMs: 20 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        const { data: o } = await fetchJsonSafe(`${base}/v1/objects/${objId}`, {}, { label: 'The Met Museum', signal });
        const title = o.title || `Met Object ${objId}`;
        const text = [
          `Object ID: ${objId}`,
          o.objectName ? `Type: ${o.objectName}` : '',
          o.department ? `Department: ${o.department}` : '',
          o.culture ? `Culture: ${o.culture}` : '',
          o.period ? `Period: ${o.period}` : '',
          o.dynasty ? `Dynasty: ${o.dynasty}` : '',
          o.objectDate ? `Date: ${o.objectDate}` : '',
          o.medium ? `Medium: ${o.medium}` : '',
          o.dimensions ? `Dimensions: ${o.dimensions}` : '',
          o.creditLine ? `Credit Line: ${o.creditLine}` : '',
        ].filter(Boolean).join('\n');
        return {
          id: `met_museum:${objId}`,
          recordId: objId,
          serverId: 'met_museum',
          serverNameAr: 'المتروبوليتان',
          title,
          originalTitle: title,
          author: o.artistDisplayName || '',
          year: String(o.objectDate || ''),
          venue: 'The Metropolitan Museum of Art',
          lang: 'en',
          text,
          originalText: text,
          contentDepth: 'structured_record',
          footnotes: o.accessionNumber ? `Accession Number: ${o.accessionNumber}` : '',
          metadata: { objectID: objId },
          citation: buildCitationMarkdown(`${trimLabelAtBoundary(title, 68)} (Met #${objId})`, `https://www.metmuseum.org/art/collection/search/${objId}`, [MET_URL_RE]),
        };
      },
    });
  },
};

export const humanitiesSocialConnectors = [
  ericConnector,
  worldbankConnector,
  metMuseumConnector,
];
