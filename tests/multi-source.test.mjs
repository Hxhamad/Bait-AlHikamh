import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { encodeUrlParens, verifyCitationsInText } from '../src/core/citations.mjs';
import { sanitizeErrorText } from '../src/core/http-utils.mjs';
import { getSpecializationById, ISCED_SPECIALIZATIONS } from '../src/domains/isced.mjs';
import { openaireConnector } from '../src/servers/academic-backbone.mjs';
import { europepmcConnector, whoGhoConnector } from '../src/servers/health-connectors.mjs';
import { arxivConnector, usgsConnector } from '../src/servers/stem-connectors.mjs';

const host = '127.0.0.1';
const timeoutMs = 10_000;
const accessToken = 'multi-source-test-token';
const accessHeaders = { 'X-Access-Token': accessToken };
const appChildren = [];
let mockServer;
let mockUrl;
let appNoKeysPort;
let appFullPort;
let translateUpstreamHits = 0;
let lastTranslateBody = null;
let capturedAgentSystemPrompt = '';
let capturedAgentTools = [];
let quranLastTafsirArgs = null;
let lastArxivSearchQuery = '';
let lastWhoOpenQuery = '';
let shamelaFailToolsList = false;
let llmMode = 'default';

const EXPECTED_21_LABELS = [
  'البرامج العامة والمهارات الأكاديمية',
  'التربية، المناهج، التعليم الخاص وتقنيات التعليم',
  'اللغات واللسانيات والآداب والترجمة',
  'الفنون والتصميم وتاريخ الفن',
  'التاريخ والآثار والمخطوطات',
  'الشريعة والدراسات الإسلامية والأديان المقارنة',
  'الاجتماع وعلم النفس والعلوم السياسية والخدمة الاجتماعية',
  'الإعلام والصحافة والمكتبات والمعلومات',
  'الاقتصاد والمالية والمحاسبة والإدارة والتسويق والتمويل الإسلامي',
  'القانون والأنظمة والملكية الفكرية',
  'الرياضيات والإحصاء والفيزياء والفلك',
  'الكيمياء والكيمياء الحيوية والمواد',
  'الأحياء والبيئة والجيولوجيا والمناخ والجغرافيا الطبيعية',
  'الحوسبة والذكاء الاصطناعي ونظم المعلومات والأمن السيبراني',
  'الهندسة والتصنيع والطيران والاتصالات والعمارة والبناء',
  'البترول والطاقة والتعدين والهندسة الكيميائية',
  'الزراعة والغابات والثروة السمكية والأغذية والطب البيطري',
  'الطب وطب الأسنان والصيدلة والمختبرات',
  'التمريض والتأهيل والصحة العامة والرعاية',
  'السياحة والضيافة والرياضة',
  'النقل والخدمات اللوجستية والسلامة والخدمات العامة',
];

