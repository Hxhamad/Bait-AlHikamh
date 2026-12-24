// 10 Unified Academic Research Hubs (ISCED-F grouped) with full legacy ID aliases

export const DISCLAIMERS = {
  sharia: 'أدوات الشاملة والقرآن وسيلة للبحث والتوثيق لا للفتوى · افتح صفحة المصدر وتحقق من السياق قبل الاعتماد',
  medical: 'المحتوى الطبي لأغراض البحث الأكاديمي فقط وليس تشخيصًا أو وصفًا علاجيًا · راجع المصادر الأولية والمختصين',
  legal: 'المحتوى القانوني لأغراض البحث الأكاديمي المقارن فقط وليس استشارةً قانونيةً · تحقّق من النصوص النظامية الرسمية',
  academic: 'أداة بحث أكاديمي موثّقة بالقراءة فقط · راجع المصدر الأصلي وتحقق من السياق والأرقام قبل الاعتماد العلمي',
};

export const ISCED_SPECIALIZATIONS = [
  {
    id: 'hub-sharia',
    code: '02',
    nameAr: 'الشريعة والدراسات الإسلامية والقرآن',
    defaultServerIds: ['shamela', 'quran_mcp', 'doaj'],
    domainFilters: {},
    disclaimerKey: 'sharia',
    disclaimerAr: DISCLAIMERS.sharia,
    coverageNoteAr: 'متصل بالمكتبة الشاملة وخدمة القرآن والتفسير ومجلات الوصول المفتوح للقراءة فقط؛ لا يصدر فتاوى.',
    systemGuidanceAr: 'انسب كل قول إلى قائله لا إلى ناقله، وافصل المتن عن حاشية المحقق، ولا تصدر فتوى ولا تحكم على حديث إلا نقلًا عن عالم وارد في النص.',
  },
  {
    id: 'hub-languages-history',
    code: '02',
    nameAr: 'اللغات والآداب والتاريخ والتراث',
    defaultServerIds: ['shamela', 'wikisource_ar', 'doaj', 'met_museum', 'openalex'],
    domainFilters: { shamelaCategoryIds: [24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35] },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين أمهات كتب اللغة والأدب والتاريخ في الشاملة وويكي مصدر وسجلات متحف المتروبوليتان والدراسات المفتوحة (وOpenAlex عند ضبط مفتاحه).',
    systemGuidanceAr: 'حافظ على الشواهد اللغوية والتاريخية بنصّها الدقيق، وفرّق بين المصادر الأولية والدراسات الحديثة وميّز المتن عن حاشية المحقق.',
  },
  {
    id: 'hub-medicine-health',
    code: '09',
    nameAr: 'الطب والصيدلة والعلوم الصحية',
    defaultServerIds: ['europepmc', 'clinicaltrials', 'openfda', 'openalex'],
    domainFilters: { openfdaEndpoint: 'drug' },
    disclaimerKey: 'medical',
    disclaimerAr: DISCLAIMERS.medical,
    coverageNoteAr: 'Europe PMC (يغطي فهرس MEDLINE والنص الكامل XML المفتوح) والتجارب السريرية ClinicalTrials.gov v2 ونشرات الأدوية openFDA (وOpenAlex عند ضبط مفتاحه).',
    systemGuidanceAr: 'التزم بالأمانة السريرية: لا تقدّم تشخيصًا ولا توصيةً علاجيةً شخصيةً، وحافظ حرفيًا على الجرعات وقيم p-value وفترات الثقة (CI) ومعرّفات PMID/PMCID/NCT.',
  },
  {
    id: 'hub-computing',
    code: '06',
    nameAr: 'الحوسبة والذكاء الاصطناعي والأمن السيبراني',
    defaultServerIds: ['arxiv', 'nvd', 'openaire', 'hal', 'openalex'],
    domainFilters: { arxivCategory: 'cat:cs.*' },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'أوراق arXiv (cs.*) وثغرات NIST NVD (CVE 2.0) وOpenAIRE Graph v2 وأرشيف HAL (وOpenAlex عند ضبط مفتاحه).',
    systemGuidanceAr: 'حافظ على أسماء النماذج والمعماريات ومعرّفات CVE ودرجات CVSS وشدة الخطورة ونتائج القياس (benchmarks) بدقة تامة.',
  },
  {
    id: 'hub-math-physics',
    code: '05',
    nameAr: 'الرياضيات والفيزياء والفلك',
    defaultServerIds: ['arxiv', 'openaire', 'osti', 'openalex', 'core'],
    domainFilters: { arxivCategory: 'cat:math.* OR cat:physics.* OR cat:gr-qc OR cat:astro-ph.* OR cat:stat.*' },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'مسودات arXiv وأبحاث OpenAIRE وOSTI.GOV (وOpenAlex/CORE عند ضبط مفاتيحها)؛ ميّز بوضوح بين المسودات (Preprints) والأوراق المحكّمة.',
    systemGuidanceAr: 'حافظ على الرموز الرياضية والمعادلات ومعرّفات arXiv وDOI كما وردت حرفيًا.',
  },
  {
    id: 'hub-chemistry-bio-earth',
    code: '05',
    nameAr: 'الكيمياء والأحياء والبيئة وعلوم الأرض',
    defaultServerIds: ['pubchem', 'gbif', 'usgs', 'europepmc', 'openalex'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'المركّبات الكيميائية من PubChem والتنوع الحيوي من GBIF ومنشورات الأرض والمياه من USGS وأبحاث Europe PMC (وOpenAlex عند ضبط مفتاحه).',
    systemGuidanceAr: 'أثبت الصيغة الجزيئية وCID والأسماء العلمية اللاتينية والتصنيف الحيوي والبيانات البيئية حرفيًا كما وردت في المصدر.',
  },
  {
    id: 'hub-engineering-energy',
    code: '07',
    nameAr: 'الهندسة والطاقة والعمارة والنقل',
    defaultServerIds: ['openaire', 'osti', 'arxiv', 'worldbank', 'openalex', 'core'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين OpenAIRE وتقارير وزارة الطاقة الأمريكية OSTI.GOV وarXiv وتقارير البنية التحتية والنقل من البنك الدولي (وOpenAlex/CORE عند ضبط مفاتيحها).',
    systemGuidanceAr: 'احفظ الوحدات القياسية والرموز الهندسية وأرقام التقارير الفنية والسنوات المرجعية حرفيًا دون تقريب مخلّ.',
  },
  {
    id: 'hub-economy-business',
    code: '04',
    nameAr: 'الاقتصاد والمالية والإدارة والتمويل الإسلامي',
    defaultServerIds: ['worldbank', 'openaire', 'doaj', 'shamela', 'openalex', 'core'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين تقارير البنك الدولي وأبحاث OpenAIRE وDOAJ والتأصيل الفقهي للمعاملات في المكتبة الشاملة (وOpenAlex/CORE عند ضبط مفاتيحها).',
    systemGuidanceAr: 'لا تختلق أي مؤشرات مالية أو إحصاءات؛ أثبت السنة والبلد والعملة كما وردت في التقرير أو الورقة.',
  },
  {
    id: 'hub-law-social',
    code: '03–04',
    nameAr: 'القانون والعلوم الاجتماعية والسياسية والإعلام',
    defaultServerIds: ['openaire', 'doaj', 'hal', 'worldbank', 'openalex', 'core'],
    domainFilters: {},
    disclaimerKey: 'legal',
    disclaimerAr: DISCLAIMERS.legal,
    coverageNoteAr: 'تنبيه صريح: بوابات التشريعات والأنظمة العربية الرسمية لا توفر حاليًا واجهات API مفتوحة؛ يقتصر البحث على الأبحاث القانونية والاجتماعية والإعلامية المقارنة المفتوحة (وOpenAlex/CORE عند ضبط مفاتيحها).',
    systemGuidanceAr: 'صرّح بوضوح إن غابت النصوص النظامية العربية الرسمية في النتائج، واذكر السياق الجغرافي والزمني، ولا تقدّم استشارةً قانونيةً ملزمة.',
  },
  {
    id: 'hub-education-general',
    code: '00–01',
    nameAr: 'التربية والمناهج والبحث الأكاديمي العام',
    defaultServerIds: ['eric', 'openaire', 'doaj', 'wikipedia', 'openalex', 'core'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يركّز على قاعدة ERIC التربوية ومجلات الوصول المفتوح في OpenAIRE وDOAJ ومداخل ويكيبيديا للتأطير المبدئي (وOpenAlex/CORE عند ضبط مفاتيحها).',
    systemGuidanceAr: 'وضّح المرحلة التعليمية ومنهجية الدراسة، وميّز بين الأبحاث المحكّمة والمداخل الموسوعية العامة.',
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

export function getDisclaimerForContext(specializationId, activeServerIds = []) {
  const spec = getSpecializationById(specializationId);
  if (spec) return spec.disclaimerAr;
  const set = new Set(activeServerIds || []);
  if (set.has('europepmc') || set.has('clinicaltrials') || set.has('openfda')) {
    return DISCLAIMERS.medical;
  }
  if (set.has('shamela') || set.has('quran_mcp')) {
    return DISCLAIMERS.sharia;
  }
  return DISCLAIMERS.academic;
}
