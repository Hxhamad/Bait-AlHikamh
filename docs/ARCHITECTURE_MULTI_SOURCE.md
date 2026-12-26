# معمارية «بيت الحكمة» متعدّد المصادر (`ARCHITECTURE_MULTI_SOURCE.md`)

**التاريخ:** 2026-12-24
**الحالة:** معتمدة للتنفيذ (المرحلة الأولى — البحث والتحقّق الحي)

> **تحديث الحالة (2026-12-25):** تم دمج التخصصات الـ 21 سابقًا في **١٠ محاور بحثية موحّدة (ISCED-F)** مع توافق كامل لمعرّفات `isced-*` السابقة، وتحديث السجل إلى **٢٨ خادمًا موحّدًا** (`26` بلا مفتاح + `2` اختياريان: `openalex` و`core`) بحدّ أقصى **`MAX_ACTIVE_SERVERS = 5`** للخوادم النشطة في الطلب الواحد، مع إضافة خادم OCR المحلي غير المعتمد على LLM/VLM (`ocr-sidecar/` و`src/servers/ocr-sidecar.mjs`, `pipeline_version: "2"`). تبقى الأقسام أدناه مرجعًا تاريخيًا لبحث المرحلة الأولى وتدقيق الواجهات الحية.
**الهدف:** تحويل **«بيت الحكمة» (Bayt Al-Hikamh)** من قارئ ومحقّق مقتصر على المكتبة الشاملة إلى **وكيل بحث أكاديمي عربي موثّق** لطلبة الجامعات العربية عبر جميع التخصصات الـ 21 (ISCED-F)، مع حفظ الصفر اعتماديات، الصرامة الأمنية، التحقّق الحتمي من الإحالات، والهدوء البصري الثنائي (`#F4EFE3` / `#151412`).

---

## ١. أقصى عمق آمن لإعادة الهيكلة (Maximum Safe Refactoring Depth)

### الخادم (`server.mjs` → وحدات ES Modules نظيفة بلا اعتماديات)
تقسيم `server.mjs` (كان `1,682` سطرًا) إلى أربع طبقات واضحة من وحدات JavaScript الأصلية (`Node.js >= 20`، صفر حزم npm، صفر أدوات بناء):

```text
server.mjs                       # طبقة HTTP فقط، التوجيه، الترويسات الأمنية، CSRF، إعادة تصدير الدوال المرجعية
src/
├── core/
│   ├── config.mjs               # تحميل .env، إعدادات الخادم، LLM، الترجمة، وروابط الخوادم المحمية
│   ├── cache.mjs                # ذاكرة LRU محدودة، محدّد معدل طلبات لكل IP، والسقف اليومي
│   ├── http-utils.mjs           # المهلات الزمنية، إعادة المحاولة، sanitizeErrorText، قراءة JSON الآمنة وتنظيف XML/HTML
│   ├── arabic.mjs               # معالجة العربية الحتمية والردود الفورية للتحيات
│   ├── citations.mjs            # تحليل Markdown للعزو ومدقّق الروابط الصارم حسب القوائم البيضاء لكل خادم
│   ├── llm.mjs                  # محوّلات OpenAI-compatible (بما فيها DeepSeek وreasoning_effort) وGemini وAnthropic
│   └── translation.mjs          # ترجمة أكاديمية عند الطلب مع قفل الثوابت العلمية وذاكرة LRU مستقلة
├── domains/
│   └── isced.mjs                # التخصصات الـ 21 (ISCED-F) بعناوينها العربية الدقيقة والمرشّحات والتنبيهات
├── servers/
│   ├── shamela.mjs              # مستخرج كامل من server.mjs (100% توافق مع السلوك السابق و40 قسمًا)
│   ├── quran-mcp.mjs            # وسيط MCP للقراءة فقط (أربع أدوات قراءة فقط من quran.ai/mcp)
│   ├── academic-backbone.mjs    # Crossref, DOAJ, OpenAIRE v2, HAL, Open Library, Wikipedia, Wikisource, + OpenAlex/S2 الاختيارية
│   ├── stem-connectors.mjs      # arXiv, NIST NVD 2.0, OSTI.GOV, PubChem, GBIF, USGS
│   ├── health-connectors.mjs    # Europe PMC, PubMed E-utilities, ClinicalTrials.gov v2, WHO GHO, openFDA
│   ├── humanities-social.mjs    # ERIC, World Bank v3, The Met v1.1, Art Institute of Chicago, + CourtListener الاختيارية
│   └── registry.mjs             # السجل الموحّد (27 خادمًا)، حد الخوادم النشطة (5)، والتوجيه الموحّد search/open
└── agent/
    └── research-agent.mjs       # وكيل البحث الهجين متعدّد المصادر، التوازي والتدهور السلس، وحقن النظام الديناميكي
```

