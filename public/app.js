// ============================================================
// بيت الحكمة — Client Application (Vanilla ES Module)
// Citation-verified Arabic academic research across 10 ISCED-F academic hubs
// ============================================================

import {
  buildExportFilename,
  formatEvidenceAsBibTeX,
  formatEvidenceAsRis,
} from './export-utils.js?v=20270128';

const STORAGE_KEY = 'shamela_quiet_sessions_v1';
const PREFS_KEY = 'shamela_quiet_prefs_v1';
const LLM_REQUIRED_MESSAGE = 'يتطلب مفتاح LLM API على الخادم';
const RESEARCH_JOBS_URL = '/api/research/jobs';
const RESEARCH_POLL_INTERVAL_MS = 1_200;
const RESEARCH_POLL_RETRIES = 5;
const RESEARCH_POLL_MAX_INTERVAL_MS = 8_000;
const RESEARCH_REQUEST_TIMEOUT_MS = 10_000;
const RESEARCH_TIMEOUT_MS = 120_000;
const RESEARCH_TIMEOUT_MESSAGE = 'انتهت مهلة البحث. أعد المحاولة بعد لحظات.';
const DEFAULT_SPECIALIZATION = 'hub-education-general';
const DEFAULT_ACADEMIC_DISCLAIMER = 'أداة بحث أكاديمي موثّقة بالقراءة فقط · راجع المصدر الأصلي وتحقق من السياق والأرقام قبل الاعتماد العلمي';
const DEFAULT_SHAMELA_DISCLAIMER = 'مصادر الدراسات الشرعية والتراثية وسيلة للبحث والتوثيق الأكاديمي لا للفتوى · افتح صفحة المصدر وتحقق من السياق قبل الاعتماد';
const DEFAULT_SHAMELA_PATTERN = /^https:\/\/shamela\.ws\/book\/\d+\/\d+$/;
const DEFAULT_LOCAL_OCR_META = 'قراءة محلية لصورة الصفحة عبر OpenCV ثم Kraken / Tesseract / RapidOCR بلا LLM وبلا VLM.';
const MAX_CUSTOM_STACKS = 20;

const state = {
  theme: 'dark',
  readSize: 21,
  field: 'body', // 'body' | 'footnotes'
  scopeMode: 'general', // 'general' | 'domain' | 'custom'
  specialization: DEFAULT_SPECIALIZATION,
  explicitShamelaDefault: false,
  customServerIds: [],
  customStacks: [],
  activeCustomStackName: '',
  maxActiveServers: 5,
  categories: [],
  specializations: [],
  servers: [],
  ocrSidecarAvailable: false,
  serverMap: new Map(),
  sessions: [],
  currentSessionId: null,
  activeResearch: null,
  reader: {
    open: false,
    mode: 'shamela', // 'shamela' | 'external'
    book_id: null,
    page_id: null,
    serverId: '',
    recordId: '',
    title: '',
    originalTitle: '',
    author: '',
    lang: 'ar',
    citation: null,
    navigation: {},
    body: '',
    bodyNextCursor: null,
    footnotes: '',
    extNotes: '',
    originalText: '',
    translatedText: '',
    translatedTitle: '',
    cleanedOcrText: '',
    localOcrText: '',
    localOcrMeta: '',
    localOcrPage: 0,
    localOcrFailed: false,
    localOcrError: '',
    pageScanUrl: '',
    domainId: '',
    evRef: null,
    requestSeq: 0,
    abortController: null,
    moreAbortController: null,
    translateAbortController: null,
    ocrAbortController: null,
    localOcrAbortController: null,
    tab: 'body',
  },
};

const $ = (id) => document.getElementById(id);
const els = {
  appShell: $('appShell'),
  topbar: $('topbar'),
  composerDock: $('composerDock'),
  connectionHint: $('connectionHint'),
  welcomeServersMeta: $('welcomeServersMeta'),
  welcomeLlmState: $('welcomeLlmState'),
  btnFontDec: $('btnFontDec'),
  btnFontInc: $('btnFontInc'),
  btnZen: $('btnZen'),
  btnTheme: $('btnTheme'),
  btnNewChat: $('btnNewChat'),
  btnHistory: $('btnHistory'),
  btnExamplesMobile: $('btnExamplesMobile'),
  btnCloseHistory: $('btnCloseHistory'),
  historyDrawer: $('historyDrawer'),
  historyList: $('historyList'),
  btnClearHistory: $('btnClearHistory'),
  streamScroll: $('streamScroll'),
  welcomeView: $('welcomeView'),
  messagesStream: $('messagesStream'),
  composerForm: $('composerForm'),
  promptInput: $('promptInput'),
  btnSend: $('btnSend'),
  btnGeneralMode: $('btnGeneralMode'),
  btnScope: $('btnScope'),
  scopeBtnLabel: $('scopeBtnLabel'),
  scopePanel: $('scopePanel'),
  btnCloseScope: $('btnCloseScope'),
  btnResetScope: $('btnResetScope'),
  tabBtnGeneral: $('tabBtnGeneral'),
  tabBtnDomain: $('tabBtnDomain'),
  tabBtnCustom: $('tabBtnCustom'),
  scopeTabGeneral: $('scopeTabGeneral'),
  scopeTabDomain: $('scopeTabDomain'),
  scopeTabCustom: $('scopeTabCustom'),
  specializationSelect: $('specializationSelect'),
  domainServersSummary: $('domainServersSummary'),
  domainCoverageNote: $('domainCoverageNote'),
  scopeBody: document.querySelector('.scope-body'),
  scopeFields: $('scopeFields'),
  categoryField: $('categoryField'),
  difficultyField: $('difficultyField'),
  authorField: $('authorField'),
  authorLabel: $('authorLabel'),
  bookField: $('bookField'),
  bookLabel: $('bookLabel'),
  customServerCount: $('customServerCount'),
  customStackHint: $('customStackHint'),
  customServersList: $('customServersList'),
  customStackNameInput: $('customStackNameInput'),
  btnSaveStack: $('btnSaveStack'),
  savedStacksList: $('savedStacksList'),
  btnFieldToggle: $('btnFieldToggle'),
  fieldLabel: $('fieldLabel'),
  categorySelect: $('categorySelect'),
  difficultySelect: $('difficultySelect'),
  authorInput: $('authorInput'),
  bookInput: $('bookInput'),
  activeFilters: $('activeFilters'),
  sessionMemoryBadge: $('sessionMemoryBadge'),
  composerDisclaimer: $('composerDisclaimer'),
  readerDrawer: $('readerDrawer'),
  readerEyebrow: $('readerEyebrow'),
  readerBookTitle: $('readerBookTitle'),
  readerCitationLine: $('readerCitationLine'),
  btnCloseReader: $('btnCloseReader'),
  readerBodyTab: $('readerBodyTab'),
  readerFootnotesTab: $('readerFootnotesTab'),
  readerTranslatedTab: $('readerTranslatedTab'),
  readerOriginalTab: $('readerOriginalTab'),
  readerParallelTab: $('readerParallelTab'),
  readerExtNotesTab: $('readerExtNotesTab'),
  readerOcrCleanTab: $('readerOcrCleanTab'),
  readerLocalOcrTab: $('readerLocalOcrTab'),
  readerPageNav: $('readerPageNav'),
  btnPrevPage: $('btnPrevPage'),
  btnNextPage: $('btnNextPage'),
  btnReaderMore: $('btnReaderMore'),
  readerLoading: $('readerLoading'),
  readerLoadingText: $('readerLoadingText'),
  readerProse: $('readerProse'),
  readerFootnotes: $('readerFootnotes'),
  readerTranslated: $('readerTranslated'),
  readerExtNotes: $('readerExtNotes'),
  readerParallel: $('readerParallel'),
  readerParallelAr: $('readerParallelAr'),
  readerParallelOrig: $('readerParallelOrig'),
  readerOcrPanel: $('readerOcrPanel'),
  readerOcrCleaned: $('readerOcrCleaned'),
  readerOcrRaw: $('readerOcrRaw'),
  readerLocalOcrPanel: $('readerLocalOcrPanel'),
  localOcrPageInput: $('localOcrPageInput'),
  localOcrScriptSelect: $('localOcrScriptSelect'),
  btnRunLocalOcr: $('btnRunLocalOcr'),
  readerLocalOcrMeta: $('readerLocalOcrMeta'),
  readerLocalOcrProse: $('readerLocalOcrProse'),
  readerPageScanLink: $('readerPageScanLink'),
  readerExternalLink: $('readerExternalLink'),
  llmModal: $('llmModal'),
  llmModalIntro: $('llmModalIntro'),
  btnModalClose: $('btnModalClose'),
  aboutModal: $('aboutModal'),
  btnAboutClose: $('btnAboutClose'),
  navHome: $('navHome'),
  navExamples: $('navExamples'),
  navHistory: $('navHistory'),
  navAbout: $('navAbout'),
  suggestionsSection: $('suggestionsSection'),
  footerAbout: $('footerAbout'),
  footerHistory: $('footerHistory'),
  footerNewChat: $('footerNewChat'),
  toast: $('toast'),
};

// ============================================================
// Utilities (XSS-safe escaping + Strict Per-Connector URL Checks)
// ============================================================
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeShamelaUrl(url, bookId, pageId) {
  const candidate = String(url || '').trim();
  if (/^https:\/\/shamela\.ws\/book\/\d+\/\d+$/.test(candidate)) {
    return candidate;
  }
  const b = Number(bookId);
  const p = Number(pageId);
  if (Number.isInteger(b) && b > 0 && Number.isInteger(p) && p > 0) {
    return `https://shamela.ws/book/${b}/${p}`;
  }
  return '#';
}

function isUrlAllowedByServer(url, serverId = '') {
  const candidate = String(url || '').trim();
  if (!candidate || /[\s<>"]/.test(candidate)) return false;
  if (/^(?:javascript|data|vbscript|file):/i.test(candidate)) return false;
  if ((!serverId || serverId === 'shamela') && DEFAULT_SHAMELA_PATTERN.test(candidate)) return true;
  if (!candidate.startsWith('https://')) return false;

  const serversToCheck = serverId
    ? [state.serverMap.get(serverId)].filter(Boolean)
    : state.servers;
  for (const srv of serversToCheck) {
    if (Array.isArray(srv._compiledPatterns)) {
      for (const re of srv._compiledPatterns) {
        if (re.test(candidate)) return true;
      }
      continue;
    }
    for (const pat of srv.allowedCitationPatterns || []) {
      try {
        if (new RegExp(pat).test(candidate)) return true;
      } catch {
        // ignore invalid regex
      }
    }
  }
  return false;
}

function safeAcademicUrl(url, serverId = '') {
  return isUrlAllowedByServer(url, serverId) ? String(url).trim() : '#';
}

function toArabicDigits(n) {
  return String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
}

function formatLatency(ms) {
  if (!ms || ms < 50) return 'فوري (ذاكرة مؤقتة)';
  if (ms < 1000) return `${toArabicDigits(ms)} م.ث`;
  return `${toArabicDigits((ms / 1000).toFixed(1))} ث`;
}

function highlightArabic(rawText, keywords = []) {
  const safe = escapeHtml(rawText || '');
  const terms = [...new Set(
    keywords
      .flatMap((k) => String(k || '').split(/\s+/))
      .map((w) => w.replace(/[\u064B-\u065F\u0670\u0640]/g, '').trim())
      .filter((w) => w.length >= 3)
  )]
    .sort((a, b) => b.length - a.length)
    .slice(0, 8);

  if (!terms.length) return safe;

  const optDiac = '[\\u0610-\\u061A\\u064B-\\u065F\\u0670\\u0640]*';
  const patterns = terms.map((term) => {
    const chars = [...term].map((ch) => {
      if (/[أإآٱا]/.test(ch)) return '[أإآٱا]';
      if (/[ةه]/.test(ch)) return '[ةه]';
      if (/[ىي]/.test(ch)) return '[ىي]';
      return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    });
    return chars.join(optDiac);
  });

  try {
    const re = new RegExp(`(${patterns.join('|')})`, 'g');
    return safe.replace(re, '<mark>$1</mark>');
  } catch {
    return safe;
  }
}

// Safe Markdown renderer with per-connector strict URL allowlisting
function encodeUrlParensClient(url) {
  return String(url || '').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function normalizeUrlForMatchClient(url) {
  const encoded = encodeUrlParensClient(String(url || '').trim());
  if (!encoded) return '';
  const m = encoded.match(/^(https?:\/\/[^/?#]+)([^?#]*)(.*)$/i);
  if (!m) return encoded;
  const [, origin, pathname, rest] = m;
  const cleanPath = pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname;
  return `${origin}${cleanPath}${rest}`;
}

function replaceMarkdownLinksBalanced(str, replacer) {
  let out = '';
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (ch !== '[') {
      out += ch;
      i += 1;
      continue;
    }
    const hasOuterOpen = str[i + 1] === '[';
    const labelStart = hasOuterOpen ? i + 2 : i + 1;
    const labelEnd = str.indexOf(']', labelStart);
    if (labelEnd === -1 || str[labelEnd + 1] !== '(') {
      out += ch;
      i += 1;
      continue;
    }
    let j = labelEnd + 2;
    let depth = 1;
    while (j < str.length && depth > 0) {
      const c = str[j];
      if (/\s/.test(c)) break;
      if (c === '(') depth += 1;
      else if (c === ')') depth -= 1;
      j += 1;
    }
    if (depth !== 0) {
      out += ch;
      i += 1;
      continue;
    }
    const label = str.slice(labelStart, labelEnd);
    const rawUrl = str.slice(labelEnd + 2, j - 1);
    const hasOuterClose = hasOuterOpen && str[j] === ']';
    if (!label || !rawUrl) {
      out += ch;
      i += 1;
      continue;
    }
    if (hasOuterOpen && !hasOuterClose) {
      out += '[';
      out += replacer(label, rawUrl);
      i = j;
      continue;
    }
    out += replacer(label, rawUrl);
    i = hasOuterClose ? j + 1 : j;
  }
  return out;
}

const LATEX_SYMBOL_MAP = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'θ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ',
  varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ',
  varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  hbar: 'ℏ', odot: '⊙', partial: '∂', nabla: '∇', infty: '∞',
  pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
  approx: '≈', equiv: '≡', sim: '∼', propto: '∝',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftrightarrow: '⇔',
  sum: '∑', prod: '∏', int: '∫', oint: '∮',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆',
  cup: '∪', cap: '∩', forall: '∀', exists: '∃', emptyset: '∅',
  circ: '°', degree: '°', prime: '′',
  langle: '⟨', rangle: '⟩', dots: '…', ldots: '…', cdots: '⋯',
  quad: ' ', qquad: '  ',
};

function readBalancedBraceGroup(str, openIdx) {
  if (str[openIdx] !== '{') return null;
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === '{') depth += 1;
    else if (str[i] === '}') {
      depth -= 1;
      if (depth === 0) return { content: str.slice(openIdx + 1, i), end: i + 1 };
    }
  }
  return null;
}

function replaceLatexCommandWithArg(str, cmd, formatter) {
  const token = `\\${cmd}`;
  let out = '';
  let i = 0;
  while (i < str.length) {
    const idx = str.indexOf(token, i);
    if (idx === -1) { out += str.slice(i); break; }
    const afterCmd = idx + token.length;
    if (/[A-Za-z]/.test(str[afterCmd] || '')) {
      out += str.slice(i, afterCmd);
      i = afterCmd;
      continue;
    }
    let j = afterCmd;
    while (str[j] === ' ') j += 1;
    const grp = readBalancedBraceGroup(str, j);
    if (!grp) {
      out += str.slice(i, afterCmd);
      i = afterCmd;
      continue;
    }
    out += str.slice(i, idx) + formatter(grp.content);
    i = grp.end;
  }
  return out;
}

function replaceLatexFrac(str, depth = 0) {
  if (depth > 2) return str;
  const token = '\\frac';
  let out = '';
  let i = 0;
  while (i < str.length) {
    const idx = str.indexOf(token, i);
    if (idx === -1) { out += str.slice(i); break; }
    let j = idx + token.length;
    if (/[A-Za-z]/.test(str[j] || '')) {
      out += str.slice(i, j);
      i = j;
      continue;
    }
    while (str[j] === ' ') j += 1;
    const num = readBalancedBraceGroup(str, j);
    if (!num) { out += str.slice(i, j); i = j; continue; }
    let k = num.end;
    while (str[k] === ' ') k += 1;
    const den = readBalancedBraceGroup(str, k);
    if (!den) { out += str.slice(i, num.end); i = num.end; continue; }
    const numHtml = replaceLatexFrac(num.content, depth + 1);
    const denHtml = replaceLatexFrac(den.content, depth + 1);
    out += `${str.slice(i, idx)}<span class="math-frac"><span class="math-num">${numHtml}</span><span class="math-den">${denHtml}</span></span>`;
    i = den.end;
  }
  return out;
}

function replaceScripts(str, marker, tag) {
  let out = '';
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (ch !== marker) { out += ch; i += 1; continue; }
    const next = str[i + 1];
    if (next === '{') {
      const grp = readBalancedBraceGroup(str, i + 1);
      if (grp) {
        out += `<${tag}>${grp.content}</${tag}>`;
        i = grp.end;
        continue;
      }
    } else if (next && /[A-Za-z0-9α-ωΑ-Ωℏ⊙±∓′°+-]/.test(next)) {
      out += `<${tag}>${next}</${tag}>`;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function formatLatexMathToSafeHtml(escapedLatex) {
  let s = String(escapedLatex || '').trim();
  s = s.replace(/\\(?:left|right)\b/g, '');
  s = s.replace(/\\(?:,|;|:|!)\s*/g, ' ');
  s = s.replace(/\{\\rm\s+([^{}]+)\}/g, '$1');
  for (const wrapper of ['mathrm', 'text', 'textbf', 'mathbf', 'mathcal', 'mathbb', 'operatorname']) {
    s = replaceLatexCommandWithArg(s, wrapper, (inner) => inner);
  }
  s = replaceLatexCommandWithArg(s, 'sqrt', (inner) => `√(${inner})`);
  s = replaceLatexFrac(s, 0);
  s = s.replace(/\\([A-Za-z]+)/g, (m, name) => (name in LATEX_SYMBOL_MAP ? LATEX_SYMBOL_MAP[name] : name));
  s = replaceScripts(s, '^', 'sup');
  s = replaceScripts(s, '_', 'sub');
  s = s.replace(/[{}]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function isLikelyInlineLatex(expr) {
  const t = String(expr || '').trim();
  if (!t || t.length > 140) return false;
  if (/^\s|\s$/.test(expr)) return false;
  // Exclude plain currency values like $100, $0.35, $1,200
  if (/^[\d.,\s]+$/.test(t)) return false;
  return /[A-Za-z\\=^_<>±×·≤≥≠≈→←]/.test(t);
}

function splitMarkdownTableRow(line) {
  let s = String(line || '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let current = '';
  let inCode = false;
  let inDollarMath = false;
  let inParenMath = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const prev = i > 0 ? s[i - 1] : '';
    const next = i + 1 < s.length ? s[i + 1] : '';
    if (ch === '\\' && next === '(' && !inCode) {
      inParenMath = true;
      current += ch;
      continue;
    }
    if (ch === '\\' && next === ')' && inParenMath && !inCode) {
      inParenMath = false;
      current += ch;
      continue;
    }
    if (ch === '`' && prev !== '\\' && !inDollarMath && !inParenMath) {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '$' && prev !== '\\' && !inCode && !inParenMath) {
      inDollarMath = !inDollarMath;
      current += ch;
      continue;
    }
    if (ch === '|' && prev !== '\\' && !inCode && !inDollarMath && !inParenMath) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isMarkdownTableSeparator(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.includes('|') || !/^\|?[\s:|-]+\|?$/.test(trimmed)) return false;
  const cells = splitMarkdownTableRow(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function renderSafeMarkdown(md, verifiedUrlsSet, evidenceByUrl = new Map()) {
  const normalizedVerified = verifiedUrlsSet ? new Set() : null;
  if (normalizedVerified) {
    for (const u of verifiedUrlsSet) {
      const n = normalizeUrlForMatchClient(u);
      if (n) normalizedVerified.add(n);
    }
  }
  const normalizedEvidenceByUrl = new Map();
  if (evidenceByUrl && typeof evidenceByUrl.entries === 'function') {
    for (const [k, v] of evidenceByUrl.entries()) {
      const n = normalizeUrlForMatchClient(k);
      if (n && !normalizedEvidenceByUrl.has(n)) normalizedEvidenceByUrl.set(n, k);
    }
  }

  let escapedDoc = escapeHtml(md || '');
  const mathBlocks = [];
  const stashMathBlock = (expr) => {
    const idx = mathBlocks.length;
    mathBlocks.push(formatLatexMathToSafeHtml(expr));
    return `\n\x00MATHBLK_${idx}\x00\n`;
  };
  escapedDoc = escapedDoc.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => stashMathBlock(expr));
  escapedDoc = escapedDoc.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr) => stashMathBlock(expr));

  const lines = escapedDoc.split(/\r?\n/);
  const html = [];
  let inList = false;

  const inline = (line) => {
    const tokens = [];
    const stash = (fragment) => {
      const idx = tokens.length;
      tokens.push(fragment);
      return `\x00TOK_${idx}\x00`;
    };
    let s = line;
    s = replaceMarkdownLinksBalanced(s, (label, rawUrl) => {
      const decodedUrl = rawUrl.replace(/&amp;/g, '&');
      const encodedUrl = encodeUrlParensClient(decodedUrl);
      const normUrl = normalizeUrlForMatchClient(decodedUrl);
      const shamelaMatch = decodedUrl.match(/^https:\/\/shamela\.ws\/book\/(\d+)\/(\d+)$/);
      const canonicalUrl = isUrlAllowedByServer(decodedUrl)
        ? decodedUrl
        : (isUrlAllowedByServer(encodedUrl)
          ? encodedUrl
          : (normUrl && isUrlAllowedByServer(normUrl) ? normUrl : decodedUrl));
      const allowed = isUrlAllowedByServer(decodedUrl)
        || isUrlAllowedByServer(encodedUrl)
        || Boolean(normUrl && isUrlAllowedByServer(normUrl));
      const matchedEvUrl = evidenceByUrl.has(decodedUrl)
        ? decodedUrl
        : (evidenceByUrl.has(encodedUrl)
          ? encodedUrl
          : (normUrl && normalizedEvidenceByUrl.has(normUrl) ? normalizedEvidenceByUrl.get(normUrl) : null));
      const inEvidence = !verifiedUrlsSet
        || verifiedUrlsSet.has(decodedUrl)
        || verifiedUrlsSet.has(encodedUrl)
        || Boolean(normUrl && normalizedVerified.has(normUrl));
      const trusted = allowed && inEvidence;
      const cls = trusted ? 'cite-link' : 'cite-link unverified';

      if (shamelaMatch && trusted) {
        return stash(`<a href="${escapeHtml(decodedUrl)}" class="${cls}" data-book-id="${shamelaMatch[1]}" data-page-id="${shamelaMatch[2]}" title="فتح في مقعد القراءة">${label}</a>`);
      }
      if (trusted && matchedEvUrl) {
        const ev = evidenceByUrl.get(matchedEvUrl);
        return stash(`<a href="${escapeHtml(canonicalUrl)}" class="${cls}" data-ext-url="${escapeHtml(matchedEvUrl)}" data-server-id="${escapeHtml(ev.serverId || '')}" title="فتح المصدر في مقعد القراءة">${label}</a>`);
      }
      if (trusted) {
        return stash(`<a href="${escapeHtml(canonicalUrl)}" class="${cls}" target="_blank" rel="noopener noreferrer" title="فتح رابط المصدر الموثّق">${label}</a>`);
      }
      return stash(`<a href="#" class="${cls}" data-blocked="true" title="تحذير: رابط غير مطابق لقائمة المصادر الموثّقة">${label}</a>`);
    });
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${code}</code>`));
    s = s.replace(/\\\(([^\n]{1,180}?)\\\)/g, (_, expr) => stash(`<span class="math-inline" dir="ltr">${formatLatexMathToSafeHtml(expr)}</span>`));
    s = s.replace(/(?<![\\$\w])\$(?!\$)([^\n$]{1,140}?)(?<!\$)\$(?!\d)/g, (m, expr) => {
      if (!isLikelyInlineLatex(expr)) return m;
      return stash(`<span class="math-inline" dir="ltr">${formatLatexMathToSafeHtml(expr)}</span>`);
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(،؛.])\*([^*\n]+)\*(?=[\s).,،؛:!؟]|$)/g, '$1<em>$2</em>');
    s = s.replace(/\x00TOK_(\d+)\x00/g, (_, idx) => tokens[Number(idx)] || '');
    return s;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      if (inList) { html.push('</ul>'); inList = false; }
      continue;
    }
    const mbMatch = line.match(/^\x00MATHBLK_(\d+)\x00$/);
    if (mbMatch) {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push(`<div class="math-block" dir="ltr">${mathBlocks[Number(mbMatch[1])] || ''}</div>`);
      continue;
    }
    const nextLine = i + 1 < lines.length ? lines[i + 1].trim() : '';
    if (line.includes('|') && nextLine && isMarkdownTableSeparator(nextLine)) {
      const headers = splitMarkdownTableRow(line);
      if (headers.length >= 2) {
        if (inList) { html.push('</ul>'); inList = false; }
        const bodyRows = [];
        let r = i + 2;
        while (r < lines.length) {
          const rLine = lines[r].trim();
          if (!rLine || /^\x00MATHBLK_(\d+)\x00$/.test(rLine) || !rLine.includes('|')) break;
          const rawCells = splitMarkdownTableRow(rLine);
          const cells = rawCells.slice(0, headers.length);
          if (rawCells.length > headers.length) {
            cells[headers.length - 1] = rawCells.slice(headers.length - 1).join(' | ');
          }
          while (cells.length < headers.length) cells.push('');
          bodyRows.push(cells);
          r += 1;
        }
        const theadHtml = `<thead><tr>${headers.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead>`;
        const tbodyHtml = bodyRows.length
          ? `<tbody>${bodyRows.map((row) => `<tr>${row.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody>`
          : '';
        html.push(`<div class="md-table-wrap"><table class="md-table">${theadHtml}${tbodyHtml}</table></div>`);
        i = r - 1;
        continue;
      }
    }
    if (line.startsWith('&gt; ')) {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push(`<blockquote>${inline(line.slice(5))}</blockquote>`);
    } else if (/^[-*•]\s+/.test(line) || /^[٠-٩\d]+[).]\s+/.test(line)) {
      if (!inList) { html.push('<ul>'); inList = true; }
      html.push(`<li>${inline(line.replace(/^([-*•]|[٠-٩\d]+[).])\s+/, ''))}</li>`);
    } else if (/^#{1,6}\s+/.test(line)) {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push(`<p><strong>${inline(line.replace(/^#{1,6}\s+/, ''))}</strong></p>`);
    } else {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push(`<p>${inline(line)}</p>`);
    }
  }
  if (inList) html.push('</ul>');
  return html.join('\n');
}

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2600);
}

// ============================================================
// Preferences & Local Session Storage (backward compatible)
// ============================================================
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    if (p.theme === 'dark' || p.theme === 'light') state.theme = p.theme;
    if (Number.isFinite(p.readSize)) state.readSize = Math.min(28, Math.max(16, p.readSize));
    if (p.scopeMode === 'general' || p.scopeMode === 'custom' || p.scopeMode === 'domain') state.scopeMode = p.scopeMode;
    if (typeof p.specialization === 'string' && p.specialization) {
      state.specialization = p.specialization;
      state.explicitShamelaDefault = false;
    } else {
      state.specialization = DEFAULT_SPECIALIZATION;
      state.explicitShamelaDefault = false;
    }
    if (Array.isArray(p.customServerIds)) {
      state.customServerIds = p.customServerIds.filter((x) => typeof x === 'string').slice(0, state.maxActiveServers);
    }
    if (Array.isArray(p.customStacks)) {
      state.customStacks = p.customStacks
        .filter((st) => st && typeof st.id === 'string' && st.id.trim() && typeof st.name === 'string' && st.name.trim() && Array.isArray(st.serverIds))
        .map((st) => ({
          id: st.id.trim(),
          name: st.name.trim().slice(0, 48),
          serverIds: st.serverIds.filter((x) => typeof x === 'string' && x.trim()),
        }))
        .filter((st) => st.serverIds.length > 0)
        .slice(0, MAX_CUSTOM_STACKS);
    }
    if (typeof p.activeCustomStackName === 'string') state.activeCustomStackName = p.activeCustomStackName;
  } catch {}
  applyPrefs();
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      theme: state.theme,
      readSize: state.readSize,
      scopeMode: state.scopeMode,
      specialization: state.specialization,
      explicitShamelaDefault: state.explicitShamelaDefault,
      customServerIds: state.customServerIds,
      customStacks: state.customStacks,
      activeCustomStackName: state.activeCustomStackName,
    }));
  } catch {}
}