function sendJson(res, body, status = 200, contentType = 'application/json') {
  res.writeHead(status, { 'Content-Type': contentType });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readAppPort(stdout) {
  const lines = createInterface({ input: stdout });
  const timer = setTimeout(() => lines.close(), timeoutMs);
  try {
    for await (const line of lines) {
      const m = line.match(/http:\/\/127\.0\.0\.1:([1-9]\d*)$/);
      if (m) return Number(m[1]);
    }
    throw new Error('Server did not emit its loopback URL.');
  } finally {
    clearTimeout(timer);
    lines.close();
    stdout.resume();
  }
}

async function handleMockRequest(req, res) {
  const u = new URL(req.url || '/', `http://${host}`);
  let raw = '';
  req.setEncoding('utf8');
  for await (const chunk of req) raw += chunk;

  // 1. Shamela MCP mock
  if (u.pathname === '/shamela') {
    const body = JSON.parse(raw || '{}');
    if (body.method === 'initialize') {
      return sendJson(res, { jsonrpc: '2.0', id: body.id, result: { serverInfo: { title: 'الشاملة Mock', version: '8.1.0' } } });
    }
    if (body.method === 'tools/list') {
      if (shamelaFailToolsList) {
        return sendJson(res, { error: 'upstream bad gateway' }, 502);
      }
      return sendJson(res, { jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'shamela_find', description: 'find', inputSchema: { type: 'object', properties: {} } }] } });
    }
    return sendJson(res, { jsonrpc: '2.0', id: body.id, result: { structuredContent: { layers: [], evidence: { sources: [] } } } });
  }

  // 2. Quran MCP mock (real edition-keyed object shape)
  if (u.pathname === '/quran-mcp') {
    const body = JSON.parse(raw || '{}');
    if (body.params?.name === 'search_quran') {
      return sendJson(res, {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ results: [{ surah: 2, ayah: 153, ayah_key: '2:153', text: 'يَـٰٓأَيُّهَا ٱلَّذِينَ ءَامَنُوا۟ ٱسْتَعِينُوا۟ بِٱلصَّبْرِ وَٱلصَّلَوٰةِ' }] }) }],
        },
      });
    }
    if (body.params?.name === 'fetch_quran') {
      return sendJson(res, {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ayahs: ['2:153'],
              results: {
                'ar-uthmani-hafs': [{ ayah: '2:153', text: 'فَٱصْبِرْ صَبْرًا جَمِيلًا' }],
              },
            }),
          }],
        },
      });
    }
    quranLastTafsirArgs = body.params?.arguments || null;
    if (!quranLastTafsirArgs?.editions) {
      return sendJson(res, {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: '[invalid_request] ayahs and editions are required unless continuation is provided' }],
        },
      });
    }
    return sendJson(res, {
      jsonrpc: '2.0',
      id: body.id,
      result: {
        content: [{
          type: 'text',
          text: JSON.stringify({
            ayahs: ['2:153'],
            results: {
              'ar-al-wasit': [{ ayahs: ['2:153'], range: '2:153', text: 'تفسير الصبر الجميل من الوسيط.' }],
            },
          }),
        }],
      },
    });
  }

  // 3. Europe PMC mock (search + fullTextXML)
  if (u.pathname === '/europepmc/search') {
    return sendJson(res, {
      hitCount: 1,
      resultList: {
        result: [{
          id: '12345678',
          source: 'MED',
          pmcid: 'PMC999999',
          pmid: '12345678',
          doi: '10.1000/test.epmc',
          title: 'Metformin Effects on Insulin Resistance',
          authorString: 'Al-Harbi A, Smith B.',
          pubYear: '2026',
          journalTitle: 'Open Medicine Journal',
          isOpenAccess: 'Y',
          abstractText: 'Metformin reduced HOMA-IR by 24.5% (p=0.002, 95% CI 18.1-30.9).',
        }],
      },
    });
  }
  if (u.pathname === '/europepmc/PMC999999/fullTextXML') {
    return sendJson(res, '<article><article-title>Metformin Effects on Insulin Resistance</article-title><abstract>Full OA abstract (p=0.002).</abstract><body><p>Randomized cohort n=120 patients.</p></body></article>', 200, 'application/xml');
  }

  // 4. PubMed mock returning 429 to verify graceful degradation!
  if (u.pathname.startsWith('/pubmed/')) {
    return sendJson(res, { error: 'rate limited' }, 429);
  }

  // 5. arXiv Atom XML mock (captures search_query and supports classic slash id_list)
  if (u.pathname === '/arxiv') {
    lastArxivSearchQuery = u.searchParams.get('search_query') || '';
    const idList = u.searchParams.get('id_list') || '';
    const entryId = idList ? `http://arxiv.org/abs/${idList}` : 'http://arxiv.org/abs/math/0601001v1';
    return sendJson(res, `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <id>${entryId}</id>
          <published>2026-01-10T00:00:00Z</published>
          <title>Attention Mechanisms Survey</title>
          <summary>Self-attention scales quadratically with sequence length.</summary>
          <author><name>Jane Doe</name></author>
        </entry>
      </feed>`, 200, 'application/atom+xml');
  }

  // 5b. OpenAIRE v2 mock (ID containing :: without DOI)
  if (u.pathname === '/openaire/graph/v2/researchProducts') {
    return sendJson(res, {
      header: { numFound: 1 },
      results: [{
        id: 'openaire____::3bc409f10248abcd1234',
        mainTitle: 'Transformer Architectures for Arabic',
        descriptions: ['OpenAIRE research product without DOI.'],
        publicationDate: '2026-03-01',
        authors: [{ fullName: 'Sara Ali' }],
        pids: [],
        instances: [],
      }],
    });
  }

  // 5c. USGS mock (ignores page_size and returns 15 rows)
  if (u.pathname === '/usgs' || u.pathname === '/usgs/') {
    const records = Array.from({ length: 15 }, (_, idx) => ({
      indexId: `usgs-${idx + 1}`,
      title: `Seismic Survey Report ${idx + 1}`,
      publicationYear: 2025,
      docAbstract: `Report abstract ${idx + 1}`,
    }));
    return sendJson(res, { records });
  }

  // 5d. WHO GHO mock (captures $orderby)
  if (u.pathname === '/who/MALARIA_1STLINE_TREATED') {
    lastWhoOpenQuery = u.search;
    return sendJson(res, {
      value: [
        { SpatialDim: 'SAU', TimeDim: 2025, Value: '98.1' },
        { SpatialDim: 'EGY', TimeDim: 2024, Value: '95.4' },
      ],
    });
  }

  // 6. ERIC JSON-as-text/plain mock
  if (u.pathname === '/eric') {
    return sendJson(res, JSON.stringify({
      response: {
        numFound: 1,
        docs: [{ id: 'ED500239', title: 'Understanding Curriculum', author: ['Hewitt, T.'], description: 'A foundational curriculum text.', publicationdateyear: 2024 }],
      },
    }), 200, 'text/plain');
  }

  // 7. World Bank v3 mock (normalizes http:// to https://)
  if (u.pathname === '/worldbank') {
    return sendJson(res, JSON.stringify({
      total: 1,
      documents: {
        D1: { id: '32426766', display_title: 'Islamic Finance and Inclusion', url: 'http://documents.worldbank.org/curated/en/834381601013056532', docdt: '2025-05-01', abstracts: { 'cdata!': 'Report on Sukuk and financial inclusion.' } },
      },
    }), 200, 'text/plain');
  }

  // 8. NVD CVE 2.0 mock
  if (u.pathname === '/nvd') {
    return sendJson(res, {
      totalResults: 1,
      vulnerabilities: [{
        cve: {
          id: 'CVE-2026-0001',
          published: '2026-02-01T00:00:00.000',
          descriptions: [{ lang: 'en', value: 'Buffer overflow in example parser.' }],
          metrics: { cvssMetricV31: [{ cvssData: { version: '3.1', baseScore: 9.8, baseSeverity: 'CRITICAL' } }] },
        },
      }],
    });
  }

  // 9. Met Museum v1.1 mock
  if (u.pathname === '/met/v1.1/search') {
    return sendJson(res, { total: 1, objectIDs: [383962] });
  }
  if (u.pathname === '/met/v1/objects/383962') {
    return sendJson(res, { objectID: 383962, title: 'Islamic Astrolabe', department: 'Islamic Art', objectDate: '14th century', medium: 'Brass', isPublicDomain: true });
  }

  // 10. Translation LLM mock
  if (u.pathname === '/translate-llm/chat/completions') {
    translateUpstreamHits += 1;
    lastTranslateBody = JSON.parse(raw || '{}');
    const content = JSON.stringify({
      translatedTitle: 'آثار الميتفورمين على مقاومة الإنسولين',
      translatedText: 'خفض الميتفورمين مؤشر HOMA-IR بنسبة 24.5% (p=0.002، فترة الثقة 95% بين 18.1-30.9).',
    });
    return sendJson(res, { choices: [{ message: { role: 'assistant', content } }] });
  }

  // 11. Main Research LLM mock
  if (u.pathname === '/llm/chat/completions') {
    const body = JSON.parse(raw || '{}');
    const sys = body.messages.find((m) => m.role === 'system')?.content || '';
    const toolTurns = body.messages.filter((m) => m.role === 'tool').length;

    if (llmMode === 'merge_open') {
      if (toolTurns === 0) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'tc-s', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'europepmc', query: 'metformin', limit: 2 }) } },
              ],
            },
          }],
        });
      }
      if (toolTurns === 1) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'tc-o', type: 'function', function: { name: 'academic_open', arguments: JSON.stringify({ server: 'europepmc', id: 'PMC999999' }) } },
              ],
            },
          }],
        });
      }
      return sendJson(res, {
        choices: [{ message: { role: 'assistant', content: 'تم فتح النص الكامل [Metformin Study](https://europepmc.org/article/PMC/PMC999999).' } }],
      });
    }

    if (llmMode === 'shamela_fail') {
      if (toolTurns === 0) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'tc-epmc2', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'europepmc', query: 'metformin', limit: 2 }) } },
              ],
            },
          }],
        });
      }
      return sendJson(res, {
        choices: [{ message: { role: 'assistant', content: 'نجح البحث البديل [Metformin Study](https://europepmc.org/article/PMC/PMC999999).' } }],
      });
    }

    if (toolTurns === 0) {
      capturedAgentSystemPrompt = sys;
      capturedAgentTools = (body.tools || []).map((t) => t.function?.name);
      return sendJson(res, {
        choices: [{
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'tc-epmc', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'europepmc', query: 'metformin insulin resistance', limit: 3 }) } },
              { id: 'tc-pm', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'pubmed', query: 'metformin insulin resistance', limit: 3 }) } },
              { id: 'tc-arx', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'arxiv', query: 'attention transformer', limit: 2 }) } },
            ],
          },
        }],
      });
    }
    const toolMsgs = body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
    assert.ok(toolMsgs.some((c) => c.includes('<external_source_data server="europepmc">')));
    const answer = [
      'أظهرت دراسة منشورة أن الميتفورمين خفّض مقاومة الإنسولين بنسبة 24.5% (p=0.002) [Metformin Study (2026)](https://europepmc.org/article/PMC/PMC999999).',
      'ولأغراض التحقّق المرجعي، هذه إحالة مزيفة غير مسموحة [Bad](javascript:alert(1)) وإحالة لم تُرجَع من الأدوات [Fake](https://pubmed.ncbi.nlm.nih.gov/99999999/).',
    ].join(' ');
    return sendJson(res, { choices: [{ message: { role: 'assistant', content: answer } }] });
  }

  return sendJson(res, { error: `Unmocked path: ${u.pathname}` }, 404);
}

