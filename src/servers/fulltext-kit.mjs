import { resolveConnectorBaseUrl } from '../core/config.mjs';
import {
  decodeHtmlEntities,
  extractXmlBlocks,
  extractXmlTagText,
  fetchJsonSafe,
  fetchTextSafe,
  fetchTextWithAllowedHosts,
  stripHtmlAndXml,
} from '../core/http-utils.mjs';
import { formatAuthors, normalizeDoi, withConnectorResilience } from './connector-kit.mjs';

export const CORE_UNAVAILABLE_RE = /not available for public api users/i;

const OPENALEX_CONTENT_DEFAULT = 'https://content.openalex.org';
const DEFAULT_MAX_CHARS = 12_000;

function trimAtBoundary(text, maxChars) {
  const s = String(text || '').trim();
  if (s.length <= maxChars) return s;
  const sliced = s.slice(0, maxChars);
  const lastPara = sliced.lastIndexOf('\n\n');
  if (lastPara > maxChars * 0.65) return `${sliced.slice(0, lastPara).trim()}…`;
  const lastSpace = sliced.lastIndexOf(' ');
  if (lastSpace > maxChars * 0.75) return `${sliced.slice(0, lastSpace).trim()}…`;
  return `${sliced.trim()}…`;
}

function removeTagBlocksCaseInsensitive(input, tagNames) {
  const nameSet = new Set(tagNames.map((n) => n.toLowerCase()));
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9:_-]*)(?:\s[^>]*)?\/?>/g;
  const out = [];
  let cursor = 0;
  let skipTag = null;
  let skipDepth = 0;
  let match;
  while ((match = tagRe.exec(input)) !== null) {
    const full = match[0];
    const isClose = full.startsWith('</');
    const isSelfClose = full.endsWith('/>');
    const rawName = match[1].toLowerCase();
    const localName = rawName.includes(':') ? rawName.split(':').pop() : rawName;

    if (skipTag) {
      if (localName === skipTag && !isSelfClose) {
        if (isClose) {
          skipDepth -= 1;
          if (skipDepth <= 0) {
            skipTag = null;
            cursor = match.index + full.length;
          }
        } else {
          skipDepth += 1;
        }
      }
      continue;
    }

    if (!isClose && !isSelfClose && nameSet.has(localName)) {
      out.push(input.slice(cursor, match.index));
      skipTag = localName;
      skipDepth = 1;
      continue;
    }
  }
  if (!skipTag) out.push(input.slice(cursor));
  return out.join(' ');
}

function removeSectionByClass(html, classToken) {
  const tagRe = /<\/?section(?:\s[^>]*)?>/gi;
  const out = [];
  let cursor = 0;
  let skipDepth = 0;
  let match;
  const classRe = new RegExp(`class\\s*=\\s*["'][^"']*\\b${classToken}\\b[^"']*["']`, 'i');
  while ((match = tagRe.exec(html)) !== null) {
    const full = match[0];
    const isClose = full.startsWith('</');
    if (skipDepth > 0) {
      if (isClose) {
        skipDepth -= 1;
        if (skipDepth === 0) cursor = match.index + full.length;
      } else {
        skipDepth += 1;
      }
      continue;
    }
    if (!isClose && classRe.test(full)) {
      out.push(html.slice(cursor, match.index));
      skipDepth = 1;
    }
  }
  if (skipDepth === 0) out.push(html.slice(cursor));
  return out.join(' ');
}

