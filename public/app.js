// ============================================================
// بيت الحكمة — Client Application (Vanilla ES Module)
// Calm Antigravity-style Arabic reading UX over Shamela MCP
// ============================================================

const STORAGE_KEY = 'shamela_quiet_sessions_v1';
const PREFS_KEY = 'shamela_quiet_prefs_v1';
const LLM_REQUIRED_MESSAGE = 'يتطلب مفتاح LLM API على الخادم';
const RESEARCH_JOBS_URL = '/api/research/jobs';
const RESEARCH_POLL_INTERVAL_MS = 1_200;
const RESEARCH_POLL_RETRIES = 2;
const RESEARCH_REQUEST_TIMEOUT_MS = 10_000;
const RESEARCH_TIMEOUT_MS = 120_000;
const RESEARCH_TIMEOUT_MESSAGE = 'انتهت مهلة البحث. أعد المحاولة بعد لحظات.';

const state = {
  theme: 'light',
  readSize: 21,
  field: 'body', // 'body' | 'footnotes'
  categories: [],
  sessions: [],
  currentSessionId: null,
  activeResearch: null,
  reader: {
    open: false,
    book_id: null,
    page_id: null,
    title: '',
    author: '',
    citation: null,
    navigation: {},
    body: '',
    footnotes: '',
    tab: 'body',
  },
};

// DOM references
const $ = (id) => document.getElementById(id);
const els = {
  appShell: $('appShell'),
  connectionHint: $('connectionHint'),
  welcomeLlmState: $('welcomeLlmState'),
  btnFontDec: $('btnFontDec'),
  btnFontInc: $('btnFontInc'),
  btnZen: $('btnZen'),
  btnTheme: $('btnTheme'),
  btnNewChat: $('btnNewChat'),
  btnHistory: $('btnHistory'),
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
  btnScope: $('btnScope'),
  scopeBtnLabel: $('scopeBtnLabel'),
  scopePanel: $('scopePanel'),
  btnCloseScope: $('btnCloseScope'),
  btnResetScope: $('btnResetScope'),
  btnFieldToggle: $('btnFieldToggle'),
  fieldLabel: $('fieldLabel'),
  categorySelect: $('categorySelect'),
  difficultySelect: $('difficultySelect'),
  authorInput: $('authorInput'),
  bookInput: $('bookInput'),
  activeFilters: $('activeFilters'),
  readerDrawer: $('readerDrawer'),
  readerEyebrow: $('readerEyebrow'),
  readerBookTitle: $('readerBookTitle'),
  readerCitationLine: $('readerCitationLine'),
  btnCloseReader: $('btnCloseReader'),
  readerFootnotesTab: $('readerFootnotesTab'),
  btnPrevPage: $('btnPrevPage'),
  btnNextPage: $('btnNextPage'),
  readerLoading: $('readerLoading'),
  readerProse: $('readerProse'),
  readerFootnotes: $('readerFootnotes'),
  btnCopyCiteAr: $('btnCopyCiteAr'),
  btnCopyCiteMd: $('btnCopyCiteMd'),
  readerExternalLink: $('readerExternalLink'),
  llmModal: $('llmModal'),
  btnModalClose: $('btnModalClose'),
  aboutModal: $('aboutModal'),
  btnAboutClose: $('btnAboutClose'),
  navHome: $('navHome'),
  navExamples: $('navExamples'),
  navHistory: $('navHistory'),
  navAbout: $('navAbout'),
  btnHeroCta: $('btnHeroCta'),
  suggestionsSection: $('suggestionsSection'),
  footerAbout: $('footerAbout'),
  footerHistory: $('footerHistory'),
  footerNewChat: $('footerNewChat'),
  toast: $('toast'),
};

// ============================================================
// Utilities (XSS-safe escaping + Diacritic-aware highlighting)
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

function toArabicDigits(n) {
  return String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
}

function formatLatency(ms) {
  if (!ms || ms < 50) return 'فوري (ذاكرة مؤقتة)';
  if (ms < 1000) return `${toArabicDigits(ms)} م.ث`;
  return `${toArabicDigits((ms / 1000).toFixed(1))} ث`;
}

// Highlight Arabic search terms even when the book text carries tashkeel/diacritics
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

