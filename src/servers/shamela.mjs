import { createLruCache } from '../core/cache.mjs';
import { getServerConfig } from '../core/config.mjs';
import {
  normalizeUpstreamError,
  readResponseTextWithLimit,
  waitForUpstreamRetry,
  withUpstreamTimeout,
} from '../core/http-utils.mjs';
import { normalizeArabicLoose, stripDiacriticsAndSyntax, LEADING_STOP_WORDS } from '../core/arabic.mjs';
import { parseCitationMarkdown, SHAMELA_URL_RE } from '../core/citations.mjs';

export const ALLOWED_MCP_TOOLS = new Set([
  'shamela_find',
  'shamela_find_scoped',
  'shamela_open',
  'shamela_open_many',
]);

// Official Shamela MCP categories (verified directly from mcp.shamela.ws schema v8.1.0)
export const SHAMELA_CATEGORIES = [
  { id: 1, name: 'العقيدة', hints: ['عقيدة', 'توحيد', 'إيمان', 'أسماء وصفات', 'القدر', 'الولاء والبراء', 'أصول الدين', 'علم الكلام', 'المتكلمون'] },
  { id: 2, name: 'الفرق والردود', hints: ['معتزلة', 'خوارج', 'جهمية', 'أشاعرة', 'ماتريدية', 'مرجئة', 'فرق', 'رد على', 'فلسفة', 'كلام'] },
  { id: 3, name: 'التفسير', hints: ['تفسير', 'آية', 'سورة', 'قوله تعالى', 'معنى الآية', 'المفسرون', 'تأويل'] },
  { id: 4, name: 'علوم القرآن وأصول التفسير', hints: ['علوم القرآن', 'مكي', 'مدني', 'ناسخ ومنسوخ', 'أسباب النزول', 'أصول التفسير', 'محكم', 'متشابه'] },
  { id: 5, name: 'التجويد والقراءات', hints: ['تجويد', 'قراءات', 'إدغام', 'إظهار', 'مخارج', 'قراءة نافع', 'حفص', 'ورش'] },
  { id: 6, name: 'كتب السنة', hints: ['صحيح البخاري', 'صحيح مسلم', 'السنن', 'مسند', 'حديث', 'عن النبي', 'رسول الله', 'روى'] },
  { id: 7, name: 'شروح الحديث', hints: ['شرح حديث', 'فتح الباري', 'شرح مسلم', 'تحفة الأحوذي', 'عون المعبود'] },
  { id: 8, name: 'التخريج والأطراف', hints: ['تخريج', 'أخرجه', 'طرق الحديث', 'الأطراف', 'مشهور على الألسنة'] },
  { id: 9, name: 'العلل والسؤلات الحديثية', hints: ['علل الحديث', 'العلل', 'الدارقطني', 'سؤالات', 'السؤالات', 'علة'] },
  { id: 10, name: 'علوم الحديث', hints: ['مصطلح الحديث', 'إسناد', 'صحيح', 'ضعيف', 'موضوع', 'مرسل', 'منقطع', 'جرح وتعديل', 'تدليس', 'متواتر', 'آحاد'] },
  { id: 11, name: 'أصول الفقه', hints: ['أصول الفقه', 'مطلق', 'مقيد', 'عام وخاص', 'إجماع', 'قياس', 'استحسان', 'سد الذرائع', 'مصالح مرسلة', 'مفهوم المخالفة', 'دلالة'] },
  { id: 12, name: 'علوم الفقه والقواعد الفقهية', hints: ['قاعدة فقهية', 'قواعد فقهية', 'أشباه ونظائر', 'الضرورات', 'المشقة تجلب', 'الضرر يزال', 'مقاصد الشريعة', 'اليقين لا يزول'] },
  { id: 13, name: 'المنطق', hints: ['منطق', 'قياس منطقي', 'حد ورسم', 'تصور وتصديق', 'فلسفة'] },
  { id: 14, name: 'الفقه الحنفي', hints: ['حنفي', 'الحنفية', 'أبو حنيفة', 'المبسوط', 'حاشية ابن عابدين', 'القدوري', 'بدائع الصنائع'] },
  { id: 15, name: 'الفقه المالكي', hints: ['مالكي', 'المالكية', 'مالك', 'المدونة', 'مختصر خليل', 'الذخيرة', 'القرافي'] },
  { id: 16, name: 'الفقه الشافعي', hints: ['شافعي', 'الشافعية', 'الشافعي', 'الأم', 'المجموع', 'منهاج الطالبين', 'الروضة'] },
  { id: 17, name: 'الفقه الحنبلي', hints: ['حنبلي', 'الحنابلة', 'أحمد بن حنبل', 'المغني', 'الإنصاف', 'كشاف القناع', 'الروض المربع'] },
  { id: 18, name: 'الفقه العام', hints: ['فقه', 'الوضوء', 'الصلاة', 'الزكاة', 'الصيام', 'الحج', 'البيع', 'النكاح', 'الطلاق', 'الوقف', 'الربا', 'السلم', 'مذهب', 'المذاهب'] },
  { id: 19, name: 'مسائل فقهية', hints: ['نوازل', 'مسألة فقهية', 'حكم الشرعي', 'الحكم الشرعي'] },
  { id: 20, name: 'السياسة الشرعية والقضاء', hints: ['سياسة شرعية', 'قضاء', 'شهادة', 'ولاية', 'حسبة', 'إمامة', 'صلح'] },
  { id: 21, name: 'الفرائض والوصايا', hints: ['فرائض', 'ميراث', 'مواريث', 'وصية', 'عول', 'تعصيب', 'حجب'] },
  { id: 22, name: 'الفتاوى', hints: ['فتوى', 'فتاوى', 'مجموع الفتاوى', 'سئل عن'] },
  { id: 23, name: 'الرقائق والآداب والأذكار', hints: ['رقائق', 'زهد', 'أذكار', 'دعاء', 'أدب', 'أخلاق', 'توبة', 'صبر', 'شكر', 'إخلاص', 'ورع', 'خشوع'] },
  { id: 24, name: 'السيرة النبوية', hints: ['سيرة', 'غزوة', 'بدر', 'أحد', 'هجرة', 'حجة الوداع', 'الشمائل'] },
  { id: 25, name: 'التاريخ', hints: ['تاريخ', 'خلافة', 'دولة', 'فتح', 'أحداث سنة', 'البداية والنهاية', 'الطبري'] },
  { id: 26, name: 'التراجم والطبقات', hints: ['ترجمة', 'سير أعلام', 'طبقات', 'ولد سنة', 'توفي سنة', 'تهذيب التهذيب', 'الوفيات'] },
  { id: 27, name: 'الأنساب', hints: ['نسب', 'أنساب', 'قبيلة', 'بطن', 'سلسلة نسب', 'بنو'] },
  { id: 28, name: 'البلدان والرحلات', hints: ['بلدان', 'رحلة', 'معجم البلدان', 'جغرافيا', 'مدينة'] },
  { id: 29, name: 'كتب اللغة', hints: ['فقه اللغة', 'أصل كلمة', 'دلالة لفظ', 'مرادف', 'مترادف'] },
  { id: 30, name: 'الغريب والمعاجم', hints: ['معجم', 'لسان العرب', 'تاج العروس', 'القاموس المحيط', 'الصحاح', 'غريب', 'مقاييس اللغة', 'معنى كلمة'] },
  { id: 31, name: 'النحو والصرف', hints: ['نحو', 'صرف', 'إعراب', 'فاعل', 'مفعول', 'مبتدأ', 'خبر', 'جواب الشرط', 'الفاء', 'اللام', 'كان وأخواتها', 'إن وأخواتها', 'ممنوع من الصرف', 'مشتق', 'مصدر'] },
  { id: 32, name: 'الأدب', hints: ['أدب', 'نثر', 'رسالة', 'مقامة', 'جاحظ', 'الأمالي', 'الكامل'] },
  { id: 33, name: 'العروض والقوافي', hints: ['عروض', 'قافية', 'بحر الطويل', 'تفعيلة', 'وزن الشعر'] },
  { id: 34, name: 'الشعر ودواوينه', hints: ['شعر', 'ديوان', 'قصيدة', 'بيت شعر', 'قائل البيت', 'الشاعر'] },
  { id: 35, name: 'البلاغة', hints: ['بلاغة', 'استعارة', 'كناية', 'تشبيه', 'مجاز', 'إيجاز', 'إطناب', 'بديع', 'معاني', 'بيان', 'جناس', 'طباق'] },
  { id: 36, name: 'الجوامع', hints: ['جوامع', 'موسوعة'] },
  { id: 37, name: 'فهارس الكتب والأدلة', hints: ['فهرس', 'فهارس', 'مؤلفات', 'ببليوجرافيا', 'كشف الظنون'] },
  { id: 38, name: 'الطب', hints: ['طب', 'دواء', 'تداوي', 'علاج'] },
  { id: 39, name: 'كتب عامة', hints: [] },
  { id: 40, name: 'علوم أخرى', hints: [] },
];

