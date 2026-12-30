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
  isContinuationRequest,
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
  assert.equal((await fs.stat(written)).mode & 0o077, 0);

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
  assert.ok(snapshot.prompt.length <= 2000);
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

test('named sessions write and clear independently', async () => {
  const root = await workspace();
  const sessions = [
    { sessionId: 'session-a', prompt: 'Fix the parser' },
    { sessionId: 'session-b', prompt: 'Update the public API' },
  ];
  const written = await Promise.all(sessions.map((session) =>
    writeTaskCheckpoint(root, checkpointSnapshot(progress(), session))));
  assert.notEqual(written[0], written[1]);
  assert.equal((await readTaskCheckpoint(root, sessions[0].sessionId))?.prompt, sessions[0].prompt);
  assert.equal((await readTaskCheckpoint(root, sessions[1].sessionId))?.prompt, sessions[1].prompt);
  assert.equal(await readTaskCheckpoint(root), null);
  assert.equal(await clearTaskCheckpoint(root, sessions[0].sessionId), true);
  assert.equal(await readTaskCheckpoint(root, sessions[0].sessionId), null);
  assert.equal((await readTaskCheckpoint(root, sessions[1].sessionId))?.prompt, sessions[1].prompt);
});

test('only the original session can read or clear a legacy workspace checkpoint', async () => {
  const root = await workspace();
  const sessionId = 'legacy-session';
  const dir = path.join(root, CHECKPOINT_DIR);
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, CHECKPOINT_NAME), JSON.stringify({
    ...checkpointSnapshot(progress(), { sessionId, prompt: 'Fix the parser' }),
    workspace: root,
  }));

  assert.equal(await readTaskCheckpoint(root), null);
  assert.equal(await readTaskCheckpoint(root, 'other-session'), null);
  assert.equal(await clearTaskCheckpoint(root), true);
  assert.equal(await clearTaskCheckpoint(root, 'other-session'), true);
  assert.equal((await readTaskCheckpoint(root, sessionId))?.prompt, 'Fix the parser');

  await writeTaskCheckpoint(root, checkpointSnapshot(progress(), { sessionId, prompt: 'Add parser tests' }));
  assert.equal((await readTaskCheckpoint(root, sessionId))?.prompt, 'Add parser tests');
  assert.equal(await clearTaskCheckpoint(root, sessionId), true);
  assert.equal(await readTaskCheckpoint(root, sessionId), null);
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
  await assert.rejects(fs.access(path.join(elsewhere, path.basename(checkpointPath(root)))));
});

test('oversized records shrink to fit instead of vanishing', async () => {
  // Slice E: dropping the whole checkpoint on the biggest tasks lost
  // resume exactly when it mattered. The record is trimmed to the
  // limit and stays readable; the oversize prompt is cut, not kept.
  const root = await workspace();
  const written = await writeTaskCheckpoint(root, {
    ...checkpointSnapshot(progress()),
    prompt: 'y'.repeat(CHECKPOINT_LIMIT * 2),
  });
  assert.ok(written);
  const back = await readTaskCheckpoint(root);
  assert.ok(back);
  assert.ok(back.prompt.length <= 240);
  assert.ok(back.promptPath, 'oversize checkpoint keeps a staged prompt path');
  const full = await fs.readFile(path.join(root, back.promptPath), 'utf8');
  assert.equal(full.length, CHECKPOINT_LIMIT * 2, 'full prompt is preserved on disk');
  const withPath = checkpointSnapshot(progress(), { prompt: 'task', promptPath: '.termux-code/prompts/staged.txt' });
  assert.equal(withPath.promptPath, '.termux-code/prompts/staged.txt');
});

