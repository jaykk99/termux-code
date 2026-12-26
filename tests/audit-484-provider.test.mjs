/**
 * Audit 484 — provider/checkpoint audit fixes:
 * (1) mergeHordeJobEvent keeps a new job when the cap is full of
 *     terminal tombstones (it used to splice the new uninitialized entry).
 * (2) route-health-store park and exact-tool writes fail closed when a
 *     fresh lock cannot be acquired.
 * (3) clearTaskCheckpoint removes its own staged prompt, keeps another
 *     checkpoint's staged prompt, and never follows symlinks/outside paths.
 * (4) veniceGuestStatusLine reports an expired cap park as ended.
 * No network; venice-guest endpoint points at the dead local port.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  mergeHordeJobEvent,
  checkpointSnapshot,
  clearTaskCheckpoint,
  readTaskCheckpoint,
  writeTaskCheckpoint,
  CHECKPOINT_DIR,
} from '../lib/task-checkpoint.mjs';
import {
  updateProviderPark,
  attachExactToolStore,
} from '../lib/route-health-store.mjs';
import { RouteHealth } from '../lib/first-attempt.mjs';
import { veniceGuestStatusLine } from '../lib/venice-guest.mjs';

test('484 mergeHordeJobEvent keeps a new submitted job over oldest terminal tombstone', () => {
  const now = () => '2026-12-26T00:00:00.000Z';
  let jobs = Array.from({ length: 20 }, (_, i) => ({
    jobId: `old-${i}`, status: 'done', submittedAt: now(),
  }));
  jobs = mergeHordeJobEvent(jobs, { jobId: 'live-job', status: 'submitted' }, { now });
  assert.equal(jobs.length, 20, 'cap holds');
  assert.ok(jobs.some((j) => j.jobId === 'live-job' && j.status === 'submitted'),
    'new submitted job kept');
  assert.ok(!jobs.some((j) => j.jobId === 'old-0'), 'oldest terminal tombstone dropped');
  assert.ok(jobs.some((j) => j.jobId === 'old-19'), 'newest old tombstone kept');
  assert.equal(jobs.find((j) => j.jobId === 'live-job').submittedAt, now());

  // Existing mixed-list behavior stays: a consumed tombstone survives a
  // flood of non-terminal events while old non-terminal entries rotate out.
  let mixed = [{ jobId: 'dead', status: 'consumed', consumedAt: now(), submittedAt: now() }];
  for (let i = 0; i < 30; i += 1) {
    mixed = mergeHordeJobEvent(mixed, { jobId: `j${i}`, status: 'preserved' }, { now });
  }
  assert.equal(mixed.length, 20);
  assert.ok(mixed.some((j) => j.jobId === 'dead'), 'tombstone kept in mixed list');
  assert.ok(mixed.some((j) => j.jobId === 'j29'), 'newest event kept');
});

test('484 store writes fail closed when a fresh lock cannot be acquired', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-484-provider-'));
  try {
    const file = path.join(dir, 'provider-parks.json');
    const now = Date.now();
    assert.equal(updateProviderPark(file, 'inferway', now + 60_000, now), true);
    const before = fs.readFileSync(file, 'utf8');
    const lock = `${file}.lock`;
    fs.writeFileSync(lock, 'held by another process');
    const started = Date.now();
    assert.equal(updateProviderPark(file, 'horde', now + 90_000, now), false,
      'park write fails closed without lock');
    assert.ok(Date.now() - started >= 400, 'waited through lock retries');
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'unlocked park write did not land');
    assert.ok(fs.existsSync(lock), 'foreign lock left intact');
    fs.rmSync(lock, { force: true });

    const routesFile = path.join(dir, 'route-health.json');
    fs.writeFileSync(routesFile, JSON.stringify({ routes: {} }));
    const beforeRoutes = fs.readFileSync(routesFile, 'utf8');
    const health = attachExactToolStore(new RouteHealth(), routesFile);
    fs.writeFileSync(`${routesFile}.lock`, 'held by another process');
    health.record('horde/weak-uncensored', { ok: false, exactTool: 'fail' });
    assert.equal(fs.readFileSync(routesFile, 'utf8'), beforeRoutes,
      'exact-tool write fails closed without lock');
    assert.ok(fs.existsSync(`${routesFile}.lock`), 'foreign exact lock left intact');
    assert.equal(health.exactToolDemoted('horde/weak-uncensored'), true,
      'in-memory verdict still records without disk clobber');
    fs.rmSync(`${routesFile}.lock`, { force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('484 clearTaskCheckpoint removes only its own staged prompt', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-484-prompt-'));
  const outside = path.join(os.tmpdir(), `tc-484-outside-${process.pid}-${Date.now()}.txt`);
  try {
    const stagedRecord = (sessionId) => ({
      ...checkpointSnapshot({ coding: true }, { sessionId, prompt: `task ${sessionId}` }),
      prompt: `${sessionId.toUpperCase()}`.repeat(180_000),
    });
    await writeTaskCheckpoint(root, stagedRecord('a'));
    await writeTaskCheckpoint(root, stagedRecord('b'));
    const recA = await readTaskCheckpoint(root, 'a');
    const recB = await readTaskCheckpoint(root, 'b');
    assert.ok(recA?.promptPath && recB?.promptPath);
    assert.notEqual(recA.promptPath, recB.promptPath);
    const fileA = path.join(root, recA.promptPath);
    const fileB = path.join(root, recB.promptPath);
    assert.ok(fs.existsSync(fileA) && fs.existsSync(fileB));

    assert.equal(await clearTaskCheckpoint(root, 'a'), true);
    assert.equal(await readTaskCheckpoint(root, 'a'), null);
    assert.equal(fs.existsSync(fileA), false, 'clearing task staged prompt removed');
    assert.equal(fs.existsSync(fileB), true, 'other task staged prompt kept');
    assert.ok(await readTaskCheckpoint(root, 'b'));

    // Two tasks sharing one staged path: keep it until the last one clears.
    const promptDir = path.join(root, CHECKPOINT_DIR, 'prompts');
    fs.mkdirSync(promptDir, { recursive: true });
    const sharedRel = '.termux-code/prompts/checkpoint-shared-484.txt';
    const sharedFile = path.join(root, ...sharedRel.split('/'));
    fs.writeFileSync(sharedFile, 'shared prompt');
    for (const sessionId of ['c', 'd']) {
      await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true },
        { sessionId, prompt: `task ${sessionId}`, promptPath: sharedRel }));
    }
    assert.equal(await clearTaskCheckpoint(root, 'c'), true);
    assert.equal(fs.existsSync(sharedFile), true, 'shared prompt kept while referenced');
    assert.equal(await clearTaskCheckpoint(root, 'd'), true);
    assert.equal(fs.existsSync(sharedFile), false, 'last owner removes shared prompt');

    // A staged symlink pointing outside the workspace is never followed.
    fs.writeFileSync(outside, 'outside data');
    const linkRel = '.termux-code/prompts/checkpoint-link-484.txt';
    const linkPath = path.join(root, ...linkRel.split('/'));
    fs.symlinkSync(outside, linkPath);
    await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true },
      { sessionId: 'e', prompt: 'task e', promptPath: linkRel }));
    assert.equal(await clearTaskCheckpoint(root, 'e'), true);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'outside data',
      'outside symlink target was not removed');
    assert.ok(fs.existsSync(linkPath), 'symlink itself left alone');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test('484 veniceGuestStatusLine reports expired cap park as ended', () => {
  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  assert.match(
    veniceGuestStatusLine({ state: 'capped', cappedUntil: now + 60_000, updatedAt: now }, now),
    /venice-guest capped; guest route parked \(no rotation; not probed\)/,
  );
  const ended = veniceGuestStatusLine(
    { state: 'capped', cappedUntil: now - 60_000, updatedAt: now - 120_000 }, now);
  assert.match(ended, /cap window ended/);
  assert.match(ended, /next attempt allowed/);
  assert.doesNotMatch(ended, /guest route parked/);
  assert.match(
    veniceGuestStatusLine({ state: 'capped', cappedUntil: now, updatedAt: now - 60_000 }, now),
    /cap window ended/,
  );
});