export const shamelaCache = createLruCache(200);
let cachedServerInfo = null;
let rpcIdCounter = 10;

function getShamelaUrl() {
  return getServerConfig().SHAMELA_MCP_URL;
}

const MAX_SHAMELA_RESPONSE_BYTES = 2_000_000;

function parseSseJsonRpc(raw, expectedId) {
  const dataLines = String(raw || '')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter((line) => line && line !== '[DONE]');
  let fallback = null;
  for (let i = dataLines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(dataLines[i]);
      if (!parsed || typeof parsed !== 'object') continue;
      if (expectedId !== undefined && parsed.id === expectedId) return parsed;
      if (!fallback && ('result' in parsed || 'error' in parsed)) fallback = parsed;
    } catch {
      // Skip heartbeat or non-JSON SSE events
    }
  }
  if (fallback) return fallback;
  throw Object.assign(new Error('استجابة بثّ فارغة أو غير صالحة من خادم الشاملة.'), { status: 502 });
}

export async function callShamelaMcpRaw(payload, { retryOnce = true, timeoutMs = 25_000, signal } = {}) {
  if (payload?.method === 'tools/call') {
    const toolName = payload?.params?.name;
    if (!ALLOWED_MCP_TOOLS.has(toolName)) {
      throw Object.assign(new Error(`الأداة غير مسموحة في وضع القراءة فقط: ${toolName}`), { status: 403 });
    }
  }
  const url = getShamelaUrl();
  try {
    return await withUpstreamTimeout(signal, timeoutMs, async (requestSignal) => {
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream',
          'User-Agent': 'BaitAlHikamh/0.3 (read-only research proxy)',
        },
        body: JSON.stringify(payload),
        signal: requestSignal,
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        throw Object.assign(new Error('رُفضت إعادة التوجيه من خادم الشاملة.'), { status: 403, code: 'DISALLOWED_REDIRECT' });
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        const err = new Error(`تعذّر الاتصال بخادم الشاملة (${res.status})`);
        err.status = res.status;
        if (res.status === 429 || res.status >= 500) {
          const retrySec = Number(res.headers.get('retry-after')) || 1;
          err.retryAfterMs = Math.min(Math.max(0, retrySec), 3) * 1000;
        }
        throw err;
      }

      const { text } = await readResponseTextWithLimit(res, MAX_SHAMELA_RESPONSE_BYTES, { truncate: false });
      if (res.headers.get('content-type')?.includes('text/event-stream')) {
        return parseSseJsonRpc(text, payload?.id);
      }
      return JSON.parse(text);
    });
  } catch (err) {
    if (!signal?.aborted && retryOnce && Number.isFinite(err?.retryAfterMs)) {
      await waitForUpstreamRetry(err.retryAfterMs, signal);
      return callShamelaMcpRaw(payload, { retryOnce: false, timeoutMs, signal });
    }
    const error = normalizeUpstreamError(err);
    if (error.status || signal?.aborted) throw error;
    throw Object.assign(new Error('تعذّر الاتصال بخادم المكتبة الشاملة مؤقتًا. أعد المحاولة بعد لحظات.'), { status: 502 });
  }
}

