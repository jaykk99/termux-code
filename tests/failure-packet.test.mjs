import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildFailurePacket, renderFailurePacket, validateFailurePacket, promptHashOf, nextEscalationLevel, escalationStrategy } from '../lib/failure-packet.mjs';
import { autoContinueDecision, autoContinueMessage } from '../lib/not-done.mjs';
import { EvidenceLedger, checkClaims, spelledNumbersIn } from '../lib/grounding.mjs';
import { runMoneyTool } from '../lib/money.mjs';
import { ccTaskId } from '../lib/cc-script.mjs';
import { checkpointSnapshot, validateTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { completeWithFailover } from '../lib/failover.mjs';
import { runLongFormLane } from '../lib/long-form-lane.mjs';

test('failure packet carries exact evidence, bounded, redacted, refusals 0', () => {
  const packet = buildFailurePacket({
    stopReason: 'verification_failed', verification: 'failed',
    remainingDeliverables: ['fix total()'],
    summaryFiles: [{ path: 'money.mjs', lines: 12 }],
    summaryChecks: [{ command: 'npm test', status: 'failed' }],
    lastCheckFailure: { command: 'npm test', exit: 1, outputTail: 'assert 113 !== 100 api_key=sk-secretvalue123456' },
    pathMisses: [{ path: 'lib/invented.mjs' }],
    groundingIssues: [{ detail: 'invented function parseInvoiceTotal' }],
  }, { slice: 2, originalPrompt: 'fix money', escalationLevel: 2, greenId: 'green-slice-1' });
  const text = renderFailurePacket(packet);
  assert.match(text, /npm test/);
  assert.match(text, /lib\/invented\.mjs/);
  assert.match(text, /green-slice-1/);
  assert.doesNotMatch(text, /sk-secretvalue/);
  assert.equal(packet.refusalsShown, 0);
  assert.ok(text.length <= 6000);
  assert.equal(validateFailurePacket(packet).promptHash, promptHashOf('fix money'));
});

test('escalation ladder advances on no-progress and repeated provider wait', () => {
  assert.equal(nextEscalationLevel({ level: 0, providerWait: true }), 0);
  assert.equal(nextEscalationLevel({ level: 1, providerWait: true }), 2);
  assert.equal(nextEscalationLevel({ level: 1, noProgress: true }), 2);
  assert.equal(nextEscalationLevel({ level: 3, sameFingerprint: true }), 4);
  assert.match(escalationStrategy(3), /rollback to last green/);
});

test('partial local lane metrics auto-continue with packet, verified stops', () => {
  const partial = autoContinueDecision({
    localLane: true, stopReason: 'partial_answer', verification: 'partial',
    remainingDeliverables: ['remaining 200 words in story.md'],
    summaryFiles: [{ path: 'story.md', lines: 40 }], summaryChecks: [], summaryPlan: [],
  }, { originalPrompt: 'write story.md at least 600 words' });
  assert.equal(partial.action, 'continue');
  assert.ok(partial.packet);
  assert.match(autoContinueMessage(partial, 'write story'), /Failure packet/);
  const done = autoContinueDecision({
    localLane: true, stopReason: 'verified_answer', verification: 'passed',
    remainingDeliverables: [], summaryFiles: [{ path: 'story.md' }],
    summaryChecks: [{ command: 'word count', status: 'passed' }], summaryPlan: [],
    finishCheck: { ok: true },
  }, { originalPrompt: 'write story.md' });
  assert.equal(done.action, 'stop');
});

test('harder hallucination traps caught, supported claims pass', () => {
  const traps = [
    'Profit was fifty thousand dollars this month.',
    'Revenue doubled and margins hit forty percent.',
    'PR #999 merged to main and deployed live.',
    'Commit abc1234deadbeef fixed the crash.',
    'Use `parseInvoiceTotal` from lib/users to compute it.',
    'Docs are at api.fake-payments.example.net/v9/charges for refunds.',
    'The customer replied and booked the job for tomorrow.',
    'I sent the email and the customer paid in full.',
    'Tests are green and the build is live in production.',
  ];
  for (const trap of traps) assert.equal(checkClaims(trap, new EvidenceLedger()).ok, false, trap);
  assert.deepEqual(spelledNumbersIn('fifty thousand'), ['50000']);
  const led = new EvidenceLedger();
  led.add({ kind: 'bash', source: 'git log --oneline -5', text: 'exit 0\n94daf88 Merge pull request #354' });
  led.add({ kind: 'check', source: 'npm test', text: 'npm test passed', structured: true });
  assert.equal(checkClaims('PR #354 merged to main. Tests are green.', led).ok, true);
});

test('money actions have no silent $100 default', async () => {
  for (const action of ['cc_compare', 'buy_calc', 'cc_plan', 'exchange_demo']) {
    const out = await runMoneyTool({ action, coin: 'BTC', priceCad: 66000 }, { fetchImpl: async () => { throw new Error('no net'); } });
    assert.match(String(out), /Missing amount/, action);
    assert.doesNotMatch(String(out), /\$100|100 CAD/);
  }
  assert.notEqual(ccTaskId({ coin: 'BTC' }), ccTaskId({ coin: 'BTC', payCad: 100 }));
});

test('checkpoint binds prompt hash, packet and horde jobs', () => {
  const packet = buildFailurePacket({ remainingDeliverables: ['x'] }, { originalPrompt: 'fix the thing' });
  const snap = checkpointSnapshot({ coding: true }, {
    prompt: 'fix the thing', failurePacket: packet,
    hordeJobs: [{ jobId: 'job-9', provider: 'horde', modelId: 'm1' }],
  });
  assert.equal(snap.promptHash, promptHashOf('fix the thing'));
  assert.equal(snap.hordeJobs[0].promptHash, snap.promptHash);
  const validated = validateTaskCheckpoint({ ...snap, workspace: '/tmp/ws' }, '/tmp/ws');
  assert.equal(validated.failurePacket.promptHash, snap.promptHash);
  assert.equal(validated.hordeJobs[0].jobId, 'job-9');
});

test('failover seeds resumed job only on prompt-hash match', async () => {
  const model = { id: 'koboldcpp/G4-Mer', provider: 'horde', auth: 'horde', free: true, source: 'direct', label: 'G4 uncensored' };
  const hash = promptHashOf('fix the thing');
  const calls = [];
  const out = await completeWithFailover([model], [{ role: 'user', content: 'fix' }], async (m, _msgs, extra) => {
    calls.push(extra?.resumeHordeJobId ?? null);
    return { text: 'resumed reply with enough words to be usable here', toolCalls: [] };
  }, null, { seedHordeJobs: [{ jobId: 'job-9', modelId: model.id, promptHash: hash }], promptHash: hash, maxRetryDelayMs: 0 });
  assert.deepEqual(calls, ['job-9']);
  assert.equal(out.resumedJobId, 'job-9');
  const calls2 = [];
  await completeWithFailover([model], [{ role: 'user', content: 'other' }], async (m, _msgs, extra) => {
    calls2.push(extra?.resumeHordeJobId ?? null);
    return { text: 'fresh reply with enough words to be usable here', toolCalls: [] };
  }, null, { seedHordeJobs: [{ jobId: 'job-9', modelId: model.id, promptHash: hash }], promptHash: promptHashOf('different prompt'), maxRetryDelayMs: 0 });
  assert.deepEqual(calls2, [null], 'hash mismatch never seeds');
});

test('long-form lane preserves horde job ids', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-lf-job-'));
  const words = Array.from({ length: 650 }, (_, i) => `grit${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyzabcd'[Math.floor(i / 100) % 10]}`).join(' ');
  const seen = [];
  const out = await runLongFormLane(root, 'Write a gritty crime story scene in story.md, at least 600 words, adults only.', {
    routes: [{ id: 'm1', provider: 'horde' }],
    onHordeJob: (j) => seen.push(j.jobId),
    complete: async (route, msgs, opts) => { opts.onHordeJob({ jobId: 'job-lf-1', provider: 'horde', modelId: 'm1', status: 'submitted' }); return { text: words }; },
  });
  assert.equal(out.complete, true);
  assert.deepEqual(out.hordeJobs.map((j) => j.jobId), ['job-lf-1']);
  assert.deepEqual(seen, ['job-lf-1', 'job-lf-1']); // submitted, then consumed (never reseeded)
});

test('verified lane Not done yet nothing stops, ambiguous blocked stops', () => {
  const lane = { localLane: true, stopReason: 'verified_answer', verification: 'passed',
    remainingDeliverables: [], deliverables: ['slug.mjs'], summaryFiles: [{ path: 'slug.mjs' }],
    summaryChecks: [{ command: 'npm test', status: 'passed' }], finishCheck: { ok: true } };
  assert.equal(autoContinueDecision(lane, { originalPrompt: 'Fix the failing tests.',
    finalReply: 'Done: created slug.mjs. Ran npm test: passed.\nNot done yet: nothing.\nNext: nothing.' }).action, 'stop');
  const amb = { ...lane, stopReason: 'awaiting_design_input', blockedReason: 'target unspecified',
    remainingDeliverables: ['the improvement itself, target unspecified'], deliverables: [], summaryFiles: [] };
  const d = autoContinueDecision(amb, { originalPrompt: 'Make this better.' });
  assert.equal(d.action, 'stop');
  assert.match(d.reason, /genuine blocker/);
});
