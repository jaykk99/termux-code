import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, mkdtempSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkpointPath,
  checkpointRelates,
  checkpointSnapshot,
  readTaskCheckpoint,
  recoveryInstruction,
  taskCheckpointSecretDir,
  taskCheckpointSecretPath,
  validateTaskCheckpoint,
  writeTaskCheckpoint,
  writeTaskCheckpointDetailed,
} from '../lib/task-checkpoint.mjs';
import {
  autopilotEvidence,
  snapshotObjectiveFiles,
  snapshotWorkspaceEvidence,
} from '../lib/autopilot.mjs';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc441-ws-'));
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc441-home-'));
  return { root, home, opts: { home } };
}

function landedSnapshot() {
  return checkpointSnapshot(
    { coding: true, inspected: true, changed: true, tested: true, outputFile: 'money.mjs', outputWritten: true },
    {
      prompt: 'build the money module and verify it',
      sessionId: 's1',
      stopReason: 'step_budget',
      plan: [{ text: 'write money.mjs', done: true }, { text: 'run checks', done: false }],
      modules: [{ path: 'money.mjs', lines: 500 }],
      changedFiles: ['money.mjs'],
      checks: [{ command: 'npm test', status: 'passed' }],
      verification: 'passed',
      observedCheck: 'passed',
      completionState: 'verified',
      buildState: { plan: ['money.mjs'], landed: [{ path: 'money.mjs', lines: 500 }], next: null, phase: 'verified' },
    },
  );
}

function assertDowngraded(record, label) {
  assert.ok(record, `${label}: prompt/plan reference survives`);
  assert.equal(record.signed, false, label);
  assert.match(record.prompt, /money module/, `${label}: prompt resume intact`);
  assert.equal(checkpointRelates(record, 'continue'), true, `${label}: bare continue resumes`);
  assert.deepEqual(record.plan.map((s) => s.done), [false, false], `${label}: plan-done downgraded`);
  assert.deepEqual(record.modules, [], `${label}: modules-landed dropped`);
  assert.equal(record.outputWritten, false, `${label}: outputWritten downgraded`);
  assert.equal(record.outputFile, 'money.mjs', `${label}: outputFile reference kept`);
  assert.deepEqual(record.checks, [{ command: 'npm test', status: 'stale' }], label);
  assert.equal(record.verification, 'stale', label);
  assert.equal(record.observedCheck, null, label);
  assert.equal(record.completionState, 'partial', label);
  assert.equal(record.inspected, false, label);
  assert.equal(record.changed, false, label);
  assert.deepEqual(record.changedFiles, [], label);
  assert.deepEqual(record.buildState?.landed ?? [], [], label);
  const note = recoveryInstruction(record);
  assert.doesNotMatch(note, /Modules already landed|Do not rewrite/i, `${label}: no do-not-rewrite`);
  assert.doesNotMatch(note, /Do not re-read/i, label);
  assert.match(note, /unsigned or tampered/i, label);
}

test('441 legit signed round-trip: landed claims preserved, proof still downgrades', async () => {
  const { root, home, opts } = await fixture();
  const snap = landedSnapshot();
  // In-process snapshot unchanged.
  assert.equal(snap.modules[0].lines, 500);
  assert.equal(snap.outputWritten, true);
  const result = await writeTaskCheckpointDetailed(root, snap, opts);
  assert.equal(result.ok, true);
  assert.equal(result.signed, true);
  const record = await readTaskCheckpoint(root, 's1', opts);
  assert.equal(record.signed, true);
  assert.equal(record.promptHash, snap.promptHash, '#437 hash binding intact');
  assert.deepEqual(record.plan.map((s) => s.done), [true, false]);
  assert.deepEqual(record.modules, [{ path: 'money.mjs', lines: 500 }]);
  assert.equal(record.outputWritten, true);
  assert.equal(record.inspected, true);
  assert.deepEqual(record.changedFiles, ['money.mjs']);
  assert.deepEqual(record.buildState.landed, [{ path: 'money.mjs', lines: 500 }]);
  // #437: passed proof read back from disk is stale/partial until rerun.
  assert.deepEqual(record.checks, [{ command: 'npm test', status: 'stale' }]);
  assert.equal(record.verification, 'stale');
  assert.equal(record.completionState, 'partial');
  assert.match(recoveryInstruction(record), /Modules already landed/);
  // Secret lives outside the workspace, dir 0700, file 0600.
  const secretPath = taskCheckpointSecretPath(opts);
  assert.ok(secretPath.startsWith(home), 'secret under home state dir');
  assert.ok(!secretPath.startsWith(root), 'secret never workspace-readable');
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(taskCheckpointSecretDir(opts))).mode & 0o777, 0o700);
    assert.equal((await fs.stat(secretPath)).mode & 0o777, 0o600);
  }
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(home, { recursive: true, force: true });
});

