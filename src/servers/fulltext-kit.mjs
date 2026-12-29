import { resolveConnectorBaseUrl } from '../core/config.mjs';
import {
  decodeHtmlEntities,
  extractXmlBlocks,
  extractXmlTagText,
  fetchJsonSafe,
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

  const frontXml = extractBalancedInnerBlocks(raw, ['front', 'book-meta'])[0]?.inner || raw;
  const title = extractXmlTagText(frontXml, 'article-title') || extractXmlTagText(frontXml, 'book-title');
  const author = extractJatsAuthors(frontXml);
  const year = extractJatsYear(frontXml);
  const venue = extractXmlTagText(frontXml, 'journal-title') || extractXmlTagText(frontXml, 'publisher-name');
  const abstractBlock = extractBalancedInnerBlocks(frontXml, ['abstract'])[0]?.inner || '';
  const abstractParas = extractBalancedInnerBlocks(abstractBlock, ['p'], ['title'])
    .map((b) => stripHtmlAndXml(b.inner))
    .filter(Boolean);
  const abstract = (abstractParas.length ? abstractParas.join('\n\n') : stripHtmlAndXml(abstractBlock)).trim();

  const bodyBlocks = extractBalancedInnerBlocks(raw, ['body'], ['back', 'ref-list']);
  const bodyBlock = bodyBlocks.length
    ? bodyBlocks.map((b) => b.inner).join('\n')
    : (extractBalancedInnerBlocks(raw, ['book-body'], ['back', 'ref-list'])[0]?.inner || '');
  const cleanedBody = removeTagBlocksCaseInsensitive(bodyBlock, ['ref-list', 'ack', 'fn-group', 'floats-group']);

  const pieces = [];
  if (abstract) pieces.push(`## Abstract\n${abstract}`);

function serializeJatsTablesAndFormulas(bodyBlock, maxTables = 4) {
  const out = [];
  const tableBlocks = extractBalancedInnerBlocks(bodyBlock, ['table-wrap']).slice(0, maxTables);
  for (const tb of tableBlocks) {
    const label = extractXmlTagText(tb.inner, 'label');
    const caption = extractXmlTagText(tb.inner, 'caption');
    const rowBlocks = extractBalancedInnerBlocks(tb.inner, ['tr']).slice(0, 12);
    const rows = rowBlocks.map((rb) => {
      const cells = extractBalancedInnerBlocks(rb.inner, ['th', 'td'])
        .map((c) => stripHtmlAndXml(c.inner).replace(/\|/g, '/').replace(/\s+/g, ' ').trim());
      return cells.length ? `| ${cells.join(' | ')} |` : '';
    }).filter(Boolean);
    if (rows.length || caption) {
      const head = [label, caption].filter(Boolean).join(': ');
      const tableText = trimAtBoundary([head ? `### ${head}` : '', ...rows].filter(Boolean).join('\n'), 1200);
      if (tableText) out.push(tableText);
    }
  }
  const formulaBlocks = extractBalancedInnerBlocks(bodyBlock, ['disp-formula']).slice(0, 6);
  for (const fb of formulaBlocks) {
    const label = extractXmlTagText(fb.inner, 'label');
    const tex = extractXmlTagText(fb.inner, 'tex-math') || stripHtmlAndXml(fb.inner);
    const cleaned = tex.replace(/\s+/g, ' ').trim();
    if (cleaned) out.push(`[Formula${label ? ` ${label}` : ''}: ${cleaned.slice(0, 300)}]`);
  }
  return out;
}

  const lines = extractStructuredTitleAndParas(cleanedBody, {
    headingTags: ['title'],
    paraTags: ['p'],
    skipTags: ['ref-list', 'caption', 'fig', 'table-wrap', 'disp-formula'],
  });
  for (const line of lines) pieces.push(line);
  for (const extra of serializeJatsTablesAndFormulas(cleanedBody)) pieces.push(extra);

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
  const absBlock = extractBalancedTagByClass(cleaned, 'div', 'ltx_abstract');
  if (absBlock) {
    const absText = stripHtmlAndXml(absBlock.inner).replace(/^Abstract\s*[:.]?\s*/i, '').trim();
    if (absText) pieces.push(`## Abstract\n${absText}`);
    cleaned = `${cleaned.slice(0, absBlock.start)} ${cleaned.slice(absBlock.end)}`;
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
  const withoutBibr = sectionScope
    .replace(/<ref\b[^>]*\btype\s*=\s*["']bibr["'][^>]*\/>/gi, ' ')
    .replace(/<ref\b[^>]*\btype\s*=\s*["']bibr["'][^>]*>[\s\S]*?<\/ref>/gi, ' ');
  const cleanedScope = removeTagBlocksCaseInsensitive(withoutBibr, ['back', 'listbibl', 'figure', 'formula']);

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

const GUTENBERG_START_RE = /\*{3}\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*{3}/i;
const GUTENBERG_END_RE = /\*{3}\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*{3}/i;
const BOOK_HEADING_LINE_RE = /^(?:CHAPTER|BOOK|PART|SECTION|ACT|LETTER|CANTO|LECTURE|VOLUME)\s+(?:[IVXLCDM\d]+|[A-Z][A-Za-z-]+)\b[^\n]{0,100}$/i;
const MATHJAX_MACRO_RE = /\\(?:newcommand|renewcommand|DeclareMathOperator|providecommand)\b/;

export function cleanGutenbergPlainText(rawText, { query = '', maxChars = DEFAULT_MAX_CHARS } = {}) {
  let text = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  if (!text.trim()) return '';

  const startMatch = GUTENBERG_START_RE.exec(text);
  if (startMatch) {
    text = text.slice(startMatch.index + startMatch[0].length);
  }
  const endMatch = GUTENBERG_END_RE.exec(text);
  if (endMatch) {
    text = text.slice(0, endMatch.index);
  }

  const lines = text.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trim());
  const paragraphs = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    const joined = buf.join(' ').replace(/\s+/g, ' ').trim();
    buf = [];
    if (joined) paragraphs.push(joined);
  };

  for (const line of lines) {
    if (!line) {
      flush();
      continue;
    }
    if (BOOK_HEADING_LINE_RE.test(line) && !/[.!?]$/.test(line)) {
      flush();
      paragraphs.push(`## ${line}`);
      continue;
    }
    buf.push(line);
    if (buf.join(' ').length > 1_100) flush();
  }
  flush();

  const cleaned = dedupeSequential(paragraphs).join('\n\n');
  if (!cleaned) return '';
  return String(query || '').trim()
    ? selectRelevantExcerpt(cleaned, query, maxChars)
    : trimAtBoundary(cleaned, maxChars);
}

function removeElementsByClass(html, tagNames, classPattern) {
  const tagSet = new Set(tagNames.map((t) => t.toLowerCase()));
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9:_-]*)(?:\s[^>]*)?\/?>/g;
  const classRe = new RegExp(`class\\s*=\\s*["'][^"']*(?:${classPattern})[^"']*["']`, 'i');
  const out = [];
  let cursor = 0;
  let skipTag = null;
  let skipDepth = 0;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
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

    if (!isClose && !isSelfClose && tagSet.has(localName) && classRe.test(full)) {
      out.push(html.slice(cursor, match.index));
      skipTag = localName;
      skipDepth = 1;
    }
  }
  if (!skipTag) out.push(html.slice(cursor));
  return out.join(' ');
}

function extractBalancedTagByClass(html, tagName, classToken) {
  const openRe = new RegExp(`<${tagName}\\b[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${classToken}\\b[^"']*["'][^>]*>`, 'i');
  const m = openRe.exec(html);
  if (!m) return null;
  const start = m.index;
  const startInner = start + m[0].length;
  const tagRe = new RegExp(`<\\/?${tagName}(?:\\s[^>]*)?\\/?>`, 'gi');
  tagRe.lastIndex = startInner;
  let depth = 1;
  let tok;
  while ((tok = tagRe.exec(html)) !== null) {
    const full = tok[0];
    if (full.endsWith('/>')) continue;
    if (full.startsWith('</')) {
      depth -= 1;
      if (depth === 0) {
        return { start, end: tok.index + full.length, inner: html.slice(startInner, tok.index) };
      }
    } else {
      depth += 1;
    }
  }
  return { start, end: html.length, inner: html.slice(startInner) };
}

function extractBalancedSectionByClass(html, classToken) {
  return extractBalancedTagByClass(html, 'section', classToken)?.inner || '';
}

function normalizeWikimediaPoetryBlocks(html) {
  let out = String(html || '');
  const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // Arabic Wikisource renders classical verses as <div class="abyat-wrapper"><div class="abyat-sdr">...</div><div class="abyat-ajz">...</div></div>
  let guard = 0;
  while (guard++ < 40) {
    const block = extractBalancedTagByClass(out, 'div', 'abyat-wrapper');
    if (!block) break;
    const cellRe = /<div\b[^>]*\bclass\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/div>/gi;
    const lines = [];
    let pendingSdr = '';
    let m;
    while ((m = cellRe.exec(block.inner)) !== null) {
      const cls = m[1] || '';
      const txt = stripHtmlAndXml(m[2] || '');
      if (!txt) continue;
      if (/\babyat-sdr\b/i.test(cls)) {
        if (pendingSdr) lines.push(pendingSdr);
        pendingSdr = txt;
      } else if (/\babyat-ajz\b/i.test(cls)) {
        if (pendingSdr) {
          lines.push(`${pendingSdr} — ${txt}`);
          pendingSdr = '';
        } else {
          lines.push(txt);
        }
      } else if (!/\babyat-tadweer\b/i.test(cls)) {
        if (pendingSdr) {
          lines.push(pendingSdr);
          pendingSdr = '';
        }
        lines.push(txt);
      }
    }
    if (pendingSdr) lines.push(pendingSdr);
    const replacement = lines.length
      ? lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')
      : '';
    out = `${out.slice(0, block.start)}${replacement}${out.slice(block.end)}`;
  }

  // Standard MediaWiki <div class="poem"> uses <br /> between verse lines inside <p>
  let poemGuard = 0;
  let searchFrom = 0;
  while (poemGuard++ < 40) {
    const sub = out.slice(searchFrom);
    const block = extractBalancedTagByClass(sub, 'div', 'poem');
    if (!block) break;
    const absStart = searchFrom + block.start;
    const absEnd = searchFrom + block.end;
    const rawLines = block.inner
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .split('\n')
      .map((part) => stripHtmlAndXml(part))
      .filter(Boolean);
    const replacement = rawLines.length
      ? rawLines.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')
      : '';
    out = `${out.slice(0, absStart)}${replacement}${out.slice(absEnd)}`;
    searchFrom = absStart + replacement.length;
  }

  return out;
}

export function extractWikimediaParsedHtmlText(html, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const raw = String(html || '');
  if (!raw.trim()) return '';

  let cleaned = removeTagBlocksCaseInsensitive(raw, ['style', 'script', 'noscript', 'svg', 'figure']);
  cleaned = removeElementsByClass(cleaned, ['table'], '\\b(?:navbox|infobox|metadata|ambox|sistersitebox|mbox-small)\\b');
  cleaned = removeElementsByClass(cleaned, ['div', 'span'], '\\b(?:mw-editsection|ws-noexport|wst-header|noprint|reference)\\b');
  cleaned = normalizeWikimediaPoetryBlocks(cleaned);

  const pieces = extractStructuredTitleAndParas(cleaned, {
    headingTags: ['h1', 'h2', 'h3', 'h4'],
    paraTags: ['p', 'dd', 'li'],
    skipTags: ['style', 'script', 'table', 'figure'],
  }).filter((line) => line.length >= 2);

  if (pieces.length === 0) {
    const fallback = stripHtmlAndXml(cleaned);
    return fallback ? trimAtBoundary(fallback, maxChars) : '';
  }
  return trimAtBoundary(dedupeSequential(pieces).join('\n\n'), maxChars);
}

export function extractLibreTextsHtmlFullText(html, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const raw = String(html || '');
  if (!raw.trim()) return '';

  let cleaned = removeTagBlocksCaseInsensitive(raw, ['script', 'style', 'nav', 'header', 'footer', 'svg', 'noscript', 'aside', 'annotation', 'mjx-assistive-mml']);
  const container = extractBalancedSectionByClass(cleaned, 'mt-content-container')
    || extractBalancedInnerBlocks(cleaned, ['article', 'main', 'body'])[0]?.inner
    || cleaned;

  const trimmedContainer = removeTagBlocksCaseInsensitive(container, ['script', 'style', 'nav', 'header', 'footer', 'svg', 'noscript', 'aside', 'annotation', 'mjx-assistive-mml']);
  const pieces = extractStructuredTitleAndParas(trimmedContainer, {
    headingTags: ['h1', 'h2', 'h3', 'h4'],
    paraTags: ['p', 'li'],
    skipTags: ['nav', 'aside', 'figure', 'script', 'style'],
  }).filter((line) => {
    if (!line) return false;
    if (MATHJAX_MACRO_RE.test(line)) return false;
    if (line.startsWith('## ')) return line.length > 4 && line.length <= 160;
    return line.length >= 18;
  });

  return trimAtBoundary(dedupeSequential(pieces).join('\n\n'), maxChars);
}

function flattenOpenStaxTree(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  const slug = String(node.slug || '').trim();
  const title = stripHtmlAndXml(node.title || '');
  const children = Array.isArray(node.contents) ? node.contents : [];
  if (children.length > 0) {
    for (const child of children) flattenOpenStaxTree(child, out);
  } else if (slug && /^[a-z0-9-]{1,100}$/.test(slug) && title) {
    out.push({ title, slug });
  }
  return out;
}

function extractBalancedJsonObject(str, startIdx) {
  let idx = startIdx;
  while (idx < str.length && /\s/.test(str[idx])) idx += 1;
  if (str[idx] !== '{') return '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = idx; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return str.slice(idx, i + 1);
    }
  }
  return '';
}