// Minimal safe Markdown renderer for Hybrid LLM synthesis (only allows Shamela links!)
function renderSafeMarkdown(md, onVerifiedUrls) {
  const lines = escapeHtml(md || '').split(/\r?\n/);
  const html = [];
  let inList = false;

  const inline = (line) => {
    let s = line;
    // Bold **text**
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    // Citation links [[label](url)] or [label](https://shamela.ws/book/...)
    s = s.replace(/\[?\[([^\]]+)\]\((https:\/\/shamela\.ws\/book\/(\d+)\/(\d+))\)\]?/g, (_, label, url, bookId, pageId) => {
      const trusted = !onVerifiedUrls || onVerifiedUrls.has(url);
      const cls = trusted ? 'cite-link' : 'cite-link unverified';
      const titleAttr = trusted ? 'فتح في مقعد القراءة' : 'تحذير: رابط غير مطابق لسجل البحث';
      return `<a href="${url}" class="${cls}" data-book-id="${bookId}" data-page-id="${pageId}" title="${titleAttr}">${label}</a>`;
    });
    return s;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) { html.push('</ul>'); inList = false; }
      continue;
    }
    if (line.startsWith('> ')) {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
    } else if (/^[-*•]\s+/.test(line) || /^[٠-٩\d]+[).]\s+/.test(line)) {
      if (!inList) { html.push('<ul>'); inList = true; }
      html.push(`<li>${inline(line.replace(/^([-*•]|[٠-٩\d]+[).])\s+/, ''))}</li>`);
    } else if (/^#{1,3}\s+/.test(line)) {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push(`<p><strong>${inline(line.replace(/^#{1,3}\s+/, ''))}</strong></p>`);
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

async function copyText(text, okMsg = 'تم النسخ') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg);
  } catch {
    showToast('تعذّر النسخ التلقائي');
  }
}

// ============================================================
// Preferences & Local Session Storage (read-only server!)
// ============================================================
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    if (p.theme === 'dark' || p.theme === 'light') state.theme = p.theme;
    if (Number.isFinite(p.readSize)) state.readSize = Math.min(28, Math.max(16, p.readSize));
  } catch {}
  applyPrefs();
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ theme: state.theme, readSize: state.readSize }));
  } catch {}
}

function applyPrefs() {
  document.documentElement.setAttribute('data-theme', state.theme);
  document.documentElement.style.setProperty('--read-size', `${state.readSize}px`);
  if (els.btnTheme) els.btnTheme.textContent = state.theme === 'dark' ? 'نهاري' : 'ليلي';
}

function loadSessions() {
  try {
    state.sessions = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(state.sessions)) state.sessions = [];
  } catch {
    state.sessions = [];
  }
  renderHistory();
}

function saveSessions() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.sessions.slice(0, 30)));
  } catch {}
  renderHistory();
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
      if (window.innerWidth <= 960) els.historyDrawer.hidden = true;
    });
    els.historyList.appendChild(btn);
  }
}

// ============================================================
// Scope / Options helpers
// ============================================================
function getOptions() {
  const catVal = els.categorySelect.value;
  return {
    field: state.field,
    difficulty: els.difficultySelect.value || 'auto',
    category_ids: catVal ? [Number(catVal)] : [],
    author_query: els.authorInput.value.trim(),
    book_query: els.bookInput.value.trim(),
  };
}