function applyPrefs() {
  const uiScale = Number((0.76 + ((state.readSize - 16) / 12) * 0.44).toFixed(3));
  const isDark = state.theme === 'dark';
  document.documentElement.setAttribute('data-theme', state.theme);
  document.documentElement.style.setProperty('--read-size', `${state.readSize}px`);
  document.documentElement.style.setProperty('--ui-scale', String(uiScale));
  if (els.btnTheme) {
    els.btnTheme.textContent = isDark ? 'نهاري' : 'ليلي';
    els.btnTheme.setAttribute('aria-pressed', String(isDark));
  }
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute('content', isDark ? '#12141E' : '#F7F2E4');
  if (els.scopePanel && !els.scopePanel.hidden) updateScopePanelMaxHeight();
}

function parseStoredSessions(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s) => s && typeof s === 'object' && typeof s.id === 'string' && s.id.trim() && Array.isArray(s.turns))
      .map((s) => ({
        ...s,
        title: typeof s.title === 'string' ? s.title : 'جلسة مطالعة',
        createdAt: typeof s.createdAt === 'string' ? s.createdAt : '',
        turns: s.turns.filter((t) => t && typeof t === 'object'),
      }));
  } catch {
    return [];
  }
}

function loadSessions() {
  try {
    state.sessions = parseStoredSessions(localStorage.getItem(STORAGE_KEY));
  } catch {
    state.sessions = [];
  }
  renderHistory();
}

function compactTurnForStorage(turn) {
  if (!turn || typeof turn !== 'object') return turn;
  const compactEv = (ev) => {
    if (!ev || typeof ev !== 'object') return ev;
    const copy = { ...ev };
    if (copy.originalTitle && copy.originalTitle === copy.title) delete copy.originalTitle;
    if (copy.originalText && copy.originalText === copy.text) {
      copy.originalText = String(copy.originalText).slice(0, 3500);
      delete copy.text;
    } else {
      if (typeof copy.originalText === 'string' && copy.originalText.length > 3500) {
        copy.originalText = copy.originalText.slice(0, 3500);
      }
      if (typeof copy.text === 'string' && copy.text.length > 3500) {
        copy.text = copy.text.slice(0, 3500);
      }
    }
    if (typeof copy._cleanedOcrText === 'string' && copy._cleanedOcrText.length > 3500) {
      copy._cleanedOcrText = copy._cleanedOcrText.slice(0, 3500);
    }
    if (typeof copy._translatedText === 'string' && copy._translatedText.length > 3500) {
      copy._translatedText = copy._translatedText.slice(0, 3500);
    }
    return copy;
  };
  const nextTurn = {
    ...turn,
    evidenceSources: Array.isArray(turn.evidenceSources) ? turn.evidenceSources.map(compactEv) : turn.evidenceSources,
    layers: Array.isArray(turn.layers)
      ? turn.layers.map((layer) => ({
        ...layer,
        items: Array.isArray(layer.items)
          ? layer.items.map(({ fullText: _fullText, ...rest }) => rest)
          : [],
      }))
      : turn.layers,
  };
  if (typeof nextTurn.originalLangAnswer === 'string' && nextTurn.originalLangAnswer.length > 4000) {
    nextTurn.originalLangAnswer = nextTurn.originalLangAnswer.slice(0, 4000);
  }
  return nextTurn;
}

function stripMarkdownUrlsClient(text) {
  return String(text || '')
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|javascript:|data:)[^)\s]*(?:\([^)]*\)[^)\s]*)*\)/gi, '$1')
    .replace(/https?:\/\/[^\s<>)\]]+/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function getCurrentSession() {
  return state.sessions.find((s) => s.id === state.currentSessionId) || null;
}

function matchEvidenceCitedUrls(turn) {
  const answerText = String(turn?.answer || turn?.reply || '');
  const citedUrls = new Set();
  replaceMarkdownLinksBalanced(answerText, (_label, rawUrl) => {
    const dec = String(rawUrl || '').replace(/&amp;/g, '&').trim();
    if (dec) {
      citedUrls.add(dec);
      citedUrls.add(encodeUrlParensClient(dec));
      const norm = normalizeUrlForMatchClient(dec);
      if (norm) citedUrls.add(norm);
    }
    return '';
  });
  return { answerText, citedUrls };
}

function isEvidenceItemCited(ev, { answerText, citedUrls }) {
  if (!ev || typeof ev !== 'object') return false;
  if (typeof ev.cited === 'boolean') return ev.cited;
  const recordId = String(ev.recordId || (ev.book_id && ev.page_id ? `${ev.book_id}:${ev.page_id}` : '')).trim();
  const citUrl = String(ev.citation?.url || '').trim();
  const altUrls = Array.isArray(ev.alternateUrls) ? ev.alternateUrls : [];
  const urlMatched = (citUrl && (citedUrls.has(citUrl) || citedUrls.has(encodeUrlParensClient(citUrl)) || citedUrls.has(normalizeUrlForMatchClient(citUrl))))
    || altUrls.some((u) => {
      const s = String(u || '').trim();
      return s && (citedUrls.has(s) || citedUrls.has(encodeUrlParensClient(s)) || citedUrls.has(normalizeUrlForMatchClient(s)));
    });
  const idMatched = recordId.length >= 5 && answerText.includes(recordId);
  return Boolean(urlMatched || idMatched);
}

function shouldShowAnswerOriginalLangToggle(turn) {
  if (!turn || typeof turn !== 'object') return false;
  if (turn.originalLangAnswer) return true;
  if (turn.primarySourceLang) return turn.primarySourceLang !== 'ar';
  return (turn.evidenceSources || []).some((s) => s && s.lang && s.lang !== 'ar');
}

function selectTurnMemorySources(turn, maxCount = 6) {
  const evidence = Array.isArray(turn?.evidenceSources) ? turn.evidenceSources : [];
  if (!evidence.length) return [];
  const matchCtx = matchEvidenceCitedUrls(turn);

  const seen = new Set();
  const cited = [];
  const uncited = [];
  for (const ev of evidence) {
    if (!ev || typeof ev !== 'object') continue;
    const serverId = String(ev.serverId || '').slice(0, 40);
    const recordId = String(ev.recordId || (ev.book_id && ev.page_id ? `${ev.book_id}:${ev.page_id}` : '')).slice(0, 120);
    const title = String(ev.originalTitle || ev.title || '').slice(0, 140);
    if (!serverId && !recordId && !title) continue;
    const dedupKey = `${serverId}:${recordId || title}`.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const handle = { serverId, recordId, title };
    if (isEvidenceItemCited(ev, matchCtx)) cited.push(handle);
    else uncited.push(handle);
  }
  return cited.length ? cited.slice(0, maxCount) : uncited.slice(0, 4);
}

function buildConversationMemoryPayload() {
  const sess = getCurrentSession();
  if (!sess || !Array.isArray(sess.turns)) {
    return { history: [], sessionMemory: null };
  }
  const baseMemory = sess.memory && typeof sess.memory === 'object' ? sess.memory : null;
  const startIdx = Number.isInteger(baseMemory?.summarizedUpTo) && baseMemory.summarizedUpTo >= 0
    ? baseMemory.summarizedUpTo
    : 0;
  const validTurns = [];
  for (let i = startIdx; i < sess.turns.length; i++) {
    const t = sess.turns[i];
    if (!t || t.error || t.mode === 'greeting' || !t.question || !(t.answer || t.reply)) continue;
    validTurns.push({
      turnIndex: i,
      question: String(t.question).trim().slice(0, 600),
      answer: stripMarkdownUrlsClient(t.answer || t.reply).slice(0, 1600),
      sources: selectTurnMemorySources(t, 6),
    });
  }
  return {
    history: validTurns.slice(-8),
    sessionMemory: baseMemory?.summary
      ? { summary: String(baseMemory.summary).slice(0, 3200), summarizedUpTo: startIdx }
      : null,
  };
}

function renderSessionMemoryIndicator() {
  if (!els.sessionMemoryBadge) return;
  const sess = getCurrentSession();
  if (!sess || !Array.isArray(sess.turns)) {
    els.sessionMemoryBadge.hidden = true;
    els.sessionMemoryBadge.textContent = '';
    return;
  }
  const hasSummary = Boolean(sess.memory?.summary);
  const startIdx = hasSummary && Number.isInteger(sess.memory?.summarizedUpTo) ? sess.memory.summarizedUpTo : 0;
  const recentCount = sess.turns.slice(startIdx).filter((t) => t && !t.error && t.mode !== 'greeting' && (t.answer || t.reply)).length;
  if (!hasSummary && recentCount === 0) {
    els.sessionMemoryBadge.hidden = true;
    els.sessionMemoryBadge.textContent = '';
    return;
  }
  els.sessionMemoryBadge.hidden = false;
  els.sessionMemoryBadge.textContent = hasSummary
    ? `سياق الجلسة: ملخص + ${toArabicDigits(recentCount)} أدوار`
    : `سياق الجلسة: ${toArabicDigits(recentCount)} ${recentCount === 1 ? 'دور' : 'أدوار'}`;
  els.sessionMemoryBadge.title = 'يربط الوكيل سؤالك التالي بسياق هذه الجلسة؛ اضغط بحث جديد لبدء موضوع مستقل';
}

function saveSessions() {
  const compacted = state.sessions.slice(0, 30).map((sess) => ({
    ...sess,
    turns: Array.isArray(sess?.turns) ? sess.turns.map(compactTurnForStorage) : [],
  }));
  let saved = false;
  let trimmed = false;
  for (let limit = compacted.length; limit >= 1; limit -= Math.max(1, Math.floor(limit / 3))) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(compacted.slice(0, limit)));
      saved = true;
      if (limit < compacted.length) {
        state.sessions = state.sessions.slice(0, limit);
        trimmed = true;
      }
      break;
    } catch {
      // Retry with fewer oldest sessions on quota pressure
    }
  }
  if (trimmed) {
    if (state.currentSessionId && !state.sessions.some((s) => s.id === state.currentSessionId)) {
      state.currentSessionId = state.sessions[0]?.id || null;
      if (!state.activeResearch) renderCurrentSession();
    }
    showToast('تم تفريغ أقدم الجلسات لإفساح مساحة في التخزين المحلي');
  } else if (!saved && compacted.length > 0) {
    showToast('تعذّر حفظ الجلسة: مساحة التخزين المحلي ممتلئة');
  }
  renderHistory();
}

function updateScopePanelMaxHeight() {
  if (!els.topbar || !els.composerDock) return;
  const topBottom = els.topbar.getBoundingClientRect().bottom;
  const dockTop = els.composerDock.getBoundingClientRect().top;
  const avail = Math.max(180, Math.floor(dockTop - topBottom - 18));
  document.documentElement.style.setProperty('--scope-max-h', `${avail}px`);
}

function ensureSession(firstQuestion) {
  let sess = state.sessions.find((s) => s.id === state.currentSessionId);
  if (!sess) {
    sess = {
      id: `sess_${Date.now()}`,
      title: firstQuestion.slice(0, 48),
      createdAt: new Date().toISOString(),
      turns: [],
    };
    state.sessions.unshift(sess);
    state.currentSessionId = sess.id;
  }
  return sess;
}

function renderHistory() {
  if (!state.sessions.length) {
    els.historyList.innerHTML = '<div class="history-empty">لا توجد جلسات محفوظة بعد.</div>';
    return;
  }
  els.historyList.innerHTML = '';
  for (const s of state.sessions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `history-item${s.id === state.currentSessionId ? ' active' : ''}`;
    const d = new Date(s.createdAt);
    const dateStr = Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('ar-SA', { month: 'short', day: 'numeric' });
    btn.innerHTML = `
      <span class="history-item-title">${escapeHtml(s.title || 'جلسة مطالعة')}</span>
      <span class="history-item-meta">${escapeHtml(dateStr)} · ${toArabicDigits(s.turns.length)} سؤال</span>
    `;
    btn.addEventListener('click', () => {
      cancelActiveResearch();
      state.currentSessionId = s.id;
      renderCurrentSession();
      renderHistory();
      if (window.innerWidth <= 960) setHistoryOpen(false);
    });
    els.historyList.appendChild(btn);
  }
}

// ============================================================
// Scope / Research Hubs / Independent Custom Server Stack
// ============================================================
const FALLBACK_SERVER_FILTERS = {
  shamela: ['difficulty', 'shamelaCategories', 'author', 'work', 'footnotes'],
  quran_mcp: ['difficulty'],
  doaj: ['difficulty', 'author', 'work'],
  openaire: ['difficulty', 'author', 'work'],
  hal: ['difficulty', 'author', 'work'],
  wikipedia: ['difficulty'],
  wikisource_ar: ['difficulty', 'author', 'work'],
  wikisource_en: ['difficulty', 'author', 'work'],
  wikibooks: ['difficulty', 'author', 'work'],
  gutenberg: ['difficulty', 'author', 'work'],
  turath: ['difficulty', 'author', 'work'],
  internet_archive: ['difficulty', 'author', 'work'],
  libretexts: ['difficulty', 'author', 'work'],
  openstax: ['difficulty', 'author', 'work'],
  arxiv: ['difficulty', 'author', 'work'],
  nvd: ['difficulty'],
  osti: ['difficulty', 'author', 'work'],
  pubchem: ['difficulty'],
  gbif: ['difficulty'],
  usgs: ['difficulty'],
  europepmc: ['difficulty', 'author', 'work'],
  clinicaltrials: ['difficulty'],
  openfda: ['difficulty'],
  eric: ['difficulty', 'author', 'work'],
  worldbank: ['difficulty', 'author', 'work'],
  met_museum: ['difficulty', 'author'],
  openalex: ['difficulty', 'author', 'work'],
  core: ['difficulty', 'author', 'work'],
};

const HERITAGE_SERVER_IDS = new Set(['shamela', 'wikisource_ar', 'turath']);

function getActiveServerIds() {
  if (state.scopeMode === 'general') {
    return ['wikipedia', 'openaire', 'doaj', 'internet_archive'];
  }
  if (state.scopeMode === 'custom') {
    if (!state.serverMap.size) return [...state.customServerIds];
    return state.customServerIds.filter((id) => state.serverMap.get(id)?.available !== false);
  }
  const spec = state.specializations.find((s) => s.id === state.specialization);
  if (spec) return [...spec.defaultServerIds];
  if (state.specialization === '' && state.explicitShamelaDefault) return ['shamela'];
  return [];
}

