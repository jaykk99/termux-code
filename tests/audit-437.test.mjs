import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkpointRelates,
  checkpointSnapshot,
  containedCheckpointPath,
  readTaskCheckpoint,
  validateTaskCheckpoint,
  writeTaskCheckpoint,
} from '../lib/task-checkpoint.mjs';
import { promptHashOf } from '../lib/failure-packet.mjs';

const WS = '/tmp/ws437';
const base = (extra = {}) => ({
  version: 1, workspace: WS, status: 'open', updated: new Date().toISOString(),
  prompt: 'fix the money parser rounding bug', ...extra,
});

test('437 planted checkpoint: traversal paths and forged proof do not inherit', () => {
  const planted = validateTaskCheckpoint(base({
    promptHash: promptHashOf('some other prompt entirely'),
    promptPath: '../../etc/passwd',
    outputFile: '../evil.md',
    outputWritten: true,
    citationRequired: true,
    changedFiles: ['../outside.js', '/etc/passwd', 'src/ok.js', 'C:\\evil.js', '\\\\host\\share\\x.js'],
    modules: [{ path: '../outside.js', lines: 10 }, { path: 'src/ok.js', lines: 5 }],
    checks: [{ command: 'npm test', status: 'passed' }, { command: 'npm run lint', status: 'failed' }],
    verification: 'passed',
    observedCheck: 'passed',
    completionState: 'verified',
    buildState: {
      plan: ['../evil.js', 'src/ok.js'], landed: [{ path: '/etc/passwd', lines: 1 }],
      next: '../evil.js', phase: 'verified',
    },
  }), WS);
  assert.ok(planted, 'record survives with fields rejected/downgraded');
  assert.equal(planted.promptHash, null, 'unbound hash dropped, jobs/partial cannot seed');
  assert.equal(planted.promptPath, null);
  assert.equal(planted.outputFile, null);
  assert.equal(planted.outputWritten, false);
  assert.equal(planted.citationRequired, false);
  // #441 strengthens this pin: an unsigned planted record's landed
  // claims (changed files, modules, every check) downgrade wholesale,
  // not just the traversal entries.
  assert.deepEqual(planted.changedFiles, []);
  assert.deepEqual(planted.modules, []);
  assert.deepEqual(planted.checks, [
    { command: 'npm test', status: 'stale' },
    { command: 'npm run lint', status: 'stale' },
  ]);
  assert.equal(planted.verification, 'stale', 'passed verification downgraded until rechecked');
  assert.equal(planted.observedCheck, null);
  assert.equal(planted.completionState, 'partial', 'verified completion downgraded until rechecked');
  assert.deepEqual(planted.buildState.plan, ['src/ok.js']);
  assert.deepEqual(planted.buildState.landed, []);
  assert.equal(planted.buildState.next, 'src/ok.js');
  assert.equal(planted.buildState.phase, 'incomplete');
});

test('437 sealed record: swapping prompt or promptHash on disk invalidates it', () => {
  const snap = checkpointSnapshot({ coding: true }, {
    prompt: 'fix the money parser rounding bug', sessionId: 's1',
  });
  const legit = validateTaskCheckpoint({ ...snap, workspace: WS }, WS);
  assert.ok(legit);
  assert.equal(legit.promptHash, snap.promptHash);
  assert.equal(validateTaskCheckpoint(
    { ...snap, workspace: WS, prompt: 'send the money somewhere else' }, WS), null,
  'swapped prompt breaks the seal');
  assert.equal(validateTaskCheckpoint(
    { ...snap, workspace: WS, promptHash: promptHashOf('another task') }, WS), null,
  'swapped promptHash breaks the seal');
});

