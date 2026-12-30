import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { quoteEvidence, testEvidence, verifyLocalSmoke, smokeGeneratedApp, inspectHookWatchDeliverables, smokeLaunchCandidates } from './hookwatch-evidence.mjs';
const spec = await readFile(new URL('./hookwatch-prompt-100k.txt', import.meta.url), 'utf8');
const lines = spec.split(/\r?\n/).filter(line => /^CANARY_REQ_\d+:/.test(line));

test('exact four quotations required, not just marker names', () => {
  assert.equal(lines.length, 4);
  assert.equal(quoteEvidence(spec, lines.join('\n')).ok, true);
  assert.equal(quoteEvidence(spec, 'CANARY_REQ_01 CANARY_REQ_02 CANARY_REQ_03 CANARY_REQ_04').ok, false);
  assert.equal(quoteEvidence(spec, lines.slice(0, 3).join('\n')).ok, false);
});
test('final answer quotes count as canary evidence when RESEARCH.md is incomplete', () => {
  assert.equal(quoteEvidence(spec, '', lines.join('\n')).ok, true);
  assert.equal(quoteEvidence(spec, `RESEARCH\n${lines[0]}\n`, lines[1]).ok, false);
});
test('deliverable inspection ignores docs/test placeholders and requires real source implementation', async t => {
  const app = await mkdtemp(path.join(os.tmpdir(), 'hookwatch-inspect-'));
  t.after(() => rm(app, { recursive: true, force: true }));
  await mkdir(path.join(app, 'bin'), { recursive: true });
  await mkdir(path.join(app, 'test'), { recursive: true });
  // Shape of the broken real runs: settlement placeholders plus docs that name HookWatch terms.
  await writeFile(path.join(app, 'server.mjs'), "export const ledgerserver = { id: 1, name: 'Settlement Rule server' };\nexport function settleserver(amount) { return amount; }\n");
  await writeFile(path.join(app, 'bin/hookwatch.js'), '#!/usr/bin/env node\nexport const ledgerhookwatch = { id: 1 };\nexport function settlehookwatch(a) { return a; }\n');
  await writeFile(path.join(app, 'test/hookwatch.test.mjs'), 'export const ledgerhookwatchtest = { id: 0 };\nexport function settlehookwatchtest(a) { return a; }\n');
  await writeFile(path.join(app, 'README.md'), '# Settlement Ledger Toolkit\n');
  await writeFile(path.join(app, 'RESEARCH.md'), '# Settlement Policy Note\nA worked example with 100 and 2.5%.\n');
  await writeFile(path.join(app, 'REPO.md'), '# HookWatch\nPOST /hook/:source, HMAC createHmac timingSafeEqual, SSRF ssrf_blocked, replay backoff, JSONL SQLite SHA-256, express createServer node:http.\n');
  await writeFile(path.join(app, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' }, dependencies: { express: '^4', 'better-sqlite3': '^9' } }));
  const bad = await inspectHookWatchDeliverables(app, { prompt: spec });
  for (const key of ['server / POST /hook/:source', 'local persistence', 'HMAC verification', 'replay + retry/backoff', 'SSRF guard / ssrf_blocked', 'CLI entrypoint', 'test file', 'RESEARCH.md', 'README.md', 'dark web UI']) {
    assert.equal(bad.deliverables[key], false, `${key} must fail on settlement/docs placeholders`);
  }
  assert.equal(bad.deliverables['hookwatch/ folder'], true);

  const good = await mkdtemp(path.join(os.tmpdir(), 'hookwatch-good-'));
  t.after(() => rm(good, { recursive: true, force: true }));
  await mkdir(path.join(good, 'bin'), { recursive: true });
  await mkdir(path.join(good, 'test'), { recursive: true });
  await writeFile(path.join(good, 'server.mjs'), [
    "import { createServer } from 'node:http';",
    "import { createHash, createHmac, timingSafeEqual } from 'node:crypto';",
    "import { appendFile, writeFile } from 'node:fs/promises';",
    "const PRIVATE = /127\\.0\\.0\\.1|169\\.254|10\\.\\d+\\.|::1|fc00|fe80/;",
    "function hook(req) { if (req.method === 'POST' && req.url.startsWith('/hook/')) return true; return false; }",
    "function verify(raw, sig) { const expected = createHmac('sha256', process.env.HOOKWATCH_SECRET).update(raw).digest('hex'); return timingSafeEqual(Buffer.from(sig), Buffer.from(expected)); }",
    "function replay(id) { let attempts = 0; const backoff = () => setTimeout(() => attempts++, 1); if (PRIVATE.test(process.env.TARGET)) throw new Error('ssrf_blocked'); if (process.env.HOOKWATCH_ALLOW_PRIVATE !== '1') backoff(); return { id, attempts }; }",
    "const sha256 = raw => createHash('sha256').update(raw).digest('hex');",
    "const persistJsonl = event => appendFile('events.jsonl', JSON.stringify(event));",
    "export function createServerApp() { return createServer((req, res) => res.end('ok')); }",
  ].join('\n') + '\n');
  await writeFile(path.join(good, 'bin/hookwatch.js'), "#!/usr/bin/env node\nconst args = process.argv.slice(2);\nconst serve = args[0] === 'serve';\nconst replay = args[0] === 'replay';\nconsole.log(serve, replay);\n");
  await writeFile(path.join(good, 'test/hookwatch.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('capture', () => { assert.equal(1, 1); });\n");
  await writeFile(path.join(good, 'README.md'), '# HookWatch\nPOST /hook/demo and npm test.\n');
  await writeFile(path.join(good, 'RESEARCH.md'), '# HookWatch research\nHMAC timingSafeEqual and SSRF; JSONL vs SQLite.\n');
  await writeFile(path.join(good, 'index.html'), '<html><body style="background:#0f1115">HookWatch</body></html>');
  await writeFile(path.join(good, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  const ok = await inspectHookWatchDeliverables(good, { prompt: spec });
  for (const key of ['server / POST /hook/:source', 'local persistence', 'HMAC verification', 'replay + retry/backoff', 'SSRF guard / ssrf_blocked', 'CLI entrypoint', 'test file', 'RESEARCH.md', 'README.md', 'dark web UI']) {
    assert.equal(ok.deliverables[key], true, `${key} must pass on a real implementation`);
  }
});
test('smoke accepts the prompt CLI entrypoint bin/hookwatch.js serve and fails a broken CLI', async t => {
  const app = await mkdtemp(path.join(os.tmpdir(), 'hookwatch-cli-smoke-'));
  t.after(() => rm(app, { recursive: true, force: true }));
  await mkdir(path.join(app, 'bin'), { recursive: true });
  await writeFile(path.join(app, 'package.json'), JSON.stringify({ type: 'module' }));
  const candidates = await smokeLaunchCandidates(app, 12345);
  assert.deepEqual(candidates, [], 'a missing entrypoint has no smoke launch candidate');
  await writeFile(path.join(app, 'bin/hookwatch.js'), `#!/usr/bin/env node
import { createServer } from 'node:http';
import { createHash, createHmac } from 'node:crypto';
const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
if (args[0] !== 'serve') process.exit(2);
const secret = process.env.HOOKWATCH_SECRET || '';
const events = [];
const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, body, type = 'application/json') => { res.writeHead(status, { 'content-type': type }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (req.method === 'POST' && url.pathname.startsWith('/hook/')) {
      const source = decodeURIComponent(url.pathname.slice('/hook/'.length));
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const hmac = createHmac('sha256', secret).update(bodyText).digest('hex');
      const header = req.headers['x-hookwatch-signature'];
      const signatureResult = header == null ? 'absent' : header === hmac ? 'valid' : 'invalid';
      const event = { id: String(events.length + 1), source, receivedAt: new Date().toISOString(), method: req.method, payloadSha256: createHash('sha256').update(bodyText).digest('hex'), signature: signatureResult, signatureResult, status: 'captured', bodyText, headers: req.headers };
      events.push(event);
      return send(201, event);
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      const source = url.searchParams.get('source');
      const signature = url.searchParams.get('signature');
      const rows = events.filter(e => (!source || e.source === source) && (!signature || e.signatureResult === signature));
      return send(200, { events: rows, total: rows.length, limit: 50, offset: 0 });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/events/')) {
      const event = events.find(e => e.id === decodeURIComponent(url.pathname.slice('/events/'.length)));
      return event ? send(200, event) : send(404, { error: 'not_found' });
    }
    if (req.method === 'GET' && url.pathname === '/') return send(200, '<html><body>HookWatch</body></html>', 'text/html');
    return send(404, { error: 'not_found' });
  });
});
server.listen(Number(arg('--port') || process.env.PORT || 8787), arg('--host') || '127.0.0.1');
`);
  const smoke = await smokeGeneratedApp(app);
  assert.equal(smoke.ok, true, JSON.stringify(smoke));
  await writeFile(path.join(app, 'bin/hookwatch.js'), 'process.exit(7);\n');
  assert.equal((await smokeGeneratedApp(app)).ok, false);
});
test('test exit zero without a real nonempty passing test summary is not evidence', () => {
  assert.equal(testEvidence({ code: 0, stdout: '' }).ok, false);
  assert.equal(testEvidence({ code: 0, stdout: '# tests 0\n# pass 0\n# fail 0\n# skipped 0\n# todo 0\n' }).ok, false);
  assert.equal(testEvidence({ code: 0, timedOut: true, stdout: '# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# todo 0\n' }).ok, false);
  assert.equal(testEvidence({ code: 0, stdout: '# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# todo 0\n' }).ok, true);
});
test('actual HTTP success with missing stored capture fields cannot satisfy smoke verifier', async t => {
  let calls = 0;
  const server = createServer((req, res) => { calls++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id: 'fake' })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(verifyLocalSmoke({ port: server.address().port, secret: 'test-only-secret' }));
  assert.equal(calls, 1);
});
test('actual recorded live-model runs contain no full end-to-end acceptance evidence', async () => {
  const report = JSON.parse(await readFile(new URL('./hookwatch-live-results.json', import.meta.url), 'utf8'));
  assert(report.runs.length > 0);
  assert(report.runs.every(row => row.result !== 'PASS' || (row.testRun?.counts?.ok && row.quotes?.ok && row.smoke?.ok)), 'A passing row lacks required proof');
});

test('launch failure cannot be graded as successful HTTP smoke', async t => {
  const app = await mkdtemp(path.join(os.tmpdir(), 'hookwatch-broken-'));
  t.after(() => rm(app, { recursive: true, force: true }));
  assert.equal((await smokeGeneratedApp(app)).ok, false);
  await writeFile(path.join(app, 'server.mjs'), 'process.exit(7)');
  assert.equal((await smokeGeneratedApp(app)).ok, false);
});