export function extractOpenStaxPageData(html, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const raw = String(html || '');
  if (!raw.trim()) return { bookTitle: '', sections: [], text: '' };

  let bookTitle = '';
  let sections = [];
  const markerRe = /window\.__PRELOADED_STATE__\s*=\s*/;
  const markerMatch = markerRe.exec(raw);
  if (markerMatch) {
    const jsonStart = markerMatch.index + markerMatch[0].length;
    const scriptEnd = raw.indexOf('</script>', jsonStart);
    const sliceEnd = scriptEnd !== -1 ? scriptEnd : raw.length;
    const scriptTail = raw.slice(jsonStart, sliceEnd);
    const jsonStr = extractBalancedJsonObject(scriptTail, 0)
      || scriptTail.trim().replace(/;\s*(?:\/\/[^\n]*)?$/, '').replace(/;$/, '');
    if (jsonStr) {
      try {
        const parsed = JSON.parse(jsonStr);
        bookTitle = stripHtmlAndXml(parsed?.content?.book?.title || '');
        const tree = parsed?.content?.book?.tree;
        if (tree) sections = flattenOpenStaxTree(tree, []);
      } catch {
        // Ignore malformed preloaded state and still parse <main> HTML
      }
    }
  }

  let cleaned = removeTagBlocksCaseInsensitive(raw, ['script', 'style', 'nav', 'header', 'footer', 'svg', 'noscript', 'annotation', 'mjx-assistive-mml']);
  const mainInner = extractBalancedInnerBlocks(cleaned, ['main'])[0]?.inner || cleaned;
  cleaned = removeTagBlocksCaseInsensitive(mainInner, ['script', 'style', 'nav', 'header', 'footer', 'svg', 'noscript', 'annotation', 'mjx-assistive-mml']);

  const pieces = extractStructuredTitleAndParas(cleaned, {
    headingTags: ['h1', 'h2', 'h3', 'h4'],
    paraTags: ['p', 'li'],
    skipTags: ['figure', 'table', 'nav', 'script', 'style'],
  }).filter((line) => (line.startsWith('## ') ? line.length > 3 : line.length >= 20));

  return {
    bookTitle,
    sections,
    text: trimAtBoundary(dedupeSequential(pieces).join('\n\n'), maxChars),
  };
}