function getActiveFilterCapabilities() {
  const activeIds = getActiveServerIds();
  const caps = {
    hasAnyServer: activeIds.length > 0,
    shamelaCategories: false,
    footnotes: false,
    author: false,
    work: false,
    difficulty: false,
    hasShamela: false,
    hasHeritage: false,
    hasAcademic: false,
    hasArtOnly: activeIds.length === 1 && activeIds[0] === 'met_museum',
  };
  for (const id of activeIds) {
    const srv = state.serverMap.get(id);
    const filters = Array.isArray(srv?.supportedFilters)
      ? srv.supportedFilters
      : (FALLBACK_SERVER_FILTERS[id] || ['difficulty']);
    if (filters.includes('shamelaCategories')) caps.shamelaCategories = true;
    if (filters.includes('footnotes')) caps.footnotes = true;
    if (filters.includes('author')) caps.author = true;
    if (filters.includes('work')) caps.work = true;
    if (filters.includes('difficulty')) caps.difficulty = true;
    if (id === 'shamela') caps.hasShamela = true;
    if (HERITAGE_SERVER_IDS.has(id)) caps.hasHeritage = true;
    else if (filters.includes('author') || filters.includes('work')) caps.hasAcademic = true;
  }
  return caps;
}

function isShamelaActive() {
  return getActiveServerIds().includes('shamela');
}

function renderScopeFields() {
  const caps = getActiveFilterCapabilities();
  if (els.scopeFields) els.scopeFields.hidden = !caps.hasAnyServer;
  if (els.categoryField) els.categoryField.hidden = !caps.shamelaCategories;
  if (els.difficultyField) els.difficultyField.hidden = !caps.difficulty;
  if (els.authorField) els.authorField.hidden = !caps.author;
  if (els.bookField) els.bookField.hidden = !caps.work;
  if (els.btnFieldToggle) els.btnFieldToggle.hidden = !caps.footnotes;

  if (els.authorLabel && els.authorInput) {
    if (caps.hasArtOnly) {
      els.authorLabel.textContent = 'فنان أو مبدع محدد (اختياري)';
      els.authorInput.placeholder = 'مثل: Rembrandt، Hokusai…';
    } else if (caps.hasHeritage && !caps.hasAcademic) {
      els.authorLabel.textContent = 'مؤلف محدد (اختياري)';
      els.authorInput.placeholder = 'مثل: ابن تيمية، السيوطي…';
    } else if (caps.hasHeritage && caps.hasAcademic) {
      els.authorLabel.textContent = 'مؤلف أو باحث محدد (اختياري)';
      els.authorInput.placeholder = 'مثل: ابن تيمية، Bardeen…';
    } else {
      els.authorLabel.textContent = 'مؤلف أو باحث محدد (اختياري)';
      els.authorInput.placeholder = 'مثل: Einstein، Bardeen، Hinton…';
    }
  }
  if (els.bookLabel && els.bookInput) {
    if (caps.hasHeritage && !caps.hasAcademic) {
      els.bookLabel.textContent = 'كتاب محدد (اختياري)';
      els.bookInput.placeholder = 'مثل: لسان العرب، المغني…';
    } else if (caps.hasHeritage && caps.hasAcademic) {
      els.bookLabel.textContent = 'كتاب أو مصدر محدد (اختياري)';
      els.bookInput.placeholder = 'مثل: لسان العرب، Physical Review D…';
    } else {
      els.bookLabel.textContent = 'كتاب أو مصدر محدد (اختياري)';
      els.bookInput.placeholder = 'مثل: Physical Review D، Nature…';
    }
  }
}

function syncComposerDisclaimerVisibility() {
  if (!els.composerDisclaimer) return;
  els.composerDisclaimer.hidden = Boolean(els.welcomeView?.hidden);
}

function updateDisclaimer() {
  const spec = state.scopeMode === 'domain'
    ? state.specializations.find((s) => s.id === state.specialization)
    : null;
  if (spec?.disclaimerAr) {
    els.composerDisclaimer.textContent = spec.disclaimerAr;
    syncComposerDisclaimerVisibility();
    return;
  }
  const ids = new Set(getActiveServerIds());
  if (ids.has('europepmc') || ids.has('clinicaltrials') || ids.has('openfda')) {
    els.composerDisclaimer.textContent = 'المحتوى الطبي لأغراض البحث الأكاديمي فقط وليس تشخيصًا أو وصفًا علاجيًا · راجع المصادر الأولية والمختصين';
  } else if (ids.has('shamela') || ids.has('quran_mcp')) {
    els.composerDisclaimer.textContent = DEFAULT_SHAMELA_DISCLAIMER;
  } else {
    els.composerDisclaimer.textContent = DEFAULT_ACADEMIC_DISCLAIMER;
  }
  syncComposerDisclaimerVisibility();
}

function renderDomainSummary() {
  const spec = state.specializations.find((s) => s.id === state.specialization);
  renderScopeFields();

  if (!spec) {
    els.domainServersSummary.hidden = true;
    els.domainServersSummary.innerHTML = '';
    els.domainCoverageNote.hidden = true;
    els.domainCoverageNote.textContent = '';
    return;
  }
  els.domainServersSummary.hidden = false;
  const visibleIds = spec.defaultServerIds
    .filter((id) => state.serverMap.get(id)?.available !== false)
    .slice(0, state.maxActiveServers);
  els.domainServersSummary.innerHTML = visibleIds.map((id) => {
    const srv = state.serverMap.get(id);
    const label = srv ? srv.nameAr : id;
    return `<span class="server-tag">${escapeHtml(label)}</span>`;
  }).join('');
  if (spec.coverageNoteAr) {
    els.domainCoverageNote.hidden = false;
    els.domainCoverageNote.textContent = spec.coverageNoteAr;
  } else {
    els.domainCoverageNote.hidden = true;
  }
}

function renderCustomServersList() {
  const prevScrollTop = els.scopeBody ? els.scopeBody.scrollTop : 0;
  const activeEl = document.activeElement;
  const focusedServerId = activeEl && els.customServersList.contains(activeEl) && activeEl.type === 'checkbox'
    ? activeEl.value
    : null;

  els.customServerCount.textContent = `${toArabicDigits(state.customServerIds.length)} / ${toArabicDigits(state.maxActiveServers)}`;
  const groups = new Map();
  for (const srv of state.servers) {
    const g = srv.groupAr || 'خوادم أخرى';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(srv);
  }
  els.customServersList.innerHTML = '';
  let checkboxToFocus = null;
  for (const [groupName, list] of groups.entries()) {
    const section = document.createElement('div');
    section.className = 'custom-server-group';
    section.innerHTML = `<h3 class="custom-group-title">${escapeHtml(groupName)}</h3>`;
    const grid = document.createElement('div');
    grid.className = 'custom-server-grid';

    for (const srv of list) {
      const checked = state.customServerIds.includes(srv.id);
      const disabled = !srv.available && !checked;
      const label = document.createElement('label');
      label.className = `custom-server-item${checked ? ' checked' : ''}${!srv.available ? ' disabled' : ''}`;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.disabled = disabled;
      cb.value = srv.id;
      if (focusedServerId === srv.id) checkboxToFocus = cb;
      cb.addEventListener('change', () => {
        if (cb.checked) {
          if (state.customServerIds.length >= state.maxActiveServers) {
            cb.checked = false;
            els.customStackHint.textContent = `الحد الأقصى هو ${toArabicDigits(state.maxActiveServers)} خوادم في الاستعلام الواحد للحفاظ على السرعة وجودة التوثيق.`;
            els.customStackHint.hidden = false;
            return;
          }
          els.customStackHint.hidden = true;
          if (!state.customServerIds.includes(srv.id)) state.customServerIds.push(srv.id);
        } else {
          els.customStackHint.hidden = true;
          state.customServerIds = state.customServerIds.filter((id) => id !== srv.id);
        }
        state.activeCustomStackName = '';
        savePrefs();
        renderCustomServersList();
        renderActiveFilters();
      });

      const textWrap = document.createElement('span');
      const statusText = !srv.available
        ? (srv.needsKey ? 'يتطلب مفتاحًا اختياريًا على الخادم' : 'غير مفعّل حاليًا')
        : (srv.transport === 'mcp' ? 'مباشر · قراءة فقط' : 'مصدر أكاديمي مفتوح');
      textWrap.innerHTML = `<strong>${escapeHtml(srv.nameAr)}</strong><span class="custom-server-meta">${escapeHtml(statusText)}</span>`;
      label.appendChild(cb);
      label.appendChild(textWrap);
      grid.appendChild(label);
    }
    section.appendChild(grid);
    els.customServersList.appendChild(section);
  }
  if (els.scopeBody) els.scopeBody.scrollTop = prevScrollTop;
  if (checkboxToFocus) checkboxToFocus.focus({ preventScroll: true });
}

function renderSavedStacks() {
  els.savedStacksList.innerHTML = '';
  for (const st of state.customStacks) {
    const chip = document.createElement('div');
    chip.className = 'saved-stack-chip';
    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'saved-stack-load';
    loadBtn.textContent = `${st.name} (${toArabicDigits(st.serverIds.length)})`;
    loadBtn.addEventListener('click', () => {
      state.scopeMode = 'custom';
      const availableIds = state.serverMap.size
        ? st.serverIds.filter((id) => state.serverMap.get(id)?.available !== false)
        : st.serverIds;
      state.customServerIds = st.serverIds.slice(0, state.maxActiveServers);
      state.activeCustomStackName = st.name;
      if (state.serverMap.size && availableIds.length === 0) {
        els.customStackHint.textContent = `خوادم هيكل «${st.name}» غير متاحة مؤقتًا حاليًا؛ احتُفظ بالهيكل محفوظًا لإعادة التفعيل عند عودتها.`;
        els.customStackHint.hidden = false;
      } else if (state.serverMap.size && availableIds.length < st.serverIds.length) {
        els.customStackHint.textContent = `بعض خوادم هيكل «${st.name}» غير متاحة مؤقتًا (${toArabicDigits(availableIds.length)} من ${toArabicDigits(st.serverIds.length)} متاحة).`;
        els.customStackHint.hidden = false;
      } else {
        els.customStackHint.hidden = true;
      }
      savePrefs();
      renderCustomServersList();
      renderActiveFilters();
      showToast(availableIds.length ? `فُعّل الهيكل: ${st.name}` : `هيكل «${st.name}» محفوظ، لكن خوادمه غير متاحة مؤقتًا`);
    });
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'saved-stack-del';
    delBtn.textContent = '×';
    delBtn.setAttribute('aria-label', `حذف هيكل ${st.name}`);
    delBtn.addEventListener('click', () => {
      state.customStacks = state.customStacks.filter((item) => item.id !== st.id);
      if (state.activeCustomStackName === st.name) state.activeCustomStackName = '';
      savePrefs();
      renderSavedStacks();
      renderActiveFilters();
    });
    chip.appendChild(loadBtn);
    chip.appendChild(delBtn);
    els.savedStacksList.appendChild(chip);
  }
}

function syncGeneralModeButton() {
  if (!els.btnGeneralMode) return;
  const isGeneral = state.scopeMode === 'general';
  els.btnGeneralMode.classList.toggle('active', isGeneral);
  els.btnGeneralMode.setAttribute('aria-pressed', String(isGeneral));
}

function switchScopeTab(mode, { persist = true } = {}) {
  state.scopeMode = mode === 'custom' ? 'custom' : (mode === 'domain' ? 'domain' : 'general');
  const isGeneral = state.scopeMode === 'general';
  const isDomain = state.scopeMode === 'domain';
  const isCustom = state.scopeMode === 'custom';

  if (els.tabBtnGeneral) {
    els.tabBtnGeneral.classList.toggle('active', isGeneral);
    els.tabBtnGeneral.setAttribute('aria-selected', String(isGeneral));
    els.tabBtnGeneral.tabIndex = isGeneral ? 0 : -1;
  }
  els.tabBtnDomain.classList.toggle('active', isDomain);
  els.tabBtnDomain.setAttribute('aria-selected', String(isDomain));
  els.tabBtnDomain.tabIndex = isDomain ? 0 : -1;
  els.tabBtnCustom.classList.toggle('active', isCustom);
  els.tabBtnCustom.setAttribute('aria-selected', String(isCustom));
  els.tabBtnCustom.tabIndex = isCustom ? 0 : -1;

  if (els.scopeTabGeneral) els.scopeTabGeneral.hidden = !isGeneral;
  els.scopeTabDomain.hidden = !isDomain;
  els.scopeTabCustom.hidden = !isCustom;
  syncGeneralModeButton();
  if (persist) savePrefs();
  renderDomainSummary();
  renderActiveFilters();
  if (!els.scopePanel.hidden) updateScopePanelMaxHeight();
}

function getOptions() {
  const caps = getActiveFilterCapabilities();
  const catVal = els.categorySelect.value;
  const activeCustomIds = getActiveServerIds();
  const opts = {
    field: caps.footnotes ? state.field : 'body',
    difficulty: caps.difficulty ? (els.difficultySelect.value || 'auto') : 'auto',
    category_ids: caps.shamelaCategories && catVal ? [Number(catVal)] : [],
    author_query: caps.author ? els.authorInput.value.trim() : '',
    book_query: caps.work ? els.bookInput.value.trim() : '',
  };
  if (state.scopeMode === 'custom' && activeCustomIds.length > 0) {
    opts.serverIds = activeCustomIds;
  } else if (state.scopeMode === 'general') {
    opts.generalMode = true;
  } else if (state.scopeMode === 'domain' && state.specialization) {
    opts.specialization = state.specialization;
  }
  return opts;
}

function renderActiveFilters() {
  const caps = getActiveFilterCapabilities();
  const opts = getOptions();
  const chips = [];
  syncGeneralModeButton();

  if (state.scopeMode === 'custom' && state.customServerIds.length > 0) {
    const availCustomCount = state.serverMap.size
      ? state.customServerIds.filter((id) => state.serverMap.get(id)?.available !== false).length
      : state.customServerIds.length;
    const countNote = availCustomCount < state.customServerIds.length
      ? `${toArabicDigits(availCustomCount)}/${toArabicDigits(state.customServerIds.length)} متاحة`
      : `${toArabicDigits(state.customServerIds.length)} خوادم`;
    const label = state.activeCustomStackName
      ? `هيكل: ${state.activeCustomStackName} (${countNote})`
      : `هيكل مخصّص (${countNote})`;
    chips.push({
      label,
      clear: () => {
        state.customServerIds = [];
        state.activeCustomStackName = '';
        switchScopeTab('general');
        renderCustomServersList();
      },
    });
  } else if (state.scopeMode === 'domain' && state.specialization) {
    const spec = state.specializations.find((s) => s.id === state.specialization);
    if (spec) {
      chips.push({
        label: `المحور: ${spec.nameAr}`,
        clear: () => {
          switchScopeTab('general');
        },
      });
    }
  }

  if (caps.shamelaCategories && opts.category_ids.length) {
    const cat = state.categories.find((c) => c.id === opts.category_ids[0]);
    chips.push({ label: `القسم: ${cat ? cat.name : opts.category_ids[0]}`, clear: () => { els.categorySelect.value = ''; } });
  }
  if (caps.difficulty && opts.difficulty !== 'auto') {
    const map = { easy: 'سهل', medium: 'متوسط', hard: 'عميق' };
    chips.push({ label: `العمق: ${map[opts.difficulty] || opts.difficulty}`, clear: () => { els.difficultySelect.value = 'auto'; } });
  }
  if (caps.author && opts.author_query) {
    const authorChipPrefix = caps.hasArtOnly ? 'الفنان' : (caps.hasHeritage && !caps.hasAcademic ? 'المؤلف' : 'المؤلف/الباحث');
    chips.push({ label: `${authorChipPrefix}: ${opts.author_query}`, clear: () => { els.authorInput.value = ''; } });
  }
  if (caps.work && opts.book_query) {
    const workChipPrefix = caps.hasHeritage && !caps.hasAcademic ? 'الكتاب' : 'المصدر';
    chips.push({ label: `${workChipPrefix}: ${opts.book_query}`, clear: () => { els.bookInput.value = ''; } });
  }
  if (caps.footnotes && opts.field === 'footnotes') {
    chips.push({ label: 'النطاق: حواشي المحققين', clear: () => { setField('body'); } });
  }

  renderDomainSummary();
  updateDisclaimer();

  els.scopeBtnLabel.textContent = chips.length ? `المصادر والنطاق (${toArabicDigits(chips.length)})` : 'المصادر والنطاق';
  if (!chips.length) {
    els.activeFilters.hidden = true;
    els.activeFilters.innerHTML = '';
    if (!els.scopePanel.hidden) updateScopePanelMaxHeight();
    return;
  }
  els.activeFilters.hidden = false;
  els.activeFilters.innerHTML = '';
  for (const ch of chips) {
    const span = document.createElement('span');
    span.className = 'filter-chip';
    span.innerHTML = `<span>${escapeHtml(ch.label)}</span>`;
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.setAttribute('aria-label', `إزالة ${ch.label}`);
    x.addEventListener('click', () => { ch.clear(); renderActiveFilters(); });
    span.appendChild(x);
    els.activeFilters.appendChild(span);
  }
  if (!els.scopePanel.hidden) updateScopePanelMaxHeight();
}

function setField(field) {
  state.field = field === 'footnotes' ? 'footnotes' : 'body';
  els.btnFieldToggle.dataset.field = state.field;
  els.fieldLabel.textContent = state.field === 'footnotes' ? 'الحواشي' : 'المتن';
  renderActiveFilters();
}

// ============================================================
// Translation API helper
// ============================================================
async function requestTranslation({ sourceId, title = '', text, sourceLang = 'en', targetLang = 'ar', domainId = '', kind = 'source', signal } = {}) {
  const res = await fetch('/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceId, title, text, sourceLang, targetLang, domainId, kind }),
    signal,
  });
  const data = await readApiJson(res);
  if (res.status === 400 && data.error === 'LLM_NOT_CONFIGURED') {
    openLlmModal();
    throw new Error('لم يُضبط مفتاح LLM أو الترجمة على الخادم بعد.');
  }
  if (!res.ok) {
    throw new Error(data.message || data.error || 'تعذّر إتمام الترجمة.');
  }
  return data;
}

