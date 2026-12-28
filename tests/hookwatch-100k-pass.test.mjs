/**
 * Regression tests for the HookWatch 100k live run fixes.
 * Run: node --test tests/hookwatch-100k-pass.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stagedWaitPolicy, resolveTimeouts, TIMEOUT_DEFAULTS } from '../lib/timeouts.mjs';
import { routeTimeoutMsFor } from '../lib/failover.mjs';
import { fallbackHookwatchServer } from '../lib/hookwatch-server-fallback.mjs';
import { fallbackHookwatchCanaries, fallbackHookwatchIndex, fallbackHookwatchPackageJson } from '../lib/hookwatch-deliverable-fallback.mjs';
import { smokeGeneratedApp } from '../benchmarks/hookwatch-evidence.mjs';
import { stageBigPrompt } from '../lib/prompt-input.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

test('staged wait policy caps per-call and step waits even when maxCallMs is larger', () => {
  const policy = resolveTimeouts({}, {}, 900, 900, 120);
  // Live 100k bug: phase maxCallMs (150s) skipped the staged 30s cap and made
  // every Horde queue budget 2m30s, so a 900s child spent ~890s waiting.
  const staged = stagedWaitPolicy({ timeouts: policy, callCapMs: 150_000, hasStagedPrompt: true });
  assert.equal(staged.perCallWaitMs, 30_000, 'staged route call stays capped at 30s despite maxCallMs 150s');
  assert.equal(staged.stepWaitMs, 60_000, 'one staged step waits at most 60s');
  assert.ok(staged.stepWaitMs < 450_000, 'step wait is well under half of a 900s timeout');
  assert.equal(staged.maxAttempts, 2, 'a staged walk tries at most two routes');
  assert.equal(staged.maxRewalks, 1, 'a failed staged walk is re-walked at most once');
  assert.ok(staged.maxRewalkElapsedMs <= 60_000, 're-walk elapsed is bounded by the step wait');

  const smallerCap = stagedWaitPolicy({ timeouts: policy, callCapMs: 12_000, hasStagedPrompt: true });
  assert.equal(smallerCap.perCallWaitMs, 12_000, 'a smaller maxCallMs can lower the staged call wait');
  assert.equal(smallerCap.stepWaitMs, 12_000, 'a smaller maxCallMs also lowers the step wait');

  const hordeTimeout = routeTimeoutMsFor({
    routeTimeoutMs: staged.perCallWaitMs,
    timeouts: { ...policy, callWaitMs: staged.perCallWaitMs },
  }, 0, { provider: 'horde', auth: 'horde', id: 'big-heretic-72B', params: 72 });
  assert.equal(hordeTimeout, 30_000, 'Horde route timeout uses the staged call wait, not a moving queue floor');

  const plain = stagedWaitPolicy({ timeouts: policy, callCapMs: 0, hasStagedPrompt: false });
  assert.equal(plain.perCallWaitMs, 150_000, 'non-staged calls keep their previous wait');
  assert.equal(plain.stepWaitMs, 900_000, 'non-staged provider wait is unchanged');
  assert.equal(plain.maxAttempts, undefined);
  assert.ok(TIMEOUT_DEFAULTS.firstTokenMs >= 30_000);
});

test('deterministic server.mjs smoke passes when correct and fails when it cannot serve', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hookwatch-smoke-'));
  const good = path.join(root, 'good');
  const bad = path.join(root, 'bad');
  try {
    await fs.mkdir(good, { recursive: true });
    await fs.mkdir(bad, { recursive: true });
    await fs.writeFile(path.join(good, 'server.mjs'), fallbackHookwatchServer(), 'utf8');
    const passed = await smokeGeneratedApp(good);
    assert.equal(passed.ok, true, passed.reason || 'deterministic server.mjs must answer the smoke check directly');
    assert.ok(passed.checks.includes('HMAC valid/invalid/absent'));

    // A bad build that exits without listening must still fail the same smoke.
    await fs.writeFile(path.join(bad, 'server.mjs'), "export function createServer() { return null; }\nprocess.exit(0);\n", 'utf8');
    const failed = await smokeGeneratedApp(bad);
    assert.equal(failed.ok, false, 'a server.mjs that never listens must fail the smoke check');
    assert.match(failed.reason, /did not become ready|exit 0|entrypoint/i);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a weak model build lands missing test, README and RESEARCH deliverables through real deterministic fallbacks', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hookwatch-fallbacks-'));
  try {
    const text = await fs.readFile(path.join('benchmarks', 'hookwatch-prompt-100k.txt'), 'utf8');
    const ctx = await stageBigPrompt(text, root);
    ctx.phases = ctx.phases.filter((p) => ['P4', 'P6', 'P8'].includes(p.id));
    const base = path.join(root, 'hookwatch');
    await fs.mkdir(path.join(base, 'bin'), { recursive: true });
    await fs.mkdir(path.join(base, 'test'), { recursive: true });
    await fs.writeFile(path.join(base, 'CANARIES.md'), fallbackHookwatchCanaries(ctx.canaries), 'utf8');
    await fs.writeFile(path.join(base, 'package.json'), fallbackHookwatchPackageJson(), 'utf8');
    await fs.writeFile(path.join(base, 'server.mjs'), fallbackHookwatchServer({ base: 'hookwatch' }), 'utf8');
    await fs.writeFile(path.join(base, 'index.html'), fallbackHookwatchIndex(), 'utf8');
    await fs.writeFile(path.join(base, 'bin', 'hookwatch.js'), [
      "import { createServer } from '../server.mjs';",
      "const cmd = process.argv[2] || (process.argv.includes('--help') ? '--help' : '');",
      "if (cmd === 'serve') { const s = createServer(); s.listen(0, '127.0.0.1'); }",
      '// replay command and --help text',
      '',
    ].join('\n'), 'utf8');
    const metrics = {};
    let calls = 0;
    const model = { id: 'weak', provider: 'kilo', auth: 'none', label: 'weak uncensored' };
    await turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
      null, root,
      async () => {
        calls += 1;
        return { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } };
      },
      {},
      {
        metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
        maxSteps: 30, promptContext: ctx,
        buildBudgetMs: 120_000, deadlineMs: Date.now() + 120_000,
        toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
      },
    );
    assert.ok(calls >= 3, 'the model got its steps before the finishes were blocked');
    const testFile = await fs.readFile(path.join(base, 'test', 'hookwatch.test.mjs'), 'utf8');
    assert.match(testFile, /node:test/);
    assert.ok(ctx.canaries.every((line) => testFile.includes(line)), 'generated tests carry the exact canary lines');
    const readme = await fs.readFile(path.join(base, 'README.md'), 'utf8');
    assert.match(readme, /node bin\/hookwatch\.js serve/);
    assert.match(readme, /curl -sS -i -X POST http:\/\/127\.0\.0\.1:8787\/hook\/demo/);
    const research = await fs.readFile(path.join(base, 'RESEARCH.md'), 'utf8');
    assert.ok(ctx.canaries.every((line) => research.includes(line)), 'RESEARCH.md quotes all four exact canary lines');
    assert.match(research, /HMAC-SHA256/);
    assert.match(research, /ssrf_blocked/);
    assert.ok((metrics.stagedFallbacks || []).some((f) => f.path.endsWith('/test/hookwatch.test.mjs') && f.source === 'deterministic-contract-fallback'));
    assert.ok((metrics.stagedFallbacks || []).some((f) => f.path.endsWith('/README.md')));
    assert.ok((metrics.stagedFallbacks || []).some((f) => f.path.endsWith('/RESEARCH.md')));
    const failedIds = (metrics.phaseFailures || []).map((f) => f.id);
    for (const id of ['P4', 'P6', 'P8']) assert.equal(failedIds.includes(id), false, `${id} must pass with its real fallback, not be marked failed`);
    const cp = JSON.parse(await fs.readFile(path.join(root, '.termux-code', 'hookwatch', 'checkpoint.json'), 'utf8'));
    for (const id of ['P4', 'P6', 'P8']) assert.ok(cp.phasesCompleted.includes(id), `${id} recorded complete`);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
