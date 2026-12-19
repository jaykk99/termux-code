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