async function startServer(extraEnv = {}) {
  const child = spawn(process.execPath, ['server.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: host,
      PORT: '0',
      SHAMELA_MCP_URL: `${mockUrl}/shamela`,
      QURAN_MCP_URL: `${mockUrl}/quran-mcp`,
      EUROPEPMC_API_URL: `${mockUrl}/europepmc`,
      PUBMED_API_URL: `${mockUrl}/pubmed`,
      ARXIV_API_URL: `${mockUrl}/arxiv`,
      ERIC_API_URL: `${mockUrl}/eric`,
      WORLDBANK_API_URL: `${mockUrl}/worldbank`,
      NVD_API_URL: `${mockUrl}/nvd`,
      MET_API_URL: `${mockUrl}/met`,
      LLM_BASE_URL: `${mockUrl}/llm`,
      LLM_PROVIDER: 'compatible',
      OPENALEX_API_KEY: '',
      SEMANTIC_SCHOLAR_API_KEY: '',
      COURTLISTENER_API_KEY: '',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  appChildren.push(child);
  await once(child, 'spawn');
  return readAppPort(child.stdout);
}

function request(port, path, { body, headers = {}, method = body === undefined ? 'GET' : 'POST' } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: host,
      port,
      path,
      method,
      agent: false,
      headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Timeout: ${path}`)));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function pollJob(port, jobId) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await request(port, `/api/research/jobs/${jobId}`, { headers: accessHeaders });
    const data = JSON.parse(res.body);
    if (data.status !== 'running') return data;
    await delay(25);
  }
  throw new Error('Job polling timed out');
}

before(async () => {
  mockServer = createServer(handleMockRequest);
  mockServer.listen(0, host);
  await once(mockServer, 'listening');
  mockUrl = `http://${host}:${mockServer.address().port}`;
  [appNoKeysPort, appFullPort] = await Promise.all([
    startServer({}),
    startServer({
      APP_ACCESS_TOKEN: accessToken,
      LLM_API_KEY: 'offline-research-key',
      TRANSLATION_PROVIDER: 'compatible',
      TRANSLATION_MODEL: 'gpt-6-luna',
      TRANSLATION_BASE_URL: `${mockUrl}/translate-llm`,
      TRANSLATION_API_KEY: 'offline-translate-key',
      TRANSLATION_REASONING_EFFORT: 'none',
      OPENALEX_API_KEY: 'offline-openalex-key',
    }),
  ]);
});

after(async () => {
  await Promise.all(appChildren.map(async (child) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }));
  if (mockServer?.listening) {
    mockServer.close();
    mockServer.closeAllConnections();
    await once(mockServer, 'close');
  }
});

