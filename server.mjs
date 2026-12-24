import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  getLlmConfig,
  getServerConfig,
  getTranslationConfig,
  MAX_ACTIVE_SERVERS,
  PUBLIC_DIR,
} from './src/core/config.mjs';
import { createDailyBudget, createRateLimiter } from './src/core/cache.mjs';
import { normalizeUpstreamError, sanitizeErrorText } from './src/core/http-utils.mjs';
import {
  DIACRITICS_RE,
  LEADING_STOP_WORDS,
  getSmallTalkReply,
  normalizeArabicLoose,
  stripDiacriticsAndSyntax,
} from './src/core/arabic.mjs';
import { parseCitationMarkdown, verifyCitationsInText } from './src/core/citations.mjs';
import { sanitizeMemoryPayload } from './src/core/memory.mjs';
import { translateAcademicContent } from './src/core/translation.mjs';
import {
  LEGACY_SPECIALIZATION_ALIASES,
  getPublicSpecializations,
  getSpecializationById,
} from './src/domains/isced.mjs';
import {
  ALLOWED_MCP_TOOLS,
  SHAMELA_CATEGORIES,
  callShamelaMcpRaw,
  callShamelaTool,
  classifyAndPlanQuery,
  getShamelaHealth,
  normalizeFindResponse,
  parseMcpToolError,
  shamelaCache,
} from './src/servers/shamela.mjs';
import {
  executeConnectorOpen,
  getPublicServersMetadata,
  resolveActiveServers,
} from './src/servers/registry.mjs';
import { runHybridAgent } from './src/agent/research-agent.mjs';

// Preserve all required shared helper exports documented in AGENTS.md
export {
  SHAMELA_CATEGORIES,
  DIACRITICS_RE,
  LEADING_STOP_WORDS,
  stripDiacriticsAndSyntax,
  normalizeArabicLoose,
  getSmallTalkReply,
  classifyAndPlanQuery,
  normalizeFindResponse,
  parseCitationMarkdown,
  verifyCitationsInText,
  callShamelaTool,
  parseMcpToolError,
  ALLOWED_MCP_TOOLS,
  sanitizeErrorText,
};

const cfg = getServerConfig();
const rateLimiter = createRateLimiter();
const dailyHybridBudget = createDailyBudget(() => getServerConfig().DAILY_HYBRID_LIMIT);
const dailyTranslateBudget = createDailyBudget(() => getServerConfig().DAILY_TRANSLATE_LIMIT);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '),
};

const RESEARCH_STREAM_HEADERS = {
  ...SECURITY_HEADERS,
  'Content-Type': 'application/x-ndjson; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Accel-Buffering': 'no',
};

const RESEARCH_JOBS_PATH = '/api/research/jobs';
const RESEARCH_START_MESSAGE = 'يحلل السؤال ويُعدّ خطة البحث…';
const JOB_TOOL_MESSAGES = new Map([
  ['shamela_find', 'يبحث في المكتبة الشاملة…'],
  ['shamela_find_scoped', 'يبحث داخل كتب محددة…'],
  ['shamela_open', 'يفتح صفحة المصدر…'],
  ['shamela_open_many', 'يفتح صفحات مختارة للمراجعة…'],
  ['quran_search', 'يبحث في القرآن الكريم…'],
  ['quran_tafsir', 'يجلب التفسير الموثّق…'],
  ['academic_search', 'يبحث في قواعد البيانات الأكاديمية النشطة…'],
  ['academic_open', 'يفتح السجل والنص المفتوح للمراجعة…'],
]);
const JOB_CAPACITY = 50;
const JOB_TTL_MS = 10 * 60_000;
const JOB_TIMEOUT_MS = 110_000;
const researchJobs = new Map();

function finishResearchJob(job, { result = null, error = null }) {
  if (job.status !== 'running') return;
  clearTimeout(job.timeout);
  job.timeout = null;
  job.status = error ? 'error' : 'done';
  job.statusMessage = error || 'اكتمل البحث.';
  job.updatedAt = Date.now();
  job.result = result;
  job.error = error;
}

