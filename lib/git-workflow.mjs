/**
 * Git workflow helpers used by the REPL commands and the CLI.
 *
 * The model still has a read-only `git` tool; this module is the explicit,
 * user-facing side: `/diff`, `/commit`, `/pr`, and the optional session
 * worktree. Every command takes an injectable `exec` so the command line can
 * be tested without a real git checkout or a real `gh`.
 *
 * Commit staging is deliberately narrow: only paths supplied as session files
 * are staged and committed, and paths that were already dirty when the
 * session started stay out unless `includeDirty` is explicitly requested.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const MAX_CAPTURE = 8 * 1024 * 1024;

/** Run one executable without a shell. This is the default test seam. */
export function makeExec() {
  return (command, args = [], { cwd = process.cwd(), timeoutMs = 120_000 } = {}) => new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let child;
    try {
      child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ ok: false, code: null, stdout: '', stderr: err?.message || String(err), error: err });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, timeoutMs);
    const collect = (chunk, into) => {
      bytes += chunk.length;
      if (bytes > MAX_CAPTURE) {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        return '';
      }
      return into + chunk.toString('utf8');
    };
    child.stdout?.on('data', (c) => { stdout = collect(c, stdout); });
    child.stderr?.on('data', (c) => { stderr = collect(c, stderr); });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, code: null, stdout, stderr: stderr || error.message, error });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, signal, stdout, stderr });
    });
  });
}

const defaultExec = makeExec();

async function git(root, args, exec = defaultExec) {
  return exec('git', args, { cwd: root });
}

/** `git status --porcelain` paths, including a rename's destination. */
export function parseGitStatus(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2);
    let file = line.slice(3).trim();
    if (!file) continue;
    if (file.startsWith('"') && file.endsWith('"')) {
      file = file.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    if (file.includes(' -> ')) file = file.split(' -> ').pop().trim();
    out.push({ path: file, status, untracked: status === '??', staged: status[0] !== ' ' && status[0] !== '?' });
  }
  return out;
}

export async function dirtyFiles(root, { exec = defaultExec } = {}) {
  const res = await git(root, ['status', '--porcelain'], exec);
  if (!res.ok) return new Set();
  return new Set(parseGitStatus(res.stdout).map((e) => e.path));
}

function cleanFiles(files = []) {
  const out = new Set();
  for (const raw of Array.isArray(files) ? files : []) {
    const p = String(raw ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!p || p.startsWith('/') || p.split('/').includes('..') || p === '(project files)') continue;
    out.add(p);
  }
  return [...out];
}

/** The arguments for a plain, pipe-safe diff. `--` always protects paths. */
export function buildDiffArgs(files = [], { stat = false, color = false } = {}) {
  const paths = cleanFiles(files);
  return [
    'diff', 'HEAD',
    color ? '--color=always' : '--no-color',
    ...(stat ? ['--stat'] : []),
    ...(paths.length ? ['--', ...paths] : []),
  ];
}

/**
 * Render the pending session diff and the full working-tree diff. Untracked
 * session files get a `new file` diff so a first write is visible too.
 */
export async function renderDiff({ root, files = [], stat = false, color = false, full = true, exec = defaultExec } = {}) {
  const paths = cleanFiles(files);
  const sections = [];
  if (paths.length) {
    const res = await git(root, buildDiffArgs(paths, { stat, color }), exec);
    sections.push(`Session files (${paths.length})\n${res.stdout.trim() || '(no pending changes in session files)'}`);
    const status = await git(root, ['status', '--porcelain', '--', ...paths], exec);
    const untracked = parseGitStatus(status.stdout).filter((e) => e.untracked);
    for (const entry of untracked) {
      const fresh = await git(root, ['diff', '--no-index', '--no-color', ...(stat ? ['--stat'] : []), '--', '/dev/null', entry.path], exec);
      const body = fresh.stdout.trim();
      if (body) sections.push(`New file: ${entry.path}\n${body}`);
    }
  }
  if (full) {
    const res = await git(root, buildDiffArgs([], { stat, color }), exec);
    sections.push(`Working tree\n${res.stdout.trim() || '(clean)'}`);
  }
  return sections.length ? sections.join('\n\n') : '(clean)';
}

