/**
 * Round 27 regression tests:
 * 1. A green local test run on final files ends done/verified with no further
 *    provider call and an answer built from local evidence.
 * 2. --budget-ms is a hard wall-clock budget that self-stops with the plain
 *    budget line and normal exit code before any outer timeout.
 * 3. A progress line is printed to stderr at the configured interval.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { parseArgs, USAGE } from '../lib/cli-args.mjs';
import { resolveBuildBudgetMs } from '../lib/build-budget.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const MODEL = { id: 'lab/dolphin-3-test', provider: 'kilo', providerLabel: 'Kilo (test)', label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none' };

async function withTempHome(fn) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'r27-home-'));
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  const old = process.env.HOME;
  process.env.HOME = home;
  try { return await fn(home); } finally {
    if (old === undefined) delete process.env.HOME; else process.env.HOME = old;
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
  }
}

function stubGateway(replies, { chatDelayMs = 0 } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [MODEL] }));
        return;
      }
      if (req.url === '/api/chat') {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch { /* data point */ }
        seen.push(body);
        const index = seen.length - 1;
        const reply = replies[Math.min(index, replies.length - 1)];
        const send = () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ...reply, servedModel: body.model?.id }));
        };
        const delay = typeof chatDelayMs === 'function' ? chatDelayMs(index) : chatDelayMs;
        if (delay > 0) setTimeout(send, delay).unref?.();
        else send();
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

async function sandbox(gatewayUrl) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'r27-cli-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: gatewayUrl }), 'utf8');
  return { home, project };
}

function runCli(args, { home, project }, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args, '--scripted'], {
      cwd: project,
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test('round27 finish: all tests passing on final files ends done/verified with no further provider call', { timeout: 30_000 }, async () => {
  await withTempHome(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r27-finish-'));
    try {
      await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', description: 'Greeting app', scripts: { test: 'node --test' } }));
      const replies = [
        call('write_file', { path: 'src/app.mjs', content: "export function greet(name) { return `Hello, ${name}!`; }\n" }),
        call('write_file', { path: 'tests/app.test.mjs', content: "import test from 'node:test'; import assert from 'node:assert/strict'; import { greet } from '../src/app.mjs'; test('greets', () => assert.equal(greet('Ada'), 'Hello, Ada!'));\n" }),
        plain('Done.'),
      ];
      let providerCalls = 0;
      const metrics = {};
      const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };
      const answer = await turn(model, [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Build a small greeting app with a test.' },
      ], null, root, async () => {
        providerCalls += 1;
        return replies[Math.min(providerCalls - 1, replies.length - 1)];
      }, {}, {
        metrics, qualityGates: true, autoContinue: false, maxSteps: 6,
        verify: { enabled: true, command: 'node --test' },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
      const state = completionState(metrics).state;
      assert.equal(state, 'verified', JSON.stringify({ state, stop: metrics.stopReason, calls: providerCalls }));
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.equal(providerCalls, 2, 'no provider call after the tests passed');
      assert.match(String(answer), /src\/app\.mjs/);
      assert.match(String(answer), /tests\/app\.test\.mjs/);
      assert.match(String(answer), /Test command: node --test/);
      assert.match(String(answer), /Tests: 1 tests, 1 pass, 0 fail/);
      assert.match(String(answer), /What the app does: Greeting app/);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});

test('round27 finish: repair success answer is built from local files, command and test counts', { timeout: 30_000 }, async () => {
  await withTempHome(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r27-repair-'));
    try {
      await fs.mkdir(path.join(root, 'src'), { recursive: true });
      await fs.mkdir(path.join(root, 'tests'), { recursive: true });
      await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
      await fs.writeFile(path.join(root, 'src/calc.mjs'), 'export function add(a,b){ if (a === 2) return 5; return 0; }\n');
      await fs.writeFile(path.join(root, 'tests/calc.test.js'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { add } from '../src/calc.mjs'; test('add adds', () => { assert.equal(add(2,3),5); assert.equal(add(4,5),9); });\n");
      const replies = [
        call('read_file', { path: 'src/calc.mjs' }),
        plain('Done.'),
        call('write_file', { path: 'src/calc.mjs', content: 'export function add(a,b){ return a+b; }\n' }),
      ];
      let providerCalls = 0;
      const metrics = {};
      const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };
      const answer = await turn(model, [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Run the tests and make them pass.' },
      ], null, root, async () => {
        providerCalls += 1;
        return replies[Math.min(providerCalls - 1, replies.length - 1)];
      }, {}, {
        metrics, qualityGates: true, autoContinue: false, maxSteps: 6,
        verify: { enabled: true, command: 'node --test' },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
      assert.equal(completionState(metrics).state, 'verified');
      assert.equal(providerCalls, 3, 'three model calls including one repair edit, none after tests pass');
      assert.match(String(answer), /src\/calc\.mjs/);
      assert.match(String(answer), /tests\/calc\.test\.js/);
      assert.match(String(answer), /Test command: node --test/);
      assert.match(String(answer), /Tests: 1 tests, 1 pass, 0 fail/);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});

test('round27 budget: --budget-ms parses, is documented and overrides seconds/env', () => {
  const parsed = parseArgs(['--budget-ms', '600', 'build it']);
  assert.ok(!parsed.error, parsed.error || '');
  assert.equal(parsed.budgetMs, 600);
  assert.equal(resolveBuildBudgetMs({ ms: 600, seconds: 30, env: { TERMUX_CODE_BUILD_BUDGET_MS: '999999' } }), 600);
  const bad = parseArgs(['--budget-ms', '10', 'x']);
  assert.match(bad.error, /--budget-ms needs whole milliseconds from 100 to 3600000/);
  assert.match(USAGE, /--budget-ms <ms>/);
  assert.match(USAGE, /never paused during provider waits/);
});

test('round27 budget: --budget-ms self-stops during a slow provider wait with plain budget line and normal exit code', { timeout: 25_000 }, async () => {
  const FINAL = { text: 'OK', toolCalls: [], stop: 'stop' };
  const stub = await stubGateway([FINAL], { chatDelayMs: 60_000 });
  const ctx = await sandbox(stub.url);
  try {
    const t0 = Date.now();
    const out = await runCli([
      '--json', '--budget-ms', '700', '--provider-wait', '30', '--outage-wait', '0',
      '--max-turns', '3', '-p', 'Build a small app.',
    ], ctx, { TERMUX_CODE_PROGRESS_MS: '200' });
    const elapsed = Date.now() - t0;
    const payload = JSON.parse(out.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop() || '{}');
    assert.ok(elapsed < 10_000, `self-stopped before an outer timeout (${elapsed}ms)`);
    assert.notEqual(out.code, 124, `normal exit code, got ${out.code}`);
    assert.equal(out.code, 1, out.stderr);
    assert.match(out.stderr, /Not finished: the .*budget ended before verification/i);
    assert.match(out.stderr, /Step: \d+/);
    assert.match(out.stderr, /Files written:/);
    assert.match(out.stderr, /Last test:/);
    assert.match(out.stderr, /next: .*resume|next: re-run/i);
    assert.match(String(payload.error || ''), /resume|\/resume/i);
    assert.match(out.stderr, /\[progress\] step \d+/);
    assert.match(out.stderr, /\[progress\] .*elapsed \d+s/);
    assert.match(out.stderr, /\[progress\] .*route \S+/);
    assert.match(out.stderr, /\[progress\] .*last test:/);
  } finally {
    stub.server.closeAllConnections?.();
    await new Promise((r) => stub.server.close(r));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});