function cancelResearchJob(job, message) {
  if (job.status !== 'running') return;
  finishResearchJob(job, { error: message });
  job.controller.abort();
}

function pruneResearchJobs(now = Date.now()) {
  for (const [id, job] of researchJobs) {
    if (now - job.updatedAt < JOB_TTL_MS) continue;
    cancelResearchJob(job, 'انتهت صلاحية طلب البحث.');
    researchJobs.delete(id);
  }
}

setInterval(pruneResearchJobs, 60_000).unref();

function sendJson(res, status, body) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function sendResearchJob(res, jobId, job) {
  const end = job.status === 'running' ? Date.now() : job.updatedAt;
  sendJson(res, 200, {
    jobId,
    status: job.status,
    statusMessage: job.statusMessage,
    elapsedMs: end - job.startedAt,
    ...(job.result ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
  });
}

async function runResearchJob(job, question, options, memory, apiKey) {
  if (job.status !== 'running') return;
  try {
    const result = await runHybridAgent({
      question,
      options,
      history: memory?.history || [],
      sessionMemory: memory?.sessionMemory || null,
      signal: job.controller.signal,
      onEvent(evt) {
        if (job.status !== 'running') return;
        if (evt.type === 'status') {
          job.statusMessage = evt.message;
        } else if (evt.type === 'tool_start') {
          job.statusMessage = JOB_TOOL_MESSAGES.get(evt.name) || 'يستدعي أداة البحث…';
        }
        job.updatedAt = Date.now();
      },
    });
    finishResearchJob(job, { result: { ...result, totalLatencyMs: Date.now() - job.startedAt } });
  } catch (err) {
    finishResearchJob(job, { error: normalizeUpstreamError(err, apiKey).message });
  }
}

function isSameOriginAllowed(req) {
  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  if (cfg.ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const oUrl = new URL(origin);
    return oUrl.host === req.headers.host;
  } catch {
    return false;
  }
}

function isAccessTokenValid(req) {
  if (!cfg.APP_ACCESS_TOKEN) return true;
  const auth = req.headers.authorization || '';
  const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (req.headers['x-access-token'] || '');
  const a = Buffer.from(String(provided));
  const b = Buffer.from(cfg.APP_ACCESS_TOKEN);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes = 64_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error('حجم الطلب أكبر من الحد المسموح'), { status: 413 }));
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('صيغة JSON غير صالحة'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

const ALLOWED_DIFFICULTIES = new Set(['auto', 'easy', 'medium', 'hard']);

function sanitizeOptions(options) {
  if (!options || typeof options !== 'object') return {};
  const rawDifficulty = typeof options.difficulty === 'string' ? options.difficulty.trim().toLowerCase() : 'auto';
  const difficulty = ALLOWED_DIFFICULTIES.has(rawDifficulty) ? rawDifficulty : 'auto';
  const categorySet = new Set();
  if (Array.isArray(options.category_ids)) {
    for (const rawId of options.category_ids) {
      const n = Number(rawId);
      if (Number.isInteger(n) && n >= 1 && n <= 40) {
        categorySet.add(n);
        if (categorySet.size >= 10) break;
      }
    }
  }
  return {
    field: options.field === 'footnotes' ? 'footnotes' : 'body',
    difficulty,
    category_ids: [...categorySet],
    author_query: typeof options.author_query === 'string' ? options.author_query.trim().slice(0, 200) : '',
    book_query: typeof options.book_query === 'string' ? options.book_query.trim().slice(0, 200) : '',
    specialization: typeof options.specialization === 'string' ? options.specialization.trim().slice(0, 64) : '',
    serverIds: Array.isArray(options.serverIds)
      ? options.serverIds.map((id) => String(id || '').trim().slice(0, 64)).filter(Boolean).slice(0, 20)
      : null,
  };
}

const server = http.createServer(async (req, res) => {
  const rawUrlPath = String(req.url || '/').split('?')[0];
  let decodedRawPath;
  try {
    decodedRawPath = decodeURIComponent(rawUrlPath);
  } catch {
    return sendJson(res, 400, { error: 'عنوان الطلب غير صالح.' });
  }
  if (
    decodedRawPath.includes('\0') ||
    decodedRawPath.includes('\\') ||
    decodedRawPath.split('/').some((seg) => seg === '..' || (seg.startsWith('.') && seg.length > 1))
  ) {
    return sendJson(res, 403, { error: 'مسار غير مسموح' });
  }
  let pathname;
  try {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    pathname = decodeURIComponent(reqUrl.pathname);
  } catch {
    return sendJson(res, 400, { error: 'عنوان الطلب غير صالح.' });
  }
  const clientIp = cfg.TRUST_PROXY
    ? (req.headers['x-forwarded-for']?.toString().split(',')[0].trim() || req.socket.remoteAddress || 'local')
    : (req.socket.remoteAddress || 'local');

  try {
    const isJobRequest = pathname.startsWith(`${RESEARCH_JOBS_PATH}/`)
      && (req.method === 'GET' || req.method === 'DELETE');
    if ((pathname.startsWith('/api/') && req.method === 'POST') || isJobRequest) {
      if (!isSameOriginAllowed(req)) {
        return sendJson(res, 403, { error: 'الطلب مرفوض لعدم مطابقة النطاق الأصلي (Origin).' });
      }
      if (!isAccessTokenValid(req)) {
        return sendJson(res, 401, { error: 'مطلوب رمز وصول صالح للاتصال بهذا الخادم.' });
      }
    }

    // 1. Health & configuration status (never exposes secrets!)
    if (pathname === '/api/health' && req.method === 'GET') {
      const llm = getLlmConfig();
      const translation = getTranslationConfig();
      const shamela = await getShamelaHealth();
      const servers = getPublicServersMetadata();
      const specs = getPublicSpecializations();
      return sendJson(res, 200, {
        ok: true,
        shamela,
        llm: { configured: llm.configured, provider: llm.provider, model: llm.model },
        translation: { configured: translation.configured, provider: translation.provider, model: translation.model },
        serversCount: servers.length,
        availableServersCount: servers.filter((s) => s.available).length,
        specializationsCount: specs.length,
        maxActiveServers: MAX_ACTIVE_SERVERS,
        cacheEntries: shamelaCache.size,
      });
    }

    // 2. Official 40 Shamela categories
    if (pathname === '/api/categories' && req.method === 'GET') {
      return sendJson(res, 200, {
        categories: SHAMELA_CATEGORIES.map(({ id, name }) => ({ id, name })),
      });
    }

    // 2b. All 10 Research Hubs (ISCED-F consolidated) + legacy ID aliases
    if (pathname === '/api/specializations' && req.method === 'GET') {
      return sendJson(res, 200, {
        specializations: getPublicSpecializations(),
        aliases: LEGACY_SPECIALIZATION_ALIASES,
        maxActiveServers: MAX_ACTIVE_SERVERS,
      });
    }

    // 2c. Unified knowledge server registry metadata (no secrets)
    if (pathname === '/api/servers' && req.method === 'GET') {
      return sendJson(res, 200, {
        servers: getPublicServersMetadata(),
        maxActiveServers: MAX_ACTIVE_SERVERS,
      });
    }

    // 3. Thin Same-Origin Read-Only Shamela MCP Proxy
    if (pathname === '/api/mcp' && req.method === 'POST') {
      if (!rateLimiter.check(`mcp:${clientIp}`, 45)) {
        return sendJson(res, 429, { error: 'تجاوزت الحد المؤقت للطلبات، انتظر قليلًا ثم أعد المحاولة.' });
      }
      const body = await readJsonBody(req, 32_000);
      if (body?.jsonrpc !== '2.0') {
        return sendJson(res, 400, { error: 'بنية JSON-RPC غير صالحة.' });
      }
      const allowedMethods = new Set(['initialize', 'tools/list', 'tools/call', 'ping']);
      if (!allowedMethods.has(body.method)) {
        return sendJson(res, 403, { error: 'الوسيط يسمح بعمليات القراءة فقط.' });
      }
      if (body.method === 'tools/call' && !ALLOWED_MCP_TOOLS.has(body.params?.name)) {
        return sendJson(res, 403, { error: `الأداة غير مسموحة: ${String(body.params?.name || '').slice(0, 60)}` });
      }
      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);
      try {
        const upstream = await callShamelaMcpRaw({
          jsonrpc: '2.0',
          id: body.id ?? 1,
          method: body.method,
          ...(body.params !== undefined ? { params: body.params } : {}),
        }, { signal: controller.signal });
        if (res.destroyed) return;
        if (typeof upstream?.error?.message === 'string') {
          upstream.error.message = normalizeUpstreamError(upstream.error.message).message;
        }
        return sendJson(res, 200, upstream);
      } finally {
        res.off('close', onClose);
      }
    }

    if (isJobRequest) {
      const jobId = pathname.slice(RESEARCH_JOBS_PATH.length + 1);
      if (!/^[a-f0-9]{32}$/.test(jobId)) {
        return sendJson(res, 400, { error: 'معرّف طلب البحث غير صالح.' });
      }
      pruneResearchJobs();
      const job = researchJobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: 'طلب البحث غير موجود أو انتهت صلاحيته.' });
      if (req.method === 'DELETE') cancelResearchJob(job, 'أُلغي طلب البحث.');
      return sendResearchJob(res, jobId, job);
    }

    // 4. Hybrid multi-source research via short JSON jobs or legacy NDJSON stream
    if (req.method === 'POST' && (pathname === '/api/research/hybrid' || pathname === RESEARCH_JOBS_PATH)) {
      const useJob = pathname === RESEARCH_JOBS_PATH;
      if (!rateLimiter.check(`research-ingress:${clientIp}`, 60)) {
        return sendJson(res, 429, { error: 'تجاوزت الحد المؤقت للطلبات، انتظر قليلًا ثم أعد المحاولة.' });
      }
      const body = await readJsonBody(req, 48_000);
      const question = typeof body?.question === 'string' ? body.question.trim() : '';
      const safeOptions = sanitizeOptions(body?.options);
      const memory = sanitizeMemoryPayload(body?.history, body?.sessionMemory);
      if (!question) {
        return sendJson(res, 400, { error: 'الرجاء كتابة سؤال أو عبارة للبحث.' });
      }
      if (question.length > cfg.MAX_QUESTION_CHARS) {
        return sendJson(res, 400, { error: `السؤال أطول من الحد المسموح (${cfg.MAX_QUESTION_CHARS} حرف).` });
      }

      const greetingReply = getSmallTalkReply(question);
      if (greetingReply) {
        const result = {
          mode: 'greeting',
          question,
          reply: greetingReply,
          totalLatencyMs: 0,
          toolTrail: [],
          evidenceSources: [],
          layers: [],
          totalHits: 0,
          verification: { allVerified: true, verifiedCount: 0, unverifiedCount: 0 },
        };
        if (useJob) return sendJson(res, 200, { status: 'done', result });
        res.writeHead(200, RESEARCH_STREAM_HEADERS);
        res.end(`${JSON.stringify({ type: 'done', result })}\n`);
        return;
      }

      if (!rateLimiter.check(`hybrid:${clientIp}`, 10)) {
        return sendJson(res, 429, { error: 'تمهل قليلًا لحماية حصة الذكاء الاصطناعي، ثم أعد المحاولة.' });
      }

      // Validate specialization / custom server stack BEFORE consuming daily budget
      try {
        resolveActiveServers({ specialization: safeOptions.specialization, serverIds: safeOptions.serverIds });
      } catch (err) {
        return sendJson(res, err.status || 400, { error: err.code || 'INVALID_SERVERS', message: err.message });
      }

      const llm = getLlmConfig();
      if (!llm.configured) {
        return sendJson(res, 400, {
          error: 'LLM_NOT_CONFIGURED',
          message: 'لم يُضبط مفتاح LLM API على الخادم. أضف مفتاح مزوّد الذكاء الاصطناعي في إعدادات الخادم لتفعيل البحث.',
          provider: llm.provider,
        });
      }

      let oldestCompleted;
      if (useJob) {
        pruneResearchJobs();
        if (researchJobs.size >= JOB_CAPACITY) {
          for (const entry of researchJobs) {
            const [, job] = entry;
            if (job.status === 'running') continue;
            if (!oldestCompleted || job.updatedAt < oldestCompleted[1].updatedAt) oldestCompleted = entry;
          }
          if (!oldestCompleted) {
            return sendJson(res, 503, { error: 'الخادم مشغول بطلبات البحث الآن. حاول بعد لحظات.' });
          }
        }
      }

      if (!dailyHybridBudget.consume()) {
        return sendJson(res, 429, { error: 'بلغ الخادم الحدّ اليومي لطلبات البحث بالذكاء الاصطناعي. حاول مجددًا بعد تجديد الحصة اليومية.' });
      }

      if (useJob) {
        if (oldestCompleted) researchJobs.delete(oldestCompleted[0]);
        const jobId = crypto.randomBytes(16).toString('hex');
        const startedAt = Date.now();
        const job = {
          status: 'running',
          statusMessage: RESEARCH_START_MESSAGE,
          startedAt,
          updatedAt: startedAt,
          result: null,
          error: null,
          controller: new AbortController(),
        };
        job.timeout = setTimeout(() => {
          cancelResearchJob(job, 'انتهت مهلة البحث. أعد المحاولة بعد لحظات.');
        }, JOB_TIMEOUT_MS).unref();
        researchJobs.set(jobId, job);
        sendJson(res, 202, { jobId, status: job.status, statusMessage: job.statusMessage });
        setImmediate(() => void runResearchJob(job, question, safeOptions, memory, llm.apiKey));
        return;
      }

      const t0 = Date.now();
      const controller = new AbortController();
      const onClose = () => {
        if (res.writableEnded) return;
        controller.abort();
        console.log(`[hybrid] client_closed ${Date.now() - t0}ms`);
      };
      res.once('close', onClose);
      console.log('[hybrid] start');
      res.writeHead(200, RESEARCH_STREAM_HEADERS);
      res.flushHeaders?.();

      let lastStatusMessage = '';
      const writeEvent = (evt) => {
        if (controller.signal.aborted || res.writableEnded || res.destroyed) return;
        if (evt?.type === 'status') {
          if (evt.message === lastStatusMessage) return;
          lastStatusMessage = evt.message;
        }
        res.write(`${JSON.stringify(evt)}\n`);
      };

      const heartbeat = setInterval(() => writeEvent({ type: 'ping' }), 3_500);
      writeEvent({ type: 'status', message: RESEARCH_START_MESSAGE });

      try {
        const result = await runHybridAgent({
          question,
          options: safeOptions,
          history: memory.history,
          sessionMemory: memory.sessionMemory,
          onEvent: writeEvent,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          const totalLatencyMs = Date.now() - t0;
          writeEvent({ type: 'done', result: { ...result, totalLatencyMs } });
          console.log(`[hybrid] done ${totalLatencyMs}ms`);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const safeMsg = normalizeUpstreamError(err, llm.apiKey).message;
          console.error('[hybrid] error تعذّر إكمال البحث.');
          writeEvent({ type: 'error', message: safeMsg });
        }
      } finally {
        clearInterval(heartbeat);
        res.off('close', onClose);
        if (!res.writableEnded && !res.destroyed) res.end();
      }
      return;
    }

    // 5. Open full Shamela page (Matn + Footnotes separated)
    if (pathname === '/api/open-page' && req.method === 'POST') {
      if (!rateLimiter.check(`open-page:${clientIp}`, 60)) {
        return sendJson(res, 429, { error: 'تمهل قليلًا ثم أعد المحاولة.' });
      }
      const { book_id, page_id, includeFootnotes = true, cursor = null } = await readJsonBody(req, 8_000);
      const bookId = Number(book_id);
      const pageId = Number(page_id);
      if (!Number.isInteger(bookId) || bookId < 1 || !Number.isInteger(pageId) || pageId < 1) {
        return sendJson(res, 400, { error: 'معرف الكتاب أو الصفحة غير صالح.' });
      }

      const bodyArgs = { book_id: bookId, page_id: pageId, field: 'body', max_chars: 12000 };
      if (cursor) bodyArgs.cursor = String(cursor).slice(0, 4096);

      const [bodyRes, footnotesRes] = await Promise.all([
        callShamelaTool('shamela_open', bodyArgs),
        includeFootnotes && !cursor
          ? callShamelaTool('shamela_open', { book_id: bookId, page_id: pageId, field: 'footnotes', max_chars: 8000 }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const bodyStruct = bodyRes.data.structured || {};
      const footStruct = footnotesRes?.data?.structured || {};
      return sendJson(res, 200, {
        book_id: bookId,
        page_id: pageId,
        canonical_uri: `shamela:${bookId}:${pageId}`,
        citation: parseCitationMarkdown(bodyStruct.citation?.markdown),
        navigation: bodyStruct.navigation || {},
        body: bodyStruct.text || '',
        body_next_cursor: bodyStruct.next_cursor || null,
        footnotes: (footStruct.text || '').trim(),
        footnotes_next_cursor: footStruct.next_cursor || null,
        cached: bodyRes.cached,
        latencyMs: bodyRes.latencyMs,
      });
    }

    // 5b. Open full record / OA text from any non-Shamela connector
    if (pathname === '/api/open-source' && req.method === 'POST') {
      if (!rateLimiter.check(`open-source:${clientIp}`, 60)) {
        return sendJson(res, 429, { error: 'تمهل قليلًا ثم أعد المحاولة.' });
      }
      const { serverId, id } = await readJsonBody(req, 8_000);
      const cleanServerId = String(serverId || '').trim();
      const cleanId = String(id || '').trim();
      if (!cleanServerId || !cleanId) {
        return sendJson(res, 400, { error: 'معرّف الخادم أو السجل مفقود.' });
      }
      if (cleanServerId === 'shamela') {
        return sendJson(res, 400, { error: 'استخدم /api/open-page لصفحات المكتبة الشاملة.' });
      }
      const { record, cached, latencyMs } = await executeConnectorOpen(cleanServerId, { id: cleanId });
      return sendJson(res, 200, {
        ...record,
        cached,
        latencyMs,
      });
    }

    // 5c. On-demand domain-aware academic translation with invariant locking & LRU cache
    if (pathname === '/api/translate' && req.method === 'POST') {
      if (!rateLimiter.check(`translate:${clientIp}`, 20)) {
        return sendJson(res, 429, { error: 'تمهل قليلًا لحماية حصة الترجمة، ثم أعد المحاولة.' });
      }
      const body = await readJsonBody(req, 96_000);
      const text = typeof body?.text === 'string' ? body.text : '';
      const title = typeof body?.title === 'string' ? body.title : '';
      const sourceLang = typeof body?.sourceLang === 'string' ? body.sourceLang : 'en';
      const targetLang = typeof body?.targetLang === 'string' ? body.targetLang : 'ar';
      const domainId = typeof body?.domainId === 'string' ? body.domainId.trim() : '';
      const sourceId = typeof body?.sourceId === 'string' ? body.sourceId.trim() : '';
      const kind = body?.kind === 'answer' ? 'answer' : 'source';

      if (!text.trim()) {
        return sendJson(res, 400, { error: 'لا يوجد نص للترجمة.' });
      }
      const isNoop = sourceLang !== 'auto' && sourceLang.toLowerCase() === targetLang.toLowerCase();
      const trCfg = getTranslationConfig();
      if (!isNoop && !trCfg.configured) {
        return sendJson(res, 400, {
          error: 'LLM_NOT_CONFIGURED',
          message: 'لم يُضبط مفتاح LLM أو الترجمة على الخادم لتفعيل الترجمة الأكاديمية.',
          provider: trCfg.provider,
        });
      }
      const spec = getSpecializationById(domainId);
      const controller = new AbortController();
      const onClose = () => { if (!res.writableEnded) controller.abort(); };
      res.once('close', onClose);
      try {
        const result = await translateAcademicContent({
          sourceId,
          title,
          text,
          sourceLang,
          targetLang,
          domainId,
          domainLabelAr: spec?.nameAr || '',
          kind,
          onBeforeUpstreamCall: () => {
            if (!dailyTranslateBudget.consume()) {
              throw Object.assign(new Error('بلغ الخادم الحدّ اليومي لطلبات الترجمة الأكاديمية.'), {
                status: 429,
                code: 'DAILY_TRANSLATE_LIMIT',
              });
            }
          },
          signal: controller.signal,
        });
        if (res.destroyed) return;
        return sendJson(res, 200, result);
      } catch (err) {
        if (res.destroyed) return;
        const safe = normalizeUpstreamError(err, trCfg.apiKey);
        return sendJson(res, safe.status || 500, { error: err.code || safe.message, message: safe.message });
      } finally {
        res.off('close', onClose);
      }
    }

    // Return JSON 404 for unknown API routes instead of SPA fallback
    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'نقطة النهاية غير موجودة.' });
    }

    // 6. Static files from public/ (GET/HEAD only; strict traversal, backslash, symlink + dotfile block)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'طريقة الطلب غير مسموحة لهذا المسار.' });
    }
    if (
      pathname.includes('\0') ||
      pathname.includes('\\') ||
      pathname.split('/').some((seg) => seg.startsWith('.') && seg.length > 1)
    ) {
      return sendJson(res, 403, { error: 'مسار غير مسموح' });
    }
    const streamStaticFile = (targetFile, headers) => {
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(targetFile);
      stream.on('error', () => {
        if (!res.headersSent) sendJson(res, 500, { error: 'تعذّرت قراءة الملف.' });
        else if (!res.destroyed) res.destroy();
      });
      stream.pipe(res);
    };
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const fullPath = path.resolve(PUBLIC_DIR, relPath);
    if (fullPath !== PUBLIC_DIR && !fullPath.startsWith(PUBLIC_DIR + path.sep)) {
      return sendJson(res, 403, { error: 'مسار غير مسموح' });
    }
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const realPublic = fs.realpathSync(PUBLIC_DIR);
      const realTarget = fs.realpathSync(fullPath);
      if (realTarget !== realPublic && !realTarget.startsWith(realPublic + path.sep)) {
        return sendJson(res, 403, { error: 'مسار غير مسموح' });
      }
      const ext = path.extname(realTarget).toLowerCase();
      streamStaticFile(realTarget, {
        ...SECURITY_HEADERS,
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      });
      return;
    }

    // SPA fallback to index.html
    const indexFile = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(indexFile)) {
      streamStaticFile(indexFile, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      return;
    }

    sendJson(res, 404, { error: 'الصفحة غير موجودة' });
  } catch (err) {
    if (res.destroyed || res.writableEnded) return;
    const error = normalizeUpstreamError(err);
    sendJson(res, error.status || 500, { error: error.message });
  }
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 120_000;

