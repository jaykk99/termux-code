/**
 * Regression tests for the 2026-12-27 state/sessions/split/recovery audit.
 * One test per requested fix (audit findings 1-8 and 13).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../lib/sessions.mjs';
import { MessageQueue, archiveQueue, loadQueue, saveQueue } from '../lib/message-queue.mjs';
import { prepareQuietStartup } from '../lib/startup.mjs';
import {
  allocateSplitNumber, createTeam, postTeamNote, readTeam, recordSharedFile,
  runTeamFinishCheck, stopSplitSession, waitForTeamHandoff, writeSplitRecord,
} from '../lib/split.mjs';
import { readBuildInfo, BUILD_INFO_FILE } from '../lib/build-info.mjs';
import { hotSwitchAvailable } from '../lib/hot-update.mjs';
import { updateResultLine } from '../lib/update-run.mjs';

const tmp = (prefix) => mkdtempSync(path.join(os.tmpdir(), `tc-${prefix}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hasTmux = spawnSync('tmux', ['-V'], { encoding: 'utf8' }).status === 0;

async function waitForFile(file, timeoutMs = 3000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (existsSync(file)) return true;
    await sleep(10);
  }
  return false;
}

test('fix 1: "not done yet" does not close a step; old untouched files never pass finish', async () => {
  const root = tmp('state-f1');
  try {
    writeFileSync(path.join(root, 'a.txt'), 'old a\n');
    writeFileSync(path.join(root, 'b.txt'), 'old b\n');
    const team = await createTeam(root, {
      brief: 'write a.txt then write b.txt',
      seats: [1, 2],
      members: [
        { number: 1, sessionId: 's1', model: 'main', role: 'main' },
        { number: 2, sessionId: 's2', model: 'child', role: 'split' },
      ],
    });
    await postTeamNote(root, team.id, { from: 1, text: 'done: a.txt' });
    await postTeamNote(root, team.id, { from: 2, text: 'not done yet, b.txt still needs the new content' });
    let now = await readTeam(root, team.id);
    assert.equal(now.plan[0].status, 'done');
    assert.equal(now.plan[1].status, 'open', '"not done yet" must not close the step');

    await postTeamNote(root, team.id, { from: 2, text: 'done: b.txt' });
    const oldFiles = await runTeamFinishCheck(root, team.id, { by: 1 });
    assert.equal(oldFiles.ok, false, 'old files on disk must not count');
    assert.ok(oldFiles.finish.stale.includes('a.txt'));
    assert.ok(oldFiles.finish.stale.includes('b.txt'));

    // A changed file not recorded by this run cannot close the check either.
    writeFileSync(path.join(root, 'a.txt'), 'new a\n');
    const unrecorded = await runTeamFinishCheck(root, team.id, { by: 1 });
    assert.equal(unrecorded.ok, false);
    assert.ok(unrecorded.finish.unrecorded.includes('a.txt'));

    writeFileSync(path.join(root, 'b.txt'), 'new b\n');
    await recordSharedFile(root, { from: { number: 1, sessionId: 's1', model: 'main' }, path: 'a.txt', action: 'wrote', teamId: team.id });
    await recordSharedFile(root, { from: { number: 2, sessionId: 's2', model: 'child' }, path: 'b.txt', action: 'wrote', teamId: team.id });
    const fresh = await runTeamFinishCheck(root, team.id, { by: 1 });
    assert.equal(fresh.ok, true, 'changed and recorded files pass the finish check');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fix 2: a failed finish check is retried after work changes and each attempt is reported', async () => {
  const root = tmp('state-f2');
  try {
    const team = await createTeam(root, {
      brief: 'write missing.txt',
      seats: [1, 2],
      members: [
        { number: 1, sessionId: 's1', model: 'main', role: 'main' },
        { number: 2, sessionId: 's2', model: 'child', role: 'split' },
      ],
    });
    await postTeamNote(root, team.id, { from: 1, text: 'done: write missing.txt' });
    await postTeamNote(root, team.id, { from: 2, text: 'done: write missing.txt' });
    assert.ok((await readTeam(root, team.id)).plan.every((s) => s.status === 'done'));

    const first = await runTeamFinishCheck(root, team.id, { by: 2 });
    assert.equal(first.ok, false);
    assert.equal(first.already, false);
    assert.deepEqual(first.finish.missing, ['missing.txt']);
    assert.equal(first.attempt, 1);
    assert.equal((await readTeam(root, team.id)).finish, null, 'failed check is not pinned');

    writeFileSync(path.join(root, 'missing.txt'), 'written later\n');
    const second = await runTeamFinishCheck(root, team.id, { by: 2 });
    assert.equal(second.ok, true);
    assert.equal(second.already, false, 'failed check must not short-circuit the retry');
    assert.equal(second.attempt, 2);
    assert.equal(second.finish.runs, 2);
    assert.match(second.finish.report, /passed on attempt 2/);
    const stored = await readTeam(root, team.id);
    assert.equal(stored.finish.runs, 2);
    assert.equal(stored.finishAttempts.length, 2);
    assert.equal(stored.finishAttempts[0].ok, false);
    assert.match(stored.finishAttempts[0].report, /failed on attempt 1/);
    assert.equal(stored.finishAttempts[1].ok, true);
    assert.match(stored.finishAttempts[1].report, /attempt 2/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fix 3: 5 processes x 5 concurrent session appends keep all 25 messages', async () => {
  const root = tmp('state-f3');
  try {
    const sessionsDir = path.join(root, 'sessions');
    const store = new SessionStore(sessionsDir);
    const meta = await store.create('race', 'race-session');
    const script = path.join(root, 'append-child.mjs');
    const modulesUrl = new URL('../lib/sessions.mjs', import.meta.url).href;
    const goFile = path.join(root, 'go');
    writeFileSync(script, `
import { existsSync } from 'node:fs';
import { SessionStore } from ${JSON.stringify(modulesUrl)};
const [dir, id, tag, go] = process.argv.slice(2);
while (!existsSync(go)) await new Promise((r) => setTimeout(r, 2));
const store = new SessionStore(dir);
for (let i = 0; i < 5; i += 1) await store.append(id, [{ role: 'user', content: \`\${tag}-\${i}\` }]);
`);
    const children = Array.from({ length: 5 }, (_, k) => {
      const child = spawn(process.execPath, [script, sessionsDir, meta.id, `P${k}`, goFile], { stdio: 'ignore' });
      child.done = new Promise((resolve) => child.on('close', resolve));
      return child;
    });
    writeFileSync(goFile, 'go');
    const codes = await Promise.all(children.map((c) => c.done));
    assert.deepEqual(codes, [0, 0, 0, 0, 0]);
    const loaded = await store.load(meta.id);
    assert.equal(loaded.messages.length, 25, 'no appended message may be lost');
    for (let k = 0; k < 5; k += 1) {
      const tag = `P${k}`;
      const mine = loaded.messages.filter((m) => String(m.content).startsWith(`${tag}-`));
      assert.equal(mine.length, 5, `all 5 messages from ${tag} are present`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fix 4: normal startup restores a saved queue held, tied to its session, with one notice', async () => {
  for (const savedHeld of [true, false]) {
    const root = tmp(`state-f4-${savedHeld ? 'held' : 'open'}`);
    try {
      const saved = new MessageQueue();
      saved.push('rm -rf notes');
      saved.held = savedHeld;
      await saveQueue(root, saved, { sessionId: 'session-OLD' });

      const queue = new MessageQueue();
      const result = await prepareQuietStartup({ root, queue });
      assert.equal(queue.size, 1);
      assert.deepEqual(queue.list(), ['rm -rf notes']);
      assert.equal(queue.held, true, 'a saved queue is never auto-sent');
      assert.equal(queue.next(), null, 'held queue refuses next()');
      assert.equal(queue.sessionId, 'session-OLD', 'restored queue stays tied to its saved session');
      assert.equal(result.held, true);
      assert.equal(result.sessionId, 'session-OLD');
      assert.ok(result.notice, 'one short notice is printed');
      assert.equal(result.notice.includes('\n'), false);
      assert.match(result.notice, /held/);
      assert.match(result.notice, /session-OLD/);
      assert.match(result.notice, /not sent automatically/);
      assert.equal(result.archivedQueue, true);
      assert.equal(await loadQueue(root), null);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('fix 5: a closed/dead split member moves its open steps to a live seat and does not stall handoff', async () => {
  const root = tmp('state-f5');
  try {
    const team = await createTeam(root, {
      brief: 'write a.txt then write b.txt',
      seats: [1, 2],
      members: [
        { number: 1, sessionId: 's1', model: 'main', role: 'main' },
        { number: 2, sessionId: 's2', model: 'child', role: 'split' },
      ],
    });
    await writeSplitRecord(root, {
      id: 'split-20261227-000001-aaaaaa', number: 2, seat: 2, teamId: team.id,
      sessionId: 's2', state: 'closed', closed: true, backend: 'detached', pid: 999999,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    const posted = await postTeamNote(root, team.id, { from: 1, text: 'done: a.txt, next is write b.txt' });
    assert.ok(posted.notice, 'dead member move is reported in one plain line');
    assert.equal(posted.notice.includes('\n'), false);
    assert.match(posted.notice, /session 2 is not running/);
    assert.match(posted.notice, /moved open step/);
    assert.match(posted.notice, /session 1/);
    const now = await readTeam(root, team.id);
    assert.ok(now.plan.every((s) => s.owner !== 2), 'no open step remains on the dead seat');
    assert.equal(now.plan.find((s) => s.title.includes('b.txt')).owner, 1);
    const handoff = now.handoffs.at(-1);
    assert.notEqual(handoff.to, 2, 'handoff must not go to the dead seat');
    assert.equal(handoff.to, 1);

    // Waiting on a team whose only other member is dead must not time out.
    const team2 = await createTeam(root, {
      brief: 'write c.txt then write d.txt',
      seats: [1, 2],
      members: [
        { number: 1, sessionId: 's3', model: 'main', role: 'main' },
        { number: 2, sessionId: 's4', model: 'child', role: 'split' },
      ],
    });
    await writeSplitRecord(root, {
      id: 'split-20261227-000002-bbbbbb', number: 3, seat: 2, teamId: team2.id,
      sessionId: 's4', state: 'closed', closed: true, backend: 'detached', pid: 999998,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    const started = Date.now();
    const waited = await waitForTeamHandoff(root, team2.id, 1, { timeoutMs: 1500, pollMs: 25 });
    assert.equal(waited.ready, true, 'dead member is not counted as someone to wait for');
    assert.ok(Date.now() - started < 800, 'wait returns immediately with only a dead other seat');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fix 6: /split close kills real tmux and verifies before returning ok', { skip: !hasTmux }, async () => {
  const root = tmp('state-f6');
  const session = `tc-state-${process.pid}-${Date.now()}`;
  const target = `${session}:0`;
  try {
    const made = spawnSync('tmux', ['new-session', '-d', '-s', session, '-n', 'work', 'sleep 60'], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    assert.equal(spawnSync('tmux', ['list-panes', '-t', target]).status, 0, 'tmux window is really alive before close');
    const record = await writeSplitRecord(root, {
      id: 'split-20261227-000003-cccccc', number: 2, seat: 2, backend: 'tmux', state: 'idle',
      pid: null, tmuxSession: session, tmuxTarget: target, createdTmuxSession: true,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    const res = await stopSplitSession(root, record);
    assert.equal(res.ok, true, 'close only reports ok after tmux is gone');
    assert.equal(res.record.closed, true);
    assert.equal(res.record.state, 'closed');
    assert.notEqual(spawnSync('tmux', ['list-panes', '-t', target], { encoding: 'utf8' }).status, 0, 'window is dead');
    assert.notEqual(spawnSync('tmux', ['has-session', '-t', session], { encoding: 'utf8' }).status, 0, 'session is dead');
  } finally {
    spawnSync('tmux', ['kill-session', '-t', session], { encoding: 'utf8' });
    rmSync(root, { recursive: true, force: true });
  }
});

test('fix 7: concurrent /split opens reserve distinct numbers and never reuse live/recorded/queued ones', async () => {
  const empty = tmp('state-f7-empty');
  try {
    const [a, b, c] = await Promise.all([allocateSplitNumber(empty), allocateSplitNumber(empty), allocateSplitNumber(empty)]);
    assert.deepEqual([a, b, c].sort((x, y) => x - y), [2, 3, 4]);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
  const root = tmp('state-f7-used');
  try {
    await writeSplitRecord(root, {
      id: 'split-20261227-000004-dddddd', number: 2, seat: 2, state: 'idle', closed: false,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    await writeSplitRecord(root, {
      id: 'split-20261227-000005-eeeeee', number: 3, seat: 2, state: 'closed', closed: true,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    mkdirSync(path.join(root, '.termux-code', 'splits', 'queues', 'split-4'), { recursive: true });
    const [x, y] = await Promise.all([allocateSplitNumber(root), allocateSplitNumber(root)]);
    assert.deepEqual([x, y].sort((p, q) => p - q), [5, 6], 'live, closed-recorded and queued numbers are skipped');
    assert.equal(await allocateSplitNumber(root), 7, 'reserved numbers are not handed out again');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fix 8: a live owner lock is not stolen after 5 s and no team note is lost', { timeout: 30_000 }, async () => {
  const root = tmp('state-f8');
  let holder = null;
  try {
    const team = await createTeam(root, {
      brief: 'write a.txt then write b.txt',
      seats: [1, 2],
      members: [
        { number: 1, sessionId: 's1', model: 'main', role: 'main' },
        { number: 2, sessionId: 's2', model: 'child', role: 'split' },
      ],
    });
    const teamDir = path.join(root, '.termux-code', 'splits', 'teams', team.id);
    const teamFile = path.join(teamDir, 'team.json');
    const lockFile = path.join(teamDir, 'team.lock');
    const holdMs = 6500;
    const script = path.join(root, 'lock-holder.mjs');
    writeFileSync(script, `
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
const [teamFile, lockFile, holdMs] = process.argv.slice(2);
writeFileSync(lockFile, \`\${process.pid} \${Date.now()}\\n\`);
setTimeout(() => {
  const team = JSON.parse(readFileSync(teamFile, 'utf8'));
  team.notes = team.notes || [];
  team.notes.push({ id: 'holder-note', from: 1, text: 'holder slow note', at: new Date().toISOString(), stepId: null, next: null });
  writeFileSync(teamFile, JSON.stringify(team, null, 2) + '\\n');
  unlinkSync(lockFile);
}, Number(holdMs));
`);
    holder = spawn(process.execPath, [script, teamFile, lockFile, String(holdMs)], { stdio: 'ignore' });
    assert.equal(await waitForFile(lockFile), true, 'holder acquired its legacy plain lock');
    const started = Date.now();
    await postTeamNote(root, team.id, { from: 2, text: 'done: tests' });
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 5500, `waiter must wait for the live owner, not steal at 5 s (waited ${elapsed}ms)`);
    const now = await readTeam(root, team.id);
    const texts = now.notes.map((n) => n.text);
    assert.ok(texts.includes('holder slow note'), 'holder note survives');
    assert.ok(texts.includes('done: tests'), 'waiter note is merged, not lost');
    assert.equal(existsSync(lockFile), false, 'lock released cleanly');
  } finally {
    if (holder && holder.exitCode === null) holder.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  }
});

test('fix 9: /update on a real git checkout without a stamp says Restart, not switching', async () => {
  const root = tmp('state-f9');
  try {
    const checkout = path.join(root, 'checkout');
    mkdirSync(checkout);
    writeFileSync(path.join(checkout, 'package.json'), JSON.stringify({ name: 'termux-code', version: '0.2.0' }) + '\n');
    writeFileSync(path.join(checkout, 'README.md'), 'checkout\n');
    const git = (args) => spawnSync('git', args, { cwd: checkout, encoding: 'utf8' });
    assert.equal(git(['init', '-q']).status, 0);
    assert.equal(git(['config', 'user.email', 'test@example.invalid']).status, 0);
    assert.equal(git(['config', 'user.name', 'Test']).status, 0);
    assert.equal(git(['add', '.']).status, 0);
    assert.equal(git(['commit', '-q', '-m', 'init']).status, 0);
    const head = git(['rev-parse', 'HEAD']).stdout.trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    assert.equal(existsSync(path.join(checkout, BUILD_INFO_FILE)), false, 'a git checkout has no installer stamp');
    const info = await readBuildInfo({ root: checkout });
    assert.equal(info.source, 'git');
    assert.equal(info.commit, head);
    const nextHead = 'abcdef0123456789abcdef0123456789abcdef01';
    const checkoutSwitch = hotSwitchAvailable({ appRoot: checkout, runningCommit: head, env: {} });
    assert.equal(checkoutSwitch, false, 'checkout cannot see the installed stamp');
    const ownerLine = updateResultLine({ status: 0, before: head, after: nextHead, switchWillHappen: checkoutSwitch });
    assert.equal(ownerLine, `Updated to ${nextHead.slice(0, 7)}. Restart termux-code to use it.`);

    // Installed layout (~/.termux-code/app) carries the stamp; it switches.
    const appDir = path.join(root, 'app');
    mkdirSync(appDir);
    writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'termux-code', version: '0.2.0' }) + '\n');
    writeFileSync(path.join(appDir, BUILD_INFO_FILE), JSON.stringify({ commit: head, installedAt: new Date().toISOString() }) + '\n');
    const installedInfo = await readBuildInfo({ root: appDir });
    assert.equal(installedInfo.source, 'installer');
    const installedSwitch = hotSwitchAvailable({ appRoot: appDir, runningCommit: head, env: {} });
    assert.equal(installedSwitch, true);
    const installedLine = updateResultLine({ status: 0, before: head, after: nextHead, switchWillHappen: installedSwitch });
    assert.equal(installedLine, `Updated to ${nextHead.slice(0, 7)}, switching this session to it.`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
