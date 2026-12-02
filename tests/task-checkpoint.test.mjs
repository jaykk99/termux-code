import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CHECKPOINT_DIR,
  CHECKPOINT_LIMIT,
  CHECKPOINT_NAME,
  checkpointPath,
  checkpointRelates,
  checkpointSnapshot,
  clearTaskCheckpoint,
  readTaskCheckpoint,
  recoveryInstruction,
  recoveryNotice,
  validateTaskCheckpoint,
  writeTaskCheckpoint,
} from '../lib/task-checkpoint.mjs';

const tempRoots = [];

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-checkpoint-'));
  tempRoots.push(root);
  return root;
}

after(async () => {
  await Promise.all(tempRoots.map((root) => fs.rm(root, { recursive: true, force: true })));
});

function progress(overrides = {}) {
  return {
    coding: true,
    inspected: true,
    changed: false,
    tested: false,
    blocked: false,
    urls: ['https://example.com/docs'],
    visitedUrls: new Set(),
    ...overrides,
  };
}

test('a stopped turn round-trips its bounded evidence', async () => {
  const root = await workspace();
  const snapshot = checkpointSnapshot(progress(), { prompt: 'Fix the parser', stopReason: 'step_budget' });
  const written = await writeTaskCheckpoint(root, snapshot);
  assert.equal(written, checkpointPath(root));

  const record = await readTaskCheckpoint(root);
  assert.equal(record.status, 'open');
  assert.equal(record.prompt, 'Fix the parser');
  assert.equal(record.stopReason, 'step_budget');
  assert.equal(record.inspected, true);
  assert.equal(record.changed, false);
  assert.deepEqual(record.remainingUrls, ['https://example.com/docs']);
});

test('the record is clamped to bounded text and a few URLs', () => {
  const urls = Array.from({ length: 9 }, (_, i) => 'https://example.com/' + i + '/' + 'x'.repeat(400));
  const snapshot = checkpointSnapshot(progress({ urls, visitedUrls: new Set([urls[0]]) }), {
    prompt: 'word '.repeat(400),
    stopReason: 'x'.repeat(200),
  });
  assert.ok(snapshot.prompt.length <= 240);
  assert.ok(!snapshot.prompt.includes('\n'));
  assert.ok(snapshot.stopReason.length <= 40);
  assert.equal(snapshot.remainingUrls.length, 5);
  assert.ok(snapshot.remainingUrls.every((u) => u.length <= 200));
  assert.ok(!snapshot.remainingUrls.includes(urls[0]));
});

test('an unfinished checkpoint keeps a human notice and a verification warning', async () => {
  const root = await workspace();
  await writeTaskCheckpoint(
    root,
    checkpointSnapshot(progress(), { prompt: 'Ship the login form', stopReason: 'provider_error' }),
  );
  const record = await readTaskCheckpoint(root);
  const note = recoveryInstruction(record);
  assert.match(note, /Recovered task checkpoint/);
  assert.match(note, /provider_error/);
  assert.match(note, /Ship the login form/);
  assert.match(note, /inspected files/);
  assert.match(note, /https:\/\/example\.com\/docs/);
  assert.match(note, /not proof/);
  assert.match(note, /Re-check the workspace/);
  assert.doesNotMatch(note, /completed successfully/i);
  assert.match(recoveryNotice(record), /unfinished task checkpoint \(stopped: provider_error\)/);
});

test('a finished turn clears the checkpoint and a missing file is not an error', async () => {
  const root = await workspace();
  await writeTaskCheckpoint(root, checkpointSnapshot(progress()));
  assert.ok(await readTaskCheckpoint(root));
  assert.equal(await clearTaskCheckpoint(root), true);
  assert.equal(await readTaskCheckpoint(root), null);
  assert.equal(await clearTaskCheckpoint(root), true);
});

test('another workspace record is never reused', async () => {
  const root = await workspace();
  const other = await workspace();
  await writeTaskCheckpoint(root, checkpointSnapshot(progress(), { prompt: 'Project A' }));
  await fs.mkdir(path.join(other, CHECKPOINT_DIR), { recursive: true });
  await fs.copyFile(checkpointPath(root), checkpointPath(other));
  assert.equal(await readTaskCheckpoint(other), null);
  assert.ok(await readTaskCheckpoint(root));
});

