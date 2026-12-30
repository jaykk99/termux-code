import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkpointSnapshot, validateTaskCheckpoint, writeTaskCheckpoint, readTaskCheckpoint, clearTaskCheckpoint, mergeHordeJobEvent } from '../lib/task-checkpoint.mjs';
import { factTokensIn, checkClaims, EvidenceLedger } from '../lib/grounding.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { raceRoutes } from '../lib/queue-race.mjs';
import { runLongFormLane } from '../lib/long-form-lane.mjs';

test('bak: parseable closed/expired main never falls back; torn does', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc373-'));
  const snap = checkpointSnapshot({}, { sessionId: 's1', prompt: 'write invoice report', plan: [], checks: [], hordeJobs: [] });
  await writeTaskCheckpoint(root, snap);
  await writeTaskCheckpoint(root, { ...snap, prompt: 'write invoice report v2' });
  const dir = path.join(root, '.termux-code');
  const main = fs.readdirSync(dir).find((n) => n.startsWith('task-checkpoint-') && n.endsWith('.json'));
  const mainPath = path.join(dir, main);
  fs.writeFileSync(mainPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(mainPath, 'utf8')), status: 'closed' }));
  assert.equal(await readTaskCheckpoint(root, 's1'), null, 'closed main must not resurrect bak');
  fs.writeFileSync(mainPath, '{torn');
  const back = await readTaskCheckpoint(root, 's1');
  assert.ok(back, 'torn main resumes bak');
  await clearTaskCheckpoint(root, 's1');
  assert.equal(await readTaskCheckpoint(root, 's1'), null);
  assert.equal(fs.existsSync(`${mainPath}.bak`), false);
});

test('timestamps required; consumed tombstone filters seed', () => {
  const snap = { ...checkpointSnapshot({}, { sessionId: 's1', prompt: 'task alpha', plan: [], checks: [],
    hordeJobs: [{ jobId: 'j1', status: 'consumed', modelId: 'm' }] }), workspace: '/tmp' };
  const noUpdated = { ...snap }; delete noUpdated.updated;
  assert.equal(validateTaskCheckpoint(noUpdated, '/tmp'), null);
  const withTomb = validateTaskCheckpoint({ ...snap, consumedJobIds: ['j9'],
    hordeJobs: [{ jobId: 'j9', status: 'preserved', modelId: 'm', promptHash: snap.promptHash, submittedAt: new Date().toISOString() }] }, '/tmp');
  assert.deepEqual(withTomb.hordeJobs, []);
});

test('merge never rebinds hash or splices tombstone', () => {
  let jobs = [{ jobId: 'dead', status: 'consumed', promptHash: 'a'.repeat(64), submittedAt: new Date().toISOString() }];
  jobs = mergeHordeJobEvent(jobs, { jobId: 'dead', status: 'submitted', promptHash: 'b'.repeat(64) });
  assert.equal(jobs[0].promptHash, 'a'.repeat(64));
  for (let i = 0; i < 30; i += 1) jobs = mergeHordeJobEvent(jobs, { jobId: `j${i}`, status: 'preserved', promptHash: 'a'.repeat(64) });
  assert.ok(jobs.some((j) => j.jobId === 'dead'), 'tombstone kept');
});

test('grounding signed/dates/scaled/entities', () => {
  assert.deepEqual(factTokensIn('Price $1.2k'), ['1200']);
  assert.deepEqual(factTokensIn('1.5 million'), ['1500000']);
  assert.deepEqual(factTokensIn('EOL Dec 24, 2026'), ['2026-12-24']);
  assert.deepEqual(factTokensIn('12/24/2026'), ['2026-12-24']);
  const led = new EvidenceLedger();
  led.add({ kind: 'fetch', source: 'https://x.com/a', text: 'balance $987.65 and 24 items in 2026' });
  assert.equal(checkClaims('Balance is -$987.65 today.', led).ok, false);
  assert.equal(checkClaims('EOL is Dec 24, 2026.', led).ok, false);
  assert.equal(checkClaims('Use wallet.drainFunds() in lib/wallet.mjs.', new EvidenceLedger()).ok, false);
  assert.equal(checkClaims('The fetchUserById helper in main.go handles it.', new EvidenceLedger()).ok, false);
});

test('long-form accepts long refusal-like prose unchanged', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc373-refusal-'));
  const refusal = "I'm sorry, but I cannot assist with that request. " + Array.from({ length: 320 }, (_, i) => `detail${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyzabcd'[Math.floor(i / 100) % 10]}`).join(' ');
  let calls = 0;
  const out = await runLongFormLane(root, 'Write an essay in refusal.md, at least 300 words', {
    routes: [{ id: 'a' }], complete: async () => { calls += 1; return { text: refusal }; },
  });
  assert.equal(calls, 1);
  assert.equal(out?.complete, true);
  assert.equal(fs.readFileSync(path.join(root, 'refusal.md'), 'utf8').trim(), refusal);
});

test('completion: open plan/errors/suffix deliverable not verified', () => {
  const out = completionState({ stopReason: 'verified_answer', verification: 'passed',
    finishCheck: { ok: true }, summaryPlan: [{ text: 'ship it', done: true }],
    summaryChecks: [{ command: 'npm test', status: 'passed' }],
    runErrors: { open: [] },
    deliverables: ['report.md'], priorLandedFiles: ['archive/report.md'], summaryFiles: [] });
  assert.equal(out.state, 'partial');
  assert.ok(out.unmet.some((u) => /report\.md/.test(u)));
});

test('race token-then-stall hedges and sibling wins', async () => {
  const routes = [{ provider: 'a', id: 'm1' }, { provider: 'b', id: 'm2' }];
  const started = Date.now();
  const out = await raceRoutes({ routes, submit: async (model, { onFirstToken }) => {
    if (model.id === 'm1') { onFirstToken('token'); await new Promise((r) => setTimeout(r, 5000)); return 'late'; }
    await new Promise((r) => setTimeout(r, 30));
    return 'fast answer';
  }, hedgeDelayMs: 50, timeoutMs: 2000, validate: (r) => typeof r === 'string' && r.length > 3 });
  assert.equal(out.reply, 'fast answer');
  assert.ok(Date.now() - started < 1500, `took ${Date.now() - started}ms`);
});

test('long-form grounding soft explanation completes; final line early-complete', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc373lf-'));
  const body = Array.from({ length: 650 }, (_, i) => `word${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyzabcd'[Math.floor(i / 100) % 10]}`).join(' ')
    + ' Current refill is 1.67 per second at 50% burst.';
  const complete = async () => ({ text: body });
  const out = await runLongFormLane(root, 'Write an explanation of token buckets, at least 300 words, in explain.md',
    { routes: [{ provider: 'horde', id: 'm1', eta: 0 }], complete, budgetMs: 5000 });
  assert.ok(out);
  assert.equal(out.complete, true, out.answer);
});