test('all 21 ISCED-F specializations match exact Arabic labels and return valid presets', async () => {
  assert.equal(ISCED_SPECIALIZATIONS.length, 21);
  assert.deepEqual(ISCED_SPECIALIZATIONS.map((s) => s.nameAr), EXPECTED_21_LABELS);

  const res = await request(appNoKeysPort, '/api/specializations');
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  assert.equal(data.specializations.length, 21);
  assert.equal(data.maxActiveServers, 5);
});

test('server registry disables optional-key connectors when keys are absent and enables them when set', async () => {
  const noKey = JSON.parse((await request(appNoKeysPort, '/api/servers')).body);
  const byIdNoKey = new Map(noKey.servers.map((s) => [s.id, s]));
  assert.equal(byIdNoKey.get('openalex').available, false);
  assert.equal(byIdNoKey.get('semantic_scholar').available, false);
  assert.equal(byIdNoKey.get('courtlistener').available, false);
  assert.equal(byIdNoKey.get('shamela').available, true);
  assert.equal(byIdNoKey.get('quran_mcp').available, true);
  assert.equal(byIdNoKey.get('europepmc').available, true);
  assert.equal(byIdNoKey.get('met_museum').available, true);

  const withKey = JSON.parse((await request(appFullPort, '/api/servers')).body);
  const byIdWithKey = new Map(withKey.servers.map((s) => [s.id, s]));
  assert.equal(byIdWithKey.get('openalex').available, true);
  assert.doesNotMatch(JSON.stringify(withKey), /offline-openalex-key/);
});

