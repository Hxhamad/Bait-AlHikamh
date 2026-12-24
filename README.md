# بيت الحكمة — Bait Al-Hikamh

وكيل بحث أكاديمي عربي موثّق بالذكاء الاصطناعي لطلبة الجامعات العربية عبر **٢١ تخصصًا جامعيًا (ISCED-F)** بواجهة عربية هادئة ومن دون اعتماديات برمجية خارجية (`Node.js >= 20` + HTML/CSS/ES Modules). يجمع **«بيت الحكمة»** بين **المكتبة الشاملة** (`mcp.shamela.ws`) و**٢٦ خادمًا أكاديميًا ومفتوحًا إضافيًا** بوضع **القراءة فقط** عبر وسيط محلي على نفس النطاق (Same-Origin Proxy)، مع تحقق حتمي من الإحالات ومقابلة **الترجمة العربية** بـ **النص الأصلي**.

> Bait Al-Hikamh is a zero-dependency Arabic academic research agent covering all 21 UNESCO ISCED-F specializations with read-only MCP/REST connectors, strict per-connector citation verification, customizable server stacks, and on-demand domain-aware academic translation.

## المزايا الرئيسية

1. **٢١ تخصصًا جامعيًا (ISCED-F) + هيكل خوادم مخصّص مستقل**
   - اختيار أي تخصص من التخصصات الـ 21 يفعّل تلقائيًا حزمة خوادمه الافتراضية وتنبيهه المنهجي (عدم الفتوى للشريعة، عدم التشخيص للطب، عدم الاستشارة القانونية للقانون).
   - وضع **«هيكل خوادم مخصّص»** مستقل تمامًا عن التخصصات يتيح اختيار حتى **٥ خوادم** متاحة في الاستعلام الواحد، وحفظ/تحميل/حذف الهياكل المسمّاة محليًا في متصفحك (`localStorage`).
2. **٢٧ خادم معرفة موحّدًا (٢٤ تعمل فورًا بلا مفتاح + ٣ بمفاتيح مجانية اختيارية)**
   - **MCP (قراءة فقط):** `shamela` (`mcp.shamela.ws`)، `quran_mcp` (`quran.ai/mcp` محصور في ٤ أدوات قراءة فقط).
   - **العمود الفقري الأكاديمي:** `crossref`، `doaj` (يشمل مجلات عربية مفتوحة)، `openaire` v2، `hal`، `openlibrary`، `wikipedia` (`ar`/`en`)، `wikisource_ar`.
   - **العلوم والهندسة والطاقة والأرض:** `arxiv`، `nvd` (CVE 2.0)، `osti`، `pubchem`، `gbif`، `usgs`.
   - **الطب والصحة العامة:** `europepmc` (نص كامل XML للوصول المفتوح)، `pubmed`، `clinicaltrials` v2، `who_gho`، `openfda`.
   - **التربية والاقتصاد والفنون:** `eric`، `worldbank` v3، `met_museum` v1.1، `artic`.
   - **مفاتيح مجانية اختيارية (تُعطّل بلطف عند غياب المفتاح):** `openalex` (`OPENALEX_API_KEY`)، `semantic_scholar` (`SEMANTIC_SCHOLAR_API_KEY`)، `courtlistener` (`COURTLISTENER_API_KEY`).
   - طالع [docs/ARCHITECTURE_MULTI_SOURCE.md](docs/ARCHITECTURE_MULTI_SOURCE.md) لنتائج الفحص الحي والتبريرات المعمارية والفجوات المعلنة بصراحة.
