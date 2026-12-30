import { normalizeArabicLoose } from './arabic.mjs';
import { CONTENT_DEPTH_RANK, SOURCE_TIER_RANK, normalizeDoi } from '../servers/connector-kit.mjs';

const ARXIV_BASE_ID_RE = /^(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[a-z]{2})?\/[0-9]{7})$/i;
const ARXIV_URL_EXTRACT_RE = /^https?:\/\/(?:export\.)?arxiv\.org\/(?:abs|html|pdf)\/([0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Za-z]{2})?\/[0-9]{7})(?:v\d+)?(?:\.pdf)?(?:[?#].*)?$/i;
const PMC_URL_EXTRACT_RE = /(?:pmc\.ncbi\.nlm\.nih\.gov\/articles|europepmc\.org\/article\/PMC)\/(PMC\d+)/i;
const YEAR_EXTRACT_RE = /\b(1[5-9]\d{2}|20\d{2}|2100)\b/;
const NON_DEDUPE_TITLE_SERVERS = new Set(['shamela', 'quran_mcp']);

export function normalizeArxivBaseId(raw) {
  let clean = String(raw || '').trim();
  if (!clean) return '';
  const urlMatch = clean.match(ARXIV_URL_EXTRACT_RE);
  if (urlMatch) {
    clean = urlMatch[1];
  } else {
    clean = clean
      .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
      .replace(/^10\.48550\/arxiv\./i, '')
      .replace(/^arxiv:/i, '')
      .replace(/\.pdf$/i, '')
      .replace(/v\d+$/i, '')
      .trim();
  }
  return ARXIV_BASE_ID_RE.test(clean) ? clean.toLowerCase() : '';
}

export function normalizeTitleForDedupe(rawTitle) {
  return normalizeArabicLoose(rawTitle)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAuthorSurnames(authorStr) {
  const raw = String(authorStr || '').trim();
  if (!raw) return new Set();
  const segments = raw
    .replace(/\b(?:et\s+al\.?|and)\b|وآخرون|وغيرهم/gi, ',')
    .split(/[,;،&]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const surnames = new Set();
  for (const seg of segments) {
    const words = normalizeArabicLoose(seg)
      .replace(/[^\p{L}\s-]/gu, ' ')
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2);
    if (words.length) {
      surnames.add(words[words.length - 1]);
    }
  }
  return surnames;
}

function extractYear(rawYear) {
  const match = String(rawYear || '').match(YEAR_EXTRACT_RE);
  return match ? match[1] : '';
}

function collectAllUrls(item) {
  const out = [];
  if (item?.citation?.url) out.push(String(item.citation.url).trim());
  if (Array.isArray(item?.alternateUrls)) {
    for (const u of item.alternateUrls) {
      const s = String(u || '').trim();
      if (s) out.push(s);
    }
  }
  return [...new Set(out)];
}

export function extractCanonicalKeys(item) {
  const hardKeys = [];
  const fallbackKeys = [];
  if (!item || typeof item !== 'object') {
    return { hardKeys, fallbackKeys, normalizedTitle: '', year: '' };
  }

  const ids = item.identifiers && typeof item.identifiers === 'object' ? item.identifiers : {};
  const urls = collectAllUrls(item);

  // 1. arXiv canonical base ID (without version suffix)
  let arxivBase = normalizeArxivBaseId(ids.arxivId);
  if (!arxivBase && item.serverId === 'arxiv') {
    arxivBase = normalizeArxivBaseId(item.recordId);
  }
  if (!arxivBase && ids.doi) {
    arxivBase = normalizeArxivBaseId(ids.doi);
  }
  if (!arxivBase) {
    for (const u of urls) {
      arxivBase = normalizeArxivBaseId(u);
      if (arxivBase) break;
    }
  }
  if (arxivBase) {
    hardKeys.push(`arxiv:${arxivBase}`);
  }

  // 2. DOI canonical key
  let doi = normalizeDoi(ids.doi);
  if (!doi) {
    for (const u of urls) {
      if (/^https?:\/\/(?:dx\.)?doi\.org\//i.test(u)) {
        doi = normalizeDoi(u);
        if (doi) break;
      }
    }
  }
  if (doi) {
    const doiLower = doi.toLowerCase();
    hardKeys.push(`doi:${doiLower}`);
    if (!arxivBase) {
      const fromDoiArxiv = normalizeArxivBaseId(doiLower);
      if (fromDoiArxiv) {
        hardKeys.push(`arxiv:${fromDoiArxiv}`);
      }
    }
  }

  // 3. PMCID / PMID / OpenAlex ID
  let pmcid = String(ids.pmcid || '').trim().toUpperCase();
  if (!/^PMC\d+$/.test(pmcid) && /^PMC\d+$/i.test(String(item.recordId || '').trim())) {
    pmcid = String(item.recordId).trim().toUpperCase();
  }
  if (!/^PMC\d+$/.test(pmcid)) {
    for (const u of urls) {
      const m = u.match(PMC_URL_EXTRACT_RE);
      if (m) {
        pmcid = m[1].toUpperCase();
        break;
      }
    }
  }
  if (/^PMC\d+$/.test(pmcid)) {
    hardKeys.push(`pmcid:${pmcid}`);
  }

  const pmid = String(ids.pmid || '').trim();
  if (/^\d{4,12}$/.test(pmid)) {
    hardKeys.push(`pmid:${pmid}`);
  }

  let oaId = String(ids.openalexId || '').trim().toUpperCase();
  if (!/^W\d+$/.test(oaId) && item.serverId === 'openalex' && /^W\d+$/i.test(String(item.recordId || '').trim())) {
    oaId = String(item.recordId).trim().toUpperCase();
  }
  if (/^W\d+$/.test(oaId)) {
    hardKeys.push(`openalex:${oaId}`);
  }

  // 4. Conservative Title + Year fallback (only long titles >= 28 chars, never heritage book pages / Quran)
  const normalizedTitle = normalizeTitleForDedupe(item.originalTitle || item.title || '');
  const year = extractYear(item.year);
  if (!NON_DEDUPE_TITLE_SERVERS.has(item.serverId) && normalizedTitle.length >= 28 && year) {
    fallbackKeys.push(`title_yr:${normalizedTitle}|${year}`);
  }

  return {
    hardKeys: [...new Set(hardKeys)],
    fallbackKeys: [...new Set(fallbackKeys)],
    normalizedTitle,
    year,
  };
}

export function canMergeEvidenceItems(prev, next) {
  if (!prev || !next) return false;
  const prevKey = prev.id || `${prev.serverId}:${prev.recordId}`;
  const nextKey = next.id || `${next.serverId}:${next.recordId}`;
  if (prevKey && nextKey && prevKey === nextKey) return true;

  if (NON_DEDUPE_TITLE_SERVERS.has(prev.serverId) || NON_DEDUPE_TITLE_SERVERS.has(next.serverId)) {
    return false;
  }

  const prevCanon = extractCanonicalKeys(prev);
  const nextCanon = extractCanonicalKeys(next);
  const prevHardSet = new Set(prevCanon.hardKeys);
  for (const hk of nextCanon.hardKeys) {
    if (prevHardSet.has(hk)) return true;
  }

  const prevFallbackSet = new Set(prevCanon.fallbackKeys);
  const sharesFallback = nextCanon.fallbackKeys.some((fk) => prevFallbackSet.has(fk));
  if (!sharesFallback) return false;

  // Guard against false merges on title+year: if both have authors, require at least one surname overlap
  const prevAuthors = extractAuthorSurnames(prev.author);
  const nextAuthors = extractAuthorSurnames(next.author);
  if (prevAuthors.size > 0 && nextAuthors.size > 0) {
    for (const s of nextAuthors) {
      if (prevAuthors.has(s)) return true;
    }
    return false;
  }
  return true;
}

function mergeIdentifiers(prevIds = {}, nextIds = {}) {
  const merged = { ...(prevIds || {}) };
  for (const [k, v] of Object.entries(nextIds || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (k === 'citedByCount') {
      const a = Number(merged[k]) || 0;
      const b = Number(v) || 0;
      merged[k] = Math.max(a, b);
    } else if (k === 'hasGrobidXml') {
      merged[k] = Boolean(merged[k] || v);
    } else if (Array.isArray(v)) {
      const prevArr = Array.isArray(merged[k]) ? merged[k] : [];
      merged[k] = [...new Set([...prevArr, ...v])];
    } else if (!merged[k]) {
      merged[k] = v;
    }
  }
  return merged;
}

function buildAlsoFoundIn(primaryServerId, prev, next) {
  const byServer = new Map();
  const pushEntry = (entry) => {
    if (!entry?.serverId || entry.serverId === primaryServerId) return;
    if (!byServer.has(entry.serverId)) {
      byServer.set(entry.serverId, {
        serverId: entry.serverId,
        serverNameAr: entry.serverNameAr || entry.serverId,
        ...(entry.url ? { url: entry.url } : {}),
      });
    }
  };
  for (const existing of Array.isArray(prev?.alsoFoundIn) ? prev.alsoFoundIn : []) pushEntry(existing);
  for (const existing of Array.isArray(next?.alsoFoundIn) ? next.alsoFoundIn : []) pushEntry(existing);
  if (prev?.serverId && prev.serverId !== primaryServerId) {
    pushEntry({ serverId: prev.serverId, serverNameAr: prev.serverNameAr || prev.serverId, url: prev.citation?.url || '' });
  }
  if (next?.serverId && next.serverId !== primaryServerId) {
    pushEntry({ serverId: next.serverId, serverNameAr: next.serverNameAr || next.serverId, url: next.citation?.url || '' });
  }
  return [...byServer.values()];
}

export function mergeEvidenceItems(prev, next) {
  const isOpened = next?.sourceType === 'opened';
  const prevDepthRank = CONTENT_DEPTH_RANK[prev.contentDepth] || 1;
  const nextDepthRank = CONTENT_DEPTH_RANK[next.contentDepth] || 1;
  const promotedDepth = nextDepthRank >= prevDepthRank
    ? (next.contentDepth || prev.contentDepth || 'abstract_only')
    : prev.contentDepth;

  const prevOcrScore = Number.isFinite(Number(prev.metadata?.ocrScore)) ? Number(prev.metadata.ocrScore) : -1;
  const nextOcrScore = Number.isFinite(Number(next.metadata?.ocrScore)) ? Number(next.metadata.ocrScore) : -1;
  const prevText = String(prev.text || '');
  const nextText = String(next.text || '');
  const prevOrig = String(prev.originalText || prevText);
  const nextOrig = String(next.originalText || nextText);

  const nextTextWins = (nextDepthRank > prevDepthRank)
    || (nextDepthRank === prevDepthRank && nextOcrScore > prevOcrScore)
    || (nextDepthRank === prevDepthRank && nextOcrScore === prevOcrScore && isOpened && prev.sourceType !== 'opened')
    || (nextDepthRank === prevDepthRank && nextOcrScore === prevOcrScore && nextText.length >= prevText.length);

  const sameServer = prev.serverId === next.serverId;
  const nextPrimaryWins = sameServer
    || (nextDepthRank > prevDepthRank)
    || (nextDepthRank === prevDepthRank && isOpened && prev.sourceType !== 'opened')
    || (nextDepthRank === prevDepthRank && Boolean(next.canOpenFull) && !prev.canOpenFull);

  const primary = nextPrimaryWins ? next : prev;
  const secondary = nextPrimaryWins ? prev : next;

  const chosenCitation = primary.citation?.url
    ? primary.citation
    : (secondary.citation?.url ? secondary.citation : (primary.citation || secondary.citation || null));

  const primaryUrl = String(chosenCitation?.url || '').trim();
  const allUrls = [...new Set([
    ...collectAllUrls(prev),
    ...collectAllUrls(next),
  ])].filter((u) => u && u !== primaryUrl);

  const mergedFullTextSource = nextTextWins
    ? (next.fullTextSource || prev.fullTextSource || '')
    : (prev.fullTextSource || next.fullTextSource || '');

  const mergedTier = (SOURCE_TIER_RANK[next.sourceTier] || 0) >= (SOURCE_TIER_RANK[prev.sourceTier] || 0)
    ? (next.sourceTier || prev.sourceTier)
    : prev.sourceTier;

  const alsoFoundIn = buildAlsoFoundIn(primary.serverId, prev, next);

  const prevRel = Number.isFinite(Number(prev.relevanceScore)) ? Number(prev.relevanceScore) : null;
  const nextRel = Number.isFinite(Number(next.relevanceScore)) ? Number(next.relevanceScore) : null;
  const mergedRel = prevRel !== null && nextRel !== null
    ? Math.max(prevRel, nextRel)
    : (prevRel ?? nextRel);

  return {
    ...secondary,
    ...primary,
    id: primary.id || `${primary.serverId}:${primary.recordId}`,
    recordId: primary.recordId || secondary.recordId,
    serverId: primary.serverId || secondary.serverId,
    serverNameAr: primary.serverNameAr || secondary.serverNameAr,
    _searchRank: prev._searchRank,
    sourceType: (prev.sourceType === 'opened' || isOpened) ? 'opened' : (next.sourceType || prev.sourceType || 'search_hit'),
    sourceTier: mergedTier,
    title: primary.title || secondary.title,
    originalTitle: primary.originalTitle || secondary.originalTitle,
    author: (primary.author || '').length >= (secondary.author || '').length ? (primary.author || secondary.author || '') : (secondary.author || ''),
    year: primary.year || secondary.year || '',
    venue: primary.venue || secondary.venue || '',
    text: nextTextWins ? nextText : prevText,
    originalText: nextTextWins ? nextOrig : prevOrig,
    footnotes: nextTextWins ? (next.footnotes || prev.footnotes || '') : (prev.footnotes || next.footnotes || ''),
    metadata: { ...(secondary.metadata || {}), ...(primary.metadata || {}) },
    identifiers: mergeIdentifiers(prev.identifiers, next.identifiers),
    alternateUrls: allUrls,
    citation: chosenCitation,
    openAccess: Boolean(prev.openAccess || next.openAccess),
    canOpenFull: Boolean(prev.canOpenFull || next.canOpenFull),
    contentDepth: promotedDepth,
    ...(mergedRel !== null ? { relevanceScore: mergedRel } : {}),
    ...(mergedFullTextSource ? { fullTextSource: mergedFullTextSource } : {}),
    ...(alsoFoundIn.length ? { alsoFoundIn } : {}),
  };
}