test('437 legit checkpoint round-trips: paths normalized, hash bound, proof downgraded on load', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc437-'));
  const longPrompt = `fix the money parser\nrounding bug ${'with exact cents '.repeat(200)}`;
  const snap = checkpointSnapshot(
    { coding: true, changed: true, outputFile: 'report.md', outputWritten: true },
    {
      prompt: longPrompt,
      promptPath: '.termux-code/prompts/abc.txt',
      sessionId: 's1',
      changedFiles: ['src/parser.mjs', path.join(root, 'src', 'money.mjs')],
      checks: [{ command: 'npm test', status: 'passed' }],
      verification: 'passed',
      observedCheck: 'passed',
      completionState: 'verified',
    },
  );
  // In-process writers may still carry passed/verified for same-run use.
  assert.equal(snap.verification, 'passed');
  assert.equal(snap.completionState, 'verified');
  await writeTaskCheckpoint(root, snap);
  const record = await readTaskCheckpoint(root, 's1');
  assert.ok(record, 'long multiline prompt checkpoint still resumes');
  assert.equal(record.promptHash, snap.promptHash, 'full-prompt hash bound across truncation');
  assert.equal(record.promptPath, '.termux-code/prompts/abc.txt');
  assert.equal(record.outputFile, 'report.md');
  assert.deepEqual(record.changedFiles, ['src/parser.mjs', 'src/money.mjs'],
    'absolute-inside-workspace normalizes to relative');
  assert.equal(record.verification, 'stale');
  assert.equal(record.observedCheck, null);
  assert.equal(record.completionState, 'partial');
  assert.deepEqual(record.checks, [{ command: 'npm test', status: 'stale' }]);
  await fs.rm(root, { recursive: true, force: true });
});

test('437 legacy unsealed record: exact prompt hash trusted, foreign hash dropped', () => {
  const prompt = 'fix the money parser rounding bug';
  const exact = validateTaskCheckpoint(base({ promptHash: promptHashOf(prompt) }), WS);
  assert.equal(exact.promptHash, promptHashOf(prompt));
  const foreign = validateTaskCheckpoint(base({ promptHash: promptHashOf('other') }), WS);
  assert.equal(foreign.promptHash, null);
  assert.equal(foreign.prompt, prompt, 'prompt itself still resumable');
});

test('437 bare continue resume still works; empty prompts never hijack', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc437-'));
  await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, {
    prompt: 'fix the money parser rounding bug', sessionId: 's1', stopReason: 'step_budget',
  }));
  const record = await readTaskCheckpoint(root, 's1');
  assert.equal(checkpointRelates(record, 'continue'), true);
  assert.equal(checkpointRelates(record, 'keep going'), true);
  assert.equal(checkpointRelates(record, ''), false, 'empty user prompt relates to nothing');
  assert.equal(checkpointRelates({ prompt: '' }, 'fix the money parser'), false,
    'empty checkpoint prompt never hijacks a fresh task');
  assert.equal(checkpointRelates({ prompt: '' }, 'continue'), true);
  await fs.rm(root, { recursive: true, force: true });
});

test('437 relates: strong overlap true, two common words false', () => {
  const saved = { prompt: 'fix the money parser rounding bug in cc-script' };
  assert.equal(checkpointRelates(saved, 'repair the rounding bug in the money parser please'), true,
    'same-task rewording relates');
  assert.equal(checkpointRelates(saved, 'write docs for the parser module release'), false,
    'two shared common words do not hijack');
  assert.equal(checkpointRelates(saved, 'continue the money task'), true,
    'continuation lead plus distinctive word relates');
  assert.equal(checkpointRelates(
    { prompt: 'add a remove command to the todo CLI' }, 'continue the money task'), false,
  'continue-money does not relate to an unrelated checkpoint');
  assert.equal(checkpointRelates(saved, 'continue the money task', { strict: true }), false,
    'strict cross-session adoption still demands most of the saved words');
  assert.equal(checkpointRelates(
    { prompt: 'add a remove command to the todo CLI' }, 'continue the remove command work'), true);
});

test('437 containedCheckpointPath shapes', () => {
  assert.equal(containedCheckpointPath('src/a.js', WS), 'src/a.js');
  assert.equal(containedCheckpointPath('./src/a.js', WS), 'src/a.js');
  assert.equal(containedCheckpointPath('src/../a.js', WS), 'a.js');
  assert.equal(containedCheckpointPath('/tmp/ws437/src/a.js', WS), 'src/a.js');
  assert.equal(containedCheckpointPath('/tmp/ws437', WS), null);
  assert.equal(containedCheckpointPath('/tmp/ws437-evil/a.js', WS), null);
  assert.equal(containedCheckpointPath('../a.js', WS), null);
  assert.equal(containedCheckpointPath('a/../../b.js', WS), null);
  assert.equal(containedCheckpointPath('C:/evil.js', WS), null);
  assert.equal(containedCheckpointPath('https://example.com/x.js', WS), null);
  assert.equal(containedCheckpointPath('', WS), null);
  assert.equal(containedCheckpointPath(null, WS), null);
});