export function parseMcpToolError(rawText) {
  const text = String(rawText || '').trim();
  if (!text) {
    return { code: 'unknown', status: 502, retryAfterSec: 0, message: 'تعذّر تنفيذ الاستعلام في المكتبة الشاملة حاليًا؛ أعد المحاولة بعد لحظات.' };
  }
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const errCode = String(parsed.error || '').toLowerCase();
      const retryAfter = Math.min(Math.max(Number(parsed.details?.retry_after_seconds || 4) || 4, 1), 6);
      if (errCode === 'busy' || /workers are busy/i.test(String(parsed.message || ''))) {
        return {
          code: 'busy',
          status: 503,
          retryAfterSec: retryAfter,
          message: `خادم البحث في المكتبة الشاملة مزدحم حاليًا (ضغط مؤقت). انتظر قرابة ${retryAfter} ثوانٍ ثم أعد المحاولة.`,
        };
      }
      if (errCode.includes('rate') || errCode.includes('limit') || /too many/i.test(String(parsed.message || ''))) {
        return {
          code: 'rate_limited',
          status: 429,
          retryAfterSec: retryAfter,
          message: 'بلغنا حدّ الطلبات المؤقت على خادم المكتبة الشاملة؛ انتظر قليلًا ثم أعد المحاولة.',
        };
      }
      if (errCode.includes('timeout') || normalizeUpstreamError(parsed.message).status === 504) {
        return {
          code: 'timeout',
          status: 504,
          retryAfterSec: 0,
          message: 'استغرق البحث في المكتبة الشاملة وقتًا أطول من المعتاد؛ جرّب اختصار العبارة أو إعادة المحاولة.',
        };
      }
      if (errCode === 'invalid_arguments' || Array.isArray(parsed.details?.issues)) {
        const issues = Array.isArray(parsed.details?.issues)
          ? parsed.details.issues
            .slice(0, 4)
            .map((iss) => {
              const path = Array.isArray(iss?.path) ? iss.path.join('.') : String(iss?.path || '');
              const msg = String(iss?.message || '').trim();
              return path && msg ? `${path}: ${msg}` : (path || msg);
            })
            .filter(Boolean)
            .join('؛ ')
          : '';
        const detail = issues || String(parsed.message || '').trim();
        return {
          code: 'invalid_arguments',
          status: 422,
          retryAfterSec: 0,
          message: detail
            ? `معاملات أداة المكتبة الشاملة غير صالحة (${detail.slice(0, 220)}).`
            : 'معاملات أداة المكتبة الشاملة غير صالحة.',
        };
      }
    } catch {
      // Fall through to generic message below
    }
  }
  const error = normalizeUpstreamError(text);
  if (error.status === 504) {
    return { code: 'timeout', status: 504, retryAfterSec: 0, message: error.message };
  }
  return {
    code: 'mcp_error',
    status: 422,
    retryAfterSec: 0,
    message: text.startsWith('{')
      ? 'تعذّر إتمام الطلب في خادم المكتبة الشاملة حاليًا؛ أعد المحاولة بعد قليل.'
      : error.message,
  };
}