const REVERSED_AR_STOPWORDS_RE = /(?:^|\s)(?:نم|يف|ىلع|ىلإ|نأ|يتلا|يذلا)(?=\s|$)/g;
const FORWARD_AR_STOPWORDS_RE = /(?:^|\s)(?:من|في|على|إلى|أن|هذه|التي|الذي)(?=\s|$)/g;
const BIDI_ARTIFACTS_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\u00AD]/g;
const COMBINING_MARKS_RE = /\p{M}/gu;
const MIRRORED_BRACKETS = new Map([
  ['(', ')'], [')', '('],
  ['[', ']'], [']', '['],
  ['{', '}'], ['}', '{'],
  ['<', '>'], ['>', '<'],
  ['«', '»'], ['»', '«'],
]);

function classifyOcrToken(tok) {
  const stripped = String(tok || '').replace(/^[.,،؛:!?()[\]«»"'“”‘’–—-]+|[.,،؛:!?()[\]«»"'“”‘’–—-]+$/g, '');
  if (!stripped) return { kind: 'punct', len: 0, isLatin: false };
  const base = stripped.replace(COMBINING_MARKS_RE, '');
  if (!base) return { kind: 'punct', len: 0, isLatin: false };
  const letters = (base.match(/\p{L}/gu) || []).length;
  const digits = (base.match(/\p{N}/gu) || []).length;
  const latLetters = (base.match(/[A-Za-z]/g) || []).length;
  const hasBadSymbol = /[\\^~|`<>={}]/.test(base);
  if (letters === 0) {
    if (digits > 0 && base.length <= 5 && !hasBadSymbol) {
      return { kind: 'number', len: base.length, isLatin: false };
    }
    return { kind: 'noise', len: base.length, isLatin: false };
  }
  if (hasBadSymbol || (digits > 0 && letters > 0)) {
    return { kind: 'noise', len: base.length, isLatin: latLetters > 0 };
  }
  if (base.length === 1 && letters === 1) {
    return { kind: 'single', len: 1, isLatin: latLetters === 1 };
  }
  if (letters >= 2 && letters / base.length >= 0.75) {
    return { kind: 'word', len: letters, isLatin: latLetters >= letters * 0.8 };
  }
  return { kind: 'noise', len: base.length, isLatin: latLetters > 0 };
}

function isShortLatinGibberish(stats) {
  const total = stats.word + stats.single + stats.noise;
  if (total < 5) return false;
  if ((stats.latWord + stats.latSingle) < total * 0.6) return false;
  return stats.maxWordLen <= 3 && (stats.shortLat + stats.noise) / total >= 0.45;
}

export function scoreOcrReadability(text) {
  const raw = String(text || '').replace(BIDI_ARTIFACTS_RE, '').normalize('NFKC').trim();
  if (!raw) return { score: 0, level: 'low', isReversedArabic: false };

  const tokens = raw.split(/\s+/).filter(Boolean);
  if (!tokens.length) return { score: 0, level: 'low', isReversedArabic: false };

  let cleanWordCount = 0;
  let singleCharCount = 0;
  let garbledCount = 0;
  let latWord = 0;
  let latSingle = 0;
  let shortLat = 0;
  let maxWordLen = 0;
  for (const tok of tokens) {
    const cls = classifyOcrToken(tok);
    if (cls.kind === 'punct' || cls.kind === 'number') continue;
    if (cls.kind === 'noise') {
      garbledCount += 1;
      continue;
    }
    if (cls.kind === 'single') {
      singleCharCount += 1;
      if (cls.isLatin) {
        latSingle += 1;
        shortLat += 1;
      }
      continue;
    }
    cleanWordCount += 1;
    if (cls.len > maxWordLen) maxWordLen = cls.len;
    if (cls.isLatin) {
      latWord += 1;
      if (cls.len <= 2) shortLat += 1;
    }
  }

  const denom = Math.max(1, cleanWordCount + singleCharCount + garbledCount);
  const cleanRatio = cleanWordCount / denom;
  const fragmentPenalty = Math.max(0, singleCharCount / denom - 0.12) * 0.65;
  const garblePenalty = (garbledCount / denom) * 0.55;
  const gibberishPenalty = isShortLatinGibberish({
    word: cleanWordCount,
    single: singleCharCount,
    noise: garbledCount,
    latWord,
    latSingle,
    shortLat,
    maxWordLen,
  }) ? 0.45 : 0;
  const score = Math.max(0, Math.min(1, cleanRatio - fragmentPenalty - garblePenalty - gibberishPenalty));

  const stopwordText = raw.replace(COMBINING_MARKS_RE, '');
  const reversedCount = (stopwordText.match(REVERSED_AR_STOPWORDS_RE) || []).length;
  const forwardCount = (stopwordText.match(FORWARD_AR_STOPWORDS_RE) || []).length;
  const isReversedArabic = reversedCount >= 3 && reversedCount > forwardCount * 2;

  const adjustedScore = isReversedArabic ? Math.min(score, 0.35) : score;
  const level = adjustedScore >= 0.72 ? 'high' : (adjustedScore >= 0.45 ? 'medium' : 'low');
  return { score: adjustedScore, level, isReversedArabic };
}

function maybeReverseArabicLine(line) {
  const norm = String(line || '').normalize('NFKC');
  const arChars = (norm.match(/[\u0600-\u06FF]/g) || []).length;
  const latChars = (norm.match(/[A-Za-z]/g) || []).length;
  if (arChars < 8 || arChars < latChars * 2) return norm;
  // Reverse by grapheme clusters (base + combining marks) and swap mirrored brackets
  const clusters = Array.from(norm.matchAll(/.\p{M}*/gu), (m) => m[0]);
  const reversedClusters = clusters.reverse().map((c) => (c.length === 1 ? (MIRRORED_BRACKETS.get(c) ?? c) : c));
  // Preserve embedded Latin/digit runs in forward order (e.g. 1924, 3.14, OpenAI)
  const reversed = reversedClusters
    .join('')
    .replace(/[A-Za-z0-9]+(?:[.,:/-][A-Za-z0-9]+)*/g, (run) => [...run].reverse().join(''));
  const beforeNoMarks = norm.replace(COMBINING_MARKS_RE, '');
  const afterNoMarks = reversed.replace(COMBINING_MARKS_RE, '');
  const fwdBefore = (beforeNoMarks.match(FORWARD_AR_STOPWORDS_RE) || []).length;
  const fwdAfter = (afterNoMarks.match(FORWARD_AR_STOPWORDS_RE) || []).length;
  const revBefore = (beforeNoMarks.match(REVERSED_AR_STOPWORDS_RE) || []).length;
  const revAfter = (afterNoMarks.match(REVERSED_AR_STOPWORDS_RE) || []).length;
  return (fwdAfter > fwdBefore || revAfter < revBefore) ? reversed : norm;
}

function collapseOcrFragmentRuns(line) {
  // Restrict to single-letter OCR noise runs so numeric/math runs like "1 2 3 4 5" or "a + b = c" stay intact
  return line.replace(/(?:^|\s)(?:\p{L}\s+){4,}\p{L}(?=\s|$)/gu, ' ').replace(/\s+/g, ' ').trim();
}

function isReadableOcrLine(line) {
  if (!line) return true;
  if (/^[-_=*.~•·]{3,}$/.test(line)) return false;
  if (/^(?:page\s+)?\d{1,5}(?:\s+of\s+\d{1,5})?$/i.test(line)) return false;
  const base = line.replace(COMBINING_MARKS_RE, '');
  const letters = (base.match(/\p{L}/gu) || []).length;
  if (letters < 3) return false;
  const nonSpace = base.replace(/\s+/g, '').length;
  if (nonSpace > 0 && letters / nonSpace < 0.45) return false;

  const rawTokens = line.split(/\s+/).filter(Boolean);
  let word = 0;
  let single = 0;
  let noise = 0;
  let latWord = 0;
  let latSingle = 0;
  let shortLat = 0;
  let maxWordLen = 0;
  for (const tok of rawTokens) {
    const cls = classifyOcrToken(tok);
    if (cls.kind === 'punct' || cls.kind === 'number') continue;
    if (cls.kind === 'noise') {
      noise += 1;
    } else if (cls.kind === 'single') {
      single += 1;
      if (cls.isLatin) {
        latSingle += 1;
        shortLat += 1;
      }
    } else {
      word += 1;
      if (cls.len > maxWordLen) maxWordLen = cls.len;
      if (cls.isLatin) {
        latWord += 1;
        if (cls.len <= 2) shortLat += 1;
      }
    }
  }
  const total = word + single + noise;
  if (total >= 4 && (noise + single) / total >= 0.35) return false;
  if (isShortLatinGibberish({ word, single, noise, latWord, latSingle, shortLat, maxWordLen })) return false;
  return true;
}

const COMMERCIAL_ORDER_SIGNAL_RE = /\b(?:order\s+form|subscription\s+rates?|annual\s+subscription|i\s+enclose\s*[£$€]|postal\s+order|cheques?\s+payable\s+to|checks?\s+payable\s+to|send\s+(?:this\s+)?(?:coupon|form)\s+to|alternative\s+press\s+center|return\s+this\s+form|postage\s+included)\b/i;

export function stripBoilerplateAndOrderForms(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!raw.trim()) return '';

  const isStandaloneOrderHeader = (line) => /^\s*['‘"“]?\s*(?:order\s+form|subscription\s+form|subscription\s+rates?)\s*['’"”]?\s*$/i.test(line);
  const isDottedTocLine = (line) => /\.{4,}\s*[\d٠-٩]+\s*$/.test(line) || /\b\d{1,3}\s+\d{2,3}[\]\)}؟?!#]{1,3}/.test(line);

  const blocks = raw.split(/\n{2,}/);
  const kept = [];
  let inOrderFormBlock = false;
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;

    // Standalone order-form / subscription block
    const hasOrderHeader = lines.some(isStandaloneOrderHeader);
    const signalMatches = block.match(new RegExp(COMMERCIAL_ORDER_SIGNAL_RE.source, 'gi')) || [];
    const distinctSignals = new Set(signalMatches.map((m) => m.toLowerCase().replace(/\s+/g, ' '))).size;
    if (hasOrderHeader || distinctSignals >= 2) {
      inOrderFormBlock = true;
      continue;
    }
    if (inOrderFormBlock && (distinctSignals >= 1 || /\b(?:baltimore|london|p\.?o\.?\s*box|zip\s*code|postcode|subscriptions?)\b/i.test(block))) {
      continue;
    }
    inOrderFormBlock = false;

    const cleanedLines = lines.filter((line) => {
      if (isDottedTocLine(line)) return false;
      // Drop lines packed with garbled OCR brackets/digits/punctuation (e.g. "87 053]6؟", "1ططمخلطء")
      const nonSpace = line.replace(/\s+/g, '');
      if (nonSpace.length >= 6) {
        const letters = (nonSpace.match(/\p{L}/gu) || []).length;
        const weirdPunct = (nonSpace.match(/[\[\]{}|\\^~<>`»«؟©]/g) || []).length;
        if (weirdPunct >= 2 && letters / nonSpace.length < 0.65) return false;
      }
      return true;
    });
    if (cleanedLines.length) kept.push(cleanedLines.join('\n'));
  }
  return kept.join('\n\n').trim();
}

