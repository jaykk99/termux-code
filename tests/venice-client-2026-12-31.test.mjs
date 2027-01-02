/**
 * Venice client fixes (2026-12-31 audit). Mock fetch only: the live
 * Venice guest endpoint is never called (unique .example endpoints,
 * guest state file off).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  complete, probeVeniceGuestBuild, prewarmVeniceGuest,
  resetVeniceGuestProbeCache, VENICE_GUEST_TIMEOUT_MS,
} from '../lib/agent.mjs';
import {
  resolveTimeouts, venicePinWaits, alignVenicePinTimeouts, venicePhaseLine,
} from '../lib/timeouts.mjs';
import { raceVeniceTwo } from '../lib/venice-two.mjs';
import { completeWithFailover, routeTimeoutMsFor, stallMsForRoute } from '../lib/failover.mjs';
import { createStreamGate } from '../lib/stream-gate.mjs';
import { buildSlicePlan, VENICE_FIRST_SLICE_LINES } from '../lib/slices.mjs';

const ds = {
  id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest',
  auth: 'venice-guest', label: 'DS', tools: false, free: true,
};
const glm = {
  id: 'olafangensan-glm-4.7-flash-heretic', provider: 'venice-guest',
  auth: 'venice-guest', label: 'GLM', tools: false, free: true,
};
let seq = 0;
const envFor = () => ({
  VENICE_GUEST_STATE_FILE: 'off',
  VENICE_GUEST_ENDPOINT: `https://venice-client-${++seq}.example.workers.dev`,
});
const jsonRes = (body, { ok = true, status = 200 } = {}) => ({
  ok, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
const sseRes = (frames) => ({
  ok: true, status: 200, statusText: '',
  headers: { get: () => 'text/event-stream' },
  body: new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      for (const f of frames) controller.enqueue(enc.encode(`data: ${JSON.stringify(f)}\n\n`));
      controller.close();
    },
  }),
  text: async () => '',
});
async function withFetch(responder, fn) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return responder(url, options, calls);
  };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

test('1 timeout stack: Venice pin outer waits align to the 240s call, 5s heartbeat', () => {
  const generic = resolveTimeouts({});
  assert.equal(generic.firstTokenMs, 60_000);
  assert.equal(generic.callWaitMs, 55_000);
  assert.equal(generic.providerWaitMs, 120_000);
  assert.equal(generic.stepCeilingMs, 180_000);
  const waits = venicePinWaits();
  assert.equal(waits.firstTokenMs, VENICE_GUEST_TIMEOUT_MS);
  assert.equal(waits.callWaitMs, 240_000);
  assert.equal(waits.providerWaitMs, 300_000);
  assert.equal(waits.stepCeilingMs, 300_000);
  assert.equal(waits.stallMs, 0);
  assert.equal(waits.heartbeatMs, 5_000);
  assert.equal(venicePinWaits({ two: true }).providerWaitMs, 540_000);
  const aligned = alignVenicePinTimeouts(generic);
  assert.ok(aligned.firstTokenMs >= 240_000 && aligned.callWaitMs >= 240_000);
  assert.ok(aligned.providerWaitMs >= 300_000 && aligned.stepCeilingMs >= 300_000);
  assert.equal(aligned.stallMs, 0);
  assert.equal(aligned.heartbeatMs, 5_000);
  // Route budget + stall watchdog already exempt the guest; pin them.
  assert.equal(routeTimeoutMsFor({ timeouts: generic, routeTimeoutMs: 55_000 }, 0, glm), 300_000);
  assert.equal(stallMsForRoute(glm, { timeouts: generic }), 0);
  // Honest phase lines name the real phase and cap.
  assert.match(venicePhaseLine({ elapsedMs: 5000, capMs: 300_000, phase: 'preparing' }), /not submitted yet \(no guest reply spent\)/);
  assert.match(venicePhaseLine({ elapsedMs: 65_000, capMs: 300_000, phase: 'submitted' }), /submitted: waiting for first token, 65s elapsed, no token yet, cap 300s/);
  assert.match(venicePhaseLine({ elapsedMs: 70_000, capMs: 300_000, phase: 'streaming', firstTokenMs: 61_200 }), /streaming: 70s elapsed, first token at 61\.2s/);
  // Bin wiring: outer provider/step/heartbeat use the aligned waits.
  const bin = fs.readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.match(bin, /waitVeniceWaits \? waitForCall\(\)\.ms/);
  assert.match(bin, /heartbeatMs: waitVeniceWaits \? waitVeniceWaits\.heartbeatMs/);
  assert.match(bin, /venicePhaseLine\(\{ elapsedMs, capMs, phase: venicePhase/);
});

test('2 raceVeniceTwo: no sibling after submit/first token, sibling only pre-submit', async () => {
  // Submitted then failed: sibling must not burn a second reply.
  let calls = [];
  await assert.rejects(raceVeniceTwo([ds, glm], async (m, { onSubmitted }) => {
    calls.push(m.id); onSubmitted(); throw new Error('stream idle timeout');
  }), (err) => err.submitted === true && err.siblingSkipped === 'submitted');
  assert.deepEqual(calls, [ds.id]);
  // Partial tokens then failed: same.
  calls = [];
  await assert.rejects(raceVeniceTwo([ds, glm], async (m, { onToken }) => {
    calls.push(m.id); onToken('partial'); throw new Error('dropped');
  }), (err) => err.submitted === true && err.firstToken === true);
  assert.deepEqual(calls, [ds.id]);
  // err.submitted from the client: same.
  calls = [];
  await assert.rejects(raceVeniceTwo([ds, glm], async (m) => {
    calls.push(m.id);
    throw Object.assign(new Error('HTTP 502'), { submitted: true });
  }), /502/);
  assert.deepEqual(calls, [ds.id]);
  // Pre-submit failure: sibling runs and answers.
  calls = [];
  const out = await raceVeniceTwo([ds, glm], async (m, { onSubmitted }) => {
    calls.push(m.id);
    if (m === ds) throw new Error('no endpoint configured');
    onSubmitted();
    return { text: 'glm answer' };
  });
  assert.equal(out.model, glm);
  assert.deepEqual(calls, [ds.id, glm.id]);
});

test('2b failover venice-two: unusable reply is submitted, sibling not burned', async () => {
  const seen = [];
  await assert.rejects(completeWithFailover([ds, glm], [{ role: 'user', content: 'hi' }],
    async (m, _msgs, extra) => {
      seen.push(m.id);
      extra?.onSubmitted?.();
      extra?.onProgress?.('token', 'x');
      return { text: '', servedModel: m.id };
    }, null, { veniceTwo: true, veniceTwoOrder: [ds, glm], guestAttempted: { attempted: false } }));
  assert.deepEqual(seen, [ds.id]);
});

test('3+4 always stream, deltas on onDelta, client submit/first-token/total timing', async () => {
  resetVeniceGuestProbeCache();
  const env = envFor();
  const deltas = [];
  const progress = [];
  let submitted = 0;
  const reply = await withFetch(async (url, options) => {
    assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body);
    assert.equal(body.stream, true, 'stream:true even though painting wires onDelta');
    return sseRes([{ delta: 'Hel' }, { delta: 'lo' }, { ok: true, text: 'Hello', model: ds.id }]);
  }, () => complete({ ...ds, url: env.VENICE_GUEST_ENDPOINT },
    [{ role: 'user', content: 'hi' }], env, [], {
      onDelta: (c) => deltas.push(c),
      onProgress: (k, c) => progress.push([k, c]),
      onSubmitted: () => { submitted += 1; },
    }));
  assert.equal(reply.text, 'Hello');
  assert.deepEqual(deltas, ['Hel', 'lo']);
  assert.ok(progress.some(([k]) => k === 'submitted'));
  assert.deepEqual(progress.filter(([k]) => k === 'token').map(([, c]) => c), ['Hel', 'lo']);
  assert.equal(submitted, 1);
  assert.equal(reply.submitted, true);
  const t = reply.clientTiming;
  assert.ok(t && t.submitMs >= 0 && t.firstTokenMs >= t.submitMs && t.ttftMs >= 0);
  assert.ok(t.totalMs >= t.firstTokenMs && t.streamed === true);
  assert.equal(reply.clientTtftMs, t.ttftMs);
  assert.equal(reply.ttftMs, t.ttftMs, 'client TTFT fills ttftMs when Worker reports none');
});

test('3b buffered JSON reply: stream still requested, TTFT honestly absent', async () => {
  const env = envFor();
  const reply = await withFetch(async (url, options) => {
    assert.equal(JSON.parse(options.body).stream, true);
    return jsonRes({ ok: true, text: 'buffered', model: ds.id });
  }, () => complete({ ...ds, url: env.VENICE_GUEST_ENDPOINT },
    [{ role: 'user', content: 'hi' }], env));
  assert.equal(reply.text, 'buffered');
  assert.equal(reply.clientTiming.streamed, false);
  assert.equal(reply.clientTiming.firstTokenMs, null);
  assert.equal(reply.clientTiming.ttftMs, null);
  assert.ok(reply.clientTiming.totalMs >= 0);
  assert.equal(reply.ttftMs, undefined);
});

test('4b Worker pre-submit failure is not charged as a submitted guest reply', async () => {
  const env = envFor();
  let submitted = 0;
  await withFetch(async (_url, options) => {
    assert.equal(options.method, 'POST');
    return sseRes([{
      ok: false,
      error: 'Browser Rendering launch failed before prompt submission',
      retryable: true,
      preSubmit: true,
      guestReplySpent: false,
    }]);
  }, async (calls) => {
    await assert.rejects(
      complete({ ...ds, url: env.VENICE_GUEST_ENDPOINT },
        [{ role: 'user', content: 'hi' }], env, [], {
          pinned: true,
          onSubmitted: () => { submitted += 1; },
        }),
      (err) => {
        assert.equal(err.preSubmit, true);
        assert.notEqual(err.submitted, true);
        return /before prompt submission/.test(err.message);
      },
    );
    assert.equal(calls.length, 1, 'one client POST only; Worker owns its single safe pre-submit retry');
    assert.equal(submitted, 0, 'no submission callback for a Worker pre-submit failure');
  });
});

test('5 pinned GLM skips health GET; probe failures negative-cache; prewarm dedupes', async () => {
  resetVeniceGuestProbeCache();
  const env = envFor();
  // Pinned GLM: POST only, no GET on the critical path.
  await withFetch(async (url, options, calls) => {
    assert.equal(options.method, 'POST', `pinned call must not GET first (call ${calls.length})`);
    assert.equal(JSON.parse(options.body).pinned, true);
    return jsonRes({ ok: true, text: 'glm ok', model: glm.id });
  }, async (calls) => {
    const reply = await complete({ ...glm, url: env.VENICE_GUEST_ENDPOINT },
      [{ role: 'user', content: 'hi' }], env, [], { pinned: true });
    assert.equal(reply.text, 'glm ok');
    assert.equal(calls.length, 1);
  });
  // Failure negative cache: second probe answers from cache, one GET.
  const env2 = envFor();
  await withFetch(async () => { throw new Error('connect refused'); }, async (calls) => {
    const a = await probeVeniceGuestBuild(env2.VENICE_GUEST_ENDPOINT, env2);
    const b = await probeVeniceGuestBuild(env2.VENICE_GUEST_ENDPOINT, env2);
    assert.equal(a.ok, false);
    assert.equal(b.ok, false);
    assert.equal(calls.length, 1, 'failure negative-cached, not re-probed');
  });
  // Prewarm: fire-and-forget, concurrent prewarms share one GET, and
  // the warmed cache then serves the probe with no second GET.
  const env3 = envFor();
  await withFetch(async () => jsonRes({ ok: true, models: [ds.id, glm.id], default: ds.id }),
    async (calls) => {
      const [a, b] = await Promise.all([
        prewarmVeniceGuest(env3.VENICE_GUEST_ENDPOINT, env3),
        prewarmVeniceGuest(env3.VENICE_GUEST_ENDPOINT, env3),
      ]);
      assert.equal(a.ok, true);
      assert.equal(b.ok, true);
      const c = await probeVeniceGuestBuild(env3.VENICE_GUEST_ENDPOINT, env3);
      assert.deepEqual(c.models, [ds.id, glm.id]);
      assert.equal(calls.length, 1);
    });
  // Bin prewarms on pin choice and /model switch.
  const bin = fs.readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.match(bin, /prewarmIfVenicePin\(model\)/);
  assert.match(bin, /prewarmVeniceGuest\(m\?\.url/);
});

test('3c stream gate paints first safe token immediately, risky claim still holds', () => {
  let painted = '';
  const gate = createStreamGate({ paint: (t) => { painted += t; } });
  gate.push('Hel');
  assert.equal(painted, 'Hel', 'first token paints without waiting for the 220-char tail');
  let risky = '';
  const gate2 = createStreamGate({ paint: (t) => { risky += t; } });
  gate2.push('Balance is $500 today.');
  assert.equal(risky, '', 'risky first chunk still holds');
  gate2.finish();
  assert.equal(risky, '', 'risky tail suppressed until qualified print');
});

test('6 slicing: budget check caps slices, first slice one export/40 lines/excerpt', () => {
  const task = `Build src/a.mjs, src/b.mjs, src/c.mjs, tests/a.test.mjs, tests/b.test.mjs, tests/c.test.mjs. `
    + `Put logic exporting: alpha(x); beta(x); gamma(x); delta(x); epsilon(x); zeta(x).\n`
    + `tests/a.test.mjs must use node:test with exactly 2 tests. `
    + 'Requirement detail that must not repeat in full. '.repeat(200);
  const plan = buildSlicePlan(task, { veniceGuest: true, guestBudgetRemaining: 2 });
  assert.equal(plan.guestBudget.remaining, 2);
  assert.equal(plan.guestBudget.neededSlices, 3);
  assert.equal(plan.guestBudget.plannedSlices, 2);
  assert.equal(plan.guestBudget.fits, false);
  assert.equal(plan.slices.length, 2, 'never plan more slices than guest replies left');
  assert.deepEqual(plan.slices[0].exports, ['alpha(x)'], 'first slice: one export');
  assert.equal(plan.slices[0].targetLines, VENICE_FIRST_SLICE_LINES);
  assert.match(plan.slices[0].prompt, /at most about 40 new source and test lines/);
  assert.match(plan.slices[0].prompt, /Task excerpt for this slice only/);
  assert.ok(plan.slices[0].prompt.length < 2500, `excerpt prompt stays small (${plan.slices[0].prompt.length})`);
  assert.ok(!plan.slices[0].prompt.includes('Requirement detail that must not repeat in full. '.repeat(20)),
    'full task never rides in a Venice slice prompt');
  // Files never drop when the budget merges tail slices.
  assert.deepEqual([...new Set(plan.slices.flatMap((s) => s.files))].sort(),
    ['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'tests/a.test.mjs', 'tests/b.test.mjs', 'tests/c.test.mjs']);
  // Spent budget: no slices planned, plain note.
  const zero = buildSlicePlan(task, { veniceGuest: true, guestBudgetRemaining: 0 });
  assert.equal(zero.slices.length, 0);
  assert.equal(zero.guestBudget.exceeded, true);
  assert.match(zero.guestBudget.note, /0 replies left/);
  // Non-Venice planning unchanged: no guest budget attached.
  const normal = buildSlicePlan(task);
  assert.equal(normal.guestBudget, undefined);
  assert.equal(normal.slices.length, 3);
});