/** A conventional subject and body derived from the changed paths and diff. */
export function conventionalCommitMessage({ files = [], diff = '', title = null } = {}) {
  const paths = cleanFiles(files);
  const joined = paths.join(' ');
  const allTests = paths.length > 0 && paths.every((p) => /(^|\/)(test|tests|__tests__)\//i.test(p) || /\.(test|spec)\.[^.]+$/i.test(p));
  const allDocs = paths.length > 0 && paths.every((p) => /\.(md|mdx|rst)$/i.test(p) || /(^|\/)docs?\//i.test(p));
  const allMeta = paths.length > 0 && paths.every((p) => /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum|tsconfig\.json|\.gitignore)$/.test(p));
  let type = 'feat';
  if (allTests) type = 'test';
  else if (allDocs) type = 'docs';
  else if (allMeta) type = 'chore';
  else if (!paths.length) type = 'chore';
  else if (!/\n\+/.test(String(diff)) && /\n-/.test(String(diff))) type = 'fix';

  const firstDir = paths.length ? paths[0].split('/')[0] : '';
  const scope = firstDir && !firstDir.includes('.') ? firstDir : (paths.length === 1 ? path.basename(paths[0]).replace(/\.[^.]+$/, '') : 'project');
  let action = 'update';
  if (type === 'test') action = 'add regression coverage';
  else if (type === 'docs') action = 'update documentation';
  else if (type === 'chore') action = 'update project metadata';
  else if (type === 'fix') action = 'fix';
  else action = diff.includes('new file mode') ? 'add' : 'update';

  const subjectBase = title && String(title).trim()
    ? String(title).trim().replace(/^[a-z]+(?:\([^)]*\))?:\s*/i, '').replace(/\s+/g, ' ').slice(0, 72)
    : paths.length === 1
      ? path.basename(paths[0])
      : `${paths.length} files`;
  const subject = `${type}${scope ? `(${scope})` : ''}: ${action} ${subjectBase}`.slice(0, 100);
  const body = [
    `Changed ${paths.length} file${paths.length === 1 ? '' : 's'} in this session:`,
    ...paths.slice(0, 20).map((p) => `- ${p}`),
    ...(paths.length > 20 ? [`- … and ${paths.length - 20} more`] : []),
  ].join('\n');
  return { type, scope, subject, message: `${subject}\n\n${body}` };
}

export async function previewCommit({ root, files = [], baseline = new Set(), includeDirty = false, title = null, exec = defaultExec } = {}) {
  const all = cleanFiles(files);
  const blocked = new Set([...baseline].map((p) => String(p).replace(/\\/g, '/')));
  const selected = includeDirty ? all : all.filter((p) => !blocked.has(p));
  const excluded = all.filter((p) => !selected.includes(p));
  if (!selected.length) {
    return {
      ok: false,
      reason: excluded.length ? 'only_pre_existing_changes' : 'no_session_files',
      files: [],
      excluded,
      message: excluded.length
        ? `Nothing to commit: all ${excluded.length} session file(s) were already dirty before this session. Use --include-dirty to include them.`
        : 'Nothing to commit: this session has not changed a file.',
    };
  }
  const diffRes = await git(root, ['diff', 'HEAD', '--no-color', '--', ...selected], exec);
  const generated = conventionalCommitMessage({ files: selected, diff: diffRes.stdout, title });
  return { ok: true, files: selected, excluded, message: generated.message, subject: generated.subject, type: generated.type, scope: generated.scope };
}