test('corrupt, oversized and non-record files read as no checkpoint', async () => {
  const root = await workspace();
  const dir = path.join(root, CHECKPOINT_DIR);
  await fs.mkdir(dir, { recursive: true });

  await fs.writeFile(checkpointPath(root), '{not json', 'utf8');
  assert.equal(await readTaskCheckpoint(root), null);

  await fs.writeFile(checkpointPath(root), JSON.stringify({ version: 99, workspace: path.resolve(root), status: 'open' }), 'utf8');
  assert.equal(await readTaskCheckpoint(root), null);

  await fs.writeFile(checkpointPath(root), 'x'.repeat(CHECKPOINT_LIMIT + 1), 'utf8');
  assert.equal(await readTaskCheckpoint(root), null);

  await fs.writeFile(checkpointPath(root), JSON.stringify({ version: 1, workspace: path.resolve(root), status: 'done' }), 'utf8');
  assert.equal(await readTaskCheckpoint(root), null);
});

test('a symlinked checkpoint file is not followed', async () => {
  const root = await workspace();
  const secret = path.join(root, 'secret.json');
  const payload = JSON.stringify({
    version: 1,
    workspace: path.resolve(root),
    status: 'open',
    prompt: 'from a symlink',
  });
  await fs.writeFile(secret, payload, 'utf8');
  await fs.mkdir(path.join(root, CHECKPOINT_DIR), { recursive: true });
  await fs.symlink(secret, checkpointPath(root));
  assert.equal(await readTaskCheckpoint(root), null);
});

test('a directory in place of the checkpoint file is rejected', async () => {
  const root = await workspace();
  await fs.mkdir(checkpointPath(root), { recursive: true });
  assert.equal(await readTaskCheckpoint(root), null);
});

test('a symlinked .termux-code directory is never written through', async () => {
  const root = await workspace();
  const elsewhere = await workspace();
  await fs.symlink(elsewhere, path.join(root, CHECKPOINT_DIR));
  const written = await writeTaskCheckpoint(root, checkpointSnapshot(progress(), { prompt: 'nope' }));
  assert.equal(written, null);
  await assert.rejects(fs.access(path.join(elsewhere, CHECKPOINT_NAME)));
});

test('oversized records are refused before they reach the disk', async () => {
  const root = await workspace();
  const written = await writeTaskCheckpoint(root, {
    ...checkpointSnapshot(progress()),
    prompt: 'y'.repeat(CHECKPOINT_LIMIT * 2),
  });
  assert.equal(written, null);
  assert.equal(await readTaskCheckpoint(root), null);
});

test('validation drops unknown fields and wrong statuses', () => {
  const workspacePath = path.resolve('/tmp/example-workspace');
  assert.equal(validateTaskCheckpoint(null, workspacePath), null);
  assert.equal(validateTaskCheckpoint([], workspacePath), null);
  assert.equal(validateTaskCheckpoint({ version: 1, workspace: workspacePath, status: 'open' }, workspacePath).status, 'open');
  assert.equal(validateTaskCheckpoint({ version: 1, workspace: workspacePath, status: 'interrupted' }, workspacePath).status, 'interrupted');
  assert.equal(validateTaskCheckpoint({ version: 1, workspace: '/tmp/other', status: 'open' }, workspacePath), null);
  assert.equal(validateTaskCheckpoint({ version: 1, workspace: workspacePath, status: 'open' }, undefined), null);
  const cleaned = validateTaskCheckpoint(
    { version: 1, workspace: workspacePath, status: 'open', coding: 'yes', extra: 'dropped', remainingUrls: ['https://a.test', 5] },
    workspacePath,
  );
  assert.equal(cleaned.coding, false);
  assert.equal('extra' in cleaned, false);
  assert.deepEqual(cleaned.remainingUrls, ['https://a.test']);
});

test('a stopped turn checkpoints, and the next turn resumes then clears it', async () => {
  const { turn } = await import('../bin/termux-code.mjs');
  const root = await workspace();
  const model = { id: 'fake', provider: 'fake' };

  const metrics = {};
  const question = [{ role: 'user', content: 'Ship the login form' }];
  const failed = await turn(model, question, null, root, async () => { throw new Error('network down'); }, {}, { metrics });
  assert.equal(failed, null);
  assert.equal(metrics.stopReason, 'provider_error');

  const saved = await readTaskCheckpoint(root);
  assert.ok(saved, 'an interrupted turn leaves a checkpoint');
  assert.equal(saved.stopReason, 'provider_error');
  assert.match(saved.prompt, /Ship the login form/);

  const resumed = [{ role: 'user', content: 'continue' }];
  const answer = await turn(model, resumed, null, root, async () => ({
    text: 'Done.',
    toolCalls: [],
    assistantMessage: { role: 'assistant', content: 'Done.' },
  }), {}, { metrics: {} });

  assert.equal(answer, 'Done.');
  assert.ok(resumed.some((m) => String(m.content).startsWith('[Recovered task checkpoint]')));
  // The note is context, inserted before the request: the turn still reads
  // "continue" as the user's prompt.
  const noteAt = resumed.findIndex((m) => String(m.content).startsWith('[Recovered task checkpoint]'));
  const promptAt = resumed.findIndex((m) => m.role === 'user' && m.content === 'continue');
  assert.ok(noteAt >= 0 && noteAt < promptAt, 'the note precedes the request it belongs to');
  assert.equal(await readTaskCheckpoint(root), null, 'a concluded turn clears the checkpoint');
});