test('custom server stack enforces max-5 cap and rejects unavailable or unknown servers', async () => {
  const tooMany = await request(appNoKeysPort, '/api/research/jobs', {
    body: { question: 'اختبار', options: { serverIds: ['shamela', 'europepmc', 'pubmed', 'arxiv', 'eric', 'nvd'] } },
  });
  assert.equal(tooMany.status, 400);
  assert.equal(JSON.parse(tooMany.body).error, 'TOO_MANY_SERVERS');

  const unavail = await request(appNoKeysPort, '/api/research/jobs', {
    body: { question: 'اختبار', options: { serverIds: ['courtlistener'] } },
  });
  assert.equal(unavail.status, 400);
  assert.equal(JSON.parse(unavail.body).error, 'SERVER_UNAVAILABLE');

  const unknown = await request(appNoKeysPort, '/api/research/jobs', {
    body: { question: 'اختبار', options: { serverIds: ['evil_ssrf_server'] } },
  });
  assert.equal(unknown.status, 400);
  assert.equal(JSON.parse(unknown.body).error, 'UNKNOWN_SERVER');
});

test('multi-source custom stack degrades gracefully when one server returns 429 and verifies cross-connector citations', async () => {
  const start = await request(appFullPort, '/api/research/jobs', {
    headers: accessHeaders,
    body: {
      question: 'أثر الميتفورمين على مقاومة الإنسولين',
      options: { serverIds: ['europepmc', 'pubmed', 'arxiv'] },
    },
  });
  assert.equal(start.status, 202);
  const job = await pollJob(appFullPort, JSON.parse(start.body).jobId);
  assert.equal(job.status, 'done');
  assert.ok(capturedAgentTools.includes('academic_search'));
  assert.ok(capturedAgentSystemPrompt.includes('<external_source_data>'));

  // PubMed returned 429, yet Europe PMC & arXiv still succeeded!
  const pmStep = job.result.toolTrail.find((t) => t.server === 'pubmed');
  assert.equal(pmStep.ok, false);
  const epmcStep = job.result.toolTrail.find((t) => t.server === 'europepmc');
  assert.equal(epmcStep.ok, true);
  assert.equal(job.result.evidenceSources.some((s) => s.serverId === 'europepmc' && s.originalTitle.includes('Metformin')), true);
  assert.equal(job.result.evidenceSources.some((s) => s.serverId === 'arxiv'), true);

  // Strict citation verification: 1 verified (europepmc), 2 unverified (javascript: + unreturned pubmed URL)
  assert.equal(job.result.verification.verifiedCount, 1);
  assert.equal(job.result.verification.unverifiedCount, 2);
  assert.equal(job.result.verification.allVerified, false);
});

test('unit check: verifyCitationsInText rejects spoofed, javascript, and cross-domain URLs', () => {
  const verified = new Set(['https://shamela.ws/book/1/2', 'https://arxiv.org/abs/2601.12345v1']);
  const allow = [/^https?:\/\/shamela\.ws\/book\/\d+\/\d+$/, /^https:\/\/arxiv\.org\/abs\/[A-Za-z0-9._-]+$/];
  const sample = 'A [ok1](https://shamela.ws/book/1/2) B [ok2](https://arxiv.org/abs/2601.12345v1) C [bad1](https://evil.example/book/1/2) D [bad2](javascript:alert(1)) E [bad3](https://arxiv.org/abs/9999.99999v1)';
  const res = verifyCitationsInText(sample, verified, allow);
  assert.equal(res.total, 5);
  assert.equal(res.verifiedCount, 2);
  assert.equal(res.unverifiedCount, 3);
  assert.equal(res.allVerified, false);
});