function extractBalancedInnerBlocks(xml, targetTagNames, stopTagNames = []) {
  const targetSet = new Set(targetTagNames.map((n) => n.toLowerCase()));
  const stopSet = new Set(stopTagNames.map((n) => n.toLowerCase()));
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9:_-]*)(?:\s[^>]*)?\/?>/g;
  const results = [];
  let skipTag = null;
  let skipDepth = 0;
  let captureTag = null;
  let captureDepth = 0;
  let captureStart = -1;
  let match;

  while ((match = tagRe.exec(xml)) !== null) {
    const full = match[0];
    const isClose = full.startsWith('</');
    const isSelfClose = full.endsWith('/>');
    const rawName = match[1].toLowerCase();
    const localName = rawName.includes(':') ? rawName.split(':').pop() : rawName;

    if (skipTag) {
      if (localName === skipTag && !isSelfClose) {
        if (isClose) {
          skipDepth -= 1;
          if (skipDepth <= 0) skipTag = null;
        } else {
          skipDepth += 1;
        }
      }
      continue;
    }

    if (!captureTag && !isClose && !isSelfClose && stopSet.has(localName)) {
      skipTag = localName;
      skipDepth = 1;
      continue;
    }

    if (!captureTag) {
      if (!isClose && !isSelfClose && targetSet.has(localName)) {
        captureTag = localName;
        captureDepth = 1;
        captureStart = match.index + full.length;
      }
      continue;
    }

    if (localName === captureTag && !isSelfClose) {
      if (isClose) {
        captureDepth -= 1;
        if (captureDepth <= 0) {
          results.push({ tag: captureTag, inner: xml.slice(captureStart, match.index) });
          captureTag = null;
          captureStart = -1;
        }
      } else {
        captureDepth += 1;
      }
    }
  }
  return results;
}

function extractJatsAuthors(xml) {
  const contribs = extractXmlBlocks(xml, 'contrib');
  const names = [];
  for (const c of contribs) {
    if (names.length >= 8) break;
    const surname = extractXmlTagText(c, 'surname');
    const given = extractXmlTagText(c, 'given-names');
    const full = [given, surname].filter(Boolean).join(' ').trim();
    if (full) names.push(full);
  }
  return formatAuthors(names, 8);
}

function extractJatsYear(xml) {
  const pubDates = extractXmlBlocks(xml, 'pub-date');
  for (const pd of pubDates) {
    const y = extractXmlTagText(pd, 'year');
    if (/^\d{4}$/.test(y)) return y;
  }
  const fallback = extractXmlTagText(xml, 'year');
  return /^\d{4}$/.test(fallback) ? fallback : '';
}

export function extractJatsFullText(xml, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const raw = String(xml || '');
  if (!raw.trim()) return { title: '', author: '', year: '', venue: '', abstract: '', text: '' };

  const frontXml = extractBalancedInnerBlocks(raw, ['front'])[0]?.inner || raw;
  const title = extractXmlTagText(frontXml, 'article-title');
  const author = extractJatsAuthors(frontXml);
  const year = extractJatsYear(frontXml);
  const venue = extractXmlTagText(frontXml, 'journal-title');
  const abstractBlock = extractBalancedInnerBlocks(frontXml, ['abstract'])[0]?.inner || '';
  const abstractParas = extractBalancedInnerBlocks(abstractBlock, ['p'], ['title'])
    .map((b) => stripHtmlAndXml(b.inner))
    .filter(Boolean);
  const abstract = (abstractParas.length ? abstractParas.join('\n\n') : stripHtmlAndXml(abstractBlock)).trim();

  const bodyBlock = extractBalancedInnerBlocks(raw, ['body'], ['back', 'ref-list'])[0]?.inner || '';
  const cleanedBody = removeTagBlocksCaseInsensitive(bodyBlock, ['ref-list', 'ack', 'fn-group', 'floats-group']);

  const pieces = [];
  if (abstract) pieces.push(`## Abstract\n${abstract}`);

  const lines = extractStructuredTitleAndParas(cleanedBody, {
    headingTags: ['title'],
    paraTags: ['p'],
    skipTags: ['ref-list', 'caption', 'fig', 'table-wrap', 'disp-formula'],
  });
  for (const line of lines) pieces.push(line);

  const combined = dedupeSequential(pieces).join('\n\n');
  return {
    title,
    author,
    year,
    venue,
    abstract,
    text: trimAtBoundary(combined, maxChars),
  };
}

