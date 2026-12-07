import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseGitStatus,
  buildDiffArgs,
  conventionalCommitMessage,
  renderDiff,
  previewCommit,
  commitSessionFiles,
  commitsSince,
  buildPrArgs,
  prTitleBody,
  createPullRequest,
  worktreeSettings,
  worktreePath,
  createWorktree,
  cleanupWorktree,
  listWorktrees,
} from '../lib/git-workflow.mjs';

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

async function scratchRepo() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-git-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  await fs.writeFile(path.join(dir, 'tracked.txt'), 'one\n');
  await fs.writeFile(path.join(dir, 'dirty.txt'), 'before\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'initial']);
  return dir;
}

test('parses porcelain status including renames and untracked files', () => {
  const entries = parseGitStatus(' M src/a.js\n?? new.txt\nR  old.txt -> src/b.txt\n');
  assert.deepEqual(entries.map((e) => e.path), ['src/a.js', 'new.txt', 'src/b.txt']);
  assert.equal(entries[0].staged, false);
  assert.equal(entries[1].untracked, true);
  assert.equal(entries[2].staged, true);
});

test('builds a pipe-safe diff command with colour and stat switches', () => {
  assert.deepEqual(buildDiffArgs(['a.js'], { stat: true }), [
    'diff', 'HEAD', '--no-color', '--stat', '--', 'a.js',
  ]);
  assert.ok(buildDiffArgs([], { color: true }).includes('--color=always'));
  assert.ok(!buildDiffArgs(['../secret']).includes('../secret'));
});