server.listen(cfg.PORT, cfg.HOST, () => {
  const llm = getLlmConfig();
  const tr = getTranslationConfig();
  const servers = getPublicServersMetadata();
  const availableCount = servers.filter((s) => s.available).length;
  console.log(`بيت الحكمة يعمل الآن على: http://${cfg.HOST}:${server.address().port}`);
  console.log(`وسيط المكتبة الشاملة (MCP): ${cfg.SHAMELA_MCP_URL}`);
  console.log(`السجل الأكاديمي: ${availableCount}/${servers.length} خادم متاح · ${getPublicSpecializations().length} محورًا بحثيًا (ISCED-F)`);
  console.log(`حالة LLM API: ${llm.configured ? `مفعّل (${llm.provider} / ${llm.model})` : 'غير مضبوط (أضف مفتاح LLM API على الخادم لتفعيل البحث)'}`);
  console.log(`حالة الترجمة: ${tr.configured ? `مفعّل (${tr.provider} / ${tr.model})` : 'غير مضبوط'}`);
  console.log(`الحماية: Same-Origin CSRF · Security Headers/CSP · Daily Hybrid Cap: ${cfg.DAILY_HYBRID_LIMIT || '∞'} · Daily Translate Cap: ${cfg.DAILY_TRANSLATE_LIMIT || '∞'} · Access Token: ${cfg.APP_ACCESS_TOKEN ? 'مفعّل' : 'اختياري غير مضبوط'}`);
});
