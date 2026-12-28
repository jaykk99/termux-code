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
import { smokeGeneratedApp } from '../benchmarks/hookwatch-evidence.mjs';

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
