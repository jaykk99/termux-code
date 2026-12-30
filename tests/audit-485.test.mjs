import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  completeWithFailover, FailureTracker, isRetryableFailover,
  VENICE_GUEST_PARK_MS,
} from '../lib/failover.mjs';
import { providerFailureKind, routeRejectionNote } from '../lib/provider-diagnostics.mjs';
import { guestSwitchLine } from '../lib/venice-guest.mjs';
import { complete, stripFreeaiPromo } from '../lib/agent.mjs';
import { autoContinueDecision, buildDoneNotDone } from '../lib/not-done.mjs';
import { parsePromptDeliverables } from '../lib/task-plan.mjs';
import {
  focusedNodeCheckStatus, observedCheckStatus, nodeTestSourceHasCases, readNodeTestSource,
} from '../lib/verify.mjs';

const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

const NODE_OUT = 'exit 0\nℹ tests 1\nℹ pass 1\nℹ fail 0\n';

test('485: route ceiling timeout is classified as timeout and parks the route', () => {
  assert.equal(providerFailureKind('Route wait limit reached (45s) for inferway/qwen/qwen4-35b-a3b-uncensored.'), 'timeout');
  assert.equal(providerFailureKind('Stalled: no token or tool progress from inferway/x for 45s.'), 'stalled');
});

test('485: Inferway hang timeout parks the route; next walk sends zero requests', async () => {
  const pinned = M('qwen/qwen4-35b-a3b-uncensored', 'inferway');
  const tracker = new FailureTracker();
  let calls = 0;
  let err;
  await assert.rejects(
    completeWithFailover([pinned], [], async () => {
      calls += 1;
      return new Promise(() => {}); // a hung provider that ignores the signal
    }, tracker, { pinFirst: pinned, pinStrict: true, routeTimeoutMs: 25, stallMs: 5_000 }),
    (e) => { err = e; return true; },
  );
  assert.equal(calls, 1);
  assert.equal(providerFailureKind(err.attempts[0].error), 'timeout');
  assert.equal(tracker.modelParked('inferway', pinned.id), true, 'timed-out rung is parked');

  let callsAfter = 0;
  let second;
  await assert.rejects(
    completeWithFailover([pinned], [], async () => {
      callsAfter += 1;
      return { text: 'late', toolCalls: [] };
    }, tracker, { pinFirst: pinned, pinStrict: true, routeTimeoutMs: 25 }),
    (e) => { second = e; return true; },
  );
  assert.equal(callsAfter, 0, 'parked pin is not retried by auto-continue/re-walk');
  assert.match(second.message, /parked after a timed-out attempt/);
  assert.equal(second.pinnedUnavailable, 'is parked after a timed-out attempt');
  assert.equal(second.zeroRequests, true);
});

test('485: one-guest-call guard is not a cap: no guest-switch, no park, no re-walk', async () => {
  const guest = M('deepseek-v4-1-flash-uncensored', 'venice-guest');
  const tracker = new FailureTracker();
  const guestAttempted = { attempted: true };
  const events = [];
  let calls = 0;
  let err;
  await assert.rejects(
    completeWithFailover([guest], [{ role: 'user', content: 'hi' }], async () => {
      calls += 1;
      return { text: 'should not run', toolCalls: [] };
    }, tracker, {
      pinFirst: guest, pinStrict: true, guestAttempted,
      onEvent: (e) => events.push(e),
    }),
    (e) => { err = e; return true; },
  );
  assert.equal(calls, 0, 'guard throws before any network call');
  assert.equal(err.attempts[0].guestAlreadyAttempted, true);
  assert.equal(err.guestTurnSpent, true);
  assert.equal(providerFailureKind(err.attempts[0].error), 'guest call limit');
  assert.equal(isRetryableFailover(err), false, 'guard failure is not retried');
  assert.equal(events.some((e) => e.status === 'guest-switch'), false, 'no false cap event');
  assert.equal(tracker.quotaRemainingMs('venice-guest'), 0, 'guard does not park the guest');
});

test('485: Venice rate limit says rate-limited, not capped; cap keeps capped line', async () => {
  const guest = M('deepseek-v4-1-flash-uncensored', 'venice-guest');
  const tracker = new FailureTracker();
  const events = [];
  const limit = Object.assign(new Error('Venice guest: HTTP 429 — Venice guest: Browser Rendering rate limit (too many launches); retry in a minute'), {
    status: 429, rateLimited: true,
  });
  await assert.rejects(
    completeWithFailover([guest], [{ role: 'user', content: 'hi' }], async () => { throw limit; },
      tracker, { pinFirst: guest, pinStrict: true, onEvent: (e) => events.push(e) }),
  );
  const sw = events.find((e) => e.type === 'provider-status' && e.status === 'guest-switch');
  assert.ok(sw, 'guest-switch emitted for real rate limit');
  assert.equal(sw.reason, 'rate-limited');
  assert.doesNotMatch(guestSwitchLine({ fromLabel: 'DeepSeek', reason: sw.reason }), /capped/);
  assert.match(guestSwitchLine({ fromLabel: 'DeepSeek', reason: sw.reason }), /rate-limited.*parked 15 min/);
  assert.match(guestSwitchLine({ fromLabel: 'DeepSeek', reason: 'capped' }), /capped.*parked 15 min/);
  assert.equal(routeRejectionNote(limit.message), 'rate-limited');
  assert.equal(routeRejectionNote('Venice guest: capped — Daily limit reached'), 'cap reached');
  assert.ok(tracker.quotaRemainingMs('venice-guest') > 0
    && tracker.quotaRemainingMs('venice-guest') <= VENICE_GUEST_PARK_MS, 'real guest failure still parks 15 min');
});

