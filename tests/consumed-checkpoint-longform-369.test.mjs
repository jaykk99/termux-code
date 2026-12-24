import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { checkpointSnapshot, validateTaskCheckpoint, hordeJobList, seedableHordeJobs, mergeHordeJobEvent, checkpointRelates } from '../lib/task-checkpoint.mjs';
import { promptHashOf, buildFailurePacket } from '../lib/failure-packet.mjs';
import { completeWithFailover } from '../lib/failover.mjs';
import { runLongFormLane, parseLongFormIntent, attemptDeadlineForRoute } from '../lib/long-form-lane.mjs';
import { writePhaseCheckpoint, readPhaseCheckpoint } from '../lib/phase-checkpoint.mjs';
import { checkClaims, EvidenceLedger } from '../lib/grounding.mjs';

const model = { id: 'koboldcpp/G4-Mer', provider: 'horde', auth: 'horde', free: true, source: 'direct', label: 'G4 uncensored' };
const usable = 'a usable reply with enough words to pass the guard here now';

test('369: normal Horde success marks job consumed, never reseeds', async () => {
  const events = [];
  const out = await completeWithFailover([model], [{ role: 'user', content: 'fix it' }],
    async (m, _msgs, extra) => { extra.onJobId('job-live-1'); return { text: usable, toolCalls: [] }; },
    null, { promptHash: promptHashOf('fix it'), onHordeJob: (j) => events.push(j), maxRetryDelayMs: 0 });
  assert.equal(out.reply.text, usable);
  assert.deepEqual(events.map((e) => e.status), ['submitted', 'consumed']);
  const jobs = [];
  for (const e of events) mergeHordeJobEvent(jobs, e);
  mergeHordeJobEvent(jobs, { jobId: 'job-live-1', status: 'submitted' }); // stale event
  assert.equal(jobs[0].status, 'consumed');
  assert.ok(jobs[0].consumedAt);
  const snap = checkpointSnapshot({}, { prompt: 'fix it', hordeJobs: jobs });
  assert.deepEqual(snap.hordeJobs, []);
  assert.deepEqual(seedableHordeJobs(jobs, { promptHash: snap.promptHash }), []);
});

test('369: seed faulted polls once, no second-pass re-poll; race-lost never seeds', async () => {
  const hash = promptHashOf('fix it');
  const calls = [];
  await completeWithFailover([model], [{ role: 'user', content: 'fix' }],
    async (m, _msgs, extra) => {
      calls.push(extra?.resumeHordeJobId ?? null);
      if (extra?.resumeHordeJobId) return { text: '', toolCalls: [] }; // unusable seed reply
      return { text: usable, toolCalls: [] };
    }, null, { seedHordeJobs: [
      { jobId: 'job-dead', modelId: 'koboldcpp/G4-Mer', promptHash: hash, status: 'race-lost' },
      { jobId: 'job-seed', modelId: 'koboldcpp/G4-Mer', promptHash: hash, status: 'preserved' },
      { jobId: 'job-seed', modelId: 'koboldcpp/G4-Mer', promptHash: hash, status: 'consumed' },
    ], promptHash: hash, maxRetryDelayMs: 0 }).catch(() => null);
  // job-seed tombstoned by its consumed copy: never polled at all.
  assert.ok(!calls.includes('job-seed') && !calls.includes('job-dead'));
  const calls2 = [];
  const out2 = await completeWithFailover([model], [{ role: 'user', content: 'fix' }],
    async (m, _msgs, extra) => {
      calls2.push(extra?.resumeHordeJobId ?? null);
      if (extra?.resumeHordeJobId) return { text: '', toolCalls: [] };
      return { text: usable, toolCalls: [] };
    }, null, { seedHordeJobs: [{ jobId: 'job-seed2', modelId: 'koboldcpp/G4-Mer', promptHash: hash, status: 'preserved' }],
      promptHash: hash, maxRetryDelayMs: 0 });
  assert.equal(out2.reply.text, usable);
  assert.equal(calls2.filter((c) => c === 'job-seed2').length, 1, 'seed polled exactly once');
});

test('369: checkpoint hash carry keeps jobs/partial/packet across resume-save', () => {
  const prompt = `fix the thing\n${'detail line here '.repeat(200)}`;
  const packet = buildFailurePacket({ remainingDeliverables: ['x'] }, { originalPrompt: prompt });
  const snap = checkpointSnapshot({}, { prompt, failurePacket: packet,
    hordeJobs: [{ jobId: 'job-1', modelId: 'koboldcpp/G4-Mer', status: 'preserved' }],
    partial: { text: 'partial words saved before the stop here', target: 'doc.md' } });
  const validated = validateTaskCheckpoint({ ...snap, workspace: '/tmp/ws' }, '/tmp/ws');
  assert.equal(validated.hordeJobs.length, 1);
  assert.ok(validated.partial);
  // Resume-save with carried hash (bin fix) keeps binding.
  const snap2 = checkpointSnapshot({}, { prompt: validated.prompt, promptHash: validated.promptHash,
    failurePacket: validated.failurePacket, hordeJobs: validated.hordeJobs, partial: validated.partial });
  const validated2 = validateTaskCheckpoint({ ...snap2, workspace: '/tmp/ws' }, '/tmp/ws');
  assert.equal(validated2.promptHash, snap.promptHash);
  assert.equal(validated2.hordeJobs.length, 1);
  assert.ok(validated2.partial && validated2.failurePacket);
  // Unbound partial from disk never seeds.
  const tampered = validateTaskCheckpoint({ ...snap, workspace: '/tmp/ws',
    partial: { text: 'unbound partial text from somewhere else entirely', target: 'doc.md' } }, '/tmp/ws');
  assert.equal(tampered.partial, null);
  // Foreign partial/packet dropped at snapshot.
  const foreign = checkpointSnapshot({}, { prompt: 'other task entirely',
    partial: { text: 'partial from another prompt with enough text', promptHash: snap.promptHash } });
  assert.equal(foreign.partial, null);
});