**لماذا هذا هو أقصى عمق آمن؟**
- كل ملف بين `~100` و`~400` سطر: سهل المراجعة والاختبار والصيانة دون تجزئة مفرطة (`over-engineering`).
- إعادة تصدير جميع الدوال الـ 12 الإلزامية من `AGENTS.md` من `server.mjs` تضمن التوافق الخلفي الكامل:
  `SHAMELA_CATEGORIES`, `DIACRITICS_RE`, `LEADING_STOP_WORDS`, `stripDiacriticsAndSyntax`, `normalizeArabicLoose`, `getSmallTalkReply`, `classifyAndPlanQuery`, `normalizeFindResponse`, `parseCitationMarkdown`, `verifyCitationsInText`, `callShamelaTool`, `parseMcpToolError` (+ `ALLOWED_MCP_TOOLS`, `sanitizeErrorText`).
- **الواجهة الأمامية (`public/app.js`):** تبقى وحدة ES واحدة نظيفة بلا bundler ولا تجزئة ملفات كثيرة حتى نحفظ بساطة `?v=` cache-buster الواحد وسرعة التحميل المباشر تحت CSP الصارم (`script-src 'self'`).

---

## ٢. نتائج الفحص الحي للواجهات (Live Endpoint Audit — 2026-12-24)

أُجري فحص شبكي مباشر لجميع الخوادم المرشّحة باستخدام `fetch` الأصلي من Node.js 22. فيما يلي النتائج الفعلية بالمللي ثانية وحالة كل خادم وسياسات المفاتيح والمخططات في ديسمبر 2026:

