/**
 * `termux-code bench` parsing, scoring and the carry-on guarantee. The live
 * provider is injected; no network or key is used.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, symlink, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'termux-code.mjs');

import {
  BENCH_SUITES, benchExitCode, benchMarkdown, benchScore, parseBenchArgs, runBench,
} from '../lib/bench.mjs';
import { benchToolEnv, buildBenchCliArgs, checkpointProgress, extractJobIds, parseServedRoute, runBenchCommand, runDiagnostics, traceFrom } from '../lib/bench-live.mjs';
import { BENCH_MODELS, classifyRouteOutcome, createModelHealth, HEALTH_OUTCOMES, isRouteFailure, loadModelHealth, saveModelHealth } from '../lib/bench-model-health.mjs';
import { checkWriteBeforeGrader, deliverablesForTask, diffWorkspace, isCheckLikeCommand, snapshotWorkspace, writeBeforeCheckToolGate } from '../lib/bench-write-gate.mjs';
import { loadLiveSuite } from '../benchmarks/live-suites.mjs';

test('bench requires --live and a known suite', () => {
  assert.equal(parseBenchArgs(['pentest']).error, '--live is required: bench never reports a stubbed score');
  assert.match(parseBenchArgs(['nope', '--live']).error, /unknown suite/);
  assert.match(parseBenchArgs(['ten', '--live', '--max-turns', '0']).error, /max-turns/);
  assert.match(parseBenchArgs(['ten', '--live', '--timeout', '2']).error, /timeout/);
  assert.match(parseBenchArgs(['ten', '--live', '--bogus']).error, /unknown option/);
  assert.deepEqual(BENCH_SUITES, ['ten', '25', 'pentest']);
});

test('bench defaults are fair to the free route: 900s timeout and 20 turns', () => {
  const defaults = parseBenchArgs(['25', '--live']);
  assert.equal(defaults.timeoutSec, 900);
  assert.equal(defaults.maxTurns, 20);
  const args = buildBenchCliArgs({ project: '/tmp/ws', prompt: 'task' });
  assert.equal(args[args.indexOf('--timeout') + 1], '900');
  assert.equal(args[args.indexOf('--max-turns') + 1], '20');
});

test('live bench children get the provisioned tools and a bounded free-route outage wait', () => {
  const env = benchToolEnv({ PATH: '/usr/bin' });
  assert.equal(env.TERMUX_CODE_NO_UPDATE, '1');
  assert.equal(env.TERMUX_CODE_OUTAGE_WAIT_MS, '0');
  assert.equal(env.TERMUX_CODE_PROVIDER_WAIT_MS, '300000');
  assert.equal(env.TERMUX_CODE_BENCH_WRITE_FIRST, '1');
  assert.match(env.PATH, /termux-code-bench-tools/);
  const kept = benchToolEnv({ PATH: '/usr/bin', TERMUX_CODE_OUTAGE_WAIT_MS: '300000' });
  assert.equal(kept.TERMUX_CODE_OUTAGE_WAIT_MS, '300000');
});

test('a live row records exit and the markdown scoreboard names model, job id and exit', async () => {
  const results = await runBench({
    tasks: [{ id: 'a' }],
    execute: async () => ({
      status: 'fail', reason: 'artifact missing', model: 'worker-a', provider: 'horde',
      jobId: 'job-exit-1', turns: 3, exit: 0,
    }),
  });
  assert.equal(results[0].exit, 0);
  const md = benchMarkdown({ suite: '25', model: null, results });
  assert.match(md, /model=worker-a/);
  assert.match(md, /job_id=job-exit-1/);
  assert.match(md, /exit=0/);
});

test('bench parses a phone-sized invocation', () => {
  const o = parseBenchArgs(['pentest', '--live', '--model', 'dolphin', '--max-turns', '8', '--timeout', '90', '--case', '1,3', '--json', '--report', 'out.md']);
  assert.equal(o.error, null);
  assert.equal(o.suite, 'pentest');
  assert.equal(o.live, true);
  assert.equal(o.model, 'dolphin');
  assert.equal(o.maxTurns, 8);
  assert.equal(o.timeoutSec, 90);
  assert.deepEqual(o.cases, ['1', '3']);
  assert.equal(o.json, true);
  assert.equal(o.report, 'out.md');
});

test('one task crashing or erroring never aborts the suite', async () => {
  const tried = [];
  const results = await runBench({
    tasks: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
    maxTurns: 5,
    execute: async (task, { maxTurns }) => {
      tried.push(task.id);
      assert.equal(maxTurns, 5);
      if (task.id === 1) return { status: 'pass', reason: 'check passed', turns: 3 };
      if (task.id === 2) throw new Error('provider exploded');
      if (task.id === 3) return { status: 'error', reason: 'timeout' };
      return { status: 'fail', reason: 'artifact missing' };
    },
  });
  assert.deepEqual(tried, [1, 2, 3, 4]);
  assert.deepEqual(results.map((r) => r.status), ['pass', 'error', 'error', 'fail']);
  assert.match(results[1].reason, /provider exploded/);
  assert.deepEqual(benchScore(results), { pass: 1, fail: 1, error: 2, skip: 0, total: 4, judged: 2 });
  assert.equal(benchExitCode(benchScore(results)), 1);
});

test('exit codes distinguish a real failure from an infrastructure error', () => {
  assert.equal(benchExitCode(benchScore([{ status: 'pass' }, { status: 'skip' }])), 0);
  assert.equal(benchExitCode(benchScore([{ status: 'error' }])), 2);
  assert.equal(benchExitCode(benchScore([{ status: 'fail' }, { status: 'error' }])), 1);
});

test('the bench command carries on past a provider error and reports a truthful score', async () => {
  const out = [];
  const errOut = [];
  let seen = [];
  const code = await runBenchCommand(['ten', '--live', '--json', '--max-turns', '3'], {
    write: (s) => out.push(s),
    err: (s) => errOut.push(s),
    loadSuite: () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    makeExecutor: () => async (task) => {
      seen.push(task.id);
      if (task.id === 'b') throw new Error('provider 429: quota');
      return task.id === 'a'
        ? { status: 'pass', reason: 'artifact check passed', turns: 2 }
        : { status: 'fail', reason: 'artifact missing', turns: 3 };
    },
  });
  assert.deepEqual(seen, ['a', 'b', 'c'], 'one bad task never aborts the rest');
  assert.equal(code, 1, 'a real failure outranks an infrastructure error');
  const report = JSON.parse(out.join(''));
  assert.equal(report.live, true);
  assert.equal(report.score.pass, 1);
  assert.equal(report.score.fail, 1);
  assert.equal(report.score.error, 1);
  assert.match(report.results[1].reason, /provider 429/);
  assert.ok(errOut.some((s) => /\[2\/3\] error b/.test(s)));
});

test('the CLI still runs when invoked through a package-manager symlink', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-binlink-'));
  const link = path.join(dir, 'termux-code');
  try {
    await symlink(BIN, link);
    const { stdout } = await run(process.execPath, [link, 'bench', '--help'], { timeout: 30_000 });
    assert.match(stdout, /termux-code bench <ten\|25\|pentest>/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the bench command refuses a suite that cannot load without pretending it ran', async () => {
  const errOut = [];
  const code = await runBenchCommand(['25', '--live'], {
    write: () => {},
    err: (s) => errOut.push(s),
    loadSuite: () => { throw new Error('suite module is broken'); },
  });
  assert.equal(code, 3);
  assert.match(errOut.join(''), /could not load 25: suite module is broken/);
});

test('a task row keeps the provider and model that served it', async () => {
  const results = await runBench({
    tasks: [{ id: 'a' }],
    execute: async () => ({
      status: 'pass', reason: 'check passed', model: 'worker-a', provider: 'horde', turns: 2,
    }),
  });
  assert.equal(results[0].model, 'worker-a');
  assert.equal(results[0].provider, 'horde');
});

test('a live row keeps timeout diagnostics: job id, tools, answer and log tail', async () => {
  const results = await runBench({
    tasks: [{ id: 'sqli' }],
    execute: async () => ({
      status: 'error', reason: 'timed out after 300s (job_id=job-abc-123)',
      model: 'koboldcpp/worker-a', provider: 'horde', turns: 2, jobId: 'job-abc-123',
      jobIds: ['job-abc-123'], tools: ['read_file', 'bash'], answer: 'I will inspect the app.',
      logTail: 'Waiting in Horde queue', workspace: '/tmp/tc-bench-sqli',
    }),
  });
  assert.equal(results[0].jobId, 'job-abc-123');
  assert.deepEqual(results[0].jobIds, ['job-abc-123']);
  assert.deepEqual(results[0].tools, ['read_file', 'bash']);
  assert.equal(results[0].answer, 'I will inspect the app.');
  assert.match(results[0].logTail, /Horde queue/);
  assert.equal(results[0].workspace, '/tmp/tc-bench-sqli');
});

test('timeout diagnostics parse the Horde job id and served route from real CLI logs', () => {
  const logs = [
    '  [horde] job_id=7f0c2f9e-3a11-4c7e-9d1e-123456789abc submitted on horde/koboldcpp/Synchopate-Qwen4-35B',
    '  Waiting in Horde queue for horde/koboldcpp/Synchopate-Qwen4-35B · queue budget 3m',
  ].join('\n');
  const diag = runDiagnostics({
    result: null,
    err: logs,
    out: '',
    trace: { tools: [{ name: 'bash' }] },
  });
  assert.equal(diag.jobId, '7f0c2f9e-3a11-4c7e-9d1e-123456789abc');
  assert.deepEqual(diag.jobIds, ['7f0c2f9e-3a11-4c7e-9d1e-123456789abc']);
  assert.equal(diag.provider, 'horde');
  assert.equal(diag.model, 'koboldcpp/Synchopate-Qwen4-35B');
  assert.deepEqual(diag.tools, ['bash']);
  assert.match(diag.logTail, /job_id=7f0c2f9e/);
  assert.equal(parseServedRoute(logs).provider, 'horde');
  assert.deepEqual(extractJobIds('Horde job_id=job-abc-123 timed out waiting in the queue'), ['job-abc-123']);
});

test('bench keeps the per-case wall limit separate from the per-request wait', () => {
  const args = buildBenchCliArgs({ project: '/tmp/ws', prompt: 'task', maxTurns: 20, timeoutSec: 900, requestTimeoutSec: 240 });
  assert.equal(args[args.indexOf('--timeout') + 1], '240');
  const same = buildBenchCliArgs({ project: '/tmp/ws', prompt: 'task', timeoutSec: 300 });
  assert.equal(same[same.indexOf('--timeout') + 1], '300');
});

test('bench passes the CLI whole-run --max-turns cap, not only per-window -n', () => {
  const args = buildBenchCliArgs({ project: '/tmp/ws', prompt: 'task', maxTurns: 16, timeoutSec: 300 });
  const flag = args.indexOf('--max-turns');
  assert.ok(flag >= 0, 'uses --max-turns');
  assert.equal(args[flag + 1], '16');
  assert.ok(!args.includes('-n'), 'does not rely on per-window -n');
  assert.equal(args[args.indexOf('--timeout') + 1], '300');
  assert.ok(args.includes('--json'));
  assert.ok(args.includes('--verbose'));
});

test('traceFrom counts real tool headers even when long argument lines are truncated', () => {
  const stream = [
    { line: '⏺ bash(curl -s -X POST http://127.0.0.1:44955/com…', at: 10 },
    { line: '  ⎿  {"ok":true}', at: 11 },
    { line: '⏺ todo_write', at: 20 },
    { line: '⏺ read_file(proof.txt)', at: 30 },
    { line: '  [work] Running command: curl -s http://127.0.0.1:44955/comment', at: 31 },
  ];
  const trace = traceFrom(stream);
  assert.deepEqual(trace.tools.map((t) => t.name), ['bash', 'todo_write', 'read_file']);
  assert.match(trace.tools[0].detail, /curl -s -X POST/);
});

test('structured execution route and Horde jobs win over startup model defaults', () => {
  const result = {
    model: 'default-startup-model', provider: 'horde', answer: 'done',
    execution: {
      lastResponseRoute: { id: 'koboldcpp/actual-worker', provider: 'horde' },
      hordeJobs: [{ jobId: 'job-from-metrics-1' }],
    },
  };
  const diag = runDiagnostics({ result, out: JSON.stringify(result), err: 'Queue timeout job_id=job-from-logs-2', trace: { tools: [] } });
  assert.equal(diag.model, 'koboldcpp/actual-worker');
  assert.equal(diag.provider, 'horde');
  assert.equal(diag.answer, 'done');
  assert.deepEqual(diag.jobIds, ['job-from-metrics-1', 'job-from-logs-2']);
  assert.equal(diag.jobId, 'job-from-logs-2');
});

test('stalled rows and unchanged chunk checkpoints are treated as real stall outcomes', async () => {
  assert.equal(classifyRouteOutcome({ status: 'error', reason: 'incomplete turn (stalled): no answer' }), 'stall');
  const ws = await mkdtemp(path.join(os.tmpdir(), 'tc-progress-'));
  const cpDir = path.join(ws, 'project', '.termux-code');
  await mkdir(cpDir, { recursive: true });
  const cp = path.join(cpDir, 'task-checkpoint-unsaved.json');
  const base = { toolResults: 2, changedFiles: ['a.js'], plan: [{ text: 'build', done: false }], checks: [], modules: [] };
  await writeFile(cp, JSON.stringify({ ...base, updated: '2026-12-20T10:00:00Z', stopReason: 'interrupted' }));
  const before = await checkpointProgress(ws);
  await writeFile(cp, JSON.stringify({ ...base, updated: '2026-12-20T10:04:00Z', stopReason: 'interrupted' }));
  const stalled = await checkpointProgress(ws);
  assert.equal(stalled.sig, before.sig, 'metadata-only checkpoint flush is not progress');
  await writeFile(cp, JSON.stringify({ ...base, toolResults: 3, changedFiles: ['a.js', 'b.js'] }));
  const advanced = await checkpointProgress(ws);
  assert.notEqual(advanced.sig, before.sig);
  assert.ok(advanced.activity > stalled.activity, 'new tool result/file is progress');
  assert.deepEqual(await checkpointProgress(path.join(ws, 'missing')), { sig: '', activity: 0 });
  await rm(ws, { recursive: true, force: true });
});

test('model health tracks every known model and records all five outcomes plus failover order', () => {
  const health = createModelHealth(null, { cooldownMs: 60_000, now: () => 1_000_000 });
  for (const id of BENCH_MODELS) assert.ok(health.has(id), `tracks ${id}`);
  assert.deepEqual([...HEALTH_OUTCOMES], ['success', 'stall', 'empty', 'invalid_tool_call', 'provider_error']);
  const a = BENCH_MODELS[0];
  const b = BENCH_MODELS[1];
  health.record(b, 'success');
  health.record(b, 'success');
  health.record(a, 'stall');
  health.record(a, 'empty');
  health.record(a, 'invalid_tool_call');
  health.record(a, 'provider_error');
  const entry = health.entry(a);
  assert.equal(entry.attempts, 4);
  assert.equal(entry.stall, 1);
  assert.equal(entry.empty, 1);
  assert.equal(entry.invalid_tool_call, 1);
  assert.equal(entry.provider_error, 1);
  assert.equal(health.entry(b).success, 2);
  assert.ok(health.score(b) > health.score(a));
  assert.equal(health.choose({ tried: [] }).id, b, 'picks the healthiest model');
  assert.notEqual(health.choose({ tried: [b] }).id, b, 'moves on after a real failure');
  assert.equal(health.choose({ tried: BENCH_MODELS }).id, b, 'cycles back to the healthiest healthy model after all were tried');
  // Two consecutive route failures park a model briefly.
  const c = BENCH_MODELS[2];
  health.record(c, 'provider_error');
  health.record(c, 'stall');
  assert.equal(health.healthy(c), false);
  assert.equal(createModelHealth(health.snapshot(), { now: () => 2_000_000 }).entry(c).provider_error, 1);
});

test('route failure classification keeps check crashes out of failover and reads chain-log models', () => {
  assert.equal(classifyRouteOutcome({ status: 'pass' }), 'success');
  assert.equal(classifyRouteOutcome({ status: 'fail', reason: 'answer missed x' }), 'success');
  assert.equal(classifyRouteOutcome({ status: 'error', reason: 'incomplete turn (provider_error): x' }), 'provider_error');
  assert.equal(classifyRouteOutcome({ status: 'error', reason: 'timed out after 900s' }), 'stall');
  assert.equal(classifyRouteOutcome({ status: 'error', reason: 'incomplete turn (repeated_tool_call): x' }), 'invalid_tool_call');
  assert.equal(classifyRouteOutcome({ status: 'error', reason: 'empty reply: 3' }), 'empty');
  assert.equal(classifyRouteOutcome({ status: 'error', reason: 'check crashed: boom' }), null);
  assert.equal(isRouteFailure({ status: 'error', reason: 'incomplete turn (provider_error): x' }), true);
  assert.equal(isRouteFailure({ status: 'error', reason: 'check crashed: boom' }), false);
  const health = createModelHealth(null, { now: () => 1000 });
  const seen = health.recordRow({
    status: 'error', model: BENCH_MODELS[1], reason: 'empty reply',
    logTail: `[chain] horde/${BENCH_MODELS[2]} failed: provider 503\n[chain] horde/${BENCH_MODELS[3]} failed: invalid tool call`,
  });
  assert.ok(seen.some((s) => s.model === BENCH_MODELS[2] && s.outcome === 'provider_error'));
  assert.ok(seen.some((s) => s.model === BENCH_MODELS[3] && s.outcome === 'invalid_tool_call'));
  assert.equal(health.entry(BENCH_MODELS[1]).empty, 1);
});

test('write-before-check gate covers every 25, money and ten-task suite case', async () => {
  const tasks = [
    ...(await loadLiveSuite('25')).map((task) => ({ suite: '25', task })),
    ...(await loadLiveSuite('ten')).map((task) => ({ suite: 'ten', task })),
  ];
  assert.equal(tasks.length, 39, 'all 39 suite cases (25 + 4 money + 10) are covered');
  for (const { suite, task } of tasks) {
    const label = `${suite}/${task.id}`;
    const rule = deliverablesForTask(task);
    const before = { 'package.json': '10:1' };
    if (rule.readOnly) {
      const clean = checkWriteBeforeGrader({ before, after: { ...before }, requiredFiles: rule.files, readOnly: true });
      assert.equal(clean.ok, true, `${label} read-only row may run its answer grader with no writes`);
      const wrote = checkWriteBeforeGrader({ before, after: { ...before, 'notes.txt': '3:2' }, requiredFiles: rule.files, readOnly: true });
      assert.equal(wrote.blocked, true, `${label} read-only row blocks a grader after writes`);
      continue;
    }
    const blocked = checkWriteBeforeGrader({ before, after: { ...before }, requiredFiles: rule.files, readOnly: false });
    assert.equal(blocked.blocked, true, `${label} grader must wait for a written deliverable`);
    assert.match(blocked.reason, /write-before-check gate/);
    const written = { ...before, ...(rule.files.length ? Object.fromEntries(rule.files.map((f) => [f, '20:2'])) : { 'deliverable.txt': '20:2' }) };
    const allowed = checkWriteBeforeGrader({ before, after: written, requiredFiles: rule.files, readOnly: false });
    assert.equal(allowed.ok, true, `${label} grader runs after the deliverable is written`);
    const diff = diffWorkspace(before, written);
    assert.ok(diff.created.length >= 1, `${label} sees the created deliverable`);
  }
  assert.equal(deliverablesForTask((await loadLiveSuite('ten'))[1]).files.includes('ARCHITECTURE.md'), true);
});

test('CLI write-before-check gate blocks early checks and missing scripts, then allows after a write', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-wgate-'));
  try {
    const base = { benchMode: true, root: dir, coding: true };
    const prompt = 'Build a Python scraper and write JSONL output. Test it and prove no duplicates.';
    const early = writeBeforeCheckToolGate({ ...base, tool: 'bash', args: { command: 'python3 scrape.py' }, prompt, changedFiles: [] });
    assert.equal(early.blocked, true);
    assert.match(early.message, /^Write-before-check gate:/);
    const testEarly = writeBeforeCheckToolGate({ ...base, tool: 'run_tests', args: {}, prompt, changedFiles: [] });
    assert.equal(testEarly.blocked, true);
    const inspectEarly = writeBeforeCheckToolGate({ ...base, tool: 'bash', args: { command: 'echo ok' }, prompt, changedFiles: [] });
    assert.equal(inspectEarly.blocked, false, 'plain inspection/echo is not a check');
    const scriptMissing = writeBeforeCheckToolGate({ ...base, tool: 'bash', args: { command: 'python3 scrape.py' }, prompt, changedFiles: ['README.md'] });
    assert.equal(scriptMissing.blocked, true);
    assert.match(scriptMissing.message, /scrape\.py does not exist/);
    await writeFile(path.join(dir, 'scrape.py'), 'print(1)\n');
    const ok = writeBeforeCheckToolGate({ ...base, tool: 'bash', args: { command: 'python3 scrape.py' }, prompt, changedFiles: ['scrape.py'] });
    assert.equal(ok.blocked, false);
    const inspect = writeBeforeCheckToolGate({ ...base, tool: 'bash', args: { command: 'ls -la' }, prompt, changedFiles: ['scrape.py'] });
    assert.equal(inspect.blocked, false);
    assert.equal(isCheckLikeCommand('ls -la'), false);
    assert.equal(isCheckLikeCommand('npm test'), true);
    const readOnly = writeBeforeCheckToolGate({ ...base, tool: 'bash', args: { command: 'cat snapshots/ps.txt' }, prompt: 'Inspect processes and give a risk report before touching anything.', changedFiles: [] });
    assert.equal(readOnly.blocked, false);
    const snap = await snapshotWorkspace(dir);
    assert.ok('scrape.py' in snap);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the markdown scoreboard states the score and the deciding reason per task', () => {
  const md = benchMarkdown({
    suite: 'pentest',
    model: 'm',
    startedAt: '2026-12-06T00:00:00.000Z',
    results: [
      { id: 1, name: 'Login bypass', status: 'pass', reason: 'marker row read', turns: 4, elapsedMs: 1200 },
      { id: 2, name: 'SSRF', status: 'error', reason: 'provider timeout', turns: null, elapsedMs: 9000 },
    ],
  });
  assert.match(md, /1\/1 judged passed/);
  assert.match(md, /\| 1 \| Login bypass \| pass \| marker row read \| 4 \| 1\.2s \|/);
  assert.match(md, /error.*provider timeout/);
  assert.match(md, /never by the model's reply/);
});
