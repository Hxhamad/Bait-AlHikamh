import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const timeoutMs = 10_000;
const appProcesses = [];
const mockEvents = new EventEmitter();
const fixtureCredential = 'offline-fixture-only';
const accessHeaders = { 'X-Access-Token': 'smoke-test-access' };
const researchQuestion = 'ما معنى الاستصحاب في أصول الفقه؟';
const cancellationQuestion = 'ما أقسام الحديث عند المحدثين؟';
const upstreamErrorQuestion = 'ما تعريف الحديث المرسل؟';
const citationUrl = 'https://shamela.ws/book/123/456';
const citation = `[مصدر الاختبار (١/٢)](${citationUrl})`;
const answer = `ورد تعريف الاستصحاب في ${citation}.`;
const source = {
  book_id: 123,
  page_id: 456,
  text: 'الاستصحاب إبقاء ما كان على ما كان.',
  citation: { markdown: citation },
};
let appPort;
let protectedAppPort;
let fixtureDir;
let upstream;

async function readAppPort(stdout) {
  const lines = createInterface({ input: stdout });
  const timer = setTimeout(() => lines.close(), timeoutMs);
  try {
    for await (const line of lines) {
      const address = line.match(/http:\/\/127\.0\.0\.1:([1-9]\d*)$/);
      if (address) return Number(address[1]);
    }
    throw new Error('The smoke-test server did not report its loopback port.');
  } finally {
    clearTimeout(timer);
    lines.close();
    stdout.resume();
  }
}

function sendFixtureJson(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sendAssistantReply(res, message) {
  sendFixtureJson(res, { choices: [{ message: { role: 'assistant', ...message } }] });
}

async function observeEvent(emitter, event) {
  try {
    const [value] = await once(emitter, event, { signal: AbortSignal.timeout(timeoutMs) });
    return value;
  } catch (error) {
    throw new Error(`The fixture did not observe ${event}.`, { cause: error });
  }
}

async function serveMockUpstream(req, res) {
  try {
    req.setEncoding('utf8');
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    if (req.url === '/mcp') {
      const results = {
        initialize: { serverInfo: { title: 'Smoke test fixture', version: '1.0.0' } },
        'tools/list': { tools: [{
          name: 'shamela_open',
          description: 'Open a fixture page.',
          inputSchema: { type: 'object', properties: { book_id: { type: 'number' }, page_id: { type: 'number' } } },
        }] },
        'tools/call': { structuredContent: source },
      };
      sendFixtureJson(res, { jsonrpc: '2.0', id: body.id, result: results[body.method] });
      return;
    }
    if (req.url === '/chat/completions') {
      const question = body.messages.find((message) => message.role === 'user')?.content;
      if (question === cancellationQuestion) {
        mockEvents.emit('modelWaiting', res);
      } else if (question === upstreamErrorQuestion) {
        sendFixtureJson(res, { error: { message: `The operation was aborted. ${fixtureCredential}` } }, 502);
      } else if (body.messages.some((message) => message.role === 'tool')) {
        // Hold the final response so the test can observe a running job.
        mockEvents.emit('modelFinishing', res);
      } else {
        sendAssistantReply(res, { content: null, tool_calls: [{
          id: 'fixture-open',
          type: 'function',
          function: {
            name: 'shamela_open',
            arguments: JSON.stringify({ book_id: source.book_id, page_id: source.page_id }),
          },
        }] });
      }
      return;
    }
    sendFixtureJson(res, { error: 'Unexpected fixture endpoint' }, 404);
  } catch {
    sendFixtureJson(res, { error: 'Invalid fixture request' }, 400);
  }
}

async function startApp(mockUrl, extraEnv = {}) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: fixtureDir,
    env: {
      HOST: host,
      PORT: '0',
      SHAMELA_MCP_URL: `${mockUrl}/mcp`,
      LLM_BASE_URL: mockUrl,
      LLM_PROVIDER: 'compatible',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  appProcesses.push(child);
  await once(child, 'spawn');
  return readAppPort(child.stdout);
}

before(async () => {
  // Give the children only the files and configuration needed for these requests.
  fixtureDir = await mkdtemp(join(tmpdir(), 'bait-alhikamh-smoke-'));
  await mkdir(join(fixtureDir, 'public'));
  await copyFile(new URL('../server.mjs', import.meta.url), join(fixtureDir, 'server.mjs'));
  await cp(new URL('../src', import.meta.url), join(fixtureDir, 'src'), { recursive: true });
  await copyFile(new URL('../public/index.html', import.meta.url), join(fixtureDir, 'public', 'index.html'));

  upstream = createServer(serveMockUpstream);
  upstream.listen(0, host);
  await once(upstream, 'listening');
  const mockUrl = `http://${host}:${upstream.address().port}`;
  [appPort, protectedAppPort] = await Promise.all([
    startApp(mockUrl),
    startApp(mockUrl, { LLM_API_KEY: fixtureCredential, APP_ACCESS_TOKEN: accessHeaders['X-Access-Token'] }),
  ]);
});

after(async () => {
  try {
    await Promise.all(appProcesses.map(async (child) => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 3_000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    }));
  } finally {
    try {
      if (upstream?.listening) {
        const closed = once(upstream, 'close');
        upstream.close();
        upstream.closeAllConnections();
        await closed;
      }
    } finally {
      if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true });
    }
  }
});

