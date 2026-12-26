export const SHAMELA_URL_RE = /^https:\/\/shamela\.ws\/book\/\d+\/\d+$/;

export function encodeUrlParens(url) {
  return String(url || '').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

export function normalizeUrlForMatch(url) {
  const encoded = encodeUrlParens(String(url || '').trim());
  if (!encoded) return '';
  const m = encoded.match(/^(https?:\/\/[^/?#]+)([^?#]*)(.*)$/i);
  if (!m) return encoded;
  const [, origin, pathname, rest] = m;
  const cleanPath = pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname;
  return `${origin}${cleanPath}${rest}`;
}

function isRangeCovered(covered, start, end) {
  for (const [s, e] of covered) {
    if (start < e && end > s) return true;
  }
  return false;
}

function trimTrailingUrlPunctuation(raw) {
  let url = String(raw || '');
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (/[.,;:!?'"»›]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (url.match(/\(/g) || []).length;
      const closes = (url.match(/\)/g) || []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
}

export function extractMarkdownLinks(text) {
  const input = String(text || '');
  const links = [];
  const covered = [];

  // 1. Inline Markdown links: [label](url), [label](url "title"), [label](<url> 'title')
  let i = 0;
  while (i < input.length) {
    const openBracket = input.indexOf('[', i);
    if (openBracket === -1) break;
    const closeBracket = input.indexOf(']', openBracket + 1);
    if (closeBracket === -1) break;
    const label = input.slice(openBracket + 1, closeBracket);
    if (label.includes('\n') || input[closeBracket + 1] !== '(') {
      i = closeBracket + 1;
      continue;
    }
    const innerStart = closeBracket + 2;
    let j = innerStart;
    while (j < input.length && (input[j] === ' ' || input[j] === '\t')) j += 1;

    let url = '';
    let valid = false;
    if (input[j] === '<') {
      const closeAngle = input.indexOf('>', j + 1);
      if (closeAngle !== -1 && !input.slice(j + 1, closeAngle).includes('\n')) {
        url = input.slice(j + 1, closeAngle).trim();
        j = closeAngle + 1;
        while (j < input.length && /\s/.test(input[j])) j += 1;
        if (input[j] === ')') {
          valid = true;
          j += 1;
        } else if (input[j] === '"' || input[j] === "'") {
          const q = input[j];
          const closeQ = input.indexOf(q, j + 1);
          if (closeQ !== -1) {
            j = closeQ + 1;
            while (j < input.length && /\s/.test(input[j])) j += 1;
            if (input[j] === ')') {
              valid = true;
              j += 1;
            }
          }
        }
      }
    } else {
      const urlStart = j;
      let depth = 1;
      let hitSpace = false;
      while (j < input.length && depth > 0) {
        const ch = input[j];
        if (/\s/.test(ch)) {
          hitSpace = true;
          break;
        }
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
        j += 1;
      }
      if (!hitSpace && depth === 0 && j > urlStart + 1) {
        url = input.slice(urlStart, j - 1).trim();
        valid = Boolean(url);
      } else if (hitSpace && j > urlStart) {
        url = input.slice(urlStart, j).trim();
        while (j < input.length && /\s/.test(input[j])) j += 1;
        const delim = input[j];
        if (delim === '"' || delim === "'" || delim === '(') {
          const closeDelim = delim === '(' ? ')' : delim;
          const endTitle = input.indexOf(closeDelim, j + 1);
          if (endTitle !== -1) {
            j = endTitle + 1;
            while (j < input.length && /\s/.test(input[j])) j += 1;
            if (input[j] === ')') {
              valid = Boolean(url);
              j += 1;
            }
          }
        } else if (delim === ')') {
          valid = Boolean(url);
          j += 1;
        }
      }
    }

    if (valid && url) {
      links.push({ label: label.trim(), url, start: openBracket, end: j });
      covered.push([openBracket, j]);
      i = j;
    } else {
      i = closeBracket + 1;
    }
  }

  // 2. Reference-style definitions: [id]: https://... (or <https://...>)
  const refDefRe = /^[ \t]{0,3}\[([^\]]+)\]:[ \t]*(?:<(https?:\/\/[^>\s]+)>|(https?:\/\/[^\s<>]+))/gim;
  let m;
  while ((m = refDefRe.exec(input)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (isRangeCovered(covered, start, end)) continue;
    const url = trimTrailingUrlPunctuation(m[2] || m[3] || '');
    if (!url) continue;
    links.push({ label: m[1].trim(), url, start, end, kind: 'reference' });
    covered.push([start, end]);
  }

  // 3. Angle-bracket autolinks: <https://...>
  const autoRe = /<(https?:\/\/[^>\s]+)>/gi;
  while ((m = autoRe.exec(input)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (isRangeCovered(covered, start, end)) continue;
    const url = m[1].trim();
    if (!url) continue;
    links.push({ label: url, url, start, end, kind: 'autolink' });
    covered.push([start, end]);
  }

  // 4. Bare URLs: https://... or http://...
  const bareRe = /https?:\/\/[^\s<>"'\[\]\u200b-\u200f]+/gi;
  while ((m = bareRe.exec(input)) !== null) {
    const start = m.index;
    const rawUrl = m[0];
    const url = trimTrailingUrlPunctuation(rawUrl);
    if (!url) continue;
    const end = start + url.length;
    if (isRangeCovered(covered, start, end)) continue;
    links.push({ label: url, url, start, end, kind: 'bare' });
    covered.push([start, end]);
  }

  links.sort((a, b) => a.start - b.start);
  return links;
}

export function parseCitationMarkdown(md) {
  if (!md || typeof md !== 'string') return null;
  const link = extractMarkdownLinks(md).find((l) => /^https?:\/\//i.test(l.url));
  if (!link) return { label: md.trim(), url: null, markdown: md.trim() };
  return { label: link.label, url: link.url, markdown: md.trim() };
}

export function isUrlAllowedByPatterns(url, patterns = [SHAMELA_URL_RE]) {
  const candidate = String(url || '').trim();
  if (!candidate || /[\s\0-\x1f<>"]/.test(candidate)) return false;
  if (/^(?:javascript|data|vbscript|file):/i.test(candidate)) return false;
  if (!candidate.startsWith('https://')) return false;
  return patterns.some((re) => {
    try {
      return re instanceof RegExp ? re.test(candidate) : new RegExp(re).test(candidate);
    } catch {
      return false;
    }
  });
}

const DANGLING_LABEL_WORDS = new Set(['و', 'أو', 'او', 'في', 'من', 'إلى', 'الى', 'عن', 'على', 'ال', 'ب', 'ل', 'مع', 'and', 'or', 'of', 'the', 'in', 'to', 'for', 'with', 'on', 'at', 'by', 'a', 'an']);

export function trimLabelAtBoundary(raw, maxChars = 80) {
  const clean = String(raw || '')
    .replace(/[[\]()\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const limit = Math.max(12, Number(maxChars) || 80);
  if (clean.length <= limit) return clean;

  // Reserve 1 char for ellipsis; avoid cutting trailing combining marks (\p{M}) from their base char
  let cutIdx = Math.max(1, limit - 1);
  while (cutIdx < clean.length && /\p{M}/u.test(clean[cutIdx])) {
    cutIdx -= 1;
  }
  const slice = clean.slice(0, cutIdx);
  const lastSpace = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('—'), slice.lastIndexOf('–'), slice.lastIndexOf('·'), slice.lastIndexOf(','));
  let trimmed = lastSpace >= Math.floor(limit * 0.55)
    ? slice.slice(0, lastSpace)
    : slice;

  trimmed = trimmed.replace(/[\s,;:،؛—–-]+$/, '').trim();
  // Strip single dangling conjunction/preposition/article fragment at the edge
  const parts = trimmed.split(/\s+/).filter(Boolean);
  while (parts.length > 1) {
    const last = parts[parts.length - 1];
    const normLast = last.replace(/[\u064B-\u065F\u0670]/g, '').toLowerCase();
    if (DANGLING_LABEL_WORDS.has(normLast) || (last.length === 1 && /[\u0600-\u06FF]/.test(last))) {
      parts.pop();
    } else {
      break;
    }
  }
  trimmed = (parts.length ? parts.join(' ') : slice).replace(/[\s,;:،؛—–-]+$/, '').trim();
  return `${trimmed || clean.slice(0, limit - 1).trim()}…`;
}

export function buildCitationMarkdown(label, url, patterns) {
  const cleanLabel = trimLabelAtBoundary(label || 'مصدر', 120) || 'مصدر';
  const normalizedUrl = url ? encodeUrlParens(String(url).trim()) : '';
  const safeUrl = normalizedUrl && isUrlAllowedByPatterns(normalizedUrl, patterns) ? normalizedUrl : null;
  return {
    label: cleanLabel,
    url: safeUrl,
    markdown: safeUrl ? `[${cleanLabel}](${safeUrl})` : cleanLabel,
  };
}

// Strict Citation Verifier: checks every Markdown link inside LLM text against both
// (a) the active connectors' strict URL allowlists and (b) actual tool-returned URLs.
export function verifyCitationsInText(answerText, verifiedUrlsSet, allowedPatterns = null, options = {}) {
  const patterns = Array.isArray(allowedPatterns) && allowedPatterns.length > 0
    ? allowedPatterns
    : [SHAMELA_URL_RE];
  const openedUrlsSet = options?.openedUrlsSet instanceof Set ? options.openedUrlsSet : null;
  const normalizedVerified = new Set();
  for (const u of verifiedUrlsSet || []) {
    const n = normalizeUrlForMatch(u);
    if (n) normalizedVerified.add(n);
  }
  const normalizedOpened = openedUrlsSet ? new Set() : null;
  if (normalizedOpened) {
    for (const u of openedUrlsSet) {
      const n = normalizeUrlForMatch(u);
      if (n) normalizedOpened.add(n);
    }
  }
  const links = extractMarkdownLinks(answerText);
  const found = [];
  const verified = [];
  const unverified = [];
  const warnings = [];
  for (const { label, url } of links) {
    const encodedUrl = encodeUrlParens(url);
    const normUrl = normalizeUrlForMatch(url);
    const item = { label, url };
    found.push(item);

    const allowed = isUrlAllowedByPatterns(url, patterns)
      || isUrlAllowedByPatterns(encodedUrl, patterns)
      || isUrlAllowedByPatterns(normUrl, patterns);
    const inTools = verifiedUrlsSet.has(url)
      || verifiedUrlsSet.has(encodedUrl)
      || Boolean(normUrl && normalizedVerified.has(normUrl));
    if (!allowed) {
      unverified.push({ ...item, reason: 'disallowed_url' });
    } else if (!inTools) {
      unverified.push({ ...item, reason: 'not_in_tool_results' });
    } else {
      verified.push(item);
      if (
        openedUrlsSet
        && !openedUrlsSet.has(url)
        && !openedUrlsSet.has(encodedUrl)
        && (!normUrl || !normalizedOpened.has(normUrl))
      ) {
        warnings.push({ ...item, reason: 'unopened_search_hit' });
      }
    }
  }
  return {
    total: found.length,
    verifiedCount: verified.length,
    unverifiedCount: unverified.length,
    verified,
    unverified,
    ...(warnings.length ? { warnings } : {}),
    allVerified: unverified.length === 0,
  };
}

export function computeRecencyMeta(citedEvidence = [], currentYear = new Date().getFullYear()) {
  const safeCurrentYear = Number.isInteger(currentYear) && currentYear >= 1900 ? currentYear : new Date().getFullYear();
  const years = [];
  for (const item of Array.isArray(citedEvidence) ? citedEvidence : []) {
    const raw = item?.year;
    if (raw === null || raw === undefined || raw === '') continue;
    const match = String(raw).match(/\b(1[5-9]\d{2}|20\d{2}|2100)\b/);
    if (!match) continue;
    const yr = Number.parseInt(match[1], 10);
    if (Number.isInteger(yr) && yr >= 1500 && yr <= safeCurrentYear + 1) {
      years.push(yr);
    }
  }
  if (!years.length) {
    return { oldestCitedYear: null, newestCitedYear: null, hasRecencyGap: false };
  }
  const oldestCitedYear = Math.min(...years);
  const newestCitedYear = Math.max(...years);
  return {
    oldestCitedYear,
    newestCitedYear,
    hasRecencyGap: Boolean(newestCitedYear && (safeCurrentYear - newestCitedYear > 8)),
  };
}

export function countUncitedParagraphs(answerText = '') {
  const blocks = String(answerText || '')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  let uncited = 0;
  for (const block of blocks) {
    if (/^#{1,6}\s/.test(block)) continue;
    if (/^[-*_]{3,}$/.test(block)) continue;
    if (/^(?:\*\*)?ملحوظة عن عمق القراءة/.test(block)) continue;
    if (/^(?:\*\*)?(?:ملاحظة|تنبيه)\s*(?:عام|منهجي)?\s*[:：]/.test(block)) continue;
    const plain = block.replace(/^[-*•\d.)\s]+/, '').trim();
    if (plain.length < 40) continue;
    const links = extractMarkdownLinks(block);
    if (!links.length) uncited += 1;
  }
  return uncited;
}