export async function callShamelaTool(toolName, args, { retryCount = 0, signal } = {}) {
  if (signal?.aborted) throw normalizeUpstreamError(signal.reason);
  if (!ALLOWED_MCP_TOOLS.has(toolName)) {
    throw Object.assign(new Error(`الأداة غير مسموحة في وضع القراءة فقط: ${toolName}`), { status: 403 });
  }
  const cacheKey = `tool:${toolName}:${JSON.stringify(args)}`;
  const hit = shamelaCache.get(cacheKey);
  if (hit) {
    return { data: hit, cached: true, latencyMs: 0 };
  }

  const started = Date.now();
  const response = await callShamelaMcpRaw({
    jsonrpc: '2.0',
    id: ++rpcIdCounter,
    method: 'tools/call',
    params: {
      name: toolName,
      arguments: args,
    },
  }, { signal });
  const latencyMs = Date.now() - started;

  if (response.error) {
    const parsed = parseMcpToolError(response.error.message || 'خطأ من أداة الشاملة');
    throw Object.assign(new Error(parsed.message), {
      status: parsed.status || 502,
      code: response.error.code || parsed.code,
    });
  }

  const structured = response.result?.structuredContent ?? null;
  const fallbackText = response.result?.content?.[0]?.text ?? null;
  const isError = Boolean(response.result?.isError);
  if (isError) {
    const parsed = parseMcpToolError(fallbackText);
    if (parsed.code === 'busy' && retryCount < 1) {
      await waitForUpstreamRetry(Math.min(parsed.retryAfterSec, 5) * 1000, signal);
      return callShamelaTool(toolName, args, { retryCount: retryCount + 1, signal });
    }
    throw Object.assign(new Error(parsed.message), {
      status: parsed.status,
      code: parsed.code,
    });
  }

  const result = { structured, rawText: structured ? null : fallbackText };
  const ttl = toolName.startsWith('shamela_open') ? 10 * 60_000 : 2 * 60_000;
  shamelaCache.set(cacheKey, result, ttl);
  return { data: result, cached: false, latencyMs };
}

