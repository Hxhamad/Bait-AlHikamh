export const DIACRITICS_RE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED\u0640]/g;

export const LEADING_STOP_WORDS = [
  'ما هو', 'ما هي', 'ما حكم', 'ما معنى', 'ما الفرق بين', 'ما حالات', 'ما هي حالات',
  'من هو', 'من قال', 'متى', 'كيف', 'لماذا', 'هل', 'اذكر', 'اشرح', 'وضح', 'بين',
  'ابحث عن', 'ابحث لي عن', 'أبحث عن', 'أريد', 'اريد', 'في المكتبة الشاملة', 'من الشاملة',
  'في كتب التراث', 'مع ذكر المصادر', 'مع العزو', 'بالتفصيل', 'باختصار', 'أعطني', 'اعطني',
  'هات', 'دلني على', 'أين ورد', 'اين ورد', 'تخريج حديث', 'تخريج', 'درجة حديث', 'صحة حديث',
];

export function stripDiacriticsAndSyntax(str) {
  return String(str || '')
    .replace(DIACRITICS_RE, '')
    .replace(/[«»"'`“”()[\]{}؟?!.,،؛:]/g, ' ')
    .replace(/\b(AND|OR|NOT)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeArabicLoose(str) {
  return stripDiacriticsAndSyntax(str)
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
}

// Fast deterministic reply for greetings / courtesy messages (avoids hitting upstream servers or LLM balance)
export function getSmallTalkReply(rawQuestion) {
  const norm = normalizeArabicLoose(rawQuestion);
  if (!norm) return null;
  const wordCount = norm.split(/\s+/).filter(Boolean).length;
  if (wordCount > 6) return null;

  if (/^(السلام عليكم|سلام عليكم|وعليكم السلام)(\s+ورحمه الله(\s+وبركاته)?)?$/.test(norm)) {
    return 'وعليكم السلام ورحمة الله وبركاته. أهلًا بك في «بيت الحكمة». اختر محورك البحثي أو هيكل الخوادم المخصّص، واكتب مسألتك أو موضوع بحثك لأعود إليك بإجابة موثّقة بمصادرها الأصلية.';
  }
  if (/^(هلا|هلا والله|يا هلا|اهلا|اهلا وسهلا|اهلا بك|اهلين|مرحبا|مرحبا بك|مراحب|حياك|حي الله|صباح الخير|مساء الخير|الو|hi|hello|hey|salam)$/.test(norm)) {
    return 'أهلًا وسهلًا بك في «بيت الحكمة». اكتب موضوعًا أكاديميًا أو قاعدةً فقهيةً أو دراسةً علميةً تبحث عنها، وسأفتّش لك في المصادر النشطة مباشرةً.';
  }
  if (/^(كيف حالك|كيفك|شلونك|اخبارك|وش اخبارك|عامل ايه|شخبارك)$/.test(norm)) {
    return 'الحمد لله، جاهزٌ لمساعدتك في البحث الأكاديمي الموثّق وفي التراث العربي. ما المسألة التي ترغب في البحث عنها اليوم؟';
  }
  if (/^(شكرا|شكرا لك|شكرا جزيلا|يعطيك العافيه|الله يعطيك العافيه|جزاك الله خيرا|جزاك الله خير|بارك الله فيك|مشكور|تسلم|تسلم يدك|thanks|thank you)$/.test(norm)) {
    return 'وإياك، بارك الله فيك. متى ما احتجت إلى توثيق مسألة أو مراجعة مصدر علمي أو تراثي فأنا حاضر.';
  }
  if (/^(من انت|وش تسوي|ايش تسوي|ماذا تفعل|مساعده|help)$/.test(norm)) {
    return 'أنا «بيت الحكمة»، وكيل بحث أكاديمي عربي للقراءة فقط عبر المكتبة الشاملة وقواعد البيانات العلمية المفتوحة في ١٠ محاور بحثية أكاديمية. اكتب مسألتك لأبدأ البحث والتوثيق.';
  }
  return null;
}

export function hasArabicScript(str) {
  return /[\u0600-\u06FF]/.test(String(str || ''));
}

const FOREIGN_SCRIPT_BLEED_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]+/g;

// Detects and strips accidental CJK/Han/Kana/Hangul token bleed inside Arabic prose
// while exempting Markdown link destinations and explicit quoted non-Arabic titles.
export function detectAndSanitizeScriptBleed(text, { targetLang = 'ar' } = {}) {
  const input = String(text || '');
  if (!input || targetLang !== 'ar') {
    return { text: input, hadBleed: false, removedCount: 0, scripts: [] };
  }
  const protectedTokens = [];
  const protect = (match) => {
    const idx = protectedTokens.push(match) - 1;
    return `\u0000PROT_${idx}\u0000`;
  };
  // Protect Markdown link URLs and explicit quoted titles containing non-Arabic scripts
  let working = input
    .replace(/\]\(([^)\s]+)\)/g, (m) => protect(m))
    .replace(/«([^»\n]{2,140})»/g, (m) => (FOREIGN_SCRIPT_BLEED_RE.test(m) && !hasArabicScript(m) ? protect(m) : m));

  const scripts = new Set();
  let removedCount = 0;
  FOREIGN_SCRIPT_BLEED_RE.lastIndex = 0;
  working = working.replace(FOREIGN_SCRIPT_BLEED_RE, (hit) => {
    removedCount += hit.length;
    if (/[\u3040-\u30FF]/.test(hit)) scripts.add('kana');
    else if (/[\uAC00-\uD7AF]/.test(hit)) scripts.add('hangul');
    else scripts.add('cjk');
    return '';
  });

  // Restore protected segments
  working = working.replace(/\u0000PROT_(\d+)\u0000/g, (_m, i) => protectedTokens[Number(i)] || '');
  if (removedCount > 0) {
    // Collapse accidental double spaces left by stripped inline bleed (preserving newlines)
    working = working.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,،؛:!?])/g, '$1');
  }
  return {
    text: working,
    hadBleed: removedCount > 0,
    removedCount,
    scripts: [...scripts],
  };
}