test('POST /api/open-source validates CSRF/token and opens Europe PMC, Quran MCP, and Met v1.1 records', async () => {
  const badOrigin = await request(appFullPort, '/api/open-source', {
    headers: { ...accessHeaders, Origin: 'https://evil.example' },
    body: { serverId: 'europepmc', id: 'PMC999999' },
  });
  assert.equal(badOrigin.status, 403);

  const noAuth = await request(appFullPort, '/api/open-source', {
    body: { serverId: 'europepmc', id: 'PMC999999' },
  });
  assert.equal(noAuth.status, 401);

  const epmc = await request(appFullPort, '/api/open-source', {
    headers: accessHeaders,
    body: { serverId: 'europepmc', id: 'PMC999999' },
  });
  assert.equal(epmc.status, 200);
  const epmcJson = JSON.parse(epmc.body);
  assert.match(epmcJson.originalText, /Randomized cohort n=120/);

  const quran = await request(appFullPort, '/api/open-source', {
    headers: accessHeaders,
    body: { serverId: 'quran_mcp', id: '2:153' },
  });
  assert.equal(quran.status, 200);
  assert.equal(quranLastTafsirArgs?.editions, 'ar');
  const quranJson = JSON.parse(quran.body);
  assert.match(quranJson.originalText, /فَٱصْبِرْ صَبْرًا جَمِيلًا/);
  assert.match(quranJson.footnotes, /\[ar-al-wasit\]/);
  assert.match(quranJson.footnotes, /تفسير الصبر الجميل من الوسيط/);

  const met = await request(appFullPort, '/api/open-source', {
    headers: accessHeaders,
    body: { serverId: 'met_museum', id: '383962' },
  });
  assert.equal(met.status, 200);
  assert.match(JSON.parse(met.body).originalText, /Islamic Art/);
});

test('POST /api/translate enforces CSRF/auth/missing-key, uses translation overrides, caches, and preserves invariants', async () => {
  const csrf = await request(appFullPort, '/api/translate', {
    headers: { ...accessHeaders, Origin: 'https://evil.example' },
    body: { text: 'Test', targetLang: 'ar' },
  });
  assert.equal(csrf.status, 403);

  const noAuth = await request(appFullPort, '/api/translate', {
    body: { text: 'Test', targetLang: 'ar' },
  });
  assert.equal(noAuth.status, 401);

  const noKey = await request(appNoKeysPort, '/api/translate', {
    body: { text: 'Metformin reduced HOMA-IR by 24.5%.', targetLang: 'ar' },
  });
  assert.equal(noKey.status, 400);
  assert.equal(JSON.parse(noKey.body).error, 'LLM_NOT_CONFIGURED');

  const payload = {
    sourceId: 'europepmc:PMC999999',
    title: 'Metformin Effects on Insulin Resistance',
    text: 'Metformin reduced HOMA-IR by 24.5% (p=0.002, 95% CI 18.1-30.9).',
    sourceLang: 'en',
    targetLang: 'ar',
    domainId: 'isced-09-medicine',
  };
  const first = await request(appFullPort, '/api/translate', { headers: accessHeaders, body: payload });
  assert.equal(first.status, 200);
  const fJson = JSON.parse(first.body);
  assert.equal(fJson.cached, false);
  assert.equal(fJson.model, 'gpt-6-luna');
  assert.equal(lastTranslateBody.reasoning_effort, 'none');
  assert.match(fJson.translatedText, /24\.5%/);
  assert.match(fJson.translatedText, /p=0\.002/);
  const hitsAfterFirst = translateUpstreamHits;

  const second = await request(appFullPort, '/api/translate', { headers: accessHeaders, body: payload });
  assert.equal(second.status, 200);
  const sJson = JSON.parse(second.body);
  assert.equal(sJson.cached, true);
  assert.equal(translateUpstreamHits, hitsAfterFirst);
});

