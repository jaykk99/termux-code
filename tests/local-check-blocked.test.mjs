/**
 * Regression: "Local shit is blocked it says so no tests were verified"
 * (J, 2026-12-17). A plain-script Python project (paygate/config.py +
 * st.py) had no detected check, a passing `python st.py` did not count
 * as verification, the syntax gate ignored .py, a no-command run_tests
 * stayed terminal after a later passing check, an inherited HTTP_PROXY
 * broke localhost curl, and fetch_url sent localhost answers to the
 * text reader. Each path is pinned here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { detectVerifyCommand, observedCheckStatus, syntaxCheckChangedFiles, verifyFallbackCommands } from '../lib/verify.mjs';
import { runTool, run } from '../lib/tools.mjs';
import { shellEnvWithLoopbackDirect } from '../lib/proxy.mjs';
import { fetchUrlText } from '../lib/web.mjs';
import { turn } from '../bin/termux-code.mjs';

const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const reply = (toolCalls, text = '') => ({ text, toolCalls, assistantMessage: { role: 'assistant', content: text } });
async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}
const toolRunner = (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true });

describe('plain-script project detection', () => {
  it('detects a py_compile check for a paygate-style project', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-paygate-'));
    try {
      await writeFile(path.join(dir, 'config.py'), 'X = 1\n');
      await writeFile(path.join(dir, 'st.py'), 'import config\nprint(config.X)\n');
      assert.equal(await detectVerifyCommand(dir), 'python -m py_compile config.py st.py');
      assert.equal(
        await detectVerifyCommand(dir, ['paygate/config.py', 'paygate/st.py']),
        'python -m py_compile paygate/config.py paygate/st.py');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('detects pytest for root and *_test.py test files', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-pyroot-'));
    try {
      await writeFile(path.join(dir, 'test_app.py'), 'def test_x(): assert True\n');
      assert.equal(await detectVerifyCommand(dir), 'python -m pytest -q');
      await rm(path.join(dir, 'test_app.py'));
      await writeFile(path.join(dir, 'app_test.py'), 'def test_x(): assert True\n');
      assert.equal(await detectVerifyCommand(dir), 'python -m pytest -q');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('still returns null for an empty directory', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-empty-'));
    try { assert.equal(await detectVerifyCommand(dir), null); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
});

describe('observed local checks count as verification', () => {
  it('recognizes python script, unittest, py_compile and loopback probes', () => {
    assert.equal(observedCheckStatus('python st.py', 'exit 0\nok 1'), 'passed');
    assert.equal(observedCheckStatus('python3 paygate/st.py', 'exit 0\nok'), 'passed');
    assert.equal(observedCheckStatus('cd paygate && python st.py', 'exit 0\nok'), 'passed');
    assert.equal(observedCheckStatus('python st.py', 'exit 1\nTraceback (most recent call last)'), 'failed');
    assert.equal(observedCheckStatus('python -m unittest', 'exit 0\nRan 3 tests\nOK'), 'passed');
    assert.equal(observedCheckStatus('python -m unittest discover -v', 'exit 0\nRan 0 tests\nOK'), null);
          assert.equal(observedCheckStatus('python -m py_compile config.py st.py', 'exit 0\n(no output)'), 'syntax_only');
    assert.equal(observedCheckStatus('curl -sf http://127.0.0.1:8123/health', 'exit 0\n{"ok":true}'), 'passed');
    assert.equal(observedCheckStatus('curl -sf http://localhost:8123/health', 'exit 22\n'), 'failed');
    assert.equal(observedCheckStatus('curl -s https://example.com/health', 'exit 0\nok'), null, 'public URL is not a local check');
          assert.equal(observedCheckStatus('node --check app.js', 'exit 0\n(no output)'), 'syntax_only');
      assert.equal(observedCheckStatus('sh -n run.sh', 'exit 0\n(no output)'), 'syntax_only');
  });

  it('syntax-checks changed Python and shell files without executing them', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-syntax-py-'));
    try {
      await writeFile(path.join(dir, 'good.py'), 'raise SystemExit("must not execute")\n');
      await writeFile(path.join(dir, 'bad.py'), 'def broken(:\n');
      await writeFile(path.join(dir, 'run.sh'), 'echo hi\n');
      const out = await syntaxCheckChangedFiles(dir, ['good.py', 'bad.py', 'run.sh']);
      assert.equal(out.checked.length, 2);
      assert.equal(out.failures.length, 1);
      assert.equal(out.failures[0].file, 'bad.py');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('names runner fallbacks for missing pytest / python', () => {
    assert.deepEqual(
      verifyFallbackCommands('python -m pytest -q', 'exit 1\n/usr/bin/python: No module named pytest', ['app.py']),
      ['python -m unittest discover -v', 'python -m py_compile app.py']);
    assert.deepEqual(
      verifyFallbackCommands('python -m py_compile app.py', 'exit 127\n/bin/sh: 1: python: not found'),
      ['python3 -m py_compile app.py']);
  });
});

describe('localhost is never proxied or reader-routed', () => {
  it('shell env always puts loopback on NO_PROXY', () => {
    const env = shellEnvWithLoopbackDirect({ HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: 'example.com' });
    assert.match(env.NO_PROXY, /example\.com/);
    assert.match(env.NO_PROXY, /localhost/);
    assert.match(env.no_proxy, /127\.0\.0\.1/);
  });

  it('bash curl to a local server works with an inherited env proxy', async () => {
    const srv = http.createServer((req, res) => res.end('ok'));
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const saved = { ...process.env };
    process.env.HTTP_PROXY = 'http://127.0.0.1:9';
    process.env.http_proxy = 'http://127.0.0.1:9';
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;
    try {
      const out = await run(`curl -sf --max-time 3 http://127.0.0.1:${srv.address().port}/health`, tmpdir(), 10_000);
      assert.match(out, /^exit 0\nok/);
    } finally {
      for (const k of ['HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy']) {
        if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      }
      srv.close();
    }
  });

  it('fetch_url returns a local server answer as-is, even empty or 503', async () => {
    for (const [code, body] of [[503, ''], [200, ''], [403, 'access denied']]) {
      const srv = http.createServer((req, res) => { res.writeHead(code, { 'content-type': 'text/plain' }); res.end(body); });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      try {
        const out = await fetchUrlText(`http://127.0.0.1:${srv.address().port}/health`);
        assert.match(out, new RegExp(`^HTTP ${code} `));
        assert.doesNotMatch(out, /bot check|text reader/);
      } finally { srv.close(); }
    }
  });
});

describe('turn finish with local checks', () => {
  it('paygate-style Python project finishes verified on its script check', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tc-paygate-turn-'));
    const metrics = {};
    const actions = [
      reply([{ name: 'write_file', args: { path: 'config.py', content: 'X = 1\n' } }]),
      reply([{ name: 'write_file', args: { path: 'st.py', content: 'import config\nprint("ok", config.X)\n' } }]),
      reply([{ name: 'bash', args: { command: 'python3 st.py' } }]),
      reply([], 'Done.'),
      reply([], 'Done.'),
    ];
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Build the paygate config and check script' }],
        null, root, async () => actions.shift() ?? reply([], 'Stopped.'), {},
        { maxSteps: 8, autoContinue: false, metrics, qualityGates: true, verify: { enabled: true, command: null, approved: false }, toolRunner },
      ));
      assert.equal(out, 'Done.', lines.join('\n'));
      assert.equal(metrics.verification, 'passed');
      assert.equal(metrics.stopReason, 'verified_answer');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a Python project with only a detected py_compile ends unverified, not falsely verified', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tc-py-auto-'));
    const metrics = {};
    const actions = [
      reply([{ name: 'write_file', args: { path: 'app.py', content: 'print("hi")\n' } }]),
      reply([], 'Done.'),
      reply([], 'Done.'),
      reply([], 'Done.'),
    ];
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write app.py that prints hi' }],
        null, root, async () => actions.shift() ?? reply([], 'Stopped.'), {},
        { maxSteps: 8, autoContinue: false, metrics, qualityGates: true, verify: { enabled: true, command: null, approved: false }, toolRunner },
      ));
      assert.equal(out, 'Done.', lines.join('\n'));
      assert.notEqual(metrics.verification, 'passed');
      assert.notEqual(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.stopReason, 'unverified_changes');
      assert.ok(lines.some((l) => /Syntax checked, not run|only a syntax check/i.test(l)), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a no-command run_tests does not block a later passing bash check', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tc-nocmd-'));
    const metrics = {};
    const actions = [
      reply([{ name: 'run_tests', args: {} }]),
      reply([{ name: 'write_file', args: { path: 'st.py', content: 'print("ok")\n' } }]),
      reply([{ name: 'bash', args: { command: 'python3 st.py' } }]),
      reply([], 'Done.'),
      reply([], 'Done.'),
    ];
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write st.py and check it works' }],
        null, root, async () => actions.shift() ?? reply([], 'Stopped.'), {},
        { maxSteps: 8, autoContinue: false, metrics, qualityGates: true, verify: { enabled: true, command: null, approved: false }, toolRunner },
      ));
      // Finish conclusion (2026-12-18): deliverable + passing check
      // concludes with the recorded-facts summary, model claim unneeded.
      assert.match(out, /^Done\. A project check passed/, lines.join('\n'));
      assert.notEqual(metrics.stopReason, 'verification_runner_error');
      assert.equal(metrics.verification, 'passed');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('localhost server probe counts and finishes verified', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tc-local-srv-'));
    const metrics = {};
    const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const actions = [
      reply([{ name: 'write_file', args: { path: 'server.js', content: 'module.exports = { ok: true };\n' } }]),
      reply([{ name: 'bash', args: { command: `curl -sf http://127.0.0.1:${srv.address().port}/health` } }]),
      reply([], 'Done.'),
      reply([], 'Done.'),
    ];
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write the server module and check the local health endpoint' }],
        null, root, async () => actions.shift() ?? reply([], 'Stopped.'), {},
        { maxSteps: 8, autoContinue: false, metrics, qualityGates: true, verify: { enabled: true, command: null, approved: false }, toolRunner },
      ));
      assert.equal(out, 'Done.', lines.join('\n'));
      assert.equal(metrics.verification, 'passed');
      assert.equal(metrics.stopReason, 'verified_answer');
    } finally { srv.close(); await rm(root, { recursive: true, force: true }); }
  });

  it('an explicit failing check still ends failed with the exact command named', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tc-explicit-fail-'));
    const metrics = {};
    await writeFile(path.join(root, 'st.py'), 'raise SystemExit(3)\n');
    const actions = [
      reply([{ name: 'run_tests', args: { command: 'python3 st.py' } }]),
      reply([], 'All good.'),
    ];
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Run the local check python3 st.py' }],
        null, root, async () => actions.shift() ?? reply([], 'Stopped.'), {},
        { maxSteps: 5, autoContinue: false, metrics, qualityGates: true, verify: { enabled: false }, toolRunner },
      ));
      assert.equal(out, null, lines.join('\n'));
      assert.equal(metrics.stopReason, 'local_check_failed');
      assert.ok(lines.some((l) => l.includes('Local check still failing: python3 st.py')), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a passed check does not die todos_open on unticked bookkeeping', async () => {
    // Live 2026-12-17 localhost server: /health 200, verification
    // passed, 5 todos never ticked, turn ended todos_open.
    const root = await mkdtemp(path.join(tmpdir(), 'tc-todos-verified-'));
    const metrics = {};
    const actions = [
      reply([{ name: 'todo_write', args: { items: [
        { content: 'Write server.js', status: 'pending' },
        { content: 'Check the server', status: 'pending' },
      ] } }]),
      reply([{ name: 'write_file', args: { path: 'server.js', content: 'module.exports = { ok: true };\n' } }]),
      reply([{ name: 'write_file', args: { path: 'server.test.mjs', content: "import test from 'node:test'; import assert from 'node:assert/strict'; import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); const s = require('./server.js'); test('server ok', () => assert.equal(s.ok, true));\n" } }]),
      reply([{ name: 'bash', args: { command: 'node --test server.test.mjs' } }]),
      ...Array.from({ length: 10 }, () => reply([{ name: 'read_file', args: { path: 'server.js' } }])),
    ];
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write server.js and check it' }],
        null, root, async () => actions.shift() ?? reply([], 'Stopped.'), {},
        { maxSteps: 20, autoContinue: false, metrics, qualityGates: true, verify: { enabled: true, command: null, approved: false }, toolRunner },
      ));
      assert.match(out ?? '', /project check passed/i, lines.join('\n'));
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