// ============================================================
// Rendering Turns
// ============================================================
function createToolDisclosure(toolTrail = [], totalLatencyMs = 0, verification = null, plan = null, activeServers = null, turnMeta = null) {
  const wrapper = document.createElement('div');
  wrapper.className = 'tool-disclosure';

  const SEARCH_ONLY_TOOLS = new Set(['academic_search', 'quran_search']);
  let totalHits = 0;
  let retrievedFromTrail = 0;
  let openedFromTrail = 0;
  for (const t of toolTrail) {
    const s = t?.summary;
    if (!s || typeof s !== 'object') continue;
    totalHits += Number(s.count) || 0;
    if (typeof s.retrieved === 'number' && Number.isFinite(s.retrieved)) {
      retrievedFromTrail += Math.max(0, s.retrieved);
      if (!SEARCH_ONLY_TOOLS.has(t.name)) {
        openedFromTrail += Math.max(0, Number(s.opened) || 0);
      }
    } else if (SEARCH_ONLY_TOOLS.has(t.name)) {
      // Legacy saved sessions recorded search snippets under summary.opened
      retrievedFromTrail += Math.max(0, Number(s.opened) || 0);
    } else {
      openedFromTrail += Math.max(0, Number(s.opened) || 0);
    }
  }
  const meta = turnMeta && typeof turnMeta === 'object' ? turnMeta : {};
  const retrievedCount = typeof meta.evidenceSourcesCount === 'number' && Number.isFinite(meta.evidenceSourcesCount)
    ? Math.max(0, meta.evidenceSourcesCount)
    : retrievedFromTrail;
  const fullTextOpenedCount = typeof meta.fullTextOpenedCount === 'number' && Number.isFinite(meta.fullTextOpenedCount)
    ? Math.max(0, meta.fullTextOpenedCount)
    : openedFromTrail;
  const filteredNoiseCount = typeof meta.filteredNoiseCount === 'number' && Number.isFinite(meta.filteredNoiseCount)
    ? Math.max(0, meta.filteredNoiseCount)
    : 0;
  const dedupedMergedCount = typeof meta.dedupedMergedCount === 'number' && Number.isFinite(meta.dedupedMergedCount)
    ? Math.max(0, meta.dedupedMergedCount)
    : 0;
  const isGeneralMode = Boolean(meta.generalMode);
  const generalDomains = Array.isArray(meta.generalDomains) ? meta.generalDomains.filter(Boolean) : [];
  const okAll = toolTrail.every((t) => t.ok !== false);

  const labelRoot = isGeneralMode
    ? (Array.isArray(activeServers) && activeServers.length > 0
      ? `بحث عام ذكي (${toArabicDigits(activeServers.length)} مصادر)`
      : 'بحث عام ذكي')
    : (Array.isArray(activeServers) && activeServers.length > 1
      ? `بحث في ${toArabicDigits(activeServers.length)} مصادر`
      : (activeServers?.[0]?.nameAr ? `بحث في ${activeServers[0].nameAr}` : 'بحث في المصادر النشطة'));
  const parts = [labelRoot];
  if (totalLatencyMs) parts.push(formatLatency(totalLatencyMs));
  if (retrievedCount > 0) parts.push(`${toArabicDigits(retrievedCount)} مصدرًا مسترجعًا`);
  if (fullTextOpenedCount > 0) parts.push(`${toArabicDigits(fullTextOpenedCount)} بنص كامل`);
  if (totalHits > 0) parts.push(`${toArabicDigits(totalHits)} نتيجة`);

  const badgeHtml = verification && !verification.allVerified
    ? `<span class="tool-status-badge warn">رابط غير مطابَق (${toArabicDigits(verification.unverifiedCount)})</span>`
    : okAll
      ? '<span class="tool-status-badge">تحقق العزو: مطابق</span>'
      : '<span class="tool-status-badge warn">تدهور جزئي في أحد الخوادم</span>';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tool-summary-btn';
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = `
    <span class="tool-summary-main">
      <span class="tool-toggle-label">عرض</span>
      <span>${escapeHtml(parts.join(' · '))}</span>
    </span>
    ${badgeHtml}
  `;

  const details = document.createElement('div');
  details.className = 'tool-details';
  details.hidden = true;

  if (isGeneralMode) {
    const routeDiv = document.createElement('div');
    routeDiv.className = 'tool-step';
    const pickedNames = Array.isArray(activeServers) ? activeServers.map((s) => s.nameAr || s.id).filter(Boolean).join(' · ') : '';
    const domainMeta = generalDomains.length ? `المجالات المرصودة: ${generalDomains.join('، ')}` : 'تغطية عامة شاملة';
    routeDiv.innerHTML = `
      <div class="tool-step-head">
        <strong>التوجيه التلقائي للبحث العام</strong>
        <span class="tool-step-meta">${escapeHtml(domainMeta)}</span>
      </div>
      ${pickedNames ? `<div class="tool-step-meta">${escapeHtml(pickedNames)}</div>` : ''}
    `;
    details.appendChild(routeDiv);
  }

  if (plan) {
    const planDiv = document.createElement('div');
    planDiv.className = 'tool-step';
    const diffAr = { easy: 'سهل', medium: 'متوسط', hard: 'عميق' }[plan.difficulty] || plan.difficulty;
    const fieldAr = plan.field === 'footnotes' ? 'الحواشي' : 'المتن';
    planDiv.innerHTML = `
      <div class="tool-step-head">
        <strong>تصنيف المطلب (نموذج القرار الحتمي)</strong>
        <span class="tool-step-meta">${escapeHtml(plan.intent)} · ${escapeHtml(diffAr)} · ${escapeHtml(fieldAr)}</span>
      </div>
    `;
    details.appendChild(planDiv);
  }

  for (const t of toolTrail) {
    const step = document.createElement('div');
    step.className = 'tool-step';
    const toolLabel = t.server ? `${t.name} (${t.server})` : t.name;
    step.innerHTML = `
      <div class="tool-step-head">
        <code>${escapeHtml(toolLabel)}</code>
        <span class="tool-step-meta">${t.ok === false ? 'تعذّر مؤقتًا' : formatLatency(t.latencyMs)}${t.cached ? ' · مخبّأ' : ''}</span>
      </div>
      <pre class="tool-args-pre">${escapeHtml(JSON.stringify(t.args || {}, null, 2))}</pre>
      ${t.error ? `<div class="tool-error-line">${escapeHtml(t.error)}</div>` : ''}
    `;
    details.appendChild(step);
  }

  if (dedupedMergedCount > 0) {
    const dedupeDiv = document.createElement('div');
    dedupeDiv.className = 'tool-step tool-noise-note';
    dedupeDiv.textContent = `دُمجت ${toArabicDigits(dedupedMergedCount)} نسخ مكررة لنفس المصدر عبر الخوادم`;
    details.appendChild(dedupeDiv);
  }

  if (filteredNoiseCount > 0) {
    const noiseDiv = document.createElement('div');
    noiseDiv.className = 'tool-step tool-noise-note';
    noiseDiv.textContent = `استُبعدت ${toArabicDigits(filteredNoiseCount)} نتيجة منخفضة الصلة`;
    details.appendChild(noiseDiv);
  }

  btn.addEventListener('click', () => {
    const open = !wrapper.classList.contains('open');
    wrapper.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.querySelector('.tool-toggle-label').textContent = open ? 'إخفاء' : 'عرض';
    details.hidden = !open;
  });

  wrapper.appendChild(btn);
  wrapper.appendChild(details);
  return wrapper;
}

function getContentDepthLabel(depth) {
  if (depth === 'full_text') return 'نص كامل';
  if (depth === 'abstract_only') return 'ملخص فقط';
  if (depth === 'structured_record') return 'سجل موثّق';
  if (depth === 'metadata_only') return 'بيانات وصفية';
  return '';
}

function getSourceTierLabel(tier) {
  if (tier === 'primary_heritage') return 'تراث أصيل';
  if (tier === 'official_regulatory') return 'رسمي';
  if (tier === 'peer_reviewed') return 'محكّم';
  if (tier === 'academic_repository') return 'مستودع أكاديمي';
  if (tier === 'archival') return 'أرشيف';
  if (tier === 'preprint') return 'مسودة أولية';
  if (tier === 'thesis') return 'أطروحة جامعية';
  if (tier === 'conference_abstract') return 'ملخص مؤتمر';
  if (tier === 'encyclopedic') return 'موسوعي';
  if (tier === 'unvetted_upload') return 'غير محكّم';
  return '';
}

function getEvidenceLevelLabel(level) {
  if (level === 'systematic_review') return 'مراجعة منهجية';
  if (level === 'guideline') return 'إرشاد سريري';
  if (level === 'rct') return 'تجربة عشوائية';
  if (level === 'observational') return 'دراسة رصدية';
  if (level === 'preprint') return 'مسودة أولية';
  if (level === 'journal_article') return 'مقال محكّم';
  if (level === 'editorial') return 'افتتاحية';
  return '';
}

const EVIDENCE_DEPTH_ORDER = {
  full_text: 4,
  structured_record: 3,
  abstract_only: 2,
  metadata_only: 1,
};

const EVIDENCE_TIER_ORDER = {
  primary_heritage: 6,
  official_regulatory: 5,
  peer_reviewed: 5,
  academic_repository: 4,
  thesis: 3,
  preprint: 3,
  archival: 3,
  encyclopedic: 2,
  conference_abstract: 1,
  unvetted_upload: 1,
};

function parseYearNumber(rawYear) {
  const m = String(rawYear || '').match(/\b(1[5-9]\d{2}|20\d{2}|2100)\b/);
  return m ? Number.parseInt(m[1], 10) : 0;
}