test('regressions: OpenAIRE %3A%3A URL, arXiv filter/grouping/classic ID, Europe PMC canonical URLs, USGS slice, WHO orderby', async () => {
  const prevOpenAire = process.env.OPENAIRE_API_URL;
  const prevArxiv = process.env.ARXIV_API_URL;
  const prevEpmc = process.env.EUROPEPMC_API_URL;
  const prevUsgs = process.env.USGS_API_URL;
  const prevWho = process.env.WHO_GHO_API_URL;
  process.env.OPENAIRE_API_URL = `${mockUrl}/openaire`;
  process.env.ARXIV_API_URL = `${mockUrl}/arxiv`;
  process.env.EUROPEPMC_API_URL = `${mockUrl}/europepmc`;
  process.env.USGS_API_URL = `${mockUrl}/usgs`;
  process.env.WHO_GHO_API_URL = `${mockUrl}/who`;

  try {
    // OpenAIRE :: ID encodes to %3A%3A and stays allowed
    const oaRes = await openaireConnector.search({ query: 'transformer', limit: 2 });
    assert.equal(oaRes.items.length, 1);
    assert.match(oaRes.items[0].citation.url || '', /pid=openaire____%3A%3A3bc409f10248abcd1234$/);

    // arXiv filter prefix + multi-word grouping + classic slash ID in search() and open()
    const mathSpec = getSpecializationById('isced-05-math-physics');
    assert.equal(mathSpec.domainFilters.arxivCategory, 'cat:math.* OR cat:physics.* OR cat:gr-qc OR cat:astro-ph.* OR cat:stat.*');
    const arxSearch = await arxivConnector.search({ query: 'quantum gravity', limit: 2, filters: mathSpec.domainFilters });
    assert.equal(lastArxivSearchQuery, '(all:quantum AND all:gravity) AND (cat:math.* OR cat:physics.* OR cat:gr-qc OR cat:astro-ph.* OR cat:stat.*)');
    assert.equal(arxSearch.items[0].recordId, 'math/0601001v1');
    assert.equal(arxSearch.items[0].citation.url, 'https://arxiv.org/abs/math/0601001v1');
    const arxOpen = await arxivConnector.open({ id: 'math/0601001v1' });
    assert.equal(arxOpen.record.citation.url, 'https://arxiv.org/abs/math/0601001v1');

    // Europe PMC prefers canonical PMC URL and records MED URL & DOI in alternateUrls
    const epmcSearch = await europepmcConnector.search({ query: 'metformin', limit: 2 });
    assert.equal(epmcSearch.items[0].citation.url, 'https://europepmc.org/article/PMC/PMC999999');
    assert.ok(epmcSearch.items[0].alternateUrls.includes('https://europepmc.org/article/MED/12345678'));
    assert.ok(epmcSearch.items[0].alternateUrls.includes('https://doi.org/10.1000/test.epmc'));

    // USGS slices upstream rows to requested limit even when API ignores page_size
    const usgsRes = await usgsConnector.search({ query: 'earthquake', limit: 3 });
    assert.equal(usgsRes.items.length, 3);

    // WHO GHO sorts observations descending by TimeDim
    await whoGhoConnector.open({ id: 'MALARIA_1STLINE_TREATED' });
    assert.match(lastWhoOpenQuery, /\$orderby=TimeDim(?:%20|\+)desc/);
  } finally {
    if (prevOpenAire === undefined) delete process.env.OPENAIRE_API_URL; else process.env.OPENAIRE_API_URL = prevOpenAire;
    if (prevArxiv === undefined) delete process.env.ARXIV_API_URL; else process.env.ARXIV_API_URL = prevArxiv;
    if (prevEpmc === undefined) delete process.env.EUROPEPMC_API_URL; else process.env.EUROPEPMC_API_URL = prevEpmc;
    if (prevUsgs === undefined) delete process.env.USGS_API_URL; else process.env.USGS_API_URL = prevUsgs;
    if (prevWho === undefined) delete process.env.WHO_GHO_API_URL; else process.env.WHO_GHO_API_URL = prevWho;
  }
});

test('regressions: academic_open merges into existing evidence item without duplicating cards', async () => {
  llmMode = 'merge_open';
  try {
    const start = await request(appFullPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'تفاصيل تجربة الميتفورمين',
        options: { serverIds: ['europepmc'] },
      },
    });
    assert.equal(start.status, 202);
    const job = await pollJob(appFullPort, JSON.parse(start.body).jobId);
    assert.equal(job.status, 'done');
    const epmcItems = job.result.evidenceSources.filter((s) => s.serverId === 'europepmc');
    assert.equal(epmcItems.length, 1);
    assert.match(epmcItems[0].originalText, /Randomized cohort n=120/);
    assert.match(epmcItems[0].footnotes || '', /PMCID: PMC999999/);
    assert.equal(job.result.verification.allVerified, true);
  } finally {
    llmMode = 'default';
  }
});

