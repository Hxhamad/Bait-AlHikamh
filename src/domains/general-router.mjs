import { normalizeArabicLoose } from '../core/arabic.mjs';
import { MAX_ACTIVE_SERVERS } from '../core/config.mjs';

// Arabic clitic + definite article prefix allowance: و/ف/ب/ك/ل + optional ال, or لل (ل+ال)
const WB_START = String.raw`(?:^|[\s\p{P}])(?:[وفبك]?ال|لل|[وفبكل])?`;
const WB_END = String.raw`(?=$|[\s\p{P}])`;

function makeSignalRegex(patterns) {
  return new RegExp(`${WB_START}(?:${patterns.join('|')})`, 'iu');
}

// Bilingual domain & specialist signal rules for General Research Mode.
// Deterministic, zero-latency (<1ms), read-only, and strictly bounded by MAX_ACTIVE_SERVERS.
const DOMAIN_RULES = [
  {
    id: 'medicine_health',
    labelAr: 'الطب والصحة',
    re: makeSignalRegex([
      `طب${WB_END}`, 'طبي', 'طبيه', 'مرض', 'امراض', 'دواء', 'ادويه', 'علاج', 'سرطان', 'سكري',
      'انسولين', 'ميتفورمين', 'قلب', 'دماغ', 'اعصاب', 'مناعه', 'لقاح', 'جرع', 'اعراض', 'التهاب',
      'جراحه', 'سريري', 'فسيولوج', 'صحه', 'مضاد حيوي', 'مضادات', 'فيروس', 'بكتيريا', 'ضغط الدم',
      'كبد', 'كلوي', 'كليتين', 'رئه', 'رئوي', 'صيدل',
      'medical', 'medicine', 'health', 'disease', 'cancer', 'diabetes', 'insulin', 'metformin',
      'clinical', 'patient', 'therapy', 'symptom', 'vaccine', 'brain', 'neuro', 'cardio',
      'pharma', 'dosage', 'adverse', `fda${WB_END}`, 'syndrome', 'disorder', 'infection', 'virus', 'bacteria',
    ]),
    primary: ['europepmc'],
    specialists: [
      {
        re: makeSignalRegex([
          'دواء', 'ادويه', 'جرع', 'اعراض جانبيه', 'نشره دوائيه', 'صيدل', 'ميتفورمين', 'مضاد حيوي',
          'drug', 'dosage', `fda${WB_END}`, 'side effect', 'adverse', 'pharma', 'metformin', 'medication', 'aspirin', 'statin',
        ]),
        servers: ['openfda'],
      },
      {
        re: makeSignalRegex([
          'تجربه سريريه', 'تجارب سريريه', 'دراسه سريريه', 'clinical trial', 'randomized', `rct${WB_END}`, 'phase\\s+[1-4]', 'placebo',
        ]),
        servers: ['clinicaltrials'],
      },
    ],
    secondary: ['openaire', 'openalex', 'doaj'],
  },
  {
    id: 'computing_ai',
    labelAr: 'الحوسبة والذكاء الاصطناعي',
    re: makeSignalRegex([
      'حاسوب', 'حواسيب', 'حوسبه', 'برمج', 'خوارزم', 'ذكاء اصطناعي', 'تعلم الي', 'تعلم عميق',
      'محول', 'محولات', 'شبكه عصبيه', 'امن سيبراني', 'ثغره', 'ثغرات', 'تشفير', 'برمجيات',
      'معالج', 'نموذج لغوي', 'انتباه ذاتي',
      `ai${WB_END}`, `llm${WB_END}`, `gpt${WB_END}`, `bert${WB_END}`, 'artificial intelligence',
      'transformer', 'self-attention', 'neural', 'machine learning', 'deep learning', 'algorithm',
      'software', 'cyber', 'cve-\\d{4}', 'vulnerability', 'cryptography', 'compiler', 'database',
      'distributed system', 'computer science', 'programming', 'python', `rust${WB_END}`, 'c\\+\\+', 'quantum computing',
    ]),
    primary: ['arxiv'],
    specialists: [
      {
        re: makeSignalRegex([
          'امن سيبراني', 'ثغره', 'ثغرات', 'اختراق', 'تشفير', 'cve-\\d{4}', `cvss${WB_END}`,
          'vulnerability', 'exploit', 'cybersecurity', 'malware', 'ransomware', 'zero-day', `nist${WB_END}`, `nvd${WB_END}`,
        ]),
        servers: ['nvd'],
      },
    ],
    secondary: ['openaire', 'hal', 'openalex'],
  },
  {
    id: 'math_physics',
    labelAr: 'الرياضيات والفيزياء والفلك',
    re: makeSignalRegex([
      'فيزياء', 'رياضيات', 'فلك', 'كموم', 'نسبيه', 'ثقب اسود', 'ثقب ابيض', 'جاذبيه', 'ميكانيكا',
      'طاقه', 'ذري', 'ذره', 'فوتون', 'معادله', 'تفاضل', 'تكامل', 'جبر', 'مجره', 'كوكب', 'نجوم',
      'نجمي', 'كوني', 'علم الكون', 'كهرومغناطيس',
      'physics', 'quantum', 'relativity', 'black hole', 'white hole', 'gravity', 'thermodynamics',
      'optics', 'astronomy', 'cosmology', 'galaxy', 'calculus', 'algebra', 'theorem', 'topology',
      'differential', 'integral', 'equation', 'particle', 'fusion', 'nuclear', 'energy',
    ]),
    primary: ['arxiv'],
    specialists: [
      {
        re: makeSignalRegex([
          'طاقه', 'نووي', 'مفاعل', 'بطاريه', 'شمسيه', 'هيدروجين',
          'energy', 'nuclear', 'reactor', 'battery', 'solar', 'hydrogen', 'fusion', 'turbine',
        ]),
        servers: ['osti'],
      },
      {
        re: makeSignalRegex([
          'مقرر', 'كتاب جامعي', 'مبادي', 'اساسيات', 'تفاضل', 'تكامل', 'جبر',
          'calculus', 'algebra', 'textbook', 'fundamentals', 'mechanics',
        ]),
        servers: ['openstax', 'libretexts'],
      },
    ],
    secondary: ['openaire', 'osti', 'openstax'],
  },
  {
    id: 'chemistry_bio_earth',
    labelAr: 'الكيمياء والأحياء وعلوم الأرض',
    re: makeSignalRegex([
      'كيمياء', 'كيميائي', 'تفاعل', 'جزيء', 'مركب كيميائي', 'حمض', 'انزيم', 'احياء', 'نبات',
      'حيوان', 'بيئه', 'مناخ', 'زلزال', 'زلازل', 'بركان', 'براكين', 'جيولوجيا', 'صخور', 'تكتون',
      'تنوع حيوي', 'غابات', 'محيط', 'تلوث', 'تطور', 'وراثه', 'جين',
      'chemistry', 'chemical', 'molecule', 'compound', 'acid', 'enzyme', 'biology', 'species',
      'ecology', 'biodiversity', 'climate', 'earthquake', 'volcano', 'geology', 'mineral',
      'ocean', 'forest', 'evolution', 'photosynthesis', `dna${WB_END}`, `rna${WB_END}`, 'genetics',
    ]),
    primary: ['europepmc'],
    specialists: [
      {
        re: makeSignalRegex([
          'كيمياء', 'كيميائي', 'جزيء', 'مركب كيميائي', 'حمض', 'عنصر كيميائي',
          'chemistry', 'chemical', 'molecule', 'compound', 'acid', 'pubchem', 'toxicity', 'alkane', 'polymer',
        ]),
        servers: ['pubchem', 'libretexts'],
      },
      {
        re: makeSignalRegex([
          'نبات', 'حيوان', 'كائن حي', 'فصيله', 'تنوع حيوي', 'طائر', 'حشره', 'سمك',
          'species', 'plant', 'animal', 'fauna', 'flora', 'biodiversity', 'taxonomy', 'habitat', 'ecology', `gbif${WB_END}`,
        ]),
        servers: ['gbif'],
      },
      {
        re: makeSignalRegex([
          'زلزال', 'زلازل', 'بركان', 'براكين', 'جيولوجيا', 'صخور', 'تكتون', 'مياه جوفيه',
          'earthquake', 'volcano', 'geology', 'tectonic', 'seismic', 'mineral', 'watershed', `usgs${WB_END}`,
        ]),
        servers: ['usgs'],
      },
    ],
    secondary: ['libretexts', 'openaire'],
  },
  {
    id: 'sharia_islamic',
    labelAr: 'الدراسات الشرعية والقرآن',
    re: makeSignalRegex([
      'قران', `ايه${WB_END}`, 'ايات', 'سوره', 'تفسير', 'حديث نبوي', 'احاديث', 'فقه', 'شريعه',
      'مذهب', 'اصول الفقه', 'ربا', 'زكاه', 'صلاه', 'صيام', `حج${WB_END}`, 'وقف', 'مواريث',
      'عقيده', 'صحابه', 'سنه نبويه', 'اجماع', 'مقاصد', 'مرابحه', 'فتوي', 'حلال', 'حرام',
      'quran', "qur'an", 'tafsir', 'hadith', 'fiqh', 'sharia', 'islamic jurisprudence', 'sunnah', 'zakat', 'waqf', 'riba', 'murabaha',
    ]),
    primary: ['shamela'],
    specialists: [
      {
        re: makeSignalRegex([
          'قران', `ايه${WB_END}`, 'ايات', 'سوره', 'تفسير', 'تلاوه', 'مكي', 'مدني',
          'quran', "qur'an", 'surah', 'ayah', 'tafsir',
        ]),
        servers: ['quran_mcp'],
      },
    ],
    secondary: ['turath', 'wikisource_ar', 'doaj'],
  },
  {
    id: 'history_literature_arts',
    labelAr: 'التاريخ والآداب والتراث والفنون',
    re: makeSignalRegex([
      'تاريخ', 'حضاره', 'شعر', 'قصيده', 'ادب', 'بلاغه', 'علم النحو', 'النحو العربي', 'علم الصرف',
      'معجم', 'خلافه', 'عباسي', 'اموي', 'اندلس', 'بيت الحكمه', 'فلسفه', 'مخطوط', 'متحف',
      `فن${WB_END}`, 'فنون', 'عماره', 'اثار', 'سيره', 'تراجم', 'روايه', 'مسرح',
      'history', 'civilization', 'ancient', 'medieval', 'empire', 'poetry', 'literature',
      'philosophy', 'museum', `arts?${WB_END}`, 'painting', 'sculpture', 'archaeology',
      'manuscript', 'renaissance', 'abbasid', 'ottoman', 'novel',
    ]),
    primary: ['internet_archive'],
    specialists: [
      {
        re: makeSignalRegex([
          'متحف', `فن${WB_END}`, 'فنون', 'لوحه فنيه', 'نحت', 'اثار', 'خزف', 'مخطوط فني',
          'museum', `arts?${WB_END}`, 'painting', 'sculpture', 'artifact', 'ceramic', 'metropolitan', 'calligraphy',
        ]),
        servers: ['met_museum'],
      },
      {
        re: makeSignalRegex([
          'شعر', 'قصيده', 'معجم', 'علم النحو', 'بلاغه', 'ادب عربي', 'عباسي', 'اموي', 'اندلس',
          'بيت الحكمه', 'تراث', 'مخطوط', 'ابن سينا', 'ابن خلدون', 'الجاحظ', 'المتنبي', 'الغزالي',
        ]),
        servers: ['turath', 'shamela', 'wikisource_ar'],
      },
      {
        re: makeSignalRegex([
          'novel', 'shakespeare', 'dickens', 'homer', 'plato', 'aristotle', 'classic literature', 'gutenberg', 'english poetry',
        ]),
        servers: ['gutenberg', 'wikisource_en'],
      },
    ],
    secondary: ['doaj', 'openaire'],
  },
  {
    id: 'economy_law_social',
    labelAr: 'الاقتصاد والقانون والعلوم الاجتماعية',
    re: makeSignalRegex([
      'اقتصاد', 'تضخم', 'بنك', 'ماليه', 'استثمار', 'سوق', 'تجاره', 'بطاله', 'نمو اقتصادي',
      'ناتج محلي', 'سعر الصرف', 'فائده', 'عمله', 'اداره', 'شركات', 'قانون', 'تشريع', 'دستور',
      'سياسه', 'مجتمع', 'اعلام', 'دولي', 'فقر', 'تنميه', 'ديموغراف',
      'economy', 'economic', 'inflation', `gdp${WB_END}`, 'finance', 'banking', 'market', 'trade',
      'poverty', 'development', 'world bank', `laws?${WB_END}`, 'legal', 'constitution', 'policy',
      'politics', 'sociology', 'media', 'governance', 'monetary', 'fiscal',
    ]),
    primary: ['worldbank'],
    specialists: [],
    secondary: ['openaire', 'doaj', 'hal', 'openalex'],
  },
  {
    id: 'education',
    labelAr: 'التربية والتعليم',
    re: makeSignalRegex([
      'تعليم', 'تربيه', 'مناهج', 'منهج دراسي', 'تدريس', 'طالب', 'طلاب', 'جامعه', 'مدرسه',
      'تقييم تعليمي', 'تعلم الكتروني',
      'education', 'pedagogy', 'curriculum', 'classroom', 'teaching', 'student',
      'learning outcomes', 'school', 'higher education', 'literacy',
    ]),
    primary: ['eric'],
    specialists: [],
    secondary: ['openstax', 'doaj', 'openaire'],
  },
];