function downloadTextFile(filename, content, mimeType) {
  if (!content) return false;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

function printTurnReport(agentEl) {
  if (!agentEl) {
    window.print();
    return;
  }
  const userEl = agentEl.previousElementSibling?.classList.contains('turn-user')
    ? agentEl.previousElementSibling
    : null;
  document.querySelectorAll('.print-target').forEach((el) => el.classList.remove('print-target'));
  if (userEl) userEl.classList.add('print-target');
  agentEl.classList.add('print-target');
  document.body.classList.add('print-single-turn');

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    document.body.classList.remove('print-single-turn');
    if (userEl) userEl.classList.remove('print-target');
    agentEl.classList.remove('print-target');
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  try {
    window.print();
  } finally {
    setTimeout(cleanup, 1200);
  }
}

function openEvidenceItemInReader(ev, turn) {
  const isShamela = !ev.serverId || ev.serverId === 'shamela';
  if (isShamela) {
    const citeLabel = ev.citation?.label || `المصدر (${ev.book_id}:${ev.page_id})`;
    openReader({
      book_id: ev.book_id,
      page_id: ev.page_id,
      title: ev.title || citeLabel,
      author: ev.author || '',
      citation: ev.citation,
      initialTab: 'body',
    });
    return;
  }
  openAcademicReader(ev, turn?.specialization?.id || state.specialization || '', turn?.question || '');
}

function createEvidenceMatrix(sources, turn) {
  const wrap = document.createElement('div');
  wrap.className = 'md-table-wrap evidence-matrix-wrap';

  const sortState = { col: 'default', dir: 'desc' };

  const renderTable = () => {
    const rows = sources.map((ev, origIdx) => ({ ev, origIdx }));
    if (sortState.col !== 'default') {
      const sign = sortState.dir === 'asc' ? 1 : -1;
      rows.sort((a, b) => {
        let va = 0;
        let vb = 0;
        if (sortState.col === 'year') {
          va = parseYearNumber(a.ev.year);
          vb = parseYearNumber(b.ev.year);
        } else if (sortState.col === 'tier') {
          va = EVIDENCE_TIER_ORDER[a.ev.sourceTier] || (a.ev.serverId === 'shamela' ? 6 : 0);
          vb = EVIDENCE_TIER_ORDER[b.ev.sourceTier] || (b.ev.serverId === 'shamela' ? 6 : 0);
        } else if (sortState.col === 'depth') {
          va = (EVIDENCE_DEPTH_ORDER[a.ev.contentDepth] || 0) * 100000 + (Number(a.ev.identifiers?.citedByCount) || 0);
          vb = (EVIDENCE_DEPTH_ORDER[b.ev.contentDepth] || 0) * 100000 + (Number(b.ev.identifiers?.citedByCount) || 0);
        }
        return ((va - vb) * sign) || (a.origIdx - b.origIdx);
      });
    }

    const table = document.createElement('table');
    table.className = 'md-table evidence-matrix';

    const sortHint = (col) => {
      if (sortState.col !== col) return '';
      return sortState.dir === 'desc' ? 'تنازلي' : 'تصاعدي';
    };
    const ariaSort = (col) => {
      if (sortState.col !== col) return 'none';
      return sortState.dir === 'desc' ? 'descending' : 'ascending';
    };

    const thead = document.createElement('thead');
    thead.innerHTML = `
      <tr>
        <th scope="col">المصدر والمؤلف</th>
        <th scope="col" aria-sort="${ariaSort('year')}">
          <button type="button" class="matrix-sort-btn${sortState.col === 'year' ? ' active' : ''}" data-sort-col="year">
            السنة${sortHint('year') ? `<span class="matrix-sort-state">(${sortHint('year')})</span>` : ''}
          </button>
        </th>
        <th scope="col">القاعدة</th>
        <th scope="col" aria-sort="${ariaSort('tier')}">
          <button type="button" class="matrix-sort-btn${sortState.col === 'tier' ? ' active' : ''}" data-sort-col="tier">
            التصنيف العلمي${sortHint('tier') ? `<span class="matrix-sort-state">(${sortHint('tier')})</span>` : ''}
          </button>
        </th>
        <th scope="col" aria-sort="${ariaSort('depth')}">
          <button type="button" class="matrix-sort-btn${sortState.col === 'depth' ? ' active' : ''}" data-sort-col="depth">
            عمق القراءة${sortHint('depth') ? `<span class="matrix-sort-state">(${sortHint('depth')})</span>` : ''}
          </button>
        </th>
      </tr>
    `;

    thead.querySelectorAll('.matrix-sort-btn').forEach((sortBtn) => {
      sortBtn.addEventListener('click', () => {
        const col = sortBtn.dataset.sortCol;
        if (sortState.col === col) {
          sortState.dir = sortState.dir === 'desc' ? 'asc' : 'desc';
        } else {
          sortState.col = col;
          sortState.dir = 'desc';
        }
        renderTable();
      });
    });

    const tbody = document.createElement('tbody');
    for (const { ev } of rows) {
      const tr = document.createElement('tr');
      const isForeign = Boolean(ev.lang && ev.lang !== 'ar');
      const rawTitle = ev.originalTitle || ev.title || ev.citation?.label || 'مصدر أكاديمي';
      const yearNum = parseYearNumber(ev.year);
      const serverName = ev.serverNameAr || ev.serverId || 'المكتبة الشاملة';
      const alsoCount = Array.isArray(ev.alsoFoundIn) ? ev.alsoFoundIn.length : 0;
      const tierText = getSourceTierLabel(ev.sourceTier) || (ev.serverId === 'shamela' ? 'تراث أصيل' : '—');
      const evLevelText = getEvidenceLevelLabel(ev.identifiers?.evidenceLevel);
      const showSubLevel = Boolean(evLevelText && evLevelText !== tierText);
      const depthText = getContentDepthLabel(ev.contentDepth) || '—';
      const citedCount = Number(ev.identifiers?.citedByCount) || 0;
      const canOpen = ev.serverId === 'shamela' || !ev.serverId || ev.canOpenFull !== false;

      const tdTitle = document.createElement('td');
      if (canOpen) {
        const titleBtn = document.createElement('button');
        titleBtn.type = 'button';
        titleBtn.className = `matrix-title-btn${isForeign ? ' ltr-prose' : ''}`;
        titleBtn.textContent = rawTitle;
        titleBtn.addEventListener('click', () => openEvidenceItemInReader(ev, turn));
        tdTitle.appendChild(titleBtn);
      } else {
        const titleSpan = document.createElement('span');
        titleSpan.className = isForeign ? 'ltr-prose' : '';
        titleSpan.textContent = rawTitle;
        tdTitle.appendChild(titleSpan);
      }
      const authorLine = [ev.author, ev.venue].filter(Boolean).join(' · ');
      if (authorLine) {
        const sub = document.createElement('span');
        sub.className = `matrix-subline${isForeign ? ' ltr-prose' : ''}`;
        sub.textContent = authorLine;
        tdTitle.appendChild(sub);
      }

      const tdYear = document.createElement('td');
      tdYear.className = 'matrix-cell-nowrap';
      tdYear.textContent = yearNum ? toArabicDigits(yearNum) : '—';

      const tdServer = document.createElement('td');
      tdServer.textContent = serverName;
      if (alsoCount > 0) {
        const sub = document.createElement('span');
        sub.className = 'matrix-subline';
        sub.textContent = `+${toArabicDigits(alsoCount)} قواعد مدمجة`;
        tdServer.appendChild(sub);
      }

      const tdTier = document.createElement('td');
      tdTier.textContent = tierText;
      if (showSubLevel) {
        const sub = document.createElement('span');
        sub.className = 'matrix-subline';
        sub.textContent = evLevelText;
        tdTier.appendChild(sub);
      }

      const tdDepth = document.createElement('td');
      tdDepth.className = 'matrix-cell-nowrap';
      tdDepth.textContent = depthText;
      if (citedCount > 0) {
        const sub = document.createElement('span');
        sub.className = 'matrix-subline';
        sub.textContent = `${toArabicDigits(citedCount)} إحالة`;
        tdDepth.appendChild(sub);
      }

      tr.append(tdTitle, tdYear, tdServer, tdTier, tdDepth);
      tbody.appendChild(tr);
    }

    table.append(thead, tbody);
    wrap.innerHTML = '';
    wrap.appendChild(table);
  };

  renderTable();
  return wrap;
}

function createTurnExportMenu(sources, agentEl) {
  const details = document.createElement('details');
  details.className = 'export-menu';
  details.innerHTML = `
    <summary class="pill-btn subtle export-menu-summary">تصدير</summary>
    <div class="export-menu-list" role="menu" aria-label="خيارات تصدير المراجع والتقرير">
      <button type="button" class="export-menu-item btn-export-bib" role="menuitem">BibTeX (.bib)</button>
      <button type="button" class="export-menu-item btn-export-ris" role="menuitem">RIS (.ris)</button>
      <button type="button" class="export-menu-item btn-print-turn" role="menuitem">طباعة التقرير</button>
    </div>
  `;

  details.querySelector('.btn-export-bib').addEventListener('click', () => {
    details.open = false;
    const bib = formatEvidenceAsBibTeX(sources);
    if (downloadTextFile(buildExportFilename('bib'), bib, 'application/x-bibtex;charset=utf-8')) {
      showToast('جُهّز ملف BibTeX للمراجع');
    }
  });

  details.querySelector('.btn-export-ris').addEventListener('click', () => {
    details.open = false;
    const ris = formatEvidenceAsRis(sources);
    if (downloadTextFile(buildExportFilename('ris'), ris, 'application/x-research-info-systems;charset=utf-8')) {
      showToast('جُهّز ملف RIS للمراجع');
    }
  });

  details.querySelector('.btn-print-turn').addEventListener('click', () => {
    details.open = false;
    printTurnReport(agentEl);
  });

  return details;
}

function createEvidenceCard(ev, idx, keywords = [], turn = null) {
  const isShamela = !ev.serverId || ev.serverId === 'shamela';
  const card = document.createElement('article');
  card.className = 'evidence-card';
  const depthLabel = getContentDepthLabel(ev.contentDepth);
  const depthBadgeHtml = depthLabel
    ? `<span class="ev-depth-badge${ev.contentDepth === 'full_text' ? ' full' : ''}">${escapeHtml(depthLabel)}</span>`
    : '';

  if (isShamela) {
    const citeLabel = ev.citation?.label || `المصدر (${ev.book_id}:${ev.page_id})`;
    const isMain = ev.layer === 'main' || ev.layer === 'primary';
    const trimmedText = (ev.text || '').length > 680 ? `${ev.text.slice(0, 680)}…` : (ev.text || '');

    card.innerHTML = `
      <div class="ev-header">
        <div class="ev-book-wrap">
          <span class="ev-index">${toArabicDigits(idx + 1)}</span>
          <h3 class="ev-title">${escapeHtml(ev.title || citeLabel)}</h3>
          ${ev.author ? `<span class="ev-author">— ${escapeHtml(ev.author)}</span>` : ''}
        </div>
        <div class="ev-badges">
          <span class="layer-badge ${isMain ? 'main' : ''}">${isMain ? 'مصدر رئيسي' : 'مصدر مساند'}</span>
          ${depthBadgeHtml}
        </div>
      </div>
      <p class="ev-excerpt">${highlightArabic(trimmedText, keywords)}</p>
      <div class="ev-footer">
        <span class="ev-cite-text">${escapeHtml(citeLabel)}</span>
        <div class="ev-actions">
          <button type="button" class="pill-btn subtle btn-open-reader">فتح الصفحة والحاشية</button>
        </div>
      </div>
    `;
    card.querySelector('.btn-open-reader').addEventListener('click', () => {
      openReader({
        book_id: ev.book_id,
        page_id: ev.page_id,
        title: ev.title || citeLabel,
        author: ev.author || '',
        citation: ev.citation,
        initialTab: 'body',
      });
    });
    return card;
  }

  // External / non-Shamela evidence card
  const isForeign = ev.lang && ev.lang !== 'ar';
  const origTitle = ev.originalTitle || ev.title || ev.citation?.label || 'مصدر أكاديمي';
  const origText = ev.originalText || ev.text || '';
  const showingTranslated = Boolean(ev._showingTranslated && ev._translatedText);
  const displayTitle = showingTranslated && ev._translatedTitle ? ev._translatedTitle : origTitle;
  const displayText = showingTranslated ? ev._translatedText : (origText.length > 680 ? `${origText.slice(0, 680)}…` : origText);
  const alsoNames = Array.isArray(ev.alsoFoundIn)
    ? ev.alsoFoundIn.map((x) => x.serverNameAr || x.serverId).filter(Boolean)
    : [];
  const metaParts = [
    ev.author,
    ev.venue,
    ev.year,
    alsoNames.length ? `مفهرس أيضًا في: ${alsoNames.join('، ')}` : '',
  ].filter(Boolean);
  const citeLabel = ev.citation?.label || origTitle;

  const isLocalOcrApplied = Boolean(ev.fullTextSource === 'ia_local_ocr' || ev.metadata?.localOcrApplied);
  const localOcrBadgeHtml = isLocalOcrApplied
    ? '<span class="ev-depth-badge">OCR محلي</span>'
    : '';
  const tierLabel = getSourceTierLabel(ev.sourceTier);
  const tierBadgeHtml = tierLabel
    ? `<span class="ev-depth-badge">${escapeHtml(tierLabel)}</span>`
    : '';
  const canOpenReader = ev.canOpenFull !== false;
  const excerptHtml = (!isForeign || showingTranslated)
    ? highlightArabic(displayText, keywords)
    : escapeHtml(displayText);
  card.dataset.evId = ev.id || `${ev.serverId}:${ev.recordId}`;
  card.innerHTML = `
    <div class="ev-header">
      <div class="ev-book-wrap">
        <span class="ev-index">${toArabicDigits(idx + 1)}</span>
        <h3 class="ev-title${(!showingTranslated && isForeign) ? ' ltr-prose' : ''}">${escapeHtml(displayTitle)}</h3>
      </div>
      <div class="ev-badges">
        <span class="ev-server-badge">${escapeHtml(ev.serverNameAr || ev.serverId)}</span>
        ${tierBadgeHtml}
        ${localOcrBadgeHtml}
        ${depthBadgeHtml}
      </div>
    </div>
    ${metaParts.length ? `<p class="ev-meta-line">${escapeHtml(metaParts.join(' · '))}</p>` : ''}
    <p class="ev-excerpt${(!showingTranslated && isForeign) ? ' ltr-prose' : ''}">${excerptHtml}</p>
    <div class="ev-footer">
      <span class="ev-cite-text">${escapeHtml(citeLabel)}</span>
      <div class="ev-actions">
        ${isForeign ? `<button type="button" class="pill-btn subtle btn-toggle-ev-lang">${showingTranslated ? 'النص الأصلي' : 'الترجمة العربية'}</button>` : ''}
        ${canOpenReader ? '<button type="button" class="pill-btn subtle btn-open-ext-reader">فتح في مقعد القراءة</button>' : '<span class="ev-depth-badge">ملخص / سجل خارجي</span>'}
      </div>
    </div>
  `;

  if (isForeign) {
    const langBtn = card.querySelector('.btn-toggle-ev-lang');
    langBtn.addEventListener('click', async () => {
      if (ev._showingTranslated) {
        ev._showingTranslated = false;
        card.replaceWith(createEvidenceCard(ev, idx, keywords, turn));
        return;
      }
      if (ev._translatedText) {
        ev._showingTranslated = true;
        card.replaceWith(createEvidenceCard(ev, idx, keywords, turn));
        return;
      }
      langBtn.disabled = true;
      langBtn.textContent = 'جارٍ الترجمة…';
      try {
        const res = await requestTranslation({
          sourceId: ev.id || `${ev.serverId}:${ev.recordId}`,
          title: origTitle,
          text: origText.slice(0, 6000),
          sourceLang: ev.lang || 'en',
          targetLang: 'ar',
          domainId: turn?.specialization?.id || state.specialization || '',
          kind: 'source',
        });
        ev._translatedTitle = res.translatedTitle || origTitle;
        ev._translatedText = res.translatedText;
        ev._showingTranslated = true;
        saveSessions();
        card.replaceWith(createEvidenceCard(ev, idx, keywords, turn));
      } catch (err) {
        langBtn.disabled = false;
        langBtn.textContent = 'الترجمة العربية';
        showToast(friendlyErrorMessage(err));
      }
    });
  }

  const openReaderBtn = card.querySelector('.btn-open-ext-reader');
  if (openReaderBtn) {
    openReaderBtn.addEventListener('click', () => {
      openAcademicReader(ev, turn?.specialization?.id || state.specialization || '', turn?.question || '');
    });
  }
  return card;
}

function createCompactRow(item, keywords = []) {
  const row = document.createElement('div');
  row.className = 'compact-row';
  const citeLabel = item.citation?.label || `صفحة ${toArabicDigits(item.page_id)}`;
  const preview = item.preview || '';

  row.innerHTML = `
    <div class="compact-row-top">
      <div>
        <span class="compact-title">${escapeHtml(item.title || citeLabel)}</span>
        ${item.author ? `<span class="compact-author">${escapeHtml(item.author)}</span>` : ''}
      </div>
      <span class="ev-cite-text">${escapeHtml(citeLabel)}</span>
    </div>
    ${preview ? `<p class="compact-preview">${highlightArabic(preview, keywords)}</p>` : ''}
    <div class="compact-row-foot">
      <span>${item.other_pages?.length ? `+${toArabicDigits(item.other_pages.length)} مواضع أخرى في الكتاب` : 'موضع مطابق'}</span>
      <button type="button" class="pill-btn subtle btn-open-compact">قراءة الصفحة</button>
    </div>
  `;
  row.querySelector('.btn-open-compact').addEventListener('click', () => {
    openReader({
      book_id: item.book_id,
      page_id: item.page_id,
      title: item.title || citeLabel,
      author: item.author || '',
      citation: item.citation,
      initialTab: 'body',
    });
  });
  return row;
}

function renderTurnElement(turn) {
  const frag = document.createDocumentFragment();

  const uDiv = document.createElement('div');
  uDiv.className = 'turn-user';
  uDiv.innerHTML = `<div class="user-bubble">${escapeHtml(turn.question)}</div>`;
  frag.appendChild(uDiv);

  const aDiv = document.createElement('div');
  aDiv.className = 'turn-agent';

  if (turn.error) {
    const note = document.createElement('div');
    note.className = 'error-note';
    const msgEl = document.createElement('div');
    msgEl.textContent = turn.error;
    note.appendChild(msgEl);
    if (turn.question && !turn.nonRetryable) {
      const actions = document.createElement('div');
      actions.className = 'error-actions';
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'pill-btn subtle btn-retry-turn';
      retryBtn.textContent = 'إعادة المحاولة';
      retryBtn.addEventListener('click', () => {
        if (state.activeResearch) return;
        const sess = getCurrentSession();
        if (sess && Array.isArray(sess.turns)) {
          const idx = sess.turns.indexOf(turn);
          if (idx !== -1) {
            sess.turns.splice(idx, 1);
            saveSessions();
          }
        }
        renderCurrentSession();
        void handleSubmit(turn.question);
      });
      actions.appendChild(retryBtn);
      note.appendChild(actions);
    }
    aDiv.appendChild(note);
    frag.appendChild(aDiv);
    return frag;
  }

  const keywords = turn.plan?.keywords || [turn.question];

  if (turn.toolTrail?.length) {
    aDiv.appendChild(createToolDisclosure(
      turn.toolTrail,
      turn.totalLatencyMs,
      turn.verification,
      turn.plan,
      turn.activeServers,
      {
        fullTextOpenedCount: turn.fullTextOpenedCount,
        evidenceSourcesCount: Array.isArray(turn.evidenceSources) ? turn.evidenceSources.length : undefined,
        filteredNoiseCount: turn.filteredNoiseCount,
        dedupedMergedCount: turn.dedupedMergedCount,
        generalMode: turn.generalMode,
        generalDomains: turn.generalDomains,
        recencyMeta: turn.recencyMeta,
      }
    ));
  }

  if (turn.mode === 'greeting' && turn.reply) {
    const prose = document.createElement('div');
    prose.className = 'agent-prose';
    prose.innerHTML = `<p>${escapeHtml(turn.reply)}</p>`;
    aDiv.appendChild(prose);
    frag.appendChild(aDiv);
    return frag;
  }

  if (turn.mode === 'hybrid' && turn.answer) {
    const verifiedSet = new Set();
    const evidenceByUrl = new Map();
    for (const s of turn.evidenceSources || []) {
      const urls = [s.citation?.url, ...(Array.isArray(s.alternateUrls) ? s.alternateUrls : [])].filter(Boolean);
      for (const u of urls) {
        verifiedSet.add(u);
        evidenceByUrl.set(u, s);
      }
    }
    for (const l of turn.layers || []) {
      for (const it of l.items || []) {
        if (it.citation?.url) verifiedSet.add(it.citation.url);
      }
    }

    const hasForeignSource = shouldShowAnswerOriginalLangToggle(turn);

    const prose = document.createElement('div');
    prose.className = `agent-prose${hasForeignSource && turn._showingOriginalAnswer ? ' ltr-prose' : ''}`;
    const wireProseLinks = () => {
      prose.querySelectorAll('a.cite-link').forEach((a) => {
        if (a.dataset.blocked === 'true') {
          a.addEventListener('click', (e) => {
            e.preventDefault();
            showToast('هذا الرابط غير مطابق لقائمة المصادر الموثّقة.');
          });
          return;
        }
        if (a.dataset.bookId && a.dataset.pageId) {
          a.addEventListener('click', (e) => {
            e.preventDefault();
            openReader({ book_id: Number(a.dataset.bookId), page_id: Number(a.dataset.pageId), title: a.textContent.trim(), initialTab: 'body' });
          });
        } else if (a.dataset.extUrl && evidenceByUrl.has(a.dataset.extUrl)) {
          a.addEventListener('click', (e) => {
            e.preventDefault();
            openAcademicReader(evidenceByUrl.get(a.dataset.extUrl), turn.specialization?.id || state.specialization || '', turn?.question || '');
          });
        }
      });
    };

    const renderAnswerText = () => {
      const showOrig = Boolean(hasForeignSource && turn._showingOriginalAnswer && turn.originalLangAnswer);
      const content = showOrig ? turn.originalLangAnswer : turn.answer;
      prose.classList.toggle('ltr-prose', Boolean(showOrig && (turn.primarySourceLang || 'en') !== 'ar'));
      prose.innerHTML = renderSafeMarkdown(content, verifiedSet, evidenceByUrl);
      wireProseLinks();
    };
    renderAnswerText();

    if (hasForeignSource) {
      const toolbar = document.createElement('div');
      toolbar.className = 'answer-toolbar';
      const langBtn = document.createElement('button');
      langBtn.type = 'button';
      langBtn.className = 'pill-btn subtle btn-answer-lang';
      langBtn.textContent = turn._showingOriginalAnswer ? 'العودة إلى العربية' : 'عرض باللغة الأصلية';
      toolbar.appendChild(langBtn);

      langBtn.addEventListener('click', async () => {
        if (turn._showingOriginalAnswer) {
          turn._showingOriginalAnswer = false;
          langBtn.textContent = 'عرض باللغة الأصلية';
          renderAnswerText();
          return;
        }
        if (turn.originalLangAnswer) {
          turn._showingOriginalAnswer = true;
          langBtn.textContent = 'العودة إلى العربية';
          renderAnswerText();
          return;
        }
        const targetLang = turn.primarySourceLang && turn.primarySourceLang !== 'ar'
          ? turn.primarySourceLang
          : ((turn.evidenceSources || []).find((s) => s && s.lang && s.lang !== 'ar')?.lang || '');
        if (!targetLang || targetLang === 'ar') return;
        langBtn.disabled = true;
        langBtn.textContent = 'جارٍ التحويل…';
        try {
          const res = await requestTranslation({
            sourceId: `answer:${turn.question.slice(0, 60)}`,
            text: turn.answer,
            sourceLang: 'ar',
            targetLang,
            domainId: turn.specialization?.id || state.specialization || '',
            kind: 'answer',
          });
          turn.originalLangAnswer = res.translatedText;
          turn._showingOriginalAnswer = true;
          saveSessions();
          langBtn.textContent = 'العودة إلى العربية';
          renderAnswerText();
        } catch (err) {
          langBtn.textContent = 'عرض باللغة الأصلية';
          showToast(friendlyErrorMessage(err));
        } finally {
          langBtn.disabled = false;
        }
      });

      aDiv.appendChild(toolbar);
    }

    aDiv.appendChild(prose);

    if (turn.verification && turn.verification.total > 0) {
      const vn = document.createElement('div');
      vn.className = `verify-note${turn.verification.allVerified ? '' : ' warn'}`;
      vn.innerHTML = turn.verification.allVerified
        ? `<span>تم التحقق من مطابقة جميع الإحالات (${toArabicDigits(turn.verification.verifiedCount)}) لقوائم المصادر الموثّقة</span>`
        : `<span>تنبيه: ${toArabicDigits(turn.verification.unverifiedCount)} إحالة لم تتطابق مع نتائج الأدوات أو القائمة البيضاء</span>`;
      aDiv.appendChild(vn);
    }

    if (turn.recencyMeta?.hasRecencyGap && turn.recencyMeta?.newestCitedYear) {
      const rn = document.createElement('p');
      rn.className = 'recency-note';
      rn.textContent = `أحدث مصدر مستشهَد به: ${toArabicDigits(turn.recencyMeta.newestCitedYear)} — قد توجد دراسات أحدث خارج النتائج المسترجعة`;
      aDiv.appendChild(rn);
    }
  }

  const allEvidence = turn.evidenceSources || [];
  if (allEvidence.length > 0) {
    const matchCtx = matchEvidenceCitedUrls(turn);
    const hasServerBuckets = turn.evidenceBuckets && Array.isArray(turn.evidenceBuckets.cited);
    const citedSources = hasServerBuckets
      ? turn.evidenceBuckets.cited
      : allEvidence.filter((ev) => isEvidenceItemCited(ev, matchCtx));
    const uncitedSources = hasServerBuckets
      ? (Array.isArray(turn.evidenceBuckets.uncited) ? turn.evidenceBuckets.uncited : [])
      : allEvidence.filter((ev) => !isEvidenceItemCited(ev, matchCtx));

    const primarySources = citedSources.length > 0 ? citedSources : allEvidence.slice(0, 5);
    const secondarySources = citedSources.length > 0 ? uncitedSources : allEvidence.slice(5);

    const grp = document.createElement('div');
    grp.className = 'evidence-group';
    const primaryLabel = citedSources.length > 0
      ? 'المصادر المستشهَد بها فعليًا'
      : 'أبرز المصادر المسترجعة';

    const heading = document.createElement('div');
    heading.className = 'group-heading';

    const headingMain = document.createElement('div');
    headingMain.className = 'group-heading-main';
    headingMain.innerHTML = `
      <span>${primaryLabel}</span>
      <span class="group-count">${toArabicDigits(primarySources.length)} مواضع</span>
    `;

    const toolsBar = document.createElement('div');
    toolsBar.className = 'evidence-head-tools';

    const viewBody = document.createElement('div');
    viewBody.className = 'evidence-view-body';
    const initialView = primarySources.length >= 2 && turn._evidenceView === 'matrix' ? 'matrix' : 'cards';

    const renderPrimaryView = (mode) => {
      turn._evidenceView = mode;
      viewBody.innerHTML = '';
      if (mode === 'matrix' && primarySources.length >= 2) {
        viewBody.appendChild(createEvidenceMatrix(primarySources, turn));
      } else {
        primarySources.forEach((ev, i) => viewBody.appendChild(createEvidenceCard(ev, i, keywords, turn)));
      }
    };

    if (primarySources.length >= 2) {
      const toggleGroup = document.createElement('div');
      toggleGroup.className = 'view-toggle-group';
      toggleGroup.setAttribute('role', 'tablist');
      toggleGroup.setAttribute('aria-label', 'طريقة عرض المصادر');

      const btnCards = document.createElement('button');
      btnCards.type = 'button';
      btnCards.className = `view-toggle-btn${initialView === 'cards' ? ' active' : ''}`;
      btnCards.setAttribute('role', 'tab');
      btnCards.setAttribute('aria-selected', String(initialView === 'cards'));
      btnCards.tabIndex = initialView === 'cards' ? 0 : -1;
      btnCards.textContent = 'بطاقات';

      const btnMatrix = document.createElement('button');
      btnMatrix.type = 'button';
      btnMatrix.className = `view-toggle-btn${initialView === 'matrix' ? ' active' : ''}`;
      btnMatrix.setAttribute('role', 'tab');
      btnMatrix.setAttribute('aria-selected', String(initialView === 'matrix'));
      btnMatrix.tabIndex = initialView === 'matrix' ? 0 : -1;
      btnMatrix.textContent = 'جدول مقارنة';

      const setView = (nextView, focusBtn = false) => {
        const isMatrix = nextView === 'matrix';
        btnCards.classList.toggle('active', !isMatrix);
        btnCards.setAttribute('aria-selected', String(!isMatrix));
        btnCards.tabIndex = isMatrix ? -1 : 0;
        btnMatrix.classList.toggle('active', isMatrix);
        btnMatrix.setAttribute('aria-selected', String(isMatrix));
        btnMatrix.tabIndex = isMatrix ? 0 : -1;
        if (focusBtn) (isMatrix ? btnMatrix : btnCards).focus();
        renderPrimaryView(nextView);
      };

      btnCards.addEventListener('click', () => setView('cards'));
      btnMatrix.addEventListener('click', () => setView('matrix'));
      toggleGroup.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const isCurrentlyMatrix = btnMatrix.classList.contains('active');
        if (e.key === 'Home') setView('cards', true);
        else if (e.key === 'End') setView('matrix', true);
        else setView(isCurrentlyMatrix ? 'cards' : 'matrix', true);
      });

      toggleGroup.append(btnCards, btnMatrix);
      toolsBar.appendChild(toggleGroup);
    }

    toolsBar.appendChild(createTurnExportMenu(primarySources, aDiv));
    heading.append(headingMain, toolsBar);
    grp.append(heading, viewBody);
    renderPrimaryView(initialView);
    aDiv.appendChild(grp);

    if (secondarySources.length > 0) {
      const extraDetails = document.createElement('details');
      extraDetails.className = 'evidence-group';
      const extraSummary = document.createElement('summary');
      extraSummary.className = 'group-heading group-summary';
      const extraHeading = citedSources.length > 0
        ? `نتائج بحث إضافية غير مستشهَد بها (${toArabicDigits(secondarySources.length)})`
        : `عرض باقي المصادر (${toArabicDigits(secondarySources.length)})`;
      extraSummary.innerHTML = `
        <span class="summary-title-wrap"><span class="summary-marker">عرض</span><span>${extraHeading}</span></span>
        <span class="group-count">${toArabicDigits(secondarySources.length)} مواضع</span>
      `;
      extraDetails.addEventListener('toggle', () => {
        const m = extraSummary.querySelector('.summary-marker');
        if (m) m.textContent = extraDetails.open ? 'إخفاء' : 'عرض';
      });
      extraDetails.appendChild(extraSummary);
      secondarySources.forEach((ev, i) => extraDetails.appendChild(createEvidenceCard(ev, primarySources.length + i, keywords, turn)));
      aDiv.appendChild(extraDetails);
    }
  } else if (turn.mode !== 'greeting' && !(turn.layers?.length) && !turn.answer) {
    const empty = document.createElement('div');
    empty.className = 'empty-result';
    empty.textContent = 'لم أقف على نتائج مطابقة في نطاق البحث الحالي. تذكّر أن قلة النتائج لا تثبت عدم وجود المسألة؛ جرّب اختصار العبارة أو اختيار خوادم أخرى.';
    aDiv.appendChild(empty);
  }

  const openedKeys = new Set(allEvidence.filter((s) => s.book_id && s.page_id).map((s) => `${s.book_id}:${s.page_id}`));
  for (const layer of turn.layers || []) {
    const remaining = (layer.items || []).filter((it) => !openedKeys.has(`${it.book_id}:${it.page_id}`) && !it.opened);
    if (!remaining.length) continue;

    const detailsEl = document.createElement('details');
    detailsEl.className = 'evidence-group';
    if (allEvidence.length === 0 || layer.name === 'main') detailsEl.open = allEvidence.length === 0;
    const summary = document.createElement('summary');
    summary.className = 'group-heading group-summary';
    summary.innerHTML = `
      <span class="summary-title-wrap"><span class="summary-marker">${detailsEl.open ? 'إخفاء' : 'عرض'}</span><span>${escapeHtml(layer.label)} (معاينات إضافية)</span></span>
      <span class="group-count">${toArabicDigits(remaining.length)} كتاب</span>
    `;
    detailsEl.addEventListener('toggle', () => {
      const m = summary.querySelector('.summary-marker');
      if (m) m.textContent = detailsEl.open ? 'إخفاء' : 'عرض';
    });
    const list = document.createElement('div');
    list.className = 'compact-list';
    for (const it of remaining) {
      list.appendChild(createCompactRow(it, keywords));
    }
    detailsEl.appendChild(summary);
    detailsEl.appendChild(list);
    aDiv.appendChild(detailsEl);
  }

  frag.appendChild(aDiv);
  return frag;
}

function renderCurrentSession() {
  const sess = state.sessions.find((s) => s.id === state.currentSessionId);
  if (!sess || !sess.turns.length) {
    els.welcomeView.hidden = false;
    els.messagesStream.hidden = true;
    els.messagesStream.innerHTML = '';
    renderSessionMemoryIndicator();
    syncComposerDisclaimerVisibility();
    return;
  }
  els.welcomeView.hidden = true;
  els.messagesStream.hidden = false;
  els.messagesStream.innerHTML = '';
  for (const turn of sess.turns) {
    els.messagesStream.appendChild(renderTurnElement(turn));
  }
  renderSessionMemoryIndicator();
  syncComposerDisclaimerVisibility();
}

// ============================================================
// Reading Drawer (Shamela Matn/Footnotes + External Translated/Original/Parallel)
// ============================================================
function hasActiveReaderRequests() {
  return Boolean(
    state.reader.abortController
    || state.reader.moreAbortController
    || state.reader.translateAbortController
    || state.reader.ocrAbortController
    || state.reader.localOcrAbortController
  );
}

function syncReaderLoadingVisibility() {
  els.readerLoading.hidden = !hasActiveReaderRequests();
}

function cancelReaderRequests() {
  state.reader.requestSeq += 1;
  if (state.reader.abortController) {
    try { state.reader.abortController.abort(); } catch {}
    state.reader.abortController = null;
  }
  if (state.reader.moreAbortController) {
    try { state.reader.moreAbortController.abort(); } catch {}
    state.reader.moreAbortController = null;
  }
  if (state.reader.translateAbortController) {
    try { state.reader.translateAbortController.abort(); } catch {}
    state.reader.translateAbortController = null;
  }
  if (state.reader.ocrAbortController) {
    try { state.reader.ocrAbortController.abort(); } catch {}
    state.reader.ocrAbortController = null;
  }
  if (state.reader.localOcrAbortController) {
    try { state.reader.localOcrAbortController.abort(); } catch {}
    state.reader.localOcrAbortController = null;
  }
  if (els.btnRunLocalOcr) els.btnRunLocalOcr.disabled = false;
  if (els.btnReaderMore) {
    els.btnReaderMore.disabled = false;
    els.btnReaderMore.textContent = 'تحميل بقية الصفحة';
  }
  els.readerLoading.hidden = true;
}

function updateOcrReaderControls(ev = null) {
  const isIa = state.reader.mode === 'external' && state.reader.serverId === 'internet_archive';
  const isIaOcr = isIa && Boolean(
    ev?.fullTextSource === 'ia_djvutxt'
    || ev?.fullTextSource === 'ia_search_inside'
    || ev?.fullTextSource === 'ia_local_ocr'
  );
  if (els.readerOcrCleanTab) {
    els.readerOcrCleanTab.hidden = !isIaOcr;
  }
  if (!isIaOcr && state.reader.tab === 'ocr-clean') {
    switchReaderTab('original');
  }
  const showLocalOcr = isIa && Boolean(state.ocrSidecarAvailable);
  if (els.readerLocalOcrTab) {
    els.readerLocalOcrTab.hidden = !showLocalOcr;
  }
  if (!showLocalOcr && state.reader.tab === 'local-ocr') {
    switchReaderTab('original');
  }
  const scanUrl = String(ev?.metadata?.pageScanUrl || state.reader.pageScanUrl || '').trim();
  const pageMatch = scanUrl.match(/\/page\/n(\d+)/);
  if (pageMatch && els.localOcrPageInput && !state.reader.localOcrText) {
    els.localOcrPageInput.value = pageMatch[1];
    state.reader.localOcrPage = Number(pageMatch[1]);
  } else if (els.localOcrPageInput && !state.reader.localOcrText) {
    els.localOcrPageInput.value = String(state.reader.localOcrPage || 0);
  }
  const safeScan = isIa && scanUrl ? safeAcademicUrl(scanUrl, 'internet_archive') : '#';
  if (els.readerPageScanLink) {
    els.readerPageScanLink.href = safeScan;
    els.readerPageScanLink.hidden = safeScan === '#';
  }
}

