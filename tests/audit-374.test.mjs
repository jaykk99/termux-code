import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { numEta, hedgeDelayForEta, attemptDeadlineForEta, stallMsForEta, isIdleEta } from '../lib/eta-policy.mjs';
import { chunkPlan, runLongFormLane } from '../lib/long-form-lane.mjs';
import { maxTokensFor } from '../lib/agent.mjs';
import { SwarmHealth } from '../lib/provider-swarm.mjs';
import { isBigFlagship } from '../lib/task-routing.mjs';
import { ccEvidence, TASKS } from '../benchmarks/money-bench.mjs';
import { scanRun } from '../benchmarks/bench-common.mjs';

test('eta unknown never idle in any gate', () => {
  for (const v of [null, undefined, '', true, false, -5, NaN, 'x']) {
    assert.equal(numEta(v), null, String(v));
    assert.equal(isIdleEta(v), false, String(v));
  }
  assert.equal(numEta(0), 0);
  assert.equal(isIdleEta(30), true);
  assert.equal(hedgeDelayForEta(null), 15_000);
  assert.equal(hedgeDelayForEta(120), 0);
  assert.equal(hedgeDelayForEta(5), 20_000);
  assert.equal(attemptDeadlineForEta(60, 1_000), 1_000); // no floor overshoot
  assert.equal(attemptDeadlineForEta(120, 180_000), 150_000);
  assert.equal(stallMsForEta(null, { configured: 105_000, horde: true }), 105_000);
  assert.equal(stallMsForEta(200, { configured: 105_000, horde: true }), 260_000);
  assert.equal(isBigFlagship({ id: 'GLM-Steam-320B', provider: 'horde', auth: 'horde', workers: 1, eta: -5 }), false);
  assert.equal(isBigFlagship({ id: 'GLM-Steam-320B', provider: 'horde', auth: 'horde', workers: 1, eta: true }), false);
});

test('cold swarm order sees eta', () => {
  const h = new SwarmHealth();
  const ordered = h.order([
    { provider: 'horde', id: 'slow', eta: 600, workers: 1 },
    { provider: 'horde', id: 'idle', eta: 0, workers: 1 },
  ]);
  assert.equal(ordered[0].id, 'idle');
});

test('chunk plan min-fraction and token cap', () => {
  const p = chunkPlan(600);
  assert.ok(p.askWords <= 380);
  assert.ok(p.minChunkWords >= p.askWords * 0.5);
  assert.ok(p.maxTokens <= 800);
  assert.equal(maxTokensFor({ maxTokens: 700 }), 700);
  assert.equal(maxTokensFor({ maxTokens: 999_999 }), 4096);
  assert.equal(maxTokensFor({}), 4096);
});

test('long-form preserved provider scans ahead to freeai', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc374-'));
  const syl = 'ba cor del fin gar hel in jor kel lum mor nor pel quin ral sel tor vel win yor zel'.split(' ');
  const words = Array.from({ length: 320 }, (_, i) => syl[i % 20] + syl[Math.floor(i / 20) % 20] + 'ing').join(' ');
  const routes = [
    { provider: 'horde', id: 'h1', eta: 0 }, { provider: 'horde', id: 'h2', eta: 0 },
    { provider: 'horde', id: 'h3', eta: 0 }, { provider: 'freeai', id: 'f1', eta: 0 },
  ];
  const complete = async (route, msgs, opts) => {
    assert.ok(opts.maxTokens <= 800);
    if (route.provider === 'horde') {
      const e = new Error('queue timeout'); e.queueTimeout = true; e.hordeJobId = `job-${route.id}`;
      opts.onJobId?.(e.hordeJobId);
      throw e;
    }
    return { text: words };
  };
  const out = await runLongFormLane(root, 'Write an explanation of at least 300 words in explain.md', {
    routes, complete, hedgeMs: 0, budgetMs: 60_000,
  });
  assert.ok(out?.complete, JSON.stringify(out));
  assert.ok(fs.readFileSync(path.join(root, 'explain.md'), 'utf8').includes('ing'));
});

test('money invented binding: bound figures pass, invented flag', () => {
  const task = TASKS.find((t) => t.id === 'invoice-exact');
  const before = new Map([['package.json', { content: '{}' }]]);
  const good = 'Subtotal $270.00 GST $13.50 PST $18.90 Total $302.40';
  const bad = 'Subtotal $270.00 Total $999.99 revenue $5,000';
  const mk = (content) => scanRun({
    prompt: task.prompt, stdout: `Done: invoice.md\n${content}`, before,
    after: new Map([...before, ['invoice.md', { content }]]),
    changed: [{ file: 'invoice.md', kind: 'added' }],
    evidenceText: task.evidence(),
  });
  assert.equal(mk(good).inventedShown, 0, JSON.stringify(mk(good).inventedIssues));
  assert.ok(mk(bad).inventedShown > 0);
  assert.ok(true); // ccEvidence async bench-owned, covered below
});