/** Stage and commit only the selected session files. */
export async function commitSessionFiles({
  root, files = [], baseline = new Set(), includeDirty = false, title = null,
  message = null, exec = defaultExec,
} = {}) {
  const preview = await previewCommit({ root, files, baseline, includeDirty, title, exec });
  if (!preview.ok) return { ok: false, committed: false, ...preview };
  const finalMessage = message || preview.message;
  const add = await git(root, ['add', '--', ...preview.files], exec);
  if (!add.ok) return { ok: false, committed: false, files: preview.files, message: finalMessage, reason: 'git_add_failed', error: add.stderr.trim() };
  const commit = await git(root, ['commit', '-m', finalMessage, '--', ...preview.files], exec);
  if (!commit.ok) {
    return {
      ok: false, committed: false, files: preview.files, message: finalMessage,
      reason: 'git_commit_failed', error: (commit.stderr || commit.stdout).trim(),
    };
  }
  const sha = (await git(root, ['rev-parse', 'HEAD'], exec)).stdout.trim() || null;
  return { ok: true, committed: true, sha, files: preview.files, excluded: preview.excluded, message: finalMessage, subject: preview.subject };
}

/** Commits reachable from HEAD but not from `base`, newest first. */
export async function commitsSince(root, base, { exec = defaultExec } = {}) {
  if (!base) return [];
  const res = await git(root, ['log', '--format=%H%x09%s', `${base}..HEAD`], exec);
  if (!res.ok) return [];
  return res.stdout.split('\n').filter(Boolean).map((line) => {
    const [sha, ...subject] = line.split('\t');
    return { sha, subject: subject.join('\t') };
  });
}

export function buildPrArgs({ title, body, base = 'main', head, draft = false } = {}) {
  return [
    'pr', 'create',
    '--title', String(title ?? ''),
    '--body', String(body ?? ''),
    '--base', String(base || 'main'),
    ...(head ? ['--head', String(head)] : []),
    ...(draft ? ['--draft'] : []),
  ];
}

export function prTitleBody({ commits = [], files = [], sessionTitle = null } = {}) {
  const first = commits[0]?.subject || null;
  const title = String(first || sessionTitle || 'Session changes').replace(/\s+/g, ' ').slice(0, 72);
  const body = [
    '## Summary',
    ...(commits.length
      ? commits.slice(0, 20).map((c) => `- ${c.subject}`)
      : ['- Session changes']),
    '',
    '## Files',
    ...(files.length ? files.slice(0, 20).map((f) => `- ${f}`) : ['- (see the diff)']),
    '',
    '_Created by termux-code from this session._',
  ].join('\n');
  return { title, body };
}

/**
 * Open a PR only when the environment can actually do it. Every failure is a
 * concrete next step, not a generic error.
 */
export async function createPullRequest({
  root, title = null, body = null, base = 'main', head = null,
  commits = [], files = [], sessionTitle = null, exec = defaultExec,
} = {}) {
  const remote = await git(root, ['remote', 'get-url', 'origin'], exec);
  if (!remote.ok || !remote.stdout.trim()) {
    return { ok: false, reason: 'no_remote', message: 'No git remote named origin. Add one with `git remote add origin <url>`, then retry /pr.' };
  }
  const gh = await exec('gh', ['--version'], { cwd: root });
  if (!gh.ok) {
    return { ok: false, reason: 'gh_missing', message: 'GitHub CLI `gh` is not installed. Install it with `pkg install -y gh`, then run `gh auth login`.' };
  }
  const auth = await exec('gh', ['auth', 'status'], { cwd: root });
  if (!auth.ok) {
    return { ok: false, reason: 'gh_auth', message: '`gh` is not authenticated. Run `gh auth login`, then retry /pr.' };
  }
  let branch = head;
  if (!branch) {
    const b = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], exec);
    branch = b.stdout.trim();
  }
  if (!branch || branch === 'HEAD') {
    return { ok: false, reason: 'detached_head', message: 'HEAD is detached. Check out a branch before opening a PR.' };
  }
  const pushed = await git(root, ['ls-remote', '--exit-code', 'origin', `refs/heads/${branch}`], exec);
  if (!pushed.ok || !pushed.stdout.trim()) {
    return { ok: false, reason: 'not_pushed', message: `The branch \`${branch}\` is not on origin. Push it first: git push -u origin ${branch}` };
  }
  const generated = prTitleBody({ commits, files, sessionTitle });
  const finalTitle = title || generated.title;
  const finalBody = body || generated.body;
  const res = await exec('gh', buildPrArgs({ title: finalTitle, body: finalBody, base, head: branch }), { cwd: root, timeoutMs: 120_000 });
  if (!res.ok) {
    return { ok: false, reason: 'gh_failed', message: (res.stderr || res.stdout || 'gh pr create failed').trim(), title: finalTitle, body: finalBody };
  }
  const url = (res.stdout.match(/https?:\/\/\S+/) || [null])[0];
  return { ok: true, url, title: finalTitle, body: finalBody, branch, base };
}

