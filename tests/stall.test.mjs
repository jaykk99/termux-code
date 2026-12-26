/**
 * Stall watchdog (lib/stall.mjs + failover wiring).
 *
 * Live 2026-12-17: phone "thinking" 20 minutes, research run hit a
 * 1200s external timeout re-verifying one file, job tracker took
 * 22 minutes. These tests script the stalled route and measure
 * recovery: no token/tool/queue progress for stallMs => checkpoint,
 * narrate once, cancel, resume the same step on the next route.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  startStallBudget, queueStatusIsProgress, LoopDetector, stepSignature,
  stallNarrationLine, DEFAULT_STALL_MS, StallError,
} from '../lib/stall.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { resolveTimeouts, withProviderWaitLimit, TIMEOUT_DEFAULTS } from '../lib/timeouts.mjs';
import { workWaitText, createNarration } from '../lib/narration.mjs';

const M = (id, provider = 'kilo') => ({ id, provider, auth: 'none', free: true, source: 'direct', label: `${id} uncensored` });
const replyFor = (m) => ({ text: `from ${m.id}`, toolCalls: [], servedModel: m.id, assistantMessage: { role: 'assistant', content: `from ${m.id}` } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('stall policy defaults', () => {
  it('stall switch sits in the 90-120s band, step ceiling is hard', () => {
    assert.ok(DEFAULT_STALL_MS >= 90_000 && DEFAULT_STALL_MS <= 120_000);
    assert.equal(TIMEOUT_DEFAULTS.stallMs, DEFAULT_STALL_MS);
    assert.ok(TIMEOUT_DEFAULTS.stepCeilingMs >= TIMEOUT_DEFAULTS.providerWaitMs);
    const p = resolveTimeouts({ TERMUX_CODE_STALL_MS: '90000' }, {});
    assert.equal(p.stallMs, 90_000);
  });
});

describe('queueStatusIsProgress', () => {
  it('same position polled again is not progress', () => {
    const a = { status: 'queued', queuePosition: 8, waitSeconds: 240, processing: false };
    assert.equal(queueStatusIsProgress(a, { ...a, waitSeconds: 235 }), false);
    assert.equal(queueStatusIsProgress(a, { ...a, queuePosition: 9 }), false);
  });
  it('position advancing or processing starting is still just waiting', () => {
    // Live 2026-12-17: queue drops reset the idle timer and the
    // 105s switch never fired. Queue polling is never progress.
    const a = { status: 'queued', queuePosition: 8, processing: false };
    assert.equal(queueStatusIsProgress(a, { ...a, queuePosition: 7 }), false);
    assert.equal(queueStatusIsProgress(a, { status: 'processing', processing: true }), false);
    assert.equal(queueStatusIsProgress(null, { status: 'submitted' }), false);
  });
});

describe('scripted stalled route recovers on the next route', () => {
  it('no progress => checkpoint, one narration, switch, same step finishes', async () => {
    const order = [];
    const events = [];
    const models = [M('stuck'), M('fast', 'llm7')];
    const started = Date.now();
    const { model, reply, attempts } = await completeWithFailover(models, [], async (m, _msgs, extra) => {
      order.push(`start:${m.id}`);
      if (m.id === 'stuck') {
        // Queue polls that never advance: activity, not progress.
        extra?.onProviderStatus?.({ status: 'queued', queuePosition: 8, waitSeconds: 240, processing: false });
        const poll = setInterval(() => extra?.onProviderStatus?.(
          { status: 'queued', queuePosition: 8, waitSeconds: 239, processing: false }), 20);
        poll.unref?.();
        return new Promise(() => {}); // never answers, ignores signal
      }
      return replyFor(m);
    }, new FailureTracker(), {
      routeTimeoutMs: 5_000,
      stallMs: 80,
      maxRetryDelayMs: 0,
      onStallCheckpoint: ({ model: m }) => order.push(`checkpoint:${m.id}`),
      onEvent: (e) => events.push(e),
    });
    const recoveryMs = Date.now() - started;
    assert.equal(model.id, 'fast');
    assert.equal(reply.text, 'from fast');
    assert.ok(recoveryMs < 1_000, `recovery took ${recoveryMs}ms, stall was 80ms`);
    assert.ok(recoveryMs >= 70, `switched at ${recoveryMs}ms, before the 80ms stall window`);
    // Checkpoint ran before the next route started (before cancel).
    assert.deepEqual(order, ['start:stuck', 'checkpoint:stuck', 'start:fast']);
    const stalled = events.filter((e) => e.type === 'route-stalled');
    assert.equal(stalled.length, 1, 'stuck narrated exactly once');
    assert.match(attempts[0].error, /stalled.*no token or tool progress/i);
    assert.equal(attempts[1].ok, true);
    console.log(`  [stall-proof] stalled route cancelled and step finished in ${recoveryMs}ms (stall window 80ms)`);
  });

  it('records job id, model and wait time and waits for an async checkpoint before the next route', async () => {
    const order = [];
    const events = [];
    let checkpointInfo = null;
    const models = [M('stall-route', 'kilo'), M('fast', 'llm7')]; // audit477: horde identity seats depth, direct fast would answer first
    const { model, reply, attempts } = await completeWithFailover(models, [], async (m, _msgs, extra) => {
      order.push(`start:${m.id}`);
      if (m.id === 'stall-route') {
        extra?.onJobId?.('job-stall-1');
        return new Promise(() => {});
      }
      return replyFor(m);
    }, new FailureTracker(), {
      routeTimeoutMs: 5_000,
      stallMs: 60,
      maxRetryDelayMs: 0,
      onEvent: (e) => events.push(e),
      onStallCheckpoint: async ({ model: m, error, jobId, waitMs }) => {
        checkpointInfo = { model: `${m.provider}/${m.id}`, jobId, waitMs, stalled: error.stalled };
        await sleep(30);
        order.push(`checkpoint:${m.id}`);
      },
    });
    assert.equal(model.id, 'fast');
    assert.equal(reply.text, 'from fast');
    assert.ok(checkpointInfo, 'stall checkpoint was requested');
    assert.equal(checkpointInfo.model, 'kilo/stall-route');
    assert.equal(checkpointInfo.jobId, 'job-stall-1');
    assert.equal(checkpointInfo.stalled, true);
    assert.ok(checkpointInfo.waitMs >= 55, `waitMs ${checkpointInfo.waitMs}`);
    assert.deepEqual(order, ['start:stall-route', 'checkpoint:stall-route', 'start:fast']);
    const stalled = events.find((e) => e.type === 'route-stalled');
    assert.ok(stalled, 'route-stalled event emitted');
    assert.equal(stalled.jobId, 'job-stall-1');
    assert.equal(stalled.modelId, 'stall-route');
    assert.equal(stalled.provider, 'kilo');
    assert.ok(stalled.waitMs >= 55);
    assert.equal(stalled.stalled, true);
    assert.match(attempts[0].error, /Stalled: no token or tool progress/);
    assert.match(attempts[0].error, /job_id=job-stall-1/);
    const err = new StallError({ stallMs: 105_000, idleMs: 105_000, routeLabel: 'horde/x', model: 'horde/x', jobId: 'job-x' });
    assert.equal(err.jobId, 'job-x');
    assert.equal(err.model, 'horde/x');
    assert.equal(err.waitMs, 105_000);
  });

  it('a route making token progress is not stalled, ceiling still caps it', async () => {
    const models = [M('trickle'), M('fast', 'llm7')];
    const started = Date.now();
    const { model } = await completeWithFailover(models, [], async (m, _msgs, extra) => {
      if (m.id === 'trickle') {
        const tick = setInterval(() => extra?.onProgress?.(), 25);
        tick.unref?.();
        return new Promise(() => {}); // progress forever, never finishes
      }
      return replyFor(m);
    }, null, { routeTimeoutMs: 220, stallMs: 80, maxRetryDelayMs: 0 });
    const elapsed = Date.now() - started;
    assert.equal(model.id, 'fast', 'hard ceiling switched the trickling route');
    assert.ok(elapsed >= 200 && elapsed < 1_500, `ceiling fired at ${elapsed}ms, expected ~220ms`);
  });

  it('queue position advancing does not keep a route alive past stallMs', async () => {
    const budget = startStallBudget({ stallMs: 90, ceilingMs: 5_000, routeLabel: 'horde/x' });
    let pos = 9;
    const poll = setInterval(() => {
      pos -= 1;
      budget.noteQueueStatus({ status: 'queued', queuePosition: pos, processing: false });
    }, 25);
    await sleep(260); // > stallMs; the job moved, but no token arrived
    clearInterval(poll);
    assert.ok(budget.state().fired?.stalled, 'stall fires despite queue movement');
    budget.done();
  });

  it('venice-guest is exempt from the idle stall (buffered, capped)', async () => {
    const guest = { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest', providerLabel: 'Venice Guest', auth: 'venice-guest', url: 'https://venice-guest.example.workers.dev', free: true, label: 'DeepSeek uncensored' };
    const { model } = await completeWithFailover([guest], [], async (m) => {
      await sleep(160); // silent longer than stallMs, then answers
      return replyFor(m);
    }, null, { routeTimeoutMs: 5_000, stallMs: 60, maxRetryDelayMs: 0, pinFirst: guest, pinStrict: true });
    assert.equal(model.provider, 'venice-guest');
  });
});

describe('hard per-step ceiling', () => {
  it('first output clears the silent wait but never the ceiling', async () => {
    const started = Date.now();
    await assert.rejects(
      withProviderWaitLimit(async (signal, outputStarted) => {
        outputStarted();
        await new Promise((_r, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      }, { ms: 60, ceilingMs: 180 }),
      (err) => err.ceiling === true && /Step ceiling/.test(err.message),
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 160 && elapsed < 1_500, `ceiling fired at ${elapsed}ms`);
  });
});

describe('repeated thinking/tool loop detector', () => {
  it('varied verify commands on one file are the same shape', () => {
    const a = stepSignature([{ name: 'bash', args: { command: 'node -e "check research.md lines"' } }]);
    const b = stepSignature([{ name: 'bash', args: { command: 'cat research.md | wc -l' } }]);
    assert.equal(a, b);
    const c = stepSignature([{ name: 'read_file', args: { path: 'other.md' } }]);
    assert.notEqual(a, c);
  });
  it('fires once at three no-progress repeats, progress resets', () => {
    const d = new LoopDetector();
    const sig = 'bash@research.md';
    assert.equal(d.note({ signature: sig }).loop, false);
    assert.equal(d.note({ signature: sig }).loop, false);
    const fired = d.note({ signature: sig });
    assert.equal(fired.loop, true);
    assert.equal(fired.count, 3);
    // After firing, a fresh approach gets its own three steps.
    assert.equal(d.note({ signature: sig }).loop, false);
    d.note({ signature: sig, progressed: true });
    assert.equal(d.note({ signature: sig }).count, 1);
  });
  it('repeated identical thinking counts, exempt polling does not', () => {
    const a = stepSignature([], 'I need to verify the file again properly');
    assert.equal(a, stepSignature([], 'I need to verify the file again properly'));
    assert.equal(stepSignature([{ name: 'process', args: { action: 'list' } }]), null);
    // Exemption is by polling action: start is an ordinary step.
    assert.ok(stepSignature([{ name: 'process', args: { action: 'start', command: 'npm run dev' } }]));
  });
});

describe('heartbeat wait line', () => {
  it('names goal and next switch; elapsed counts from turn start', () => {
    const wait = workWaitText({
      goal: 'Research Node LTS and save research.md',
      planItems: [{ content: 'Verify data', status: 'in_progress' }, { content: 'Save', status: 'pending' }],
      switchAfterMs: 105_000,
    });
    assert.match(wait.label, /Still on step 1 of 2/);
    assert.match(wait.detail, /goal:/);
    assert.match(wait.detail, /switches route if no progress for 105s/);

    let out = '';
    const stream = { isTTY: false, write: (t) => { out += t; } };
    const narration = createNarration({ stream, heartbeatMs: 10, initialDelayMs: 0 });
    narration.start(wait.label, wait.detail, { startedAt: Date.now() - 20 * 60_000 });
    return sleep(30).then(() => {
      narration.stop();
      assert.match(out, /\[wait\] 20m/, 'elapsed is turn elapsed, not a reset 1s');
    });
  });
  it('calm line says checkpoint saved and same step resumes, never Stuck on', () => {
    const line = stallNarrationLine({ routeLabel: 'horde/x', idleMs: 105_000 });
    assert.match(line, /No new output from horde\/x after 105s; checkpoint saved, switching route and resuming the same step/);
    assert.doesNotMatch(line, /Stuck on/i);
    const busy = stallNarrationLine({ routeLabel: 'horde/x', idleMs: 240_000, processing: true, jobId: 'job-1' });
    assert.match(busy, /Still waiting on horde\/x job_id=job-1 — the provider reported processing/);
    assert.doesNotMatch(busy, /Stuck on/i);
  });

  it('busy route reporting processing gets bounded repeated extensions, then switches', async () => {
    const budget = startStallBudget({
      stallMs: 60, generationMs: 60, maxProcessingExtensions: 3, ceilingMs: 5_000, routeLabel: 'horde/busy',
    });
    const poll = setInterval(() => budget.noteQueueStatus({ status: 'processing', processing: true }), 20);
    await sleep(160);
    clearInterval(poll);
    assert.equal(budget.state().fired, null, 'busy route is not cancelled inside its extension budget');
    assert.ok(budget.state().processingExtensions >= 2, 'more than one bounded extension was granted');
    await sleep(220);
    assert.ok(budget.state().fired?.stalled, 'bounded extensions end and the route switches');
    assert.equal(budget.state().fired.processing, true);
    assert.ok(budget.state().processingExtensions <= 3, 'extensions stay bounded');
    budget.done();
  });
});