function extractStructuredTitleAndParas(xml, { headingTags, paraTags, skipTags = [] }) {
  const headingSet = new Set(headingTags.map((t) => t.toLowerCase()));
  const paraSet = new Set(paraTags.map((t) => t.toLowerCase()));
  const skipSet = new Set(skipTags.map((t) => t.toLowerCase()));
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9:_-]*)(?:\s[^>]*)?\/?>/g;
  const out = [];

  let skipTag = null;
  let skipDepth = 0;
  let activeTag = null;
  let activeKind = '';
  let activeDepth = 0;
  let activeStart = -1;
  let match;

  while ((match = tagRe.exec(xml)) !== null) {
    const full = match[0];
    const isClose = full.startsWith('</');
    const isSelfClose = full.endsWith('/>');
    const rawName = match[1].toLowerCase();
    const localName = rawName.includes(':') ? rawName.split(':').pop() : rawName;

    if (skipTag) {
      if (localName === skipTag && !isSelfClose) {
        if (isClose) {
          skipDepth -= 1;
          if (skipDepth <= 0) skipTag = null;
        } else {
          skipDepth += 1;
        }
      }
      continue;
    }

    if (!activeTag && !isClose && !isSelfClose && skipSet.has(localName)) {
      skipTag = localName;
      skipDepth = 1;
      continue;
    }

    if (!activeTag) {
      if (!isClose && !isSelfClose && headingSet.has(localName)) {
        activeTag = localName;
        activeKind = 'h';
        activeDepth = 1;
        activeStart = match.index + full.length;
      } else if (!isClose && !isSelfClose && paraSet.has(localName)) {
        activeTag = localName;
        activeKind = 'p';
        activeDepth = 1;
        activeStart = match.index + full.length;
      }
      continue;
    }

    if (localName === activeTag && !isSelfClose) {
      if (isClose) {
        activeDepth -= 1;
        if (activeDepth <= 0) {
          const text = stripHtmlAndXml(xml.slice(activeStart, match.index));
          if (text) {
            if (activeKind === 'h' && text.length <= 160) out.push(`## ${text}`);
            else if (activeKind === 'p' && text.length >= 15) out.push(text);
          }
          activeTag = null;
          activeKind = '';
          activeStart = -1;
        }
      } else {
        activeDepth += 1;
      }
    }
  }
  return out;
}

function dedupeSequential(lines) {
  const out = [];
  for (const raw of lines) {
    const line = String(raw || '').trim();
    if (!line) continue;
    if (out.length && out[out.length - 1] === line) continue;
    out.push(line);
  }
  return out;
}

export function extractArxivHtmlFullText(html, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const raw = String(html || '');
  if (!raw.trim()) return '';

  let cleaned = removeTagBlocksCaseInsensitive(raw, ['script', 'style', 'nav', 'header', 'footer', 'svg', 'noscript']);
  cleaned = removeSectionByClass(cleaned, 'ltx_bibliography');
  cleaned = removeSectionByClass(cleaned, 'ltx_appendix');

  const pieces = [];
  const absMatch = cleaned.match(/<div[^>]*class="[^"]*\bltx_abstract\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  if (absMatch) {
    const absText = stripHtmlAndXml(absMatch[1]).replace(/^Abstract\s*[:.]?\s*/i, '').trim();
    if (absText) pieces.push(`## Abstract\n${absText}`);
    cleaned = cleaned.replace(absMatch[0], ' ');
  }

  const blockRe = /<(h[1-4]|p)([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = blockRe.exec(cleaned)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2] || '';
    const inner = m[3] || '';
    if (tag === 'p' && !/\bltx_p\b/i.test(attrs) && /class\s*=/i.test(attrs)) continue;
    if (tag.startsWith('h') && !/\bltx_title\b/i.test(attrs)) continue;
    const text = stripHtmlAndXml(inner);
    if (!text) continue;
    if (tag.startsWith('h')) {
      if (text.length <= 160 && !/^abstract$/i.test(text)) pieces.push(`## ${text}`);
    } else if (text.length >= 20) {
      pieces.push(text);
    }
  }

  // Fallback if HTML used non-standard paragraph classes
  if (pieces.length === 0) {
    const docBody = extractBalancedInnerBlocks(cleaned, ['article', 'body'])[0]?.inner || cleaned;
    const fallbackLines = extractStructuredTitleAndParas(docBody, {
      headingTags: ['h1', 'h2', 'h3'],
      paraTags: ['p'],
      skipTags: ['figure', 'table'],
    });
    pieces.push(...fallbackLines);
  }

  return trimAtBoundary(dedupeSequential(pieces).join('\n\n'), maxChars);
}