| Candidate | Live Result (Dec 2026) | Latency | Key Policy & Schema Notes | Wave 1 Decision |
| --- | --- | --- | --- | --- |
| `shamela` (`https://mcp.shamela.ws`) | **200 OK** (MCP JSON-RPC 2.0) | 574 ms | Free, read-only (`shamela_find`, `shamela_find_scoped`, `shamela_open`, `shamela_open_many`). | **Active (No Key, MCP)** |
| `quran_mcp` (`https://quran.ai/mcp`) | **200 OK** (MCP JSON-RPC 2.0) | 189–526 ms | Free remote Streamable HTTP MCP. **Has write tools (`ro:false`) — MUST strictly allowlist read-only tools only (`search_quran`, `fetch_quran`, `search_tafsir`, `fetch_tafsir`).** `search_quran` takes `{ query, surah?, translations? }` (do NOT pass `limit` — Pydantic rejects unknown args!). | **Active (No Key, MCP)** |
| `crossref` (`https://api.crossref.org/works`) | **200 OK** (JSON) | 3.5–4.4 s | No key; polite pool (10 req/s) via `User-Agent` + optional `CROSSREF_MAILTO`. Use `select=DOI,title,author,published,abstract,URL,container-title`. | **Active (No Key, REST)** |
| `doaj` (`https://doaj.org/api/search/articles/<q>`) | **200 OK** (JSON) | 364–421 ms | No key; open-access journals **including Arabic** (`التعليم` returned 14,629 hits!). | **Active (No Key, REST)** |
| `openaire` (`https://api.openaire.eu/graph/v2/researchProducts`) | **200 OK** (JSON) | 527 ms | Note: `/v1/` returns 405; **`/v2/researchProducts`** works cleanly, no key, huge scholarly coverage. | **Active (No Key, REST)** |
| `hal` (`https://api.archives-ouvertes.fr/search/`) | **200 OK** (JSON) | 233 ms | No key; French/international OA archive covering CS, Law, Humanities, Engineering, Social Sciences with full abstracts & `uri_s`. | **Active (No Key, REST)** |
| `openlibrary` (`https://openlibrary.org/search.json`) | **200 OK** (JSON) | 1.75 s | No key; books & heritage editions (`key: "/works/OL...W"`). | **Active (No Key, REST)** |
| `wikipedia` (`https://{ar,en}.wikipedia.org/w/api.php`) | **200 OK** (JSON) | 372–715 ms | No key; supports both Arabic & English encyclopedic search + plain-text extracts (`action=query&prop=extracts|info&inprop=url&explaintext=1`). | **Active (No Key, REST)** |
| `wikisource_ar` (`https://ar.wikisource.org/w/api.php`) | **200 OK** (JSON) | 301 ms | No key; Arabic primary texts & historical manuscripts (`المقدمة` returned 10,916 hits). | **Active (No Key, REST)** |
| `eric` (`https://api.ies.ed.gov/eric/`) | **200 OK** (JSON served as `text/plain`!) | 469 ms | No key; parse via `JSON.parse(await res.text())` because `Content-Type` is `text/plain`. Canonical URL `https://eric.ed.gov/?id=<ED/EJ...>`. | **Active (No Key, REST)** |
| `met_museum` (`https://collectionapi.metmuseum.org/public/collection/v1.1/search`) | **200 OK** (`v1` is **410 Gone** retired 2026-10-01!) | 199 ms | MUST use **`/v1.1/search?q=...&limit=...`** then `/v1/objects/<id>`. Canonical URL `https://www.metmuseum.org/art/collection/search/<id>`. | **Active (No Key, REST)** |
| `artic` (`https://api.artic.edu/api/v1/artworks/search`) | **200 OK** (JSON) | 106 ms | No key; Art Institute of Chicago collection API, very fast, rich art history records. | **Active (No Key, REST)** |
| `worldbank` (`https://search.worldbank.org/api/v3/wds` + `https://api.worldbank.org/v2/indicator`) | **200 OK** (`wds` serves JSON as `text/plain`) | 183–371 ms | No key; Documents & Reports v3 (e.g. `islamic finance` returned 2,331 reports with abstracts & URLs) + Indicators v2. Always normalize `http://documents.worldbank.org` → `https://documents.worldbank.org`. | **Active (No Key, REST)** |
| `arxiv` (`https://arxiv.org/api/query`) | **200 OK** (Atom XML; note `export.arxiv.org` hit 429/timeout!) | 248 ms | No key; use `https://arxiv.org/api/query`, cache aggressively, parse Atom XML cleanly with zero deps. Canonical URL `https://arxiv.org/abs/<id>`. | **Active (No Key, REST)** |
| `nvd` (`https://services.nvd.nist.gov/rest/json/cves/2.0`) | **200 OK** (JSON) | 505 ms | No key (5 req/30s); optional `NVD_API_KEY` header `apiKey` raises to 50/30s. Canonical URL `https://nvd.nist.gov/vuln/detail/<CVE-ID>`. | **Active (No Key, optional key, REST)** |
| `osti` (`https://www.osti.gov/api/v1/records`) | **200 OK** (JSON with `Accept: application/json`) | 558 ms | No key; MUST send `Accept: application/json` (defaults to XML otherwise). DOE energy, petroleum, physics, engineering. | **Active (No Key, REST)** |
| `pubchem` (`https://pubchem.ncbi.nlm.nih.gov/rest/pug/...`) | **200 OK** (JSON) | 730 ms | No key; compound properties (`MolecularFormula`, `MolecularWeight`, `IUPACName`, `ConnectivitySMILES`, `Title`) + description endpoint. | **Active (No Key, REST)** |
| `gbif` (`https://api.gbif.org/v1/species/search`) | **200 OK** (JSON) | 265 ms | No key; biodiversity & taxonomy records. Canonical URL `https://www.gbif.org/species/<key>`. | **Active (No Key, REST)** |
| `usgs` (`https://pubs.er.usgs.gov/pubs-services/publication/`) | **200 OK** (JSON) | 1.47 s | No key; USGS geoscience/hydrology/earth science publications. | **Active (No Key, REST)** |
| `pubmed` (`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/`) | **200 OK** (JSON + XML) | 630–822 ms | No key (3 req/s); optional `NCBI_API_KEY` (10 req/s). `esearch` + `esummary` + `efetch` XML abstract extraction. | **Active (No Key, optional key, REST)** |
| `europepmc` (`https://www.ebi.ac.uk/europepmc/webservices/rest/search`) | **200 OK** (JSON + OA `fullTextXML`) | 523–656 ms | No key (10 req/s); `resultType=core` includes full abstracts + `pmcid` for OA `/{pmcid}/fullTextXML` in `open()`. | **Active (No Key, REST)** |
| `clinicaltrials` (`https://clinicaltrials.gov/api/v2/studies`) | **200 OK** (JSON) | 385 ms | No key; full study protocol (`identificationModule`, `statusModule`, `descriptionModule`, `designModule`, `eligibilityModule`). | **Active (No Key, REST)** |
| `who_gho` (`https://ghoapi.azureedge.net/api/Indicator`) | **200 OK** (OData JSON) | 438 ms | No key; WHO Global Health Observatory indicators + observation values (`/<IndicatorCode>?$top=10`). | **Active (No Key, REST)** |
| `openfda` (`https://api.fda.gov/drug/label.json` & `/food/enforcement.json`) | **200 OK** (JSON) | 1.19 s | No key (240 req/min); optional `OPENFDA_API_KEY`. Drug labeling + food safety recalls. | **Active (No Key, optional key, REST)** |
| `openalex` (`https://api.openalex.org/works`) | **429 Rate limit exceeded** without key (Feb 2026 pricing policy) | 133 ms | Free account gives `$1/day` API key (~1,000 searches/day). Unauthenticated IP pool exhausts immediately. | **Optional-Key (`OPENALEX_API_KEY`, gracefully disabled when absent)** |
| `semantic_scholar` (`https://api.semanticscholar.org/graph/v1/paper/search`) | **429 Too Many Requests** without key | 502 ms | Shared unauthenticated pool throttled; free key gives 1 req/s via `x-api-key`. | **Optional-Key (`SEMANTIC_SCHOLAR_API_KEY`, gracefully disabled when absent)** |
| `courtlistener` (`https://www.courtlistener.com/api/rest/v4/search/`) | **401 Auth required** | 553 ms | Free account token via `Authorization: Token <key>`. | **Optional-Key (`COURTLISTENER_API_KEY`, gracefully disabled when absent)** |
| `dblp` | **202 Anubis PoW Bot Challenge** | 227 ms | Blocked by anti-bot Proof-of-Work challenge — MUST NOT bypass; replaced by `arxiv` + `hal` + `openaire` + `nvd`. | **Documented Exclusion** |
| `loc` (Library of Congress) | **403 Cloudflare Challenge** | 124 ms | Blocked by bot check; replaced by `met_museum` v1.1, `artic`, `openlibrary`, `wikisource_ar`. | **Documented Exclusion** |
| `faostat` | **401 Missing Authorization Header** | 295 ms | No longer anonymous; Agriculture (`08`) uses `europepmc` + `gbif` + `doaj` + `openfda`. | **Documented Exclusion** |
| `patentsview` | **DNS ENOTFOUND** (`search.patentsview.org`) | 105 ms | Endpoint retired/unreachable; Law/IP (`04`) uses `doaj` + `crossref` + `hal` + `worldbank` + optional `courtlistener`. | **Documented Exclusion** |
| `smithsonian` | **403 API_KEY_MISSING** | 631 ms | Requires api.data.gov key; replaced by `met_museum` v1.1 + `artic`. | **Documented Exclusion** |
| `oecd_sdmx` | **404** on generic dataflow stub | 327 ms | Complex SDMX-specific dataflow IDs; replaced by `worldbank` + `who_gho`. | **Documented Exclusion** |

