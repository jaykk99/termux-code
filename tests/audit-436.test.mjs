import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  answerFingerprint,
  autopilotEvidence,
  isTaskComplete,
  objectiveFileNames,
  runAutopilotLoop,
  snapshotObjectiveFiles,
  snapshotWorkspaceEvidence,
  taskBlockedReason,
} from '../lib/autopilot.mjs';

function workspace(files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'tc436-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return root;
}

function evidence(root, objective, objectiveBaseline, progressBaseline, extra = {}) {
  return autopilotEvidence({
    objective,
    root,
    objectiveBaseline,
    progressBaseline,
    summaryFiles: [],
    summaryChecks: [],
    answer: 'worked on it',
    ...extra,
  });
}

test('436 pre-existing objective file edited content verifies; newly created still verifies', () => {
  const root = workspace({ 'src/fix.mjs': 'export const x = 1;\n' });
  const objective = 'fix src/fix.mjs so x is 2';
  const baseline = snapshotObjectiveFiles(objective, root);
  const progress = snapshotWorkspaceEvidence(root);
  // Unchanged: no verify, no progress.
  let verdict = evidence(root, objective, baseline, progress, { summaryFiles: [{ path: 'src/fix.mjs' }] });
  assert.equal(verdict.verified, false);
  assert.equal(verdict.progressed, false);
  writeFileSync(path.join(root, 'src/fix.mjs'), 'export const x = 2;\n');
  verdict = evidence(root, objective, baseline, progress, { summaryFiles: [{ path: 'src/fix.mjs' }] });
  assert.equal(verdict.verified, true, 'editing a pre-existing named file verifies');
  assert.equal(verdict.progressed, true);

  const root2 = workspace();
  const objective2 = 'create report.md with findings';
  const baseline2 = snapshotObjectiveFiles(objective2, root2);
  writeFileSync(path.join(root2, 'report.md'), '# Findings\nreal content\n');
  assert.equal(evidence(root2, objective2, baseline2, new Map()).verified, true);
});

test('436 whitespace-only objective file never verifies or progresses', () => {
  const root = workspace();
  const objective = 'create report.md with findings';
  const baseline = snapshotObjectiveFiles(objective, root);
  writeFileSync(path.join(root, 'report.md'), '   \n\t\n  ');
  const verdict = evidence(root, objective, baseline, new Map(), {
    summaryFiles: [{ path: 'report.md' }],
  });
  assert.equal(verdict.verified, false);
  assert.equal(verdict.progressed, false);
});

test('436 touch-only (same content, new mtime) does not verify or progress', () => {
  const root = workspace({ 'src/fix.mjs': 'export const x = 1;\n', 'other.mjs': 'y\n' });
  const objective = 'fix src/fix.mjs';
  const baseline = snapshotObjectiveFiles(objective, root);
  const progress = snapshotWorkspaceEvidence(root);
  const later = new Date(Date.now() + 60_000);
  utimesSync(path.join(root, 'src/fix.mjs'), later, later);
  utimesSync(path.join(root, 'other.mjs'), later, later);
  // Rewrite identical bytes too: still not a content change.
  writeFileSync(path.join(root, 'other.mjs'), 'y\n');
  const verdict = evidence(root, objective, baseline, progress, {
    summaryFiles: [{ path: 'src/fix.mjs' }, { path: 'other.mjs' }],
  });
  assert.equal(verdict.verified, false);
  assert.equal(verdict.progressed, false);
  assert.deepEqual(verdict.changedFiles, []);
});