3. **الترجمة الأكاديمية ومقعد القراءة الجانبي**
   - إجابات عربية أكاديمية رصينة مع إبقاء المصطلحات المفتاحية بين قوسين وزر **«عرض باللغة الأصلية»**.
   - حفظ حرفي لـ `originalTitle` و`originalText` و`lang` لكل مصدر أجنبي.
   - في **الشاملة**: فصل تام بين **`المتن`** و**`حاشية المحقق`** مع التنقل بين الصفحات.
   - في **المصادر الأجنبية**: تبويبات **`الترجمة العربية`** | **`النص الأصلي`** | **`مقابل`** جنبًا إلى جنب.
   - نقطة `POST /api/translate` محمية بـ CSRF ومحدّد معدل طلبات وذاكرة LRU وقفل للثوابت العلمية (الأرقام، `p-value`، المعادلات، المعرّفات `DOI/PMID/CVE`).
4. **التصميم الهادئ والتحقق الحتمي من الإحالات**
   - ثنائية لونية صارمة: ورق كريمي بنسيج كتّاني ناعم (`#F4EFE3`) + حبر أسود (`#151412`) مع الوضع الليلي المعكوس، خط موحّد `Scheherazade New`، وواجهة نصّية خالصة بلا صور أو SVG أو رموز تعبيرية.
   - مطابقة كل رابط في الإجابة مع سجل الأدوات الفعلي ومع القائمة البيضاء للروابط الخاصة بكل خادم (`allowedCitationPatterns`) على الخادم وفي المتصفح.

## بنية المشروع

```text
.
├── server.mjs                      # طبقة HTTP والتوجيه والترويسات الأمنية وإعادة تصدير الدوال المشتركة
├── docs/
│   └── ARCHITECTURE_MULTI_SOURCE.md # بحث المرحلة الأولى وتدقيق الواجهات الحية (ديسمبر 2026)
├── src/
│   ├── core/
│   │   ├── config.mjs              # تحميل .env وإعدادات الخادم وLLM والترجمة
│   │   ├── cache.mjs               # ذاكرة LRU ومحدّد معدل الطلبات والسقف اليومي
│   │   ├── http-utils.mjs          # المهلات الزمنية وsanitizeErrorText وتنظيف XML/HTML
│   │   ├── arabic.mjs              # تطبيع العربية والردود الفورية على التحيات
│   │   ├── citations.mjs           # بناء العزو ومدقّق الروابط حسب القوائم البيضاء لكل خادم
│   │   ├── llm.mjs                 # محوّلات DeepSeek / OpenAI-compatible / Gemini / Anthropic
│   │   └── translation.mjs         # الترجمة الأكاديمية مع قفل الثوابت وذاكرة LRU
│   ├── domains/
│   │   └── isced.mjs               # التخصصات الجامعية الـ 21 (ISCED-F) وتنبيهاتها
│   ├── servers/
│   │   ├── shamela.mjs             # موصل المكتبة الشاملة (MCP، 40 قسمًا، تخطيط الاستعلام)
│   │   ├── quran-mcp.mjs           # موصل القرآن والتفسير (MCP، قراءة فقط)
│   │   ├── academic-backbone.mjs   # Crossref, DOAJ, OpenAIRE v2, HAL, Open Library, Wikimedia, OpenAlex/S2
│   │   ├── stem-connectors.mjs     # arXiv, NVD, OSTI, PubChem, GBIF, USGS
│   │   ├── health-connectors.mjs   # Europe PMC, PubMed, ClinicalTrials, WHO GHO, openFDA
│   │   ├── humanities-social.mjs   # ERIC, World Bank v3, Met v1.1, ARTIC, CourtListener
│   │   └── registry.mjs            # السجل الموحّد (27 خادمًا)، حد الخوادم (5)، والتوجيه
│   └── agent/
│       └── research-agent.mjs      # وكيل البحث متعدّد المصادر والتنفيذ المتوازي والتدهور السلس
├── public/
│   ├── index.html                  # الهيكل العربي RTL وباني الهياكل ومقعد القراءة المقابل
│   ├── styles.css                  # النظام الثنائي الكتّاني (#F4EFE3 و#151412) بخط Scheherazade New
│   └── app.js                      # منطق الواجهة والتحقّق العميل والترجمة عند الطلب
├── tests/
│   ├── smoke.test.mjs              # اختبارات الدخان والأمان والمهام غير المتزامنة (16 اختبارًا)
│   └── multi-source.test.mjs       # اختبارات السجل والتخصصات والترجمة والتدهور السلس وثوابت الواجهة
├── package.json                    # تعريف المشروع وأوامر التشغيل والاختبار (صفر اعتماديات)
├── .env.example                    # قالب متغيرات البيئة (بلا أسرار)
└── PROJECT_LOG.md                  # سجل العمليات والمراحل الكامل (الأقسام 1–12)
```

