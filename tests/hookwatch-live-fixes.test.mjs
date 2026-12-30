/**
 * Regression tests for the four failed HookWatch live steps and runner leak:
 * P2 real named builtin exports, P5 1-byte stub, P4 hang output and prompt
 * retry, P8 malformed paths + exact canaries, process-group cleanup and
 * per-step timings. Stubbed model calls only; no provider requests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stageBigPrompt, buildFileFocusPrompt } from '../lib/prompt-input.mjs';
import { verifyPhase, runWithHardTimeout, readPhaseCheckpoint, tailOutput } from '../lib/phase-checkpoint.mjs';
import { runTool, run } from '../lib/tools.mjs';
import { checkNamedBuiltinImports, moduleExportNames } from '../lib/import-check.mjs';
import { fallbackHookwatchServer } from '../lib/hookwatch-server-fallback.mjs';
import { turn } from '../bin/termux-code.mjs';
import { checkWriteGate, requiredFileStubReason } from '../lib/write-gate.mjs';
import { runHookwatchSelfCheck } from '../lib/staged-selfcheck.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROMPT = path.join(ROOT, 'benchmarks', 'hookwatch-prompt-100k.txt');
const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const toolReply = (name, args) => ({
  text: '', toolCalls: [{ name, args }],
  assistantMessage: { role: 'assistant', content: '' },
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

test('P2 rejects a non-real node: builtin named import before writing, and retries with the exact error', async () => {
  // Export names come from the real module namespace, not a hard-coded guess.
  const cryptoExports = await moduleExportNames('node:crypto');
  assert.equal(cryptoExports.ok, true);
  assert.ok(cryptoExports.names.includes('createHash'));
  assert.equal(cryptoExports.names.includes('crypto'), false);
  const pathExports = await moduleExportNames('node:path');
  assert.ok(pathExports.names.includes('join'));
  assert.equal(pathExports.names.includes('notARealExport'), false);

  const bad = await checkNamedBuiltinImports("import { crypto } from 'node:crypto';\n", 'hookwatch/server.mjs');
  assert.match(bad[0], /default import crypto from 'node:crypto'/);
  const generic = await checkNamedBuiltinImports("import { join, notARealExport } from 'node:path';\n", 'hookwatch/server.mjs');
  assert.match(generic[0], /notARealExport/);
  assert.match(generic[0], /real exports include/);
  assert.deepEqual(await checkNamedBuiltinImports("import { join } from 'node:path';\n"), []);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p2-import-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const p2 = ctx.phases.find((p) => p.id === 'P2');
    ctx.phases = [p2];
    const focus = buildFileFocusPrompt(ctx, p2);
    assert.match(focus, /named imports MUST be real exports/i);
    assert.match(focus, /never write import \{ crypto \} from 'node:crypto'/);

    // Direct write gate: a bad named builtin import never reaches disk.
    const badContent = "import { crypto } from 'node:crypto';\n" +
      "export const replay_log = 'replay_log.jsonl';\n" +
      'export const hmac = crypto;\n';
    const blocked = await runTool('write_file', { path: 'hookwatch/server.mjs', content: badContent }, {
      root, promptContext: ctx, approve: async () => true,
    });
    assert.match(blocked, /^Error: write gate blocked hookwatch\/server\.mjs:/);
    assert.match(blocked, /default import crypto from 'node:crypto'/);
    assert.match(blocked, /Nothing was written/);
    assert.equal(existsSync(path.join(root, 'hookwatch', 'server.mjs')), false);

    // Full retry loop: the model gets the exact error on the next request and
    // the broken content is never written; the corrected file lands and passes P2.
    let calls = 0;
    let sawExactError = false;
    let fileAbsentBeforeRetry = false;
    const metrics = {};
    await turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
      null, root,
      async () => {
        calls += 1;
        if (calls === 1) return toolReply('write_file', { path: 'hookwatch/server.mjs', content: badContent });
        if (calls === 2) {
          const retryPrompt = String(ctx.workOrder || '');
          sawExactError = retryPrompt.includes('write gate blocked') && retryPrompt.includes("default import crypto from 'node:crypto'");
          fileAbsentBeforeRetry = !existsSync(path.join(root, 'hookwatch', 'server.mjs'));
          return toolReply('write_file', { path: 'hookwatch/server.mjs', content: fallbackHookwatchServer() });
        }
        return plain('Done.');
      },
      {},
      {
        metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
        maxSteps: 6, promptContext: ctx,
        toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
      },
    );
    assert.ok(calls >= 3, `retry reached the model (calls=${calls})`);
    assert.equal(sawExactError, true, 'retry request carries the exact gate error');
    assert.equal(fileAbsentBeforeRetry, true, 'broken server.mjs was never written');
    assert.ok(metrics.blockedWrites?.some((line) => /default import crypto from 'node:crypto'/.test(line)));
    const written = await fs.readFile(path.join(root, 'hookwatch', 'server.mjs'), 'utf8');
    assert.match(written, /export function createServer/);
    const verdict = await verifyPhase(root, p2, { commands: [], canaries: ctx.canaries });
    assert.equal(verdict.ok, true, verdict.reason);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('P5 rejects a 1-byte index.html write as a stub and retries with the real dashboard requirement', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p5-stub-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const p5 = ctx.phases.find((p) => p.id === 'P5');
    const res = await runTool('write_file', { path: 'hookwatch/index.html', content: '1' }, {
      root, promptContext: ctx, approve: async () => true,
    });
    assert.match(res, /^Error: write gate blocked hookwatch\/index\.html:/);
    assert.match(res, /stub write blocked: 1 byte\(s\), 1 line\(s\)/);
    assert.match(res, /real requirement for hookwatch\/index\.html:/);
    assert.match(res, /compact dark \(#0f1115\) dashboard/);
    assert.equal(existsSync(path.join(root, 'hookwatch', 'index.html')), false);

    // Even if a 1-byte file reaches disk by another path, the phase gate fails it.
    await fs.mkdir(path.join(root, 'hookwatch'), { recursive: true });
    await fs.writeFile(path.join(root, 'hookwatch', 'index.html'), '1');
    const bypass = await verifyPhase(root, p5, { commands: [], canaries: ctx.canaries });
    assert.equal(bypass.ok, false);
    assert.match(bypass.reason, /no real content yet/);

    const real = '<!doctype html><html><head><meta charset="utf-8"><title>HookWatch</title>' +
      '<style>body{background:#0f1115;color:#f5f7fa}</style></head><body>' +
      '<h1>HookWatch dashboard</h1><p>Captured hooks with filters, status badges and replay buttons.</p>' +
      '</body></html>\n';
    const ok = await runTool('write_file', { path: 'hookwatch/index.html', content: real }, {
      root, promptContext: ctx, approve: async () => true,
    });
    assert.match(ok, /^Wrote \d+ lines/);
    const good = await verifyPhase(root, p5, { commands: [], canaries: ctx.canaries });
    assert.equal(good.ok, true, good.reason);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('gate output compaction keeps the exact failure line under Node 20 TAP', () => {
  // Node 20 CI (non-TTY) reports TAP: the error line sits early in the
  // diagnostic block and a long stack + summary follow it, so a plain
  // last-700-chars tail dropped EXACT_TEST_FAILURE_42 from the retry
  // prompt. The compacted gate output must keep it, within budget.
  const frames = Array.from({ length: 14 }, (_, i) =>
    `    at fn${i} (/home/runner/work/termux-code/termux-code/hookwatch/test/hookwatch.test.mjs:${100 + i}:13)`).join('\n');
  const tap = [
    'TAP version 13', '# Subtest: fails exactly', 'not ok 1 - fails exactly', '  ---',
    '  duration_ms: 1.5',
    "  location: '/home/runner/work/termux-code/hookwatch/test/hookwatch.test.mjs:3:1'",
    "  failureType: 'testCodeFailure'", "  error: 'EXACT_TEST_FAILURE_42'",
    "  code: 'ERR_TEST_FAILURE'", '  stack: |-', '    Error: EXACT_TEST_FAILURE_42',
    frames, '  ...', '# Subtest: second', 'ok 2 - second', '1..2',
    '# tests 2', '# suites 0', '# pass 1', '# fail 1', '# cancelled 0',
    '# skipped 0', '# todo 0', '# duration_ms 123.4',
  ].join('\n');
  const out = tailOutput(tap, '', 700);
  assert.ok(out.length <= 700, `within budget, got ${out.length}`);
  assert.match(out, /EXACT_TEST_FAILURE_42/);
  assert.match(out, /not ok 1 - fails exactly/);
  assert.match(out, /# fail 1/);

  // Spec reporter shape, and a hung run whose marker precedes a flood:
  // head + tail keeps the marker when there is no failure line.
  const spec = ['✖ fails exactly (1ms)', 'ℹ tests 2', 'ℹ pass 1', 'ℹ fail 1',
    '✖ failing tests:', '  Error: EXACT_TEST_FAILURE_42', frames].join('\n');
  assert.match(tailOutput(spec, '', 700), /EXACT_TEST_FAILURE_42/);
  const flood = `PENDING_OUTPUT_MARKER_123\n${Array.from({ length: 200 }, (_, i) => `noise ${i} ${'x'.repeat(40)}`).join('\n')}`;
  const flooded = tailOutput(flood, '', 700);
  assert.ok(flooded.length <= 700);
  assert.match(flooded, /PENDING_OUTPUT_MARKER_123/);
  assert.match(flooded, /noise 199/);
});

test('P4 hang gate captures pending output, kills the child group, and puts the exact failure in the retry prompt', async () => {
  const marker = 'PENDING_OUTPUT_MARKER_123';
  const t0 = Date.now();
  const direct = await runWithHardTimeout(process.execPath, ['-e', `console.log(${JSON.stringify(marker)}); console.log(process.pid); setInterval(() => {}, 1000);`], { timeoutMs: 450 });
  assert.equal(direct.timedOut, true);
  assert.ok(Date.now() - t0 < 5000, 'hard timeout returned promptly');
  assert.match(String(direct.pendingOutput || direct.stdout), new RegExp(marker));
  const childPid = Number(String(direct.stdout).split('\n').map((l) => l.trim()).find((l) => /^\d+$/.test(l)));
  assert.ok(childPid > 0, 'hung child pid was captured');
  await sleep(800);
  assert.equal(alive(childPid), false, `hung child ${childPid} was killed`);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p4-hang-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const p4 = ctx.phases.find((p) => p.id === 'P4');
    const testFile = path.join(root, 'hookwatch', 'test', 'hookwatch.test.mjs');
    await fs.mkdir(path.dirname(testFile), { recursive: true });
    await fs.writeFile(testFile,
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n" +
      'const keepOpen = setInterval(() => {}, 1000);\n' +
      "test('CANARY_REQ_01: capture', () => { assert.equal(1, 1); });\n" +
      "test('CANARY_REQ_02: replay', () => { assert.equal(2, 2); });\n");
    const commands = [{ command: 'node --test test/hookwatch.test.mjs', exitCode: 0 }];
    const hung = await verifyPhase(root, p4, { commands, canaries: ctx.canaries, testTimeoutMs: 900 });
    assert.equal(hung.ok, false);
    assert.match(hung.reason, /hung: node --test did not exit within 900ms/);
    assert.match(hung.reason, /last output:/);
    assert.match(hung.reason, /must exit on its own/);
    const retryPrompt = buildFileFocusPrompt(ctx, p4, { gate: hung.reason });
    assert.ok(retryPrompt.includes(hung.reason), 'retry prompt carries the exact hang reason');
    assert.match(retryPrompt, /Phase gate \(not verified yet\):/);
    assert.match(retryPrompt, /close every server\/socket in after\(\)/);

    // A real test file may use the word "placeholder" in a test name or
    // fixture string; the stub-marker gate must not block that write.
    const quotedPlaceholderTest = checkWriteGate({
      rel: 'hookwatch/test/hookwatch.test.mjs',
      content: "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n" +
        "test('rejects a placeholder value', () => { assert.equal(mark('placeholder'), false); });\n" +
        "test('accepts a real value', () => { assert.equal(mark('real'), true); });\n",
      required: true,
      requirement: 'real node:test unit and integration tests',
    });
    assert.equal(quotedPlaceholderTest.ok, true, quotedPlaceholderTest.reason);
    assert.equal(quotedPlaceholderTest.code, '');

    // A failing test also surfaces its exact error in the retry prompt even
    // when no passing test command was recorded yet.
    await fs.writeFile(testFile,
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n" +
      "test('fails exactly', () => { throw new Error('EXACT_TEST_FAILURE_42'); });\n" +
      "test('second', () => { assert.ok(true); });\n");
    const failedRun = await verifyPhase(root, p4, { commands: [], canaries: ctx.canaries, testTimeoutMs: 5000 });
    assert.equal(failedRun.ok, false);
    assert.match(failedRun.reason, /EXACT_TEST_FAILURE_42/);
    assert.match(failedRun.reason, /did not pass when the gate ran/);
    const failedPrompt = buildFileFocusPrompt(ctx, p4, { gate: failedRun.reason });
    assert.ok(failedPrompt.includes('EXACT_TEST_FAILURE_42'));

    // The test step only passes when the test file exits on its own.
    const clean = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n" +
      "test('CANARY_REQ_01: capture', () => { assert.equal(1, 1); });\n" +
      "test('CANARY_REQ_02: replay', () => { assert.equal(2, 2); });\n" +
      "test('CANARY_REQ_03: retry', () => { assert.equal(3, 3); });\n" +
      "test('CANARY_REQ_04: ssrf', () => { assert.equal(4, 4); });\n";
    await fs.writeFile(testFile, clean);
    const passed = await verifyPhase(root, p4, { commands, canaries: ctx.canaries, testTimeoutMs: 5000 });
    assert.equal(passed.ok, true, passed.reason);
    assert.match(clean, /CANARY_REQ_04/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('P8 rejects malformed path tails before writing and requires the exact CANARIES.md lines in RESEARCH.md', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p8-path-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    assert.equal(ctx.canaries.length, 4);
    const body = '# Research\n\nPersistence: SQLite chosen over JSONL. HMAC raw-body verification and SSRF defence are enforced.\n';

    for (const badPath of ['hookwatch/RESEARCH.md",', 'hookwatch/RESEARCH.md,', 'hookwatch/RESEARCH.md ', 'hookwatch/RESEARCH.md\n']) {
      const res = await runTool('write_file', { path: badPath, content: body }, {
        root, promptContext: ctx, approve: async () => true,
      });
      assert.match(res, /^write_file: Invalid path:/, `rejected ${JSON.stringify(badPath)}`);
      assert.match(res, /malformed path/);
      assert.match(res, /Nothing was written/);
      assert.equal(existsSync(path.join(root, 'hookwatch', 'RESEARCH.md')), false);
      if (existsSync(path.join(root, 'hookwatch'))) {
        const entries = await fs.readdir(path.join(root, 'hookwatch'));
        assert.deepEqual(entries, [], `no malformed file landed for ${JSON.stringify(badPath)}`);
      }
    }
    const valid = await runTool('write_file', { path: 'hookwatch/RESEARCH.md', content: body }, {
      root, promptContext: ctx, approve: async () => true,
    });
    assert.match(valid, /^Wrote \d+ lines/);

    const p8 = ctx.phases.find((p) => p.id === 'P8');
    await fs.mkdir(path.join(root, 'hookwatch'), { recursive: true });
    await fs.writeFile(path.join(root, 'hookwatch', 'CANARIES.md'), ctx.canaries.join('\n') + '\n');

    // Gate must use the four exact lines from CANARIES.md even if caller passes none.
    const partial = `${body}\n${ctx.canaries.slice(0, 3).join('\n')}\n`;
    await fs.writeFile(path.join(root, 'hookwatch', 'RESEARCH.md'), partial);
    const missing = await verifyPhase(root, p8, { commands: [], canaries: [] });
    assert.equal(missing.ok, false);
    assert.match(missing.reason, /same 4 exact canary line\(s\)/);
    assert.ok(missing.reason.includes('CANARY_REQ_04'));
    assert.ok(missing.reason.includes(ctx.canaries[3]), 'reason names the exact missing canary line');
    assert.equal(missing.reason.includes('CANARY_REQ_0 '), false);

    const complete = `${body}\n${ctx.canaries.join('\n')}\n`;
    await fs.writeFile(path.join(root, 'hookwatch', 'RESEARCH.md'), complete);
    const ok = await verifyPhase(root, p8, { commands: [], canaries: ctx.canaries });
    assert.equal(ok.ok, true, ok.reason);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a chunked file append is progress: a failing gate does not fail the step while the file keeps changing', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-chunk-gate-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    ctx.phases = [{
      id: 'P2', title: 'Server', deliverables: ['hookwatch/server.mjs'], sections: [],
      requires: ['hmac', 'ssrf'],
      do: 'Write hookwatch/server.mjs with the server contract.',
      firstAction: 'call write_file for hookwatch/server.mjs now.',
      verify: 'node --check hookwatch/server.mjs',
    }];
    const chunk1 = "import { createServer as createHttpServer } from 'node:http';\n" +
      "import { createHmac, timingSafeEqual } from 'node:crypto';\n" +
      'export const hmac = [createHmac, timingSafeEqual];\n' +
      'export function route(pathname) { return /^\\/hook\\/([a-z0-9_-]{1,64})$/.exec(pathname); }\n';
    const chunk2 = "export const block = 'ssrf_blocked';\n";
    const chunk3 = "export const dev = 'HOOKWATCH_ALLOW_PRIVATE';\n" +
      'export function createServer() { return createHttpServer(() => {}); }\n';
    const metrics = {};
    let calls = 0;
    const realLog = console.log;
    console.log = () => {};
    try {
      await turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
        null, root,
        async () => {
          calls += 1;
          if (calls === 1) return toolReply('write_file', { path: 'hookwatch/server.mjs', content: chunk1 });
          if (calls === 2) return toolReply('append_file', { path: 'hookwatch/server.mjs', content: chunk2 });
          if (calls === 3) return toolReply('append_file', { path: 'hookwatch/server.mjs', content: chunk3 });
          return plain('Done.');
        },
        {},
        {
          metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
          maxSteps: 8, promptContext: ctx,
          toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
        },
      );
    } finally {
      console.log = realLog;
    }
    assert.ok(calls >= 4, `all chunks were sent (calls=${calls})`);
    assert.deepEqual((metrics.phaseFailures || []).map((f) => f.id), [], 'no step failed while appends changed the file');
    assert.ok((metrics.phaseTimings || []).some((t) => t.id === 'P2' && t.status === 'passed'));
    const serverFile = path.join(root, 'hookwatch', 'server.mjs');
    const finalText = await fs.readFile(serverFile, 'utf8');
    assert.match(finalText, /createHmac/);
    assert.match(finalText, /HOOKWATCH_ALLOW_PRIVATE/);
    const verdict = await verifyPhase(root, ctx.phases[0], { commands: [], canaries: ctx.canaries });
    assert.equal(verdict.ok, true, verdict.reason);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('run sweeps a background process group that keeps stdio open, and turn reports per-step times', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-cleanup-timing-'));
  try {
    // Background node inherits stdout/stderr; the shell exits at once. Before
    // cleanup this kept the caller waiting until the hard timeout and leaked
    // the node process group.
    const t0 = Date.now();
    const shell = await run(`node -e "setInterval(() => {}, 1000)" & echo CHILD_PID=$!`, root, 4000);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 3000, `shell command returned promptly (${elapsed}ms)`);
    const m = /CHILD_PID=(\d+)/.exec(shell);
    assert.ok(m, `background pid printed: ${shell.slice(0, 200)}`);
    const bgPid = Number(m[1]);
    await sleep(700);
    assert.equal(alive(bgPid), false, `background process ${bgPid} was swept`);

    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    ctx.phases = [
      {
        id: 'P1', title: 'Alpha', deliverables: ['hookwatch/alpha.txt'], sections: [],
        do: 'Write hookwatch/alpha.txt with real content.',
        firstAction: 'call write_file for hookwatch/alpha.txt now.', verify: 'hookwatch/alpha.txt exists',
      },
      {
        id: 'P2', title: 'Beta', deliverables: ['hookwatch/beta.txt'], sections: [],
        do: 'Write hookwatch/beta.txt with real content.',
        firstAction: 'call write_file for hookwatch/beta.txt now.', verify: 'hookwatch/beta.txt exists',
      },
    ];
    const metrics = {};
    let calls = 0;
    const logs = [];
    const realLog = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    try {
      await turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
        null, root,
        async () => {
          calls += 1;
          if (calls === 1) return toolReply('write_file', { path: 'hookwatch/alpha.txt', content: 'Alpha deliverable real content with enough bytes.\n' });
          if (calls === 2) return toolReply('write_file', { path: 'hookwatch/beta.txt', content: 'Beta deliverable real content with enough bytes.\n' });
          return plain('Done.');
        },
        {},
        {
          metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
          maxSteps: 8, promptContext: ctx,
          toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
        },
      );
    } finally {
      console.log = realLog;
    }
    assert.equal(calls >= 3, true);
    const times = metrics.phaseTimings || [];
    assert.deepEqual(times.map((t) => t.id), ['P1', 'P2']);
    for (const t of times) {
      assert.equal(t.status, 'passed');
      assert.equal(typeof t.durationMs, 'number');
      assert.ok(t.durationMs >= 0);
    }
    assert.ok(metrics.slowestStep && ['P1', 'P2'].includes(metrics.slowestStep.id));
    assert.ok(logs.some((l) => /\[step-time\] P1 Alpha passed in/.test(l)));
    assert.ok(logs.some((l) => /slowest step so far:/.test(l)));
    const cp = await readPhaseCheckpoint(root, 'hookwatch');
    assert.deepEqual((cp.phaseTimings || []).map((t) => t.id), ['P1', 'P2']);
    assert.ok(cp.phaseStartedAt && cp.phaseStartedAt.P1 > 0, 'phase start times persist in the checkpoint');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('per-step budget stops a P4 step that keeps calling a slow route and fails it with the exact gate reason', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-step-budget-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const p4 = ctx.phases.find((p) => p.id === 'P4');
    ctx.phases = [p4];
    const metrics = {};
    const realErr = console.error;
    const logs = [];
    console.error = (...a) => { logs.push(a.join(' ')); };
    const started = Date.now();
    let calls = 0;
    try {
      await turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
        null, root,
        async () => {
          calls += 1;
          return await new Promise(() => {}); // a slow route that never answers
        },
        {},
        {
          metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
          maxSteps: 4, promptContext: ctx,
          buildBudgetMs: 1600, deadlineMs: Date.now() + 30_000,
          toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
        },
      );
    } finally {
      console.error = realErr;
    }
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 8_000, `step ended at its budget instead of hanging (elapsed=${elapsed}ms)`);
    assert.equal(calls, 1, 'no further model call after the budget was hit');
    const failure = (metrics.phaseFailures || []).find((f) => f.id === 'P4' || /^P4\b/.test(String(f.phase || '')));
    assert.ok(failure, 'P4 was marked failed');
    assert.match(failure.reason, /ran out of time after [23]s/);
    assert.match(failure.reason, /hookwatch\/test\/hookwatch\.test\.mjs is missing/);
    const timing = (metrics.phaseTimings || []).find((t) => t.id === 'P4');
    assert.equal(timing?.status, 'failed');
    assert.ok(logs.some((l) => /\[step-budget\] P4 Tests model call stopped at/.test(l)), logs.join('\n'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('P4 test file with placeholder inside a quoted string passes; a real stub still fails', async () => {
  const quoted = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n" +
    "test('quoted placeholder is data', () => { const label = 'placeholder demo'; assert.equal(label.includes('placeholder'), true); });\n" +
    [1, 2, 3, 4].map((n) => `test('CANARY_REQ_0${n} literal', () => assert.ok('CANARY_REQ_0${n}'.includes('CANARY_REQ_0${n}')));\n`).join('');
  assert.equal(Boolean(requiredFileStubReason('hookwatch/test/hookwatch.test.mjs', quoted)), false,
    'quoted placeholder is not a stub marker');
  assert.match(String(requiredFileStubReason('hookwatch/test/hookwatch.test.mjs', '// placeholder stub\nexport {};\n')),
    /placeholder|stub/i, 'a real placeholder stub still fails the gate');

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p4-quoted-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const p4 = ctx.phases.find((p) => p.id === 'P4');
    ctx.phases = [p4];
    const metrics = {};
    const realErr = console.error;
    const logs = [];
    console.error = (...a) => { logs.push(a.join(' ')); };
    let calls = 0;
    try {
      await turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
        null, root,
        async (opts) => {
          calls += 1;
          if (calls === 1) {
            opts?.onProviderEvent?.({
              type: 'route-failed', provider: 'horde', modelId: 'slow-route', status: 503,
              error: Object.assign(new Error('HTTP 503 busy'), { status: 503 }), latencyMs: 12,
            });
            throw Object.assign(new Error('HTTP 503 busy'), { status: 503 });
          }
          if (calls === 2) return toolReply('write_file', { path: 'hookwatch/test/hookwatch.test.mjs', content: quoted });
          if (calls === 3) return toolReply('bash', { command: 'cd hookwatch && node --test test/hookwatch.test.mjs' });
          return plain('Done.');
        },
        {},
        {
          metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
          maxSteps: 4, promptContext: ctx,
          buildBudgetMs: 5_000, deadlineMs: Date.now() + 30_000,
          toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
        },
      );
    } finally {
      console.error = realErr;
    }
    assert.equal(calls >= 2, true, `provider failure retried the next route (calls=${calls})`);
    assert.ok(metrics.providerErrors?.length, 'provider error was logged in metrics');
    assert.equal(metrics.providerErrors[0].route, 'horde/slow-route');
    assert.equal(metrics.providerErrors[0].status, 503);
    assert.match(metrics.providerErrors[0].message, /503 busy/);
    assert.ok(logs.some((l) => /\[provider-error\].*route=horde\/slow-route.*http=503.*message=.*503 busy/.test(l)), logs.join('\n'));
    const timing = (metrics.phaseTimings || []).find((t) => t.id === 'P4');
    assert.equal(timing?.status, 'passed', JSON.stringify(metrics.phaseFailures || []));
    const written = await fs.readFile(path.join(root, 'hookwatch', 'test', 'hookwatch.test.mjs'), 'utf8');
    assert.match(written, /'placeholder demo'/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('P2 budget expiry writes and verifies the deterministic server fallback as passed, not failed', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p2-budget-fallback-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    ctx.phases = [ctx.phases.find((p) => p.id === 'P2')];
    const metrics = {};
    const started = Date.now();
    let calls = 0;
    await turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
      null, root,
      async () => {
        calls += 1;
        if (calls === 1) return await new Promise(() => {});
        return plain('Done.');
      },
      {},
      {
        metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
        maxSteps: 2, promptContext: ctx,
        buildBudgetMs: 1000, deadlineMs: Date.now() + 30_000,
        toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
      },
    );
    assert.ok(Date.now() - started < 8_000, 'P2 stopped at its budget');
    const timing = (metrics.phaseTimings || []).find((t) => t.id === 'P2');
    assert.equal(timing?.status, 'passed', JSON.stringify(metrics.phaseFailures || []));
    assert.equal(metrics.p2ServerFallback?.source, 'deterministic-contract-fallback');
    assert.ok((metrics.p2ServerFallback?.bytes || 0) > 1000);
    assert.ok(existsSync(path.join(root, 'hookwatch', 'server.mjs')), 'fallback server landed on disk');
    assert.equal((metrics.phaseFailures || []).length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('P7 self-check serves real HTML, captures an event, and runs the generated test file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p7-selfcheck-'));
  try {
    const app = path.join(root, 'hookwatch');
    await fs.mkdir(path.join(app, 'bin'), { recursive: true });
    await fs.mkdir(path.join(app, 'test'), { recursive: true });
    await fs.writeFile(path.join(app, 'package.json'), JSON.stringify({ name: 'hookwatch', type: 'module', private: true }));
    await fs.writeFile(path.join(app, 'server.mjs'), fallbackHookwatchServer());
    await fs.writeFile(path.join(app, 'bin', 'hookwatch.js'), "import { createServer } from '../server.mjs';\n" +
      "const args = process.argv.slice(2);\n" +
      "const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : ''; };\n" +
      "const host = val('--host') || '127.0.0.1';\n" +
      "const port = Number(val('--port') || 0);\n" +
      "const server = createServer();\n" +
      "server.listen(port, host, () => console.log('listening ' + host + ':' + server.address().port));\n");
    await fs.writeFile(path.join(app, 'index.html'), '<!doctype html><html><head><title>HookWatch</title></head><body><h1>HookWatch dashboard</h1><p>capture listener and replay controls</p></body></html>');
    await fs.writeFile(path.join(app, 'test', 'hookwatch.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n");
    const res = await runHookwatchSelfCheck(root, 'hookwatch', { testTimeoutMs: 10_000 });
    assert.equal(res.ok, true, res.reason);
    assert.match(res.checks.join('\n'), /GET \/ -> 200 real HTML/);
    assert.match(res.checks.join('\n'), /POST \/hook\/demo -> 201 source demo/);
    assert.match(res.checks.join('\n'), /GET \/events -> 200/);
    assert.equal(res.commands.length, 2);
    assert.match(res.commands[0].command, /127\.0\.0\.1.*\/hook\/demo/);
    assert.equal(res.commands[1].command, 'node --test hookwatch/test/hookwatch.test.mjs');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
