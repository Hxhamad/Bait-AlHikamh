// 10 Unified Academic Research Hubs (ISCED-F grouped) with full legacy ID aliases

export const DISCLAIMERS = {
  sharia: 'مصادر الدراسات الشرعية والقرآن والتراث وسيلة للبحث والتوثيق الأكاديمي لا للفتوى · افتح صفحة المصدر وتحقق من السياق قبل الاعتماد',
  medical: 'المحتوى الطبي لأغراض البحث الأكاديمي فقط وليس تشخيصًا أو وصفًا علاجيًا · راجع المصادر الأولية والمختصين',
  legal: 'المحتوى القانوني لأغراض البحث الأكاديمي المقارن فقط وليس استشارةً قانونيةً · تحقّق من النصوص النظامية الرسمية',
  academic: 'أداة بحث أكاديمي موثّقة بالقراءة فقط · راجع المصدر الأصلي وتحقق من السياق والأرقام قبل الاعتماد العلمي',
};

export const ISCED_SPECIALIZATIONS = [
  {
    id: 'hub-sharia',
    code: '02',
    nameAr: 'الشريعة والدراسات الإسلامية والقرآن',
    defaultServerIds: ['shamela', 'quran_mcp', 'turath', 'wikisource_ar', 'doaj'],
    domainFilters: {},
    disclaimerKey: 'sharia',
    disclaimerAr: DISCLAIMERS.sharia,
    coverageNoteAr: 'يجمع بين خدمة القرآن والتفسير ومكتبة تراث (JSON) وويكي مصدر العربي ومصادر التراث العربي ومجلات الوصول المفتوح للقراءة فقط (أرشيف الإنترنت متاح عبر الهيكل المخصّص)؛ لا يصدر فتاوى.',
    systemGuidanceAr: 'انسب كل قول إلى قائله لا إلى ناقله، وافصل المتن عن حاشية المحقق، ولا تصدر فتوى ولا تحكم على حديث إلا نقلًا عن عالم وارد في النص.',
  },
  {
    id: 'hub-languages-history',
    code: '02',
    nameAr: 'اللغات والآداب والتاريخ والتراث',
    defaultServerIds: ['shamela', 'turath', 'wikisource_ar', 'gutenberg', 'met_museum'],
    domainFilters: { shamelaCategoryIds: [13, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37] },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين مصادر اللغة والأدب والتاريخ والمنطق في مشروع غوتنبرغ وسجلات متحف المتروبوليتان وويكي مصدر العربي وتراث ومكتبات التراث العربي المفتوحة (وOpenAlex/أرشيف الإنترنت عبر الهيكل المخصّص).',
    systemGuidanceAr: 'حافظ على الشواهد اللغوية والتاريخية بنصّها الدقيق، وفرّق بين المصادر الأولية والدراسات الحديثة وميّز المتن عن حاشية المحقق.',
  },
  {
    id: 'hub-medicine-health',
    code: '09',
    nameAr: 'الطب والصيدلة والعلوم الصحية',
    defaultServerIds: ['europepmc', 'clinicaltrials', 'openfda', 'openalex', 'core'],
    domainFilters: { openfdaEndpoint: 'drug', evidenceHierarchy: true },
    disclaimerKey: 'medical',
    disclaimerAr: DISCLAIMERS.medical,
    coverageNoteAr: 'Europe PMC (يغطي فهرس MEDLINE والنص الكامل XML المفتوح مع موازنة المراجعات المنهجية والدراسات التجريبية الأولية) والتجارب السريرية ClinicalTrials.gov v2 ونشرات الأدوية openFDA (وOpenAlex وCORE عند ضبط مفاتيحهما).',
    systemGuidanceAr: 'التزم بالأمانة السريرية والعلمية: في أسئلة العلاج والممارسة السريرية قدّم المراجعات المنهجية والتحليلات التلوية والتجارب العشوائية والإرشادات المعتمدة ونشرات openFDA الرسمية على المسودات الأولية؛ أما في أسئلة الآليات الفسيولوجية وعلوم الأعصاب والتجارب الميكانيكية فوازن بين المراجعات التأسيسية والدراسات التجريبية الأولية الحديثة (2018+). لا تقدّم تشخيصًا ولا توصيةً علاجيةً شخصيةً، وحافظ حرفيًا على الجرعات والتحذيرات المؤطرة وحجم العينة (n) وقيم p-value وفترات الثقة (CI) ومعرّفات PMID/PMCID/NCT.',
  },
  {
    id: 'hub-computing',
    code: '06',
    nameAr: 'الحوسبة والذكاء الاصطناعي والأمن السيبراني',
    defaultServerIds: ['arxiv', 'nvd', 'openaire', 'hal', 'openalex'],
    domainFilters: { arxivCategory: 'cat:cs.* OR cat:stat.ML OR cat:eess.SP OR cat:eess.IV OR cat:eess.SY' },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'أوراق arXiv (cs.*/stat.ML/eess.SP/IV/SY) وثغرات NIST NVD (CVE 2.0) وOpenAIRE Graph v2 وأرشيف HAL (وOpenAlex عند ضبط مفتاحه).',
    systemGuidanceAr: 'حافظ على أسماء النماذج والمعماريات ومعرّفات CVE ودرجات CVSS وشدة الخطورة ونتائج القياس (benchmarks) بدقة تامة.',
  },
  {
    id: 'hub-math-physics',
    code: '05',
    nameAr: 'الرياضيات والفيزياء والفلك',
    defaultServerIds: ['arxiv', 'openstax', 'libretexts', 'osti', 'core'],
    domainFilters: { arxivCategory: 'cat:math.* OR cat:math-ph OR cat:physics.* OR cat:quant-ph OR cat:cond-mat.* OR cat:hep-th OR cat:hep-ph OR cat:hep-ex OR cat:nucl-th OR cat:nlin.* OR cat:gr-qc OR cat:astro-ph.* OR cat:stat.*' },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'مسودات arXiv والكتب الجامعية المحكّمة OpenStax وLibreTexts وتقارير OSTI.GOV (وCORE عند ضبط مفتاحه، ويتاح OpenAlex عبر الهيكل المخصّص)؛ ميّز بوضوح بين المسودات (Preprints) والمقررات والأوراق المحكّمة.',
    systemGuidanceAr: 'حافظ على الرموز الرياضية والمعادلات ومعرّفات arXiv وDOI كما وردت حرفيًا.',
  },
  {
    id: 'hub-chemistry-bio-earth',
    code: '05',
    nameAr: 'الكيمياء والأحياء والبيئة وعلوم الأرض',
    defaultServerIds: ['pubchem', 'gbif', 'usgs', 'libretexts', 'europepmc'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'المركّبات الكيميائية من PubChem والتنوع الحيوي من GBIF ومنشورات علوم الأرض والجيولوجيا من USGS ومقررات LibreTexts الجامعية وأبحاث Europe PMC (وOpenAlex عند ضبط مفتاحه).',
    systemGuidanceAr: 'أثبت الصيغة الجزيئية وCID ورموز السلامة والسمية (GHS) والتماكب الفراغي عند توفرها والأسماء العلمية اللاتينية والتصنيف الحيوي المعتمد والبيانات الجيولوجية حرفيًا كما وردت في المصدر.',
  },
  {
    id: 'hub-engineering-energy',
    code: '07',
    nameAr: 'الهندسة والطاقة والعمارة والنقل',
    defaultServerIds: ['openaire', 'osti', 'arxiv', 'worldbank', 'openalex'],
    domainFilters: { arxivCategory: 'cat:eess.* OR cat:physics.app-ph OR cat:physics.flu-dyn OR cat:cond-mat.mtrl-sci OR cat:cs.RO OR cat:cs.SY' },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين OpenAIRE وتقارير وزارة الطاقة الأمريكية OSTI.GOV وarXiv وتقارير البنية التحتية والنقل من البنك الدولي (وOpenAlex عند ضبط مفتاحه، ويتاح CORE عبر الهيكل المخصّص).',
    systemGuidanceAr: 'احفظ الوحدات القياسية والرموز الهندسية وأرقام التقارير الفنية والسنوات المرجعية حرفيًا دون تقريب مخلّ.',
  },
  {
    id: 'hub-economy-business',
    code: '04',
    nameAr: 'الاقتصاد والمالية والإدارة والتمويل الإسلامي',
    defaultServerIds: ['worldbank', 'openaire', 'doaj', 'shamela', 'openalex'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين تقارير البنك الدولي وأبحاث OpenAIRE وDOAJ ومصادر التأصيل الفقهي للمعاملات والتمويل الإسلامي (وOpenAlex عند ضبط مفتاحه، ويتاح CORE عبر الهيكل المخصّص).',
    systemGuidanceAr: 'لا تختلق أي مؤشرات مالية أو إحصاءات؛ أثبت السنة والبلد والعملة كما وردت في التقرير أو الورقة.',
  },
  {
    id: 'hub-law-social',
    code: '03–04',
    nameAr: 'القانون والعلوم الاجتماعية والسياسية والإعلام',
    defaultServerIds: ['openaire', 'doaj', 'hal', 'worldbank', 'core'],
    domainFilters: {},
    disclaimerKey: 'legal',
    disclaimerAr: DISCLAIMERS.legal,
    coverageNoteAr: 'تنبيه صريح: بوابات التشريعات والأنظمة العربية الرسمية لا توفر حاليًا واجهات API مفتوحة؛ يقتصر البحث على الأبحاث القانونية والاجتماعية والإعلامية المقارنة المفتوحة (وCORE عند ضبط مفتاحه، ويتاح OpenAlex عبر الهيكل المخصّص).',
    systemGuidanceAr: 'صرّح بوضوح إن غابت النصوص النظامية العربية الرسمية في النتائج، واذكر السياق الجغرافي والزمني، ولا تقدّم استشارةً قانونيةً ملزمة.',
  },
  {
    id: 'hub-education-general',
    code: '00–01',
    nameAr: 'التربية والمناهج والبحث الأكاديمي العام',
    defaultServerIds: ['eric', 'openstax', 'wikibooks', 'doaj', 'openalex'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يركّز على قاعدة ERIC التربوية وكتب OpenStax الجامعية وويكي الكتب المفتوحة ومجلات DOAJ (وOpenAlex عند ضبط مفتاحه، ويتاح CORE عبر الهيكل المخصّص).',
    systemGuidanceAr: 'وضّح المرحلة التعليمية ومنهجية الدراسة، وميّز بين الأبحاث المحكّمة والكتب التعليمية والمداخل الموسوعية العامة.',
  },
];

export const LEGACY_SPECIALIZATION_ALIASES = {
  'isced-02-sharia': 'hub-sharia',
  'isced-02-languages': 'hub-languages-history',
  'isced-02-history': 'hub-languages-history',
  'isced-02-arts': 'hub-languages-history',
  'isced-09-medicine': 'hub-medicine-health',
  'isced-09-nursing-health': 'hub-medicine-health',
  'isced-06-computing': 'hub-computing',
  'isced-05-math-physics': 'hub-math-physics',
  'isced-05-chemistry': 'hub-chemistry-bio-earth',
  'isced-05-bio-earth': 'hub-chemistry-bio-earth',
  'isced-08-agriculture': 'hub-chemistry-bio-earth',
  'isced-07-engineering': 'hub-engineering-energy',
  'isced-07-energy': 'hub-engineering-energy',
  'isced-10-transport-safety': 'hub-engineering-energy',
  'isced-04-business': 'hub-economy-business',
  'isced-04-law': 'hub-law-social',
  'isced-03-social': 'hub-law-social',
  'isced-03-media': 'hub-law-social',
  'isced-10-tourism-sport': 'hub-law-social',
  'isced-01-education': 'hub-education-general',
  'isced-00-general': 'hub-education-general',
};

const SPECIALIZATION_MAP = new Map(ISCED_SPECIALIZATIONS.map((s) => [s.id, s]));

export function getSpecializationById(id) {
  if (!id || typeof id !== 'string') return null;
  const cleanId = id.trim();
  const resolvedId = LEGACY_SPECIALIZATION_ALIASES[cleanId] || cleanId;
  return SPECIALIZATION_MAP.get(resolvedId) || null;
}

export function getPublicSpecializations() {
  return ISCED_SPECIALIZATIONS.map((s) => ({
    id: s.id,
    code: s.code,
    nameAr: s.nameAr,
    defaultServerIds: [...s.defaultServerIds],
    disclaimerKey: s.disclaimerKey,
    disclaimerAr: s.disclaimerAr,
    coverageNoteAr: s.coverageNoteAr,
  }));
}

export function getDisclaimerForContext(specializationId, activeServerIds = [], query = '') {
  const spec = getSpecializationById(specializationId);
  if (spec) return spec.disclaimerAr;
  const set = new Set(activeServerIds || []);
  if (set.has('europepmc') || set.has('clinicaltrials') || set.has('openfda') || set.has('pubchem')) {
    return DISCLAIMERS.medical;
  }
  if (/\b(?:law|statute|legislation|regulation|legal\s+advice|court)\b|قانون|نظام|تشريع|لائحة|قضاء/i.test(String(query || ''))) {
    return DISCLAIMERS.legal;
  }
  if (set.has('shamela') || set.has('quran_mcp') || set.has('turath')) {
    return DISCLAIMERS.sharia;
  }
  return DISCLAIMERS.academic;
}
