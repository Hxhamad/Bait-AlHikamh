export const SHAMELA_URL_RE = /^https?:\/\/shamela\.ws\/book\/\d+\/\d+$/;

export function encodeUrlParens(url) {
  return String(url || '').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

export function extractMarkdownLinks(text) {
  const input = String(text || '');
  const links = [];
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
    const urlStart = closeBracket + 2;
    let depth = 1;
    let j = urlStart;
    let valid = true;
    while (j < input.length && depth > 0) {
      const ch = input[j];
      if (/\s/.test(ch)) {
        valid = false;
        break;
      }
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      j += 1;
    }
    if (valid && depth === 0 && j > urlStart + 1) {
      const url = input.slice(urlStart, j - 1);
      links.push({ label: label.trim(), url: url.trim(), start: openBracket, end: j });
      i = j;
    } else {
      i = closeBracket + 1;
    }
  }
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
  if (!/^https?:\/\//i.test(candidate)) return false;
  // Require HTTPS for all non-Shamela patterns; Shamela allows legacy http/https match
  const isShamela = /^https?:\/\/shamela\.ws\/book\/\d+\/\d+$/.test(candidate);
  if (!isShamela && !candidate.startsWith('https://')) return false;
  return patterns.some((re) => {
    try {
      return re instanceof RegExp ? re.test(candidate) : new RegExp(re).test(candidate);
    } catch {
      return false;
    }
  });
}

export function buildCitationMarkdown(label, url, patterns) {
  const cleanLabel = String(label || 'مصدر')
    .replace(/[[\]()\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'مصدر';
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
export function verifyCitationsInText(answerText, verifiedUrlsSet, allowedPatterns = null) {
  const patterns = Array.isArray(allowedPatterns) && allowedPatterns.length > 0
    ? allowedPatterns
    : [SHAMELA_URL_RE];
  const links = extractMarkdownLinks(answerText);
  const found = [];
  const verified = [];
  const unverified = [];
  for (const { label, url } of links) {
    const encodedUrl = encodeUrlParens(url);
    const item = { label, url };
    found.push(item);

    const allowed = isUrlAllowedByPatterns(url, patterns) || isUrlAllowedByPatterns(encodedUrl, patterns);
    if (!allowed) {
      unverified.push({ ...item, reason: 'disallowed_url' });
    } else if (!verifiedUrlsSet.has(url) && !verifiedUrlsSet.has(encodedUrl)) {
      unverified.push({ ...item, reason: 'not_in_tool_results' });
    } else {
      verified.push(item);
    }
  }
  return {
    total: found.length,
    verifiedCount: verified.length,
    unverifiedCount: unverified.length,
    verified,
    unverified,
    allVerified: unverified.length === 0,
  };
}