function cleanOcrPageParagraphs(pageRaw) {
  const preCleaned = stripBoilerplateAndOrderForms(pageRaw);
  const normalized = String(preCleaned || '')
    .replace(/^\uFEFF/, '')
    .replace(BIDI_ARTIFACTS_RE, '')
    .normalize('NFKC')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  if (!normalized.trim()) return [];

  let lines = normalized
    .split('\n')
    .map((line) => collapseOcrFragmentRuns(line.replace(/[ \t]+/g, ' ').trim()))
    .filter(isReadableOcrLine);

  const rawReadability = scoreOcrReadability(lines.join('\n'));
  if (rawReadability.isReversedArabic) {
    lines = lines.map((line) => (line ? maybeReverseArabicLine(line) : line));
  }

  const paragraphs = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    const joined = buf.join(' ').replace(/\s+/g, ' ').trim();
    buf = [];
    if (joined.length >= 10) paragraphs.push(joined);
  };
  for (const line of lines) {
    if (!line) flush();
    else {
      buf.push(line);
      if (buf.join(' ').length > 900) flush();
    }
  }
  flush();
  return dedupeSequential(paragraphs);
}

export function extractInternetArchiveOcrWithPage(rawText, { query = '', maxChars = DEFAULT_MAX_CHARS } = {}) {
  const raw = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!raw.trim()) return { text: '', matchedPage: null };

  const hasFormFeeds = raw.includes('\f');
  const rawPages = hasFormFeeds ? raw.split('\f') : [raw];
  const entries = [];
  let prevPara = '';
  for (let leaf = 0; leaf < rawPages.length; leaf++) {
    const paras = cleanOcrPageParagraphs(rawPages[leaf]);
    for (const para of paras) {
      if (para === prevPara) continue;
      prevPara = para;
      entries.push({ text: para, leafPage: hasFormFeeds ? leaf : null });
    }
  }
  if (!entries.length) return { text: '', matchedPage: null };

  const terms = extractQueryTerms(query);
  const scoredEntries = entries.map((e, idx) => {
    const lower = e.text.toLowerCase();
    let termScore = 0;
    for (const term of terms) {
      if (lower.includes(term)) {
        const occurrences = lower.split(term).length - 1;
        termScore += Math.min(occurrences, 4) * 2;
      }
    }
    const readability = scoreOcrReadability(e.text);
    const qualityBonus = readability.level === 'high' ? 3 : (readability.level === 'medium' ? 0 : -6);
    return { idx, entry: e, termScore, quality: readability.score, score: termScore + qualityBonus, len: e.text.length };
  });

  const hasTermMatch = terms.length > 0 && scoredEntries.some((s) => s.termScore > 0 && s.quality >= 0.35);
  if (hasTermMatch) {
    const ranked = [...scoredEntries]
      .filter((s) => s.quality >= 0.35)
      .sort((a, b) => (b.termScore - a.termScore) || (b.quality - a.quality) || (a.idx - b.idx));
    const best = ranked[0];
    const selectedIdxs = new Set([best.idx]);
    let used = Math.min(best.len, maxChars);
    for (const cand of ranked.slice(1)) {
      if (used >= maxChars - 40) break;
      if (cand.quality < 0.45 && cand.termScore === 0) continue;
      if (cand.len + 12 <= maxChars - used) {
        selectedIdxs.add(cand.idx);
        used += cand.len + 12;
      }
    }
    const ordered = [...selectedIdxs].sort((a, b) => a - b);
    const firstIsCover = ordered[0] !== best.idx && (
      scoredEntries[ordered[0]].termScore === 0 || scoredEntries[ordered[0]].quality < 0.72
    );
    const finalOrder = firstIsCover
      ? [best.idx, ...ordered.filter((i) => i !== best.idx)]
      : ordered;
    const selectedText = trimAtBoundary(finalOrder.map((i) => entries[i].text).join('\n\n'), maxChars);
    return {
      text: selectedText,
      matchedPage: hasFormFeeds && Number.isInteger(best.entry.leafPage) ? best.entry.leafPage : null,
    };
  }

  const startIdx = scoredEntries.findIndex((s) => s.len >= 120 && s.quality >= 0.72);
  const effectiveStart = startIdx >= 0 ? startIdx : 0;
  const selectedText = trimAtBoundary(entries.slice(effectiveStart).map((e) => e.text).join('\n\n'), maxChars);
  const firstLeaf = entries[effectiveStart]?.leafPage;
  return {
    text: selectedText,
    matchedPage: hasFormFeeds && Number.isInteger(firstLeaf) ? firstLeaf : null,
  };
}