// Broad cross-domain fallback & anchor priority for General Research Mode
const GENERAL_BACKBONE_ANCHORS = ['wikipedia', 'openaire', 'doaj', 'internet_archive', 'wikibooks', 'hal'];

export function selectGeneralResearchServers(question = '', { availableServerIds = null, maxActive = MAX_ACTIVE_SERVERS } = {}) {
  const cap = Math.max(1, Math.min(Number(maxActive) || MAX_ACTIVE_SERVERS, MAX_ACTIVE_SERVERS));
  const availableSet = availableServerIds instanceof Set
    ? availableServerIds
    : (Array.isArray(availableServerIds) ? new Set(availableServerIds) : null);

  const isAllowed = (id) => Boolean(id) && (!availableSet || availableSet.has(id));
  const normQuestion = normalizeArabicLoose(question);
  const rawLower = String(question || '').toLowerCase();
  const haystack = `${normQuestion} ${rawLower}`.trim();

  const chosen = [];
  const chosenSet = new Set();
  const addServer = (id) => {
    if (chosen.length >= cap) return false;
    if (!isAllowed(id) || chosenSet.has(id)) return false;
    chosenSet.add(id);
    chosen.push(id);
    return true;
  };

  // Score matching domain rules
  const matched = [];
  if (haystack) {
    for (const rule of DOMAIN_RULES) {
      if (!rule.re.test(haystack)) continue;
      const specialistHits = [];
      for (const sp of rule.specialists) {
        if (sp.re.test(haystack)) {
          specialistHits.push(...sp.servers);
        }
      }
      matched.push({
        rule,
        specialistHits: [...new Set(specialistHits)],
        weight: 1 + specialistHits.length,
      });
    }
  }
  matched.sort((a, b) => b.weight - a.weight);

  // 1. Always reserve Wikipedia as an instant bilingual encyclopedic anchor when available
  addServer('wikipedia');

  // 2. Add the highest-signal specialist/primary servers from matched domains (up to 2-3 slots)
  if (matched.length > 0) {
    for (const m of matched.slice(0, 2)) {
      for (const spId of m.specialistHits.slice(0, 2)) {
        if (chosen.length >= cap - 1) break;
        addServer(spId);
      }
      for (const pId of m.rule.primary) {
        if (chosen.length >= cap - 1) break;
        addServer(pId);
      }
    }
    // Prefer OpenAlex when keyed for cross-disciplinary citation depth, plus OpenAIRE/DOAJ
    if (chosen.length < cap && isAllowed('openalex')) addServer('openalex');
    for (const m of matched.slice(0, 2)) {
      for (const secId of m.rule.secondary) {
        if (chosen.length >= cap) break;
        addServer(secId);
      }
    }
  } else {
    // Purely general / cross-topic query: Wikipedia + OpenAlex (if keyed) + OpenAIRE + DOAJ + Internet Archive + Wikibooks
    if (isAllowed('openalex')) addServer('openalex');
  }

  // 3. Fill remaining slots from the broad general-knowledge backbone
  for (const anchorId of GENERAL_BACKBONE_ANCHORS) {
    if (chosen.length >= cap) break;
    addServer(anchorId);
  }

  // 4. Final safety net: if custom availableServerIds excluded all defaults, pick first available
  if (!chosen.length && availableSet) {
    for (const id of availableSet) {
      if (!addServer(id)) break;
    }
  }

  return {
    serverIds: chosen,
    matchedDomains: matched.slice(0, 3).map((m) => m.rule.labelAr),
    isFallbackGeneral: matched.length === 0,
  };
}