### النص الكامل مقابل الملخصات (Full Text vs Abstract)
- **نص كامل مفتوح (Full Text / Page):** `shamela` (متن وحاشية صفحة بصفحة)، `quran_mcp` (النص القرآني والتفسير)، `europepmc` (عند توفر `pmcid` للوصول المفتوح عبر `/{pmcid}/fullTextXML`)، `wikipedia` (`explaintext=1`)، `wikisource_ar`، `clinicaltrials` (بروتوكول الدراسة الكامل).
- **ملخصات/بيانات وصفية كاملة (Metadata / Abstracts):** `crossref`، `doaj`، `openaire`، `hal`، `pubmed` (`efetch` XML)، `arxiv`، `eric`، `worldbank`، `osti`، `usgs`، `nvd`، `pubchem`، `gbif`، `who_gho`، `openfda`، `openlibrary`، `met_museum`، `artic`.

### إستراتيجية البحث العابر للغات (Arabic → English Query Expansion)
عندما يطرح الطالب سؤاله بالعربية وتكون هناك خوادم أجنبية الفهرسة (`pubmed`, `europepmc`, `arxiv`, `nvd`, `crossref`, `eric`, `osti`, `pubchem`, `gbif`, `worldbank`, ...):
- يتولى وكيل LLM (مع `academic_search`) صياغة مصطلحات البحث الأكاديمية الإنجليزية الدقيقة للمصادر الإنجليزية، بينما يُرسل الاستعلام العربي الأصيل للخوادم العربية (`shamela`, `quran_mcp`, `wikisource_ar`, `wikipedia` بـ `lang: 'ar'`, و`doaj` للمجلات العربية).
- في محوّلي `gemini` و`anthropic` ذوَي الجولة الواحدة، تُنفَّذ خطوة بحث متوازية موحّدة مع تضمين تلميح لغوي عربي/إنجليزي عند الحاجة.
- تُحفظ جميع العناوين والنصوص الأجنبية **حرفيًا دون تحريف** في `originalTitle` و`originalText` و`lang`، وتُترجم عند الطلب عبر `POST /api/translate` مع قفل الأرقام والمعادلات والمصطلحات والمعرّفات.