export function cleanInternetArchiveOcrText(rawText, { query = '', maxChars = DEFAULT_MAX_CHARS } = {}) {
  return extractInternetArchiveOcrWithPage(rawText, { query, maxChars }).text;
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

export function selectRelevantExcerpt(fullText, query = '', maxChars = 6_000, { skipCoverOpening = false } = {}) {
  const text = String(fullText || '').trim();
  if (text.length <= maxChars && !skipCoverOpening) return text;

  const sections = splitIntoSections(text);
  if (sections.length <= 1) return trimAtBoundary(text, maxChars);

  const terms = extractQueryTerms(query);

  if (skipCoverOpening) {
    const scoredAll = sections.map((sec, idx) => {
      const lower = sec.content.toLowerCase();
      const headingLower = sec.heading.toLowerCase();
      let termScore = 0;
      if (HIGH_SIGNAL_HEADING_RE.test(headingLower)) termScore += 6;
      for (const term of terms) {
        if (headingLower.includes(term)) termScore += 4;
        if (lower.includes(term)) {
          const occurrences = lower.split(term).length - 1;
          termScore += Math.min(occurrences, 4) * 2;
        }
      }
      const readability = scoreOcrReadability(sec.content);
      const qualityBonus = readability.level === 'high' ? 3 : (readability.level === 'medium' ? 0 : -6);
      return { idx, termScore, quality: readability.score, score: termScore + qualityBonus, len: sec.content.length };
    });

    const hasTermMatch = terms.length > 0 && scoredAll.some((s) => s.termScore > 0);
    if (hasTermMatch) {
      const picked = [...scoredAll]
        .sort((a, b) => (b.score - a.score) || (b.quality - a.quality) || (a.idx - b.idx));
      const selected = new Set();
      let used = 0;
      for (const cand of picked) {
        if (used >= maxChars - 40) break;
        if (cand.score <= -5 && selected.size > 0) continue;
        if (selected.size === 0 || cand.len + 12 <= maxChars - used) {
          selected.add(cand.idx);
          used += Math.min(cand.len, maxChars) + 12;
        }
      }
      const ordered = [...selected].sort((a, b) => a - b);
      // Put the single highest-scoring matched section first if earlier sections are low-quality cover noise
      const bestIdx = picked[0].idx;
      const reordered = (bestIdx !== ordered[0] && scoredAll[ordered[0]].quality < 0.72)
        ? [bestIdx, ...ordered.filter((i) => i !== bestIdx)]
        : ordered;
      const parts = reordered.map((idx) => sections[idx].content);
      return trimAtBoundary(parts.join('\n\n'), maxChars);
    }

    // No query terms matched: skip short or low-readability front-matter / cover sections
    const startIdx = scoredAll.findIndex((s) => s.len >= 160 && s.quality >= 0.72);
    if (startIdx > 0) {
      const sliced = sections.slice(startIdx).map((s) => s.content).join('\n\n');
      return trimAtBoundary(sliced, maxChars);
    }
    return trimAtBoundary(text, maxChars);
  }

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
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return h === 'content.openalex.org'
      || /^[a-z0-9-]+\.r2\.cloudflarestorage\.com$/.test(h)
      || /^[a-z0-9-]+\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(h)
      || h === 's3.amazonaws.com'
      || h === 'storage.googleapis.com';
  } catch {
    return false;
  }
}