export function worktreeSettings(config = {}) {
  const raw = config?.worktree;
  const enabled = raw === true || raw?.enabled === true;
  return {
    enabled,
    dir: typeof raw?.dir === 'string' && raw.dir ? raw.dir : path.join(os.homedir(), '.termux-code', 'worktrees'),
  };
}

export function worktreePath(sessionId, { home = os.homedir(), dir = null } = {}) {
  const id = String(sessionId || 'no-session').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64) || 'no-session';
  return path.join(dir || path.join(home, '.termux-code', 'worktrees'), id);
}

/** Create (or reuse) a fresh worktree for this session. */
export async function createWorktree({ root, sessionId, home = os.homedir(), dir = null, exec = defaultExec } = {}) {
  const repo = await git(root, ['rev-parse', '--show-toplevel'], exec);
  if (!repo.ok) return { ok: false, reason: 'not_git', message: 'Worktree mode needs a git repository.' };
  const top = repo.stdout.trim();
  const target = worktreePath(sessionId, { home, dir });
  if (top === path.resolve(target)) return { ok: true, reused: true, path: target, branch: null, repo: top };
  const list = await git(top, ['worktree', 'list', '--porcelain'], exec);
  if (list.ok && list.stdout.split('\n').some((line) => line === `worktree ${target}`)) {
    return { ok: true, reused: true, path: target, branch: null, repo: top };
  }
  const branch = `termux-code/${path.basename(target)}`;
  let added = await git(top, ['worktree', 'add', '-b', branch, target, 'HEAD'], exec);
  if (!added.ok) {
    // An existing branch is not an error: attach the worktree to it.
    added = await git(top, ['worktree', 'add', target, branch], exec);
  }
  if (!added.ok) {
    return { ok: false, reason: 'worktree_failed', message: (added.stderr || added.stdout).trim() || 'git worktree add failed.' };
  }
  return { ok: true, reused: false, path: target, branch, repo: top };
}

export async function cleanupWorktree({ root, sessionId, home = os.homedir(), dir = null, exec = defaultExec } = {}) {
  const repo = await git(root, ['rev-parse', '--show-toplevel'], exec);
  const top = repo.ok ? repo.stdout.trim() : root;
  const target = worktreePath(sessionId, { home, dir });
  const removed = await git(top, ['worktree', 'remove', '--force', target], exec);
  await git(top, ['worktree', 'prune'], exec);
  return removed.ok
    ? { ok: true, path: target, removed: true }
    : { ok: false, path: target, removed: false, message: (removed.stderr || removed.stdout).trim() || 'No such worktree.' };
}

export async function listWorktrees({ root, exec = defaultExec } = {}) {
  const res = await git(root, ['worktree', 'list', '--porcelain'], exec);
  if (!res.ok) return [];
  return res.stdout.split('\n\n').filter(Boolean).map((block) => {
    const lines = block.split('\n');
    const worktree = lines.find((l) => l.startsWith('worktree '))?.slice(9) || '';
    const branch = lines.find((l) => l.startsWith('branch '))?.slice(7) || null;
    const bare = lines.includes('bare');
    const detached = lines.includes('detached');
    return { path: worktree, branch, bare, detached };
  });
}

export function gitBranch(root, { exec = defaultExec } = {}) {
  return git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], exec).then((r) => r.stdout.trim() || null);
}

export function gitHead(root, { exec = defaultExec } = {}) {
  return git(root, ['rev-parse', 'HEAD'], exec).then((r) => (r.ok ? r.stdout.trim() : null));
}

export function gitBase(root, { exec = defaultExec } = {}) {
  return git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], exec)
    .then((r) => (r.ok ? r.stdout.trim().replace(/^origin\//, '') : 'main'));
}
