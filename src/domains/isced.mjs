// All 21 UNESCO ISCED-F Academic Specializations (exact Arabic labels)

export const DISCLAIMERS = {
  sharia: 'أدوات الشاملة والقرآن وسيلة للبحث والتوثيق لا للفتوى · افتح صفحة المصدر وتحقق من السياق قبل الاعتماد',
  medical: 'المحتوى الطبي لأغراض البحث الأكاديمي فقط وليس تشخيصًا أو وصفًا علاجيًا · راجع المصادر الأولية والمختصين',
  legal: 'المحتوى القانوني لأغراض البحث الأكاديمي المقارن فقط وليس استشارةً قانونيةً · تحقّق من النصوص النظامية الرسمية',
  academic: 'أداة بحث أكاديمي موثّقة بالقراءة فقط · راجع المصدر الأصلي وتحقق من السياق والأرقام قبل الاعتماد العلمي',
};

export const ISCED_SPECIALIZATIONS = [
  {
    id: 'isced-00-general',
    code: '00',
    nameAr: 'البرامج العامة والمهارات الأكاديمية',
    defaultServerIds: ['doaj', 'crossref', 'wikipedia', 'openlibrary'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'تغطية عامة مفتوحة للمجلات والكتب والموسوعات العلمية.',
    systemGuidanceAr: 'اعرض الأسس المنهجية بوضوح وميّز بين المراجع المحكّمة والمداخل الموسوعية العامة.',
  },
  {
    id: 'isced-01-education',
    code: '01',
    nameAr: 'التربية، المناهج، التعليم الخاص وتقنيات التعليم',
    defaultServerIds: ['eric', 'doaj', 'crossref'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يركّز البحث التربوي على قاعدة ERIC ومجلات الوصول المفتوح في DOAJ وCrossref.',
    systemGuidanceAr: 'وضّح المرحلة التعليمية وحجم العينة وتصميم الدراسة التربوية كما ورد في المصدر.',
  },
  {
    id: 'isced-02-languages',
    code: '02',
    nameAr: 'اللغات واللسانيات والآداب والترجمة',
    defaultServerIds: ['shamela', 'doaj', 'wikisource_ar', 'openlibrary'],
    domainFilters: { shamelaCategoryIds: [29, 30, 31, 32, 33, 34, 35] },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين أمهات كتب اللغة والأدب في الشاملة وويكي مصدر والدراسات اللسانية المعاصرة.',
    systemGuidanceAr: 'حافظ على الشواهد اللغوية والشعرية بنصّها الدقيق وميّز بين المتن وحاشية المحقق.',
  },
  {
    id: 'isced-02-arts',
    code: '02',
    nameAr: 'الفنون والتصميم وتاريخ الفن',
    defaultServerIds: ['met_museum', 'artic', 'doaj', 'wikipedia'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يعتمد على مقتنيات متحف المتروبوليتان (v1.1) ومعهد الفنون بشيكاغو والمجلات المفتوحة.',
    systemGuidanceAr: 'اذكر تاريخ القطعة والمادة الخام والمصدر المتحفي أو المرجعي كما ورد حرفيًا.',
  },
  {
    id: 'isced-02-history',
    code: '02',
    nameAr: 'التاريخ والآثار والمخطوطات',
    defaultServerIds: ['shamela', 'wikisource_ar', 'met_museum', 'doaj'],
    domainFilters: { shamelaCategoryIds: [24, 25, 26, 27, 28] },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين المصادر التاريخية في الشاملة وويكي مصدر وسجلات المتاحف والأبحاث الأثرية المفتوحة.',
    systemGuidanceAr: 'فرّق بين المصادر الأولية المعاصرة للحدث والدراسات التاريخية الحديثة، وأثبت التواريخ الهجرية أو الميلادية كما وردت.',
  },
  {
    id: 'isced-02-sharia',
    code: '02',
    nameAr: 'الشريعة والدراسات الإسلامية والأديان المقارنة',
    defaultServerIds: ['shamela', 'quran_mcp', 'doaj'],
    domainFilters: {},
    disclaimerKey: 'sharia',
    disclaimerAr: DISCLAIMERS.sharia,
    coverageNoteAr: 'متصل بالمكتبة الشاملة وخدمة القرآن والتفسير للقراءة فقط؛ لا يصدر فتاوى.',
    systemGuidanceAr: 'انسب كل قول إلى قائله لا إلى ناقله، وافصل المتن عن حاشية المحقق، ولا تصدر فتوى ولا تحكم على حديث إلا نقلًا عن عالم وارد في النص.',
  },
  {
    id: 'isced-03-social',
    code: '03',
    nameAr: 'الاجتماع وعلم النفس والعلوم السياسية والخدمة الاجتماعية',
    defaultServerIds: ['doaj', 'crossref', 'worldbank', 'hal'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يغطي تقارير البنك الدولي ومجلات الوصول المفتوح والأرشيف الأكاديمي HAL وCrossref.',
    systemGuidanceAr: 'اذكر السياق الجغرافي والفترة الزمنية ومنهجية البحث النوعي أو الكمي كما نص عليها المصدر.',
  },
  {
    id: 'isced-03-media',
    code: '03',
    nameAr: 'الإعلام والصحافة والمكتبات والمعلومات',
    defaultServerIds: ['doaj', 'crossref', 'openlibrary', 'hal'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يركّز على أبحاث الإعلام والمكتبات والمعلومات في الدوريات المفتوحة والكتب المفهرسة.',
    systemGuidanceAr: 'أثبت المؤلفين وسنة النشر ونوع الوسيلة أو القاعدة المدروسة بدقة.',
  },
  {
    id: 'isced-04-business',
    code: '04',
    nameAr: 'الاقتصاد والمالية والمحاسبة والإدارة والتسويق والتمويل الإسلامي',
    defaultServerIds: ['worldbank', 'doaj', 'crossref', 'shamela'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين تقارير البنك الدولي (بما فيها التمويل الإسلامي) والأبحاث المحكّمة والتأصيل الفقهي للمعاملات في الشاملة.',
    systemGuidanceAr: 'لا تختلق أي مؤشرات مالية أو إحصاءات؛ أثبت السنة والبلد والعملة كما وردت في التقرير أو الورقة.',
  },
  {
    id: 'isced-04-law',
    code: '04',
    nameAr: 'القانون والأنظمة والملكية الفكرية',
    defaultServerIds: ['doaj', 'crossref', 'hal', 'worldbank'],
    domainFilters: {},
    disclaimerKey: 'legal',
    disclaimerAr: DISCLAIMERS.legal,
    coverageNoteAr: 'تنبيه صريح: بوابات التشريعات والأنظمة العربية والسعودية الرسمية لا توفر حاليًا واجهات API مفتوحة؛ يقتصر البحث على الأبحاث القانونية المقارنة المفتوحة والتقارير الدولية (ومستودع CourtListener عند ضبط مفتاحه).',
    systemGuidanceAr: 'صرّح بوضوح إن غابت النصوص النظامية العربية الرسمية في النتائج، ولا تقدّم استشارةً قانونيةً ملزمة.',
  },
  {
    id: 'isced-05-math-physics',
    code: '05',
    nameAr: 'الرياضيات والإحصاء والفيزياء والفلك',
    defaultServerIds: ['arxiv', 'openaire', 'osti', 'crossref'],
    domainFilters: { arxivCategory: 'cat:math.* OR cat:physics.* OR cat:gr-qc OR cat:astro-ph.* OR cat:stat.*' },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'مسودّات arXiv وأبحاث OpenAIRE وOSTI.GOV وCrossref؛ ميّز بين المسودات (Preprints) والأوراق المحكّمة.',
    systemGuidanceAr: 'حافظ على الرموز الرياضية والمعادلات ومعرّفات arXiv وDOI كما وردت حرفيًا.',
  },
  {
    id: 'isced-05-chemistry',
    code: '05',
    nameAr: 'الكيمياء والكيمياء الحيوية والمواد',
    defaultServerIds: ['pubchem', 'europepmc', 'osti', 'crossref'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'بيانات المركّبات من PubChem والأبحاث المفتوحة من Europe PMC وOSTI وCrossref.',
    systemGuidanceAr: 'أثبت الصيغة الجزيئية والوزن الجزيئي واسم IUPAC ورقم CID حرفيًا كما رجعت من PubChem.',
  },
  {
    id: 'isced-05-bio-earth',
    code: '05',
    nameAr: 'الأحياء والبيئة والجيولوجيا والمناخ والجغرافيا الطبيعية',
    defaultServerIds: ['gbif', 'usgs', 'europepmc', 'openaire'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'سجلات التنوع الحيوي من GBIF ومنشورات الجيولوجيا والمياه من USGS والأبحاث البيئية المفتوحة.',
    systemGuidanceAr: 'حافظ على الأسماء العلمية اللاتينية (Binomial names) والتصنيف الحيوي والبيانات البيئية حرفيًا.',
  },
  {
    id: 'isced-06-computing',
    code: '06',
    nameAr: 'الحوسبة والذكاء الاصطناعي ونظم المعلومات والأمن السيبراني',
    defaultServerIds: ['arxiv', 'nvd', 'hal', 'openaire'],
    domainFilters: { arxivCategory: 'cat:cs.*' },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'أوراق arXiv (cs.*) وثغرات NIST NVD (CVE 2.0) وأرشيف HAL وOpenAIRE. (DBLP محجوب حاليًا بتحدي Anti-Bot ولم يتم التحايل عليه).',
    systemGuidanceAr: 'حافظ على أسماء النماذج والمعماريات ومعرّفات CVE ودرجات CVSS ونتائج القياس (benchmarks) بدقة تامة.',
  },
  {
    id: 'isced-07-engineering',
    code: '07',
    nameAr: 'الهندسة والتصنيع والطيران والاتصالات والعمارة والبناء',
    defaultServerIds: ['openaire', 'osti', 'crossref', 'arxiv'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'يجمع بين OpenAIRE وOSTI.GOV وCrossref وarXiv للأبحاث الهندسية والتقنية.',
    systemGuidanceAr: 'احفظ الوحدات القياسية والرموز الهندسية وأرقام التقارير الفنية والمعايير كما وردت في المصدر.',
  },
  {
    id: 'isced-07-energy',
    code: '07',
    nameAr: 'البترول والطاقة والتعدين والهندسة الكيميائية',
    defaultServerIds: ['osti', 'crossref', 'doaj', 'worldbank'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'تقارير وزارة الطاقة الأمريكية OSTI.GOV والأوراق المحكّمة وتقارير قطاع الطاقة من البنك الدولي.',
    systemGuidanceAr: 'أثبت وحدات الطاقة والإنتاج والسنوات المرجعية حرفيًا دون تقريب مخلّ.',
  },
  {
    id: 'isced-08-agriculture',
    code: '08',
    nameAr: 'الزراعة والغابات والثروة السمكية والأغذية والطب البيطري',
    defaultServerIds: ['europepmc', 'gbif', 'doaj', 'openfda'],
    domainFilters: { openfdaEndpoint: 'food' },
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'أبحاث الزراعة والأغذية والبيطرة عبر Europe PMC وGBIF وDOAJ وسلامة الأغذية من openFDA. (بوابة FAOSTAT تتطلب حاليًا مصادقة ولم تُدرج بلا مفتاح).',
    systemGuidanceAr: 'اذكر النوع النباتي أو الحيواني وشروط التجربة الزراعية أو الغذائية وملاحظات السلامة بدقة.',
  },
  {
    id: 'isced-09-medicine',
    code: '09',
    nameAr: 'الطب وطب الأسنان والصيدلة والمختبرات',
    defaultServerIds: ['europepmc', 'pubmed', 'clinicaltrials', 'openfda'],
    domainFilters: { openfdaEndpoint: 'drug' },
    disclaimerKey: 'medical',
    disclaimerAr: DISCLAIMERS.medical,
    coverageNoteAr: 'PubMed وEurope PMC (نص كامل للوصول المفتوح) والتجارب السريرية ClinicalTrials.gov v2 ونشرات الأدوية openFDA.',
    systemGuidanceAr: 'التزم بالأمانة السريرية: لا تقدّم تشخيصًا ولا توصيةً علاجيةً شخصيةً، وحافظ حرفيًا على الجرعات وقيم p-value وفترات الثقة (CI) ومعرّفات PMID/NCT.',
  },
  {
    id: 'isced-09-nursing-health',
    code: '09',
    nameAr: 'التمريض والتأهيل والصحة العامة والرعاية',
    defaultServerIds: ['europepmc', 'pubmed', 'who_gho', 'clinicaltrials'],
    domainFilters: {},
    disclaimerKey: 'medical',
    disclaimerAr: DISCLAIMERS.medical,
    coverageNoteAr: 'Europe PMC وPubMed ومؤشرات مرصد الصحة العالمية WHO GHO والتجارب السريرية.',
    systemGuidanceAr: 'وضّح مؤشرات الصحة العامة وسنة الرصد والدولة كما وردت في WHO GHO، ولا تستبدل الإرشاد الطبي المباشر.',
  },
  {
    id: 'isced-10-tourism-sport',
    code: '10',
    nameAr: 'السياحة والضيافة والرياضة',
    defaultServerIds: ['doaj', 'crossref', 'pubmed', 'worldbank'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'دراسات السياحة والضيافة وعلوم الرياضة عبر DOAJ وCrossref وPubMed وتقارير البنك الدولي.',
    systemGuidanceAr: 'أثبت الفئة المستهدفة والفترة الزمنية والمؤشرات الاقتصادية أو الفسيولوجية كما نصّت عليها المصادر.',
  },
  {
    id: 'isced-10-transport-safety',
    code: '10',
    nameAr: 'النقل والخدمات اللوجستية والسلامة والخدمات العامة',
    defaultServerIds: ['worldbank', 'osti', 'doaj', 'crossref'],
    domainFilters: {},
    disclaimerKey: 'academic',
    disclaimerAr: DISCLAIMERS.academic,
    coverageNoteAr: 'تقارير النقل واللوجستيات من البنك الدولي وأبحاث السلامة والطاقة والبنية التحتية من OSTI وDOAJ وCrossref.',
    systemGuidanceAr: 'اذكر السياق الإقليمي ومعايير السلامة والأرقام المرجعية كما وردت في التقارير الأصلية.',
  },
];

const SPECIALIZATION_MAP = new Map(ISCED_SPECIALIZATIONS.map((s) => [s.id, s]));

export function getSpecializationById(id) {
  if (!id || typeof id !== 'string') return null;
  return SPECIALIZATION_MAP.get(id.trim()) || null;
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
  if (set.has('pubmed') || set.has('europepmc') || set.has('clinicaltrials') || set.has('openfda') || set.has('who_gho')) {
    return DISCLAIMERS.medical;
  }
  if (set.has('courtlistener')) {
    return DISCLAIMERS.legal;
  }
  if (set.has('shamela') || set.has('quran_mcp')) {
    return DISCLAIMERS.sharia;
  }
  return DISCLAIMERS.academic;
}