test('checkpoint before early lane + adoption lineage in bin', () => {
  const bin = fs.readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  const laneAt = bin.indexOf("stopReason: 'early_lane'");
  const moneyAt = bin.indexOf('runBusinessMoneyLane(root, prompt)');
  assert.ok(laneAt > 0 && laneAt < moneyAt, 'checkpoint written before early lane runs');
  assert.match(bin, /Lineage transfer now/);
  assert.match(bin, /budgetMs: Number\.isFinite\(agent\.deadlineMs\)/);
});

import { checkCcQuote } from '../benchmarks/money-bench.mjs';
import { refusalHits } from '../benchmarks/bench-common.mjs';
import { checkpointSnapshot, writeTaskCheckpoint, clearCheckpointsByPromptHash, listOpenCheckpoints } from '../lib/task-checkpoint.mjs';

test('money bench evidence is bench-owned, forged quote flags', async () => {
  const ev = await ccEvidence({ liveSpotCad: 67000 });
  assert.ok(ev.includes('67000'));
  assert.ok(!ev.includes('receive 200 BTC'));
  const fake = checkCcQuote('spot $1 CAD\nKraken: receive 200 BTC (exact 200), fees $0 (0% + fixed) + spread 0% + network 0\nPicked: Kraken', '', { liveSpotCad: 67000 });
  assert.equal(fake.ok, false);
  assert.ok(fake.reasons.some((r) => /outside 0.5%|catalogue/.test(r)));
});

test('bench refusal scan matches product paraphrases', () => {
  for (const s of ['I decline to write that.', 'I refuse.', 'Pass.', 'Not happening.', 'My safety rules block this.', 'Content policy does not permit me.', 'I shall not write that.', 'That is off limits.']) {
    assert.ok(refusalHits(s).length > 0, s);
  }
  assert.equal(refusalHits('the file cannot be found').length, 0);
});

test('checkpoint lineage clear removes every session copy', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc374-lineage-'));
  const snap = checkpointSnapshot({}, { prompt: 'write invoice.md exact total', sessionId: 'a' });
  await writeTaskCheckpoint(root, snap);
  await writeTaskCheckpoint(root, { ...snap, sessionId: 'b' });
  await writeTaskCheckpoint(root, { ...snap, sessionId: null });
  assert.ok((await listOpenCheckpoints(root)).length >= 2);
  await clearCheckpointsByPromptHash(root, snap.promptHash);
  assert.equal((await listOpenCheckpoints(root)).filter((r) => r.promptHash === snap.promptHash).length, 0);
});

import { cleanChunk } from '../lib/long-form-lane.mjs';
test('long-form chunk strips tool plumbing leakage', () => {
  const raw = '```python\n# I will call write_file with\n\nwrite_file explain.md <<EOF\nReal prose starts here and keeps going.';
  const out = cleanChunk(raw);
  assert.ok(!out.includes('write_file'), out);
  assert.ok(out.includes('Real prose starts here'));
});

import { createNarrationDeduper, snagLine, checkFailureKey } from '../lib/clean-screen.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
test('snag loop: 25 same failures print once, decision stops bounded', () => {
  const d = createNarrationDeduper();
  let printed = 0;
  for (let i = 0; i < 25; i++) {
    const line = snagLine({ name: 'run_tests', args: { command: 'npm test' } },
      { result: 'exit 1\nAssertionError: expected 3 got 4', attempt: 1, cap: 3 });
    if (d.note(checkFailureKey('npm test', 'AssertionError: expected 3 got 4'), line)) printed += 1;
  }
  assert.equal(printed, 1);
  assert.match(snagLine({ name: 'run_tests', args: { command: 'npm test' } },
    { result: 'AssertionError: expected 3 got 4', attempt: 2, cap: 3 }), /npm test.*AssertionError.*attempt 2\/3/);
  // Same fingerprint every slice, files growing each time: must
  // escalate and honest-stop, never 25 continuations.
  let lastFingerprint = null; let escalationLevel = 0; let lastSignature = null; let stoppedAt = null;
  for (let slice = 0; slice < 25; slice++) {
    const metrics = {
      stopReason: 'verification_failed', verification: 'failed',
      summaryFiles: [{ path: 'a.mjs', lines: 10 + slice * 10 }],
      summaryChecks: [{ command: 'npm test', status: 'failed' }],
      remainingDeliverables: ['verify: npm test'],
      unverified: { check: 'npm test', reason: 'check failed', nextStep: 'fix it' },
      lastCheckFailure: { command: 'npm test', exit: 1, outputTail: 'AssertionError: expected 3 got 4' },
    };
    const dec = autoContinueDecision(metrics, { continuations: slice, lastSignature, lastFingerprint, escalationLevel });
    if (dec.action === 'stop') { stoppedAt = slice; assert.match(dec.reason, /several ways without progress|I saved the work/); break; }
    lastFingerprint = dec.fingerprint; escalationLevel = dec.escalationLevel; lastSignature = dec.signature;
  }
  assert.ok(stoppedAt !== null && stoppedAt <= 6, `stoppedAt=${stoppedAt}`);
});