function isAllowedNcbiEutilsUrl(urlStr) {
  const candidate = String(urlStr || '').trim();
  if (!candidate) return false;
  const override = (process.env.NCBI_EUTILS_API_URL || '').trim().replace(/\/$/, '');
  if (override && candidate.startsWith(`${override}/`)) return true;
  try {
    const u = new URL(candidate);
    return u.protocol === 'https:'
      && !u.username
      && !u.password
      && u.hostname.toLowerCase() === 'eutils.ncbi.nlm.nih.gov';
  } catch {
    return false;
  }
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
    fetcher: async (upstreamSignal) => {
      const { text: xml } = await fetchTextWithAllowedHosts(
        `${base}/efetch.fcgi?db=pmc&id=${encodeURIComponent(cleanPmcid)}&retmode=xml${keyParam}`,
        isAllowedNcbiEutilsUrl,
        {},
        { label: 'NCBI PMC', secretToRedact: apiKey, signal: upstreamSignal || signal, timeoutMs: 14_000, maxBytes: 1_800_000 }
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

const ARXIV_ID_SAFE_RE = /^(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/[0-9]{7})(?:v\d+)?$/;
const ARXIV_DOI_RE = /^10\.48550\/arxiv\.([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)$/i;

export function isAllowedArxivHtmlUrl(urlStr) {
  const override = (process.env.ARXIV_HTML_URL || '').trim().replace(/\/$/, '');
  if (override && String(urlStr || '').startsWith(`${override}/`)) return true;
  return /^https:\/\/(?:arxiv|browse\.arxiv)\.org\/html\/[^\s<>"]+$/.test(String(urlStr || ''));
}

export async function fetchArxivHtmlFullText(rawArxivId, { cache, signal } = {}) {
  const arxivId = String(rawArxivId || '').trim().replace(/^arxiv:/i, '');
  if (!ARXIV_ID_SAFE_RE.test(arxivId)) {
    return { found: false };
  }
  const htmlBase = resolveConnectorBaseUrl('ARXIV_HTML_URL', 'https://arxiv.org/html');
  const encodedId = encodeURIComponent(arxivId).replace(/%2F/gi, '/');
  try {
    const { record } = await withConnectorResilience({
      id: 'arxiv_html',
      cache,
      cacheKey: `arxiv:html:${arxivId.toLowerCase()}`,
      ttlMs: 20 * 60_000,
      minIntervalMs: 300,
      asRecord: true,
      signal,
      fetcher: async (upstreamSignal) => {
        const { text: html } = await fetchTextWithAllowedHosts(
          `${htmlBase}/${encodedId}`,
          isAllowedArxivHtmlUrl,
          {},
          { label: 'arXiv HTML', signal: upstreamSignal || signal, timeoutMs: 14_000, maxBytes: 1_800_000 }
        );
        const extracted = extractArxivHtmlFullText(html, { maxChars: DEFAULT_MAX_CHARS });
        if (!extracted || extracted.length < 500) {
          return { found: false };
        }
        return {
          found: true,
          arxivId,
          fullTextSource: 'arxiv_html',
          text: extracted,
        };
      },
    });
    return record || { found: false };
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err?.code === 'DISALLOWED_REDIRECT' || err?.code === 'DISALLOWED_HOST') throw err;
    return { found: false };
  }
}

export async function resolveFullTextByDoi(rawDoi, { cache, signal, skipArxivHtml = false } = {}) {
  const doi = normalizeDoi(rawDoi);
  if (!doi) return { found: false };

  const cacheKey = `ft:doi:${doi.toLowerCase()}`;
  const hit = cache?.get(cacheKey);
  if (hit) return hit;

  // 0. Keyless path for arXiv DOIs (10.48550/arXiv.<id>) -> official arXiv HTML full text
  if (!skipArxivHtml) {
    const arxivMatch = doi.match(ARXIV_DOI_RE);
    if (arxivMatch) {
      const arxivRes = await fetchArxivHtmlFullText(arxivMatch[1], { cache, signal });
      if (arxivRes?.found) {
        cache?.set(cacheKey, arxivRes, 20 * 60_000);
        return arxivRes;
      }
    }
  }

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
          const authHeaders = { Authorization: `Bearer ${oaKey}` };
          const { data: work } = await fetchJsonSafe(
            `${oaBase}/works/https://doi.org/${encodeURIComponent(doi)}?select=id,title,doi,has_content,content_urls`,
            { headers: authHeaders },
            { label: 'OpenAlex', secretToRedact: oaKey, signal, timeoutMs: 10_000 }
          );
          const teiUrl = work?.has_content?.grobid_xml ? String(work?.content_urls?.grobid_xml || '').trim() : '';
          if (!teiUrl || !isAllowedOpenAlexContentUrl(teiUrl)) return { found: false };
          const { text: teiXml } = await fetchTextWithAllowedHosts(
            teiUrl,
            isAllowedOpenAlexContentUrl,
            { headers: authHeaders },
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
      if (err?.code === 'DISALLOWED_REDIRECT' || err?.code === 'DISALLOWED_HOST') throw err;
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
          const escapedDoi = doi.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          const params = new URLSearchParams({
            q: `doi:"${escapedDoi}"`,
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