## التشغيل المحلي

```bash
cp .env.example .env
# ضع DEEPSEEK_API_KEY داخل .env لتفعيل البحث الموثّق والترجمة الأكاديمية
npm start
```

افتح `http://127.0.0.1:3080` في متصفحك.

## متغيرات البيئة الأساسية

| المتغير | الافتراضي | الغرض |
| --- | --- | --- |
| `PORT` / `HOST` | `3080` / `127.0.0.1` | منفذ وواجهة الاستماع |
| `SHAMELA_MCP_URL` / `QURAN_MCP_URL` | الخوادم الرسمية | عناوين خوادم MCP للقراءة فقط |
| `TRUST_PROXY` / `ALLOWED_ORIGINS` | `false` / فارغ | إعدادات النشر خلف Reverse Proxy |
| `APP_ACCESS_TOKEN` | فارغ | رمز وصول اختياري (`Bearer` / `x-access-token`) |
| `DAILY_HYBRID_LIMIT` / `DAILY_TRANSLATE_LIMIT` | `200` / `300` | سقوف يومية لحماية الرصيد (`0` = بلا حد) |
| `LLM_PROVIDER` / `LLM_MODEL` / `DEEPSEEK_API_KEY` | `deepseek` / `deepseek-flash` | مزوّد البحث الهجين |
| `TRANSLATION_PROVIDER` / `TRANSLATION_MODEL` / `TRANSLATION_BASE_URL` / `TRANSLATION_API_KEY` / `TRANSLATION_REASONING_EFFORT` | يرث من `LLM_*` | تخصيص نموذج مستقل للترجمة (مثل `gpt-6-luna` مع `none`) |
| `OPENALEX_API_KEY` / `SEMANTIC_SCHOLAR_API_KEY` / `COURTLISTENER_API_KEY` | فارغ | مفاتيح مجانية اختيارية تفعّل الخوادم المعنية |
| `CROSSREF_MAILTO` / `NCBI_API_KEY` / `NVD_API_KEY` / `OPENFDA_API_KEY` | فارغ | اختيارية لرفع حدود الاستعلام |

## ضمانات السلامة والخصوصية

- **للقراءة فقط:** جميع أدوات MCP وREST مقصورة على القراءة؛ بما في ذلك حظر أدوات الكتابة في `quran.ai/mcp`.
- **منع SSRF:** يقتصر باني الهياكل المخصّصة على السجل الداخلي المفحوص (`registry.mjs`)، وتُرفض أي معرّفات غير معروفة أو غير متاحة.
- **حماية الروابط وPrompt Injection:** تغليف نصوص الشاملة داخل `<shamela_source_data>` والمصادر الأخرى داخل `<external_source_data>` ونصوص الترجمة داخل `<translation_source_data>`، ورفض أي رابط يخالف `allowedCitationPatterns` أو غير HTTPS أو يبدأ بـ `javascript:` / `data:`.
- **حماية الأسرار والنطاق:** ربط افتراضي بـ `127.0.0.1`، `CSP` صارم بلا `'unsafe-inline'`، فحص `Origin` و`Sec-Fetch-Site`، `APP_ACCESS_TOKEN` بمقارنة زمنية ثابتة، و`sanitizeErrorText` لحجب المفاتيح في رسائل الخطأ.

## الرخصة

[MIT](LICENSE) © 2026 Hxhamad