function renderActiveFilters() {
  const opts = getOptions();
  const chips = [];
  if (opts.category_ids.length) {
    const cat = state.categories.find((c) => c.id === opts.category_ids[0]);
    chips.push({ label: `القسم: ${cat ? cat.name : opts.category_ids[0]}`, clear: () => { els.categorySelect.value = ''; } });
  }
  if (opts.difficulty !== 'auto') {
    const map = { easy: 'سهل', medium: 'متوسط', hard: 'عميق' };
    chips.push({ label: `العمق: ${map[opts.difficulty] || opts.difficulty}`, clear: () => { els.difficultySelect.value = 'auto'; } });
  }
  if (opts.author_query) {
    chips.push({ label: `المؤلف: ${opts.author_query}`, clear: () => { els.authorInput.value = ''; } });
  }
  if (opts.book_query) {
    chips.push({ label: `الكتاب: ${opts.book_query}`, clear: () => { els.bookInput.value = ''; } });
  }
  if (opts.field === 'footnotes') {
    chips.push({ label: 'النطاق: حواشي المحققين', clear: () => { setField('body'); } });
  }

  els.scopeBtnLabel.textContent = chips.length ? `نطاق البحث (${toArabicDigits(chips.length)})` : 'نطاق البحث';
  if (!chips.length) {
    els.activeFilters.hidden = true;
    els.activeFilters.innerHTML = '';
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
}

function setField(field) {
  state.field = field === 'footnotes' ? 'footnotes' : 'body';
  els.btnFieldToggle.dataset.field = state.field;
  els.fieldLabel.textContent = state.field === 'footnotes' ? 'الحواشي' : 'المتن';
  renderActiveFilters();
}

// ============================================================
// Rendering Turns (Antigravity Quiet Tool Trail + Verbatim Cards)
// ============================================================
function createToolDisclosure(toolTrail = [], totalLatencyMs = 0, verification = null, plan = null) {
  const wrapper = document.createElement('div');
  wrapper.className = 'tool-disclosure';

  const totalHits = toolTrail.reduce((acc, t) => acc + (t.summary?.count || 0), 0);
  const totalOpened = toolTrail.reduce((acc, t) => acc + (t.summary?.opened || 0), 0);
  const okAll = toolTrail.every((t) => t.ok !== false);

  const parts = ['بحث في المكتبة الشاملة'];
  if (totalLatencyMs) parts.push(formatLatency(totalLatencyMs));
  if (totalOpened) parts.push(`${toArabicDigits(totalOpened)} نصوص مفتوحة`);
  if (totalHits) parts.push(`${toArabicDigits(totalHits)} نتيجة`);

  const badgeHtml = verification && !verification.allVerified
    ? `<span class="tool-status-badge warn">رابط غير مطابَق (${toArabicDigits(verification.unverifiedCount)})</span>`
    : okAll
      ? '<span class="tool-status-badge">تحقق العزو: مطابق</span>'
      : '<span class="tool-status-badge warn">تنبيه أداة</span>';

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
    step.innerHTML = `
      <div class="tool-step-head">
        <code>${escapeHtml(t.name)}</code>
        <span class="tool-step-meta">${t.ok === false ? 'فشل' : formatLatency(t.latencyMs)}${t.cached ? ' · مخبّأ' : ''}</span>
      </div>
      <pre class="tool-args-pre">${escapeHtml(JSON.stringify(t.args, null, 2))}</pre>
      ${t.error ? `<div class="tool-error-line">${escapeHtml(t.error)}</div>` : ''}
    `;
    details.appendChild(step);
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

function createEvidenceCard(ev, idx, keywords = []) {
  const card = document.createElement('article');
  card.className = 'evidence-card';
  const citeLabel = ev.citation?.label || `المصدر (${ev.book_id}:${ev.page_id})`;
  const citeMd = ev.citation?.markdown || `[${citeLabel}](https://shamela.ws/book/${ev.book_id}/${ev.page_id})`;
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
      </div>
    </div>
    <p class="ev-excerpt">${highlightArabic(trimmedText, keywords)}</p>
    <div class="ev-footer">
      <span class="ev-cite-text">${escapeHtml(citeLabel)}</span>
      <div class="ev-actions">
        <button type="button" class="pill-btn subtle btn-open-reader">فتح الصفحة والحاشية</button>
        <button type="button" class="pill-btn subtle btn-copy-cite">نسخ العزو</button>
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
  card.querySelector('.btn-copy-cite').addEventListener('click', () => {
    copyText(citeMd, 'نُسخ العزو بصيغة Markdown');
  });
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

  // User turn
  const uDiv = document.createElement('div');
  uDiv.className = 'turn-user';
  uDiv.innerHTML = `<div class="user-bubble">${escapeHtml(turn.question)}</div>`;
  frag.appendChild(uDiv);

  // Agent turn
  const aDiv = document.createElement('div');
  aDiv.className = 'turn-agent';

  if (turn.error) {
    aDiv.innerHTML = `<div class="error-note">${escapeHtml(turn.error)}</div>`;
    frag.appendChild(aDiv);
    return frag;
  }

  const keywords = turn.plan?.keywords || [turn.question];

  // 1. Antigravity collapsed tool trail
  if (turn.toolTrail?.length) {
    aDiv.appendChild(createToolDisclosure(turn.toolTrail, turn.totalLatencyMs, turn.verification, turn.plan));
  }

  // 2. Greeting / conversational reply (no empty-search card)
  if (turn.mode === 'greeting' && turn.reply) {
    const prose = document.createElement('div');
    prose.className = 'agent-prose';
    prose.innerHTML = `<p>${escapeHtml(turn.reply)}</p>`;
    aDiv.appendChild(prose);
    frag.appendChild(aDiv);
    return frag;
  }

  // 3. Hybrid answer and citation verification
  if (turn.mode === 'hybrid' && turn.answer) {
    const verifiedSet = new Set();
    for (const s of turn.evidenceSources || []) if (s.citation?.url) verifiedSet.add(s.citation.url);
    for (const l of turn.layers || []) for (const it of l.items || []) if (it.citation?.url) verifiedSet.add(it.citation.url);

    const prose = document.createElement('div');
    prose.className = 'agent-prose';
    prose.innerHTML = renderSafeMarkdown(turn.answer, verifiedSet);
    // Wire inline citation links to open directly in Reading Drawer!
    prose.querySelectorAll('a.cite-link').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const bookId = Number(a.dataset.bookId);
        const pageId = Number(a.dataset.pageId);
        if (bookId && pageId) {
          openReader({ book_id: bookId, page_id: pageId, title: a.textContent.trim(), initialTab: 'body' });
        }
      });
    });
    aDiv.appendChild(prose);

    if (turn.verification && turn.verification.total > 0) {
      const vn = document.createElement('div');
      vn.className = `verify-note${turn.verification.allVerified ? '' : ' warn'}`;
      vn.innerHTML = turn.verification.allVerified
        ? `<span>تم التحقق من مطابقة جميع الإحالات (${toArabicDigits(turn.verification.verifiedCount)}) لسجل الشاملة</span>`
        : `<span>تنبيه: ${toArabicDigits(turn.verification.unverifiedCount)} إحالة لم تتطابق حرفيًا مع نتائج الأدوات</span>`;
      aDiv.appendChild(vn);
    }
  }

  // 4. Sources from current and saved sessions
  const openedSources = turn.evidenceSources || [];
  if (openedSources.length > 0) {
    const grp = document.createElement('div');
    grp.className = 'evidence-group';
    grp.innerHTML = `
      <div class="group-heading">
        <span>نصوصٌ مفتوحة حرفيًا من صفحات المصدر</span>
        <span class="group-count">${toArabicDigits(openedSources.length)} مواضع</span>
      </div>
    `;
    openedSources.forEach((ev, i) => grp.appendChild(createEvidenceCard(ev, i, keywords)));
    aDiv.appendChild(grp);
  } else if (turn.mode !== 'greeting' && !(turn.layers?.length) && !turn.answer) {
    const empty = document.createElement('div');
    empty.className = 'empty-result';
    empty.textContent = 'لم أقف على نتائج مطابقة في نطاق البحث الحالي. تذكّر أن قلة النتائج لا تثبت عدم وجود المسألة في التراث؛ جرّب اختصار العبارة أو إزالة التقييد بالمؤلف أو القسم.';
    aDiv.appendChild(empty);
  }

  // 5. Additional previews from layers (not already shown as full evidence cards)
  const openedKeys = new Set(openedSources.map((s) => `${s.book_id}:${s.page_id}`));
  for (const layer of turn.layers || []) {
    const remaining = (layer.items || []).filter((it) => !openedKeys.has(`${it.book_id}:${it.page_id}`) && !it.opened);
    if (!remaining.length) continue;

    const detailsEl = document.createElement('details');
    detailsEl.className = 'evidence-group';
    if (openedSources.length === 0 || layer.name === 'main') detailsEl.open = openedSources.length === 0;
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
    return;
  }
  els.welcomeView.hidden = true;
  els.messagesStream.hidden = false;
  els.messagesStream.innerHTML = '';
  for (const turn of sess.turns) {
    els.messagesStream.appendChild(renderTurnElement(turn));
  }
}

