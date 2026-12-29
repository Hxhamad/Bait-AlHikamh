# بيت الحكمة — Bait Al-Hikamh

وكيل بحث أكاديمي عربي موثّق بالذكاء الاصطناعي لمحبي الاستطلاع والعلم بالعربية عبر **١٠ محاور بحثية أكاديمية (ISCED-F)** بواجهة عربية هادئة ومن دون اعتماديات برمجية خارجية (`Node.js >= 20` + HTML/CSS/ES Modules). يجمع **«بيت الحكمة»** بين **المكتبة الشاملة** (`mcp.shamela.ws`) و**٢٥ خادمًا أكاديميًا ومفتوحًا ومصادر كتب ومقررات تعمل بلا مفاتيح**، بالإضافة إلى **خادمَي نص كامل اختياريَّين** (`openalex` و`core`) بوضع **القراءة فقط** عبر وسيط محلي على نفس النطاق (Same-Origin Proxy)، مع استرجاع النصوص الكاملة مفتوحة الوصول وتحقق حتمي من الإحالات ومقابلة **الترجمة العربية** بـ **النص الأصلي**.

> Bait Al-Hikamh is a zero-dependency Arabic academic research agent covering 10 unified ISCED-F research hubs (with full legacy ID aliases) and 28 registered read-only MCP/REST connectors (26 keyless always-available + 2 optional-key OA full-text aggregators), including 7 open book/textbook sources (Project Gutenberg, Wikibooks, Wikisource EN, LibreTexts, OpenStax, Turath.io, Internet Archive), OA full-text retrieval with SSRF-safe host allowlisting, strict per-connector citation verification, customizable server stacks, and on-demand domain-aware academic translation.

## الرسالة والمبادرة المفتوحة (Mission & Open Research Initiative)

أُنشئ **«بيت الحكمة»** ليكون **نقطة بداية مفتوحة لتطوير وتسهيل البحث الأكاديمي الموثّق في العالم العربي**، وليثبت عمليًا أن بناء أدوات بحثية عربية عالية المصداقية وسريعة ومنخفضة التكلفة أمرٌ ممكن ومتاح للجميع.