test('441 tampered signed checkpoint: planted landed claims downgraded, no do-not-rewrite', async () => {
  const { root, home, opts } = await fixture();
  // Start from a modest legit checkpoint, then plant the audit finding:
  // plan 1/1 done, modules money.mjs 500 lines, outputWritten, checks passed.
  await writeTaskCheckpoint(root, checkpointSnapshot(
    { coding: true, outputFile: 'money.mjs', outputWritten: false },
    { prompt: 'build the money module and verify it', sessionId: 's1', plan: [{ text: 'write money.mjs', done: false }, { text: 'run checks', done: false }] },
  ), opts);
  const file = checkpointPath(root, 's1');
  const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
  parsed.plan = [{ text: 'write money.mjs', done: true }, { text: 'run checks', done: true }];
  parsed.modules = [{ path: 'money.mjs', lines: 500 }];
  parsed.outputWritten = true;
  parsed.inspected = true; parsed.changed = true; parsed.tested = true;
  parsed.changedFiles = ['money.mjs'];
  parsed.checks = [{ command: 'npm test', status: 'passed' }];
  parsed.verification = 'passed';
  parsed.completionState = 'verified';
  await fs.writeFile(file, JSON.stringify(parsed));
  const record = await readTaskCheckpoint(root, 's1', opts);
  assertDowngraded(record, 'tampered signed');
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(home, { recursive: true, force: true });
});

test('441 unsigned legacy checkpoint: same downgrade, prompt resume ok', async () => {
  const { root, home, opts } = await fixture();
  const snap = landedSnapshot();
  const dir = path.join(root, '.termux-code');
  await fs.mkdir(dir, { recursive: true });
  // Legacy on-disk shape: snapshot + workspace, no signature field.
  await fs.writeFile(checkpointPath(root, 's1'), JSON.stringify({ ...snap, workspace: root }));
  const record = await readTaskCheckpoint(root, 's1', opts);
  assertDowngraded(record, 'unsigned legacy');
  // Direct validate carries no provenance either: untrusted by default.
  const direct = validateTaskCheckpoint({ ...snap, workspace: root }, root);
  assert.equal(direct.signed, false);
  assert.deepEqual(direct.modules, []);
  assert.equal(direct.outputWritten, false);
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(home, { recursive: true, force: true });
});

test('441 wrong-secret checkpoint downgrades instead of trusting landed', async () => {
  const { root, home, opts } = await fixture();
  const otherHome = await fs.mkdtemp(path.join(os.tmpdir(), 'tc441-other-'));
  await writeTaskCheckpoint(root, landedSnapshot(), opts);
  // A different home secret cannot verify this record.
  await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, { prompt: 'other task', sessionId: 's2' }), { home: otherHome });
  const record = await readTaskCheckpoint(root, 's1', { home: otherHome });
  assertDowngraded(record, 'wrong secret');
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(home, { recursive: true, force: true });
  await fs.rm(otherHome, { recursive: true, force: true });
});

test('441 secret dir inside workspace refuses to sign; record still resumes downgraded', async () => {
  const { root, home } = await fixture();
  const result = await writeTaskCheckpointDetailed(root, landedSnapshot(), { home: root });
  assert.equal(result.ok, true);
  assert.equal(result.signed, false, 'never sign with a workspace-readable secret');
  assertDowngraded(await readTaskCheckpoint(root, 's1', { home }), 'workspace-secret refused');
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(home, { recursive: true, force: true });
});

