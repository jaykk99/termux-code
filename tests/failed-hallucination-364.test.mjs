import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  acquireUpdateLock, writeBootOk, readBootOk, crashedBeforeBoot,
} from '../lib/hot-update.mjs';
import { parsePorcelainZ, discoverChangedDeliverables } from '../lib/deliverable-discovery.mjs';
import { attemptDeadlineForRoute } from '../lib/long-form-lane.mjs';

function base(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tc-364-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('ownerless fresh lock is not broken inside grace; owner appearing live wins', (t) => {
  const dir = base(t);
  const lock = path.join(dir, '.update-lock');
  mkdirSync(lock); // holder mid owner-write
  let clock = 1_000_000;
  const now = () => clock;
  const sleep = (ms) => {
    clock += ms;
    // Owner lands during grace, alive.
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: 4242, nonce: 'holder' }));
    writeFileSync(path.join(lock, 'pid'), '4242\n');
  };
  const got = acquireUpdateLock(dir, { pid: 5555, nonce: 'contender', isAlive: () => true, graceMs: 5_000, now, sleep });
  assert.equal(got, null);
  assert.equal(JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')).nonce, 'holder');
});

test('ownerless lock still ownerless after grace is broken and taken', (t) => {
  const dir = base(t);
  const lock = path.join(dir, '.update-lock');
  mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  const got = acquireUpdateLock(dir, { pid: 5555, nonce: 'contender', isAlive: () => false, graceMs: 10 });
  assert.ok(got);
  assert.equal(JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')).nonce, 'contender');
  got.release();
  assert.equal(existsSync(lock), false);
});

test('boot-ok marker round-trips and slow-start crash before boot rolls back', (t) => {
  const dir = base(t);
  assert.equal(readBootOk(dir), null);
  assert.equal(writeBootOk(dir, 'abcdef123456'), true);
  assert.equal(readBootOk(dir).commit, 'abcdef123456');
  // Slow start: 90s, no fresh boot-ok for this commit.
  assert.equal(crashedBeforeBoot({ status: 137, elapsedMs: 90_000, commit: 'abcdef123456', bootOkCommit: null }), true);
  assert.equal(crashedBeforeBoot({ signal: 'SIGKILL', elapsedMs: 300_000, commit: 'abcdef123456', bootOkCommit: '999999999999' }), true);
  // Booted this launch, crashed later: no rollback.
  assert.equal(crashedBeforeBoot({ status: 137, elapsedMs: 90_000, commit: 'abcdef123456', bootOkCommit: 'abcdef1' }), false);
  // Clean / ctrl-c / beyond window: no rollback.
  assert.equal(crashedBeforeBoot({ status: 0, elapsedMs: 90_000, commit: 'abcdef123456', bootOkCommit: null }), false);
  assert.equal(crashedBeforeBoot({ status: 130, elapsedMs: 90_000, commit: 'abcdef123456', bootOkCommit: null }), false);
  assert.equal(crashedBeforeBoot({ status: 1, elapsedMs: 900_000, commit: 'abcdef123456', bootOkCommit: null }), false);
});

test('porcelain -z parse: rename new path, deletes dropped, spaces kept', () => {
  const text = ' M report final.md\0?? notes.txt\0R  new-name.md\0old-name.md\0 D gone.md\0 M src/app.mjs\0';
  assert.deepEqual(parsePorcelainZ(text), ['report final.md', 'notes.txt', 'new-name.md', 'src/app.mjs']);
});

test('discovery finds bash-written deliverable, skips baseline dirty and noise', (t) => {
  const dir = base(t);
  const git = (args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'test']);
  writeFileSync(path.join(dir, 'tracked.md'), 'old\n');
  writeFileSync(path.join(dir, 'dirty-before.md'), 'before\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'seed']);
  // Pre-existing dirty before the turn.
  writeFileSync(path.join(dir, 'dirty-before.md'), 'before\nlocal edit\n');
  // Bash-written this turn: never in the tool-reported changed set.
  writeFileSync(path.join(dir, 'report.md'), 'Revenue was $48,210 last month.\n');
  writeFileSync(path.join(dir, 'tracked.md'), 'old\nnew line\n');
  mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  writeFileSync(path.join(dir, 'node_modules', 'junk.md'), 'junk\n');
  mkdirSync(path.join(dir, '.termux-code'), { recursive: true });
  writeFileSync(path.join(dir, '.termux-code', 'state.md'), 'state\n');
  const found = discoverChangedDeliverables(dir, {
    knownChanged: new Set(['tracked.md']),
    baselineDirty: new Set(['dirty-before.md']),
  });
  assert.deepEqual(found.sort(), ['report.md']);
});

test('long-form attempt deadline frees queue-stuck slots inside budget', () => {
  assert.equal(attemptDeadlineForRoute({ eta: 300 }), 150_000); // eta+30 capped at chunk budget, not 90s pre-eta abort
  assert.equal(attemptDeadlineForRoute({ eta: 0 }), 30_000);
  assert.equal(attemptDeadlineForRoute({}), 75_000);
  assert.equal(attemptDeadlineForRoute({ eta: 300 }, 20_000), 20_000);
});
