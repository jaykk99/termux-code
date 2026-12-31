import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { completeWithFailover, FailureTracker, isRouterAutoRequestedId } from '../lib/failover.mjs';
import { createGateRouteState, gateWidenPlan, recordGateStepFailure } from '../lib/slices.mjs';

// Live complex task 2026-12-31 (Gutter Genie quote calculator, main
// 48caeed7): gate passed kilo/kilo-auto/free (tool validity 1.00),
// then the step failed because the router served
// upstage/solar-mini-4-5-free, an unknown id. The gate widened once
// for the whole slice, re-walked kilo only, and every later repair
// step instant-failed with no widened pool. Router/auto seats accept
// a non-demoted, non-conflicting host-chosen served id (labelled and
// credited as served); demoted/conflict/strict-pin still reject.
// Widening is per step and excludes just-failed gate routes.
// Venice never burned (dead-local endpoint).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none', label = null) => ({
  id, provider, auth, free: true, source: 'direct', label: label || `${id} uncensored`,
});
const RPB = 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B';
const STHENO = 'koboldcpp/L3-8B-Stheno-v3.2';
const SOLAR = 'upstage/solar-mini-4-5-free';
const msg = [{ role: 'user', content: 'hi' }];
const fallback = () => M(RPB, 'horde', 'horde');

test('router/auto requested ids: careful shapes only', () => {
  for (const id of ['kilo-auto/free', 'auto', 'any', 'auto:free', 'auto/free',
    'flm/auto', 'vireonix/auto', 'grexlabs/auto:free', 'foo-auto', 'foo-auto:free',
    'provider/foo-auto/free']) {
    assert.equal(isRouterAutoRequestedId(id), true, id);
  }
  for (const id of ['autoencoder', 'my-auto-model-v2', 'automatic/model',
    'nvidia/nemotron-3.5-lightning:free', 'deepseek-v4.1-flash-abliterated',
    'free-ai', '', null]) {
    assert.equal(isRouterAutoRequestedId(id), false, String(id));
  }
});

test('router served unknown wins, labelled and credited as served (live solar case)', async () => {
  const kilo = M('kilo-auto/free', 'kilo', 'none',
    'Kilo Auto free (router; real served model shown honestly)');
  const tracker = new FailureTracker(); const health = [];
  const fn = async (m) => (m.id === kilo.id
    ? okReply('router answer', {
      servedModel: SOLAR,
      toolCalls: [{ name: 'bash', args: { command: 'echo x' } }],
    })
    : okReply('fallback', { servedModel: RPB }));
  const r = await completeWithFailover([kilo, fallback()], msg, fn, tracker,
    { routeHealth: { record: (k, v) => health.push([k, v]) } });
  assert.equal(r.reply.text, 'router answer');
  assert.equal(r.model.id, SOLAR, 'winner labelled as the real served model');
  assert.equal(r.model.provider, 'kilo');
  assert.match(r.model.label, /served via kilo\/kilo-auto\/free/);
  assert.doesNotMatch(r.model.label, /uncensored/, 'served model not dressed as uncensored');
  assert.equal(tracker.lastSuccess.modelId, SOLAR, 'credit lands on served');
  assert.ok(health.some(([k, v]) => k.endsWith(SOLAR) && v.exactTool === 'pass'),
    'exact-tool credit on served');
  assert.ok(!health.some(([k]) => k.includes('kilo-auto')), 'router id not credited');
});

test('flm/auto host-chosen unknown served wins', async () => {
  const flm = M('auto', 'flm', 'none', 'FLM auto (host-chosen)');
  const fn = async (m) => (m.provider === 'flm'
    ? okReply('flm answer', { servedModel: 'nvidia/nemotron-host-pick' })
    : okReply('fallback', { servedModel: RPB }));
  const r = await completeWithFailover([flm, fallback()], msg, fn, new FailureTracker(), {});
  assert.equal(r.reply.text, 'flm answer');
  assert.equal(r.model.id, 'nvidia/nemotron-host-pick');
});