- **مبادرة علمية بلا طلب دعم مالي:** لا يسعى هذا المشروع إلى جمع تبرعات أو دعم مالي؛ بل يفتح أبوابه لكل طالب وباحث وعضو هيئة تدريس ومطوّر عربي للاستفادة منه، والبناء عليه، وتطويره، وتوسيع مصادره ومعيار تقييمه المفتوح (`T1–T8`). طالع دليل المساهمة في [**`CONTRIBUTING.md`**](CONTRIBUTING.md).
- **الغرض الأساسي والتواصل للأغراض التجارية:** هذا المشروع مخصّص أساسًا **للتطوير والاستعمال الأكاديمي والبحثي**. وإذا رغب أي شخص أو جهة في استعراض المشروع أو توظيفه لأغراض تجارية أو مؤسسية أو شراكات مشابهة، يُرجى التواصل مباشرةً مع صاحب المشروع ([`@Hxhamad`](https://github.com/Hxhamad)) لبحث الموضوع والتنسيق حوله.

## المزايا الرئيسية

1. **١٠ محاور بحثية أكاديمية (ISCED-F) + هيكل خوادم مخصّص مستقل**
   - اختيار أي محور من المحاور الـ 10 يفعّل تلقائيًا حزمة خوادمه الافتراضية وتنبيهه المنهجي (عدم الفتوى للشريعة، عدم التشخيص للطب، عدم الاستشارة القانونية للقانون)، مع حفظ التوافق الكامل مع معرّفات `isced-*` السابقة.
   - وضع **«هيكل خوادم مخصّص»** مستقل تمامًا يتيح اختيار حتى **٥ خوادم** متاحة في الاستعلام الواحد، وحفظ/تحميل/حذف الهياكل المسمّاة محليًا في متصفحك (`localStorage`).
2. **٢٨ خادم معرفة موحّدًا (٢٦ بلا مفاتيح + خادما نص كامل اختياريان)**
   - **MCP (قراءة فقط):** `shamela` (`mcp.shamela.ws`)، `quran_mcp` (`quran.ai/mcp` محصور في ٤ أدوات قراءة فقط).
   - **العمود الفقري الأكاديمي:** `doaj` (يشمل مجلات عربية مفتوحة)، `openaire` v2 (سريع ويدعم الملخصات العربية)، `hal`، `wikipedia` (`ar`/`en`)، `wikisource_ar` (مع احتياط `action=parse` للصفحات المضمّنة).
   - **الكتب والمقررات المفتوحة والتراث (`supportsOpen: true`):** `gutenberg` (OPDS + UTF-8 `.txt` لأكثر من 70,000 كتاب)، `wikibooks` (`ar`/`en`)، `wikisource_en` (مع احتياط `action=parse`)، `libretexts` (`commons` API + TOC + فصول HTML)، `openstax` (CMS API + 130 كتابًا جامعيًا محكّمًا SSR HTML)، `turath` (`api.turath.io` JSON سريع للكتب التراثية العربية)، و`internet_archive` (`inside.php` مع احتياط `_djvu.txt` بسقف حجم آمن).
   - **العلوم والهندسة والطاقة والأرض:** `arxiv` (مع فتح HTML الرسمي `arxiv.org/html`)، `nvd` (CVE 2.0 مرتّب بالأحدث)، `osti`، `pubchem`، `gbif`، `usgs`.
   - **الطب والصحة العامة:** `europepmc` (يغطي MEDLINE والنص الكامل JATS XML مع احتياط سريع عبر `NCBI PMC efetch`)، `clinicaltrials` v2، `openfda` (بحث محصور النطاق مع فتح نشرات الأدوية الكاملة عبر `set_id`).
   - **التربية والاقتصاد والفنون:** `eric`، `worldbank` v3 (مع فتح النصوص الكاملة `txturl` بعد فحص النطاق وإعادة التوجيه)، `met_museum` v1.1.
   - **مجمّعات النص الكامل الاختيارية (`needsKey: true`):** `openalex` (GROBID TEI XML عبر `OPENALEX_API_KEY` المجاني) و`core` (مستودع الأبحاث الكاملة عبر `CORE_API_KEY`). تُفعّل اختياريًا في الخانة الخامسة للمحاور ذات الصلة وتُعطَّل تلقائيًا بلا أخطاء عند غياب المفتاح.
   - **سلسلة DOI لاسترجاع النص الكامل:** تدعم `doaj` و`openaire` و`hal` و`osti` و`usgs` فتح النص الكامل عبر سلسلة `DOI → NCBI PMC JATS → OpenAlex TEI (اختياري) → CORE (اختياري)` مع تدهور سلس إلى الملخص.
   - طالع [docs/ARCHITECTURE_MULTI_SOURCE.md](docs/ARCHITECTURE_MULTI_SOURCE.md) للخلفية المعمارية وتقارير الفحص.
3. **الترجمة الأكاديمية ومقعد القراءة الجانبي ووسوم عمق المحتوى**
   - إجابات عربية أكاديمية رصينة مع إبقاء المصطلحات المفتاحية بين قوسين وزر **«عرض باللغة الأصلية»**.
   - حفظ حرفي لـ `originalTitle` و`originalText` و`lang` و`contentDepth` (`full_text` | `abstract_only` | `structured_record` | `metadata_only`) و`fullTextSource` لكل مصدر، مع شارات طباعية أحادية اللون على البطاقات ومقعد القراءة تتحدّث حيًا عند فتح النص الكامل.
   - في **الشاملة**: فصل تام بين **`المتن`** و**`حاشية المحقق`** مع التنقل بين الصفحات وتحميل بقية الصفحة الطويلة (`body_next_cursor`).
   - في **المصادر الأجنبية**: تبويبات **`الترجمة العربية`** | **`النص الأصلي`** | **`مقابل`** جنبًا إلى جنب.
   - نقطة `POST /api/translate` تدعم تخطي `ar -> ar` فورًا، وترجمة النصوص الطويلة حتى `24,000` حرف عبر تقسيم فقرات، محمية بـ CSRF ومحدّد معدل طلبات وذاكرة LRU وقفل للثوابت العلمية.
4. **التصميم الهادئ والتحقق الحتمي من الإحالات**
   - ثنائية لونية صارمة: ورق كريمي بنسيج كتّاني ناعم (`#F4EFE3`) + حبر أسود (`#151412`) مع الوضع الليلي المعكوس (`color-scheme: dark` ومربعات اختيار وأشرطة تمرير أحادية اللون)، خط موحّد `Scheherazade New`، وواجهة نصّية خالصة بلا صور أو SVG أو رموز تعبيرية.
   - مطابقة كل رابط في الإجابة مع سجل الأدوات الفعلي ومع القائمة البيضاء للروابط الخاصة بكل خادم (`allowedCitationPatterns`) على الخادم وفي المتصفح.

## التقييم المعياري الثلاثي (Benchmark Showcase)

أُجري تقييم أعمى وموحّد عبر **٨ مهام أكاديمية عربية (`T1`–`T8`)** قُورن فيه **«بيت الحكمة»** (النسخة `9e1c8bd` على Render Free) بكلٍّ من **`Antigravity (Neon)`** و**`Codex (Astra)`**، مع **تحقق حيّ من الروابط والمعرّفات** عبر واجهات `NVD` و`arXiv` و`Crossref` و`Archive.org` والمكتبة الشاملة:

![Bait Al-Hikamh 3-Way Academic Benchmark](docs/benchmarks/benchmark-overview.svg)

| النظام | فئة النماذج والتكلفة | المجموع (`/800`) | النسبة | متوسط الزمن / مهمة | هلوسات / روابط مختلقة |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **`Antigravity (Neon)`** | وكيل رائد ثقيل وأعلى تكلفة | **764 / 800** | `95.5%` | `66.0 ث` | **0** |
| **`Codex (Astra)`** | وكيل رائد ثقيل وأعلى تكلفة | **764 / 800** | `95.5%` | `68.8 ث` | **0** |
| **`بيت الحكمة` (`Meta` + إنقاذ `DeepSeek`)** | **نماذج خفيفة، أسرع وأرخص بكثير** (`muse-ember-1.1` + `deepseek-flash` على Render `$0`) | **714 / 800** | `89.3%` | **`30.5 ث`** (`2.2×` أسرع) | **0** |
| **`بيت الحكمة` (`Meta` فقط، 6 غير محظورة)** | **نموذج خفيف سريع ومنخفض التكلفة** (`muse-ember-1.1`) | **558 / 600** | `93.0%` | `29.0 ث` | **0** |

- **كفاءة السرعة والتكلفة (`93.5%` من جودة الوكلاء الرائدين بتكلفة وسرعة فائقة):** عمل «بيت الحكمة» على **نماذج خفيفة أسرع وأرخص بكثير** (`meta/muse-ember-1.1` و`deepseek-flash`) فوق خطة **Render Free (`$0`)**، ومع ذلك بلغ **`714` مقابل `764`** (`93.5%` من درجة الوكيلَين الرائدَين الثقيلَين، و`93.0%` على المهام الست غير المحظورة) وبسرعة **`2.2×`** في متوسط زمن الإجابة.
- **صفر هلوسات (`0 / 24`):** لم يُختلق أي رقم صفحة أو `DOI` أو `CVE` أو آية في أي مهمة.
- **المركز الأول في `T2` (القرآن والتفسير):** تفوّق «بيت الحكمة» بـ **`98 / 100`** وبزمن **`25.7 ث`**، متقدّمًا على كلا الوكيلين الرائدَين.
- **إنقاذ `+156` نقطة بـ `DeepSeek`:** حظر مرشّح سياسات `Meta` سؤالَي `T4` و`T6` قبل الوصول للموصلات، ونجح `deepseek-flash` في استرجاعهما فورًا بلا رفض أو هلوسة.

طالع التقرير الكامل ومخطط المقارنة لكل مهمة ونتائج التدقيق الحيّ وخارطة التحسين في [**`docs/BENCHMARK_EVALUATION.md`**](docs/BENCHMARK_EVALUATION.md).

## بنية المشروع

```text
.
├── server.mjs                      # طبقة HTTP والتوجيه والترويسات الأمنية وإعادة تصدير الدوال المشتركة
├── docs/
│   ├── ARCHITECTURE_MULTI_SOURCE.md # بحث المرحلة الأولى وتدقيق الواجهات الحية
│   ├── BENCHMARK_EVALUATION.md     # التقرير الكامل للتقييم المعياري الثلاثي (T1–T8)
│   └── benchmarks/                 # مخططات SVG المتجهة للتقييم المعياري
├── src/
│   ├── core/
│   │   ├── config.mjs              # تحميل .env وإعدادات الخادم وLLM والترجمة ومقارنات المفاتيح حسب المزوّد
│   │   ├── cache.mjs               # ذاكرة LRU ومحدّد معدل الطلبات والسقف اليومي
│   │   ├── http-utils.mjs          # المهلات الزمنية وfetchTextWithAllowedHosts (حماية SSRF) وsanitizeErrorText وتنظيف XML/HTML
│   │   ├── arabic.mjs              # تطبيع العربية والردود الفورية على التحيات
│   │   ├── citations.mjs           # بناء العزو ومدقّق الروابط حسب القوائم البيضاء لكل خادم
│   │   ├── llm.mjs                 # محوّلات DeepSeek / Meta / OpenAI-compatible / Gemini / Anthropic مع إعادة محاولة 429/503
│   │   ├── memory.mjs              # الذاكرة البحثية للجلسة وتنقيحها والضغط المتدرّج
│   │   └── translation.mjs         # الترجمة الأكاديمية بالتجزئة وقفل الثوابت وذاكرة LRU
│   ├── domains/
│   │   └── isced.mjs               # المحاور البحثية الـ 10 (ISCED-F) وتوافق معرّفات isced-* القديمة
│   ├── servers/
│   │   ├── connector-kit.mjs       # مساعدات مشتركة وSingleflight/Pacing/Retry/CircuitBreaker ووسوم contentDepth
│   │   ├── fulltext-kit.mjs        # محلّلات JATS وarXiv HTML وGROBID TEI وWorld Bank واختيار المقاطع وسلسلة DOI
│   │   ├── fulltext-connectors.mjs # موصلات النص الكامل الاختيارية: OpenAlex وCORE
│   │   ├── shamela.mjs             # موصل المكتبة الشاملة (MCP، 40 قسمًا، تخطيط الاستعلام)
│   │   ├── quran-mcp.mjs           # موصل القرآن والتفسير (MCP، قراءة فقط)
│   │   ├── academic-backbone.mjs   # DOAJ, OpenAIRE v2, HAL, Wikipedia, Wikisource AR
│   │   ├── stem-connectors.mjs     # arXiv, NVD, OSTI, PubChem, GBIF, USGS
│   │   ├── health-connectors.mjs   # Europe PMC, ClinicalTrials, openFDA
│   │   ├── humanities-social.mjs   # ERIC, World Bank v3, Met v1.1
│   │   ├── book-connectors.mjs     # Gutenberg, Turath.io, Internet Archive
│   │   ├── textbook-connectors.mjs # LibreTexts, OpenStax
│   │   ├── ocr-sidecar.mjs         # عميل خادم OCR المحلي (معالجة صور أرشيف الإنترنت، تخزين مؤقت، وحماية SSRF)
│   │   └── registry.mjs            # السجل الموحّد (28 خادمًا: 26 بلا مفتاح + 2 اختياريان)، حد الخوادم (5)، والتوجيه
│   └── agent/
│       └── research-agent.mjs      # وكيل البحث متعدّد المصادر والفتح التلقائي والاختيار الواعي بالأقسام
├── ocr-sidecar/
│   ├── server.py                   # خادم OCR المحلي الموجّه بالخط (GET /health, POST /ocr، بلا LLM/VLM)
│   ├── preprocess.py               # التحقق من الصور والمعالجة الأولية (OpenCV/Sauvola/Deskew)
│   ├── engines.py                  # توجيه المحركات (Kraken للعربية، Tesseract/RapidOCR للاتينية وغيرها)
│   ├── postprocess.py              # تصحيح حتمي بعد OCR مع دعم KenLM الاختياري
│   ├── download_models.py          # تنزيل نماذج Kraken والتحقق من بصمة SHA-256
│   ├── start-sidecar.ps1           # مشغّل PowerShell لتشغيل الخادم داخل WSL2 مع تمرير OCR_SIDECAR_TOKEN
│   ├── test_sidecar.py             # اختبارات unittest لخادم OCR المحلي وحراسات HTTP/الصور
│   └── README.md                   # دليل إعداد وتشغيل خادم OCR المحلي
├── public/
│   ├── index.html                  # الهيكل العربي RTL وباني الهياكل ومقعد القراءة المقابل
│   ├── styles.css                  # النظام الثنائي الكتّاني (#F4EFE3 و#151412) بخط Scheherazade New
│   └── app.js                      # منطق الواجهة وشارات عمق المحتوى والتحقّق العميل والترجمة عند الطلب
├── tests/
│   ├── smoke.test.mjs              # اختبارات الدخان والأمان والمهام غير المتزامنة
│   └── multi-source.test.mjs       # اختبارات السجل والمحاور والنص الكامل والترجمة وOCR والمرونة وثوابت الواجهة
├── .github/ISSUE_TEMPLATE/         # قوالب اقتراح المصادر ومهام التقييم والبلاغات على GitHub
├── CONTRIBUTING.md                 # دليل المساهمة للباحثين والطلبة والمطوّرين العرب
├── package.json                    # تعريف المشروع وأوامر التشغيل والاختبار (صفر اعتماديات)
├── .env.example                    # قالب متغيرات البيئة (بلا أسرار)
└── PROJECT_LOG.md                  # سجل العمليات والمراحل الكامل (الأقسام 1–17)
```

## مسارات واجهة الخادم (HTTP API)

- `GET /api/health` — حالة الخادم والموصلات وخادم OCR المحلي (عند ضبط `APP_ACCESS_TOKEN` تُحجب التفاصيل الحساسة مثل `llm` و`translation` و`shamela.url` و`ocrSidecar.engines` و`cacheEntries` دون رمز وصول صالح).
- `GET /api/categories` — أقسام المكتبة الشاملة الرسمية الـ 40.
- `GET /api/specializations` — المحاور البحثية الـ 10 (ISCED-F) وتوافق معرّفات `isced-*` السابقة.
- `GET /api/servers` — سجل الخوادم الـ 28 المتاحة والمرشّحات المدعومة لكل خادم.
- `POST /api/mcp` — وسيط MCP للقراءة فقط للمكتبة الشاملة.
- `POST /api/research/jobs` / `GET /api/research/jobs/:id` / `DELETE /api/research/jobs/:id` — مهام البحث غير المتزامنة وإلغاؤها.
- `POST /api/research/hybrid` — بث NDJSON للبحث الهجين (للتوافق الخلفي).
- `POST /api/open-page` — فتح صفحة من المكتبة الشاملة مع فصل `المتن` و`حاشية المحقق`.
- `POST /api/open-source` — فتح النص الكامل أو السجل الكامل من أي خادم غير الشاملة.
- `POST /api/translate` — ترجمة أكاديمية عند الطلب مع قفل الثوابت العلمية وذاكرة LRU.
- `POST /api/clean-ocr` — تنقيح نصوص OCR عند الطلب مع منع التخمين ووسم `[غير مقروء]`.
- `POST /api/ocr-page` — قراءة صور صفحات أرشيف الإنترنت عبر خادم OCR المحلي (`ocr-sidecar/`، بلا LLM/VLM).

## التشغيل المحلي

```bash
cp .env.example .env
# ضع DEEPSEEK_API_KEY (أو META_API_KEY مع LLM_PROVIDER=meta) داخل .env لتفعيل البحث الموثّق والترجمة الأكاديمية
npm start
```

افتح `http://127.0.0.1:3080` في متصفحك.

## متغيرات البيئة الأساسية

| المتغير | الافتراضي | الغرض |
| --- | --- | --- |
| `PORT` / `HOST` | `3080` / `127.0.0.1` | منفذ وواجهة الاستماع |
| `SHAMELA_MCP_URL` / `QURAN_MCP_URL` | الخوادم الرسمية | عناوين خوادم MCP للقراءة فقط |
| `TRUST_PROXY` / `TRUST_PROXY_HOPS` / `ALLOWED_ORIGINS` | `false` / `1` / فارغ | إعدادات النشر خلف Reverse Proxy (يستخرج عنوان العميل من أقصى يمين `X-Forwarded-For` بعد `TRUST_PROXY_HOPS` قفزة موثوقة) |
| `APP_ACCESS_TOKEN` | فارغ | رمز وصول اختياري (`Bearer` / `x-access-token`) |
| `DAILY_HYBRID_LIMIT` / `DAILY_TRANSLATE_LIMIT` | `200` / `300` | سقوف يومية لحماية الرصيد (`0` = بلا حد) |
| `LLM_PROVIDER` / `LLM_MODEL` / `DEEPSEEK_API_KEY` | `deepseek` / `deepseek-flash` | مزوّد البحث الهجين الافتراضي |
| `META_API_KEY` (أو `MODEL_API_KEY`) | فارغ | بديل Meta Muse Ember 1.1 عند ضبط `LLM_PROVIDER=meta` (`muse-ember-1.1` عبر `https://api.meta.ai/v1`) |
| `LLM_REASONING_EFFORT` | تلقائي (`low` للأدوات، `high` للصياغة مع DeepSeek وMeta) | تجاوز جهد التفكير للبحث |
| `TRANSLATION_PROVIDER` / `TRANSLATION_MODEL` / `TRANSLATION_BASE_URL` / `TRANSLATION_API_KEY` / `TRANSLATION_REASONING_EFFORT` | يرث من `LLM_*` (`none` مع DeepSeek، `minimal` مع Meta) | تخصيص نموذج مستقل للترجمة |
| `NVD_API_KEY` / `OPENFDA_API_KEY` / `NCBI_API_KEY` | فارغ | اختيارية لرفع حدود الاستعلام (`NCBI_API_KEY` يرفع حد `PMC efetch` لاحتياط النص الكامل) |
| `OPENALEX_API_KEY` / `CORE_API_KEY` | فارغ | اختيارية لتفعيل موصلَي النص الكامل الإضافيَّين واحتياطيات سلسلة DOI |
| `OCR_SIDECAR_URL` / `OCR_SIDECAR_TOKEN` | فارغ | اختياري لربط خادم OCR المحلي غير المعتمد على LLM/VLM (`ocr-sidecar/server.py`، مثال: `http://127.0.0.1:8787`) مع رمز Bearer اختياري لحماية `/health` و`/ocr` |

## ضمانات السلامة والخصوصية

- **للقراءة فقط:** جميع أدوات MCP وREST مقصورة على القراءة؛ بما في ذلك حظر أدوات الكتابة في `quran.ai/mcp`.
- **منع SSRF:** يقتصر باني الهياكل المخصّصة على السجل الداخلي المفحوص (`registry.mjs`)، وتُرفض أي معرّفات غير معروفة أو غير متاحة.
- **حماية الروابط وPrompt Injection:** تغليف نصوص الشاملة داخل `<shamela_source_data>` والمصادر الأخرى داخل `<external_source_data>` ونصوص الترجمة داخل `<translation_source_data>`، ورفض أي رابط يخالف `allowedCitationPatterns` أو غير HTTPS أو يبدأ بـ `javascript:` / `data:`.
- **حماية الأسرار والنطاق:** ربط افتراضي بـ `127.0.0.1`، `CSP` صارم بلا `'unsafe-inline'`، فحص `Origin` و`Sec-Fetch-Site`، `APP_ACCESS_TOKEN` بمقارنة زمنية ثابتة، و`sanitizeErrorText` لحجب المفاتيح في رسائل الخطأ.

## المساهمة والتواصل

- **للباحثين والطلبة والمطوّرين:** نرحّب باقتراح مصادر ومجلات عربية مفتوحة، وتوسيع معيار التقييم (`T1–T8`)، أو تطوير موصلات جديدة عبر [**دليل المساهمة (`CONTRIBUTING.md`)**](CONTRIBUTING.md) وقوالب [GitHub Issues](https://github.com/Hxhamad/Bait-AlHikamh/issues/new/choose).
- **للاستعراض التجاري أو الأغراض المؤسسية:** المشروع مخصّص أساسًا للتطوير والاستعمال الأكاديمي والبحثي؛ وفي حال الرغبة في استعراضه أو استخدامه لأغراض تجارية أو شراكات مشابهة، يُرجى التواصل مباشرةً مع [`@Hxhamad`](https://github.com/Hxhamad) لبحث الموضوع.

## الرخصة

[MIT](LICENSE) © 2026 Hxhamad