const TOOLS_CACHE_KEY = 'mcp:tools_list';
const TOOLS_STALE_TTL_MS = 24 * 60 * 60_000;
let lastKnownTools = null;
let toolsRefresh = null;
let nextToolsRefreshAt = 0;

async function refreshMcpTools(signal) {
  for (let attempt = 0; ; attempt++) {
    try {
      const list = await callShamelaMcpRaw({
        jsonrpc: '2.0', id: ++rpcIdCounter, method: 'tools/list', params: {},
      }, { retryOnce: false, timeoutMs: 8_000, signal });
      const tools = Array.isArray(list?.result?.tools)
        ? list.result.tools.filter((tool) => ALLOWED_MCP_TOOLS.has(tool?.name))
        : [];
      if (!tools.length) {
        throw Object.assign(new Error('تعذّر جلب قائمة أدوات القراءة من المكتبة الشاملة مؤقتًا.'), { status: 502 });
      }
      lastKnownTools = { tools, fetchedAt: Date.now() };
      shamelaCache.set(TOOLS_CACHE_KEY, tools, 30 * 60_000);
      return tools;
    } catch (err) {
      if (attempt || signal?.aborted || !(err.status === 429 || err.status >= 500)) throw err;
      await waitForUpstreamRetry(err.retryAfterMs ?? 500, signal);
    }
  }
}

export async function getMcpTools(signal) {
  if (signal?.aborted) throw normalizeUpstreamError(signal.reason);
  const cached = shamelaCache.get(TOOLS_CACHE_KEY);
  if (cached) return cached;
  const now = Date.now();
  if (!lastKnownTools || now - lastKnownTools.fetchedAt >= TOOLS_STALE_TTL_MS) {
    return refreshMcpTools(signal);
  }
  if (!toolsRefresh && now >= nextToolsRefreshAt) {
    nextToolsRefreshAt = now + 30_000;
    toolsRefresh = refreshMcpTools().catch(() => {}).finally(() => { toolsRefresh = null; });
  }
  return lastKnownTools.tools;
}

const SHAMELA_HEALTH_TTL_MS = 5 * 60_000;

export async function getShamelaHealth() {
  const url = getShamelaUrl();
  if (!cachedServerInfo || Date.now() - cachedServerInfo.checkedAt >= SHAMELA_HEALTH_TTL_MS) {
    try {
      const init = await callShamelaMcpRaw({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'bait-alhikamh', version: '0.3.0' },
        },
      }, { timeoutMs: 8_000 });
      cachedServerInfo = {
        ok: true,
        title: init.result?.serverInfo?.title || 'المكتبة الشاملة',
        version: init.result?.serverInfo?.version || '8.1.0',
        protocolVersion: init.result?.protocolVersion || '2025-03-26',
        checkedAt: Date.now(),
      };
    } catch (err) {
      return { ok: false, url, error: normalizeUpstreamError(err).message };
    }
  }
  const { checkedAt: _checkedAt, ...publicInfo } = cachedServerInfo;
  return { ...publicInfo, url };
}