export function extractGrobidTeiFullText(xml, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const raw = String(xml || '');
  if (!raw.trim()) return '';

  // Support BOTH OpenAlex GROBID TEI XML shapes case-insensitively:
  // 1) <TEI><teiHeader>...</teiHeader><text><body><div><head>..</head><p>..</p></div></body></text></TEI>
  // 2) <html><body><tei><text><div><head>..</head><p>..</p></div></text></tei></body></html>
  const teiContainer = extractBalancedInnerBlocks(raw, ['tei'])[0]?.inner || raw;
  const headerBlock = extractBalancedInnerBlocks(teiContainer, ['teiheader'])[0]?.inner || '';
  const abstractBlock = extractBalancedInnerBlocks(headerBlock, ['abstract'])[0]?.inner || '';
  const abstractText = stripHtmlAndXml(abstractBlock);

  const textBlock = extractBalancedInnerBlocks(teiContainer, ['text'], ['teiheader', 'back', 'listbibl'])[0]?.inner || '';
  const innerBody = extractBalancedInnerBlocks(textBlock, ['body'], ['back', 'listbibl'])[0]?.inner;
  const sectionScope = innerBody !== undefined ? innerBody : textBlock;
  const cleanedScope = removeTagBlocksCaseInsensitive(sectionScope, ['back', 'listbibl', 'listBibl', 'figure', 'formula', 'ref']);

  const pieces = [];
  if (abstractText) pieces.push(`## Abstract\n${abstractText}`);

  const lines = extractStructuredTitleAndParas(cleanedScope, {
    headingTags: ['head'],
    paraTags: ['p'],
    skipTags: ['back', 'listbibl', 'note', 'biblstruct'],
  });
  for (const line of lines) pieces.push(line);

  return trimAtBoundary(dedupeSequential(pieces).join('\n\n'), maxChars);
}

export function cleanWorldBankPlainText(rawText, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const normalized = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\f+/g, '\n\n');
  if (!normalized.trim()) return '';

  const lines = normalized
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => {
      if (!line) return true;
      if (/^[-_=*.]{4,}$/.test(line)) return false;
      if (/^(?:page\s+)?\d{1,4}(?:\s+of\s+\d{1,4})?$/i.test(line)) return false;
      return true;
    });

  // Merge soft-wrapped lines inside paragraphs while keeping blank-line paragraph breaks
  const paragraphs = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    const joined = buf.join(' ').replace(/\s+/g, ' ').trim();
    buf = [];
    if (joined.length >= 2) paragraphs.push(joined);
  };
  for (const line of lines) {
    if (!line) {
      flush();
    } else {
      buf.push(line);
      if (buf.join(' ').length > 900) flush();
    }
  }
  flush();

  return trimAtBoundary(dedupeSequential(paragraphs).join('\n\n'), maxChars);
}

const HIGH_SIGNAL_HEADING_RE = /\b(?:abstract|summary|method|methodology|materials|results?|findings?|discussion|conclusions?|dosage|administration|contraindications?|warnings?|boxed\s+warning|adverse|interactions?|clinical\s+pharmacology|specific\s+populations|key\s+findings?|recommendations?|limitations?)\b|النتائج|الخلاصة|الخاتمة|المنهجية|التوصيات|المناقشة/i;