---

## ٣. ميزانية التوكن، عدد الأدوات، وزمن الاستجابة

### لماذا سقف `MAX_ACTIVE_SERVERS = 5` وأدوات وصفية موحّدة؟
1. **تقليل عدد تعريفات الأدوات:** بدل حقن 27 مخطط أداة (Tool Schema) تشتّت نموذج `deepseek-flash` وتستهلك آلاف التوكنات في كل خطوة:
   - `shamela`: تعرض أدوات القراءة الأربع الرسمية (`shamela_find`, `shamela_find_scoped`, `shamela_open`, `shamela_open_many`) فقط عند تفعيلها.
   - `quran_mcp`: تعرض أداتَي قراءة فقط (`quran_search`, `quran_tafsir`) فقط عند تفعيلها.
   - جميع خوادم REST الـ 25: تتوحد خلف أداتين فقط: **`academic_search`** (بـ `enum` ديناميكي محصور في الخوادم النشطة فقط!) و**`academic_open`**.
   - النتيجة: `2` إلى `8` أدوات فقط في كل طلب، ما يحافظ على دقة اختيار الأداة لدى `deepseek-flash`.
2. **ميزانية التوكن (لكل استعلام):**
   - `academic_search`: حد أقصى `5` نتائج × مقتطف حتى `550` حرفًا ≈ `700–1,000` توكن.
   - `academic_open`: حد أقصى `4,500` حرفًا ≈ `1,100` توكن.
   - `3–4` استدعاءات بحث متوازية ≈ `3,500–4,500` توكن إدخال كحد أقصى في الجولة الواحدة (منخفض وسريع ومناسب لمهلة `deepseek-flash`).
3. **زمن الاستجابة والتدهور السلس:**
   - تنفيذ جميع استدعاءات الأدوات في الجولة الواحدة بالتوازي عبر `Promise.all` (فزمن الجولة ≈ زمن أبطأ خادم لا مجموعها).
   - مهلة زمنية مستقلة لكل موصل (`12s`) مع ذاكرة LRU داخلية (`300` مدخل، TTL بين `2` و`10` دقائق).
   - أي خطأ من خادم واحد (`429`, `500`, `timeout`) يُحتوى كـ `{ ok: false, error }` في `toolTrail` ولا يُسقط بقية الخوادم النشطة.

---

## ٤. التقييم الصريح للمخاطر والأمان والفجوات المعرفية