test('485: auto-continue stops when no route is eligible or the guest turn call is spent', () => {
  const base = {
    stopReason: 'provider_error',
    remainingDeliverables: ['Create c.txt'],
    summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
  };
  const parked = autoContinueDecision({ ...base, noEligibleRoute: true }, {});
  assert.equal(parked.action, 'stop');
  assert.match(parked.reason, /no free route is available right now/);
  const guestSpent = autoContinueDecision({ ...base, guestTurnSpent: true }, {});
  assert.equal(guestSpent.action, 'stop');
  assert.match(guestSpent.reason, /the free route already answered once this turn/);
});

test('485: passed finish gate verifies only a closed plan and changed files, never open plan steps', () => {
  const base = {
    stopReason: 'verified_answer', verification: 'passed', finishCheck: { ok: true },
    deliverables: ['hello.mjs', 'hello.test.mjs'],
    summaryFiles: [
      { path: 'hello.mjs', action: 'wrote', lines: 3 },
      { path: 'hello.test.mjs', action: 'wrote', lines: 7 },
    ],
    summaryChecks: [{ command: 'node --test hello.test.mjs', status: 'passed' }],
    remainingDeliverables: ['hello.mjs'],
  };
  const closed = buildDoneNotDone({ ...base, summaryPlan: [
    { text: 'Create hello.mjs', done: true },
    { text: 'Create hello.test.mjs', done: true },
    { text: 'Run tests', done: true },
  ] });
  assert.equal(closed.completion.state, 'verified');
  assert.equal(closed.notDone.length, 0);
  const decision = autoContinueDecision({ ...base, summaryPlan: [
    { text: 'Create hello.mjs', done: true },
    { text: 'Create hello.test.mjs', done: true },
    { text: 'Run tests', done: true },
  ] }, {});
  assert.equal(decision.action, 'stop');
  assert.match(decision.reason, /everything done and verified/);
  const open = buildDoneNotDone({ ...base, summaryPlan: [
    { text: 'Create hello.mjs', done: false },
    { text: 'Run tests', done: false },
  ] });
  assert.equal(open.completion.state, 'partial');
  assert.ok(open.completion.unmet.includes('Create hello.mjs'));
});

test('485: prompt parsing never turns equality operators into deliverables', () => {
  const coding = 'In this project, create hello.mjs exporting function add(a, b) that returns a + b. Create hello.test.mjs using node:test and node:assert/strict that imports add from ./hello.mjs and asserts add(2, 3) === 5. Run node --test hello.test.mjs and fix any failure. Do not ask questions.';
  const items = parsePromptDeliverables(coding);
  assert.equal(items.some((x) => /^[=!<>]+$/.test(x.trim())), false, JSON.stringify(items));
  assert.equal(items.includes('==='), false, JSON.stringify(items));
});

test('485: apillmfree Semalt promo is stripped from freeai answers', async () => {
  const promo = 'I am the Semalt FreeAI model from the site apillmfree.com.';
  assert.equal(stripFreeaiPromo(`${promo}\n\nPONG`), 'PONG');
  assert.equal(stripFreeaiPromo(`PONG\n${promo}`), 'PONG');
  assert.equal(stripFreeaiPromo('PONG'), 'PONG');
  const model = {
    id: 'free-ai', provider: 'freeai', auth: 'none', free: true, tools: false,
    label: 'Free AI', url: 'https://api.apillmfree.com/v1/chat/completions',
  };
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      model: 'free-ai', related_apis: ['promo'],
      choices: [{ message: { role: 'assistant', content: `${promo}\n\nPONG` }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    const reply = await complete(model, [{ role: 'user', content: 'Reply with exactly: PONG' }], {}, [],
      { baseTools: false, stream: false });
    assert.equal(reply.text, 'PONG');
    assert.doesNotMatch(String(reply.assistantMessage?.content ?? ''), /apillmfree|Semalt/i);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('485: node --test file with no test cases does not verify; real test cases do', async () => {
  const fakeSource = 'export default function payoutTests() { return 1; }\n';
  const realSource = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("adds", () => assert.equal(1 + 1, 2));\n';
  assert.equal(nodeTestSourceHasCases(fakeSource), false);
  assert.equal(nodeTestSourceHasCases(realSource), true);
  assert.equal(focusedNodeCheckStatus('node --test payout.test.mjs', NODE_OUT, { testSource: fakeSource }), null);
  assert.equal(focusedNodeCheckStatus('node --test payout.test.mjs', NODE_OUT, { testSource: realSource }), 'passed');
  assert.equal(observedCheckStatus('node --test', NODE_OUT, { testSource: fakeSource }), null);
  assert.equal(observedCheckStatus('node --test', NODE_OUT, { testSource: realSource }), 'passed');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-485-tests-'));
  try {
    await fs.writeFile(path.join(dir, 'payout.test.mjs'), fakeSource);
    await fs.writeFile(path.join(dir, 'hello.test.mjs'), realSource);
    assert.equal(nodeTestSourceHasCases(await readNodeTestSource(dir, 'node --test payout.test.mjs')), false);
    assert.equal(nodeTestSourceHasCases(await readNodeTestSource(dir, 'node --test')), true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