const EXCERPT_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'what', 'how', 'does', 'into', 'about', 'have', 'has',
  'في', 'من', 'على', 'إلى', 'الى', 'عن', 'ما', 'هل', 'كيف', 'هذا', 'هذه', 'التي', 'الذي', 'مع', 'بين', 'بعد', 'قبل', 'حول',
]);

function extractQueryTerms(query) {
  const tokens = String(query || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !EXCERPT_STOPWORDS.has(t));
  return [...new Set(tokens)].slice(0, 16);
}

function splitIntoSections(text) {
  const lines = String(text || '').split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return [];
  const sections = [];
  let currentHeading = '';
  let currentBody = [];
  const flush = () => {
    if (!currentHeading && !currentBody.length) return;
    const content = [currentHeading, ...currentBody].filter(Boolean).join('\n\n');
    sections.push({ heading: currentHeading, content });
    currentHeading = '';
    currentBody = [];
  };
  for (const block of lines) {
    if (/^#{1,3}\s+/.test(block) && block.length <= 180) {
      flush();
      currentHeading = block;
    } else if (/^(?:[A-Z][A-Za-z0-9 &/-]{2,60}:)\s/.test(block) && block.length > 80) {
      flush();
      currentHeading = block.slice(0, block.indexOf(':') + 1);
      currentBody.push(block.slice(block.indexOf(':') + 1).trim());
    } else {
      currentBody.push(block);
      if (currentBody.join('\n\n').length >= 900) {
        flush();
      }
    }
  }
  flush();
  return sections;
}

export function selectRelevantExcerpt(fullText, query = '', maxChars = 6_000) {
  const text = String(fullText || '').trim();
  if (text.length <= maxChars) return text;

  const sections = splitIntoSections(text);
  if (sections.length <= 1) return trimAtBoundary(text, maxChars);

  const terms = extractQueryTerms(query);
  const openingBudget = Math.min(1_200, Math.floor(maxChars * 0.28));
  const selected = new Set();
  let usedChars = 0;

  // Always preserve opening / abstract chunk(s)
  for (let i = 0; i < sections.length; i++) {
    const len = sections[i].content.length;
    if (i === 0) {
      selected.add(0);
      usedChars += Math.min(len, openingBudget);
      break;
    }
  }

  const scored = [];
  for (let i = 1; i < sections.length; i++) {
    const sec = sections[i];
    const lower = sec.content.toLowerCase();
    const headingLower = sec.heading.toLowerCase();
    let score = 0;
    if (HIGH_SIGNAL_HEADING_RE.test(headingLower)) score += 6;
    for (const term of terms) {
      if (headingLower.includes(term)) score += 4;
      if (lower.includes(term)) {
        const occurrences = lower.split(term).length - 1;
        score += Math.min(occurrences, 4) * 2;
      }
    }
    scored.push({ idx: i, score, len: sec.content.length });
  }

  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  const remainingBudget = Math.max(0, maxChars - usedChars - 40);
  let extraUsed = 0;
  for (const cand of scored) {
    if (extraUsed >= remainingBudget) break;
    if (cand.len + 12 <= remainingBudget - extraUsed) {
      selected.add(cand.idx);
      extraUsed += cand.len + 12;
    } else if (selected.size === 1 && remainingBudget - extraUsed > 300) {
      selected.add(cand.idx);
      extraUsed = remainingBudget;
    }
  }

  const ordered = [...selected].sort((a, b) => a - b);
  const parts = [];
  for (let k = 0; k < ordered.length; k++) {
    const idx = ordered[k];
    if (k > 0 && idx > ordered[k - 1] + 1) parts.push('[...]');
    const content = k === 0 && sections[idx].content.length > openingBudget
      ? trimAtBoundary(sections[idx].content, openingBudget)
      : sections[idx].content;
    parts.push(content);
  }
  return trimAtBoundary(parts.join('\n\n'), maxChars);
}

