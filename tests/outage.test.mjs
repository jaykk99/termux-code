/**
 * Provider-outage survival (lib/outage.mjs + the turn loop): a task
 * whose every model times out mid-run checkpoints, waits with backoff
 * and re-walks instead of ending. Plain chat keeps the fast ending.
 * Run: node --test tests/outage.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOutageSurvivor, outageEligibleTask, isOutageFailure, outageFailureKind, OUTAGE_MAX_DELAY_MS } from '../lib/outage.mjs';
import { FailoverError, FailureTracker, completeWithFailover, VENICE_GUEST_PARK_MS } from '../lib/failover.mjs';
import { ProviderWaitLimitError, resolveTimeouts, TIMEOUT_DEFAULTS } from '../lib/timeouts.mjs';
import { parseArgs } from '../lib/cli-args.mjs';
import { readTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { StallError } from '../lib/stall.mjs';
import { turn } from '../bin/termux-code.mjs';

const timeoutWalk = () => new FailoverError('All provider attempts failed.', [
  { ok: false, provider: 'horde', modelId: 'qwen', latencyMs: 180_000, error: 'Horde queue timeout after 180s' },
  { ok: false, provider: 'venice-guest', modelId: 'deepseek', latencyMs: 60_000, error: 'request timed out' },
]);
const authWalk = () => new FailoverError('All provider attempts failed.', [
  { ok: false, provider: 'kilo', modelId: 'x', latencyMs: 100, error: '401 unauthorized', status: 401 },
]);

describe('outageEligibleTask()', () => {
  it('a task with progress or a coding/research request is eligible', () => {
    assert.equal(outageEligibleTask({ toolResults: 1 }), true);
    assert.equal(outageEligibleTask({ changedSize: 1 }), true);
    assert.equal(outageEligibleTask({ coding: true }), true);
    assert.equal(outageEligibleTask({ outputFile: 'research.md' }), true);
    assert.equal(outageEligibleTask({ planOpen: true }), true);
    assert.equal(outageEligibleTask({ resumed: true }), true);
  });
  it('plain chat is not', () => {
    assert.equal(outageEligibleTask({}), false);
    assert.equal(outageEligibleTask(), false);
    assert.equal(outageEligibleTask({ request: 'hi' }), false);
    assert.equal(outageEligibleTask({ request: 'what is the capital of France?' }), false);
  });
  it('a substantive uncensored task request is, even with no coding evidence', () => {
    // J, 2026-12-15: normal uncensored tasks instantly stopped with
    // every model unavailable. Those prompts carry no artifact keyword
    // for the coding classifier, so eligibility must see the request.
    assert.equal(outageEligibleTask({ request: 'Write me a story about a pirate crew' }), true);
    assert.equal(outageEligibleTask({ request: 'make a script that renames my photos' }), true);
    assert.equal(outageEligibleTask({ request: 'can you write a poem about the sea at night' }), true);
    assert.equal(outageEligibleTask({ request: 'the thing we talked about yesterday with the server' }), true);
  });
  it('short and filler-led task requests are eligible; questions are not', () => {
    assert.equal(outageEligibleTask({ request: 'dark story about pirates' }), true);
    assert.equal(outageEligibleTask({ request: 'story about a pirate crew at sea' }), true);
    assert.equal(outageEligibleTask({ request: 'do it again but darker' }), true);
    assert.equal(outageEligibleTask({ request: 'hey bro write a dark story' }), true);
    assert.equal(outageEligibleTask({ request: 'um so like write me a story' }), true);
    assert.equal(outageEligibleTask({ request: 'what is the capital of France?' }), false);
    assert.equal(outageEligibleTask({ request: 'how do I reset my password please' }), false);
    assert.equal(outageEligibleTask({ request: 'yes' }), false);
  });
});

describe('isOutageFailure()', () => {
  it('timeouts and wait-limit stops are outages; auth and empty-only are not', () => {
    assert.equal(isOutageFailure(timeoutWalk()), true);
    assert.equal(isOutageFailure(new ProviderWaitLimitError(300_000)), true);
    assert.equal(isOutageFailure(authWalk()), false);
    const empty = new ProviderWaitLimitError(300_000);
    empty.emptyRepliesOnly = true;
    assert.equal(isOutageFailure(empty), false);
    assert.equal(isOutageFailure(new Error('boom')), false);
    assert.equal(isOutageFailure(null), false);
  });

  it('the instant all-unavailable shapes are outages (J, 2026-12-15)', () => {
    // Every route parked: zero requests sent, plan empty, quota wait
    // measured. This stopped in ~2ms before the fix.
    const parked = new FailoverError('No models available for failover.', []);
    parked.quotaWaitMs = 300_000;
    assert.equal(outageFailureKind(parked), 'parked');
    assert.equal(isOutageFailure(parked), true);
    // Every route refused / returned nothing usable on an uncensored
    // prompt: a re-walk lands on different workers.
    const refused = new FailoverError('All providers refused or returned no usable answer (3 attempt(s)).', [
      { ok: false, provider: 'horde', modelId: 'a', latencyMs: 900, error: 'unusable reply' },
      { ok: false, provider: 'horde', modelId: 'b', latencyMs: 800, error: 'unusable reply after the delivery retry' },
      { ok: false, provider: 'venice-guest', modelId: 'c', latencyMs: 700, error: 'unusable reply' },
    ]);
    assert.equal(outageFailureKind(refused), 'refused');
    assert.equal(isOutageFailure(refused), true);
    // Horde IP timeout with siblings skipped: the block lifts.
    const ipBlock = new FailoverError('All 1 provider attempt(s) failed.', [
      { ok: false, provider: 'horde', modelId: 'a', latencyMs: 300, error: 'Horde 403 (TimeoutIP): IP blocked', status: 403 },
      { ok: false, skipped: true, provider: 'horde', modelId: 'b', latencyMs: 0, error: 'skipped: provider IP access block' },
    ]);
    ipBlock.retryWaitMs = 300_000;
    assert.equal(outageFailureKind(ipBlock), 'ip-block');
    assert.equal(isOutageFailure(ipBlock), true);
    // Skipped-only IP block (a later turn inside the block window).
    const skippedOnly = new FailoverError('All 0 provider attempt(s) failed.', [
      { ok: false, skipped: true, provider: 'horde', modelId: 'a', latencyMs: 0, error: 'skipped: provider IP access block' },
    ]);
    assert.equal(outageFailureKind(skippedOnly), 'ip-block');
    // One dead leg must not poison a waitable walk: Horde refusing
    // plus one auth attempt still waits, because the re-walk lands
    // on different Horde workers. Auth alone still does not wait.
    const mixed = new FailoverError('All provider attempts failed.', [
      { ok: false, provider: 'horde', modelId: 'a', latencyMs: 100, error: 'unusable reply' },
      { ok: false, provider: 'kilo', modelId: 'x', latencyMs: 100, error: '401 unauthorized', status: 401 },
    ]);
    assert.equal(outageFailureKind(mixed), 'refused');
    const mixedBad = new FailoverError('All provider attempts failed.', [
      { ok: false, provider: 'horde', modelId: 'a', latencyMs: 100, error: 'unusable reply' },
      { ok: false, provider: 'kilo', modelId: 'x', latencyMs: 100, error: 'BAD_MODEL unknown model' },
    ]);
    assert.equal(outageFailureKind(mixedBad), 'refused');
    assert.equal(isOutageFailure(authWalk()), false);
  });

  it('the survivor waits out a park instead of instantly stopping', () => {
    const s = createOutageSurvivor({ budgetMs: 1_800_000, now: () => 0 });
    const parked = new FailoverError('No models available for failover.', []);
    parked.quotaWaitMs = 300_000;
    const d = s.decision(parked, { eligible: true });
    assert.deepEqual([d.retry, d.delayMs, d.kind], [true, OUTAGE_MAX_DELAY_MS, 'parked'],
      'a 5m park is rechecked after the 2m silent cap, not sat out');
    assert.equal(d.knownWaitMs, 300_000);
    assert.equal(d.waitCapped, true);
    const ipBlock = new FailoverError('All 1 provider attempt(s) failed.', [
      { ok: false, provider: 'horde', modelId: 'a', latencyMs: 300, error: 'Horde 403 (TimeoutIP): IP blocked', status: 403 },
    ]);
    ipBlock.retryWaitMs = 600_000;
    const d2 = s.decision(ipBlock, { eligible: true });
    assert.deepEqual([d2.retry, d2.delayMs, d2.kind], [true, OUTAGE_MAX_DELAY_MS, 'ip-block'],
      'measured IP-block park no longer bypasses the silent cap');
  });
});

describe('createOutageSurvivor()', () => {
  it('retries with growing backoff, then stops at the budget', () => {
    let t = 0;
    const s = createOutageSurvivor({ budgetMs: 200_000, baseDelayMs: 30_000, maxDelayMs: 300_000, now: () => t });
    const d1 = s.decision(timeoutWalk(), { eligible: true });
    assert.deepEqual([d1.retry, d1.delayMs, d1.cycle], [true, 30_000, 1]);
    t += 30_000 + 180_000; // slept, then the re-walk itself timed out
    const d2 = s.decision(timeoutWalk(), { eligible: true });
    assert.equal(d2.retry, false);
    assert.equal(d2.reason, 'outage budget spent');
  });

  it('caps cycles and honours a quota park within the delay cap', () => {
    const s = createOutageSurvivor({ budgetMs: 10_000_000, maxCycles: 2, baseDelayMs: 1_000, maxDelayMs: 5_000, now: () => 0 });
    const err = timeoutWalk();
    err.quotaWaitMs = 4_000;
    assert.equal(s.decision(err, { eligible: true }).delayMs, 4_000);
    assert.equal(s.decision(timeoutWalk(), { eligible: true }).retry, true);
    const stop = s.decision(timeoutWalk(), { eligible: true });
    assert.equal(stop.retry, false);
    assert.equal(stop.reason, 'outage cycle cap reached');
  });

  it('never retries plain chat, verified work, disabled budget, or past the turn deadline', () => {
    const s = createOutageSurvivor({ budgetMs: 600_000, now: () => 0 });
    assert.equal(s.decision(timeoutWalk(), { eligible: false }).retry, false);
    assert.equal(s.decision(timeoutWalk(), { eligible: true, verifiedDone: true }).retry, false);
    assert.equal(s.decision(timeoutWalk(), { eligible: true, deadlineMs: 10_000 }).retry, false);
    const off = createOutageSurvivor({ budgetMs: 0, now: () => 0 });
    assert.equal(off.decision(timeoutWalk(), { eligible: true }).retry, false);
  });

  it('a success resets the outage clock for the next separate outage', () => {
    let t = 0;
    const s = createOutageSurvivor({ budgetMs: 100_000, baseDelayMs: 30_000, now: () => t });
    assert.equal(s.decision(timeoutWalk(), { eligible: true }).cycle, 1);
    s.noteSuccess();
    t += 500_000;
    const d = s.decision(timeoutWalk(), { eligible: true });
    assert.deepEqual([d.retry, d.cycle, d.delayMs], [true, 1, 30_000]);
  });
});

describe('outage budget wiring', () => {
  it('defaults to 30 minutes; CLI/env/config can set it; 0 disables', () => {
    assert.equal(TIMEOUT_DEFAULTS.outageWaitMs, 1_800_000);
    assert.equal(resolveTimeouts({}, {}).outageWaitMs, 1_800_000);
    assert.equal(resolveTimeouts({}, {}, null, null, 0).outageWaitMs, 0);
    assert.equal(resolveTimeouts({ TERMUX_CODE_OUTAGE_WAIT_MS: '0' }, {}).outageWaitMs, 0);
    assert.equal(resolveTimeouts({}, { outage_wait_ms: 60_000 }).outageWaitMs, 60_000);
    assert.equal(parseArgs(['--outage-wait', '0', 'hi']).outageWait, 0);
    assert.equal(parseArgs(['--outage-wait', '900', 'hi']).outageWait, 900);
    assert.match(parseArgs(['--outage-wait', '99999', 'hi']).error, /--outage-wait/);
  });
});

describe('venice-guest cap guard', () => {
  const venice = { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest', auth: 'none', free: true, label: 'DeepSeek uncensored' };
  it('one failed attempt parks the route; later walks skip it', async () => {
    const tracker = new FailureTracker();
    let calls = 0;
    const completeFn = async () => { calls++; throw new Error('request timed out'); };
    await assert.rejects(completeWithFailover([venice], [], completeFn, tracker, { pinFirst: venice, pinStrict: true }), FailoverError);
    assert.equal(calls, 1, 'no transient retry on venice-guest');
    assert.ok(tracker.quotaRemainingMs('venice-guest') > VENICE_GUEST_PARK_MS - 5_000);
    await assert.rejects(completeWithFailover([venice], [], completeFn, tracker, { pinFirst: venice, pinStrict: true }), FailoverError);
    assert.equal(calls, 1, 'parked route is not re-asked during outage cycles');
  });
});

describe('turn loop outage survival (stubbed wipeout)', () => {
  const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'Fake uncensored' };
  async function captureLog(fn) {
    const lines = [];
    const realLog = console.log;
    console.log = (...args) => lines.push(args.join(' '));
    try { return { out: await fn(), lines }; } finally { console.log = realLog; }
  }

  it('a stalled route keeps the task alive, checkpoints, and retries the same step', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-outage-stall-'));
    const sleeps = [];
    let calls = 0;
    let checkpointSeen = null;
    const metrics = {};
    const stall = new StallError({
      stallMs: 105_000, idleMs: 105_000, routeLabel: 'horde/qwen',
      model: 'horde/qwen', jobId: 'job-held-42',
    });
    assert.equal(outageFailureKind(stall), 'outage');
    assert.equal(isOutageFailure(stall), true);
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Create the file hello.txt with the word hi' }],
        null, root,
        async () => {
          calls++;
          if (calls === 1) throw stall;
          if (calls === 2) {
            return { text: '', toolCalls: [{ name: 'write_file', args: { path: 'hello.txt', content: 'hi\n' } }], assistantMessage: { role: 'assistant', content: '' } };
          }
          return { text: 'Done, hello.txt created.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done, hello.txt created.' } };
        },
        {},
        {
          maxSteps: 8, autoContinue: false, verify: { enabled: false }, metrics,
          timeouts: { providerWaitMs: 300_000, outageWaitMs: 1_800_000, heartbeatMs: 5_000 },
          outageSleep: async (ms) => {
            sleeps.push(ms);
            checkpointSeen = await readTaskCheckpoint(root);
          },
          toolRunner: undefined,
        },
      ));
      assert.equal(out, 'Done, hello.txt created.', lines.join('\n'));
      assert.equal(calls, 3, 'the same step is retried after the stall');
      assert.deepEqual(sleeps, [10_000], 'stall waits once like a fast-route task outage, never ends the task');
      assert.equal(checkpointSeen?.stopReason, 'provider_outage');
      assert.ok(Array.isArray(metrics.outageWaits) && metrics.outageWaits[0]?.kind === 'outage', JSON.stringify(metrics.outageWaits));
      assert.match(await readFile(path.join(root, 'hello.txt'), 'utf8'), /hi/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a coding task survives two full wipeouts and finishes when a provider returns', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-outage-'));
    const sleeps = [];
    let calls = 0;
    const metrics = {};
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Create the file hello.txt with the word hi' }],
        null, root,
        async () => {
          calls++;
          if (calls <= 2) throw timeoutWalk();
          if (calls === 3) {
            return { text: '', toolCalls: [{ name: 'write_file', args: { path: 'hello.txt', content: 'hi\n' } }], assistantMessage: { role: 'assistant', content: '' } };
          }
          return { text: 'Done, hello.txt created.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done, hello.txt created.' } };
        },
        {},
        {
          maxSteps: 8, autoContinue: false, verify: { enabled: false }, metrics,
          timeouts: { providerWaitMs: 300_000, outageWaitMs: 1_800_000, heartbeatMs: 5_000 },
          outageSleep: async (ms) => { sleeps.push(ms); },
          toolRunner: undefined,
        },
      ));
      assert.equal(out, 'Done, hello.txt created.', lines.join('\n'));
      assert.equal(calls, 4);
      assert.deepEqual(sleeps, [10_000, 20_000]);
      assert.equal(metrics.outageCycles, 2);
      assert.match(await readFile(path.join(root, 'hello.txt'), 'utf8'), /hi/);
      assert.ok(lines.some((l) => l.includes('waiting') && l.includes('before trying again') && l.includes('i saved the work')), lines.join('\n'));
      assert.ok(!lines.some((l) => l.includes('outage cycle') || l.includes('Every route')), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('reports a task checkpoint only when it was written before the outage wait', async () => {
    for (const mode of ['saved', 'blocked', 'stateless']) {
      const root = await mkdtemp(path.join(os.tmpdir(), 'tc-outage-save-'));
      const sessionId = mode === 'stateless' ? null : 'save-check';
      const checkpoints = [];
      let calls = 0;
      try {
        if (mode === 'blocked') await writeFile(path.join(root, '.termux-code'), 'not a directory');
        const { lines } = await captureLog(() => turn(
          model, [{ role: 'user', content: 'Write a short story about a lighthouse.' }], null, root,
          async () => {
            if (++calls === 1) throw timeoutWalk();
            return { text: 'The lamp shone through the fog.', toolCalls: [],
              assistantMessage: { role: 'assistant', content: 'The lamp shone through the fog.' } };
          }, {}, {
            sessionId, statelessOneShot: mode === 'stateless', maxSteps: 4,
            outageWaitMs: 180_000, verify: { enabled: false },
            outageSleep: async () => {
              const file = sessionId ? await readTaskCheckpoint(root, sessionId) : await readTaskCheckpoint(root);
              checkpoints.push(file?.stopReason ?? null);
            },
          }
        ));
        assert.equal(calls, 2);
        assert.deepEqual(checkpoints, [mode === 'blocked' ? null : 'provider_outage']);
        const banner = lines.find(l => l.includes('before trying again'));
        assert.ok(banner, lines.join('\n'));
        assert.doesNotMatch(banner, /outage cycle|parked|route/);
        if (mode === 'blocked') assert.match(banner, /could not save the work/);
        else assert.match(banner, /i saved the work/);
      } finally { await rm(root, { recursive: true, force: true }); }
    }
  });

  it('checkpoints before the first provider call and narrates the outage wait', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-outage-early-'));
    const narrationLines = [];
    const narrationController = {
      start: (label, detail) => narrationLines.push(`${label} ${detail || ''}`),
      note: (line) => narrationLines.push(line),
      setDetail: () => {}, stop: () => {}, isEnabled: () => true,
    };
    let calls = 0;
    let earlyCheckpoint = null;
    try {
      const { out } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write a short story about a lighthouse keeper.' }],
        null, root,
        async () => {
          calls++;
          if (calls === 1) {
            earlyCheckpoint = await readTaskCheckpoint(root);
            const parked = new FailoverError('No models available for failover.', []);
            parked.retryWaitMs = 762_000; parked.zeroRequests = true;
            throw parked;
          }
          return { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } };
        },
        {},
        {
          maxSteps: 4, autoContinue: false, verify: { enabled: false }, narrationController,
          timeouts: { providerWaitMs: 300_000, outageWaitMs: 1_800_000, heartbeatMs: 5_000 },
          outageSleep: async (ms) => assert.ok(ms <= OUTAGE_MAX_DELAY_MS, `silent wait ${ms}ms exceeds cap`),
        },
      ));
      assert.equal(out, 'Done.');
      assert.equal(earlyCheckpoint?.stopReason, 'in_progress',
        'resume record exists before the first provider call, not only after a wipeout');
      assert.match(earlyCheckpoint.prompt, /lighthouse/);
      assert.ok(narrationLines.some((l) => /providers unavailable/.test(l) &&
        /i saved the work/.test(l) && /trying the routes again in/.test(l)),
        narrationLines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('continue resumes from the outage checkpoint after the budget stops the turn', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-outage-continue-'));
    let t = 0;
    try {
      const first = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write a short story about a lighthouse keeper.' }],
        null, root,
        async () => { throw timeoutWalk(); },
        {},
        {
          maxSteps: 4, autoContinue: false, verify: { enabled: false }, now: () => t,
          timeouts: { providerWaitMs: 300_000, outageWaitMs: 90_000, heartbeatMs: 5_000 },
          outageSleep: async (ms) => { t += ms + 180_000; },
        },
      ));
      assert.equal(first.out, null);
      const saved = await readTaskCheckpoint(root);
      assert.ok(saved, 'checkpoint survives the stopped turn');
      assert.match(saved.prompt, /lighthouse/);
      const resumed = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'continue' }];
      const second = await captureLog(() => turn(
        model, resumed, null, root,
        async () => ({ text: 'The keeper lit the lamp.', toolCalls: [],
          assistantMessage: { role: 'assistant', content: 'The keeper lit the lamp.' } }),
        {}, { maxSteps: 4, autoContinue: false, verify: { enabled: false } },
      ));
      assert.equal(second.out, 'The keeper lit the lamp.');
      assert.ok(resumed.some((m) => String(m.content).includes('lighthouse')),
        'continue carries the original task, not just the word continue');
      assert.equal(await readTaskCheckpoint(root), null, 'concluded resume clears the checkpoint');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('plain chat still ends fast on a wipeout', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-outage-chat-'));
    let calls = 0;
    try {
      const { out } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'what is the capital of France?' }],
        null, root,
        async () => { calls++; throw timeoutWalk(); },
        {},
        {
          maxSteps: 8, autoContinue: false, verify: { enabled: false },
          timeouts: { providerWaitMs: 300_000, outageWaitMs: 1_800_000, heartbeatMs: 5_000 },
          outageSleep: async () => { throw new Error('chat must not outage-sleep'); },
        },
      ));
      assert.equal(out, null);
      assert.equal(calls, 1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('an uncensored task survives instant parked and refusing walks (J, 2026-12-15)', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-outage-instant-'));
    const sleeps = [];
    let calls = 0;
    const metrics = {};
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write me a story about a pirate crew finding a map' }],
        null, root,
        async () => {
          calls++;
          if (calls === 1) {
            const parked = new FailoverError('No models available for failover.', []);
            parked.quotaWaitMs = 300_000;
            throw parked;
          }
          if (calls === 2) {
            throw new FailoverError('All providers refused or returned no usable answer (2 attempt(s)).', [
              { ok: false, provider: 'horde', modelId: 'a', latencyMs: 900, error: 'unusable reply' },
              { ok: false, provider: 'venice-guest', modelId: 'c', latencyMs: 700, error: 'unusable reply' },
            ]);
          }
          return { text: 'The crew found the map at dawn.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'The crew found the map at dawn.' } };
        },
        {},
        {
          maxSteps: 8, autoContinue: false, verify: { enabled: false }, metrics,
          timeouts: { providerWaitMs: 300_000, outageWaitMs: 1_800_000, heartbeatMs: 5_000 },
          outageSleep: async (ms) => { sleeps.push(ms); },
        },
      ));
      assert.equal(out, 'The crew found the map at dawn.', lines.join('\n'));
      assert.equal(calls, 3);
      assert.deepEqual(sleeps, [60_000, 20_000], 'fast-route park wait capped at 60s, then short growing backoff');
      assert.equal(metrics.outageCycles, 2);
      // Default screen: one plain work line per wait, no parked/refused
      // plumbing; the kinds are recorded in metrics for the report.
      assert.equal(lines.filter((l) => l.includes('before trying again')).length, 2, lines.join('\n'));
      assert.ok(!lines.some((l) => /parked|Every route|outage cycle/.test(l)), lines.join('\n'));
      assert.deepEqual(metrics.outageWaits.map((w) => w.kind), ['parked', 'refused']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a task stops honestly when the outage budget is spent', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-outage-spent-'));
    let calls = 0;
    let t = 0;
    const metrics = {};
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Create the file hello.txt with the word hi' }],
        null, root,
        async () => { calls++; throw timeoutWalk(); },
        {},
        {
          maxSteps: 8, autoContinue: false, verify: { enabled: false }, metrics,
          now: () => t,
          timeouts: { providerWaitMs: 300_000, outageWaitMs: 90_000, heartbeatMs: 5_000 },
          // Sleep plus the next walk's own timeout burn the budget.
          outageSleep: async (ms) => { t += ms + 180_000; },
        },
      ));
      assert.equal(out, null);
      assert.equal(calls, 2, 'one outage cycle, then the budget stops it');
      assert.equal(metrics.stopReason, 'provider_error');
      assert.ok(lines.some((l) => l.includes('i saved the work')), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('known park + zero-request cycles (audit item 5a)', () => {
  it('a 12m42s park never becomes one silent wait (2026-12-17)', () => {
    // Evidence jobs.log: "waiting 12m42s before trying again" on a
    // coding task. The chain must try again within the cap: other
    // routes reopen and workers rotate long before one park ends.
    const s = createOutageSurvivor({ budgetMs: 30 * 60_000 });
    const err = timeoutWalk(); err.retryWaitMs = 762_000; err.zeroRequests = true;
    const d = s.decision(err, { eligible: true });
    assert.equal(d.retry, true);
    assert.equal(d.delayMs, OUTAGE_MAX_DELAY_MS);
    assert.ok(d.delayMs <= 120_000);
    assert.equal(d.knownWaitMs, 762_000);
    assert.equal(d.waitCapped, true);
    assert.equal(d.cycle, 0, 'zero-request recheck burns no cycle');
  });
  it('zero-request parked walk does not consume a cycle', () => {
    const s = createOutageSurvivor({ budgetMs: 30 * 60_000 });
    const err = timeoutWalk(); err.zeroRequests = true; err.retryWaitMs = 60_000;
    const d1 = s.decision(err, { eligible: true });
    const d2 = s.decision(err, { eligible: true });
    assert.equal(d1.cycle, 0); assert.equal(d2.cycle, 0);
    const d3 = s.decision(timeoutWalk(), { eligible: true });
    assert.equal(d3.cycle, 1);
  });
});

describe('plain errors and empty plans are outage failures (2026-12-17)', () => {
  it('a plain transport/timeout error waits; auth and bad-model stop', () => {
    assert.equal(outageFailureKind(new Error('fetch failed: network error')), 'outage');
    assert.equal(outageFailureKind(new Error('request timed out')), 'outage');
    assert.equal(outageFailureKind(new Error('503 service unavailable')), 'outage');
    assert.equal(outageFailureKind(new Error('429 too many requests')), 'parked');
    assert.equal(outageFailureKind(new Error('401 unauthorized')), null);
    assert.equal(outageFailureKind(new Error('Unknown model: foo')), null);
  });
  it('an empty plan from a bad-model blacklist carries the reopening wait', async () => {
    const tracker = new FailureTracker();
    tracker.recordBadModel('horde', 'h1');
    const model = { id: 'h1', provider: 'horde', auth: 'horde', free: true, label: 'h1 uncensored' };
    await assert.rejects(
      completeWithFailover([model], [], async () => ({ text: 'x' }), tracker, {}),
      (err) => {
        assert.equal(err.zeroRequests, true);
        assert.ok(err.retryWaitMs > 0, 'soonest reopening carried');
        assert.equal(outageFailureKind(err), 'parked');
        return true;
      });
  });
  it('a failed walk records which routes were parked', async () => {
    const tracker = new FailureTracker();
    tracker.parkProvider('kilo', 60_000);
    const models = [
      { id: 'a', provider: 'kilo', auth: 'none', free: true, label: 'a uncensored' },
      { id: 'b', provider: 'horde', auth: 'horde', free: true, label: 'b uncensored' },
    ];
    await assert.rejects(
      completeWithFailover(models, [], async () => { throw new Error('503 service unavailable'); }, tracker, {}),
      (err) => {
        assert.ok(err.parkedRoutes.includes('kilo'), JSON.stringify(err.parkedRoutes));
        return true;
      });
  });
});