// ============================================================
// Reading Drawer (Matn + Footnotes separated!)
// ============================================================
function switchReaderTab(tab) {
  state.reader.tab = tab;
  document.querySelectorAll('.reader-tab').forEach((b) => {
    const active = b.dataset.rtab === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  els.readerProse.hidden = tab !== 'body';
  els.readerFootnotes.hidden = tab !== 'footnotes';
}

function friendlyErrorMessage(rawMsg) {
  const msg = String(rawMsg?.message ?? rawMsg ?? '').trim();
  if (rawMsg?.name === 'AbortError' || rawMsg?.name === 'TimeoutError' ||
      /operation was aborted|aborterror|timeouterror|timed?\s*out|\babort(?:ed)?\b/i.test(msg)) {
    return 'انقطع الاتصال أو انتهت مهلة الطلب مؤقتًا. أعد المحاولة بعد لحظات.';
  }
  if (!msg) return 'حدث خطأ غير متوقع؛ أعد المحاولة بعد لحظات.';
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return 'تعذّر الوصول إلى الخادم مؤقتًا. تأكّد من استمرار تشغيل الخادم والاتصال بالإنترنت ثم أعد المحاولة.';
  }
  if (msg.startsWith('{')) {
    try {
      const parsed = JSON.parse(msg);
      if (String(parsed.error || '').toLowerCase() === 'busy' || /workers are busy/i.test(String(parsed.message || ''))) {
        const secs = Math.min(Math.max(Number(parsed.details?.retry_after_seconds || 4) || 4, 1), 10);
        return `خادم البحث في المكتبة الشاملة مزدحم حاليًا (ضغط مؤقت). انتظر قرابة ${secs} ثوانٍ ثم أعد المحاولة.`;
      }
      if (parsed.message) return 'تعذّر إتمام الطلب في خادم المكتبة الشاملة حاليًا؛ أعد المحاولة بعد قليل.';
    } catch {}
  }
  return msg;
}

async function readApiJson(res) {
  const raw = await res.text();
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed.error === 'string') {
      parsed.error = friendlyErrorMessage(parsed.error);
    }
    return parsed;
  } catch {
    return { error: `استجابة غير متوقعة من الخادم (HTTP ${res.status})` };
  }
}