export function rebuildOpenAlexAbstract(indexObj) {
  if (!indexObj || typeof indexObj !== 'object') return '';
  const words = [];
  for (const [word, positions] of Object.entries(indexObj)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (Number.isInteger(pos) && pos >= 0 && pos < 1500) {
        words[pos] = word;
      }
    }
  }
  return words.filter(Boolean).join(' ').trim();
}

export function isAllowedOpenAlexContentUrl(urlStr) {
  const candidate = String(urlStr || '').trim();
  if (!candidate) return false;
  const override = (process.env.OPENALEX_CONTENT_URL || '').trim().replace(/\/$/, '');
  if (override && candidate.startsWith(`${override}/`)) return true;
  return /^https:\/\/content\.openalex\.org\/[^\s<>"]+$/.test(candidate);
}

export async function fetchPmcJatsByPmcid(pmcid, { cache, signal } = {}) {
  const cleanPmcid = String(pmcid || '').trim().toUpperCase();
  if (!/^PMC\d+$/.test(cleanPmcid)) {
    return { found: false };
  }
  const base = resolveConnectorBaseUrl('NCBI_EUTILS_API_URL', 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils');
  const apiKey = (process.env.NCBI_API_KEY || '').trim();
  const keyParam = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : '';
  const { record } = await withConnectorResilience({
    id: 'pmc_eutils',
    cache,
    cacheKey: `pmc:jats:${cleanPmcid}`,
    ttlMs: 20 * 60_000,
    minIntervalMs: apiKey ? 110 : 350,
    asRecord: true,
    signal,
    fetcher: async () => {
      const { text: xml } = await fetchTextSafe(
        `${base}/efetch.fcgi?db=pmc&id=${encodeURIComponent(cleanPmcid)}&retmode=xml${keyParam}`,
        {},
        { label: 'NCBI PMC', secretToRedact: apiKey, signal, timeoutMs: 14_000, maxBytes: 1_800_000 }
      );
      const parsed = extractJatsFullText(xml, { maxChars: DEFAULT_MAX_CHARS });
      if (!parsed.text || parsed.text.length < 150) {
        return { found: false };
      }
      return {
        found: true,
        pmcid: cleanPmcid,
        fullTextSource: 'pmc_jats',
        ...parsed,
      };
    },
  });
  return record || { found: false };
}

export async function resolveFullTextByDoi(rawDoi, { cache, signal } = {}) {
  const doi = normalizeDoi(rawDoi);
  if (!doi) return { found: false };

  const cacheKey = `ft:doi:${doi.toLowerCase()}`;
  const hit = cache?.get(cacheKey);
  if (hit) return hit;

  // 1. Keyless path: NCBI PMC ID Converter -> NCBI PMC efetch JATS XML
  try {
    const idconvBase = resolveConnectorBaseUrl('PMC_IDCONV_API_URL', 'https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles');
    const { record: conv } = await withConnectorResilience({
      id: 'pmc_idconv',
      cache,
      cacheKey: `pmc:idconv:${doi.toLowerCase()}`,
      ttlMs: 30 * 60_000,
      asRecord: true,
      signal,
      fetcher: async () => {
        const { data } = await fetchJsonSafe(
          `${idconvBase}/?ids=${encodeURIComponent(doi)}&format=json&tool=BaitAlHikamh`,
          {},
          { label: 'PMC ID Converter', signal, timeoutMs: 8_000 }
        );
        const pmcid = String(data?.records?.[0]?.pmcid || '').trim().toUpperCase();
        return /^PMC\d+$/.test(pmcid) ? { pmcid } : { pmcid: '' };
      },
    });
    if (conv?.pmcid) {
      const pmcResult = await fetchPmcJatsByPmcid(conv.pmcid, { cache, signal });
      if (pmcResult?.found) {
        cache?.set(cacheKey, pmcResult, 20 * 60_000);
        return pmcResult;
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    // Continue to optional-key fallbacks
  }

  // 2. Optional OpenAlex GROBID TEI XML path
  const oaKey = (process.env.OPENALEX_API_KEY || '').trim();
  if (oaKey) {
    try {
      const oaBase = resolveConnectorBaseUrl('OPENALEX_API_URL', 'https://api.openalex.org');
      const { record: oaRes } = await withConnectorResilience({
        id: 'openalex_ft',
        cache,
        cacheKey: `oa:ft:doi:${doi.toLowerCase()}`,
        ttlMs: 20 * 60_000,
        asRecord: true,
        signal,
        fetcher: async () => {
          const { data: work } = await fetchJsonSafe(
            `${oaBase}/works/https://doi.org/${encodeURIComponent(doi)}?select=id,title,doi,has_content,content_urls&api_key=${encodeURIComponent(oaKey)}`,
            {},
            { label: 'OpenAlex', secretToRedact: oaKey, signal, timeoutMs: 10_000 }
          );
          const teiUrl = work?.has_content?.grobid_xml ? String(work?.content_urls?.grobid_xml || '').trim() : '';
          if (!teiUrl || !isAllowedOpenAlexContentUrl(teiUrl)) return { found: false };
          const separator = teiUrl.includes('?') ? '&' : '?';
          const { text: teiXml } = await fetchTextWithAllowedHosts(
            `${teiUrl}${separator}api_key=${encodeURIComponent(oaKey)}`,
            isAllowedOpenAlexContentUrl,
            {},
            { label: 'OpenAlex Fulltext', secretToRedact: oaKey, signal, timeoutMs: 14_000, maxBytes: 1_800_000 }
          );
          const parsedText = extractGrobidTeiFullText(teiXml, { maxChars: DEFAULT_MAX_CHARS });
          if (!parsedText || parsedText.length < 150) return { found: false };
          return {
            found: true,
            text: parsedText,
            fullTextSource: 'openalex_tei',
            openalexId: String(work.id || '').split('/').pop() || '',
          };
        },
      });
      if (oaRes?.found) {
        cache?.set(cacheKey, oaRes, 20 * 60_000);
        return oaRes;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      // Continue to CORE fallback
    }
  }

  // 3. Optional CORE API v3 fullText path
  const coreKey = (process.env.CORE_API_KEY || '').trim();
  if (coreKey) {
    try {
      const coreBase = resolveConnectorBaseUrl('CORE_API_URL', 'https://api.core.ac.uk/v3');
      const { record: coreRes } = await withConnectorResilience({
        id: 'core_ft',
        cache,
        cacheKey: `core:ft:doi:${doi.toLowerCase()}`,
        ttlMs: 20 * 60_000,
        minIntervalMs: 250,
        asRecord: true,
        signal,
        fetcher: async () => {
          const params = new URLSearchParams({
            q: `doi:"${doi}"`,
            limit: '1',
          });
          const { data } = await fetchJsonSafe(
            `${coreBase}/search/works?${params.toString()}`,
            { headers: { Authorization: `Bearer ${coreKey}` } },
            { label: 'CORE', secretToRedact: coreKey, signal, timeoutMs: 12_000 }
          );
          const work = Array.isArray(data?.results) ? data.results[0] : null;
          const rawFt = decodeHtmlEntities(String(work?.fullText || '')).replace(/\r\n/g, '\n').trim();
          if (!rawFt || rawFt.length < 120 || CORE_UNAVAILABLE_RE.test(rawFt)) {
            return { found: false };
          }
          return {
            found: true,
            text: trimAtBoundary(rawFt, DEFAULT_MAX_CHARS),
            fullTextSource: 'core_fulltext',
            coreId: work?.id ? String(work.id) : '',
          };
        },
      });
      if (coreRes?.found) {
        cache?.set(cacheKey, coreRes, 20 * 60_000);
        return coreRes;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  const miss = { found: false };
  cache?.set(cacheKey, miss, 5 * 60_000);
  return miss;
}

export { trimAtBoundary };
