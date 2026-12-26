import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..', '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const MAX_ACTIVE_SERVERS = 5;

let envLoaded = false;

const DANGEROUS_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseEnvValue(rawVal) {
  const s = String(rawVal || '').trim();
  if (!s) return '';
  const first = s[0];
  if (first === '"' || first === "'") {
    let endIdx = -1;
    for (let i = 1; i < s.length; i++) {
      if (first === '"' && s[i] === '\\' && i + 1 < s.length) {
        i += 1;
        continue;
      }
      if (s[i] === first) {
        endIdx = i;
        break;
      }
    }
    if (endIdx !== -1) {
      const after = s.slice(endIdx + 1).trim();
      if (!after || after.startsWith('#')) {
        const inner = s.slice(1, endIdx);
        return first === '"' ? inner.replace(/\\(["\\])/g, '$1') : inner;
      }
    }
    const commentIdx = s.search(/\s+#/);
    return (commentIdx === -1 ? s : s.slice(0, commentIdx)).trim();
  }
  const commentIdx = s.search(/\s+#/);
  return (commentIdx === -1 ? s : s.slice(0, commentIdx)).trim();
}

export function applyEnvLines(rawText, targetEnv = process.env) {
  const preExisting = new Set(Object.keys(targetEnv));
  const cleanedRaw = String(rawText || '').replace(/^\uFEFF/, '');
  const lines = cleanedRaw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.replace(/^export\s+/, '');
    const eq = withoutExport.indexOf('=');
    if (eq === -1) continue;
    const key = withoutExport.slice(0, eq).trim();
    if (!key || DANGEROUS_ENV_KEYS.has(key) || preExisting.has(key)) continue;
    const value = parseEnvValue(withoutExport.slice(eq + 1));
    if (value === '' && Object.prototype.hasOwnProperty.call(targetEnv, key) && targetEnv[key] !== '') {
      continue;
    }
    targetEnv[key] = value;
  }
}

// Load optional .env file if present (zero-dependency, never logs values)
export function loadEnvOnce() {
  if (envLoaded) return;
  envLoaded = true;
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  applyEnvLines(fs.readFileSync(envPath, 'utf8'), process.env);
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

export function isAllowedLocalSidecarUrl(urlStr) {
  try {
    const u = new URL(String(urlStr || '').trim());
    return u.protocol === 'http:'
      && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
      && !u.username
      && !u.password
      && (u.pathname === '/' || u.pathname === '')
      && !u.search
      && !u.hash;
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

function parsePort(raw, fallback = 3080) {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const n = Number(trimmed);
  if (n === 0) return 0;
  if (!Number.isInteger(n) || n < 1 || n > 65535) return fallback;
  return n;
}

function parseProxyHops(raw, fallback = 1) {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 1 || n > 10) return fallback;
  return n;
}

function parseDailyCap(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function parseAutoOcrMaxPages(raw, fallback = 2) {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 0 || n > 3) return fallback;
  return n;
}

export function getOcrSidecarConfig() {
  loadEnvOnce();
  const raw = (process.env.OCR_SIDECAR_URL || '').trim();
  const url = raw && isAllowedLocalSidecarUrl(raw) ? raw.replace(/\/$/, '') : '';
  const token = String(process.env.OCR_SIDECAR_TOKEN || '').trim();
  const autoOcrMaxPages = parseAutoOcrMaxPages(process.env.AUTO_OCR_MAX_PAGES, 2);
  return { url, token, configured: Boolean(url), autoOcrMaxPages };
}

export function getServerConfig() {
  loadEnvOnce();
  const ocrSidecar = getOcrSidecarConfig();
  return {
    PORT: parsePort(process.env.PORT, 3080),
    HOST: process.env.HOST || '127.0.0.1',
    TRUST_PROXY: process.env.TRUST_PROXY === 'true',
    TRUST_PROXY_HOPS: parseProxyHops(process.env.TRUST_PROXY_HOPS, 1),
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
    OCR_SIDECAR_URL: ocrSidecar.url,
    OCR_SIDECAR_TOKEN: ocrSidecar.token,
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