function updateExternalNotesTab() {
  const isExternal = state.reader.mode === 'external';
  const notes = String(state.reader.extNotes || '').trim();
  const showTab = isExternal && Boolean(notes);
  els.readerExtNotesTab.hidden = !showTab;
  els.readerExtNotesTab.textContent = state.reader.serverId === 'quran_mcp'
    ? 'التفسير والحواشي'
    : 'بيانات وملاحظات المصدر';
  els.readerExtNotes.textContent = notes;
  els.readerExtNotes.classList.toggle(
    'ltr-prose',
    showTab && state.reader.lang !== 'ar' && state.reader.serverId !== 'quran_mcp' && !/[\u0600-\u06FF]/.test(notes)
  );
  if (!showTab && state.reader.tab === 'ext-notes') {
    switchReaderTab('original');
  }
}

function configureReaderTabsForMode(mode) {
  const isShamela = mode === 'shamela';
  els.readerBodyTab.hidden = !isShamela;
  els.readerFootnotesTab.hidden = !isShamela;
  els.readerPageNav.hidden = !isShamela;
  els.readerTranslatedTab.hidden = isShamela;
  els.readerOriginalTab.hidden = isShamela;
  els.readerParallelTab.hidden = isShamela;
  els.readerExtNotesTab.hidden = true;
  els.readerExtNotes.hidden = true;
  if (els.readerOcrCleanTab) els.readerOcrCleanTab.hidden = true;
  if (els.readerOcrPanel) els.readerOcrPanel.hidden = true;
  if (els.readerLocalOcrTab) els.readerLocalOcrTab.hidden = true;
  if (els.readerLocalOcrPanel) els.readerLocalOcrPanel.hidden = true;
  if (els.readerPageScanLink) els.readerPageScanLink.hidden = true;
  els.readerExternalLink.textContent = 'فتح رابط المصدر';
}

function switchReaderTab(tab) {
  state.reader.tab = tab;
  document.querySelectorAll('.reader-tab').forEach((b) => {
    const active = b.dataset.rtab === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
    b.tabIndex = active ? 0 : -1;
  });
  if (tab === 'body') {
    els.readerProse.setAttribute('aria-labelledby', 'readerBodyTab');
  } else if (tab === 'original') {
    els.readerProse.setAttribute('aria-labelledby', 'readerOriginalTab');
  }
  els.readerDrawer.classList.toggle('parallel-open', tab === 'parallel' || tab === 'ocr-clean');
  els.readerProse.hidden = !(tab === 'body' || tab === 'original');
  els.readerFootnotes.hidden = tab !== 'footnotes';
  els.readerTranslated.hidden = tab !== 'translated';
  els.readerExtNotes.hidden = tab !== 'ext-notes';
  els.readerParallel.hidden = tab !== 'parallel';
  if (els.readerOcrPanel) els.readerOcrPanel.hidden = tab !== 'ocr-clean';
  if (els.readerLocalOcrPanel) els.readerLocalOcrPanel.hidden = tab !== 'local-ocr';
  updateReaderMoreButton();

  if (tab === 'original') {
    els.readerProse.textContent = state.reader.originalText || state.reader.body || 'لا يوجد نص متاح.';
    els.readerProse.classList.toggle('ltr-prose', state.reader.lang !== 'ar');
  } else if (tab === 'body') {
    els.readerProse.classList.remove('ltr-prose');
    els.readerProse.textContent = state.reader.body || 'لا يوجد نص في متن هذه الصفحة.';
  } else if (tab === 'translated') {
    els.readerTranslated.textContent = state.reader.translatedText || 'انقر لترجمة النص…';
    if (!state.reader.translatedText && state.reader.mode === 'external' && state.reader.originalText && state.reader.lang !== 'ar') {
      void loadReaderTranslation();
    }
  } else if (tab === 'ext-notes') {
    els.readerExtNotes.textContent = state.reader.extNotes || 'لا توجد بيانات أو ملاحظات إضافية لهذا المصدر.';
  } else if (tab === 'parallel') {
    els.readerParallelOrig.textContent = state.reader.originalText || '';
    els.readerParallelOrig.classList.toggle('ltr-prose', state.reader.lang !== 'ar');
    els.readerParallelAr.textContent = state.reader.translatedText || 'جارٍ إعداد الترجمة العربية…';
    if (!state.reader.translatedText && state.reader.mode === 'external' && state.reader.originalText && state.reader.lang !== 'ar') {
      void loadReaderTranslation();
    }
  } else if (tab === 'ocr-clean') {
    if (els.readerOcrRaw) {
      els.readerOcrRaw.textContent = state.reader.originalText || '';
      els.readerOcrRaw.classList.toggle('ltr-prose', state.reader.lang !== 'ar');
    }
    if (els.readerOcrCleaned) {
      els.readerOcrCleaned.classList.toggle('ltr-prose', state.reader.lang !== 'ar');
      els.readerOcrCleaned.textContent = state.reader.cleanedOcrText || 'جارٍ تنقيح نص OCR لتسهيل القراءة…';
    }
    if (!state.reader.cleanedOcrText && state.reader.mode === 'external' && state.reader.originalText) {
      void loadReaderOcrClean();
    }
  } else if (tab === 'local-ocr') {
    if (els.readerLocalOcrProse) {
      const hasResult = Boolean(state.reader.localOcrText);
      els.readerLocalOcrProse.classList.toggle('ltr-prose', hasResult && state.reader.lang !== 'ar');
      els.readerLocalOcrProse.textContent = state.reader.localOcrText || (
        state.reader.localOcrFailed
          ? (state.reader.localOcrError
            ? `تعذّرت قراءة الصورة محليًا: ${state.reader.localOcrError} — اضغط «قراءة الصورة» لإعادة المحاولة.`
            : 'تعذّرت قراءة الصفحة تلقائيًا. اضغط «قراءة الصورة» لإعادة المحاولة.')
          : 'اضغط «قراءة الصورة» أو انتظر تحميل نتيجة OCR المحلي.'
      );
    }
    if (els.readerLocalOcrMeta) {
      els.readerLocalOcrMeta.textContent = state.reader.localOcrMeta || DEFAULT_LOCAL_OCR_META;
    }
    if (!state.reader.localOcrText && !state.reader.localOcrFailed && state.ocrSidecarAvailable && state.reader.recordId) {
      void runLocalOcrForReader();
    }
  }
}

async function runLocalOcrForReader() {
  if (!state.reader.recordId || state.reader.serverId !== 'internet_archive') return;
  if (state.reader.localOcrAbortController) {
    try { state.reader.localOcrAbortController.abort(); } catch {}
  }
  const rawVal = String(els.localOcrPageInput?.value ?? '0').trim();
  const parsed = Number.parseInt(rawVal, 10);
  const pageNum = Number.isFinite(parsed) ? Math.max(0, Math.min(9999, parsed)) : 0;
  if (els.localOcrPageInput && (rawVal === '' || !Number.isFinite(parsed) || String(parsed) !== rawVal || parsed !== pageNum)) {
    els.localOcrPageInput.value = String(pageNum);
    showToast(`عُدّل رقم الصفحة إلى ${toArabicDigits(pageNum)} (النطاق المسموح: ٠ إلى ٩٩٩٩)`);
  }
  const rawScript = String(els.localOcrScriptSelect?.value || 'auto').trim().toLowerCase();
  const script = ['auto', 'arabic', 'latin'].includes(rawScript) ? rawScript : 'auto';
  const seq = state.reader.requestSeq;
  const controller = new AbortController();
  state.reader.localOcrAbortController = controller;
  state.reader.localOcrFailed = false;
  state.reader.localOcrError = '';
  if (els.btnRunLocalOcr) els.btnRunLocalOcr.disabled = true;
  els.readerLoadingText.textContent = `يقرأ صورة الصفحة ${pageNum} محليًا (OpenCV + OCR)…`;
  els.readerLoading.hidden = false;
  try {
    const res = await fetch('/api/ocr-page', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: state.reader.recordId,
        page: pageNum,
        lang: state.reader.lang || 'ar',
        script,
      }),
      signal: controller.signal,
    });
    const data = await readApiJson(res);
    if (seq !== state.reader.requestSeq || state.reader.localOcrAbortController !== controller) return;
    if (!res.ok) throw new Error(data.message || data.error || 'تعذّرت قراءة صورة الصفحة محليًا');
    const confPct = Math.round((Number(data.avgConfidence) || 0) * 100);
    state.reader.localOcrPage = pageNum;
    state.reader.localOcrFailed = false;
    state.reader.localOcrError = '';
    state.reader.localOcrText = String(data.text || '').trim() || 'لم يُكتشف نص في هذه الصفحة.';
    state.reader.localOcrMeta = `المحرك: ${data.engine}${data.modelName ? ` (${data.modelName})` : ''} · الدقة التقديرية: ${confPct}% · تصحيحات المعجم: ${Number(data.correctionsCount) || 0} · الصفحة: ${pageNum}${data.cached ? ' · من الذاكرة' : ''}`;
    if (els.readerLocalOcrProse) {
      els.readerLocalOcrProse.classList.toggle('ltr-prose', data.script !== 'arabic');
      els.readerLocalOcrProse.textContent = state.reader.localOcrText;
    }
    if (els.readerLocalOcrMeta) {
      els.readerLocalOcrMeta.textContent = state.reader.localOcrMeta;
    }
    if (data.pageScanUrl && els.readerPageScanLink) {
      state.reader.pageScanUrl = data.pageScanUrl;
      const safeScan = safeAcademicUrl(data.pageScanUrl, 'internet_archive');
      els.readerPageScanLink.href = safeScan;
      els.readerPageScanLink.hidden = safeScan === '#';
    }
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== state.reader.requestSeq || state.reader.localOcrAbortController !== controller) return;
    state.reader.localOcrFailed = true;
    state.reader.localOcrError = friendlyErrorMessage(err);
    if (els.readerLocalOcrProse) {
      els.readerLocalOcrProse.classList.remove('ltr-prose');
      els.readerLocalOcrProse.textContent = `تعذّرت قراءة الصورة محليًا: ${state.reader.localOcrError}`;
    }
  } finally {
    if (state.reader.localOcrAbortController === controller) {
      state.reader.localOcrAbortController = null;
      if (els.btnRunLocalOcr) els.btnRunLocalOcr.disabled = false;
      syncReaderLoadingVisibility();
    }
  }
}

async function loadReaderOcrClean() {
  if (!state.reader.originalText) return;
  if (state.reader.ocrAbortController) {
    try { state.reader.ocrAbortController.abort(); } catch {}
  }
  const seq = state.reader.requestSeq;
  const controller = new AbortController();
  state.reader.ocrAbortController = controller;
  const targetEv = state.reader.evRef;
  els.readerLoadingText.textContent = 'ينقّح نص OCR لتسهيل القراءة…';
  els.readerLoading.hidden = false;
  try {
    const res = await fetch('/api/clean-ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceId: `${state.reader.serverId}:${state.reader.recordId}`,
        title: state.reader.originalTitle || state.reader.title,
        text: state.reader.originalText.slice(0, 12_000),
        lang: state.reader.lang || 'ar',
      }),
      signal: controller.signal,
    });
    const data = await readApiJson(res);
    if (seq !== state.reader.requestSeq || state.reader.ocrAbortController !== controller) return;
    if (!res.ok) {
      if (data?.error === 'LLM_NOT_CONFIGURED') {
        openLlmModal(data.message);
      }
      throw new Error(data.message || data.error || 'تعذّر تنقيح نص OCR');
    }
    state.reader.cleanedOcrText = String(data.cleanedText || '').trim();
    if (targetEv) {
      targetEv._cleanedOcrText = state.reader.cleanedOcrText;
      saveSessions();
    }
    if (els.readerOcrCleaned) {
      els.readerOcrCleaned.textContent = state.reader.cleanedOcrText;
    }
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== state.reader.requestSeq || state.reader.ocrAbortController !== controller) return;
    if (els.readerOcrCleaned) {
      els.readerOcrCleaned.textContent = `تعذّر تنقيح النص: ${friendlyErrorMessage(err)}`;
    }
  } finally {
    if (state.reader.ocrAbortController === controller) {
      state.reader.ocrAbortController = null;
      syncReaderLoadingVisibility();
    }
  }
}

async function loadReaderTranslation() {
  if (!state.reader.originalText) return;
  if (state.reader.translateAbortController) {
    try { state.reader.translateAbortController.abort(); } catch {}
  }
  const seq = state.reader.requestSeq;
  const controller = new AbortController();
  state.reader.translateAbortController = controller;
  const targetEv = state.reader.evRef;
  els.readerLoadingText.textContent = 'يُترجم النص ترجمةً أكاديمية دقيقة…';
  els.readerLoading.hidden = false;
  try {
    const res = await requestTranslation({
      sourceId: `${state.reader.serverId}:${state.reader.recordId}`,
      title: state.reader.originalTitle || state.reader.title,
      text: state.reader.originalText.slice(0, 8000),
      sourceLang: state.reader.lang || 'en',
      targetLang: 'ar',
      domainId: state.reader.domainId || '',
      kind: 'source',
      signal: controller.signal,
    });
    if (seq !== state.reader.requestSeq || state.reader.translateAbortController !== controller) return;
    state.reader.translatedTitle = res.translatedTitle || state.reader.title;
    state.reader.translatedText = res.translatedText;
    if (targetEv) {
      targetEv._translatedTitle = state.reader.translatedTitle;
      targetEv._translatedText = res.translatedText;
      saveSessions();
    }
    els.readerTranslated.textContent = res.translatedText;
    els.readerParallelAr.textContent = res.translatedText;
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== state.reader.requestSeq || state.reader.translateAbortController !== controller) return;
    const msg = `تعذّرت الترجمة: ${friendlyErrorMessage(err)}`;
    els.readerTranslated.textContent = msg;
    els.readerParallelAr.textContent = msg;
  } finally {
    if (state.reader.translateAbortController === controller) {
      state.reader.translateAbortController = null;
      syncReaderLoadingVisibility();
    }
  }
}

function friendlyErrorMessage(rawMsg) {
  const msg = String(rawMsg?.message ?? rawMsg ?? '').trim();
  if (rawMsg?.name === 'AbortError' || rawMsg?.name === 'TimeoutError' ||
      /operation was aborted|aborterror|timeouterror|timed?\s*out|\babort(?:ed)?\b/i.test(msg)) {
    return 'انقطع الاتصال أو انتهت مهلة الطلب مؤقتًا. أعد المحاولة بعد لحظات.';
  }
  if (!msg) return 'حدث خطأ غير متوقع؛ أعد المحاولة بعد لحظات.';
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return 'تعذّر الوصول إلى الخادم مؤقتًا. تأكّد من استمرار تشغيل الخادم ثم أعد المحاولة.';
  }
  if (msg.startsWith('{')) {
    try {
      const parsed = JSON.parse(msg);
      if (String(parsed.error || '').toLowerCase() === 'busy' || /workers are busy/i.test(String(parsed.message || ''))) {
        const secs = Math.min(Math.max(Number(parsed.details?.retry_after_seconds || 4) || 4, 1), 10);
        return `أحد خوادم المصادر مزدحم حاليًا (ضغط مؤقت). انتظر قرابة ${secs} ثوانٍ ثم أعد المحاولة.`;
      }
      if (parsed.message) return 'تعذّر إتمام الطلب حاليًا؛ أعد المحاولة بعد قليل.';
    } catch {}
  }
  return msg;
}

async function readApiJson(res) {
  const raw = await res.text();
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed.error === 'string' && parsed.error !== 'LLM_NOT_CONFIGURED') {
      parsed.error = friendlyErrorMessage(parsed.error);
    }
    return parsed;
  } catch {
    return { error: `استجابة غير متوقعة من الخادم (HTTP ${res.status})` };
  }
}

function updateReaderMoreButton() {
  if (!els.btnReaderMore) return;
  const show = state.reader.mode === 'shamela' && state.reader.tab === 'body' && Boolean(state.reader.bodyNextCursor);
  els.btnReaderMore.hidden = !show;
}

async function openReader({ book_id, page_id, title = '', author = '', citation = null, initialTab = 'body' }) {
  captureReaderReturnFocus();
  cancelReaderRequests();
  const seq = state.reader.requestSeq;
  const controller = new AbortController();
  state.reader.abortController = controller;

  state.reader.open = true;
  state.reader.mode = 'shamela';
  state.reader.book_id = book_id;
  state.reader.page_id = page_id;
  state.reader.serverId = 'shamela';
  state.reader.lang = 'ar';
  state.reader.author = author || '';
  state.reader.citation = citation;
  state.reader.body = '';
  state.reader.footnotes = '';
  state.reader.navigation = {};
  state.reader.bodyNextCursor = null;
  state.reader.extNotes = '';
  state.reader.evRef = null;
  state.reader.domainId = '';
  configureReaderTabsForMode('shamela');

  els.readerDrawer.hidden = false;
  els.readerBookTitle.classList.remove('ltr-prose');
  els.readerBookTitle.textContent = title || 'صفحة المصدر';
  els.readerEyebrow.textContent = state.reader.author ? `مقعد القراءة · ${state.reader.author}` : 'مقعد القراءة';
  els.readerCitationLine.textContent = citation?.label || `المعرف: ${toArabicDigits(book_id)} / ${toArabicDigits(page_id)}`;
  els.readerExternalLink.hidden = false;
  els.readerExternalLink.href = safeShamelaUrl(citation?.url, book_id, page_id);
  els.readerProse.textContent = '';
  els.readerFootnotes.textContent = '';
  els.readerFootnotesTab.textContent = 'حاشية المحقق';
  if (els.btnReaderMore) els.btnReaderMore.hidden = true;
  els.readerLoadingText.textContent = 'يفتح الصفحة من المصدر…';
  els.readerLoading.hidden = false;
  els.btnPrevPage.disabled = true;
  els.btnNextPage.disabled = true;
  switchReaderTab(initialTab);

  try {
    const res = await fetch('/api/open-page', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ book_id, page_id, includeFootnotes: true }),
      signal: controller.signal,
    });
    const data = await readApiJson(res);
    if (seq !== state.reader.requestSeq || state.reader.abortController !== controller) return;
    if (!res.ok) throw new Error(data.error || 'تعذّر فتح الصفحة');

    state.reader.citation = data.citation || citation;
    state.reader.navigation = data.navigation || {};
    state.reader.body = data.body || '';
    state.reader.bodyNextCursor = data.body_next_cursor || null;
    state.reader.footnotes = data.footnotes || '';

    const citLabel = state.reader.citation?.label || '';
    if (citLabel && (!title || title === citLabel)) {
      els.readerBookTitle.textContent = citLabel.replace(/\s*\([^)]+\)\s*$/, '').trim() || title;
    }
    els.readerCitationLine.textContent = citLabel || `معرف الصفحة: ${toArabicDigits(page_id)}`;
    els.readerExternalLink.href = safeShamelaUrl(state.reader.citation?.url, book_id, page_id);

    els.readerProse.textContent = state.reader.body || 'لا يوجد نص في متن هذه الصفحة.';
    updateReaderMoreButton();
    if (state.reader.footnotes) {
      els.readerFootnotes.classList.remove('footnotes-empty');
      els.readerFootnotes.textContent = state.reader.footnotes;
      els.readerFootnotesTab.textContent = 'حاشية المحقق (متاحة)';
    } else {
      els.readerFootnotes.classList.add('footnotes-empty');
      els.readerFootnotes.textContent = 'لا توجد حاشية مسجّلة لهذه الصفحة في هذه الطبعة.';
      els.readerFootnotesTab.textContent = 'حاشية المحقق';
    }

    els.btnPrevPage.disabled = !state.reader.navigation.previous_page_id;
    els.btnNextPage.disabled = !state.reader.navigation.next_page_id;
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== state.reader.requestSeq || state.reader.abortController !== controller) return;
    els.readerProse.textContent = `تعذّر فتح الصفحة: ${friendlyErrorMessage(err)}`;
  } finally {
    if (state.reader.abortController === controller) {
      state.reader.abortController = null;
      syncReaderLoadingVisibility();
    }
  }
}