test('regressions: Shamela tools/list 502 degrades gracefully in multi-server research jobs', async () => {
  shamelaFailToolsList = true;
  llmMode = 'shamela_fail';
  try {
    const start = await request(appFullPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'الميتفورمين في المصادر المتاحة',
        options: { serverIds: ['shamela', 'europepmc'] },
      },
    });
    assert.equal(start.status, 202);
    const job = await pollJob(appFullPort, JSON.parse(start.body).jobId);
    assert.equal(job.status, 'done');
    const shamelaFailure = job.result.toolTrail.find((t) => t.server === 'shamela' && t.ok === false);
    assert.ok(shamelaFailure, 'expected failed Shamela tools/list entry in toolTrail');
    assert.ok(job.result.evidenceSources.some((s) => s.serverId === 'europepmc'));
    assert.equal(job.result.verification.allVerified, true);
  } finally {
    shamelaFailToolsList = false;
    llmMode = 'default';
  }
});

test('regressions: cached translations do not consume DAILY_TRANSLATE_LIMIT budget', async () => {
  const limitedPort = await startServer({
    APP_ACCESS_TOKEN: accessToken,
    DAILY_TRANSLATE_LIMIT: '1',
    TRANSLATION_PROVIDER: 'compatible',
    TRANSLATION_MODEL: 'gpt-6-luna',
    TRANSLATION_BASE_URL: `${mockUrl}/translate-llm`,
    TRANSLATION_API_KEY: 'offline-translate-key',
  });
  const payload = {
    sourceId: 'europepmc:budget1',
    text: 'Cache check sentence one.',
    sourceLang: 'en',
    targetLang: 'ar',
  };
  const first = await request(limitedPort, '/api/translate', { headers: accessHeaders, body: payload });
  assert.equal(first.status, 200);
  assert.equal(JSON.parse(first.body).cached, false);

  const cachedRepeat = await request(limitedPort, '/api/translate', { headers: accessHeaders, body: payload });
  assert.equal(cachedRepeat.status, 200);
  assert.equal(JSON.parse(cachedRepeat.body).cached, true);

  const secondUncached = await request(limitedPort, '/api/translate', {
    headers: accessHeaders,
    body: { ...payload, sourceId: 'europepmc:budget2', text: 'Uncached sentence two.' },
  });
  assert.equal(secondUncached.status, 429);
  assert.equal(JSON.parse(secondUncached.body).error, 'DAILY_TRANSLATE_LIMIT');
});

test('regressions: sanitizeErrorText redacts Token headers and balanced parentheses URLs verify cleanly', () => {
  assert.equal(sanitizeErrorText('Authorization: Token abcdef1234567890 failed'), 'Authorization: Token [REDACTED] failed');

  const rawWiki = 'https://en.wikipedia.org/wiki/Attention_(machine_learning)';
  const encWiki = encodeUrlParens(rawWiki);
  const verified = new Set([encWiki]);
  const allow = [/^https:\/\/(?:ar|en)\.wikipedia\.org\/wiki\/[^\s<>"]+$/];
  const res = verifyCitationsInText(`See [Attention](${rawWiki}) and [Encoded](${encWiki}).`, verified, allow);
  assert.equal(res.total, 2);
  assert.equal(res.verifiedCount, 2);
  assert.equal(res.unverifiedCount, 0);
  assert.equal(res.allVerified, true);
});

test('public/ strictly obeys text-only, two-color, zero-inline-style, and bumped asset version rules', async () => {
  const [html, css, js] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/styles.css', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
  ]);

  for (const [name, content] of [['index.html', html], ['styles.css', css], ['app.js', js]]) {
    assert.doesNotMatch(content, /<svg\b/i, `${name} must contain zero <svg>`);
    assert.doesNotMatch(content, /<img\b/i, `${name} must contain zero <img>`);
    assert.doesNotMatch(content, /rel=["']icon["']/i, `${name} must contain zero favicons`);
    assert.doesNotMatch(content, /\bstyle\s*=/i, `${name} must contain zero inline style=`);
    assert.doesNotMatch(content, /[✓●▾↗]/, `${name} must contain zero forbidden Unicode icon glyphs`);
  }

  const hexColors = [...new Set((css.match(/#[0-9a-fA-F]{3,8}\b/g) || []).map((c) => c.toUpperCase()))];
  assert.deepEqual(hexColors.sort(), ['#151412', '#F4EFE3'], `styles.css must use strictly #F4EFE3 and #151412, found: ${hexColors.join(', ')}`);

  assert.match(html, /\/styles\.css\?v=20270101/);
  assert.match(html, /\/app\.js\?v=20270101/);
});