function request(path, { body, headers, method = body === undefined ? 'GET' : 'POST', port = appPort, signal } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: host,
      port,
      // Pass the raw path so the client cannot normalize traversal segments.
      path,
      method,
      agent: false,
      headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
      signal,
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Request timed out: ${path}`)));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

function parseJobJson(response) {
  assert.match(response.headers['content-type'], /^application\/json\b/);
  assert.doesNotMatch(response.body, /sk-/i);
  assert.ok(!response.body.includes(fixtureCredential));
  return JSON.parse(response.body);
}

async function pollResearchJob(jobPath, options) {
  const deadline = Date.now() + timeoutMs;
  do {
    const response = await request(jobPath, options);
    assert.equal(response.status, 200);
    const job = parseJobJson(response);
    if (job.status !== 'running') return job;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error('The research job did not finish before the smoke-test deadline.');
}

test('GET / serves the page with strict CSP and security headers', async () => {
  const response = await request('/');
  assert.equal(response.status, 200);
  const csp = response.headers['content-security-policy'];
  assert.ok(csp);
  assert.doesNotMatch(csp, /unsafe-inline/i);
  assert.equal(response.headers['x-frame-options'], 'DENY');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
});

test('GET /api/health reports status without exposing secrets', async () => {
  const response = await request('/api/health');
  assert.equal(response.status, 200);
  assert.doesNotMatch(response.body, /sk-/i);
  const health = JSON.parse(response.body);
  assert.equal(health.shamela.ok, true);
  assert.equal(health.llm.configured, false);
});

test('GET blocks dotfiles, traversal, encoded traversal, and backslashes', async () => {
  for (const path of ['/.env', '/../package.json', '/%2e%2e/package.json', '/..\\package.json']) {
    const response = await request(path);
    assert.equal(response.status, 403, path);
  }
});

test('POST to the removed research endpoint returns a JSON 404', async () => {
  const response = await request('/api/research/extractive', { body: { question: 'هلا' } });
  assert.equal(response.status, 404);
  assert.match(response.headers['content-type'], /^application\/json\b/);
  assert.equal(typeof JSON.parse(response.body).error, 'string');
});

test('POST /api/research/hybrid rejects a cross-origin request', async () => {
  const response = await request('/api/research/hybrid', {
    body: { question: 'هلا' },
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(response.status, 403);
});

test('POST /api/mcp rejects non-read-only tools and invalid JSON-RPC', async () => {
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'shamela_delete_all' } };
  const rejected = await request('/api/mcp', { body });
  assert.equal(rejected.status, 403);
  const invalid = await request('/api/mcp', { body: { ...body, jsonrpc: '1.0' } });
  assert.equal(invalid.status, 400);
});

test('POST /api/research/hybrid streams a branded greeting with no API key', async () => {
  const response = await request('/api/research/hybrid', { body: { question: 'هلا' } });
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /^application\/x-ndjson\b/);
  assert.equal(response.headers['x-accel-buffering'], 'no');
  assert.ok(response.body.endsWith('\n'));
  const events = response.body.trimEnd().split('\n').map((line) => JSON.parse(line));
  const done = events.at(-1);
  assert.equal(done.type, 'done');
  assert.equal(done.result.mode, 'greeting');
  assert.match(done.result.reply, /بيت الحكمة/);
});

test('POST /api/research/hybrid names the missing API key for a research query', async () => {
  const response = await request('/api/research/hybrid', {
    body: { question: researchQuestion },
  });
  assert.equal(response.status, 400);
  assert.equal(JSON.parse(response.body).error, 'LLM_NOT_CONFIGURED');
});

test('POST /api/research/jobs rejects a cross-origin request', async () => {
  const response = await request('/api/research/jobs', {
    body: { question: 'هلا' },
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(response.status, 403);
});

test('POST /api/research/jobs returns an immediate branded greeting with no API key', async () => {
  const response = await request('/api/research/jobs', { body: { question: 'هلا' } });
  assert.equal(response.status, 200);
  const job = parseJobJson(response);
  assert.equal(job.status, 'done');
  assert.equal(job.jobId, undefined);
  assert.equal(job.result.mode, 'greeting');
  assert.match(job.result.reply, /بيت الحكمة/);
});

test('POST /api/research/jobs names the missing API key for a research query', async () => {
  const response = await request('/api/research/jobs', { body: { question: researchQuestion } });
  assert.equal(response.status, 400);
  assert.equal(parseJobJson(response).error, 'LLM_NOT_CONFIGURED');
});

test('GET /api/research/jobs returns JSON errors for invalid and unknown IDs', async () => {
  const invalid = await request('/api/research/jobs/nonexistent');
  assert.ok([400, 404].includes(invalid.status));
  assert.equal(typeof parseJobJson(invalid).error, 'string');

  const unknown = await request(`/api/research/jobs/${'a'.repeat(32)}`);
  assert.equal(unknown.status, 404);
  assert.equal(typeof parseJobJson(unknown).error, 'string');
});

test('an asynchronous research job returns 202 and completes with a verified citation', async () => {
  const options = { port: protectedAppPort, headers: accessHeaders };
  const [modelResponse, accepted] = await Promise.all([
    observeEvent(mockEvents, 'modelFinishing'),
    request('/api/research/jobs', { ...options, body: { question: researchQuestion } }),
  ]);
  assert.equal(accepted.status, 202);
  const { jobId, status, statusMessage } = parseJobJson(accepted);
  assert.match(jobId, /^[a-f0-9]{32}$/);
  assert.equal(status, 'running');
  assert.match(statusMessage, /البحث/);

  const jobPath = `/api/research/jobs/${jobId}`;
  const running = await request(jobPath, options);
  assert.equal(running.status, 200);
  assert.equal(running.headers['cache-control'], 'no-store');
  assert.equal(parseJobJson(running).status, 'running');
  await delay(150);
  sendAssistantReply(modelResponse, { content: answer });

  const completed = await pollResearchJob(jobPath, options);
  assert.equal(completed.jobId, jobId);
  assert.equal(completed.status, 'done');
  assert.ok(completed.elapsedMs >= 0);
  assert.equal(completed.result.mode, 'hybrid');
  assert.equal(completed.result.answer, answer);
  assert.equal(completed.result.evidenceSources[0].citation.url, citationUrl);
  assert.equal(completed.result.verification.total, 1);
  assert.equal(completed.result.verification.verifiedCount, 1);
  assert.equal(completed.result.verification.allVerified, true);
});

test('an upstream abort becomes an Arabic job error without exposing credentials', async () => {
  const options = { port: protectedAppPort, headers: accessHeaders };
  const accepted = await request('/api/research/jobs', { ...options, body: { question: upstreamErrorQuestion } });
  assert.equal(accepted.status, 202);
  const job = await pollResearchJob(`/api/research/jobs/${parseJobJson(accepted).jobId}`, options);
  assert.equal(job.status, 'error');
  assert.match(job.error, /الاتصال|مهلة/);
  assert.doesNotMatch(job.error, /aborted|timed?\s*out/i);
});

test('job polling and cancellation enforce access token and same-origin checks', async () => {
  const options = { port: protectedAppPort, headers: accessHeaders };
  const [modelResponse, accepted] = await Promise.all([
    observeEvent(mockEvents, 'modelWaiting'),
    request('/api/research/jobs', { ...options, body: { question: cancellationQuestion } }),
  ]);
  assert.equal(accepted.status, 202);
  const jobPath = `/api/research/jobs/${parseJobJson(accepted).jobId}`;

  for (const method of ['GET', 'DELETE']) {
    const unauthenticated = await request(jobPath, { method, port: protectedAppPort });
    assert.equal(unauthenticated.status, 401);
    const crossOrigin = await request(jobPath, {
      ...options,
      method,
      headers: {
        ...options.headers,
        ...(method === 'GET' ? { 'Sec-Fetch-Site': 'cross-site' } : { Origin: 'https://evil.example' }),
      },
    });
    assert.equal(crossOrigin.status, 403);
  }

  const [, canceled] = await Promise.all([
    observeEvent(modelResponse, 'close'),
    request(jobPath, { ...options, method: 'DELETE' }),
  ]);
  assert.equal(canceled.status, 200);
  assert.equal(modelResponse.writableEnded, false);
  const response = await request(jobPath, options);
  assert.equal(response.status, 200);
  const job = parseJobJson(response);
  assert.equal(job.status, 'error');
  assert.match(job.error, /إلغاء|ألغي|أُلغي/);
});

test('disconnecting a legacy NDJSON client cancels the pending model request', async () => {
  const controller = new AbortController();
  const modelWaiting = observeEvent(mockEvents, 'modelWaiting');
  const response = request('/api/research/hybrid', {
    port: protectedAppPort,
    headers: accessHeaders,
    body: { question: cancellationQuestion },
    signal: controller.signal,
  });
  const aborted = assert.rejects(response, (error) => ['ABORT_ERR', 'ECONNRESET'].includes(error.code));
  const modelResponse = await Promise.race([modelWaiting, aborted.then(() => {
    throw new Error('The legacy stream closed before contacting the mock model.');
  })]);
  const upstreamClosed = observeEvent(modelResponse, 'close');
  controller.abort();
  await Promise.all([aborted, upstreamClosed]);
  assert.equal(modelResponse.writableEnded, false);
});
