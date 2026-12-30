// Pure deterministic BibTeX and RIS academic reference exporters (zero dependencies)

const BOOK_SERVERS = new Set([
  'shamela', 'turath', 'gutenberg', 'openstax', 'libretexts', 'wikibooks',
]);

const YEAR_RE = /\b(1[5-9]\d{2}|20\d{2}|2100)\b/;
const ARXIV_FROM_DOI_RE = /^10\.48550\/arxiv\.(.+)$/i;

function cleanSingleLine(val) {
  return String(val || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function escapeBibTeXText(str) {
  return cleanSingleLine(str)
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([%&#_{}])/g, '\\$1');
}

function cleanBibRawField(str) {
  return cleanSingleLine(str).replace(/[{}]/g, '');
}

export function parseAuthorNames(rawAuthor) {
  const clean = cleanSingleLine(rawAuthor);
  if (!clean) return [];
  const stripped = clean
    .replace(/\s*(?:وآخرون|وغيرهم|\bet\s+al\.?)\s*$/i, '')
    .trim();
  if (!stripped) return [];
  const sep = stripped.includes(';') ? /;\s*/ : /[,،]\s*/;
  return stripped
    .split(sep)
    .map((part) => part.replace(/\b\d{4}\b/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function extractYear(rawYear) {
  const m = String(rawYear || '').match(YEAR_RE);
  return m ? m[1] : '';
}

function extractDoi(ev) {
  const raw = String(ev?.identifiers?.doi || '').trim();
  if (raw) {
    return raw.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim();
  }
  const url = String(ev?.citation?.url || '').trim();
  if (/^https?:\/\/(?:dx\.)?doi\.org\/10\./i.test(url)) {
    return url.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim();
  }
  return '';
}

function extractArxivId(ev, doi) {
  const fromIds = String(ev?.identifiers?.arxivId || '').trim().replace(/^arxiv:/i, '');
  if (fromIds) return fromIds;
  if (ev?.serverId === 'arxiv' && ev?.recordId) {
    return String(ev.recordId).trim().replace(/^arxiv:/i, '');
  }
  const m = String(doi || '').match(ARXIV_FROM_DOI_RE);
  return m ? m[1] : '';
}

function resolveBibEntryType(ev) {
  if (!ev) return 'misc';
  if (BOOK_SERVERS.has(ev.serverId)) return 'book';
  if (ev.sourceTier === 'thesis') return 'phdthesis';
  if (ev.sourceTier === 'conference_abstract') return 'inproceedings';
  if (ev.sourceTier === 'peer_reviewed') return 'article';
  if (ev.sourceTier === 'preprint' || ev.serverId === 'arxiv') return 'misc';
  return 'misc';
}

function resolveRisType(ev) {
  if (!ev) return 'GEN';
  if (BOOK_SERVERS.has(ev.serverId)) return 'BOOK';
  if (ev.sourceTier === 'thesis') return 'THES';
  if (ev.sourceTier === 'conference_abstract') return 'CONF';
  if (ev.sourceTier === 'peer_reviewed') return 'JOUR';
  if (ev.sourceTier === 'official_regulatory') return 'RPRT';
  return 'GEN';
}

function toAsciiSlug(text, fallback = '') {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  return words[0] || fallback;
}

function makeUniqueBibKey(ev, idx, usedKeys) {
  const authors = parseAuthorNames(ev?.author || '');
  let authorSlug = '';
  if (authors.length) {
    const tokens = authors[0].split(/\s+/).filter(Boolean);
    authorSlug = toAsciiSlug(tokens[tokens.length - 1] || authors[0], '');
  }
  if (!authorSlug) {
    authorSlug = toAsciiSlug(ev?.serverId || 'ref', 'ref');
  }
  const year = extractYear(ev?.year) || 'nd';
  const titleWords = String(ev?.originalTitle || ev?.title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'from', 'using', 'based', 'study', 'paper'].includes(w));
  const titleSlug = titleWords[0] || `item${idx + 1}`;
  const base = `${authorSlug}${year}${titleSlug}`.replace(/[^a-z0-9]/g, '').slice(0, 42) || `ref${idx + 1}`;
  let key = base;
  let suffix = 2;
  while (usedKeys.has(key)) {
    key = `${base}${suffix}`;
    suffix += 1;
  }
  usedKeys.add(key);
  return key;
}

export function formatEvidenceAsBibTeX(sources = []) {
  const list = Array.isArray(sources) ? sources.filter(Boolean) : [];
  if (!list.length) return '';
  const usedKeys = new Set();
  const entries = [];

  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    const type = resolveBibEntryType(ev);
    const key = makeUniqueBibKey(ev, i, usedKeys);
    const title = cleanSingleLine(ev.originalTitle || ev.title || ev.citation?.label || 'Untitled Source');
    const authors = parseAuthorNames(ev.author || '');
    const year = extractYear(ev.year);
    const venue = cleanSingleLine(ev.venue || '');
    const doi = extractDoi(ev);
    const arxivId = extractArxivId(ev, doi);
    const url = cleanBibRawField(ev.citation?.url || '');
    const noteParts = [];
    if (ev.serverNameAr || ev.serverId) noteParts.push(`Source: ${cleanSingleLine(ev.serverNameAr || ev.serverId)}`);
    if (ev.serverId === 'shamela' && ev.citation?.label) noteParts.push(cleanSingleLine(ev.citation.label));

    const fields = [];
    fields.push(`  title = {${escapeBibTeXText(title)}}`);
    if (authors.length) {
      fields.push(`  author = {${authors.map(escapeBibTeXText).join(' and ')}}`);
    }
    if (year) {
      fields.push(`  year = {${year}}`);
    }
    if (venue) {
      if (type === 'article') fields.push(`  journal = {${escapeBibTeXText(venue)}}`);
      else if (type === 'inproceedings') fields.push(`  booktitle = {${escapeBibTeXText(venue)}}`);
      else if (type === 'book') fields.push(`  publisher = {${escapeBibTeXText(venue)}}`);
      else fields.push(`  howpublished = {${escapeBibTeXText(venue)}}`);
    }
    if (doi) {
      fields.push(`  doi = {${cleanBibRawField(doi)}}`);
    }
    if (arxivId) {
      fields.push(`  eprint = {${cleanBibRawField(arxivId)}}`);
      fields.push('  archivePrefix = {arXiv}');
    }
    if (url) {
      fields.push(`  url = {${url}}`);
    }
    if (noteParts.length) {
      fields.push(`  note = {${escapeBibTeXText(noteParts.join(' | '))}}`);
    }
    entries.push(`@${type}{${key},\n${fields.join(',\n')}\n}`);
  }
  return `${entries.join('\n\n')}\n`;
}

export function formatEvidenceAsRis(sources = []) {
  const list = Array.isArray(sources) ? sources.filter(Boolean) : [];
  if (!list.length) return '';
  const records = [];

  for (const ev of list) {
    const ty = resolveRisType(ev);
    const title = cleanSingleLine(ev.originalTitle || ev.title || ev.citation?.label || 'Untitled Source');
    const authors = parseAuthorNames(ev.author || '');
    const year = extractYear(ev.year);
    const venue = cleanSingleLine(ev.venue || '');
    const doi = extractDoi(ev);
    const url = cleanSingleLine(ev.citation?.url || '');
    const db = cleanSingleLine(ev.serverNameAr || ev.serverId || 'Bayt Al-Hikma');

    const lines = [`TY  - ${ty}`, `TI  - ${title}`];
    for (const au of authors) {
      lines.push(`AU  - ${au}`);
    }
    if (year) lines.push(`PY  - ${year}`);
    if (venue) {
      lines.push(`${ty === 'JOUR' ? 'JO' : 'T2'}  - ${venue}`);
    }
    if (doi) lines.push(`DO  - ${doi}`);
    if (url) lines.push(`UR  - ${url}`);
    if (db) lines.push(`DB  - ${db}`);
    if (ev.serverId === 'shamela' && ev.citation?.label) {
      lines.push(`N1  - ${cleanSingleLine(ev.citation.label)}`);
    }
    lines.push('ER  - ');
    records.push(lines.join('\n'));
  }
  return `${records.join('\n\n')}\n`;
}

export function buildExportFilename(ext = 'bib', dateObj = new Date()) {
  const safeExt = ext === 'ris' ? 'ris' : 'bib';
  const isoDate = dateObj instanceof Date && !Number.isNaN(dateObj.getTime())
    ? dateObj.toISOString().slice(0, 10)
    : 'export';
  return `bayt-alhikma-references-${isoDate}.${safeExt}`;
}