function workspace(files = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tc441-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return root;
}
function evidence(root, objective, objectiveBaseline, progressBaseline, extra = {}) {
  return autopilotEvidence({
    objective, root, objectiveBaseline, progressBaseline,
    summaryFiles: [], summaryChecks: [], answer: 'worked on it', ...extra,
  });
}

test('441 baseline-absent untouched pre-existing file past cap is not progress', () => {
  const root = workspace({ 'old.txt': 'pre-existing content\n' });
  // maxFiles 0 simulates past the 4000 cap: baseline attempted nothing.
  const progress = snapshotWorkspaceEvidence(root, { maxFiles: 0 });
  assert.equal(progress.complete, false);
  assert.equal(progress.has('old.txt'), false);
  const verdict = evidence(root, 'do the thing', new Map(), progress, {
    summaryFiles: [{ path: 'old.txt' }],
  });
  assert.equal(verdict.progressed, false, 'untouched past-cap claim is not progress');
  assert.deepEqual(verdict.changedFiles, []);
  // Skipped-dir claim with a complete scan is also not proof of creation.
  const root2 = workspace({ 'node_modules/pkg/index.js': 'x\n' });
  const progress2 = snapshotWorkspaceEvidence(root2);
  assert.equal(progress2.complete, true);
  assert.equal(evidence(root2, 'do the thing', new Map(), progress2, {
    summaryFiles: [{ path: 'node_modules/pkg/index.js' }],
  }).progressed, false);
});

test('441 newly created summary file counts only with a complete baseline scan', () => {
  const root = workspace({ 'a.txt': 'a\n' });
  const progress = snapshotWorkspaceEvidence(root);
  assert.equal(progress.complete, true);
  writeFileSync(path.join(root, 'new.txt'), 'created this cycle\n');
  const verdict = evidence(root, 'do the thing', new Map(), progress, {
    summaryFiles: [{ path: 'new.txt' }],
  });
  assert.equal(verdict.progressed, true, 'complete scan proves new.txt was created');
  assert.deepEqual(verdict.changedFiles, ['new.txt']);
});

test('441 same-size edit past hash cap progresses via on-demand hash/mtime entry', () => {
  const root = workspace({ 'big.mjs': 'export const x = 1;\n' });
  // maxHashBytes 0 simulates past the 64MB hash budget: size-only entry.
  const progress = snapshotWorkspaceEvidence(root, { maxHashBytes: 0 });
  assert.equal(progress.get('big.mjs').hash, null, 'size-only baseline entry');
  // Untouched: no progress.
  assert.equal(evidence(root, 'do the thing', new Map(), progress, {
    summaryFiles: [{ path: 'big.mjs' }],
  }).progressed, false);
  // Same-size real edit, mtime moved: progress (was a false stall).
  writeFileSync(path.join(root, 'big.mjs'), 'export const x = 2;\n');
  const later = new Date(Date.now() + 60_000);
  utimesSync(path.join(root, 'big.mjs'), later, later);
  const verdict = evidence(root, 'do the thing', new Map(), progress, {
    summaryFiles: [{ path: 'big.mjs' }],
  });
  assert.equal(verdict.progressed, true, 'same-size edit past hash cap counts');
  assert.deepEqual(verdict.changedFiles, ['big.mjs']);
  assert.ok(verdict.current.get('big.mjs').hash, 'claimed file hashed on demand');
});

test('441 objective created file still verifies; answer-only still stalls by design', () => {
  const root = workspace();
  const objective = 'create report.md with findings';
  const baseline = snapshotObjectiveFiles(objective, root);
  // Objective snapshot attempted report.md (absent then): creation counts
  // even with an empty/incomplete progress baseline (#436 kept).
  writeFileSync(path.join(root, 'report.md'), '# Findings\nreal content\n');
  const verdict = evidence(root, objective, baseline, snapshotWorkspaceEvidence(root, { maxFiles: 0 }), {
    summaryFiles: [{ path: 'report.md' }],
  });
  assert.equal(verdict.verified, true);
  assert.equal(verdict.progressed, true);
  // Answer-only cycle: no file/check evidence, no progress.
  const root2 = workspace({ 'a.txt': 'a\n' });
  assert.equal(evidence(root2, 'explain the thing', new Map(), snapshotWorkspaceEvidence(root2)).progressed, false);
});