test('router demoted or conflicting served still walks', async () => {
  const kilo = M('kilo-auto/free', 'kilo', 'none', 'Kilo Auto free (router)');
  for (const extra of [
    { servedModel: STHENO },
    { servedModel: SOLAR, hordeWorker: 'other/model' },
    { servedModel: SOLAR, servedConflict: true },
    { servedModels: [] },
  ]) {
    const fn = async (m) => (m.id === kilo.id
      ? okReply('bad router answer', extra)
      : okReply('fallback', { servedModel: RPB }));
    const r = await completeWithFailover([kilo, fallback()], msg, fn, new FailureTracker(), {});
    assert.equal(r.reply.text, 'fallback', JSON.stringify(extra));
    assert.equal(r.attempts[0].ok, false);
    assert.equal(r.attempts[0].servedMismatch, true);
  }
});

test('strict pin on a router id still rejects a different served model', async () => {
  const kilo = M('kilo-auto/free', 'kilo', 'none', 'Kilo Auto free (router)');
  const fn = async (m) => (m.id === kilo.id
    ? okReply('router answer', { servedModel: SOLAR })
    : okReply('fallback', { servedModel: RPB }));
  const r = await completeWithFailover([kilo, fallback()], msg, fn, new FailureTracker(),
    { pinFirst: kilo, pinStrict: true, pinSilentFallback: true });
  assert.equal(r.reply.text, 'fallback', 'strict pin is exact even for a router seat');
});

test('non-router unknown served still walks (no weakening)', async () => {
  const a = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fn = async (m) => (m.id === a.id
    ? okReply('sub', { servedModel: SOLAR })
    : okReply('fallback', { servedModel: RPB }));
  const r = await completeWithFailover([a, fallback()], msg, fn, new FailureTracker(), {});
  assert.equal(r.reply.text, 'fallback');
});

test('gate widening is per step, excludes just-failed and dropped gate routes', () => {
  const gate = createGateRouteState([
    { name: 'kilo/kilo-auto/free', ok: true, ms: 100, validity: 1, model: { provider: 'kilo', id: 'kilo-auto/free' } },
    { name: 'flm/auto', ok: true, ms: 200, validity: 1, model: { provider: 'flm', id: 'auto' } },
  ]);
  gate.widened = true; // legacy once-per-slice flag from an earlier step
  const first = gateWidenPlan(gate, ['kilo/kilo-auto/free']);
  assert.equal(first.widen, true, 'later step widens again');
  assert.deepEqual(first.excludeRoutes, ['kilo/kilo-auto/free']);
  const second = gateWidenPlan(gate, ['kilo/kilo-auto/free']);
  assert.equal(second.widen, true, 'every step may widen once');
  assert.equal(second.widenCount, 2);
  recordGateStepFailure(gate.routes, 'flm/auto', 'HTTP 503');
  recordGateStepFailure(gate.routes, 'flm/auto', 'HTTP 503');
  const third = gateWidenPlan(gate, ['kilo/kilo-auto/free']);
  assert.ok(third.excludeRoutes.includes('flm/auto'), 'dropped gate route excluded from widened walk');
  assert.ok(third.excludeRoutes.includes('kilo/kilo-auto/free'));
});

test('widened walk excludeRoutes never re-walks the just-failed gate route', async () => {
  const kilo = M('kilo-auto/free', 'kilo', 'none', 'Kilo Auto free (router)');
  const calls = [];
  const fn = async (m) => {
    calls.push(`${m.provider}/${m.id}`);
    return okReply('answer', { servedModel: m.id === kilo.id ? SOLAR : RPB });
  };
  const r = await completeWithFailover([kilo, fallback()], msg, fn, new FailureTracker(),
    { excludeRoutes: ['kilo/kilo-auto/free'] });
  assert.equal(r.reply.text, 'answer');
  assert.deepEqual(calls, [`horde/${RPB}`], 'excluded gate route not called in widened walk');
});