test('a concluded turn clears the checkpoint when the caller passes no metrics', async () => {
  const { turn } = await import('../bin/termux-code.mjs');
  const root = await workspace();
  const model = { id: 'fake', provider: 'fake' };
  await writeTaskCheckpoint(
    root,
    checkpointSnapshot(progress(), { prompt: 'Ship the login form', stopReason: 'step_budget' }),
  );

  // The interactive REPL and sub-agents hand in an options object with no
  // metrics key, so the turn has to attach one before turn() can read the
  // stop reason back and clear the record.
  const messages = [{ role: 'user', content: 'continue' }];
  const answer = await turn(model, messages, null, root, async () => ({
    text: 'Done.',
    toolCalls: [],
    assistantMessage: { role: 'assistant', content: 'Done.' },
  }), {}, {});

  assert.equal(answer, 'Done.');
  assert.equal(await readTaskCheckpoint(root), null, 'a concluded REPL turn clears the checkpoint');
});

test('checkpointRelates: a continuation sharing two content words resumes', () => {
  const rec = (prompt) => ({ prompt });
  assert.equal(checkpointRelates(rec('Add a remove command to the todo CLI'), 'continue the remove command work'), true);
});

test('checkpointRelates: an unrelated fresh task does not resume the old one', () => {
  // Regression (round 3): a resume question and an autopilot run were both
  // hijacked by a stale "add a remove command" checkpoint in the same
  // workspace, because every turn injected the note unconditionally.
  const rec = (prompt) => ({ prompt });
  assert.equal(checkpointRelates(rec('Add a remove command to the todo CLI'), 'What did you fix in store.mjs in our earlier session?'), false);
  assert.equal(checkpointRelates(rec('Add a remove command to the todo CLI'), 'Create a SUMMARY.md file with a one-line description of this project'), false);
});

test('checkpointRelates: one shared word is not enough', () => {
  const rec = (prompt) => ({ prompt });
  assert.equal(checkpointRelates(rec('Add a remove command to the todo CLI'), 'Check the todo list'), false);
});

test('checkpointRelates: a bare continue resumes, as do empty prompts', () => {
  const rec = (prompt) => ({ prompt });
  assert.equal(checkpointRelates(rec('Ship the login form'), 'continue'), true);
  assert.equal(checkpointRelates(rec('Ship the login form'), 'please resume'), true);
  assert.equal(checkpointRelates(rec(''), 'anything new'), true);
  assert.equal(checkpointRelates(rec('Add a remove command'), ''), true);
  assert.equal(checkpointRelates(null, 'anything'), false);
});

test('checkpointRelates: a retry is a continuation, not a new task', () => {
  // A retry must still resume: turn() clears a checkpoint the new turn
  // does not relate to, so "try again" after a provider failure must
  // relate, or the retry would delete the thread it needs.
  const rec = (prompt) => ({ prompt });
  assert.equal(checkpointRelates(rec('Add a remove command to the todo CLI'), 'try again'), true);
  assert.equal(checkpointRelates(rec('Add a remove command to the todo CLI'), 'retry that'), true);
  assert.equal(checkpointRelates(rec('Ship the login form'), 'once more'), true);
});

test('checkpointSnapshot carries the session id; validate keeps it', async () => {
  // Checkpoints are per-session, not just per-workspace: a record from
  // session A must never resume in session B.
  const root = await workspace();
  const record = checkpointSnapshot({ coding: true }, { prompt: 'fix the login test', stopReason: 'step_budget', sessionId: 'sess-A' });
  assert.equal(record.sessionId, 'sess-A');
  assert.equal(checkpointSnapshot({ coding: true }, { prompt: 'x' }).sessionId, null, 'no session means a null scope, not a missing field');
  await writeTaskCheckpoint(root, record);
  const back = await readTaskCheckpoint(root);
  assert.equal(back.sessionId, 'sess-A');
  assert.equal(back.prompt, 'fix the login test');
});
