import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  writeCrashJournal, readCrashJournal, clearCrashJournal, crashNoticeLine,
  signalExitCode, plainCloseReason, shouldSupervisorRestart, hotChildCrashedFast,
  createCrashBrake,
} from '../lib/session-guard.mjs';
import {
  checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint, listOpenCheckpoints,
  isSameTaskPrompt, promptSimilarity, checkpointRelates, checkpointPath,
} from '../lib/task-checkpoint.mjs';
import { MessageQueue, saveQueue, loadQueue } from '../lib/message-queue.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-guard-'));

test('crash journal round-trips and names the cause plainly', async () => {
  const home = await tmp();
  writeCrashJournal({ kind: 'SIGHUP', workspace: '/work', sessionId: 's1', homeDir: home });
  const record = readCrashJournal({ homeDir: home });
  assert.equal(record.kind, 'SIGHUP');
  assert.match(record.reason, /Termux session closed/);
  assert.match(crashNoticeLine(record, { resuming: true }), /picking the task back up automatically/);
  clearCrashJournal({ homeDir: home });
  assert.equal(readCrashJournal({ homeDir: home }), null);
});

test('signal exit codes are conventional', () => {
  assert.equal(signalExitCode('SIGHUP'), 129);
  assert.equal(signalExitCode('SIGTERM'), 143);
  assert.equal(signalExitCode('SIGINT'), 130);
  assert.match(plainCloseReason('hot_update_crash'), /updated build did not start/);
});

test('supervisor restarts only crash exits, bounded', () => {
  assert.equal(shouldSupervisorRestart({ status: 129, restarts: 0 }), true);
  assert.equal(shouldSupervisorRestart({ status: 137, restarts: 2 }), true);
  assert.equal(shouldSupervisorRestart({ status: 137, restarts: 3 }), false);
  assert.equal(shouldSupervisorRestart({ status: 0, restarts: 0 }), false);
  assert.equal(shouldSupervisorRestart({ status: 1, restarts: 0 }), false);
  assert.equal(shouldSupervisorRestart({ signal: 'SIGKILL', restarts: 0 }), true);
});

test('hot child fast crash detection', () => {
  assert.equal(hotChildCrashedFast({ status: 1, elapsedMs: 500 }), true);
  assert.equal(hotChildCrashedFast({ status: 1, elapsedMs: 60_000 }), false);
  assert.equal(hotChildCrashedFast({ status: 0, elapsedMs: 500 }), false);
  assert.equal(hotChildCrashedFast({ status: 130, elapsedMs: 500 }), false);
});

test('crash brake trips on a burst', () => {
  let t = 0;
  const brake = createCrashBrake({ limit: 3, windowMs: 1000, now: () => t });
  assert.equal(brake.note().tripped, false);
  t = 100; assert.equal(brake.note().tripped, false);
  t = 200; assert.equal(brake.note().tripped, true);
});

test('corrupt checkpoint falls back to previous good .bak', async () => {
  const root = await tmp();
  const progress = { coding: true, changed: true };
  await writeTaskCheckpoint(root, checkpointSnapshot(progress, {
    prompt: 'build the inventory CLI with add list remove commands', sessionId: 'sess1',
    plan: [{ text: 'add command', done: true }, { text: 'list command', done: false }],
  }));
  await writeTaskCheckpoint(root, checkpointSnapshot(progress, {
    prompt: 'build the inventory CLI with add list remove commands', sessionId: 'sess1',
    plan: [{ text: 'add command', done: true }, { text: 'list command', done: true }],
  }));
  const file = checkpointPath(root, 'sess1');
  await writeFile(file, '{"torn":', 'utf8');
  const recovered = await readTaskCheckpoint(root, 'sess1');
  assert.ok(recovered, 'backup record recovered');
  assert.equal(recovered.plan.filter((s) => s.done).length, 1);
});

test('listOpenCheckpoints finds orphaned session task for relaunch', async () => {
  const root = await tmp();
  await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, {
    prompt: 'finish the whole multi part task', sessionId: 'killed-session',
    plan: [{ text: 'part one', done: true }, { text: 'part two', done: false }],
  }));
  const open = await listOpenCheckpoints(root);
  assert.equal(open.length, 1);
  assert.equal(open[0].sessionId, 'killed-session');
});

test('same prompt resent 18 times dedupes to existing task', async () => {
  const prompt = 'Build the inventory CLI: add, list, remove and search commands, with tests for each command and a README';
  for (let i = 0; i < 18; i += 1) {
    assert.equal(isSameTaskPrompt(prompt, prompt), true, `resend ${i + 1}`);
  }
  assert.equal(isSameTaskPrompt(prompt, 'Build the inventory CLI with add list remove search commands plus tests and README please'), true);
  assert.equal(isSameTaskPrompt(prompt, 'What is the weather in Winnipeg tomorrow'), false);
  assert.ok(promptSimilarity(prompt, prompt) > 0.9);
  const record = { prompt, plan: [] };
  assert.equal(checkpointRelates(record, prompt), true);
});

test('queue persists and restores follow-ups', async () => {
  const root = await tmp();
  const queue = new MessageQueue();
  queue.push('also add export');
  queue.push('then run the full tests');
  await saveQueue(root, queue, { sessionId: 's1' });
  const loaded = await loadQueue(root);
  assert.deepEqual(loaded.items, ['also add export', 'then run the full tests']);
});

test('budget and internal-error endings auto-continue, not stop for reprompt', () => {
  const base = {
    summaryPlan: [{ text: 'part one', done: true }, { text: 'part two', done: false }],
    summaryFiles: [{ path: 'a.mjs', lines: 40 }],
    summaryChecks: [], remainingDeliverables: ['part two'],
  };
  for (const stopReason of ['budget', 'internal_error', 'step_budget', 'plan_step_timeout', 'loop_detected']) {
    const decision = autoContinueDecision({ ...base, stopReason }, { continuations: 0 });
    assert.equal(decision.action, 'continue', stopReason);
  }
  const blocked = autoContinueDecision({ ...base, stopReason: 'provider_error' }, { continuations: 0 });
  assert.equal(blocked.action, 'continue');
  assert.equal(blocked.escalate, true);
  const cancelled = autoContinueDecision({ ...base, stopReason: 'cancelled' }, { continuations: 0 });
  assert.equal(cancelled.action, 'stop');
});

test('pending tool is recorded in checkpoint', async () => {
  const root = await tmp();
  await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, {
    prompt: 'run the migration', sessionId: 's9',
    pendingTool: { name: 'bash', target: 'node migrate.mjs', startedAt: new Date().toISOString() },
  }));
  const recovered = await readTaskCheckpoint(root, 's9');
  assert.equal(recovered.pendingTool.name, 'bash');
});