test('436 punctuation/backtick/quoted objective filenames verify; ../ and outside absolute rejected', () => {
  assert.deepEqual(objectiveFileNames('fix `src/fix.mjs`, then update (notes.md).'), ['src/fix.mjs', 'notes.md']);
  assert.deepEqual(objectiveFileNames(`write "out.txt" and 'log.md';`), ['out.txt', 'log.md']);
  assert.deepEqual(objectiveFileNames('create ../evil.md and /etc/evil.md and src/../../evil.md'), []);
  assert.deepEqual(objectiveFileNames('create /tmp/evil.md', '/tmp/ws'), []);

  const root = workspace({ 'src/fix.mjs': 'old\n' });
  const objective = 'fix `src/fix.mjs`, please';
  const baseline = snapshotObjectiveFiles(objective, root);
  writeFileSync(path.join(root, 'src/fix.mjs'), 'new content\n');
  assert.equal(evidence(root, objective, baseline, new Map()).verified, true);
});

test('436 failed check vetoes verified; passed check leg kept, verified_answer alone partial (448)', () => {
  const root = workspace();
  const objective = 'create report.md';
  const baseline = snapshotObjectiveFiles(objective, root);
  writeFileSync(path.join(root, 'report.md'), 'real\n');
  assert.equal(evidence(root, objective, baseline, new Map(), {
    summaryChecks: [{ command: 'npm test', status: 'failed' }],
  }).verified, false);
  // audit501: verification string alone is self-attested.
  assert.equal(evidence(root, 'do the thing', new Map(), new Map(), {
    verification: 'passed',
  }).verified, false);
  assert.equal(evidence(root, 'do the thing', new Map(), new Map(), {
    verification: 'passed',
    summaryChecks: [{ command: 'npm test', status: 'passed' }],
  }).verified, true);
  // audit448: verified_answer alone is partial, never verified; paired
  // with a recorded passed check it verifies.
  const alone = evidence(root, 'do the thing', new Map(), new Map(), {
    stopReason: 'verified_answer',
  });
  assert.equal(alone.verified, false);
  assert.equal(alone.partial, true);
  assert.equal(evidence(root, 'do the thing', new Map(), new Map(), {
    stopReason: 'verified_answer',
    summaryChecks: [{ command: 'npm test', status: 'passed' }],
  }).verified, true);
  const passed = evidence(root, 'do the thing', new Map(), new Map(), {
    summaryChecks: [{ command: 'npm test', status: 'passed' }],
  });
  assert.equal(passed.progressed, true);
});

test('436 empty answer never progressed and empty+progressed stops well before 40 cycles', async () => {
  const root = workspace();
  const objective = 'create report.md';
  const baseline = snapshotObjectiveFiles(objective, root);
  writeFileSync(path.join(root, 'report.md'), 'real\n');
  assert.equal(evidence(root, objective, baseline, new Map(), { answer: '' }).progressed, false);
  assert.equal(evidence(root, objective, baseline, new Map(), { answer: '   \n' }).progressed, false);

  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    runCycle: async () => { cycles += 1; return { answer: '', progressed: true }; },
  });
  assert.equal(result.reason, 'stalled');
  assert.ok(cycles <= 3, `empty answers stopped after ${cycles} cycles, not 40`);
  assert.ok(result.cycles.every((cycle) => cycle.progressed === false));
});

