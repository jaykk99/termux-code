/**
 * Quiet startup (2026-12-21): a fresh launch must never queue "continue",
 * restore old queue items or print an automatic-resume line. It only says
 * once that an unfinished task is available. Hot re-exec keeps the live
 * mid-task resume and follow-ups.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MessageQueue, archiveQueue, loadQueue, saveQueue, QUEUE_FILE } from '../lib/message-queue.mjs';
import { prepareQuietStartup } from '../lib/startup.mjs';
import {
  checkpointSnapshot, listOpenCheckpoints, recoveryInstruction, writeTaskCheckpoint,
} from '../lib/task-checkpoint.mjs';
import { createTaskProgress } from '../lib/task-progress.mjs';
import { turn } from '../bin/termux-code.mjs';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'tc-quiet-start-'));

describe('quiet startup', () => {
  it('keeps phone pairing out of the default entry point and inside explicit doctor paths', async () => {
    const entry = await readFile(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
    const calls = [...entry.matchAll(/await autoSetupPhone\(/g)];
    assert.equal(calls.length, 2);
    assert.match(entry, /if \(args\.doctor\) \{\s*await autoSetupPhone\(/);
    assert.match(entry, /if \(input === '\/doctor'\) \{\s*[^\n]+\n\s*await autoSetupPhone\(/);
  });

  it('open checkpoint + saved queue -> follow-up restored once, continue skipped, notice shown, sidecar archived', async () => {
    const root = await temp();
    try {
      await writeTaskCheckpoint(root, checkpointSnapshot(
        createTaskProgress('fix the broken build'),
        { prompt: 'fix the broken build', stopReason: 'provider_error', sessionId: 'sess-old' },
      ));
      const saved = new MessageQueue();
      saved.push('continue');
      saved.push('old follow-up that must not come back');
      assert.equal(await saveQueue(root, saved, { sessionId: 'sess-old' }), true);

      const queue = new MessageQueue();
      const result = await prepareQuietStartup({ root, queue });
      assert.equal(queue.size, 1, 'queued follow-up is restored on the next launch');
      assert.deepEqual(queue.list(), ['old follow-up that must not come back']);
      assert.equal(result.restoredItems, 1);
      assert.match(result.notice, /^Unfinished task available/);
      assert.match(result.notice, /\/resume picks it up/);
      assert.doesNotMatch(result.notice, /resuming it automatically/i);
      assert.equal(result.archivedQueue, true);
      assert.equal(await loadQueue(root), null, 'queue sidecar is gone after restoring');
      const archived = JSON.parse(await readFile(path.join(root, `${QUEUE_FILE}.archived`), 'utf8'));
      assert.deepEqual(archived.items, ['continue', 'old follow-up that must not come back']);
      await assert.rejects(stat(path.join(root, QUEUE_FILE)));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a continue-only stale queue is still archived and queues nothing', async () => {
    const root = await temp();
    try {
      const saved = new MessageQueue();
      saved.push('continue');
      await saveQueue(root, saved);
      const queue = new MessageQueue();
      const result = await prepareQuietStartup({ root, queue });
      assert.equal(queue.size, 0);
      assert.equal(result.restoredItems, 0);
      assert.equal(result.notice, null);
      assert.equal(result.archivedQueue, true);
      assert.equal(await loadQueue(root), null);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('hot re-exec keeps its mid-task resume and restores live follow-ups', async () => {
    const root = await temp();
    try {
      const saved = new MessageQueue();
      saved.push('continue');
      saved.push('follow-up from the hot switch');
      await saveQueue(root, saved);
      const queue = new MessageQueue();
      const result = await prepareQuietStartup({ root, queue, hotResume: true });
      assert.deepEqual(queue.list(), ['follow-up from the hot switch']);
      assert.equal(result.restoredItems, 1);
      assert.equal(result.notice, null, 'no fresh-start notice mid-task');
      assert.equal(await loadQueue(root) !== null, true, 'hot start does not archive');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('explicit continue still resumes an open checkpoint', async () => {
    const root = await temp();
    try {
      await writeTaskCheckpoint(root, checkpointSnapshot(
        createTaskProgress('fix the broken build'),
        { prompt: 'fix the broken build', stopReason: 'provider_error', sessionId: 'sess-old' },
      ));
      const open = await listOpenCheckpoints(root);
      assert.equal(open.length, 1);
      assert.equal(open[0].status, 'open');
      assert.match(recoveryInstruction(open[0]), /\[Recovered task checkpoint\]/);
      // Normal start leaves the queue empty; only the owner's explicit
      // 'continue' is sent, and turn() recovers the checkpoint for it.
      const queue = new MessageQueue();
      await prepareQuietStartup({ root, queue });
      assert.equal(queue.size, 0);
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'continue' },
      ];
      let seen = '';
      const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
      await turn(fakeModel, messages, null, root, async () => {
        seen = JSON.stringify(messages);
        return { text: 'Resumed and finished.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Resumed and finished.' } };
      }, {}, { maxSteps: 1, autoContinue: false, verify: { enabled: false }, metrics: {} });
      assert.match(seen, /\[Recovered task checkpoint\]/);
      assert.match(seen, /fix the broken build/);
      assert.doesNotMatch(seen, /resuming it automatically/i);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('archiveQueue handles missing files and replaces an older archive', async () => {
    const root = await temp();
    try {
      assert.deepEqual(await archiveQueue(root), { archived: false, archivedPath: null });
      await writeFile(path.join(root, 'x.txt'), 'x');
      const q1 = new MessageQueue();
      q1.push('first');
      await saveQueue(root, q1);
      assert.equal((await archiveQueue(root)).archived, true);
      const q2 = new MessageQueue();
      q2.push('second');
      await saveQueue(root, q2);
      assert.equal((await archiveQueue(root)).archived, true);
      const archived = JSON.parse(await readFile(path.join(root, `${QUEUE_FILE}.archived`), 'utf8'));
      assert.deepEqual(archived.items, ['second']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
