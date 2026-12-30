import test from 'node:test';
import assert from 'node:assert/strict';
import { salvageToolJson, RouteHealth, attemptMetrics, classifyAttemptFailure, contextBudgetForRoute } from '../lib/first-attempt.mjs';
import { parseTextToolCalls } from '../lib/text-tools.mjs';

test('salvage repairs small-model JSON slips locally', () => {
  assert.deepEqual(salvageToolJson("{name: 'read_file', args: {path: 'a.mjs',},}"), { name: 'read_file', args: { path: 'a.mjs' } });
  assert.deepEqual(salvageToolJson('{"name":"bash","args":{"command":"ls","background":True,"x":None}}'), { name: 'bash', args: { command: 'ls', background: true, x: null } });
  assert.deepEqual(salvageToolJson('{"name":"list_dir","args":{"path":"."}'), { name: 'list_dir', args: { path: '.' } });
  assert.equal(salvageToolJson('{"name":"write_file","args":{"path":"a","content":"cut', { toolName: 'write_file' }), null);
});

test('parse path salvages instead of burning attempt 2', () => {
  const { calls, errors } = parseTextToolCalls("<tool_call>{name: 'read_file', args: {path: 'src/app.mjs',},}</tool_call>");
  assert.equal(errors.length, 0);
  assert.equal(calls[0].name, 'read_file');
  assert.equal(calls[0].args.path, 'src/app.mjs');
});

test('route health ranks proven first-attempt routes ahead', () => {
  const h = new RouteHealth();
  for (let i = 0; i < 4; i++) h.record('horde/good-31b', { ok: true, firstAttempt: true, latencyMs: 15000 });
  for (let i = 0; i < 4; i++) h.record('horde/bad-8b', { ok: false, failureKind: 'tool-format' });
  assert.deepEqual(h.rank(['horde/bad-8b', 'horde/good-31b', 'horde/new-35b']), ['horde/good-31b', 'horde/new-35b', 'horde/bad-8b']);
  assert.equal(h.firstAttemptRate('horde/good-31b').rate, 1);
});

test('metrics and classification and budgets', () => {
  const m = attemptMetrics([
    { route: 'a', attempt: 1, ok: true },
    { route: 'b', attempt: 1, ok: false, error: 'invalid tool calls' },
    { route: 'b', attempt: 2, ok: true },
  ]);
  assert.equal(m.firstAttemptRate, 0.333);
  assert.equal(m.byRoute.b.failures['tool-format'], 1);
  assert.equal(classifyAttemptFailure('queue timeout'), 'queue-timeout');
  assert.ok(contextBudgetForRoute('horde/GLM-320B').promptChars > contextBudgetForRoute('horde/tiny-8b').promptChars);
});

test('health decays to neutral: stale glory and stale failure both fade', () => {
  let t = 1_000_000;
  const h = new RouteHealth({}, { now: () => t });
  for (let i = 0; i < 6; i++) h.record('horde/old-winner-35b', { ok: true, firstAttempt: true });
  for (let i = 0; i < 6; i++) h.record('horde/old-loser-35b', { ok: false, failureKind: 'empty' });
  assert.ok(h.score('horde/old-winner-35b') > 0.85);
  assert.ok(h.score('horde/old-loser-35b') < 0.15);
  t += 2 * 60 * 60 * 1000; // 4 half-lives
  assert.ok(Math.abs(h.score('horde/old-winner-35b') - 0.5) < 0.04, 'stale winner no longer pins first');
  assert.ok(Math.abs(h.score('horde/old-loser-35b') - 0.5) < 0.04, 'stale loser is probed again');
  // One fresh failure after the fade demotes the old winner below neutral.
  h.record('horde/old-winner-35b', { ok: false, failureKind: 'queue-timeout' });
  assert.ok(h.score('horde/old-winner-35b') < 0.45);
});

test('composite score folds queue/eta and latency, bounded and fading', () => {
  let t = 5_000_000;
  const h = new RouteHealth({}, { now: () => t });
  h.record('horde/busy-35b', { ok: true, firstAttempt: true, latencyMs: 120_000, etaSeconds: 300, queued: 200 });
  h.record('horde/idle-35b', { ok: true, firstAttempt: true, latencyMs: 10_000, etaSeconds: 0, queued: 0 });
  // Same first-attempt record; queue+latency put idle ahead.
  assert.ok(h.compositeScore('horde/idle-35b') > h.compositeScore('horde/busy-35b'));
  // Live eta overrides the stored EMA: busy route idle now recovers.
  const recovered = h.compositeScore('horde/busy-35b', 'general', { etaSeconds: 0, queued: 0 });
  assert.ok(recovered > h.compositeScore('horde/busy-35b'));
  // Stored queue/latency penalties fade with age.
  t += 2 * 60 * 60 * 1000;
  assert.ok(Math.abs(h.compositeScore('horde/busy-35b') - 0.5) < 0.05);
  // Penalties are bounded: even a huge live queue costs at most 0.4.
  const h2 = new RouteHealth();
  h2.record('horde/proven-35b', { ok: true, firstAttempt: true });
  assert.ok(h2.compositeScore('horde/proven-35b', 'general', { etaSeconds: 99999, queued: 99999 }) >= 0.625 - 0.4 - 0.001);
});

test('health is per task kind, general is only a fallback', () => {
  const h = new RouteHealth();
  for (let i = 0; i < 3; i++) h.record('horde/a-35b', { taskKind: 'heavy', ok: false, failureKind: 'tool-format' });
  for (let i = 0; i < 3; i++) h.record('horde/a-35b', { taskKind: 'fast', ok: true, firstAttempt: true });
  assert.ok(h.score('horde/a-35b', 'heavy') < 0.3);
  assert.ok(h.score('horde/a-35b', 'fast') > 0.7);
  assert.equal(h.hasEvidence('horde/a-35b', 'heavy'), true);
  assert.equal(h.hasEvidence('horde/never-35b', 'heavy'), false);
});
