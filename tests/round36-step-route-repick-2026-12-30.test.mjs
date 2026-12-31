import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SLICE_STEP_FIRST_BYTE_MS,
  GATE_ROUTE_DROP_FAILURES,
  createGateRouteState,
  pickGateRoute,
  recordGateStepFailure,
  sliceStepLine,
  sliceResumeLine,
  buildSliceResumePrompt,
} from '../lib/slices.mjs';

test('round36: gate-passing routes keep gate ms sorted fastest first; failures stay run-level', () => {
  const state = createGateRouteState([
    { name: 'slow/route', ok: true, ms: 900, model: { provider: 'slow', id: 'route' } },
    { name: 'fail/route', ok: false, ms: 10, model: { provider: 'fail', id: 'route' } },
    { name: 'fast/route', ok: true, ms: 120, model: { provider: 'fast', id: 'route' } },
    { name: 'mid/route', ok: true, ms: 500, model: { provider: 'mid', id: 'route' } },
  ]);
  assert.deepEqual(state.routes.map((r) => [r.name, r.gateMs]), [
    ['fast/route', 120], ['mid/route', 500], ['slow/route', 900],
  ]);
  assert.equal(SLICE_STEP_FIRST_BYTE_MS, 300_000);
  assert.equal(GATE_ROUTE_DROP_FAILURES, 2);
});

test('round36: before each step pick fastest route with no failure; drop after 2 failures with reason', () => {
  const { routes } = createGateRouteState([
    { name: 'r1', ok: true, ms: 100, model: { provider: 'p', id: '1' } },
    { name: 'r2', ok: true, ms: 200, model: { provider: 'p', id: '2' } },
    { name: 'r3', ok: true, ms: 300, model: { provider: 'p', id: '3' } },
  ]);
  assert.equal(pickGateRoute(routes).name, 'r1');
  const f1 = recordGateStepFailure(routes, 'r1', 'HTTP 429 cap');
  assert.equal(f1.dropped, false);
  assert.equal(f1.failures, 1);
  assert.equal(pickGateRoute(routes).name, 'r2', 'fresh route moves ahead of a once-failed faster route');
  recordGateStepFailure(routes, 'r2', 'HTTP 503');
  assert.equal(pickGateRoute(routes).name, 'r3');
  recordGateStepFailure(routes, 'r3', 'silence (no first byte in 300s)');
  assert.equal(pickGateRoute(routes).name, 'r1', 'after all failed once, fastest once-failed route is used');
  const dropped = recordGateStepFailure(routes, 'r1', 'HTTP 403');
  assert.equal(dropped.dropped, true);
  assert.equal(dropped.reason, 'HTTP 403');
  assert.equal(routes.find((r) => r.name === 'r1').dropped, true);
  assert.equal(pickGateRoute(routes).name, 'r2');
  recordGateStepFailure(routes, 'r2', 'HTTP 429');
  recordGateStepFailure(routes, 'r3', 'timeout');
  assert.equal(pickGateRoute(routes), null, 'all routes dropped after 2 failures each');
  const droppedNames = routes.filter((r) => r.dropped).map((r) => r.name).sort();
  assert.deepEqual(droppedNames, ['r1', 'r2', 'r3']);
});

test('round36: one step line per step with slice, step, route, ms and result', () => {
  const ok = sliceStepLine({ sliceIndex: 2, step: 3, route: 'kilo/particle-1', ms: 1234, result: 'answered' });
  assert.equal(ok, '[step] slice 2 step 3 · route kilo/particle-1 · 1234ms · answered');
  const failed = sliceStepLine({ sliceIndex: 2, step: 4, route: 'horde/kobold', ms: 0, result: 'failed: HTTP 429 daily cap' });
  assert.equal(failed, '[step] slice 2 step 4 · route horde/kobold · 0ms · failed: HTTP 429 daily cap');
});

test('round36: resume line and prompt continue the slice from disk instead of restarting', () => {
  const line = sliceResumeLine({ step: 2, route: 'kilo/particle-1', reason: 'HTTP 429' });
  assert.equal(line, 'slice resumed after step 2 (route kilo/particle-1 failed: HTTP 429)');
  const prompt = buildSliceResumePrompt({
    slice: { index: 1, total: 6, title: 'Core module', files: ['src/a.mjs', 'tests/a.test.mjs'], testFile: 'tests/a.test.mjs' },
    step: 2, route: 'kilo/particle-1', reason: 'silence (no first byte in 300s)',
  });
  assert.match(prompt, /slice resumed after step 2 \(route kilo\/particle-1 failed: silence/);
  assert.match(prompt, /Do not restart and do not delete or rewrite working files/);
  assert.match(prompt, /files already on disk/);
  assert.match(prompt, /Re-run the slice test if tests\/a\.test\.mjs exists/);
  assert.match(prompt, /src\/a\.mjs, tests\/a\.test\.mjs/);
});
