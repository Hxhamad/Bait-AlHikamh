import { isAllowedLlmBaseUrl } from './config.mjs';
import {
  normalizeUpstreamError,
  readResponseTextWithLimit,
  waitForUpstreamRetry,
  withUpstreamTimeout,
} from './http-utils.mjs';

const LLM_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;

export async function fetchLlmJson(url, init, { apiKey, providerLabel, signal, timeoutMs }) {
  const deadline = Date.now() + Math.max(1_000, Number(timeoutMs) || 60_000);
  for (let attempt = 0; attempt < 2; attempt++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw Object.assign(new Error('انقطع الاتصال أو انتهت مهلة الطلب مؤقتًا. أعد المحاولة بعد لحظات.'), { status: 504 });
    }
    try {
      return await withUpstreamTimeout(signal, remainingMs, async (requestSignal) => {
        const res = await fetch(url, { ...init, redirect: 'manual', signal: requestSignal });
        if (res.status >= 300 && res.status < 400) {
          await res.body?.cancel?.().catch(() => {});
          throw Object.assign(new Error(`رُفضت إعادة التوجيه من ${providerLabel} لحماية بيانات الاعتماد.`), {
            status: 502,
            code: 'DISALLOWED_REDIRECT',
          });
        }
        const { text } = await readResponseTextWithLimit(res, LLM_RESPONSE_MAX_BYTES, { truncate: false });
        let data;
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          data = {};
        }
        if (!res.ok) {
          const retryHeader = Number(res.headers.get('retry-after'));
          const retryAfterMs = Number.isFinite(retryHeader) && retryHeader > 0
            ? Math.min(retryHeader * 1000, 3_000)
            : 750;
          throw Object.assign(new Error(data?.error?.message || `خطأ من ${providerLabel} (${res.status})`), {
            status: res.status,
            retryAfterMs,
          });
        }
        return data;
      });
    } catch (err) {
      const budgetLeft = deadline - Date.now();
      if (attempt === 0 && !signal?.aborted && (err?.status === 429 || err?.status === 503) && budgetLeft > 1_500) {
        const waitMs = Math.min(err.retryAfterMs || 750, 3_000, Math.max(0, budgetLeft - 1_000));
        await waitForUpstreamRetry(waitMs, signal);
        continue;
      }
      const error = normalizeUpstreamError(err, apiKey);
      if (error.status || signal?.aborted) throw error;
      throw Object.assign(new Error('تعذّر الاتصال بمزوّد الذكاء الاصطناعي مؤقتًا. أعد المحاولة بعد لحظات.'), { status: 502 });
    }
  }
}

export async function callOpenAiCompatible({
  provider,
  baseUrl,
  apiKey,
  model,
  messages,
  tools,
  toolChoice = 'auto',
  reasoningEffort = '',
  maxCompletionTokens = null,
  temperature = 0.2,
  signal,
  timeoutMs = 75_000,
}) {
  if (!isAllowedLlmBaseUrl(baseUrl)) {
    throw new Error('رابط مزوّد LLM يجب أن يستخدم HTTPS (أو localhost للتشغيل المحلي).');
  }
  // Meta Chat Completions only accepts tool_choice: "auto" and rejects "none" with HTTP 400
  const includeTools = Array.isArray(tools) && tools.length > 0 && !(provider === 'meta' && toolChoice === 'none');
  const payload = {
    model,
    messages,
    ...(includeTools ? { tools, tool_choice: toolChoice } : {}),
  };
  // DeepSeek thinking mode ignores temperature < 0.95 and Meta recommends leaving temperature unset
  if (provider !== 'deepseek' && provider !== 'meta' && temperature !== null && temperature !== undefined) {
    payload.temperature = temperature;
  }
  // Meta Muse reasoning models always reason and reject reasoning_effort: "none" with HTTP 400
  const normalizedEffort = provider === 'meta' && reasoningEffort === 'none' ? 'minimal' : reasoningEffort;
  if (normalizedEffort) {
    payload.reasoning_effort = normalizedEffort;
  }
  if (Number.isInteger(maxCompletionTokens) && maxCompletionTokens > 0) {
    payload.max_completion_tokens = maxCompletionTokens;
  }
  const data = await fetchLlmJson(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  }, { apiKey, providerLabel: 'مزوّد LLM', signal, timeoutMs });
  const msg = data?.choices?.[0]?.message || {};
  return {
    content: msg.content || '',
    toolCalls: (msg.tool_calls || []).map((tc) => ({
      id: tc.id,
      name: tc.function?.name,
      arguments: (() => {
        try { return JSON.parse(tc.function?.arguments || '{}'); } catch { return {}; }
      })(),
    })),
    rawAssistantMessage: msg,
  };
}

export async function callGeminiText({
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  signal,
  timeoutMs = 60_000,
}) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const gData = await fetchLlmJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { temperature },
    }),
  }, { apiKey, providerLabel: 'Gemini', signal, timeoutMs });
  return gData?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
}

export async function callAnthropicText({
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  temperature = 0.2,
  maxTokens = 2048,
  signal,
  timeoutMs = 60_000,
}) {
  const aData = await fetchLlmJson('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system: systemPrompt,
      temperature,
      messages: [{ role: 'user', content: userPrompt }],
    }),
  }, { apiKey, providerLabel: 'Anthropic', signal, timeoutMs });
  return (aData?.content || []).map((b) => b.text || '').join('');
}