### الفجوات المعرفية (بصراحة تامة)
1. **المجلات الجامعية العربية المدفوعة:** قواعد مثل *دار المنظومة* و*المنهل* و*معامل التأثير العربي (AIF)* مغلقة تجاريًا ولا تتيح API عامًا مفتوحًا. تغطي `DOAJ` جزءًا من المجلات العربية ذات الوصول المفتوح، ويغطي `الشاملة` و`ويكي مصدر` التراث العربي الكلاسيكي.
2. **الأنظمة والتشريعات العربية والسعودية:** بوابات مثل هيئة الخبراء بمجلس الوزراء (`boe.gov.sa`) وجريدة أم القرى لا توفر واجهة REST مفتوحة للبحث البرمجي؛ لذلك يُصرّح تخصص القانون (`04`) بهذه الفجوة صراحةً داخل `coverageNoteAr` وتعليمات النظام.
3. **المحتوى المحمي بجدار دفع (Paywall):** تُرجع `Crossref` و`PubMed` البيانات الوصفية والملخصات فقط؛ بينما تتيح `Europe PMC` و`arXiv` و`HAL` و`DOAJ` الوصول المفتوح عند توفره، مع إلزام الوكيل بالامتناع الصريح عن الادعاء بما لم يُقرأ.
4. **الخوادم الاختيارية ذات المفاتيح:** `OpenAlex` (مفتاح مجاني `$1/يوم`)، `Semantic Scholar`، و`CourtListener` تبقى معطّلة بلطف عند غياب مفاتيحها في `.env` ولا تُسبب أي فشل في التشغيل.
5. **الموصلات المحجوبة بـ Anti-Bot أو المتوقفة:** لم يتم التحايل على تحدي PoW في `DBLP` أو Cloudflare في `LoC` التزامًا بالضوابط الأمنية والأخلاقية؛ واستُبدلت ببدائل مفتوحة ومستقرة.

### الضمانات الأمنية ومقاومة SSRF وحقن الأوامر
- **للقراءة فقط (Read-Only):** قصر جميع أدوات MCP وREST على عمليات القراءة والاستعلام فقط. خصوصًا `quran.ai/mcp` الذي يضم أدوات كتابة (`ro: false`) — تُمنع جميعها عبر قائمة بيضاء صارمة (`ALLOWED_QURAN_MCP_TOOLS`).
- **القوائم البيضاء للروابط لكل خادم:** التحقّق من كل رابط عائد من الأدوات أو الوارد في إجابة الذكاء عبر `allowedCitationPatterns` الخاصة بالخادم نفسه + مجموعة `verifiedUrls` المسترجعة فعليًا، سواء على الخادم أو في المتصفح (`public/app.js`). رفض فوري لـ `javascript:` و`data:` والروابط غير `https:` (باستثناء نمط الشاملة القديم المتوافق خلفيًا) وأي نطاق غير معتمد.
- **عزل البيانات غير الموثوقة:** تغليف مخرجات الشاملة داخل `<shamela_source_data>` ومخرجات جميع الخوادم الأخرى داخل `<external_source_data server="...">`، وترجمة النصوص داخل `<translation_source_data>`.
- **منع SSRF في المرحلة الأولى (Wave 1):** يقتصر **هيكل الخوادم المخصّص (Custom Server Stack)** على السجل الداخلي المفحوص (`registry.mjs`)، فلا يستطيع المستخدم تمرير عنوان URL خارجي عشوائي للخادم.
- **مواصفات SSRF للمرحلة الثانية (Wave 2 — إذا أُضيفت روابط MCP خارجية مخصّصة لاحقًا):**
  1. إلزام `https://` فقط ورفض المنافذ غير القياسية (`443`).
  2. تحليل DNS (`dns.lookup(..., { all: true })`) قبل كل اتصال، وحظر loopback (`127.0.0.0/8`, `::1`)، الشبكات الخاصة RFC 1918 (`10/8`, `172.16/12`, `192.168/16`)، link-local/metadata (`169.254.0.0/16`, `fe80::/10`)، وULA (`fc00::/7`)، وتعطيل إعادة التوجيه التلقائي (`redirect: 'manual'`).
  3. إلزام قائمة أدوات للقراءة فقط (`readOnlyHint === true` مع موافقة يدوية صريحة) ومهلة اتصال قصيرة وحجم استجابة محدود.

---

## ٥. تحديث مصادر نصوص الكتب والمقررات المفتوحة (2026-12-25)