async function openReader({ book_id, page_id, title = '', author = '', citation = null, initialTab = 'body' }) {
  state.reader.open = true;
  state.reader.book_id = book_id;
  state.reader.page_id = page_id;
  els.readerDrawer.hidden = false;
  els.readerBookTitle.textContent = title || 'صفحة المصدر';
  els.readerEyebrow.textContent = author ? `مقعد القراءة · ${author}` : 'مقعد القراءة';
  els.readerCitationLine.textContent = citation?.label || `المعرف: ${toArabicDigits(book_id)} / ${toArabicDigits(page_id)}`;
  els.readerExternalLink.href = safeShamelaUrl(citation?.url, book_id, page_id);
  els.readerProse.textContent = '';
  els.readerFootnotes.textContent = '';
  els.readerLoading.hidden = false;
  els.btnPrevPage.disabled = true;
  els.btnNextPage.disabled = true;
  switchReaderTab(initialTab);

  try {
    const res = await fetch('/api/open-page', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ book_id, page_id, includeFootnotes: true }),
    });
    const data = await readApiJson(res);
    if (!res.ok) throw new Error(data.error || 'تعذّر فتح الصفحة');

    state.reader.citation = data.citation || citation;
    state.reader.navigation = data.navigation || {};
    state.reader.body = data.body || '';
    state.reader.footnotes = data.footnotes || '';

    const citLabel = state.reader.citation?.label || '';
    if (citLabel && (!title || title === citLabel)) {
      els.readerBookTitle.textContent = citLabel.replace(/\s*\([^)]+\)\s*$/, '').trim() || title;
    }
    els.readerCitationLine.textContent = citLabel || `معرف الصفحة: ${toArabicDigits(page_id)}`;
    els.readerExternalLink.href = safeShamelaUrl(state.reader.citation?.url, book_id, page_id);

    els.readerProse.textContent = state.reader.body || 'لا يوجد نص في متن هذه الصفحة.';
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
    els.readerProse.textContent = `تعذّر فتح الصفحة: ${friendlyErrorMessage(err)}`;
  } finally {
    els.readerLoading.hidden = true;
  }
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

function waitForResearchPoll(signal) {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, RESEARCH_POLL_INTERVAL_MS);
    signal.addEventListener('abort', finish, { once: true });
  });
}

