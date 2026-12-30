import test from 'node:test';
import assert from 'node:assert/strict';
import { selectGeneralResearchServers } from '../src/domains/general-router.mjs';
import { resolveActiveServers } from '../src/servers/registry.mjs';
import { resetConnectorResilience } from '../src/servers/connector-kit.mjs';
import { runHybridAgent } from '../src/agent/research-agent.mjs';

const KEYLESS_SERVER_SET = new Set([
  'shamela', 'quran_mcp', 'doaj', 'openaire', 'hal', 'wikipedia', 'wikisource_ar', 'wikisource_en', 'wikibooks',
  'arxiv', 'nvd', 'osti', 'pubchem', 'gbif', 'usgs', 'europepmc', 'clinicaltrials', 'openfda',
  'eric', 'worldbank', 'met_museum', 'gutenberg', 'turath', 'internet_archive', 'libretexts', 'openstax',
]);

async function withTempEnv(overrides, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('selectGeneralResearchServers auto-routes bilingual questions across all 28 sources within MAX_ACTIVE_SERVERS', () => {
  const general = selectGeneralResearchServers('ما هي أكبر جزيرة في العالم ولماذا سُميت كذلك؟', { availableServerIds: KEYLESS_SERVER_SET });
  assert.equal(general.isFallbackGeneral, true);
  assert.ok(general.serverIds.length <= 5 && general.serverIds.length >= 4);
  assert.ok(general.serverIds.includes('wikipedia'));
  assert.ok(general.serverIds.includes('openaire'));
  assert.ok(general.serverIds.includes('doaj'));
  assert.ok(!general.serverIds.includes('openalex'));

  const ai = selectGeneralResearchServers('آلية الانتباه الذاتي في المحوّلات Transformers', { availableServerIds: KEYLESS_SERVER_SET });
  assert.ok(ai.serverIds.includes('wikipedia'));
  assert.ok(ai.serverIds.includes('arxiv'));
  assert.ok(ai.serverIds.length <= 5);
  assert.ok(ai.matchedDomains.includes('الحوسبة والذكاء الاصطناعي'));

  const med = selectGeneralResearchServers('أثر الميتفورمين وجرعته على مقاومة الإنسولين', { availableServerIds: KEYLESS_SERVER_SET });
  assert.ok(med.serverIds.includes('wikipedia'));
  assert.ok(med.serverIds.includes('europepmc'));
  assert.ok(med.serverIds.includes('openfda'));
  assert.ok(med.serverIds.length <= 5);

  const sharia = selectGeneralResearchServers('تفسير آية الكرسي وأحكام الوقف في الفقه الإسلامي', { availableServerIds: KEYLESS_SERVER_SET });
  assert.ok(sharia.serverIds.includes('quran_mcp'));
  assert.ok(sharia.serverIds.includes('shamela'));
  assert.ok(sharia.serverIds.includes('wikipedia'));

  const geo = selectGeneralResearchServers('ما أسباب الزلازل التكتونية والبراكين؟', { availableServerIds: KEYLESS_SERVER_SET });
  assert.ok(geo.serverIds.includes('usgs'));
  assert.ok(geo.serverIds.includes('wikipedia'));

  const withOpenAlex = selectGeneralResearchServers('global inflation trends', {
    availableServerIds: new Set([...KEYLESS_SERVER_SET, 'openalex']),
  });
  assert.ok(withOpenAlex.serverIds.includes('worldbank'));
  assert.ok(withOpenAlex.serverIds.includes('openalex'));
  assert.ok(withOpenAlex.serverIds.length <= 5);

  const aiNoArtBleed = selectGeneralResearchServers('artificial intelligence benchmark', { availableServerIds: KEYLESS_SERVER_SET });
  assert.ok(aiNoArtBleed.serverIds.includes('arxiv'));
  assert.ok(!aiNoArtBleed.serverIds.includes('met_museum'));

  const econNoFalseMatch = selectGeneralResearchServers('حجم السوق وسعر الصرف في الاقتصاد الكلي', { availableServerIds: KEYLESS_SERVER_SET });
  assert.ok(econNoFalseMatch.serverIds.includes('worldbank'));
  assert.ok(!econNoFalseMatch.serverIds.includes('shamela'));
  assert.ok(!econNoFalseMatch.serverIds.includes('europepmc'));
});

test('resolveActiveServers supports generalMode while preserving backward compatibility and custom stack priority', () => {
  const legacy = resolveActiveServers({});
  assert.equal(legacy.isGeneralMode, false);
  assert.deepEqual(legacy.servers.map((s) => s.id), ['shamela']);

  const routed = resolveActiveServers({
    generalMode: true,
    question: 'CVE-2024 vulnerability in Linux kernel security',
  });
  assert.equal(routed.isGeneralMode, true);
  assert.equal(routed.specialization, null);
  const ids = routed.servers.map((s) => s.id);
  assert.ok(ids.includes('wikipedia'));
  assert.ok(ids.includes('nvd'));
  assert.ok(ids.includes('arxiv'));
  assert.ok(ids.length <= 5);

  const customOverride = resolveActiveServers({
    generalMode: true,
    serverIds: ['worldbank', 'doaj'],
    question: 'quantum gravity',
  });
  assert.equal(customOverride.isCustomStack, true);
  assert.equal(customOverride.isGeneralMode, false);
  assert.deepEqual(customOverride.servers.map((s) => s.id), ['worldbank', 'doaj']);
});

test('runHybridAgent executes General Research Mode with auto-selected servers and verified citations', async () => {
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  let dsStep = 0;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('ar.wikipedia.org/w/api.php') || u.includes('en.wikipedia.org/w/api.php')) {
      return new Response(JSON.stringify({
        query: {
          searchinfo: { totalhits: 1 },
          search: [{ pageid: 42, title: 'Transformer (deep learning architecture)', snippet: 'A transformer is a deep learning architecture based on self-attention.' }],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('api.deepseek.com')) {
      dsStep += 1;
      if (dsStep === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'g1', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'wikipedia', query: 'Transformer self-attention', lang: 'en', limit: 3 }) } },
              ],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: 'تعتمد معمارية المحوّلات على آلية الانتباه الذاتي [Transformer (deep learning architecture)](https://en.wikipedia.org/wiki/Transformer_%28deep_learning_architecture%29).',
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not Found', { status: 404 });
  };

  try {
    const result = await withTempEnv({
      LLM_PROVIDER: 'deepseek',
      DEEPSEEK_API_KEY: 'offline-ds-general-test',
      LLM_MODEL: 'deepseek-flash',
    }, () => runHybridAgent({
      question: 'اشرح آلية الانتباه الذاتي في المحوّلات Transformers',
      options: { generalMode: true },
    }));

    assert.equal(result.generalMode, true);
    assert.equal(result.specialization, null);
    assert.ok(result.generalDomains.includes('الحوسبة والذكاء الاصطناعي'));
    assert.ok(result.activeServers.some((s) => s.id === 'wikipedia'));
    assert.ok(result.activeServers.some((s) => s.id === 'arxiv'));
    assert.equal(result.verification.allVerified, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});