export function classifyAndPlanQuery(rawQuestion, options = {}) {
  const cleanFull = stripDiacriticsAndSyntax(rawQuestion);
  const norm = normalizeArabicLoose(rawQuestion);

  let intent = 'بحث موضوعي';
  const isModernHistoryOrStudy = /(التاريخ|العصر|الفكر|الأدب|الادب|الدراسه|الدراسة|الدراسات|الأبحاث|الابحاث|العلم|القانون|النظام)\s+الحديث|حديثه|حديثة/.test(norm);
  if (!isModernHistoryOrStudy && /(تخريج|صحه\s+ال?حديث|درجه\s+ال?حديث|ما\s+صحه|هل\s+صح|الحديث\s+النبوي|حديث\s+(?:رسول|النبي|صحيح|ضعيف|مسند|مرسل|موضوع)|عن\s+النبي)/.test(norm)) {
    intent = 'تخريج حديث';
  } else if (/(تفسير|قوله تعالى|معنى الايه|الاية|سورة)/.test(norm)) {
    intent = 'تفسير آية';
  } else if (/(تحقق من|هل قال|نسبة قول|صحة نسبة|وثق|اقتباس)/.test(norm)) {
    intent = 'تحقق من نقل';
  } else if (/(الفرق بين|مقارنة|خلاف|اقوال|المذاهب|الحنفية.*الشافعية|المالكية.*الحنابلة)/.test(norm)) {
    intent = 'مقارنة أقوال';
  } else if (/(معنى كلمة|ما معنى|في المعاجم|لسان العرب|غريب|تعريف)/.test(norm)) {
    intent = 'استقراء لغوي/مصطلحي';
  } else if (/(حاشية|المحقق|الهامش|تعليق المحقق)/.test(norm)) {
    intent = 'فحص حواشي';
  }

  const field = options.field === 'footnotes' || options.field === 'body'
    ? options.field
    : (intent === 'فحص حواشي' ? 'footnotes' : 'body');

  let difficulty = options.difficulty && ['easy', 'medium', 'hard'].includes(options.difficulty)
    ? options.difficulty
    : 'easy';
  if (!options.difficulty || options.difficulty === 'auto') {
    const wordCount = cleanFull.split(/\s+/).filter(Boolean).length;
    if (intent === 'مقارنة أقوال' || intent === 'تفسير آية' || intent === 'تخريج حديث' || wordCount >= 12) {
      difficulty = 'medium';
    }
    if (wordCount >= 22 || /(فقط|جميع|بلا استثناء|غير معروف|سمعت)/.test(norm)) {
      difficulty = 'hard';
    }
  }

  let core = cleanFull;
  const trailingBoilerplate = ['مع ذكر المصادر', 'مع العزو', 'بالتفصيل', 'باختصار', 'في المكتبة الشاملة', 'من الشاملة', 'في كتب التراث'];
  let peeled = true;
  while (peeled && core) {
    peeled = false;
    for (const prefix of LEADING_STOP_WORDS) {
      const pNorm = stripDiacriticsAndSyntax(prefix);
      if (!pNorm) continue;
      const reStart = new RegExp(`^${pNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s+|$)`);
      if (reStart.test(core)) {
        core = core.replace(reStart, '').trim();
        peeled = true;
      }
    }
    for (const suffix of trailingBoilerplate) {
      const sNorm = stripDiacriticsAndSyntax(suffix);
      if (!sNorm) continue;
      const reEnd = new RegExp(`(?:^|\\s+)${sNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
      if (reEnd.test(core)) {
        core = core.replace(reEnd, '').trim();
        peeled = true;
      }
    }
  }
  core = core.replace(/\s+/g, ' ').trim();
  if (!core || core.split(/\s+/).length === 0) {
    core = cleanFull;
  }

  const keywords = [];
  const words = core.split(/\s+/).filter(Boolean);

  if (intent === 'مقارنة أقوال' && /بين\s+(.+?)\s+و\s*(.+)/.test(core)) {
    const m = core.match(/بين\s+(.+?)\s+و\s*(.+)/);
    if (m) {
      const a = m[1].trim();
      const b = m[2].split(/\s+في\s+/)[0].trim();
      const topic = core.split(/\s+في\s+/)[1]?.trim() || '';
      if (topic) {
        keywords.push(`${a} ${topic}`.trim());
        keywords.push(`${b} ${topic}`.trim());
        keywords.push(topic);
      } else {
        keywords.push(a);
        keywords.push(b);
      }
    }
  }

  if (keywords.length === 0) {
    if (words.length <= 6) {
      keywords.push(core);
    } else {
      keywords.push(words.slice(0, 5).join(' '));
      keywords.push(words.slice(Math.max(0, words.length - 5)).join(' '));
      if (words.length >= 10) {
        const mid = Math.floor(words.length / 2);
        keywords.push(words.slice(mid - 2, mid + 3).join(' '));
      }
    }
  }

  const uniqueKeywords = [...new Set(keywords.map((k) => k.trim()).filter((k) => k.length >= 2))].slice(0, 4);
  if (uniqueKeywords.length === 0 && cleanFull) uniqueKeywords.push(cleanFull);

  const categoryIds = Array.isArray(options.category_ids) && options.category_ids.length > 0
    ? options.category_ids.map(Number).filter((n) => n >= 1 && n <= 40)
    : [];

  let suggestedCategoryIds = [];
  if (categoryIds.length === 0) {
    const scored = [];
    for (const cat of SHAMELA_CATEGORIES) {
      let score = 0;
      for (const h of cat.hints) {
        const hn = normalizeArabicLoose(h);
        if (!hn) continue;
        const escaped = hn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(^|\\s)${escaped}(\\s|$)`);
        if (re.test(norm)) score += 1;
      }
      if (score > 0) scored.push({ id: cat.id, name: cat.name, score });
    }
    scored.sort((a, b) => b.score - a.score);
    suggestedCategoryIds = scored.slice(0, 2);
  }

  const authorQueries = options.author_query?.trim()
    ? [stripDiacriticsAndSyntax(options.author_query)]
    : [];
  const bookQueries = options.book_query?.trim()
    ? [stripDiacriticsAndSyntax(options.book_query)]
    : [];

  return {
    intent,
    difficulty,
    field,
    keywords: uniqueKeywords,
    category_ids: categoryIds,
    suggestedCategories: suggestedCategoryIds,
    author_queries: authorQueries,
    book_queries: bookQueries,
  };
}