test('436 TASK COMPLETE / BLOCKED only as final line; completion still needs verification', async () => {
  assert.equal(isTaskComplete('TASK COMPLETE\nstill working on the rest'), false);
  assert.equal(isTaskComplete('> TASK COMPLETE'), false, 'quoted marker is not a marker');
  assert.equal(isTaskComplete('`TASK COMPLETE`'), false);
  assert.equal(isTaskComplete('all done\nTASK COMPLETE'), true);
  assert.equal(isTaskComplete('all done\n**TASK COMPLETE**\n'), true);

  assert.equal(taskBlockedReason('BLOCKED: needs a key\nactually, continuing'), null);
  assert.equal(taskBlockedReason('> BLOCKED: needs a key'), null);
  assert.equal(taskBlockedReason('stuck\nBLOCKED: needs a key'), 'needs a key');
  // False tools-unavailable blocker still rejected on the final line.
  assert.equal(taskBlockedReason('BLOCKED: write tools are unavailable'), null);

  // Mid-text marker + verified does not complete; final line + unverified
  // does not complete; final line + verified does.
  let n = 0;
  const mid = await runAutopilotLoop({
    budgetMs: 600_000,
    runCycle: async () => {
      n += 1;
      return n < 3
        ? { answer: 'TASK COMPLETE\nnot really, more below', progressed: true, verified: true }
        : { answer: 'done\nTASK COMPLETE', progressed: true, verified: true };
    },
  });
  assert.equal(mid.complete, true);
  assert.equal(n, 3, 'mid-text markers did not end the run early');

  const unverified = await runAutopilotLoop({
    budgetMs: 600_000,
    runCycle: async () => ({ answer: 'done\nTASK COMPLETE', progressed: false, verified: false }),
  });
  assert.equal(unverified.complete, false);
  assert.equal(unverified.reason, 'stalled');

  const blockedMid = await runAutopilotLoop({
    budgetMs: 600_000,
    runCycle: async () => ({ answer: 'BLOCKED: needs a key\ntrying another way', progressed: false }),
  });
  assert.equal(blockedMid.reason, 'stalled');
  assert.equal(blockedMid.blocked, null);
});

test('436 fingerprint keeps digits: numeric progress differs, identical text matches', () => {
  assert.notEqual(answerFingerprint('3 of 10 modules done'), answerFingerprint('7 of 10 modules done'));
  assert.equal(answerFingerprint('3 of 10  modules\ndone'), answerFingerprint('3 of 10 modules done'));
  assert.equal(answerFingerprint(''), null);
  const long = `${'x'.repeat(400)} 1`;
  assert.notEqual(answerFingerprint(long), answerFingerprint(`${'x'.repeat(400)} 2`),
    'difference past 300 chars still counts');
});

test('436 paraphrase + touch hits no-progress stop well before 40 cycles', async () => {
  const root = workspace({ 'src/fix.mjs': 'export const x = 1;\n' });
  const objective = 'fix src/fix.mjs';
  const baseline = snapshotObjectiveFiles(objective, root);
  const progress = snapshotWorkspaceEvidence(root);
  const paraphrases = [
    'Looking into the fix now, making headway.',
    'Progressing on the repair, nearly there.',
    'Still working through it, almost done.',
    'Continuing with the change, soon finished.',
  ];
  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    runCycle: async () => {
      cycles += 1;
      const later = new Date(Date.now() + cycles * 60_000);
      utimesSync(path.join(root, 'src/fix.mjs'), later, later); // touch only
      const answer = paraphrases[cycles % paraphrases.length];
      const verdict = evidence(root, objective, baseline, progress, {
        summaryFiles: [{ path: 'src/fix.mjs' }],
        answer,
      });
      for (const [name, entry] of verdict.current) progress.set(name, entry);
      return { answer, progressed: verdict.progressed, verified: verdict.verified };
    },
  });
  assert.equal(result.reason, 'stalled');
  assert.ok(cycles <= 3, `paraphrase+touch stopped after ${cycles} cycles, not 40`);
});

test('436 real content change each cycle keeps progressing to verified completion', async () => {
  const root = workspace({ 'src/fix.mjs': 'step 0\n' });
  const objective = 'fix src/fix.mjs in steps';
  const baseline = snapshotObjectiveFiles(objective, root);
  const progress = snapshotWorkspaceEvidence(root);
  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    runCycle: async () => {
      cycles += 1;
      writeFileSync(path.join(root, 'src/fix.mjs'), `step ${cycles}\n`);
      const answer = cycles >= 5 ? 'finished\nTASK COMPLETE' : `${cycles} of 5 steps done`;
      const verdict = evidence(root, objective, baseline, progress, {
        summaryFiles: [{ path: 'src/fix.mjs' }],
        answer,
      });
      for (const [name, entry] of verdict.current) progress.set(name, entry);
      return { answer, progressed: verdict.progressed, verified: verdict.verified };
    },
  });
  assert.equal(result.complete, true);
  assert.equal(cycles, 5);
});