test('validation drops unknown fields and wrong statuses', () => {
  const workspacePath = path.resolve('/tmp/example-workspace');
  assert.equal(validateTaskCheckpoint(null, workspacePath), null);
  assert.equal(validateTaskCheckpoint([], workspacePath), null);
  assert.equal(validateTaskCheckpoint({ version: 1, workspace: workspacePath, status: 'open', updated: new Date().toISOString() }, workspacePath).status, 'open');
  assert.equal(validateTaskCheckpoint({ version: 1, workspace: workspacePath, status: 'interrupted', updated: new Date().toISOString() }, workspacePath).status, 'interrupted');
  assert.equal(validateTaskCheckpoint({ version: 1, workspace: '/tmp/other', status: 'open' }, workspacePath), null);
  assert.equal(validateTaskCheckpoint({ version: 1, workspace: workspacePath, status: 'open', updated: new Date().toISOString() }, undefined), null);
  const cleaned = validateTaskCheckpoint(
    { version: 1, workspace: workspacePath, status: 'open', updated: new Date().toISOString(), coding: 'yes', extra: 'dropped', remainingUrls: ['https://a.test', 5] },
    workspacePath,
  );
  assert.equal(cleaned.coding, false);
  assert.equal('extra' in cleaned, false);
  assert.deepEqual(cleaned.remainingUrls, ['https://a.test']);
});