export function normalizeFindResponse(structured) {
  const metaMap = new Map();
  const layers = [];
  let totalHits = 0;

  const LAYER_LABELS = {
    main: 'المصادر الرئيسية',
    primary: 'المصادر الرئيسية',
    secondary: 'المصادر المساندة',
  };

  for (const layer of Array.isArray(structured?.layers) ? structured.layers : []) {
    const rawKey = layer.key || layer.name || layer.id || 'main';
    const rawList = layer.results || layer.books || layer.items || [];
    for (const b of rawList) {
      metaMap.set(`${b.book_id}:${b.page_id}`, {
        title: b.title || '',
        author: b.author || '',
        layerKey: rawKey,
      });
    }
  }

  const evidenceSources = (structured?.evidence?.sources || []).map((s) => {
    const meta = metaMap.get(`${s.book_id}:${s.page_id}`) || {};
    const cit = parseCitationMarkdown(s.citation?.markdown);
    return {
      serverId: 'shamela',
      serverNameAr: 'المكتبة الشاملة',
      lang: 'ar',
      book_id: s.book_id,
      page_id: s.page_id,
      title: meta.title || (cit?.label ? cit.label.replace(/\s*\([^)]+\)\s*$/, '').trim() : ''),
      author: meta.author || '',
      layer: meta.layerKey || 'main',
      text: s.text || '',
      citation: cit,
      navigation: s.navigation || {},
      sourceType: 'opened',
      contentDepth: 'full_text',
    };
  });

  const openedMap = new Map(evidenceSources.map((s) => [`${s.book_id}:${s.page_id}`, s]));

  for (const layer of Array.isArray(structured?.layers) ? structured.layers : []) {
    const rawKey = layer.key || layer.name || layer.id || 'main';
    const rawList = layer.results || layer.books || layer.items || [];
    const items = rawList.map((b) => {
      const key = `${b.book_id}:${b.page_id}`;
      const opened = openedMap.get(key);
      return {
        serverId: 'shamela',
        serverNameAr: 'المكتبة الشاملة',
        lang: 'ar',
        book_id: b.book_id,
        page_id: b.page_id,
        title: b.title || opened?.title || '',
        author: b.author || opened?.author || '',
        preview: b.preview || (opened ? opened.text.slice(0, 380) : ''),
        citation: parseCitationMarkdown(b.citation?.markdown) || opened?.citation || null,
        navigation: opened?.navigation || null,
        opened: Boolean(b.opened || opened),
        other_pages: b.other_pages || [],
        more_pages: Boolean(b.more_pages),
        layer: rawKey,
      };
    });
    totalHits += items.length;
    if (items.length > 0) {
      layers.push({
        name: rawKey,
        label: layer.label || LAYER_LABELS[rawKey] || String(rawKey),
        count: items.length,
        items,
      });
    }
  }

  return {
    evidenceSources,
    layers,
    totalHits,
    next_cursor: structured?.next_cursor || null,
    notice: structured?.notice || null,
  };
}

