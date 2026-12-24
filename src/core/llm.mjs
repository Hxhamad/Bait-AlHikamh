import { isAllowedLlmBaseUrl } from './config.mjs';
import { normalizeUpstreamError, waitForUpstreamRetry, withUpstreamTimeout } from './http-utils.mjs';

export async function fetchLlmJson(url, init, { apiKey, providerLabel, signal, timeoutMs }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await withUpstreamTimeout(signal, timeoutMs, async (requestSignal) => {
        const res = await fetch(url, { ...init, signal: requestSignal });
        const text = await res.text();
        let data;
        try {
          data = JSON.parse(text);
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
      if (attempt === 0 && !signal?.aborted && (err?.status === 429 || err?.status === 503)) {
        await waitForUpstreamRetry(Math.min(err.retryAfterMs || 750, 3_000), signal);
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
  temperature = 0.2,
  signal,
  timeoutMs = 75_000,
}) {
  if (!isAllowedLlmBaseUrl(baseUrl)) {
    throw new Error('رابط مزوّد LLM يجب أن يستخدم HTTPS (أو localhost للتشغيل المحلي).');
  }
  const payload = {
    model,
    messages,
    ...(tools && tools.length ? { tools, tool_choice: toolChoice } : {}),
  };
  // DeepSeek thinking mode ignores/clamps temperature < 0.95; only set low temp for non-DeepSeek endpoints
  if (provider !== 'deepseek' && temperature !== null && temperature !== undefined) {
    payload.temperature = temperature;
  }
  if (reasoningEffort) {
    payload.reasoning_effort = reasoningEffort;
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