test('a stopped read-only turn can resume and clear its checkpoint', async () => {
  const { turn } = await import('../bin/termux-code.mjs');
  const root = await workspace();
  const model = { id: 'fake', provider: 'fake' };

  const metrics = {};
  const question = [{ role: 'user', content: 'Summarize the login flow' }];
  const failed = await turn(model, question, null, root, async () => { throw new Error('network down'); }, {}, { metrics });
  assert.equal(failed, null);
  assert.equal(metrics.stopReason, 'provider_error');

  const saved = await readTaskCheckpoint(root);
  assert.ok(saved, 'an interrupted turn leaves a checkpoint');
  assert.equal(saved.stopReason, 'provider_error');
  assert.match(saved.prompt, /Summarize the login flow/);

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
    checkpointSnapshot(progress({ coding: false }), { prompt: 'Summarize the login flow', stopReason: 'step_budget' }),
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

test('coding resume keeps the real task during repeated drops and rejects an unsupported Done', async () => {
  const { turn } = await import('../bin/termux-code.mjs');
  const root = await workspace();
  const model = { id: 'fake', provider: 'fake' };
  const sessionId = 'recover-coding';
  const request = 'Fix the arithmetic module';
  const messages = [{ role: 'user', content: request }];
  let calls = 0;
  const partial = await turn(model, messages, null, root, async () => {
    if (calls++) throw new Error('connection dropped after writing');
    return {
      text: '', assistantMessage: { role: 'assistant', content: '' },
      toolCalls: [{ name: 'write_file', args: { path: 'math.mjs', content: 'export const add = (a, b) => a - b;' } }],
    };
  }, {}, {
    sessionId,
    toolRunner: async (_name, args) => {
      await fs.writeFile(path.join(root, args.path), args.content);
      return 'Wrote ' + args.path;
    },
  });
  assert.equal(partial, null);
  assert.equal((await readTaskCheckpoint(root, sessionId)).changed, true);

  messages.push({ role: 'user', content: 'continue' });
  await turn(model, messages, null, root, async () => { throw new Error('connection still down'); }, {}, { sessionId });
  assert.equal((await readTaskCheckpoint(root, sessionId)).prompt, request);
  assert.equal((await readTaskCheckpoint(root, sessionId)).sessionId, sessionId);

  messages.push({ role: 'user', content: 'continue' });
  const metrics = {};
  const falseDone = await turn(model, messages, null, root, async () => ({
    text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' },
  }), {}, { sessionId, metrics });
  assert.equal(falseDone, null);
  assert.equal(metrics.stopReason, 'resume_unverified');
  assert.match(messages.at(-1).content, /still open/);
  assert.equal((await readTaskCheckpoint(root, sessionId)).prompt, request);

  // Reuse the actual REPL conversation array again. The mock provider must see
  // the recovered task, then finishes the same file and a real local check runs.
  const thisRequest = { role: 'user', content: 'continue' };
  messages.push(thisRequest);
  await fs.writeFile(path.join(root, 'math.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from './math.mjs';",
    "test('adds numbers', () => assert.equal(add(2, 3), 5));",
  ].join('\n'));
  let resumedCalls = 0;
  const done = await turn(model, messages, null, root, async () => {
    const note = messages[messages.indexOf(thisRequest) - 1]?.content;
    assert.match(note, /Request at that point: Fix the arithmetic module/);
    assert.match(note, /made changes/);
    if (resumedCalls++) return { text: 'Fixed.', assistantMessage: { role: 'assistant', content: 'Fixed.' }, toolCalls: [] };
    return {
      text: '', assistantMessage: { role: 'assistant', content: '' },
      toolCalls: [{ name: 'write_file', args: { path: 'math.mjs', content: 'export const add = (a, b) => a + b;' } }],
    };
  }, {}, {
    sessionId, metrics, verify: { enabled: true, approved: true, command: 'node --test' },
    toolRunner: async (_name, args) => {
      assert.match(await fs.readFile(path.join(root, args.path), 'utf8'), /a - b/);
      await fs.writeFile(path.join(root, args.path), args.content);
      return 'Wrote ' + args.path;
    },
  });
  assert.equal(done, 'Fixed.');
  assert.equal(metrics.verification, 'passed');
  assert.equal(await readTaskCheckpoint(root, sessionId), null);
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

test('checkpointRelates: a bare continue resumes; empty prompts do not', () => {
  const rec = (prompt) => ({ prompt });
  assert.equal(checkpointRelates(rec('Ship the login form'), 'continue'), true);
  assert.equal(checkpointRelates(rec('Ship the login form'), 'please resume'), true);
  assert.equal(checkpointRelates(rec(''), 'anything new'), false);
  assert.equal(checkpointRelates(rec('Add a remove command'), ''), false, 'empty user prompt relates to nothing (audit #437)');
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

test('checkpointRelates: retry words inside a different request do not resume old work', () => {
  const record = { prompt: 'Add a remove command to the todo CLI' };
  for (const unrelated of [
    'Explain the retry logic in fetch.mjs.',
    'What time is it again?',
    'Finish the invoice export.',
    'Resume music playback.',
    'Retry the failed image upload.',
  ]) assert.equal(checkpointRelates(record, unrelated), false, unrelated);
  for (const resume of [
    'Please keep going.',
    'Can you pick up where you left off?',
    'Continue the previous task, please.',
    'Continue on our last chat.',
    'retry that',
    'Try again!',
    'Finish it',
  ]) assert.equal(checkpointRelates(record, resume), true, resume);
});

test('checkpointSnapshot carries the session id; validate keeps it', async () => {
  // Checkpoints are per-session, not just per-workspace: a record from
  // session A must never resume in session B.
  const root = await workspace();
  const record = checkpointSnapshot({ coding: true }, { prompt: 'fix the login test', stopReason: 'step_budget', sessionId: 'sess-A' });
  assert.equal(record.sessionId, 'sess-A');
  assert.equal(checkpointSnapshot({ coding: true }, { prompt: 'x' }).sessionId, null, 'no session means a null scope, not a missing field');
  await writeTaskCheckpoint(root, record);
  const back = await readTaskCheckpoint(root, 'sess-A');
  assert.equal(back.sessionId, 'sess-A');
  assert.equal(back.prompt, 'fix the login test');
});

// --- Output-artifact gate: outputFile round-trips through the checkpoint ---

test('checkpoint round-trips outputFile and recovery names the unwritten file', async () => {
  const root = await workspace();
  const snapshot = checkpointSnapshot(
    progress({ outputFile: 'research.md', outputWritten: false }),
    { prompt: 'Research the Node.js event loop. Save it as research.md', stopReason: 'step_budget' },
  );
  assert.equal(snapshot.outputFile, 'research.md');
  assert.equal(snapshot.outputWritten, false);
  await writeTaskCheckpoint(root, snapshot);
  const record = await readTaskCheckpoint(root);
  assert.equal(record.outputFile, 'research.md');
  assert.equal(record.outputWritten, false);
  const note = recoveryInstruction(record);
  assert.match(note, /research\.md is still unwritten/);
  assert.match(note, /call write_file for it/);
});

test('recovery does not name the output file once it was written', async () => {
  const root = await workspace();
  await writeTaskCheckpoint(
    root,
    checkpointSnapshot(progress({ outputFile: 'research.md', outputWritten: true }), {
      prompt: 'Research the Node.js event loop. Save it as research.md',
      stopReason: 'provider_error',
    }),
  );
  const record = await readTaskCheckpoint(root);
  assert.equal(record.outputFile, 'research.md');
  assert.equal(record.outputWritten, true);
  assert.doesNotMatch(recoveryInstruction(record), /still unwritten/);
});

test('a checkpoint without an output file has a null one and no unwritten line', () => {
  const snapshot = checkpointSnapshot(progress(), { prompt: 'Fix the parser', stopReason: 'step_budget' });
  assert.equal(snapshot.outputFile, null);
  assert.equal(snapshot.outputWritten, false);
  const cleaned = validateTaskCheckpoint(
    { version: 1, workspace: path.resolve('/tmp/example-workspace'), status: 'open', updated: new Date().toISOString() },
    path.resolve('/tmp/example-workspace'),
  );
  assert.equal(cleaned.outputFile, null);
  assert.equal(cleaned.outputWritten, false);
  assert.doesNotMatch(recoveryInstruction(cleaned), /still unwritten/);
});

test('outputFile survives validate and stays inside the 8 KiB cap', () => {
  const cleaned = validateTaskCheckpoint(
    {
      version: 1,
      workspace: path.resolve('/tmp/example-workspace'),
      status: 'open',
      updated: new Date().toISOString(),
      outputFile: 'docs/guide.md',
      outputWritten: false,
    },
    path.resolve('/tmp/example-workspace'),
  );
  assert.equal(cleaned.outputFile, 'docs/guide.md');
  assert.equal(cleaned.outputWritten, false);
  const snapshot = checkpointSnapshot(progress({ outputFile: 'x'.repeat(500) + '.md' }));
  assert.ok(snapshot.outputFile.length <= 200);
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) < CHECKPOINT_LIMIT);
});

test('isContinuationRequest: bare and led continuations, not fresh tasks', () => {
  for (const text of ['continue', 'please resume', 'try again', 'continue the remove command work', 'can you keep going with the parser fix']) {
    assert.equal(isContinuationRequest(text), true, text);
  }
  for (const text of ['', 'Fix the parser', 'Explain the retry logic in fetch.mjs.', 'What time is it again?']) {
    assert.equal(isContinuationRequest(text), false, text);
  }
});

test('a "continue" resume inherits the output-file gate and keeps it in the checkpoint', async () => {
  const { turn } = await import('../bin/termux-code.mjs');
  const root = await workspace();
  const model = { id: 'fake', provider: 'fake' };
  await writeTaskCheckpoint(root, checkpointSnapshot(
    progress({ outputFile: 'poem.txt', outputWritten: false, urls: [] }),
    { prompt: 'Write a haiku about rain into poem.txt', stopReason: 'provider_error' },
  ));

  // Regression: only citation research restored the stored request, so
  // this resume classified from "continue", ended resume_unverified
  // after one prose reply, and re-saved the checkpoint with
  // outputFile null, losing the deliverable for every later resume.
  const metrics = {};
  const messages = [{ role: 'user', content: 'continue' }];
  let calls = 0;
  const answer = await turn(model, messages, null, root, async () => {
    calls += 1;
    return { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } };
  }, {}, { metrics });

  assert.equal(answer, null);
  assert.ok(calls > 1, 'the artifact gate asks for the save instead of ending on prose');
  assert.equal(metrics.stopReason, 'output_file_unwritten');
  assert.ok(messages.some((m) => String(m.content).includes('save poem.txt')));
  const saved = await readTaskCheckpoint(root);
  assert.equal(saved.outputFile, 'poem.txt', 'the re-saved checkpoint keeps the deliverable');
  assert.equal(saved.citationRequired, false);
});

test('a "continue" resume that writes the recorded file keeps it recorded', async () => {
  const { turn } = await import('../bin/termux-code.mjs');
  const root = await workspace();
  const model = { id: 'fake', provider: 'fake' };
  await writeTaskCheckpoint(root, checkpointSnapshot(
    progress({ outputFile: 'poem.txt', outputWritten: false, urls: [] }),
    { prompt: 'Write a haiku about rain into poem.txt', stopReason: 'provider_error' },
  ));

  const metrics = {};
  const messages = [{ role: 'user', content: 'continue' }];
  let calls = 0;
  const answer = await turn(model, messages, null, root, async () => {
    calls += 1;
    if (calls === 1) {
      return {
        text: '', assistantMessage: { role: 'assistant', content: '' },
        toolCalls: [{ name: 'write_file', args: { path: 'poem.txt', content: 'rain on the roof\nsoftly, then gone\nmorning light\n' } }],
      };
    }
    return { text: 'Saved poem.txt.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Saved poem.txt.' } };
  }, {}, {
    metrics,
    toolRunner: async (_name, args) => {
      await fs.writeFile(path.join(root, args.path), args.content);
      return 'Wrote ' + args.path;
    },
  });

  assert.equal(await fs.readFile(path.join(root, 'poem.txt'), 'utf8'), 'rain on the roof\nsoftly, then gone\nmorning light\n');
  // Resumed coding still concludes only on a passing check, so this
  // ends unverified; the deliverable and its written state survive in
  // the record either way.
  assert.equal(answer, null);
  assert.equal(metrics.stopReason, 'resume_unverified');
  const saved = await readTaskCheckpoint(root);
  assert.equal(saved.outputFile, 'poem.txt');
  assert.equal(saved.outputWritten, true);
});

test('exact resume state round-trips: files, checks, parked routes, unverified', async () => {
  const root = await workspace();
  const snapshot = checkpointSnapshot(progress({ changed: true, tested: true }), {
    prompt: 'fix st.py', stopReason: 'provider_error',
    changedFiles: ['st.py', 'config.py', 'st.py'],
    checks: [{ command: 'python3 st.py', status: 'passed' }, { command: 'npm test', status: 'stale' }, { command: 'x', status: 'bogus' }],
    verification: 'stale', observedCheck: 'passed',
    parkedRoutes: ['horde', 'venice-guest'],
    unverified: { check: 'npm test', reason: 'check pending after later edits', nextStep: 'rerun npm test' },
    modules: [{ path: 'st.py', lines: 42 }],
    toolResults: 7,
  });
  await writeTaskCheckpoint(root, snapshot);
  const record = await readTaskCheckpoint(root);
  assert.deepEqual(record.changedFiles, ['st.py', 'config.py']);
  assert.deepEqual(record.checks, [
    { command: 'python3 st.py', status: 'stale' }, // passed downgrades on load (audit #437)
    { command: 'npm test', status: 'stale' },
    { command: 'x', status: 'not_run' },
  ]);
  assert.equal(record.verification, 'stale');
  assert.deepEqual(record.parkedRoutes, ['horde', 'venice-guest']);
  assert.deepEqual(record.unverified, snapshot.unverified);
  assert.deepEqual(record.modules, [{ path: 'st.py', lines: 42 }], 'big-build modules union with exact resume state');
  assert.equal(record.toolResults, 7);
  const note = recoveryInstruction(record);
  assert.match(note, /Modules already landed before the interruption \(42 lines total\): st\.py \(42 lines\)/);
  assert.match(note, /Files changed before the stop: st\.py, config\.py/);
  assert.match(note, /npm test \(check pending, rerun it before finishing\)/);
  assert.match(note, /Exact unverified state: check npm test/);
  assert.match(note, /Routes parked when it stopped.*horde, venice-guest/);
});

test('checkpoint carries partial output tail and queued Horde job ids', async () => {
  const root = await workspace();
  const snap = checkpointSnapshot({}, {
    prompt: 'write the story', stopReason: 'queue_timeout',
    hordeJobs: [
      { jobId: 'job-123', provider: 'horde', modelId: 'heretic-31B', status: 'queued' },
      { jobId: 'job-123', provider: 'horde', modelId: 'dupe' },
      { jobId: '', provider: 'horde' },
    ],
    partial: { text: 'Chapter one. ' + 'word '.repeat(1200), target: 'story.md' },
  });
  await writeTaskCheckpoint(root, snap);
  const record = await readTaskCheckpoint(root);
  assert.equal(record.hordeJobs.length, 1);
  assert.equal(record.hordeJobs[0].jobId, 'job-123');
  assert.ok(record.partial.text.length <= 4000);
  assert.equal(record.partial.truncated, true);
  const note = recoveryInstruction(record);
  assert.match(note, /job-123/);
  assert.match(note, /Partial output saved/);
  // Partial tool-call JSON is never checkpointed as prose.
  assert.equal(checkpointSnapshot({}, { partial: '{"tool":"write_file","arguments":{}} padding padding' }).partial, null);
});
