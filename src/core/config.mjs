import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..', '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const MAX_ACTIVE_SERVERS = 5;

let envLoaded = false;

// Load optional .env file if present (zero-dependency, never logs values)
export function loadEnvOnce() {
  if (envLoaded) return;
  envLoaded = true;
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) {
      process.env[key] = value;
    }
  }
}

export function isAllowedLlmBaseUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
    return false;
  } catch {
    return false;
  }
}

export function resolveConnectorBaseUrl(envVar, defaultUrl) {
  const raw = envVar ? (process.env[envVar] || '').trim() : '';
  if (raw && isAllowedLlmBaseUrl(raw)) {
    return raw.replace(/\/$/, '');
  }
  return defaultUrl.replace(/\/$/, '');
}

function parseDailyCap(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

export function getServerConfig() {
  loadEnvOnce();
  return {
    PORT: Number(process.env.PORT || 3080),
    HOST: process.env.HOST || '127.0.0.1',
    TRUST_PROXY: process.env.TRUST_PROXY === 'true',
    APP_ACCESS_TOKEN: process.env.APP_ACCESS_TOKEN || '',
    DAILY_HYBRID_LIMIT: parseDailyCap(process.env.DAILY_HYBRID_LIMIT, 200),
    DAILY_TRANSLATE_LIMIT: parseDailyCap(process.env.DAILY_TRANSLATE_LIMIT, 300),
    MAX_QUESTION_CHARS: 1000,
    MAX_ACTIVE_SERVERS,
    ALLOWED_ORIGINS: new Set(
      (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    ),
    SHAMELA_MCP_URL: resolveConnectorBaseUrl('SHAMELA_MCP_URL', 'https://mcp.shamela.ws'),
    QURAN_MCP_URL: resolveConnectorBaseUrl('QURAN_MCP_URL', 'https://quran.ai/mcp'),
    CROSSREF_MAILTO: (process.env.CROSSREF_MAILTO || '').trim(),
  };
}

function getProviderApiKeyMap() {
  return {
    deepseek: (process.env.DEEPSEEK_API_KEY || '').trim(),
    meta: (process.env.META_API_KEY || process.env.MODEL_API_KEY || '').trim(),
    openai: (process.env.OPENAI_API_KEY || '').trim(),
    gemini: (process.env.GEMINI_API_KEY || '').trim(),
    anthropic: (process.env.ANTHROPIC_API_KEY || '').trim(),
  };
}

export function getLlmConfig() {
  loadEnvOnce();
  const provider = (process.env.LLM_PROVIDER || 'deepseek').toLowerCase();
  const providerKeys = getProviderApiKeyMap();
  const explicitKey = (process.env.LLM_API_KEY || '').trim();
  const apiKey = explicitKey
    || providerKeys[provider]
    || (provider === 'compatible' ? (providerKeys.deepseek || providerKeys.meta || providerKeys.openai || '') : '');
  const defaultModels = {
    deepseek: 'deepseek-flash',
    meta: 'muse-ember-1.1',
    openai: 'gpt-4.1-mini',
    gemini: 'gemini-2.5-flash',
    anthropic: 'claude-sonnet-4-5',
    compatible: 'deepseek-flash',
  };
  const defaultBaseUrls = {
    deepseek: 'https://api.deepseek.com',
    meta: 'https://api.meta.ai/v1',
    openai: 'https://api.openai.com/v1',
    compatible: 'https://api.deepseek.com',
  };
  const model = process.env.LLM_MODEL || defaultModels[provider] || defaultModels.deepseek;
  const baseUrl = (process.env.LLM_BASE_URL || defaultBaseUrls[provider] || 'https://api.deepseek.com').replace(/\/$/, '');
  const reasoningEffort = (process.env.LLM_REASONING_EFFORT || '').trim();
  return { provider, configured: Boolean(apiKey), apiKey, model, baseUrl, reasoningEffort };
}

export function getTranslationConfig() {
  loadEnvOnce();
  const base = getLlmConfig();
  const providerKeys = getProviderApiKeyMap();
  const provider = (process.env.TRANSLATION_PROVIDER || base.provider).toLowerCase();
  const apiKey = (process.env.TRANSLATION_API_KEY || '').trim()
    || (provider === base.provider ? base.apiKey : (providerKeys[provider] || ''));
  const defaultModels = {
    deepseek: 'deepseek-flash',
    meta: 'muse-ember-1.1',
    openai: 'gpt-4.1-mini',
    gemini: 'gemini-2.5-flash',
    anthropic: 'claude-sonnet-4-5',
    compatible: base.model,
  };
  const defaultBaseUrls = {
    deepseek: 'https://api.deepseek.com',
    meta: 'https://api.meta.ai/v1',
    openai: 'https://api.openai.com/v1',
    compatible: base.baseUrl,
  };
  const model = process.env.TRANSLATION_MODEL
    || (provider === base.provider ? base.model : (defaultModels[provider] || base.model));
  const rawBaseUrl = process.env.TRANSLATION_BASE_URL
    || (provider === base.provider ? base.baseUrl : (defaultBaseUrls[provider] || base.baseUrl));
  const baseUrl = rawBaseUrl.replace(/\/$/, '');
  const reasoningEffort = (process.env.TRANSLATION_REASONING_EFFORT || '').trim();
  return {
    provider,
    configured: Boolean(apiKey),
    apiKey,
    model,
    baseUrl,
    reasoningEffort,
  };
}
