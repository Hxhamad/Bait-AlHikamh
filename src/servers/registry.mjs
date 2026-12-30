import { createLruCache } from '../core/cache.mjs';
import { MAX_ACTIVE_SERVERS } from '../core/config.mjs';
import { getSpecializationById } from '../domains/isced.mjs';
import { selectGeneralResearchServers } from '../domains/general-router.mjs';
import { shamelaConnector } from './shamela.mjs';
import { quranMcpConnector } from './quran-mcp.mjs';
import { backboneConnectors } from './academic-backbone.mjs';
import { stemConnectors } from './stem-connectors.mjs';
import { healthConnectors } from './health-connectors.mjs';
import { humanitiesSocialConnectors } from './humanities-social.mjs';
import { fulltextConnectors } from './fulltext-connectors.mjs';
import { bookConnectors } from './book-connectors.mjs';
import { textbookConnectors } from './textbook-connectors.mjs';

export { MAX_ACTIVE_SERVERS };

const connectorCache = createLruCache(300);

const ALL_CONNECTORS = [
  shamelaConnector,
  quranMcpConnector,
  ...backboneConnectors,
  ...stemConnectors,
  ...healthConnectors,
  ...humanitiesSocialConnectors,
  ...bookConnectors,
  ...textbookConnectors,
  ...fulltextConnectors,
];

const SERVER_MAP = new Map(ALL_CONNECTORS.map((c) => [c.id, c]));

export function getAllServers() {
  return ALL_CONNECTORS;
}

export function getServerById(id) {
  if (!id || typeof id !== 'string') return null;
  return SERVER_MAP.get(id.trim()) || null;
}

export function getPublicServersMetadata() {
  return ALL_CONNECTORS.map((c) => ({
    id: c.id,
    nameAr: c.nameAr,
    groupAr: c.groupAr,
    transport: c.transport,
    languages: [...c.languages],
    needsKey: Boolean(c.needsKey),
    envKeyName: c.envKeyName || null,
    optionalKeyEnvName: c.optionalKeyEnvName || null,
    available: Boolean(c.isAvailable()),
    supportsOpen: Boolean(c.supportsOpen),
    supportedFilters: Array.isArray(c.supportedFilters) ? [...c.supportedFilters] : ['difficulty'],
    rateLimitNote: c.rateLimitNote,
    allowedCitationPatterns: c.allowedCitationPatterns.map((re) => re.source),
  }));
}

export function resolveActiveServers({ specialization = '', serverIds = null, generalMode = false, question = '' } = {}) {
  const spec = getSpecializationById(specialization);

  // Explicit custom server stack takes priority and is completely independent of specializations
  if (Array.isArray(serverIds) && serverIds.length > 0) {
    const deduped = [...new Set(serverIds.map((id) => String(id || '').trim()).filter(Boolean))];
    if (deduped.length > MAX_ACTIVE_SERVERS) {
      throw Object.assign(
        new Error(`الحد الأقصى للخوادم النشطة في الاستعلام الواحد هو ${MAX_ACTIVE_SERVERS} خوادم للحفاظ على السرعة وجودة الإحالات.`),
        { status: 400, code: 'TOO_MANY_SERVERS' }
      );
    }
    const resolved = [];
    for (const id of deduped) {
      const server = getServerById(id);
      if (!server) {
        throw Object.assign(new Error(`خادم غير معروف في السجل: ${id.slice(0, 40)}`), { status: 400, code: 'UNKNOWN_SERVER' });
      }
      if (!server.isAvailable()) {
        throw Object.assign(
          new Error(`الخادم «${server.nameAr}» غير مفعّل حاليًا لأنه يتطلب ضبط ${server.envKeyName} على الخادم.`),
          { status: 400, code: 'SERVER_UNAVAILABLE' }
        );
      }
      resolved.push(server);
    }
    return { specialization: spec, servers: resolved, isCustomStack: true, isGeneralMode: false, generalDomains: [] };
  }

  // Smart General Research Mode: auto-routes across all available open sources by question signals
  if (generalMode === true) {
    const availableIds = new Set(ALL_CONNECTORS.filter((c) => c.isAvailable()).map((c) => c.id));
    const routed = selectGeneralResearchServers(question, { availableServerIds: availableIds, maxActive: MAX_ACTIVE_SERVERS });
    const routedServers = routed.serverIds.map((id) => getServerById(id)).filter((s) => s && s.isAvailable());
    return {
      specialization: null,
      servers: routedServers.length ? routedServers : [shamelaConnector],
      isCustomStack: false,
      isGeneralMode: true,
      generalDomains: routed.matchedDomains,
    };
  }

  // Specialization preset
  if (spec) {
    const presetServers = spec.defaultServerIds
      .map((id) => getServerById(id))
      .filter((s) => s && s.isAvailable())
      .slice(0, MAX_ACTIVE_SERVERS);
    return {
      specialization: spec,
      servers: presetServers.length ? presetServers : [shamelaConnector],
      isCustomStack: false,
      isGeneralMode: false,
      generalDomains: [],
    };
  }

  // Default backward-compatible mode: Shamela only
  return { specialization: null, servers: [shamelaConnector], isCustomStack: false, isGeneralMode: false, generalDomains: [] };
}

export function getAllowedPatternsForServers(serversOrIds = []) {
  const patterns = [];
  for (const entry of serversOrIds) {
    const s = typeof entry === 'string' ? getServerById(entry) : entry;
    if (!s?.allowedCitationPatterns) continue;
    for (const re of s.allowedCitationPatterns) patterns.push(re);
  }
  return patterns.length ? patterns : [...shamelaConnector.allowedCitationPatterns];
}

export async function executeConnectorSearch(serverId, { query, limit = 5, lang = null, filters = {}, signal } = {}) {
  const server = getServerById(serverId);
  if (!server) throw Object.assign(new Error(`خادم غير معروف: ${serverId}`), { status: 400 });
  if (!server.isAvailable()) {
    throw Object.assign(new Error(`الخادم «${server.nameAr}» غير مفعّل بدون ${server.envKeyName}.`), { status: 400 });
  }
  if (typeof server.search !== 'function') {
    throw Object.assign(new Error(`الخادم «${server.nameAr}» يُستدعى عبر أدوات MCP المخصّصة فقط.`), { status: 400 });
  }
  return server.search({
    query,
    limit: Math.min(Math.max(Number(limit) || 5, 1), 8),
    lang,
    filters,
    signal,
    cache: connectorCache,
  });
}

export async function executeConnectorOpen(serverId, { id, query = '', signal } = {}) {
  const server = getServerById(serverId);
  if (!server) throw Object.assign(new Error(`خادم غير معروف: ${serverId}`), { status: 400 });
  if (!server.isAvailable()) {
    throw Object.assign(new Error(`الخادم «${server.nameAr}» غير مفعّل بدون ${server.envKeyName}.`), { status: 400 });
  }
  if (!server.supportsOpen || typeof server.open !== 'function') {
    throw Object.assign(new Error(`الخادم «${server.nameAr}» لا يدعم فتح نص موسّع إضافي؛ استخدم رابط المصدر الأصلي.`), { status: 400 });
  }
  return server.open({ id, query, signal, cache: connectorCache });
}
