import { resolveConnectorBaseUrl } from '../core/config.mjs';
import { buildCitationMarkdown } from '../core/citations.mjs';
import { fetchJsonSafe, stripHtmlAndXml } from '../core/http-utils.mjs';

const ERIC_URL_RE = /^https:\/\/eric\.ed\.gov\/\?id=(?:ED|EJ)\d+$/;
const WORLDBANK_URL_RE = /^https:\/\/documents\.worldbank\.org\/curated\/[a-z]{2}\/\d+\/?[A-Za-z0-9._-]*$/;
const MET_URL_RE = /^https:\/\/www\.metmuseum\.org\/art\/collection\/search\/\d+$/;
const ARTIC_URL_RE = /^https:\/\/www\.artic\.edu\/artworks\/\d+$/;
const COURTLISTENER_URL_RE = /^https:\/\/www\.courtlistener\.com\/opinion\/\d+\/?$/;

export const ericConnector = {
  id: 'eric',
  nameAr: 'ERIC (التربية والمناهج)',
  groupAr: 'التربية والاقتصاد والفنون والقانون',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (يعيد JSON بترويسة text/plain)',
  allowedCitationPatterns: [ERIC_URL_RE],
  supportsOpen: true,
  systemGuidance: 'لـ ERIC: قاعدة وزارة التعليم الأمريكية للأبحاث التربوية؛ استخدم مصطلحات إنجليزية مثل curriculum أو special education.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('ERIC_API_URL', 'https://api.ies.ed.gov/eric/');
    const params = new URLSearchParams({
      search: String(query || '').trim(),
      rows: String(Math.min(Math.max(limit, 1), 8)),
      format: 'json',
    });
    const cacheKey = `eric:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    // ERIC returns JSON with Content-Type: text/plain; fetchJsonSafe parses text directly
    const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: 'ERIC', signal });
    const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
    const items = docs.map((d) => {
      const id = String(d.id || '').trim();
      const url = /^(?:ED|EJ)\d+$/.test(id) ? `https://eric.ed.gov/?id=${id}` : null;
      const title = stripHtmlAndXml(d.title || id);
      const desc = stripHtmlAndXml(d.description || '');
      const authors = Array.isArray(d.author) ? d.author.slice(0, 4).join(', ') : '';
      const year = String(d.publicationdateyear || '');
      return {
        id: `eric:${id}`,
        recordId: id,
        serverId: 'eric',
        serverNameAr: 'ERIC',
        title,
        originalTitle: title,
        author: authors,
        year,
        venue: stripHtmlAndXml(d.source || 'ERIC'),
        lang: 'en',
        layer: 'main',
        text: (desc || title).slice(0, 1600),
        originalText: (desc || title).slice(0, 1600),
        openAccess: Boolean(d.e_fulltextauth),
        canOpenFull: Boolean(id),
        identifiers: { ericId: id },
        citation: buildCitationMarkdown(`${title.slice(0, 50)} (${id})`, url, [ERIC_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.response?.numFound || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const ericId = String(id || '').trim().toUpperCase();
    if (!/^(?:ED|EJ)\d+$/.test(ericId)) throw Object.assign(new Error('معرّف ERIC غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('ERIC_API_URL', 'https://api.ies.ed.gov/eric/');
    const cacheKey = `eric:o:${ericId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}?search=id:${ericId}&format=json`, {}, { label: 'ERIC', signal });
    const d = data?.response?.docs?.[0];
    if (!d) throw Object.assign(new Error('لم يُعثر على سجل ERIC.'), { status: 404 });
    const title = stripHtmlAndXml(d.title || ericId);
    const desc = stripHtmlAndXml(d.description || 'لا يوجد ملخص مسجّل.');
    const record = {
      id: `eric:${ericId}`,
      recordId: ericId,
      serverId: 'eric',
      serverNameAr: 'ERIC',
      title,
      originalTitle: title,
      author: Array.isArray(d.author) ? d.author.slice(0, 8).join(', ') : '',
      year: String(d.publicationdateyear || ''),
      venue: stripHtmlAndXml(d.source || 'ERIC'),
      lang: 'en',
      text: desc,
      originalText: desc,
      footnotes: Array.isArray(d.subject) ? `الموضوعات: ${d.subject.slice(0, 10).join('، ')}` : '',
      metadata: { ericId },
      citation: buildCitationMarkdown(`${title.slice(0, 50)} (${ericId})`, `https://eric.ed.gov/?id=${ericId}`, [ERIC_URL_RE]),
    };
    cache?.set(cacheKey, record, 15 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const worldbankConnector = {
  id: 'worldbank',
  nameAr: 'البنك الدولي (تقارير وأبحاث v3)',
  groupAr: 'التربية والاقتصاد والفنون والقانون',
  transport: 'rest',
  languages: ['en', 'multi'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (World Bank Documents & Reports v3)',
  allowedCitationPatterns: [WORLDBANK_URL_RE],
  supportsOpen: false,
  systemGuidance: 'للبنك الدولي: يغطي تقارير الاقتصاد والمالية والتنمية والتمويل الإسلامي والنقل؛ أثبت سنة التقرير والبلد حرفيًا.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('WORLDBANK_API_URL', 'https://search.worldbank.org/api/v3/wds');
    const params = new URLSearchParams({
      format: 'json',
      qterm: String(query || '').trim(),
      rows: String(Math.min(Math.max(limit, 1), 8)),
    });
    const cacheKey = `wb:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}?${params.toString()}`, {}, { label: 'World Bank', signal });
    const docsObj = data?.documents && typeof data.documents === 'object' ? data.documents : {};
    const docs = Object.values(docsObj).filter((d) => d && d.id && d.display_title);
    const items = docs.map((d) => {
      const title = stripHtmlAndXml(d.display_title || '');
      // Normalize http:// -> https:// strictly on documents.worldbank.org
      const rawUrl = String(d.url || '').trim().replace(/^http:\/\/documents\.worldbank\.org\//, 'https://documents.worldbank.org/');
      const abstract = stripHtmlAndXml(d.abstracts?.['cdata!'] || d.abstract?.['cdata!'] || '');
      const authors = d.authors && typeof d.authors === 'object'
        ? Object.values(d.authors).map((a) => a?.author).filter(Boolean).slice(0, 4).join(', ')
        : '';
      const year = String(d.docdt || '').slice(0, 4);
      const text = abstract || `${title}${d.docty ? ` — ${d.docty}` : ''}${year ? ` (${year})` : ''}.`;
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
        layer: 'main',
        text: text.slice(0, 1600),
        originalText: text.slice(0, 1600),
        openAccess: true,
        canOpenFull: false,
        identifiers: { wbDocId: String(d.id) },
        citation: buildCitationMarkdown(`${title.slice(0, 55)}${year ? ` (${year})` : ''}`, rawUrl, [WORLDBANK_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.total || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
};

export const metMuseumConnector = {
  id: 'met_museum',
  nameAr: 'متحف المتروبوليتان (v1.1)',
  groupAr: 'التربية والاقتصاد والفنون والقانون',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح (يستخدم /v1.1/search بعد إيقاف v1 في أكتوبر 2026)',
  allowedCitationPatterns: [MET_URL_RE],
  supportsOpen: true,
  systemGuidance: 'لمتحف المتروبوليتان: يوثّق الأعمال الفنية والآثار والمخطوطات؛ أثبت رقم القطعة والفترة التاريخية والمادة الخام.',
  async search({ query, limit = 4, signal, cache }) {
    const base = resolveConnectorBaseUrl('MET_API_URL', 'https://collectionapi.metmuseum.org/public/collection');
    const maxItems = Math.min(Math.max(limit, 1), 4);
    const cacheKey = `met:s:${String(query || '').trim()}:${maxItems}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(
      `${base}/v1.1/search?q=${encodeURIComponent(String(query || '').trim())}&limit=${maxItems}`,
      {},
      { label: 'The Met Museum', signal }
    );
    const ids = (Array.isArray(data?.objectIDs) ? data.objectIDs : []).filter((x) => Number.isInteger(Number(x))).slice(0, maxItems);
    const objects = await Promise.all(ids.map((objId) =>
      fetchJsonSafe(`${base}/v1/objects/${objId}`, {}, { label: 'The Met Museum', signal, timeoutMs: 8_000 })
        .then((r) => r.data)
        .catch(() => null)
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
      return {
        id: `met_museum:${objId}`,
        recordId: objId,
        serverId: 'met_museum',
        serverNameAr: 'المتروبوليتان',
        title,
        originalTitle: title,
        author: o.artistDisplayName || '',
        year: String(o.objectDate || ''),
        venue: o.department || 'The Met Collection',
        lang: 'en',
        layer: 'main',
        text: text || title,
        originalText: text || title,
        openAccess: Boolean(o.isPublicDomain),
        canOpenFull: true,
        identifiers: { objectID: objId },
        citation: buildCitationMarkdown(`${title.slice(0, 50)} (Met #${objId})`, url, [MET_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.total || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 15 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const objId = String(id || '').trim();
    if (!/^\d+$/.test(objId)) throw Object.assign(new Error('رقم القطعة المتحفية غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('MET_API_URL', 'https://collectionapi.metmuseum.org/public/collection');
    const cacheKey = `met:o:${objId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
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
    const record = {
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
      footnotes: o.accessionNumber ? `Accession Number: ${o.accessionNumber}` : '',
      metadata: { objectID: objId },
      citation: buildCitationMarkdown(`${title.slice(0, 50)} (Met #${objId})`, `https://www.metmuseum.org/art/collection/search/${objId}`, [MET_URL_RE]),
    };
    cache?.set(cacheKey, record, 20 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const articConnector = {
  id: 'artic',
  nameAr: 'معهد الفنون بشيكاغو (ARTIC)',
  groupAr: 'التربية والاقتصاد والفنون والقانون',
  transport: 'rest',
  languages: ['en'],
  needsKey: false,
  envKeyName: null,
  isAvailable: () => true,
  rateLimitNote: 'مجاني بلا مفتاح — سريع ومفتوح لمجموعات تاريخ الفن والتصميم',
  allowedCitationPatterns: [ARTIC_URL_RE],
  supportsOpen: true,
  systemGuidance: 'لـ ARTIC: يغطي الأعمال الفنية والزخرفة والعمارة وتاريخ الفن.',
  async search({ query, limit = 5, signal, cache }) {
    const base = resolveConnectorBaseUrl('ARTIC_API_URL', 'https://api.artic.edu/api/v1');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      limit: String(Math.min(Math.max(limit, 1), 8)),
      fields: 'id,title,artist_display,date_display,medium_display,place_of_origin',
    });
    const cacheKey = `artic:s:${params.toString()}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/artworks/search?${params.toString()}`, {}, { label: 'ARTIC', signal });
    const rows = Array.isArray(data?.data) ? data.data : [];
    const items = rows.map((a) => {
      const id = String(a.id || '').trim();
      const url = /^\d+$/.test(id) ? `https://www.artic.edu/artworks/${id}` : null;
      const title = stripHtmlAndXml(a.title || `ARTIC ${id}`);
      const text = [
        a.artist_display ? `Artist/Origin: ${stripHtmlAndXml(a.artist_display)}` : '',
        a.date_display ? `Date: ${a.date_display}` : '',
        a.place_of_origin ? `Place: ${a.place_of_origin}` : '',
        a.medium_display ? `Medium: ${a.medium_display}` : '',
      ].filter(Boolean).join('\n');
      return {
        id: `artic:${id}`,
        recordId: id,
        serverId: 'artic',
        serverNameAr: 'ARTIC',
        title,
        originalTitle: title,
        author: stripHtmlAndXml(a.artist_display || ''),
        year: String(a.date_display || ''),
        venue: 'Art Institute of Chicago',
        lang: 'en',
        layer: 'main',
        text: text || title,
        originalText: text || title,
        openAccess: true,
        canOpenFull: Boolean(id),
        identifiers: { articId: id },
        citation: buildCitationMarkdown(`${title.slice(0, 50)} (ARTIC #${id})`, url, [ARTIC_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.pagination?.total || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 15 * 60_000);
    return out;
  },
  async open({ id, signal, cache }) {
    const cleanId = String(id || '').trim();
    if (!/^\d+$/.test(cleanId)) throw Object.assign(new Error('معرّف العمل الفني غير صالح.'), { status: 400 });
    const base = resolveConnectorBaseUrl('ARTIC_API_URL', 'https://api.artic.edu/api/v1');
    const cacheKey = `artic:o:${cleanId}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { record: hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(
      `${base}/artworks/${cleanId}?fields=id,title,artist_display,date_display,medium_display,place_of_origin,description,provenance_text,dimensions`,
      {},
      { label: 'ARTIC', signal }
    );
    const a = data?.data || {};
    const title = stripHtmlAndXml(a.title || `ARTIC ${cleanId}`);
    const desc = stripHtmlAndXml(a.description || '');
    const text = [
      a.artist_display ? `Artist/Origin: ${stripHtmlAndXml(a.artist_display)}` : '',
      a.date_display ? `Date: ${a.date_display}` : '',
      a.medium_display ? `Medium: ${a.medium_display}` : '',
      a.dimensions ? `Dimensions: ${a.dimensions}` : '',
      desc ? `\n${desc}` : '',
    ].filter(Boolean).join('\n');
    const record = {
      id: `artic:${cleanId}`,
      recordId: cleanId,
      serverId: 'artic',
      serverNameAr: 'ARTIC',
      title,
      originalTitle: title,
      author: stripHtmlAndXml(a.artist_display || ''),
      year: String(a.date_display || ''),
      venue: 'Art Institute of Chicago',
      lang: 'en',
      text: text || title,
      originalText: text || title,
      footnotes: a.provenance_text ? `Provenance: ${stripHtmlAndXml(a.provenance_text).slice(0, 1200)}` : '',
      metadata: { articId: cleanId },
      citation: buildCitationMarkdown(`${title.slice(0, 50)} (ARTIC #${cleanId})`, `https://www.artic.edu/artworks/${cleanId}`, [ARTIC_URL_RE]),
    };
    cache?.set(cacheKey, record, 20 * 60_000);
    return { record, cached: false, latencyMs: Date.now() - started };
  },
};

export const courtlistenerConnector = {
  id: 'courtlistener',
  nameAr: 'CourtListener (سوابق قضائية — مفتاح مجاني اختياري)',
  groupAr: 'التربية والاقتصاد والفنون والقانون',
  transport: 'rest',
  languages: ['en'],
  needsKey: true,
  envKeyName: 'COURTLISTENER_API_KEY',
  isAvailable: () => Boolean((process.env.COURTLISTENER_API_KEY || '').trim()),
  rateLimitNote: 'يتطلب مفتاح COURTLISTENER_API_KEY المجاني؛ يُعطّل تلقائيًا عند غيابه',
  allowedCitationPatterns: [COURTLISTENER_URL_RE],
  supportsOpen: false,
  systemGuidance: 'لـ CourtListener: سوابق قضائية أمريكية للمقارنة القانونية فقط وليست تشريعًا عربيًا ولا استشارةً قانونية.',
  async search({ query, limit = 5, signal, cache }) {
    const apiKey = (process.env.COURTLISTENER_API_KEY || '').trim();
    if (!apiKey) throw Object.assign(new Error('يتطلب CourtListener مفتاح COURTLISTENER_API_KEY.'), { status: 400 });
    const base = resolveConnectorBaseUrl('COURTLISTENER_API_URL', 'https://www.courtlistener.com/api/rest/v4');
    const params = new URLSearchParams({
      q: String(query || '').trim(),
      page_size: String(Math.min(Math.max(limit, 1), 8)),
    });
    const cacheKey = `cl:s:${String(query || '').trim()}:${limit}`;
    const hit = cache?.get(cacheKey);
    if (hit) return { ...hit, cached: true, latencyMs: 0 };

    const started = Date.now();
    const { data } = await fetchJsonSafe(`${base}/search/?${params.toString()}`, {
      headers: { Authorization: `Token ${apiKey}` },
    }, { label: 'CourtListener', secretToRedact: apiKey, signal });
    const rows = Array.isArray(data?.results) ? data.results.slice(0, limit) : [];
    const items = rows.map((r) => {
      const clusterId = String(r.cluster_id || '').trim();
      const url = /^\d+$/.test(clusterId) ? `https://www.courtlistener.com/opinion/${clusterId}/` : null;
      const title = stripHtmlAndXml(r.caseName || `Opinion ${clusterId}`);
      const snippet = stripHtmlAndXml(r.snippet || r.opinions?.[0]?.snippet || '');
      const year = String(r.dateFiled || '').slice(0, 4);
      return {
        id: `courtlistener:${clusterId}`,
        recordId: clusterId,
        serverId: 'courtlistener',
        serverNameAr: 'CourtListener',
        title,
        originalTitle: title,
        author: r.court || '',
        year,
        venue: r.court || 'CourtListener',
        lang: 'en',
        layer: 'main',
        text: (snippet || title).slice(0, 1400),
        originalText: (snippet || title).slice(0, 1400),
        openAccess: true,
        canOpenFull: false,
        identifiers: { clusterId },
        citation: buildCitationMarkdown(`${title.slice(0, 50)}${year ? ` (${year})` : ''}`, url, [COURTLISTENER_URL_RE]),
        sourceType: 'opened',
      };
    });
    const out = { items, totalHits: Number(data?.count || items.length), cached: false, latencyMs: Date.now() - started };
    cache?.set(cacheKey, out, 10 * 60_000);
    return out;
  },
};

export const humanitiesSocialConnectors = [
  ericConnector,
  worldbankConnector,
  metMuseumConnector,
  articConnector,
  courtlistenerConnector,
];
