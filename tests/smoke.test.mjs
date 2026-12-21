import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';

const host = '127.0.0.1';
const timeoutMs = 10_000;
let appProcess;
let appPort;
let fixtureDir;
let shamela;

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

before(async () => {
  // Give the child only the files and configuration needed for these requests.
  fixtureDir = await mkdtemp(join(tmpdir(), 'bait-alhikamh-smoke-'));
  await mkdir(join(fixtureDir, 'public'));
  await copyFile(new URL('../server.mjs', import.meta.url), join(fixtureDir, 'server.mjs'));
  await copyFile(new URL('../public/index.html', import.meta.url), join(fixtureDir, 'public', 'index.html'));

  shamela = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { serverInfo: { title: 'Smoke test fixture', version: '1.0.0' } },
    }));
  });
  shamela.listen(0, host);
  await once(shamela, 'listening');
  const mockUrl = `http://${host}:${shamela.address().port}`;

  appProcess = spawn(process.execPath, ['server.mjs'], {
    cwd: fixtureDir,
    env: {
      HOST: host,
      PORT: '0',
      SHAMELA_MCP_URL: `${mockUrl}/mcp`,
      LLM_BASE_URL: mockUrl,
      DEEPSEEK_API_KEY: '',
      LLM_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await once(appProcess, 'spawn');
  appPort = await readAppPort(appProcess.stdout);
});

after(async () => {
  try {
    if (appProcess?.pid && appProcess.exitCode === null && appProcess.signalCode === null) {
      const exited = once(appProcess, 'exit');
      appProcess.kill();
      const timer = setTimeout(() => appProcess.kill('SIGKILL'), 3_000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    try {
      if (shamela?.listening) {
        const closed = once(shamela, 'close');
        shamela.close();
        await closed;
      }
    } finally {
      if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true });
    }
  }
});

function request(path, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: host,
      port: appPort,
      // Pass the raw path so the client cannot normalize traversal segments.
      path,
      method: body === undefined ? 'GET' : 'POST',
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
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Request timed out: ${path}`)));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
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
  assert.ok(response.body.endsWith('\n'));
  const events = response.body.trimEnd().split('\n').map((line) => JSON.parse(line));
  const done = events.at(-1);
  assert.equal(done.type, 'done');
  assert.equal(done.result.mode, 'greeting');
  assert.match(done.result.reply, /بيت الحكمة/);
});

test('POST /api/research/hybrid names the missing API key for a research query', async () => {
  const response = await request('/api/research/hybrid', {
    body: { question: 'ما معنى الاستصحاب في أصول الفقه؟' },
  });
  assert.equal(response.status, 400);
  assert.equal(JSON.parse(response.body).error, 'LLM_NOT_CONFIGURED');
});