async function pollResearchJob(research, statusEl) {
  const { signal } = research.controller;
  let failedPolls = 0;
  while (!signal.aborted && Date.now() < research.deadline) {
    await waitForResearchPoll(signal);
    if (signal.aborted || Date.now() >= research.deadline) break;

    let poll;
    try {
      poll = await fetchResearchJson(research.jobUrl, { cache: 'no-store' }, signal);
    } catch (err) {
      if (signal.aborted || ++failedPolls > RESEARCH_POLL_RETRIES) throw err;
      continue;
    }

    const { response, data } = poll;
    if (!response.ok) {
      const transient = response.status === 408 || response.status === 429 || response.status >= 500;
      if (transient && ++failedPolls <= RESEARCH_POLL_RETRIES) continue;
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
      throw new Error(data.error || 'تعذّر إكمال البحث. أعد المحاولة بعد لحظات.');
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

  // Render live pending user turn + quiet loading indicator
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

  try {
    // Let the short creation request finish so a late job ID can still be canceled.
    const { response, data } = await fetchResearchJson(RESEARCH_JOBS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, options }),
    });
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
      els.llmModal.hidden = false;
      els.btnModalClose.focus();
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
    ensureSession(question).turns.push(finalTurn);
    saveSessions();
    pending.replaceWith(agentTurn);
  } catch (err) {
    if (state.activeResearch !== research) return;
    const cleanMsg = research.controller.signal.aborted || Date.now() >= research.deadline
      ? RESEARCH_TIMEOUT_MESSAGE
      : friendlyErrorMessage(err);
    ensureSession(question).turns.push({ question, error: cleanMsg });
    saveSessions();
    pending.innerHTML = `<div class="error-note">${escapeHtml(cleanMsg)}</div>`;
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
async function initHealthAndCategories() {
  try {
    const [hRes, cRes] = await Promise.all([
      fetch('/api/health'),
      fetch('/api/categories'),
    ]);
    const health = await hRes.json();
    const catData = await cRes.json();

    if (health?.shamela?.ok) {
      els.connectionHint.textContent = `متصل بـ ${health.shamela.title || 'الشاملة'} (${health.shamela.version || ''}) · للقراءة فقط`;
    } else {
      els.connectionHint.textContent = 'تعذّر الوصول المؤقت إلى خادم الشاملة';
    }

    els.welcomeLlmState.textContent = health?.llm?.configured
      ? `جاهز للبحث الموثّق (${health.llm.provider || 'openai'})`
      : LLM_REQUIRED_MESSAGE;

    state.categories = catData?.categories || [];
    for (const c of state.categories) {
      const opt = document.createElement('option');
      opt.value = String(c.id);
      opt.textContent = c.name;
      els.categorySelect.appendChild(opt);
    }
  } catch {
    els.connectionHint.textContent = 'الوسيط المحلي غير متصل';
  }
}

function wireEvents() {
  // Font controls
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

  // Zen mode
  els.btnZen.addEventListener('click', () => {
    const active = els.appShell.classList.toggle('zen-mode');
    els.btnZen.textContent = active ? 'عادي' : 'تركيز';
  });

  // Theme toggle
  els.btnTheme.addEventListener('click', () => {
    state.theme = state.theme === 'light' ? 'dark' : 'light';
    applyPrefs();
    savePrefs();
  });

  // New chat / Home / Navigation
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
  const toggleHistory = () => {
    els.historyDrawer.hidden = !els.historyDrawer.hidden;
  };
  els.btnNewChat.addEventListener('click', startNew);
  els.footerNewChat?.addEventListener('click', startNew);
  els.navHome?.addEventListener('click', startNew);
  $('brandHome').addEventListener('click', startNew);
  els.btnHeroCta?.addEventListener('click', () => {
    els.promptInput.focus();
    els.promptInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  els.navExamples?.addEventListener('click', () => {
    if (els.welcomeView.hidden) {
      cancelActiveResearch();
      state.currentSessionId = null;
      renderCurrentSession();
      renderHistory();
    }
    setNavCurrent(els.navExamples);
    els.suggestionsSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  window.addEventListener('pagehide', cancelActiveResearch);

  // History drawer
  els.btnHistory.addEventListener('click', toggleHistory);
  els.navHistory?.addEventListener('click', toggleHistory);
  els.footerHistory?.addEventListener('click', toggleHistory);
  els.btnCloseHistory.addEventListener('click', () => {
    els.historyDrawer.hidden = true;
  });
  els.btnClearHistory.addEventListener('click', () => {
    cancelActiveResearch();
    state.sessions = [];
    state.currentSessionId = null;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
    renderHistory();
    renderCurrentSession();
    showToast('مُسح السجل المحلي');
  });

  // Suggestions
  document.querySelectorAll('.suggestion-row').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = btn.dataset.prompt || '';
      els.promptInput.value = q;
      handleSubmit(q);
    });
  });

  // Composer auto-resize & Enter submit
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

  // Scope panel
  els.btnScope.addEventListener('click', () => {
    const open = els.scopePanel.hidden;
    els.scopePanel.hidden = !open;
    els.btnScope.setAttribute('aria-expanded', String(open));
  });
  els.btnCloseScope.addEventListener('click', () => {
    els.scopePanel.hidden = true;
    els.btnScope.setAttribute('aria-expanded', 'false');
    renderActiveFilters();
  });
  els.btnResetScope.addEventListener('click', () => {
    els.categorySelect.value = '';
    els.difficultySelect.value = 'auto';
    els.authorInput.value = '';
    els.bookInput.value = '';
    setField('body');
    renderActiveFilters();
  });
  [els.categorySelect, els.difficultySelect, els.authorInput, els.bookInput].forEach((el) => {
    el.addEventListener('change', renderActiveFilters);
  });
  els.btnFieldToggle.addEventListener('click', () => {
    setField(state.field === 'body' ? 'footnotes' : 'body');
  });

  // Reader drawer
  els.btnCloseReader.addEventListener('click', () => {
    els.readerDrawer.hidden = true;
    state.reader.open = false;
  });
  document.querySelectorAll('.reader-tab').forEach((b) => {
    b.addEventListener('click', () => switchReaderTab(b.dataset.rtab));
  });
  els.btnPrevPage.addEventListener('click', () => {
    const prev = state.reader.navigation.previous_page_id;
    if (prev) openReader({ book_id: state.reader.book_id, page_id: prev, title: els.readerBookTitle.textContent });
  });
  els.btnNextPage.addEventListener('click', () => {
    const next = state.reader.navigation.next_page_id;
    if (next) openReader({ book_id: state.reader.book_id, page_id: next, title: els.readerBookTitle.textContent });
  });
  els.btnCopyCiteAr.addEventListener('click', () => {
    copyText(state.reader.citation?.label || `shamela:${state.reader.book_id}:${state.reader.page_id}`, 'نُسخ العزو العربي');
  });
  els.btnCopyCiteMd.addEventListener('click', () => {
    const md = state.reader.citation?.markdown || `[${els.readerBookTitle.textContent}](https://shamela.ws/book/${state.reader.book_id}/${state.reader.page_id})`;
    copyText(md, 'نُسخ العزو بصيغة Markdown');
  });

  // LLM Modal
  const closeLlmModal = () => {
    els.llmModal.hidden = true;
    els.promptInput.focus();
  };
  els.btnModalClose.addEventListener('click', closeLlmModal);
  els.llmModal.addEventListener('click', (e) => {
    if (e.target === els.llmModal) closeLlmModal();
  });

  // About Modal
  const openAboutModal = () => {
    if (!els.aboutModal) return;
    els.aboutModal.hidden = false;
    els.btnAboutClose?.focus();
  };
  const closeAboutModal = () => {
    if (!els.aboutModal) return;
    els.aboutModal.hidden = true;
  };
  els.navAbout?.addEventListener('click', openAboutModal);
  els.footerAbout?.addEventListener('click', openAboutModal);
  els.btnAboutClose?.addEventListener('click', closeAboutModal);
  els.aboutModal?.addEventListener('click', (e) => {
    if (e.target === els.aboutModal) closeAboutModal();
  });

  // Keyboard Escape closes panels quietly
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!els.llmModal.hidden) closeLlmModal();
      else if (els.aboutModal && !els.aboutModal.hidden) closeAboutModal();
      else if (!els.scopePanel.hidden) { els.scopePanel.hidden = true; els.btnScope.setAttribute('aria-expanded', 'false'); }
      else if (!els.readerDrawer.hidden) els.readerDrawer.hidden = true;
      else if (!els.historyDrawer.hidden) els.historyDrawer.hidden = true;
    }
  });
}

loadPrefs();
loadSessions();
wireEvents();
renderActiveFilters();
initHealthAndCategories();