test('conventional message uses test/docs/meta types and real paths', () => {
  const msg = conventionalCommitMessage({ files: ['tests/a.test.mjs'], diff: '+test\n' });
  assert.match(msg.subject, /^test\(tests\): /);
  assert.match(msg.message, /tests\/a\.test\.mjs/);
  const docs = conventionalCommitMessage({ files: ['README.md'], diff: '+doc\n' });
  assert.match(docs.subject, /^docs\(/);
});

test('diff shows session files, new files and the full working tree', async () => {
  const root = await scratchRepo();
  try {
    await fs.writeFile(path.join(root, 'dirty.txt'), 'before-session\n');
    await fs.writeFile(path.join(root, 'tracked.txt'), 'session change\n');
    await fs.writeFile(path.join(root, 'new.txt'), 'brand new\n');
    const text = await renderDiff({ root, files: ['tracked.txt', 'new.txt'] });
    assert.match(text, /Session files \(2\)/);
    assert.match(text, /\+session change/);
    assert.match(text, /New file: new\.txt/);
    assert.match(text, /Working tree/);
    assert.match(text, /before-session/);
    assert.doesNotMatch(text, /\u001b\[/);
    const stat = await renderDiff({ root, files: ['tracked.txt'], stat: true, full: false });
    assert.match(stat, /tracked\.txt/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('commit stages only session files and excludes pre-existing dirty files', async () => {
  const root = await scratchRepo();
  try {
    await fs.writeFile(path.join(root, 'dirty.txt'), 'before-session\n');
    await fs.writeFile(path.join(root, 'tracked.txt'), 'session change\n');
    await fs.writeFile(path.join(root, 'new.txt'), 'brand new\n');
    const baseline = new Set(['dirty.txt']);

    const blocked = await previewCommit({ root, files: ['dirty.txt'], baseline });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'only_pre_existing_changes');

    const preview = await previewCommit({ root, files: ['tracked.txt', 'new.txt', 'dirty.txt'], baseline });
    assert.equal(preview.ok, true);
    assert.deepEqual(preview.files, ['tracked.txt', 'new.txt']);
    assert.deepEqual(preview.excluded, ['dirty.txt']);
    assert.match(preview.message, /^feat\(/);

    const committed = await commitSessionFiles({ root, files: ['tracked.txt', 'new.txt', 'dirty.txt'], baseline });
    assert.equal(committed.ok, true);
    assert.ok(committed.sha);
    assert.deepEqual(git(root, ['show', '--pretty=format:', '--name-only', 'HEAD']).split('\n').sort(), ['new.txt', 'tracked.txt']);
    assert.equal(await fs.readFile(path.join(root, 'dirty.txt'), 'utf8'), 'before-session\n');
    assert.match(git(root, ['status', '--porcelain']), /M dirty\.txt/);
    assert.equal((await commitsSince(root, 'HEAD~1')).length, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('PR helpers construct args and report missing remote, gh, auth and push', async () => {
  const args = buildPrArgs({ title: 'T', body: 'B', base: 'main', head: 'feature' });
  assert.deepEqual(args.slice(0, 6), ['pr', 'create', '--title', 'T', '--body', 'B']);
  assert.ok(args.includes('--head'));
  const generated = prTitleBody({ commits: [{ sha: 'a', subject: 'feat: add x' }], files: ['a.js'] });
  assert.equal(generated.title, 'feat: add x');
  assert.match(generated.body, /## Summary/);
  assert.match(generated.body, /a\.js/);

  const fake = (responses) => async (command, argv) => {
    const key = [command, ...argv].join(' ');
    for (const [match, result] of responses) {
      if (key.includes(match)) return { ok: true, stdout: '', stderr: '', ...result };
    }
    return { ok: false, stdout: '', stderr: 'not found' };
  };
  const noRemote = await createPullRequest({ root: '/tmp', exec: fake([]) });
  assert.equal(noRemote.reason, 'no_remote');
  const missingGh = await createPullRequest({
    root: '/tmp',
    exec: fake([['remote get-url origin', { stdout: 'git@example.com:x/y.git' }]]),
  });
  assert.equal(missingGh.reason, 'gh_missing');
  const noAuth = await createPullRequest({
    root: '/tmp',
    exec: fake([
      ['remote get-url origin', { stdout: 'git@example.com:x/y.git' }],
      ['gh --version', { stdout: 'gh 2' }],
      ['gh auth status', { ok: false, stderr: 'not logged in' }],
    ]),
  });
  assert.equal(noAuth.reason, 'gh_auth');
  const notPushed = await createPullRequest({
    root: '/tmp',
    exec: fake([
      ['remote get-url origin', { stdout: 'git@example.com:x/y.git' }],
      ['gh --version', { stdout: 'gh 2' }],
      ['gh auth status', { stdout: 'ok' }],
      ['rev-parse --abbrev-ref HEAD', { stdout: 'feature' }],
      ['ls-remote --exit-code origin refs/heads/feature', { ok: false }],
    ]),
  });
  assert.equal(notPushed.reason, 'not_pushed');

  const calls = [];
  const ok = await createPullRequest({
    root: '/tmp',
    base: 'main',
    commits: [{ sha: 'a', subject: 'feat: x' }],
    files: ['a.js'],
    exec: async (command, argv) => {
      calls.push([command, ...argv]);
      const key = [command, ...argv].join(' ');
      if (key.includes('remote get-url origin')) return { ok: true, stdout: 'git@example.com:x/y.git' };
      if (key.includes('gh --version')) return { ok: true, stdout: 'gh 2' };
      if (key.includes('gh auth status')) return { ok: true, stdout: 'ok' };
      if (key.includes('rev-parse --abbrev-ref HEAD')) return { ok: true, stdout: 'feature' };
      if (key.includes('ls-remote')) return { ok: true, stdout: 'abc\trefs/heads/feature' };
      if (key.startsWith('gh pr create')) return { ok: true, stdout: 'https://github.com/x/y/pull/1' };
      return { ok: false, stdout: '', stderr: 'unexpected' };
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.url, 'https://github.com/x/y/pull/1');
  assert.ok(calls.some((c) => c.join(' ').startsWith('gh pr create')));
});

test('worktree settings, path, create, list and cleanup', async () => {
  const root = await scratchRepo();
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-wt-home-'));
  try {
    assert.equal(worktreeSettings({ worktree: true }).enabled, true);
    assert.equal(worktreeSettings({ worktree: { enabled: true, dir: '/x' } }).dir, '/x');
    assert.equal(worktreeSettings({}).enabled, false);
    assert.equal(worktreePath('a b/c', { dir: '/x' }), path.join('/x', 'a-b-c'));

    const created = await createWorktree({ root, sessionId: 'worktree-test', home, dir: path.join(home, 'worktrees') });
    assert.equal(created.ok, true, created.message);
    assert.equal(created.path, path.join(home, 'worktrees', 'worktree-test'));
    assert.equal(await fs.stat(created.path).then((s) => s.isDirectory()), true);
    await fs.writeFile(path.join(created.path, 'experiment.txt'), 'isolated\n');
    await assert.rejects(fs.access(path.join(root, 'experiment.txt')));
    const listed = await listWorktrees({ root });
    assert.ok(listed.some((w) => path.resolve(w.path) === path.resolve(created.path)));

    const removed = await cleanupWorktree({ root, sessionId: 'worktree-test', home, dir: path.join(home, 'worktrees') });
    assert.equal(removed.ok, true, removed.message);
    await assert.rejects(fs.access(created.path));
    assert.equal(await fs.readFile(path.join(root, 'tracked.txt'), 'utf8'), 'one\n');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(home, { recursive: true, force: true });
  }
});
