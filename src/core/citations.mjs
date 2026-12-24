export const SHAMELA_URL_RE = /^https?:\/\/shamela\.ws\/book\/\d+\/\d+$/;

export function parseCitationMarkdown(md) {
  if (!md || typeof md !== 'string') return null;
  const m = md.match(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/);
  if (!m) return { label: md.trim(), url: null, markdown: md.trim() };
  return { label: m[1].trim(), url: m[2].trim(), markdown: md.trim() };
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
  const safeUrl = url && isUrlAllowedByPatterns(url, patterns) ? String(url).trim() : null;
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
  const linkRe = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  const found = [];
  const verified = [];
  const unverified = [];
  const text = String(answerText || '');
  let m;
  while ((m = linkRe.exec(text)) !== null) {
    const label = m[1].trim();
    const url = m[2].trim();
    const item = { label, url };
    found.push(item);

    const allowed = isUrlAllowedByPatterns(url, patterns);
    if (!allowed) {
      unverified.push({ ...item, reason: 'disallowed_url' });
    } else if (!verifiedUrlsSet.has(url)) {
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