export function compactToolResultForLlm(toolName, struct) {
  if (!struct || typeof struct !== 'object') return '<shamela_source_data>{}</shamela_source_data>';
  const trimSource = (s, maxChars = 1800) => ({
    book_id: s.book_id,
    page_id: s.page_id,
    ...(s.title ? { title: s.title } : {}),
    ...(s.author ? { author: s.author } : {}),
    citation: s.citation?.markdown || '',
    text: (s.text || '').slice(0, maxChars),
  });
  let body;
  if (toolName === 'shamela_open') {
    body = trimSource(struct, 6000);
  } else if (toolName === 'shamela_open_many') {
    const list = (struct.sources || struct.pages || []).slice(0, 6).map((s) => trimSource(s, 1800));
    body = { sources: list };
  } else if (toolName === 'shamela_find') {
    const sources = (struct.evidence?.sources || []).slice(0, 8).map((s) => trimSource(s, 1200));
    const layers = (struct.layers || []).map((l) => ({
      key: l.key,
      results: (l.results || []).slice(0, 10).map((r) => ({
        book_id: r.book_id,
        page_id: r.page_id,
        title: r.title,
        author: r.author,
        opened: Boolean(r.opened),
        ...(r.citation?.markdown ? { citation: r.citation.markdown } : {}),
        ...(r.preview ? { preview: r.preview.slice(0, 220) } : {}),
      })),
    }));
    body = { sources, layers, has_more: Boolean(struct.next_cursor) };
  } else if (toolName === 'shamela_find_scoped') {
    const sources = (struct.evidence?.sources || []).slice(0, 6).map((s) => trimSource(s, 1200));
    const results = (struct.results || []).slice(0, 10).map((r) => ({
      book_id: r.book_id,
      page_id: r.page_id,
      title: r.title,
      author: r.author,
      opened: Boolean(r.opened),
      ...(r.citation?.markdown ? { citation: r.citation.markdown } : {}),
      ...(r.preview ? { preview: r.preview.slice(0, 220) } : {}),
    }));
    body = { sources, results, has_more: Boolean(struct.next_cursor) };
  } else {
    body = { raw: JSON.stringify(struct).slice(0, 16_000) };
  }
  return `<shamela_source_data>${JSON.stringify(body)}</shamela_source_data>`;
}

export const shamelaConnector = {
  id: 'shamela',
  nameAr: 'المكتبة الشاملة',
  groupAr: 'التراث العربي والدراسات الإسلامية',
  transport: 'mcp',
  languages: ['ar'],
  needsKey: false,
  envKeyName: null,
  optionalKeyEnvName: null,
  isAvailable: () => true,
  rateLimitNote: 'خادم MCP رسمي مجاني للقراءة فقط (يُفضّل التمهّل وتقليص الاستعلامات)',
  allowedCitationPatterns: [SHAMELA_URL_RE],
  supportsOpen: true,
  supportedFilters: ['difficulty', 'shamelaCategories', 'author', 'work', 'footnotes'],
  systemGuidance: 'للمكتبة الشاملة: استخدم الكلمات العربية المجردة من الأسئلة الطويلة داخل shamela_find، وافصل بين متن المصنّف وحاشية المحقق.',
  async open({ id, signal }) {
    const m = String(id || '').trim().match(/^(\d{1,8}):(\d{1,8})$/);
    if (!m) {
      throw Object.assign(new Error('معرّف صفحة المكتبة الشاملة غير صالح (المتوقع book_id:page_id).'), { status: 400 });
    }
    const bookId = Number(m[1]);
    const pageId = Number(m[2]);
    const { data, cached, latencyMs } = await callShamelaTool('shamela_open', {
      book_id: bookId,
      page_id: pageId,
    }, { signal });
    const s = data?.structured || {};
    const cit = parseCitationMarkdown(s.citation?.markdown);
    const title = String(s.title || '').trim() || (cit?.label ? cit.label.replace(/\s*\([^)]+\)\s*$/, '').trim() : `كتاب #${bookId}`);
    const author = String(s.author || '').trim();
    const bodyText = String(s.text || data?.rawText || '').trim();
    return {
      record: {
        id: `shamela:${bookId}:${pageId}`,
        recordId: `${bookId}:${pageId}`,
        serverId: 'shamela',
        serverNameAr: 'المكتبة الشاملة',
        title,
        originalTitle: title,
        author,
        year: '',
        venue: 'المكتبة الشاملة',
        lang: 'ar',
        text: bodyText,
        originalText: bodyText,
        contentDepth: bodyText ? 'full_text' : 'metadata_only',
        footnotes: '',
        metadata: { book_id: bookId, page_id: pageId, navigation: s.navigation || {} },
        citation: cit,
      },
      cached,
      latencyMs,
    };
  },
};