async function loadMoreReaderBody() {
  if (state.reader.mode !== 'shamela' || !state.reader.bodyNextCursor || !els.btnReaderMore) return;
  if (state.reader.moreAbortController) {
    try { state.reader.moreAbortController.abort(); } catch {}
  }
  const seq = state.reader.requestSeq;
  const controller = new AbortController();
  state.reader.moreAbortController = controller;
  const cursor = state.reader.bodyNextCursor;
  els.btnReaderMore.disabled = true;
  els.btnReaderMore.textContent = 'جارٍ تحميل بقية الصفحة…';
  try {
    const res = await fetch('/api/open-page', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        book_id: state.reader.book_id,
        page_id: state.reader.page_id,
        includeFootnotes: false,
        cursor,
      }),
      signal: controller.signal,
    });
    const data = await readApiJson(res);
    if (seq !== state.reader.requestSeq || state.reader.moreAbortController !== controller) return;
    if (!res.ok) throw new Error(data.error || 'تعذّر تحميل بقية الصفحة');
    const extra = String(data.body || '');
    if (extra) {
      state.reader.body = `${state.reader.body}\n\n${extra}`;
      els.readerProse.textContent = state.reader.body;
    }
    state.reader.bodyNextCursor = data.body_next_cursor || null;
    updateReaderMoreButton();
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== state.reader.requestSeq || state.reader.moreAbortController !== controller) return;
    showToast(friendlyErrorMessage(err));
  } finally {
    if (state.reader.moreAbortController === controller) {
      state.reader.moreAbortController = null;
      if (els.btnReaderMore) {
        els.btnReaderMore.disabled = false;
        els.btnReaderMore.textContent = 'تحميل بقية الصفحة';
      }
      syncReaderLoadingVisibility();
    }
  }
}

async function openAcademicReader(ev, domainId = '', queryHint = '') {
  captureReaderReturnFocus();
  cancelReaderRequests();
  const seq = state.reader.requestSeq;

  state.reader.open = true;
  state.reader.mode = 'external';
  state.reader.serverId = ev.serverId || '';
  state.reader.recordId = ev.recordId || '';
  state.reader.originalTitle = ev.originalTitle || ev.title || '';
  state.reader.title = ev.title || state.reader.originalTitle;
  state.reader.author = ev.author || '';
  state.reader.lang = ev.lang || 'en';
  state.reader.citation = ev.citation || null;
  state.reader.bodyNextCursor = null;
  state.reader.originalText = ev.originalText || ev.text || '';
  state.reader.translatedText = ev._translatedText || '';
  state.reader.translatedTitle = ev._translatedTitle || '';
  state.reader.cleanedOcrText = ev._cleanedOcrText || '';
  state.reader.localOcrText = '';
  state.reader.localOcrMeta = '';
  state.reader.localOcrPage = 0;
  state.reader.localOcrFailed = false;
  state.reader.localOcrError = '';
  state.reader.pageScanUrl = String(ev.metadata?.pageScanUrl || '');
  state.reader.domainId = domainId || '';
  state.reader.evRef = ev;
  state.reader.extNotes = String(ev.footnotes || '').trim();
  const preloadedLocalOcr = Boolean(ev.fullTextSource === 'ia_local_ocr' && ev.metadata?.localOcrApplied && (ev.originalText || ev.text));
  if (preloadedLocalOcr) {
    const pg = Number(ev.metadata.localOcrPage) || 0;
    const confPct = Math.round((Number(ev.metadata.localOcrConfidence) || 0) * 100);
    state.reader.localOcrText = ev.originalText || ev.text || '';
    state.reader.localOcrPage = pg;
    state.reader.localOcrMeta = `المحرك: ${ev.metadata.localOcrEngine || 'local'}${ev.metadata.localOcrModel ? ` (${ev.metadata.localOcrModel})` : ''} · الدقة التقديرية: ${confPct}% · الصفحة: ${pg} · مقروء تلقائيًا قبل الإجابة`;
    if (els.localOcrPageInput) els.localOcrPageInput.value = String(pg);
    if (els.readerLocalOcrMeta) els.readerLocalOcrMeta.textContent = state.reader.localOcrMeta;
    if (els.readerLocalOcrProse) {
      els.readerLocalOcrProse.classList.toggle('ltr-prose', state.reader.lang !== 'ar');
      els.readerLocalOcrProse.textContent = state.reader.localOcrText;
    }
  } else {
    if (els.localOcrPageInput) els.localOcrPageInput.value = '0';
    if (els.readerLocalOcrMeta) els.readerLocalOcrMeta.textContent = DEFAULT_LOCAL_OCR_META;
    if (els.readerLocalOcrProse) els.readerLocalOcrProse.textContent = '';
  }
  if (els.localOcrScriptSelect) els.localOcrScriptSelect.value = 'auto';

  const formatReaderEyebrow = (source) => {
    const depthLabel = getContentDepthLabel(source.contentDepth);
    const localTag = (source.fullTextSource === 'ia_local_ocr' || source.metadata?.localOcrApplied) ? ' · OCR محلي' : '';
    const ocrWarn = source.metadata?.ocrQuality === 'low' ? ' · OCR منخفض الدقة' : '';
    return `${source.serverNameAr || source.serverId}${source.author ? ` · ${source.author}` : ''}${depthLabel ? ` · ${depthLabel}` : ''}${localTag}${ocrWarn}`;
  };

  configureReaderTabsForMode('external');
  if (els.btnReaderMore) els.btnReaderMore.hidden = true;
  els.readerDrawer.hidden = false;
  els.readerBookTitle.classList.toggle('ltr-prose', state.reader.lang !== 'ar');
  els.readerBookTitle.textContent = state.reader.title || 'مصدر أكاديمي';
  els.readerEyebrow.textContent = formatReaderEyebrow(ev);
  els.readerCitationLine.textContent = ev.citation?.label || '';
  const safeHref = safeAcademicUrl(ev.citation?.url, ev.serverId);
  els.readerExternalLink.href = safeHref;
  els.readerExternalLink.hidden = safeHref === '#';

  const isForeign = state.reader.lang !== 'ar';
  els.readerTranslatedTab.hidden = !isForeign;
  els.readerParallelTab.hidden = !isForeign;
  updateExternalNotesTab();
  updateOcrReaderControls(ev);
  switchReaderTab('original');

  if (ev.canOpenFull && ev.serverId && ev.recordId) {
    const controller = new AbortController();
    state.reader.abortController = controller;
    els.readerLoadingText.textContent = `يجلب السجل الكامل من ${ev.serverNameAr || ev.serverId}…`;
    els.readerLoading.hidden = false;
    try {
      const res = await fetch('/api/open-source', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverId: ev.serverId,
          id: ev.recordId,
          ...(queryHint ? { query: String(queryHint).slice(0, 300) } : {}),
        }),
        signal: controller.signal,
      });
      const data = await readApiJson(res);
      if (seq !== state.reader.requestSeq || state.reader.abortController !== controller) return;
      if (res.ok) {
        let changed = false;
        const incomingText = String(data.originalText || '');
        if (incomingText) {
          const prevText = state.reader.originalText || '';
          const textExpanded = incomingText !== prevText && incomingText.length > prevText.length + 120;
          state.reader.originalText = incomingText;
          if (textExpanded) {
            ev.originalText = incomingText;
            state.reader.translatedText = '';
            state.reader.translatedTitle = '';
            ev._translatedText = '';
            ev._translatedTitle = '';
            state.reader.cleanedOcrText = '';
            ev._cleanedOcrText = '';
            changed = true;
            if (els.readerOcrRaw) {
              els.readerOcrRaw.textContent = state.reader.originalText;
              els.readerOcrRaw.classList.toggle('ltr-prose', state.reader.lang !== 'ar');
            }
            if (els.readerOcrCleaned) {
              els.readerOcrCleaned.textContent = '';
            }
            if (state.reader.tab === 'translated' || state.reader.tab === 'parallel') {
              void loadReaderTranslation();
            } else if (state.reader.tab === 'ocr-clean') {
              void loadReaderOcrClean();
            }
          }
          if (state.reader.tab === 'original') {
            els.readerProse.textContent = state.reader.originalText;
          } else if (state.reader.tab === 'parallel') {
            els.readerParallelOrig.textContent = state.reader.originalText;
          } else if (state.reader.tab === 'ocr-clean' && els.readerOcrRaw) {
            els.readerOcrRaw.textContent = state.reader.originalText;
          }
        }
        if (data.contentDepth && ev.contentDepth !== data.contentDepth) {
          ev.contentDepth = data.contentDepth;
          changed = true;
          const evKey = ev.id || `${ev.serverId}:${ev.recordId}`;
          const newDepthLabel = getContentDepthLabel(data.contentDepth);
          document.querySelectorAll('.evidence-card').forEach((cardEl) => {
            if (cardEl.dataset.evId !== evKey) return;
            const badges = cardEl.querySelector('.ev-badges');
            if (!badges) return;
            let badge = badges.querySelector('.ev-depth-badge');
            if (!newDepthLabel) {
              if (badge) badge.remove();
              return;
            }
            if (!badge) {
              badge = document.createElement('span');
              badges.appendChild(badge);
            }
            badge.className = `ev-depth-badge${data.contentDepth === 'full_text' ? ' full' : ''}`;
            badge.textContent = newDepthLabel;
          });
        }
        if (data.fullTextSource && ev.fullTextSource !== data.fullTextSource) {
          ev.fullTextSource = data.fullTextSource;
          changed = true;
        }
        if (data.metadata && typeof data.metadata === 'object') {
          ev.metadata = { ...(ev.metadata || {}), ...data.metadata };
          state.reader.pageScanUrl = String(ev.metadata.pageScanUrl || '');
          changed = true;
        }
        updateOcrReaderControls(ev);
        if (data.author && !ev.author) {
          ev.author = data.author;
          state.reader.author = data.author;
          changed = true;
        }
        els.readerEyebrow.textContent = formatReaderEyebrow(ev);
        if (data.year && !ev.year) {
          ev.year = data.year;
          changed = true;
        }
        if (data.title) {
          state.reader.title = data.title;
          state.reader.originalTitle = data.originalTitle || data.title;
          els.readerBookTitle.textContent = data.title;
        }
        if (data.citation?.url) {
          state.reader.citation = data.citation;
          if (typeof data.citation.label === 'string') {
            els.readerCitationLine.textContent = data.citation.label;
          }
          const updatedHref = safeAcademicUrl(data.citation.url, ev.serverId);
          els.readerExternalLink.href = updatedHref;
          els.readerExternalLink.hidden = updatedHref === '#';
        }
        const incomingNotes = String(data.footnotes || '').trim();
        if (incomingNotes) {
          state.reader.extNotes = incomingNotes;
          if (ev.footnotes !== incomingNotes) {
            ev.footnotes = incomingNotes;
            changed = true;
          }
          updateExternalNotesTab();
          if (state.reader.tab === 'ext-notes') {
            els.readerExtNotes.textContent = state.reader.extNotes;
          }
        }
        if (changed) saveSessions();
      }
    } catch (err) {
      if (err?.name === 'AbortError' || seq !== state.reader.requestSeq || state.reader.abortController !== controller) return;
      // Keep already-loaded snippet gracefully
    } finally {
      if (state.reader.abortController === controller) {
        state.reader.abortController = null;
        syncReaderLoadingVisibility();
      }
    }
  }
}

// ============================================================
// Accessibility Focus Trap & Return-Focus Helpers
// ============================================================
const DEFAULT_LLM_MODAL_INTRO_HTML = els.llmModalIntro ? els.llmModalIntro.innerHTML : '';
const focusReturnMap = {
  llmModal: null,
  aboutModal: null,
  readerDrawer: null,
  scopePanel: null,
  historyDrawer: null,
};

function getFocusableElements(container) {
  if (!container) return [];
  return [...container.querySelectorAll(
    'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
  )].filter((el) => {
    if (el.hidden || el.closest('[hidden]')) return false;
    return el.getClientRects().length > 0;
  });
}

function trapFocusKeydown(e, container) {
  if (e.key !== 'Tab' || !container || container.hidden) return false;
  const focusables = getFocusableElements(container);
  if (!focusables.length) return false;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (!container.contains(active)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
    return true;
  }
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
    return true;
  }
  if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

function restoreFocusFor(key, fallbackEl = null) {
  const prev = focusReturnMap[key];
  focusReturnMap[key] = null;
  const target = (prev && prev.isConnected && !prev.hidden && !prev.closest('[hidden]') && prev.getClientRects().length > 0)
    ? prev
    : fallbackEl;
  if (target && typeof target.focus === 'function') {
    try { target.focus({ preventScroll: true }); } catch {}
  }
}

function captureReaderReturnFocus() {
  if (els.readerDrawer.hidden && document.activeElement instanceof HTMLElement) {
    focusReturnMap.readerDrawer = document.activeElement;
  }
}

function syncHistoryAriaExpanded(open) {
  [els.btnHistory, els.navHistory, els.footerHistory].forEach((b) => {
    if (b) b.setAttribute('aria-expanded', String(Boolean(open)));
  });
}

function setHistoryOpen(open, triggerEl = null) {
  const next = Boolean(open);
  if (next && els.historyDrawer.hidden) {
    focusReturnMap.historyDrawer = triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }
  els.historyDrawer.hidden = !next;
  syncHistoryAriaExpanded(next);
  if (next) {
    const focusables = getFocusableElements(els.historyDrawer);
    if (focusables[0]) focusables[0].focus();
  } else {
    restoreFocusFor('historyDrawer', els.navHistory?.getClientRects().length ? els.navHistory : els.btnHistory);
  }
}

function closeReaderDrawer() {
  cancelReaderRequests();
  els.readerLoading.hidden = true;
  els.readerDrawer.hidden = true;
  els.readerDrawer.classList.remove('parallel-open');
  state.reader.open = false;
  restoreFocusFor('readerDrawer', els.promptInput);
}

// ============================================================
// Modals helper (clears duplicate error bubbles cleanly)
// ============================================================
function openLlmModal(message = '') {
  document.querySelectorAll('.error-note').forEach((el) => {
    if (/مفتاح|LLM_NOT_CONFIGURED/.test(el.textContent || '')) el.closest('.turn-agent')?.remove();
  });
  if (els.llmModalIntro) {
    const customMsg = typeof message === 'string' ? message.trim() : '';
    if (customMsg) {
      els.llmModalIntro.textContent = customMsg;
    } else if (DEFAULT_LLM_MODAL_INTRO_HTML) {
      els.llmModalIntro.innerHTML = DEFAULT_LLM_MODAL_INTRO_HTML;
    }
  }
  if (els.llmModal.hidden && document.activeElement instanceof HTMLElement) {
    focusReturnMap.llmModal = document.activeElement;
  }
  els.llmModal.hidden = false;
  els.btnModalClose.focus();
}

// ============================================================
// Submitting a Question
// ============================================================
function resizePromptInput() {
  els.promptInput.style.height = 'auto';
  const nextHeight = Math.min(els.promptInput.scrollHeight, 180);
  els.promptInput.style.height = `${nextHeight}px`;
  els.promptInput.style.overflowY = els.promptInput.scrollHeight > 180 ? 'auto' : 'hidden';
}

async function fetchResearchJson(url, options, signal) {
  const request = new AbortController();
  const abortRequest = () => request.abort();
  const timer = setTimeout(abortRequest, RESEARCH_REQUEST_TIMEOUT_MS);
  if (signal?.aborted) abortRequest();
  else signal?.addEventListener('abort', abortRequest, { once: true });
  try {
    const response = await fetch(url, { ...options, signal: request.signal });
    const data = await readApiJson(response);
    return { response, data: data || {} };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortRequest);
  }
}

function waitForResearchPoll(signal, delayMs = RESEARCH_POLL_INTERVAL_MS) {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener('abort', finish, { once: true });
  });
}

async function pollResearchJob(research, statusEl) {
  const { signal } = research.controller;
  let failedPolls = 0;
  while (!signal.aborted && Date.now() < research.deadline) {
    const delayMs = failedPolls > 0
      ? Math.min(Math.round(RESEARCH_POLL_INTERVAL_MS * (1.6 ** failedPolls)), RESEARCH_POLL_MAX_INTERVAL_MS)
      : RESEARCH_POLL_INTERVAL_MS;
    await waitForResearchPoll(signal, delayMs);
    if (signal.aborted || Date.now() >= research.deadline) break;

    let poll;
    try {
      poll = await fetchResearchJson(research.jobUrl, { cache: 'no-store' }, signal);
    } catch (err) {
      if (signal.aborted || ++failedPolls > RESEARCH_POLL_RETRIES) throw err;
      statusEl.textContent = `انقطع الاتصال مؤقتًا — يعيد المحاولة (${toArabicDigits(failedPolls)}/${toArabicDigits(RESEARCH_POLL_RETRIES)})…`;
      continue;
    }

    const { response, data } = poll;
    if (!response.ok) {
      const transient = response.status === 408 || response.status === 429 || response.status >= 500;
      if (transient && ++failedPolls <= RESEARCH_POLL_RETRIES) {
        statusEl.textContent = `خادم البحث مشغول مؤقتًا — يعيد المحاولة (${toArabicDigits(failedPolls)}/${toArabicDigits(RESEARCH_POLL_RETRIES)})…`;
        continue;
      }
      if (response.status === 404) {
        research.jobUrl = null;
        throw new Error('انقطعت مهمة البحث على الخادم (ربما أُعيد تشغيله). اضغط «إعادة المحاولة» للبدء من جديد.');
      }
      throw new Error(data.message || data.error || 'تعذّر متابعة البحث.');
    }

    failedPolls = 0;
    if (typeof data.statusMessage === 'string' && data.statusMessage) {
      statusEl.textContent = data.statusMessage;
    }
    if (data.status === 'running') continue;
    if (data.status === 'done' && data.result) {
      research.jobUrl = null;
      return data.result;
    }
    if (data.status === 'error') {
      research.jobUrl = null;
      if (data.error === 'LLM_NOT_CONFIGURED' || data.code === 'LLM_NOT_CONFIGURED') {
        const cfgErr = new Error(data.message || LLM_REQUIRED_MESSAGE);
        cfgErr.code = 'LLM_NOT_CONFIGURED';
        cfgErr.displayMessage = data.message || '';
        throw cfgErr;
      }
      throw new Error(data.message || data.error || 'تعذّر إكمال البحث. أعد المحاولة بعد لحظات.');
    }
    throw new Error('استجابة بحث غير متوقعة من الخادم.');
  }
  throw new Error(RESEARCH_TIMEOUT_MESSAGE);
}

function cancelResearchJob(research) {
  if (!research.jobUrl) return;
  const url = research.jobUrl;
  research.jobUrl = null;
  fetch(url, { method: 'DELETE', keepalive: true }).catch(() => {});
}

function removePendingResearch(research) {
  research.pending.remove();
  research.userTurn.remove();
  if (!els.messagesStream.childElementCount) {
    els.welcomeView.hidden = false;
    els.messagesStream.hidden = true;
    syncComposerDisclaimerVisibility();
  }
}

function cancelActiveResearch() {
  const research = state.activeResearch;
  if (!research) return;
  state.activeResearch = null;
  research.controller.abort();
  cancelResearchJob(research);
  removePendingResearch(research);
  els.btnSend.disabled = false;
}

async function handleSubmit(questionText) {
  const question = questionText.trim();
  if (!question || state.activeResearch) return;

  els.btnSend.disabled = true;
  els.scopePanel.hidden = true;
  els.btnScope.setAttribute('aria-expanded', 'false');

  const options = getOptions();
  els.welcomeView.hidden = true;
  els.messagesStream.hidden = false;
  syncComposerDisclaimerVisibility();

  const uDiv = document.createElement('div');
  uDiv.className = 'turn-user';
  uDiv.innerHTML = `<div class="user-bubble">${escapeHtml(question)}</div>`;
  els.messagesStream.appendChild(uDiv);

  const pending = document.createElement('div');
  pending.className = 'turn-agent';
  pending.innerHTML = `
    <div class="quiet-loading">
      <span class="quiet-rule" aria-hidden="true"></span>
      <span class="live-status-text" role="status">يحلل السؤال ويُعدّ خطة البحث…</span>
      <button type="button" class="pill-btn subtle">إلغاء البحث</button>
    </div>
  `;
  els.messagesStream.appendChild(pending);
  els.streamScroll.scrollTo({ top: els.streamScroll.scrollHeight, behavior: 'smooth' });

  const research = {
    controller: new AbortController(),
    deadline: Date.now() + RESEARCH_TIMEOUT_MS,
    jobUrl: null,
    pending,
    userTurn: uDiv,
  };
  state.activeResearch = research;
  const deadlineTimer = setTimeout(() => research.controller.abort(), RESEARCH_TIMEOUT_MS);
  const statusEl = pending.querySelector('.live-status-text');
  pending.querySelector('button').addEventListener('click', () => {
    cancelActiveResearch();
    els.promptInput.focus();
  });

  const memPayload = buildConversationMemoryPayload();
  const submittingSessionId = state.currentSessionId;

  try {
    const { response, data } = await fetchResearchJson(RESEARCH_JOBS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question,
        options,
        ...(memPayload.history.length ? { history: memPayload.history } : {}),
        ...(memPayload.sessionMemory?.summary ? { sessionMemory: memPayload.sessionMemory } : {}),
      }),
    }, research.controller.signal);
    if (response.status === 202 && typeof data.jobId === 'string' &&
        data.jobId.length === 32 && /^[a-f0-9]{32}$/.test(data.jobId)) {
      research.jobUrl = `${RESEARCH_JOBS_URL}/${data.jobId}`;
    }
    if (state.activeResearch !== research) return;

    if (response.status === 400 && data.error === 'LLM_NOT_CONFIGURED') {
      removePendingResearch(research);
      els.promptInput.value = questionText;
      resizePromptInput();
      els.welcomeLlmState.textContent = LLM_REQUIRED_MESSAGE;
      openLlmModal(data.message || '');
      return;
    }
    if (!response.ok) {
      throw new Error(data.message || data.error || 'تعذّر بدء البحث.');
    }

    let result;
    if (response.status === 200 && data.status === 'done' && data.result) {
      result = data.result;
    } else if (research.jobUrl && data.status === 'running') {
      if (typeof data.statusMessage === 'string' && data.statusMessage) {
        statusEl.textContent = data.statusMessage;
      }
      result = await pollResearchJob(research, statusEl);
    } else {
      throw new Error('استجابة بحث غير متوقعة من الخادم.');
    }
    if (state.activeResearch !== research) return;
    if (research.controller.signal.aborted || Date.now() >= research.deadline) {
      throw new Error(RESEARCH_TIMEOUT_MESSAGE);
    }

    const finalTurn = { ...result, question, options };
    const agentTurn = renderTurnElement(finalTurn).lastChild;
    const sess = ensureSession(question);
    sess.turns.push(finalTurn);
    if (result.sessionMemory?.summary && (!submittingSessionId || sess.id === submittingSessionId)) {
      sess.memory = result.sessionMemory;
    }
    saveSessions();
    renderSessionMemoryIndicator();
    pending.replaceWith(agentTurn);
  } catch (err) {
    if (state.activeResearch !== research) return;
    if (err?.code === 'LLM_NOT_CONFIGURED') {
      removePendingResearch(research);
      els.promptInput.value = questionText;
      resizePromptInput();
      els.welcomeLlmState.textContent = LLM_REQUIRED_MESSAGE;
      openLlmModal(err.displayMessage || '');
      return;
    }
    const cleanMsg = research.controller.signal.aborted || Date.now() >= research.deadline
      ? RESEARCH_TIMEOUT_MESSAGE
      : friendlyErrorMessage(err);
    const failedTurn = { question, error: cleanMsg };
    ensureSession(question).turns.push(failedTurn);
    saveSessions();
    const errorEl = renderTurnElement(failedTurn).lastChild;
    pending.replaceWith(errorEl);
  } finally {
    clearTimeout(deadlineTimer);
    cancelResearchJob(research);
    if (state.activeResearch === research) {
      state.activeResearch = null;
      els.btnSend.disabled = false;
    }
  }
  if (els.promptInput.value === questionText) {
    els.promptInput.value = '';
    els.promptInput.style.height = 'auto';
  }
}