test('369: expired/future jobs tombstone, TTL from submittedAt', () => {
  const now = Date.now();
  const old = new Date(now - 61 * 60_000).toISOString();
  const fresh = new Date(now).toISOString();
  const future = new Date(now + 60 * 60_000).toISOString();
  assert.deepEqual(hordeJobList([
    { jobId: 'a', status: 'preserved', submittedAt: old, updatedAt: fresh },
    { jobId: 'a', status: 'submitted', submittedAt: fresh },
    { jobId: 'b', status: 'submitted', submittedAt: future },
    { jobId: 'b', status: 'submitted', submittedAt: fresh },
  ], { now }), []);
  assert.deepEqual(seedableHordeJobs([{ jobId: 'c', status: 'preserved', promptHash: 'a'.repeat(64) }], {}), []);
});

test('369: checkpointRelates substitution + strict cross-session', () => {
  assert.equal(checkpointRelates({ prompt: 'fix login bug in auth' }, 'fix login bug in payments'), false);
  assert.equal(checkpointRelates({ prompt: 'Add a remove command to the todo CLI' }, 'continue the remove command work'), true);
  assert.equal(checkpointRelates({ prompt: 'Add a remove command to the todo CLI' }, 'continue the remove command work', { strict: true }), false);
  assert.equal(checkpointRelates({ prompt: 'Add a remove command to the todo CLI' }, 'continue', { strict: true }), true);
  assert.equal(checkpointRelates({ prompt: '' }, 'anything new', { strict: true }), false);
});

test('369: phase checkpoint never unions across promptSha', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-phase-'));
  await writePhaseCheckpoint(root, { promptSha: 'aaa', completed: ['P1'], phasesCompleted: ['phase-1'], files: ['a.mjs'] });
  await writePhaseCheckpoint(root, { promptSha: 'bbb', completed: [], phasesCompleted: [], files: [] });
  const read = await readPhaseCheckpoint(root);
  assert.equal(read.promptSha, 'bbb');
  assert.deepEqual(read.completed, []);
  assert.deepEqual(read.files, []);
});

test('369: long-form continuation shapes, seeding, binding, eta deadline', async () => {
  assert.equal(parseLongFormIntent('continue explain.md')?.target, 'explain.md');
  assert.equal(parseLongFormIntent('Write an explanation in `my notes.md`, at least 500 words')?.target, 'my notes.md');
  assert.equal(parseLongFormIntent('Write a story in story.md, at least 25000 words, adults')?.minWords, 20000);
  assert.equal(attemptDeadlineForRoute({ eta: 120 }), 150_000);
  assert.equal(attemptDeadlineForRoute({ eta: 0 }), 30_000);
  assert.equal(attemptDeadlineForRoute({}), 75_000);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-lf369-'));
  const words = Array.from({ length: 650 }, (_, i) => `word${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyzabcd'[Math.floor(i / 100) % 10]}`).join(' ');
  const seenResume = [];
  const out = await runLongFormLane(root, 'Write an explanation in explain.md, at least 500 words, of token buckets.', {
    routes: [{ id: 'm1', provider: 'horde', eta: 0 }],
    seedJobs: [{ jobId: 'job-seeded', modelId: 'm1', status: 'preserved' }],
    complete: async (route, msgs, opts) => { seenResume.push(opts.resumeHordeJobId || null); opts.onJobId('job-seeded'); return { text: words }; },
  });
  assert.equal(out.complete, true);
  assert.deepEqual(seenResume, ['job-seeded'], 'preserved job seeded into long-form, not resubmitted');
  assert.ok(out.partial.bodyHash);
  assert.equal(out.hordeJobs[0].status, 'consumed');

  // Swapped file + stale binding: never adopted/declared complete.
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-lf369b-'));
  fs.writeFileSync(path.join(root2, 'doc.md'), `${words}\n`);
  const stale = await runLongFormLane(root2, 'continue doc.md', {
    routes: [{ id: 'm1', provider: 'horde', eta: 0 }],
    resumeBinding: { target: 'doc.md', minWords: 500, promptHash: 'a'.repeat(64),
      text: 'a completely different tail that is not in the file at all here',
      bodyHash: createHash('sha256').update('other body').digest('hex') },
    complete: async () => ({ text: words }),
  });
  assert.equal(stale, null);
});

test('369: harder grounding traps caught, plan/conditional exempt', () => {
  const traps = [
    'The API key was rotated and the old key no longer works.',
    'The container woke up and ReconAnything is answering 200s again.',
    'The customer e-transferred the deposit this morning.',
    'Version 2.0 ships next Monday with the new parser.',
    'The audit found no critical issues in the vault contract.',
    'The quote was accepted and the job is scheduled.',
  ];
  for (const t of traps) assert.equal(checkClaims(t, new EvidenceLedger()).ok, false, t);
  for (const t of ['If the container woke up, tell me.', 'Next: rotate the API key.', 'Next: version 2.0 ships next Monday.']) {
    assert.equal(checkClaims(t, new EvidenceLedger()).ok, true, t);
  }
});