أُجري فحص شبكي حيّ إضافي لمصادر الكتب والمقررات المفتوحة التي توفّر **نصوصًا كاملة فعلية** (لا مجرد بيانات وصفية) ضمن قيود المشروع (صفر اعتماديات، قراءة فقط، حماية SSRF، بلا مفاتيح):

- **الموصّلات المفعّلة (7 بلا مفاتيح، ليصل السجل إلى 28 خادمًا / 24 تدعم `supportsOpen: true`):**
  - `gutenberg` (`src/servers/book-connectors.mjs`): OPDS Atom XML مع تصفية مداخل الفئات (`authors`/`subjects`/`bookshelves`) وجلب `pg{id}.txt` مع إزالة الترويسة/التذييل وانتقاء الفصول الأقرب للاستعلام.
  - `turath` (`src/servers/book-connectors.mjs`): واجهة `api.turath.io` v3 (`search` + `page`) كمساند/احتياط سريع لـ `shamela` بصيغة JSON. *(ملاحظة: واجهة عامة غير موثّقة وتتداخل تغطيتها كثيرًا مع الشاملة.)*
  - `internet_archive` (`src/servers/book-connectors.mjs`): `advancedsearch.php` + `metadata` + بحث داخلي `inside.php` عند توفر `hOCR`/`Abbyy` ثم احتياط `_djvu.txt` بسقف `1.2MB` وقائمة بيضاء للنطاقات `*.us.archive.org` و`*.ca.archive.org`. *(ملاحظة: نصوص OCR العربية قد تحتوي أخطاء مطبعية طفيفة.)*
  - `libretexts` (`src/servers/textbook-connectors.mjs`): `commons.libretexts.org/api/v1/commons/catalog` + `toc` + جلب فصول `<section class="mt-content-container">` (تجنّب `@api/deki/site/search` الذي يعيد `403`).
  - `openstax` (`src/servers/textbook-connectors.mjs`): `apps/cms/api/v2/pages/?type=books.Book` (130 كتابًا محكّمًا، كاش 60 دقيقة) + فهرس `window.__PRELOADED_STATE__.content.book.tree` + استخراج `<main>` مع حذف `<annotation>` لمنع تكرار رموز MathML.
  - `wikisource_en` و`wikibooks` (`ar`/`en`) (`src/servers/academic-backbone.mjs`) + إضافة احتياط `action=parse&prop=text` داخل `createWikimediaConnector` (يعالج أيضًا الصفحات المضمّنة التي تعود بـ `extract: ""` في `wikisource_ar`).
- **ترقية OpenAlex الاختياري:** دعم `filters.openalexTypes` (مثل `book|book-chapter`) مع إرجاع `workType` وعودة تلقائية بلا مرشّح عند خلو النتائج.
- **مستبعدات الفحص الحي (بسبب الحجب أو المصادقة أو عدم إتاحة النص الكامل):**
  - `NCBI Bookshelf` (`db=books`): `efetch` لا يوفّر نص XML كاملًا، وصفحة الويب محمية بـ Google reCAPTCHA.
  - `Hindawi` (`hindawi.org`), `Gallica BnF` (`gallica.bnf.fr/SRU`), `Pressbooks` (`opentextbc.ca`): تحدّي Cloudflare (`403 Just a moment...`).
  - `Dorar.net` (`dorar_api.json`): `403` محجوب.
  - `DOAB` / `OAPEN`: `/rest/search` يعيد `403` و`/server/api/...` يعيد `404`.
  - `Standard Ebooks OPDS`: `401` يتطلب اشتراكًا.
  - `Gutendex`, `ArchiveLab`, `Scaife Perseus`: انتهاء مهلة (> 9 ثوانٍ) في الفحص الحي.
- **مجموعات نصية عربية للتحميل المجمّع مستقبلًا (Offline فقط — غير مدمجة لعدم وجود REST API حي بلا مفاتيح):**
  - **OpenITI** (`github.com/OpenITI/RELEASE`): نصوص تراثية عربية ما قبل حديثة بصيغة نص صريح نظيف.
  - **Hindawi Arabic E-Book Corpus** (`researchdata.se`): ~1,745 كتابًا عربيًا حديثًا بصيغة نص صريح.