// ============================================================
// Boot & Event Wiring
// ============================================================
const LEGACY_SERVER_ALIASES = {
  pubmed: 'europepmc',
  crossref: 'openaire',
};

async function fetchJsonSafeClient(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function initBootData() {
  const [healthRes, catRes, spRes, srvRes] = await Promise.allSettled([
    fetchJsonSafeClient('/api/health'),
    fetchJsonSafeClient('/api/categories'),
    fetchJsonSafeClient('/api/specializations'),
    fetchJsonSafeClient('/api/servers'),
  ]);
  const health = healthRes.status === 'fulfilled' ? healthRes.value : null;
  const catData = catRes.status === 'fulfilled' ? catRes.value : null;
  const spData = spRes.status === 'fulfilled' ? spRes.value : null;
  const srvData = srvRes.status === 'fulfilled' ? srvRes.value : null;

  state.categories = catData?.categories || [];
  state.specializations = spData?.specializations || [];
  const specAliases = spData?.aliases && typeof spData.aliases === 'object' ? spData.aliases : {};
  state.servers = (srvData?.servers || []).map((srv) => ({
    ...srv,
    _compiledPatterns: (srv.allowedCitationPatterns || []).flatMap((pat) => {
      try {
        return [new RegExp(pat)];
      } catch {
        return [];
      }
    }),
  }));
  state.maxActiveServers = Number(srvData?.maxActiveServers || health?.maxActiveServers || 5);
  state.serverMap = new Map(state.servers.map((s) => [s.id, s]));
  state.ocrSidecarAvailable = Boolean(health?.ocrSidecar?.ok);

  if (!catData && !spData && !srvData) {
    els.connectionHint.textContent = 'الوسيط المحلي غير متصل';
    return;
  }

  if (els.welcomeServersMeta) {
    const avail = health?.availableServersCount ?? state.servers.filter((s) => s.available).length;
    const hubsCount = state.specializations.length;
    els.welcomeServersMeta.textContent = hubsCount
      ? `${toArabicDigits(hubsCount)} محاور بحثية — ${toArabicDigits(avail)} خادمًا متاحًا للقراءة فقط`
      : `${toArabicDigits(avail)} خادمًا متاحًا للقراءة فقط`;
  }
  const availCount = health?.availableServersCount ?? state.servers.filter((s) => s.available).length;
  if (health) {
    els.connectionHint.textContent = availCount > 0
      ? `متصل بـ ${toArabicDigits(availCount)} خادمًا أكاديميًا ومصدريًا · للقراءة فقط`
      : 'لا تتوفر خوادم بحث نشطة حاليًا';
  } else {
    els.connectionHint.textContent = 'حالة الاتصال غير متاحة مؤقتًا';
  }
  if (health?.llm) {
    els.welcomeLlmState.textContent = health.llm.configured
      ? `جاهز للبحث الموثّق (${health.llm.provider || 'مزوّد البحث'})`
      : LLM_REQUIRED_MESSAGE;
  }

  els.categorySelect.innerHTML = '<option value="">جميع الأقسام (٤٠ قسمًا)</option>';
  for (const c of state.categories) {
    const opt = document.createElement('option');
    opt.value = String(c.id);
    opt.textContent = c.name;
    els.categorySelect.appendChild(opt);
  }

  els.specializationSelect.innerHTML = '';
  const orderedSpecs = [...state.specializations].sort((a, b) => {
    if (a.id === DEFAULT_SPECIALIZATION) return -1;
    if (b.id === DEFAULT_SPECIALIZATION) return 1;
    return 0;
  });
  for (const sp of orderedSpecs) {
    const opt = document.createElement('option');
    opt.value = sp.id;
    opt.textContent = sp.id === DEFAULT_SPECIALIZATION
      ? `${sp.code} — ${sp.nameAr} (الافتراضي)`
      : `${sp.code} — ${sp.nameAr}`;
    els.specializationSelect.appendChild(opt);
  }

  let prefsMigrated = false;
  if (state.specialization) {
    const mappedSpec = specAliases[state.specialization] || state.specialization;
    if (state.specializations.some((s) => s.id === mappedSpec)) {
      if (mappedSpec !== state.specialization) prefsMigrated = true;
      state.specialization = mappedSpec;
      state.explicitShamelaDefault = false;
    } else {
      state.specialization = DEFAULT_SPECIALIZATION;
      state.explicitShamelaDefault = false;
      prefsMigrated = true;
    }
  } else {
    state.specialization = DEFAULT_SPECIALIZATION;
    state.explicitShamelaDefault = false;
    prefsMigrated = true;
  }
  els.specializationSelect.value = state.specialization;

  if (state.servers.length) {
    const migrateIds = (ids) => {
      const seen = new Set();
      const out = [];
      for (const rawId of ids || []) {
        const mapped = LEGACY_SERVER_ALIASES[rawId] || rawId;
        if (seen.has(mapped)) continue;
        // Preserve temporarily unavailable known servers; only prune unknown/removed IDs.
        if (!state.serverMap.has(mapped)) continue;
        seen.add(mapped);
        out.push(mapped);
        if (out.length >= state.maxActiveServers) break;
      }
      return out;
    };
    const nextCustom = migrateIds(state.customServerIds);
    if (JSON.stringify(nextCustom) !== JSON.stringify(state.customServerIds)) {
      state.customServerIds = nextCustom;
      prefsMigrated = true;
    }
    const nextStacks = state.customStacks
      .map((st) => ({ ...st, serverIds: migrateIds(st.serverIds) }))
      .filter((st) => st.serverIds.length > 0);
    if (JSON.stringify(nextStacks) !== JSON.stringify(state.customStacks)) {
      state.customStacks = nextStacks;
      prefsMigrated = true;
    }
    if (state.scopeMode === 'custom' && !state.customServerIds.length) {
      state.scopeMode = 'general';
      prefsMigrated = true;
    }
  }
  if (prefsMigrated) savePrefs();

  renderCustomServersList();
  renderSavedStacks();
  switchScopeTab(state.scopeMode, { persist: false });
  if (state.currentSessionId && !state.activeResearch) {
    renderCurrentSession();
  }
}

function wireEvents() {
  els.btnFontDec.addEventListener('click', () => {
    state.readSize = Math.max(16, state.readSize - 1);
    applyPrefs();
    savePrefs();
  });
  els.btnFontInc.addEventListener('click', () => {
    state.readSize = Math.min(28, state.readSize + 1);
    applyPrefs();
    savePrefs();
  });
  els.btnZen.addEventListener('click', () => {
    const active = els.appShell.classList.toggle('zen-mode');
    els.btnZen.textContent = active ? 'عادي' : 'تركيز';
    els.btnZen.setAttribute('aria-pressed', String(active));
  });
  els.btnTheme.addEventListener('click', () => {
    state.theme = state.theme === 'light' ? 'dark' : 'light';
    applyPrefs();
    savePrefs();
  });

  const setNavCurrent = (activeBtn) => {
    [els.navHome, els.navExamples].forEach((b) => {
      if (!b) return;
      if (b === activeBtn) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  };
  const startNew = (e) => {
    if (e) e.preventDefault();
    cancelActiveResearch();
    state.currentSessionId = null;
    renderCurrentSession();
    renderHistory();
    setNavCurrent(els.navHome);
    els.streamScroll.scrollTo({ top: 0, behavior: 'smooth' });
    els.promptInput.focus();
  };
  const toggleHistory = (e) => {
    setHistoryOpen(els.historyDrawer.hidden, e?.currentTarget || null);
  };
  const goToExamples = () => {
    if (els.welcomeView.hidden) {
      cancelActiveResearch();
      state.currentSessionId = null;
      renderCurrentSession();
      renderHistory();
    }
    setNavCurrent(els.navExamples);
    els.suggestionsSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  els.btnNewChat.addEventListener('click', startNew);
  els.footerNewChat?.addEventListener('click', startNew);
  els.navHome?.addEventListener('click', startNew);
  $('brandHome').addEventListener('click', startNew);
  els.navExamples?.addEventListener('click', goToExamples);
  els.btnExamplesMobile?.addEventListener('click', goToExamples);
  window.addEventListener('pagehide', cancelActiveResearch);
  window.addEventListener('resize', () => {
    if (!els.scopePanel.hidden) updateScopePanelMaxHeight();
  });
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      if (state.activeResearch) return;
      state.sessions = parseStoredSessions(e.newValue);
      if (state.currentSessionId && !state.sessions.some((s) => s.id === state.currentSessionId)) {
        state.currentSessionId = state.sessions[0]?.id || null;
      }
      renderHistory();
      renderCurrentSession();
    } else if (e.key === PREFS_KEY) {
      loadPrefs();
      if (els.specializationSelect && state.specializations.some((s) => s.id === state.specialization || state.specialization === '')) {
        els.specializationSelect.value = state.specialization;
      }
      renderCustomServersList();
      renderSavedStacks();
      switchScopeTab(state.scopeMode, { persist: false });
      renderActiveFilters();
    }
  });

  els.btnHistory.addEventListener('click', toggleHistory);
  els.navHistory?.addEventListener('click', toggleHistory);
  els.footerHistory?.addEventListener('click', toggleHistory);
  els.btnCloseHistory.addEventListener('click', () => setHistoryOpen(false));
  els.btnClearHistory.addEventListener('click', () => {
    cancelActiveResearch();
    state.sessions = [];
    state.currentSessionId = null;
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    renderHistory();
    renderCurrentSession();
    showToast('مُسح السجل المحلي');
  });

  document.querySelectorAll('.suggestion-row').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = btn.dataset.prompt || '';
      const specId = btn.dataset.specialization || '';
      if (specId && state.specializations.some((s) => s.id === specId)) {
        state.scopeMode = 'domain';
        state.specialization = specId;
        state.explicitShamelaDefault = false;
        els.specializationSelect.value = specId;
        savePrefs();
        switchScopeTab('domain');
      }
      els.promptInput.value = q;
      handleSubmit(q);
    });
  });

  els.promptInput.addEventListener('input', resizePromptInput);
  els.promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(els.promptInput.value);
    }
  });
  els.composerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handleSubmit(els.promptInput.value);
  });

  // Scope panel & tabs
  const openScopePanel = (triggerEl = els.btnScope) => {
    focusReturnMap.scopePanel = triggerEl;
    els.scopePanel.hidden = false;
    els.btnScope.setAttribute('aria-expanded', 'true');
    updateScopePanelMaxHeight();
    const focusables = getFocusableElements(els.scopePanel);
    if (focusables[0]) focusables[0].focus();
  };
  const closeScopePanel = () => {
    els.scopePanel.hidden = true;
    els.btnScope.setAttribute('aria-expanded', 'false');
    renderActiveFilters();
    restoreFocusFor('scopePanel', els.btnScope);
  };
  els.btnGeneralMode?.addEventListener('click', () => {
    if (state.scopeMode !== 'general') {
      switchScopeTab('general');
      if (!els.scopePanel.hidden) closeScopePanel();
      showToast('فُعّل وضع البحث العام الذكي');
    } else {
      switchScopeTab('domain');
      openScopePanel(els.btnGeneralMode);
    }
  });
  els.btnScope.addEventListener('click', () => {
    if (els.scopePanel.hidden) {
      openScopePanel(els.btnScope);
    } else {
      closeScopePanel();
    }
  });
  els.btnCloseScope.addEventListener('click', closeScopePanel);
  els.tabBtnGeneral?.addEventListener('click', () => switchScopeTab('general'));
  els.tabBtnDomain.addEventListener('click', () => switchScopeTab('domain'));
  els.tabBtnCustom.addEventListener('click', () => switchScopeTab('custom'));

  const wireTablistArrows = (tablistEl, selector, onSelect) => {
    if (!tablistEl) return;
    tablistEl.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const tabs = [...tablistEl.querySelectorAll(selector)].filter(
        (t) => !t.hidden && t.getClientRects().length > 0
      );
      if (tabs.length < 2) return;
      const currentIdx = tabs.indexOf(document.activeElement);
      if (currentIdx === -1) return;
      e.preventDefault();
      const isRtl = getComputedStyle(tablistEl).direction === 'rtl';
      let nextIdx = currentIdx;
      if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabs.length - 1;
      else if (e.key === 'ArrowRight') nextIdx = (currentIdx + (isRtl ? -1 : 1) + tabs.length) % tabs.length;
      else if (e.key === 'ArrowLeft') nextIdx = (currentIdx + (isRtl ? 1 : -1) + tabs.length) % tabs.length;
      const nextTab = tabs[nextIdx];
      if (nextTab) {
        onSelect(nextTab);
        nextTab.focus();
      }
    });
  };
  wireTablistArrows(document.querySelector('.scope-tabs'), '.scope-tab', (t) => switchScopeTab(t.dataset.stab));
  wireTablistArrows(document.querySelector('.reader-tabs'), '.reader-tab', (t) => switchReaderTab(t.dataset.rtab));

  els.specializationSelect.addEventListener('change', () => {
    state.specialization = els.specializationSelect.value;
    state.explicitShamelaDefault = state.specialization === '';
    if (state.scopeMode !== 'domain') {
      switchScopeTab('domain');
      return;
    }
    savePrefs();
    renderActiveFilters();
  });

  els.customStackNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      els.btnSaveStack.click();
    }
  });
  els.btnSaveStack.addEventListener('click', () => {
    const name = els.customStackNameInput.value.trim();
    if (!name) {
      showToast('اكتب اسمًا للهيكل المخصّص أولًا');
      els.customStackNameInput.focus();
      return;
    }
    if (!state.customServerIds.length) {
      showToast('اختر خادمًا واحدًا على الأقل قبل الحفظ');
      return;
    }
    const existing = state.customStacks.find((s) => s.name === name);
    if (existing) {
      existing.serverIds = [...state.customServerIds];
    } else {
      if (state.customStacks.length >= MAX_CUSTOM_STACKS) {
        showToast(`وصلت إلى الحد الأقصى للهياكل المحفوظة (${toArabicDigits(MAX_CUSTOM_STACKS)}). احذف هيكلًا قديمًا أولًا.`);
        return;
      }
      state.customStacks.unshift({ id: `stk_${Date.now()}`, name, serverIds: [...state.customServerIds] });
    }
    state.activeCustomStackName = name;
    els.customStackNameInput.value = '';
    savePrefs();
    renderSavedStacks();
    renderActiveFilters();
    showToast(`حُفظ هيكل «${name}» محليًا`);
  });

  els.btnResetScope.addEventListener('click', () => {
    state.specialization = DEFAULT_SPECIALIZATION;
    state.explicitShamelaDefault = false;
    state.customServerIds = [];
    state.activeCustomStackName = '';
    els.specializationSelect.value = DEFAULT_SPECIALIZATION;
    els.categorySelect.value = '';
    els.difficultySelect.value = 'auto';
    els.authorInput.value = '';
    els.bookInput.value = '';
    els.customStackHint.hidden = true;
    savePrefs();
    switchScopeTab('general');
    setField('body');
    renderCustomServersList();
    renderActiveFilters();
  });
  [els.categorySelect, els.difficultySelect, els.authorInput, els.bookInput].forEach((el) => {
    el.addEventListener('change', renderActiveFilters);
  });
  els.btnFieldToggle.addEventListener('click', () => {
    setField(state.field === 'body' ? 'footnotes' : 'body');
  });

  // Reader drawer
  els.btnCloseReader.addEventListener('click', closeReaderDrawer);
  els.btnReaderMore?.addEventListener('click', () => {
    void loadMoreReaderBody();
  });
  document.querySelectorAll('.reader-tab').forEach((b) => {
    b.addEventListener('click', () => switchReaderTab(b.dataset.rtab));
  });
  els.btnPrevPage.addEventListener('click', () => {
    const prev = state.reader.navigation.previous_page_id;
    const activeTab = state.reader.tab === 'footnotes' ? 'footnotes' : 'body';
    if (prev) openReader({ book_id: state.reader.book_id, page_id: prev, title: els.readerBookTitle.textContent, author: state.reader.author, initialTab: activeTab });
  });
  els.btnNextPage.addEventListener('click', () => {
    const next = state.reader.navigation.next_page_id;
    const activeTab = state.reader.tab === 'footnotes' ? 'footnotes' : 'body';
    if (next) openReader({ book_id: state.reader.book_id, page_id: next, title: els.readerBookTitle.textContent, author: state.reader.author, initialTab: activeTab });
  });
  els.btnRunLocalOcr?.addEventListener('click', () => {
    void runLocalOcrForReader();
  });
  els.localOcrPageInput?.addEventListener('input', () => {
    state.reader.localOcrFailed = false;
    state.reader.localOcrError = '';
  });
  els.localOcrPageInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void runLocalOcrForReader();
    }
  });
  els.localOcrScriptSelect?.addEventListener('change', () => {
    state.reader.localOcrFailed = false;
    state.reader.localOcrError = '';
  });

  // Modals
  const closeLlmModal = () => {
    els.llmModal.hidden = true;
    restoreFocusFor('llmModal', els.promptInput);
  };
  els.btnModalClose.addEventListener('click', closeLlmModal);
  els.llmModal.addEventListener('click', (e) => {
    if (e.target === els.llmModal) closeLlmModal();
  });

  const openAboutModal = () => {
    if (!els.aboutModal) return;
    if (els.aboutModal.hidden && document.activeElement instanceof HTMLElement) {
      focusReturnMap.aboutModal = document.activeElement;
    }
    els.aboutModal.hidden = false;
    els.btnAboutClose?.focus();
  };
  const closeAboutModal = () => {
    if (!els.aboutModal) return;
    els.aboutModal.hidden = true;
    restoreFocusFor('aboutModal', els.navAbout?.getClientRects().length ? els.navAbout : els.footerAbout);
  };
  els.navAbout?.addEventListener('click', openAboutModal);
  els.footerAbout?.addEventListener('click', openAboutModal);
  els.btnAboutClose?.addEventListener('click', closeAboutModal);
  els.aboutModal?.addEventListener('click', (e) => {
    if (e.target === els.aboutModal) closeAboutModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      if (!els.llmModal.hidden) { trapFocusKeydown(e, els.llmModal); return; }
      if (els.aboutModal && !els.aboutModal.hidden) { trapFocusKeydown(e, els.aboutModal); return; }
      if (!els.scopePanel.hidden && els.scopePanel.contains(document.activeElement)) { trapFocusKeydown(e, els.scopePanel); return; }
      if (!els.readerDrawer.hidden && els.readerDrawer.contains(document.activeElement)) { trapFocusKeydown(e, els.readerDrawer); return; }
      if (!els.historyDrawer.hidden && els.historyDrawer.contains(document.activeElement)) { trapFocusKeydown(e, els.historyDrawer); return; }
      return;
    }
    if (e.key === 'Escape') {
      const openExportMenus = [...document.querySelectorAll('.export-menu[open]')];
      if (openExportMenus.length) {
        openExportMenus.forEach((m) => { m.open = false; });
        openExportMenus[0].querySelector('summary')?.focus();
        return;
      }
      if (!els.llmModal.hidden) closeLlmModal();
      else if (els.aboutModal && !els.aboutModal.hidden) closeAboutModal();
      else if (!els.scopePanel.hidden) closeScopePanel();
      else if (!els.readerDrawer.hidden) closeReaderDrawer();
      else if (!els.historyDrawer.hidden) setHistoryOpen(false);
    }
  });

  document.addEventListener('click', (e) => {
    document.querySelectorAll('.export-menu[open]').forEach((menu) => {
      if (!menu.contains(e.target)) menu.open = false;
    });
  });
}

loadPrefs();
loadSessions();
wireEvents();
renderActiveFilters();
initBootData();
