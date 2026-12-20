# الخزانة الهادئة — Shamela Quiet Reader

وكيل ذكاء اصطناعي هادئ ومحرك بحث قرائي يعمل **للقراءة فقط** داخل **المكتبة الشاملة** عبر الخادم الرسمي المجاني [`mcp.shamela.ws`](https://mcp.shamela.ws) من خلال وسيط رقيق (Same-Origin Proxy)، بواجهة عربية هادئة خالية من الاعتماديات الخارجية (`Node.js >= 20` + HTML/CSS/ES Modules).

> **English summary:** A zero-dependency, read-only Arabic research & quiet reading web app connected to the official Al-Maktaba Al-Shamela MCP server (`https://mcp.shamela.ws`). Offers two modes: pure extractive verbatim search (no API key required) and a provider-agnostic hybrid LLM mode (defaulting to DeepSeek) with deterministic citation verification, strict CSP, and Same-Origin CSRF protection.

## المزايا والوضعان

1. **«محقق صافي» (Extractive)** — يعمل فورًا **بلا مفتاح API**:
   - طبقة قرار حتمية عربية تصنّف المطلب والعمق وتختار المتن أو الحاشية.
   - يعرض نصوص المصادر المفتوحة بحرفها مع إبراز الكلمات وتجاوز التشكيل، ودون أي توليد نثري.
   - دعم تصفية ٤٠ قسمًا رسميًا، والمؤلف والكتاب، وتصفح المزيد عبر `next_cursor`.
2. **«هجين بالذكاء» (Hybrid)** — اختياري عند ضبط مفتاح API على الخادم فقط:
   - يدعم `deepseek` (الافتراضي: `deepseek-flash` / `DeepSeek-V4.1-Flash-1214`) وكذلك `openai` و`gemini` و`anthropic` وأي مزوّد متوافق مع OpenAI عبر HTTPS.
   - يتضمن مدقّق عزو حتميًا يطابق كل رابط `shamela.ws/book/<id>/<page>` مع سجلات الأدوات الفعلية ويميّز الروابط غير المطابقة بصريًا.
   - بث مباشر هادئ لخطوات الأدوات (`NDJSON`) مع أثر أدوات قابل للطي.
3. **مقعد القراءة الجانبي**:
   - فصل تام بين **متن المصنّف** و**حاشية المحقق** مع تنقّل بين الصفحات ونسخ العزو العربي أو بصيغة Markdown.
   - وضع القراءة الهادئة (Zen)، والسمة النهارية (ورق دافئ) والمسائية (ضوء شموع)، وتكبير/تصغير خط القراءة (`Amiri` + `IBM Plex Sans Arabic`).

## التشغيل المحلي

```bash
cp .env.example .env
# (اختياري) ضع DEEPSEEK_API_KEY داخل .env لتفعيل الوضع الهجين
npm start
```

افتح `http://127.0.0.1:3080` في متصفحك.

> **تنبيه أمني هام:** لا ترفع ملف `.env` ولا تضع أي مفتاح API (`sk-...`) في المستودع أو داخل كود الواجهة الأمامية. ملف `.gitignore` يستبعد `.env` و`.env.*` تلقائيًا مع الإبقاء على `.env.example` فقط.

## متغيرات البيئة

| المتغير | الافتراضي | الغرض |
| --- | --- | --- |
| `PORT` | `3080` | منفذ الاستماع |
| `HOST` | `127.0.0.1` | واجهة الربط (محلي افتراضيًا للأمان) |
| `SHAMELA_MCP_URL` | `https://mcp.shamela.ws` | عنوان خادم المكتبة الشاملة الرسمي |
| `TRUST_PROXY` | `false` | فعّله إلى `true` فقط خلف Reverse Proxy موثوق لتقرأ ترويسة `X-Forwarded-For` |
| `ALLOWED_ORIGINS` | فارغ | نطاقات إضافية مسموحة لطلبات `POST` (مفصولة بفاصلة) |
| `APP_ACCESS_TOKEN` | فارغ | رمز وصول اختياري (`Bearer` / `x-access-token`) لحماية الخادم عند الاستضافة العامة |
| `DAILY_HYBRID_LIMIT` | `200` | سقف يومي لعدد طلبات الوضع الهجين لحماية رصيد المفتاح (`0` = بلا حد) |
| `LLM_PROVIDER` | `deepseek` | مزوّد النموذج: `deepseek` \| `openai` \| `gemini` \| `anthropic` \| `compatible` |
| `DEEPSEEK_API_KEY` | فارغ | مفتاح API على الخادم فقط (أو `LLM_API_KEY`) |
| `LLM_MODEL` | `deepseek-flash` | معرّف النموذج المطلوب |
| `LLM_BASE_URL` | `https://api.deepseek.com` | يجب أن يستخدم `https://` (أو `localhost` للتشغيل المحلي) |

## ضمانات السلامة والخصوصية

### للمستعملين
- **للقراءة فقط:** الوسيط يحصر الاستدعاءات في ٤ أدوات قراءة فقط (`shamela_find`, `shamela_find_scoped`, `shamela_open`, `shamela_open_many`).
- **خصوصية الجلسات:** لا يُحفظ سجل المحادثات على الخادم؛ يُخزَّن محليًا في متصفح المستخدم (`localStorage`) مع زر **«مسح السجل المحلي»**.
- **حماية من حقن الشيفرات والروابط:** ترميز XSS كامل، سياسة أمان محتوى صارمة (`CSP`) بلا `'unsafe-inline'` للسكربتات أو الأنماط، وفحص صارم لجميع الروابط لتنحصر في `https://shamela.ws/book/<id>/<page>`.
- **أمان التوثيق:** التحقق الآلي من كل عزو، وتمييز أي رابط غير مطابق لسجل الأدوات، وتحذير صريح بأن أدوات الشاملة للبحث والتوثيق لا للفتوى.

### لصاحب الخادم
- **عزل المفاتيح:** مفاتيح API تبقى في الخادم فقط ولا تُرسل إلى المتصفح، مع إخفاء أي قيم حساسة (`sk-...`) في رسائل الخطأ.
- **حماية الرصيد والنطاق:** فحص `Origin` و`Sec-Fetch-Site` لمنع CSRF وسرقة الحصة من مواقع أخرى، حدود معدل طلبات (Rate Limits) أشد للوضع الهجين (`10/دقيقة`)، وسقف يومي `DAILY_HYBRID_LIMIT`.
- **حماية المسارات والطلبات:** ربط افتراضي بـ `127.0.0.1`، منع قراءة الملفات المخفية (`.env`، `.git`) ومسارات Traversal/Symlink، فحص `jsonrpc === '2.0'`، ومهلات زمنية (`timeout`) للطلبات الخارجية والخادم.
- **تخفيف Prompt Injection:** تغليف النصوص المسترجعة داخل `<shamela_source_data>` مع تعليمات نظام صريحة باعتبارها بيانات مصدرية غير موثوقة لا أوامر.

> **قبل النشر العام على الإنترنت:** عند تفعيل مفتاح API مدفوع للعموم، ضع التطبيق خلف Reverse Proxy يدعم HTTPS والمصادقة (أو فعّل `APP_ACCESS_TOKEN` مع تمرير الترويسة عبر البروكسي لأن الواجهة الافتراضية لا تخزّن رمز الوصول في المتصفح)، وفعّل `TRUST_PROXY=true` وحدّد `ALLOWED_ORIGINS`، واحرص على وضع سقف إنفاق (Spending Limit) لدى مزوّد LLM.

## إسناد وشكر

- تعتمد الأداة على الخادم الرسمي المجاني **للمكتبة الشاملة** ([`mcp.shamela.ws`](https://mcp.shamela.ws) — [`shamela.ws`](https://shamela.ws))؛ يُرجى احترام شروط الاستخدام وتجنّب الاستعلامات الكثيفة.

## الرخصة

[MIT](LICENSE) © 2026 Hxhamad
