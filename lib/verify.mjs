/**
 * Plan-and-verify: after the agent changes files and says it's done, run
 * the project's own check (tests, else build) and hand any failure back
 * to the model to fix — before the turn ends, not after the user finds
 * out the hard way.
 *
 * detectVerifyCommand only picks commands the project itself declares
 * (package.json scripts, Makefile targets, standard test layouts). It
 * never invents one. The CLI still asks before the first run in a
 * session, like any other shell command.
 */

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, readFileSync, statSync, promises as fs } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';

/** Tools whose success means files on disk changed. */
export const WRITE_TOOLS = new Set([
  'write_file',
  'append_file',
  'edit_file',
  'multi_edit',
  'apply_patch',
  // Frontier surgery: these change the tree too, so the project's check runs
  // after them just as it does after an edit.
  'move_file',
  'delete_file',
  'download_file',
  'make_dir',
]);

/** True when a write tool's result says it actually wrote something. */
export function wroteFiles(name, result) {
  // A checkpoint SNAPSHOT writes only under .termux-code/ and returns
  // "Created checkpoint ..."; running the project's tests for that would make
  // the safety step cost a test run. Only its restore counts as a change.
  if (name === 'checkpoint') return /^Restored\b/.test(String(result ?? ''));
  return WRITE_TOOLS.has(name) && /^(Wrote|Appended|Edited|Created|Patched|Deleted|Moved|Downloaded|Restored)\b/.test(String(result ?? ''));
}

/** Paths a successful write tool call touched, for the changed-file list. */
export function pathsFromCall(call) {
  const a = call?.args || {};
  if (call?.name === 'apply_patch' && typeof a.patch === 'string') {
    const paths = [];
    let oldPath = null;
    for (const line of a.patch.split(/\r?\n/)) {
      const old = /^--- (?:a\/)?(\S+)/.exec(line);
      if (old) oldPath = old[1];
      const next = /^\+\+\+ (?:b\/)?(\S+)/.exec(line);
      if (next) {
        const p = next[1] === '/dev/null' ? oldPath : next[1];
        if (p && p !== '/dev/null') paths.push(p);
        oldPath = null;
      }
    }
    return [...new Set(paths)];
  }
  if (call?.name === 'move_file') return [a.from, a.to].filter((p) => typeof p === 'string' && p);
  return a.path ? [a.path] : [];
}

/** Read a file back after a write and confirm it actually landed.
 * Catches truncated saves: a write_file the loop believes is complete
 * can leave a half file (a cut-off reply), and nothing re-reads it
 * otherwise. Pure fs, no model. Returns { ok, chars, error }:
 *   ok    — the file exists and holds at least expectMinChars characters
 *   chars — characters on disk (0 when unreadable)
 *   error — null on success, else a one-line reason
 */
export async function verifyWrittenFile(file, { expectMinChars = 1 } = {}) {
  const target = String(file ?? '');
  let content;
  try {
    content = await fs.readFile(target, 'utf8');
  } catch (err) {
    return { ok: false, chars: 0, error: `could not read ${target} back: ${err?.code || err?.message || err}` };
  }
  const chars = content.length;
  if (chars < expectMinChars) {
    return { ok: false, chars, error: `${target} has only ${chars} characters, expected at least ${expectMinChars} — the write may have been truncated` };
  }
  return { ok: true, chars, error: null };
}

// Discovery is read-only and bounded: a project file can be a FIFO, symlink,
// or unexpectedly large. Never follow it or execute its contents here.
const MANIFEST_LIMIT = 256 * 1024;
const TEST_ENTRY_LIMIT = 2048;

async function readManifest(file) {
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > MANIFEST_LIMIT) return '';
    const bytes = Buffer.alloc(MANIFEST_LIMIT + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > MANIFEST_LIMIT) return '';
    return bytes.subarray(0, offset).toString('utf8');
  } catch {
    return '';
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

async function readJSON(file) {
  try { return JSON.parse(await readManifest(file)); }
  catch { return null; }
}

async function isRegularFile(file) {
  return fs.lstat(file).then(info => info.isFile(), () => false);
}

async function hasPythonTests(dir) {
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return false;
    const entries = await fs.opendir(dir);
    try {
      for (let n = 0; n < TEST_ENTRY_LIMIT; n++) {
        const entry = await entries.read();
        if (!entry) break;
        if (entry.isFile() && /^(?:test_.*|.*_test)\.py$/.test(entry.name)) return true;
      }
    } finally { await entries.close(); }
  } catch {}
  return false;
}

/** A relative path safe to interpolate into a detected check command. */
export function safeCheckPath(p) {
  const s = String(p ?? '').trim().replace(/^\.\//, '');
  if (!s || s.length > 220 || s.startsWith('/') || s.split('/').includes('..')) return null;
  return /^[A-Za-z0-9_][A-Za-z0-9_.\/-]*$/.test(s) ? s : null;
}

/** Regular files directly in dir whose names match, bounded and sorted. */
async function dirFiles(dir, re, limit = 20) {
  const out = [];
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return out;
    const entries = await fs.opendir(dir);
    try {
      for (let n = 0; n < TEST_ENTRY_LIMIT && out.length < limit; n++) {
        const entry = await entries.read();
        if (!entry) break;
        if (entry.isFile() && re.test(entry.name) && safeCheckPath(entry.name)) out.push(entry.name);
      }
    } finally { await entries.close(); }
  } catch {}
  return out.sort();
}

async function hasNodeTests(root) {
  // node:test layouts with no package.json (live ca 2026-12-16: src/store.test.mjs
  // existed, auto-verify fell back to syntax only and exit0'd failing tests).
  for (const sub of ['', 'src', 'test', 'tests', 'lib']) {
    try {
      const dir = sub ? path.join(root, sub) : root;
      if (!(await fs.lstat(dir)).isDirectory()) continue;
      const entries = await fs.opendir(dir);
      try {
        for (let n = 0; n < TEST_ENTRY_LIMIT; n++) {
          const entry = await entries.read();
          if (!entry) break;
          if (entry.isFile() && /\.test\.(mjs|cjs|js)$/.test(entry.name)) return true;
        }
      } finally { await entries.close(); }
    } catch {}
  }
  return false;
}

const PLACEHOLDER_TEST = /no test specified/i;

/**
 * A check definition that cannot fail: echo/printf/true/exit 0, or
 * an inline script that only prints / exits 0. Self-authored check
 * definitions ("test": "echo 'tests 5 pass 5'") verified a task
 * with a forged runner summary and no test ever running. Such a
 * script is not the project's check; detection falls through to
 * real test layouts.
 */
export function isTrivialCheckScript(script) {
  const cmd = String(script ?? '').trim();
  if (!cmd) return true;
  if (/^(?:echo|printf|true|:|exit\s+0)\b/.test(cmd)) return true;
  if (/^(?:sh|bash)\s+-c\s+["']?(?:echo|printf|true|exit\s+0)\b/.test(cmd)) return true;
  // Any env-prefixed inline script or `-p/--print` expression is a
  // self-authored output printer, not a project check definition.
  if (/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+(?:node|nodejs|python3?|py)\s+(?:-e|-c|-p|--eval|--print)\b/.test(cmd)) return true;
  const inline = /^(?:node|nodejs|python3?|py)\s+(-e|-c|-p|--eval|--print)\s*["']?([\s\S]*)$/.exec(cmd);
  if (inline) {
    const [, flag, body] = inline;
    if (flag === '-p' || flag === '--print') return true;
    // Only a real test API counts as a check definition: node:test,
    // require/import of assert, assert usage, describe/it/test, or
    // python's unittest/pytest. A script that merely imports fs or
    // prints a forged summary (require('fs'); console.log('1 test passed'))
    // is trivial.
    if (/node:test|node:assert|['"]assert['"]|(?:^|[^\w.$])assert\s*\(|assert\.[A-Za-z_$]|\b(?:describe|it|test)\s*\(|\b(?:pytest|unittest)\b/.test(body)) return false;
    return true;
  }
  return false;
}

/**
 * The project's own check command, or null. Order: an npm test script
 * (not the npm-init placeholder), an npm build/typecheck/lint script,
 * `make test`, pytest, node tests, cargo, go, then the obvious local
 * check for a plain-script project: py_compile the changed/root .py
 * files (a paygate-style config.py + st.py project has no test config,
 * live 2026-12-16/17: detection returned null, so no check could ever
 * verify and the turn ended "blocked / not verified"), node --check a
 * plain JS entry, sh -n a changed shell script. `changed` is the
 * turn's changed-file list when the caller has one; detection at
 * session start passes none and sees only what already exists.
 */
/** Snapshot of check definitions at session start. */
export async function checkDefinitionSnapshot(root) {
  const pkg = await readJSON(path.join(root, 'package.json')).catch(() => null);
  let mk = '';
  try { mk = await readManifest(path.join(root, 'Makefile')); } catch { /* none */ }
  const testRecipe = /^test\s*:[^\n]*(?:\n\t[^\n]*)*/m.exec(mk)?.[0] ?? null;
  return { scripts: pkg?.scripts ? { ...pkg.scripts } : null, testRecipe };
}
export function checkDefinitionTampered(before, after, prompt = '') {
  if (!before || !after) return false;
  // Exemption only when edit verb is adjacent to the check
  // definition itself; "fix bug so npm test passes" is not an
  // instruction to rewrite the test script. Trivial replacement
  // never exempt.
  const trivialAfter = ['test','typecheck','check','lint','build'].some((k) => after.scripts?.[k] && isTrivialCheckScript(after.scripts[k]));
  if (!trivialAfter && /\b(?:change|update|edit|rewrite|set)\b[^.]{0,40}\b(?:test\s+script|scripts?\.test|package\.json|makefile)\b/i.test(prompt)) return false;
  if (before.scripts) {
    for (const k of ['test','typecheck','check','lint','build']) {
      if (before.scripts[k] && before.scripts[k] !== after.scripts?.[k]) return true;
    }
  }
  if (before.testRecipe && before.testRecipe !== after.testRecipe) return true;
  return false;
}
const NESTED_SKIP = new Set(['node_modules', '.git', '.termux-code', 'dist', 'build', 'target', '__pycache__', '.venv', 'venv']);

/** Bounded nested-project discovery: pytest/tsc/npm/cargo/go below the
 * root (monorepo apps/, services/) the root-only scan used to miss,
 * falling back to syntax-only checks that prove nothing. */
export async function detectNestedVerifyCommands(root, changed = []) {
  const found = [];
  const changedList = (Array.isArray(changed) ? changed : []).map(String);
  const nearChanged = (dir) => changedList.some((f) => dir && f.startsWith(`${dir}/`));
  async function walk(dir, rel, depth) {
    if (depth > 4 || found.length > 24) return;
    let entries = [];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    const names = new Set(entries.map((e) => e.name));
    if (rel) {
      if (names.has('package.json')) {
        const pkg = await readJSON(path.join(dir, 'package.json')).catch(() => null);
        if (typeof pkg?.scripts?.test === 'string' && pkg.scripts.test.trim()
          && !PLACEHOLDER_TEST.test(pkg.scripts.test) && !isTrivialCheckScript(pkg.scripts.test)) {
          found.push({ dir: rel, command: `cd ${rel} && npm test`, kind: 'npm' });
        } else if (typeof pkg?.scripts?.typecheck === 'string' && pkg.scripts.typecheck.trim()) {
          found.push({ dir: rel, command: `cd ${rel} && npm run typecheck`, kind: 'tsc' });
        }
      }
      if (names.has('tsconfig.json')) {
        const srcFiles = await dirFiles(path.join(dir, 'src'), /\.tsx?$/, 5).catch(() => []);
        if (entries.some((e) => e.isFile() && /\.tsx?$/.test(e.name)) || srcFiles.length) {
          found.push({ dir: rel, command: `cd ${rel} && npx tsc --noEmit`, kind: 'tsc' });
        }
      }
      if (entries.some((e) => e.isFile() && (/^test_.*\.py$/.test(e.name) || /_test\.py$/.test(e.name)))) {
        found.push({ dir: rel, command: `python -m pytest -q ${rel}`, kind: 'pytest' });
      }
      if (names.has('Cargo.toml')) found.push({ dir: rel, command: `cd ${rel} && cargo test`, kind: 'cargo' });
      if (names.has('go.mod')) found.push({ dir: rel, command: `cd ${rel} && go test ./...`, kind: 'go' });
    }
    for (const e of entries) {
      if (!e.isDirectory() || NESTED_SKIP.has(e.name) || e.name.startsWith('.')) continue;
      await walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name, depth + 1);
    }
  }
  await walk(root, '', 0);
  // Changed-file proximity first, then shallowest.
  found.sort((a, b) => Number(nearChanged(b.dir)) - Number(nearChanged(a.dir))
    || a.dir.split('/').length - b.dir.split('/').length);
  return [...new Map(found.map((f) => [f.command, f])).values()];
}

/** Weak checks are not Done evidence: syntax-only, trivial, smoke-only. */
export function isWeakCheckCommand(command, output = '') {
  const cmd = String(command ?? '').trim();
  if (!cmd) return true;
  if (isSyntaxOnlyCommand(cmd) || isTriviallyTrueCommand(cmd)) return true;
  if (/\bsmoke\b/i.test(cmd)) return true;
  const out = String(output ?? '');
  const testLines = out.split('\n').filter((l) => /\b(?:ok|pass|✓|✔)\b/i.test(l) && /test|smoke/i.test(l));
  if (testLines.length && testLines.every((l) => /smoke/i.test(l))) return true;
  return false;
}

const SCRIPT_TESTISH = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const SCRIPT_PATH_RE = /^(?:\.\/)?[A-Za-z0-9_][A-Za-z0-9_.\/-]*$/;

/** True when the prompt itself asks for tests or a test command. */
export function promptRequestsTests(prompt = '') {
  return /\b(?:tests?|test suite|npm test|node --test|pytest|go test|cargo test)\b/i.test(String(prompt ?? ''));
}

/**
 * The command the user asked for when a prompt says to write a script and run
 * it ("Write a short node script to t.js ... Then run it"). Null when the
 * prompt asks for tests or does not name a runnable script. Never invents a
 * script name. files are the task's named deliverables.
 */
export function scriptRunCommandForPrompt(prompt = '', files = []) {
  const text = String(prompt ?? '');
  if (!text.trim() || promptRequestsTests(text)) return null;
  const safe = (f) => {
    const s = String(f ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!s || SCRIPT_TESTISH.test(s) || !SCRIPT_PATH_RE.test(s) || s.split('/').includes('..')) return '';
    return s;
  };
  const mentionsRun = /\b(?:run|execute)\s+(?:it|(?:the|that|this)\s+(?:script|program|file|code))\b/i.test(text);
  if (!mentionsRun) return null;
  const extRe = /\.(?:js|mjs|cjs|py|sh)$/i;
  const named = [...text.matchAll(/\b([A-Za-z0-9_][A-Za-z0-9_.\/-]*\.(?:js|mjs|cjs|py|sh))\b/gi)].map((m) => m[1]);
  const fromFiles = (Array.isArray(files) ? files : []).map(safe).filter((f) => f && extRe.test(f));
  const fromPrompt = named.map(safe).filter((f) => f && extRe.test(f));
  const file = fromFiles[0] || fromPrompt[0] || '';
  if (!file) return null;
  const lower = file.toLowerCase();
  if (lower.endsWith('.py')) return `python3 ${file}`;
  if (lower.endsWith('.sh')) return `bash ${file}`;
  return `node ${file}`;
}

/** True only when package.json declares a real npm test script. */
export function npmTestUsable(root) {
  if (!root) return false;
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const t = pkg?.scripts?.test;
    return typeof t === 'string' && Boolean(t.trim())
      && !/no test specified|^\s*(?:true|exit 0|echo\b)/i.test(t);
  } catch {
    return false;
  }
}

/**
 * Pick the check for this task: the requested script run first; otherwise a
 * real project check. An npm test command is never kept when package.json has
 * no real test script. This stops a simple script task from inventing npm test.
 */
export function chooseTaskCheckCommand({ prompt = '', root = null, configured = '', detected = '', files = [] } = {}) {
  const script = scriptRunCommandForPrompt(prompt, files);
  if (script && !promptRequestsTests(prompt)) return script;
  const configuredText = String(configured ?? '').trim();
  if (configuredText) {
    // An explicit configured check stays unless this task asked for a script
    // run above (then the script command already won).
    return configuredText;
  }
  const detectedText = String(detected ?? '').trim();
  if (detectedText) {
    if (/^(?:npm test|npm run test)$/.test(detectedText) && (!root || !npmTestUsable(root))) return script || null;
    return detectedText;
  }
  return script || null;
}

export async function detectVerifyCommand(root, changed = []) {
  const pkg = await readJSON(path.join(root, 'package.json'));
  if (pkg?.scripts) {
    const s = pkg.scripts;
    if (typeof s.test === 'string' && s.test.trim() && !PLACEHOLDER_TEST.test(s.test) && !isTrivialCheckScript(s.test)) return 'npm test';
    for (const name of ['typecheck', 'check', 'lint', 'build']) {
      if (typeof s[name] === 'string' && s[name].trim() && !isTrivialCheckScript(s[name])) return `npm run ${name}`;
    }
  }
  try {
    const mk = await readManifest(path.join(root, 'Makefile'));
    if (/^test\s*:/m.test(mk) && !/^test\s*:\s*\n\s*@?(?:echo|printf|true)\b/m.test(mk)) return 'make test';
  } catch {
    /* no Makefile */
  }
  if (
    (await isRegularFile(path.join(root, 'pytest.ini'))) ||
    /pytest/.test(await readManifest(path.join(root, 'pyproject.toml'))) ||
    (await hasPythonTests(root)) ||
    (await hasPythonTests(path.join(root, 'tests'))) ||
    (await hasPythonTests(path.join(root, 'test')))
  ) {
    return 'python -m pytest -q';
  }
  if (await hasNodeTests(root)) return 'node --test';
  if (await isRegularFile(path.join(root, 'Cargo.toml'))) return 'cargo test';
  if (await isRegularFile(path.join(root, 'go.mod'))) return 'go test ./...';
  const nested = await detectNestedVerifyCommands(root, changed).catch(() => []);
  if (nested.length) return nested[0].command;
  const changedSafe = [...new Set((changed ?? []).map(safeCheckPath).filter(Boolean))];
  const changedPy = changedSafe.filter((f) => f.endsWith('.py'));
  if (changedPy.length) return `python -m py_compile ${changedPy.slice(0, 20).join(' ')}`;
  const rootPy = await dirFiles(root, /\.py$/);
  if (rootPy.length) return `python -m py_compile ${rootPy.join(' ')}`;
  const changedJs = changedSafe.filter((f) => /\.(?:mjs|cjs|js)$/.test(f));
  if (changedJs.length) return `node --check ${changedJs[0]}`;
  for (const entry of ['main.js', 'app.js', 'index.js', 'server.js', 'main.mjs', 'app.mjs', 'index.mjs', 'server.mjs']) {
    if (await isRegularFile(path.join(root, entry))) return `node --check ${entry}`;
  }
  const changedSh = changedSafe.filter((f) => f.endsWith('.sh'));
  if (changedSh.length) return `sh -n ${changedSh[0]}`;
  return null;
}

/** Primary check plus full-suite rerun commands for the final gate:
 * a focused pass at the end is not the whole suite passing. */
export async function detectVerifyCommands(root, changed = []) {
  const primary = await detectVerifyCommand(root, changed).catch(() => null);
  const nested = await detectNestedVerifyCommands(root, changed).catch(() => []);
  const all = [primary, ...nested.map((n) => n.command)].filter(Boolean);
  return [...new Set(all)].filter((c) => !isWeakCheckCommand(c));
}

export async function fullSuiteCommand(root, changed = []) {
  const commands = await detectVerifyCommands(root, changed);
  return commands.find((c) => /npm test|pytest|node --test|cargo test|go test|make test/.test(c)) || commands[0] || null;
}

/**
 * Fallback checks when the detected command cannot run at all on this
 * device: pytest not installed (common on a phone), or `python` absent
 * where only `python3` exists (or the reverse). These are runner
 * problems, not test failures, so the finish path tries the fallback
 * instead of ending blocked/not verified. Returns candidate commands
 * in order; the caller accepts the first that exits 0 with real
 * evidence (a unittest run of 0 tests is not evidence).
 */
export function verifyFallbackCommands(command, output, changed = []) {
  const cmd = String(command ?? '').trim();
  const text = String(output ?? '');
  const out = [];
  const changedPy = [...new Set((changed ?? []).map(safeCheckPath).filter(Boolean))]
    .filter((f) => f.endsWith('.py'));
  if (/No module named pytest/.test(text)) {
    out.push('python -m unittest discover -v');
    if (changedPy.length) out.push(`python -m py_compile ${changedPy.slice(0, 20).join(' ')}`);
  }
  if (/^(?:python3?|pytest): (?:command )?not found|No such file or directory.*\bpython3?\b/m.test(text) ||
      (exitCodeOf(text) === 127 && /\bpython3?\b/.test(text))) {
    if (/^python3\b/.test(cmd)) out.push(cmd.replace(/^python3\b/, 'python'));
    else if (/^python\b/.test(cmd)) out.push(cmd.replace(/^python\b/, 'python3'));
    else if (/^pytest\b/.test(cmd)) out.push(cmd.replace(/^pytest\b/, 'python3 -m pytest'));
  }
  return [...new Set(out)].filter((c) => c && c !== cmd);
}

/** Parse "exit N" from tools.mjs run() output. */
export function exitCodeOf(output) {
  const m = String(output ?? '').match(/^exit (\d+)\r?(?:\n|$)/);
  if (m) return Number(m[1]);
  return /timed out/i.test(String(output)) ? 124 : 1;
}

/** Keep the useful end of a long test log: failures print last. */
export function tailForModel(output, limit = 6000) {
  const s = String(output ?? '');
  if (s.length <= limit) return s;
  return `… (${s.length - limit} earlier characters omitted)\n` + s.slice(-limit);
}

/** The message that sends a failure back to the model. */
export function failureMessage(command, output, attempt, maxAttempts, changed) {
  return [
    `[verify] \`${command}\` failed (exit ${exitCodeOf(output)}) after your changes to ${[...changed].join(', ') || 'the project'}. Attempt ${attempt} of ${maxAttempts}.`,
    '',
    tailForModel(output),
    '',
    'Read the failure, fix the cause in the code, and stop when done; the check runs again automatically.',
    'If this failure is unrelated to your change (it was already failing), say so in one line instead of changing unrelated code.',
  ].join('\n');
}

/**
 * The message that sends a timed-out check back to the model for one repair
 * attempt. A timeout is not an assertion failure: the check was still
 * running, so the model gets the diagnosis (what ran, how long, what the
 * last output was) instead of being told to retry the same command.
 * Live 2026-12-10: a raw HTTP test hung because the server only answered
 * on socket `end`, and the model misdiagnosed it for the rest of the run —
 * it had never been told the process was still running with no new output.
 * Live 2026-12-11 (t9-r6): the model was told the server never closes and
 * still blamed the test client, editing the test to close connections
 * instead of fixing the server. So the hang hint now names the deadlock
 * (socket `end` never fires under keep-alive), the fix (answer on
 * request-complete, in the `data` handler), and where it belongs
 * (the server, not the test).
 */
export function timeoutDiagnosisMessage(command, output, attempt, maxAttempts) {
  const text = String(output ?? '');
  const secs = /^Command timed out after (\d+)s\./.exec(text)?.[1] ?? '?';
  const lines = text.split('\n').filter((l) => l.trim()).length;
  const startedServer = /\b(listening on|server (?:running|started)|listening at)\b/i.test(text);
  const hangHint = startedServer
    ? 'The process had started a server and was still running with no new output. A test that starts a server usually hangs because the server never closes: keep-alive connections stay open and the runner waits forever. If no response ever arrived, the server is not answering at all: a raw socket server that only answers on socket `end` deadlocks, because a keep-alive client never closes the socket, so `end` never fires and the client waits for a response forever. Fix the server, not the test: answer as soon as the request is complete (header block received, plus Content-Length bytes of body for a POST) by handling the request in the `data` handler behind a request-complete check, instead of waiting for `end`. Do not fix this by editing the test to close connections or destroy the request. Also check that the server ends its responses, closes idle sockets, and that the test awaits server.close() (or the equivalent) before finishing.'
    : 'The process was still running with no new output when it was stopped. Do not just rerun the same command with a longer timeout: find what it was waiting on (a server that never closes, a prompt waiting for input, a network call with no timeout) and fix that.';
  return [
    `[verify] \`${command}\` timed out after ${secs}s (attempt ${attempt} of ${maxAttempts}). The check never finished, so there is no pass/fail to repair — diagnose the hang instead.`,
    '',
    `Diagnosis: ${lines} output line(s) captured, last output shown below. ${hangHint}`,
    '',
    tailForModel(text),
    '',
    'Fix the cause in the code, then the check runs again automatically. If you change nothing, the same check will time out again and the turn ends unverified.',
  ].join('\n');
}

/**
 * A plain local check the model ran itself: `python st.py`,
 * `python -m unittest`, `python -m py_compile x.py`, `node --check
 * app.js`, `sh -n run.sh`, or a loopback HTTP probe
 * (`curl -sf http://127.0.0.1:8123/health`). Live 2026-12-16/17: a
 * paygate-style Python project ran its script check successfully and
 * the finish path still ended "blocked / no tests verified" because
 * none of these shapes counted as verification. Conservative: one
 * plain command, relative paths only, a real exit line, failure
 * markers in the output override a zero exit, and a unittest run of
 * zero tests is not evidence.
 */
/** A safe relative file path for shell test/wc checks (no spaces, quotes or ..). */
const SHELL_CHECK_PATH = String.raw`(?:\.\/)?[A-Za-z0-9_][A-Za-z0-9_.\/-]*`;
const SHELL_TEST_RE = new RegExp(`^test\\s+-[efsdrwx]\\s+${SHELL_CHECK_PATH}$`);
const SHELL_WC_RE = new RegExp(`^wc\\s+-l\\s+<\\s+${SHELL_CHECK_PATH}$`);
/**
 * Conservative evidence for a plain file check the planner or model ran:
 * `test -s hello.txt`, `test -s hello.txt && wc -l < hello.txt`, or two
 * `test` clauses joined by `&&`. A fallback (`|| echo ...`), a pipeline,
 * `true`, or a path outside the workspace is not proof and returns false.
 */
function isPlainShellFileCheck(cmd) {
  if (!cmd || cmd.length > 300 || /[|;`$()]/.test(cmd) || cmd.includes('||')) return false;
  const parts = cmd.split(/\s+&&\s+/).map((s) => s.trim());
  if (!parts.length || parts.length > 3) return false;
  if (!SHELL_TEST_RE.test(parts[0])) return false;
  for (const part of parts) {
    if (SHELL_TEST_RE.test(part) || SHELL_WC_RE.test(part)) continue;
    return false;
  }
  for (const part of parts) {
    for (const m of part.matchAll(new RegExp(SHELL_CHECK_PATH, 'g'))) {
      if (m[0].split('/').includes('..')) return false;
    }
  }
  return true;
}

/** True when the command has a conservative local-check shape. */
export function isLocalCheckCommand(command) {
  return localCheckStatus(command, 'exit 0\n') !== null;
}

/** First safe local check from the durable plan notes, or null. */
export function plannedLocalCheck(notes = {}) {
  const candidates = [
    notes?.checkCommand,
    ...(Array.isArray(notes?.checks) ? notes.checks : []),
    ...(Array.isArray(notes?.steps) ? notes.steps.map((s) => s?.check) : []),
  ];
  for (const c of candidates) {
    const cmd = String(c ?? '').trim();
    if (cmd && isLocalCheckCommand(cmd)) return cmd;
  }
  return null;
}

/** True when the command only parses syntax and never executes behavior. */
export function isSyntaxOnlyCommand(command) {
  const cmd = String(command ?? '').trim();
  if (!cmd || cmd.length > 400) return false;
  const cd = /^cd ([A-Za-z0-9_][A-Za-z0-9_.\/-]*) && (.+)$/.exec(cmd);
  if (cd && !cd[1].split('/').includes('..')) return isSyntaxOnlyCommand(cd[2].trim());
  const rel = String.raw`(?:\.\/)?[A-Za-z0-9_][A-Za-z0-9_.\/-]*`;
  const jsRe = new RegExp(`^(?:node --check|sh -n|bash -n) ${rel}\\.(?:mjs|cjs|js|sh)$`);
  const pyRe = /^python3? -m py_compile\b[ A-Za-z0-9_.\/-]*$/;
  const parts = cmd.split(/\s*&&\s*/).map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => jsRe.test(part) || pyRe.test(part));
}

/**
 * Audit 500 trivially-true check: `true`, `echo PASS`, `:`,
 * `exit 0`, `printf ok` (and && / ; chains of only those)
 * prove nothing about the work, yet a recorded passed
 * true/echo-PASS check verified and progressed autopilot
 * cycles. Such a command is never progress or verification
 * evidence. A real check beside it still counts.
 *
 * Audit 501: inline noops and read-only probes are the same
 * class — `node -e "process.exit(0)"`, `python -c "pass"`,
 * `ls`, `pwd`, `test -f x`, `[ -f x ]` exit 0 without
 * checking the work. An inline eval that asserts/reads/
 * imports the work is a real check and stays evidence.
 * Bare/dir ls is a probe; ls naming deliverable files is a
 * recorded existence check bound to the work.
 */
function isInlineNoop501(part) {
  const m = /^(?:node|nodejs|deno)\s+(?:-e|--eval)\s+(.+)$/.exec(part)
    || /^python3?\s+-c\s+(.+)$/.exec(part)
    || /^(?:ruby|perl)\s+-e\s+(.+)$/.exec(part);
  if (!m) return false;
  const body = m[1].trim().replace(/^["']|["']$/g, '').trim();
  // Audit 502: import/require alone checks nothing —
  // 'python -c "import sys; sys.exit(0)"' and
  // 'node -e "require(fs)"' verified. Strip import/require
  // declarations and exit/pass/print statements; if nothing
  // substantive remains it is a noop. An inline assert/read
  // bound to the work (assert, readFileSync(...).includes,
  // existsSync, open(...).read) remains and stays evidence.
  const rest = body
    .replace(/\bimport\s+[\w.,\s]+?(?:from\s+['"][^'"]+['"])?(?=;|$)/g, '')
    .replace(/\bfrom\s+[\w.]+\s+import\s+[\w,() ]+?(?=;|$)/g, '')
    .replace(/\b(?:const|let|var)\s+[\w{}$,\s:]+\s*=\s*require\([^)]*\)/g, '')
    .replace(/\brequire\([^)]*\)\s*(?=\.?\s*(?:;|$))/g, (mm) => (mm.includes('.') && !/require\([^)]*\)\s*$/.test(mm.trim()) ? mm : ''))
    .replace(/\b(?:process\.exit|sys\.exit|exit)\s*\(\s*0\s*\)/g, '')
    .replace(/\b(?:console\.log|print|puts)\s*\([^)]*\)/g, '')
    .replace(/\bpass\b/g, '')
    .replace(/[;\s]+/g, ' ').trim();
  if (!rest) return true;
  if (/\b(?:assert|expect|readFile|read_file|existsSync|open|unittest|pytest|test|check|verify)\b/.test(body)
    && /\b(?:assert|expect|readFile|existsSync|open|unittest|pytest)\b/.test(rest)) return false;
  return /^(?:true|;|\s)+;?$/.test(body);
}
export function isTriviallyTrueCommand(command) {
  const cmd = String(command ?? '').trim();
  if (!cmd) return true; // a passed check naming no command proves nothing
  const cd = /^cd [A-Za-z0-9_][A-Za-z0-9_.\/-]* && (.+)$/.exec(cmd);
  if (cd) return isTriviallyTrueCommand(cd[1].trim());
  // Audit 502: split outside quotes only — 'python -c
  // "import sys; sys.exit(0)"' split at the inner ';' and
  // neither half read as the inline noop it is.
  const parts = [];
  {
    let cur = ''; let quote = null;
    for (let i = 0; i < cmd.length; i += 1) {
      const ch = cmd[i];
      if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === ';' || (ch === '&' && cmd[i + 1] === '&')
        || (ch === '|' && cmd[i + 1] === '|')) {
        if (ch !== ';') i += 1;
        parts.push(cur.trim()); cur = ''; continue;
      }
      cur += ch;
    }
    parts.push(cur.trim());
  }
  const cleanParts = parts.filter(Boolean);
  // Audit 503 trivial grep / system ls: 'grep -q . out.txt',
  // 'grep -q x out.txt' (one-char/dot pattern matches
  // anything) and 'ls /etc' (system dir listing) prove
  // nothing about the work. Bound grep for a real token and
  // ls of a named deliverable stay evidence.
  const trivial503 = (part) => {
    const g = /^grep\s+(?:-\S+\s+)*['"]?([^\s'"]+)['"]?\s+\S+$/.exec(part);
    if (g && (g[1].length <= 2 || /^[.^$*+]+$/.test(g[1]))) return true;
    if (/^ls(?:\s+-\S+)*\s+\/(?:etc|usr|var|bin|sbin|proc|sys|dev|root|home|tmp|opt|lib)\/?$/.test(part)) return true;
    return false;
  };
  return cleanParts.length > 0 && cleanParts.every((part) => trivial503(part) ||
    /^(?:true|:|exit\s+0|echo(?:\s+.*)?|printf(?:\s+.*)?|test\s+(?:true|-n\s+\S+|-[efdsrwx]\s+\S+)|(?:\[\[?\s*-[efdsrwx]\s+\S+\s*\]\]?)|(?:\[\s*true\s*\])|ls(?:\s+-\S+)*(?:\s+(?:\.|\.\/|\/|~|[A-Za-z0-9_-]+\/?))?|pwd|whoami|hostname|date|id|uname(?:\s+.*)?|stat\s+\S+|file\s+\S+|which\s+\S+|printenv(?:\s+\S+)?|(?:cat|head|tail|less|more)(?:\s+-\S+(?:\s+\d+)?)*\s+\S+)$/.test(part)
    || isInlineNoop501(part));
}

/**
 * Audit 501 recorded executed check: command + recorded pass
 * (status passed, or exit/exitCode 0) bound to real work —
 * not grounding, not syntax-only, not trivial/read-only/
 * inline-noop. A self-attested verification:'passed' string,
 * laneEvidence {id, ok:true}, or finishCheck {ok:true} with
 * no recorded check is no evidence.
 */
// Audit 504 root-bound ls/grep: 'ls nonexistent.txt' and
// 'grep TOKEN /etc/passwd' recorded passed verified nothing
// about the work. An ls/grep check is evidence only when
// every named target exists as a regular file under the
// objective root; in-root ls/grep of a real file stays.
function boundRegularFile504(root, name) {
  const clean = String(name).replace(/^['"]|['"]$/g, '');
  // No objective root known: a relative target cannot be
  // judged against cwd (the turn workspace may be elsewhere;
  // runTurn now threads metrics.root). An absolute target
  // still binds to cwd, so grep /etc/passwd never verifies.
  if (!root && !path.isAbsolute(clean)) return true;
  const base = path.resolve(root || process.cwd());
  const abs = path.resolve(base, clean);
  if (abs === base || !abs.startsWith(base + path.sep)) return false;
  try { return statSync(abs).isFile(); } catch { return false; }
}
function lsGrepBound504(command, root) {
  const ls = /^ls\s+(.+)$/.exec(command);
  if (ls) {
    const targets = ls[1].split(/\s+/).filter((x) => x && !x.startsWith('-'));
    return targets.length > 0 && targets.every((t) => boundRegularFile504(root, t));
  }
  const grep = /^grep\s+(.+)$/.exec(command);
  if (grep) {
    const words = grep[1].split(/\s+/).filter(Boolean);
    const positional = [];
    for (let i = 0; i < words.length; i += 1) {
      if (words[i].startsWith('-')) {
        if (/^-(?:e|f|A|B|C|m)$/.test(words[i])) i += 1;
        continue;
      }
      positional.push(words[i]);
    }
    const files = positional.slice(1);
    return files.length > 0 && files.every((t) => boundRegularFile504(root, t));
  }
  return true;
}
export function isRecordedPassedCheck(check, opts = {}) {
  const root504 = opts && typeof opts === 'object' ? opts.root : null;
  if (!check || typeof check !== 'object') return false;
  const command = String(check.command || '').trim();
  if (!command) return false;
  const exit = check.exitCode ?? check.exit ?? check.code;
  if (exit !== undefined && exit !== null && Number(exit) !== 0) return false;
  // Audit 503: status:'failed' with exitCode 0 is neither
  // verified nor progress — the recorded failure wins.
  if (/^(?:failed|fail|error|errored)$/i.test(String(check.status ?? ''))
    || check.passed === false || check.ok === false) return false;
  const passed = check.status === 'passed' || check.passed === true
    || (exit !== undefined && exit !== null && Number(exit) === 0);
  if (!passed) return false;
  // Audit 502 vacuous runner output: 'npm test' recorded
  // with output 'pass 0' / '# pass 0' / '0 passing' ran zero
  // tests and verified. Output pass count must be >0 when
  // the output states one; no stated count (real npm test
  // status-only record) stays evidence.
  const out502 = [check.output, check.stdout, check.result, check.summary]
    .filter((x) => typeof x === 'string').join('\n');
  if (out502) {
    const counts = [
      ...out502.matchAll(/\bpass(?:ed|ing)?\s*[:=]?\s*(\d+)\b/gi),
      ...out502.matchAll(/\b(\d+)\s+(?:passed|passing|tests?\s+passed)\b/gi),
      ...out502.matchAll(/^(?:#|ℹ)\s*pass\s+(\d+)\s*$/gim),
      ...out502.matchAll(/\bRan\s+(\d+)\s+tests?\b/gi),
      ...out502.matchAll(/\btests?\s*[:=]\s*(\d+)\b/gi),
    ].map((mm) => Number(mm[1]));
    if (counts.length && !counts.some((n) => n > 0)) return false;
    // Audit 503: pass>0 beside fail>0 vetoes even at exit 0
    // ('npm test' pass 10 fail 2 / node '# pass 5 # fail 1').
    const failCounts = [
      ...out502.matchAll(/\bfail(?:ed|ing|ures?)?\s*[:=]?\s*(\d+)\b/gi),
      ...out502.matchAll(/\b(\d+)\s+(?:failed|failing|failures?)\b/gi),
      ...out502.matchAll(/^(?:#|ℹ)\s*fail\s+(\d+)\s*$/gim),
    ].map((mm) => Number(mm[1]));
    if (failCounts.some((n) => n > 0)) return false;
    // Audit 504: a FAIL / cross-mark line vetoes even with
    // no stated count ('FAIL tests/x.test.mjs', cross-mark
    // parser) at exit 0. 'fail 0' stays a pass.
    if (/^\s*(?:FAIL|\u2717|\u2718|\u00d7)\b/m.test(out502)
      || /^\s*(?:\u2717|\u2718)\s+\S/m.test(out502)) return false;
    if (/\bno tests?\b|\b0 tests?\b/i.test(out502) && !counts.some((n) => n > 0)) return false;
  }
  return !/^grounding check\b/i.test(command)
    && !isWeakCheckCommand(command, out502)
    && lsGrepBound504(command, root504);
}
export function hasRecordedPassedCheck(checks, opts = {}) {
  return (Array.isArray(checks) ? checks : [])
    .some((c) => isRecordedPassedCheck(c, opts));
}
/** Recorded finish-check evidence: ok PLUS checked files /
 *  script runs / a recorded passed check. ok alone is not. */
export function finishCheckEvidence(finishCheck, summaryChecks = [], opts = {}) {
  if (!finishCheck || finishCheck.ok !== true) return null;
  // Audit 502: checkedFiles naming a nonexistent file and
  // scriptRuns of bare strings ('x') verified. Checked files
  // must exist (root/artifactExists/cwd); script runs must
  // be structured records (file/command + exit 0, not timed
  // out) — the real gate shape {file, exitCode, timedOut}.
  // Audit 503: checked files / script runs bind to the
  // objective root — an existing file OUTSIDE root
  // (/etc/passwd, ../etc/passwd) and a scriptRun naming a
  // nonexistent script verify nothing. Files that exist
  // under root stay evidence.
  const root503 = path.resolve(opts.root || finishCheck.root || process.cwd());
  // Audit 504: checkedFiles '.'/'lib' (directories) and
  // scriptRuns README.md/package.json verified. Checked
  // files must be regular files under root; a script run
  // must name a regular script-like file (script extension
  // or executable) under root. The 503 package.json
  // scriptRuns expectation flips deliberately.
  const boundRegular504 = (name) => {
    const abs = path.resolve(root503, String(name));
    if (abs === root503 || !abs.startsWith(root503 + path.sep)) return false;
    if (typeof opts.artifactExists === 'function') {
      try { if (!opts.artifactExists(name)) return false; } catch { return false; }
    }
    try { return statSync(abs).isFile(); } catch { return false; }
  };
  const boundScript504 = (name) => {
    if (!boundRegular504(name)) return false;
    if (/\.(?:mjs|cjs|js|ts|mts|cts|sh|bash|zsh|py|rb|pl|php)$/i.test(String(name))) return true;
    try {
      const abs = path.resolve(root503, String(name));
      return !path.basename(abs).includes('.') && Boolean(statSync(abs).mode & 0o111);
    } catch { return false; }
  };
  if (Array.isArray(finishCheck.checkedFiles) && finishCheck.checkedFiles.length) {
    const names = finishCheck.checkedFiles
      .map((f) => (typeof f === 'string' ? f : f?.path || f?.file || ''))
      .map((f) => String(f).trim()).filter(Boolean);
    if (names.length && names.every((n) => boundRegular504(n))) {
      return 'deterministic finish check';
    }
  }
  if (Array.isArray(finishCheck.scriptRuns) && finishCheck.scriptRuns.length) {
    const structured = finishCheck.scriptRuns.some((r) => {
      if (!r || typeof r !== 'object') return false;
      if (r.timedOut === true) return false;
      const exit = r.exitCode ?? r.exit ?? r.code;
      if (exit === undefined || exit === null || Number(exit) !== 0) return false;
      if (typeof r.file === 'string' && r.file.trim()) return boundScript504(r.file.trim());
      if (typeof r.script === 'string' && r.script.trim()) return boundScript504(r.script.trim());
      return isRecordedPassedCheck(r, { root: root503 });
    });
    if (structured) return 'deterministic finish check';
  }
  if (isRecordedPassedCheck(finishCheck.check, { root: root503 })
    || hasRecordedPassedCheck(finishCheck.checks, { root: root503 })
    || hasRecordedPassedCheck(summaryChecks, { root: root503 })) {
    return 'deterministic finish check';
  }
  return null;
}

/**
 * Audit 500 deterministic-lane registry: verified_answer
 * paired with ANY lane string ('x', laneEvidence
 * {id:'fake-lane'}) verified. Audit 501: a known lane is
 * evidence only with a RECORDED executed check (summaryChecks
 * recorded pass, or a recorded check embedded in the lane
 * evidence). verification:'passed' / ok:true alone — the
 * audit500 assertion — is self-attested and no longer counts;
 * npm test passed + known lane + recorded check still does.
 */
export const KNOWN_DETERMINISTIC_LANES = new Set([
  'local-money', 'cc-guard', 'cc-script', 'business-money',
  'rename', 'long-form', 'mechanical-lane', 'big-task', 'swarm',
]);
export function deterministicLaneEvidenceId({
  deterministicLane = null, laneEvidence = null, finishCheck = null,
  verification = null, summaryChecks = [], root = null, artifactExists = null,
} = {}) {
  void verification; // self-attested string, never evidence (501)
  const checks = Array.isArray(summaryChecks) ? summaryChecks : [];
  const recordedCheck = hasRecordedPassedCheck(checks, { root });
  for (const candidate of [deterministicLane, laneEvidence]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      const id = candidate.trim();
      if (KNOWN_DETERMINISTIC_LANES.has(id) && recordedCheck) return id;
    } else if (candidate && typeof candidate === 'object'
      && candidate.ok !== false) {
      const id = candidate.id || candidate.name || candidate.command;
      const ownRecorded = isRecordedPassedCheck(candidate.check, { root })
        || hasRecordedPassedCheck(candidate.checks, { root })
        || (candidate.command && isRecordedPassedCheck(candidate, { root }));
      if (typeof id === 'string' && KNOWN_DETERMINISTIC_LANES.has(id.trim())
        && (recordedCheck || ownRecorded)) return id.trim();
    }
  }
  return finishCheckEvidence(finishCheck, checks, { root, artifactExists });
}

/**
 * Passed/skipped counts from a runner summary, or null. Node
 * (ℹ pass/skipped), jest/vitest (Tests: line), pytest
 * ("1 passed, 99 skipped"), unittest (Ran N + skipped=).
 */
function skipCounts(text) {
  const lastCount = (re) => {
    const all = [...text.matchAll(re)];
    return all.length ? Number(all[all.length - 1][1]) : null;
  };
  const nodePass = lastCount(/^(?:ℹ|#)\s+pass\s+(\d+)\s*$/gim);
  if (nodePass !== null) {
    const skipped = (lastCount(/^(?:ℹ|#)\s+skipped\s+(\d+)\s*$/gim) || 0)
      + (lastCount(/^(?:ℹ|#)\s+todo\s+(\d+)\s*$/gim) || 0)
      + (lastCount(/^(?:ℹ|#)\s+cancelled\s+(\d+)\s*$/gim) || 0);
    return { passed: nodePass, skipped };
  }
  const testsLines = [...text.matchAll(/^Tests\s*:?\s*(.*)$/gim)];
  if (testsLines.length) {
    const line = testsLines[testsLines.length - 1][1];
    const passed = /(\d+)\s+passed/i.exec(line);
    if (passed) {
      const skipped = /(\d+)\s+(?:skipped|todo)/i.exec(line);
      return { passed: Number(passed[1]), skipped: skipped ? Number(skipped[1]) : 0 };
    }
  }
  const ran = /Ran (\d+) tests?/.exec(text);
  const unittestSkipped = /skipped=(\d+)/.exec(text);
  if (ran && unittestSkipped) {
    return { passed: Math.max(0, Number(ran[1]) - Number(unittestSkipped[1])), skipped: Number(unittestSkipped[1]) };
  }
  const passed = lastCount(/\b(\d+)\s+passed\b/gi);
  const skipped = lastCount(/\b(\d+)\s+skipped\b/gi);
  if (passed !== null && skipped !== null) return { passed, skipped };
  return null;
}

/**
 * Skip-majority verdict naming the counts, or null: 1 passed /
 * 99 skipped exited 0 and read as a pass, though 99% of the suite
 * never ran. Skipped > passed and >50% of passed+skipped is a
 * partial/vacuous check, not a pass. Majority-pass summaries
 * (99 passed, 1 skipped) stay passes.
 */
export function skipMajorityDetail(output) {
  const counts = skipCounts(String(output ?? ''));
  if (!counts) return null;
  const { passed, skipped } = counts;
  const total = passed + skipped;
  if (!(skipped > passed && total > 0 && skipped / total > 0.5)) return null;
  return `partial check: ${passed} passed, ${skipped} skipped (${Math.round((skipped / total) * 100)}% skipped) — a skipped majority is not a pass`;
}

/** Build success summary or artifact evidence in build output. */
function buildEvidence(text, opts = {}) {
  if (opts.artifactChanged === true || opts.artifactsChanged === true
    || (Array.isArray(opts.changedArtifacts) && opts.changedArtifacts.length)
    || (Array.isArray(opts.artifacts) && opts.artifacts.length)
    || (typeof opts.artifact === 'string' && opts.artifact)) return true;
  return /compiled successfully|build (?:succeeded|successful|success|complete|completed|finished)|successfully (?:built|compiled)|✓\s*built\b|built in \d|webpack[^\n]*compiled|compiled with \d+ warnings?|✓[^\n]*compiled/i.test(text)
    || /^\s*(?:created|generated|emitted|wrote|output(?: written)? to)\s+\S+\.\w+/im.test(text)
    || /\b(?:dist|build|out|\.next|target)\/\S+[^\n]*\d+(?:\.\d+)?\s*(?:b|kb|mb|bytes?)\b/i.test(text)
    || /\b(?:cc|gcc|clang|g\+\+|rustc)\b[^\n]*\s-o\s+\S+/.test(text);
}

/** Test summary/count evidence in `make test` output. */
function makeTestEvidence(text) {
  if (testRunnerSummaryStatus(text) === 'passed' || nodeTestSummaryStatus(text) === 'passed') return true;
  return /\b[1-9]\d*\s+(?:tests?\s+)?passed\b/i.test(text)
    || /\ball tests passed\b|\btests passed\b|\btest suite passed\b/i.test(text)
    || /^\s*ok\b/im.test(text) || /^OK\b/m.test(text)
    || /\b[1-9]\d*\s+PASS\b/.test(text)
    || /\bcheck passed\b/i.test(text);
}

/**
 * Cargo summary: one `test result: ok. N passed; M failed; ...` line
 * per suite (lib/bin/doc). Passed needs at least one passed test
 * across suites and no failed suite; all-zero suites are vacuous.
 */
export function cargoTestSummaryStatus(output) {
  const text = String(output ?? '');
  const lines = [...text.matchAll(/^test result:\s+(ok|FAILED)\.\s+(\d+) passed;\s+(\d+) failed;/gim)];
  if (!lines.length) return null;
  if (lines.some((m) => m[1].toLowerCase() === 'failed' || Number(m[3]) > 0)) return 'failed';
  return lines.reduce((n, m) => n + Number(m[2]), 0) >= 1 ? 'passed' : null;
}

/**
 * Go summary: `ok  \tpkg\t0.123s` per tested package, `FAIL\tpkg` on
 * failure, `?  \tpkg [no test files]` for untested packages. Passed
 * needs a real ok package and no FAIL line; no-test-files alone is
 * vacuous, and a masked FAIL never reads as a pass.
 */
export function goTestSummaryStatus(output) {
  const text = String(output ?? '');
  if (/^(?:FAIL|--- FAIL:)/m.test(text)) return 'failed';
  return /^ok\s+\S+/m.test(text) ? 'passed' : null;
}

/**
 * Pytest summary: `N passed[, M skipped] in Xs` (optionally fenced
 * by ===), `N failed` / `N error(s)` on failure. A bare echo or an
 * empty exit 0 carries no summary and is not evidence; a
 * skip-majority summary is partial, not a pass.
 */
export function pytestSummaryStatus(output) {
  const text = String(output ?? '');
  const failed = /\b([1-9]\d*)\s+(?:failed|errors?)\b/i.test(text);
  if (failed) return 'failed';
  const passed = [...text.matchAll(/\b(\d+)\s+passed\b/gi)];
  if (!passed.length) return null;
  if (Number(passed[passed.length - 1][1]) < 1) return null;
  if (skipMajorityDetail(text)) return null;
  return 'passed';
}

/** Mocha summary: `N passing` / `N failing`. */
function mochaSummaryStatus(text) {
  if (/\b[1-9]\d*\s+failing\b/i.test(text)) return 'failed';
  return /\b[1-9]\d*\s+passing\b/i.test(text) ? 'passed' : null;
}

/** Unittest summary: `Ran N tests` + `OK` (not OK skipped-all). */
function unittestSummaryStatus(text) {
  const ran = /Ran (\d+) tests?/.exec(text);
  if (!ran) return null;
  if (/^FAILED\b/m.test(text)) return 'failed';
  if (Number(ran[1]) < 1 || !/^OK\b/m.test(text)) return null;
  if (skipMajorityDetail(text)) return null;
  const skipped = /skipped=(\d+)/.exec(text);
  if (skipped && Number(skipped[1]) >= Number(ran[1])) return null;
  return 'passed';
}

/**
 * Summary/count evidence an `npm test` / `npm run check` delegates
 * to: whichever underlying runner printed its summary in the output
 * (node/jest/vitest/pytest/cargo/go/mocha/unittest), or a plain
 * count (`42 passed`, `all tests passed`). Echo output (`hi`, a
 * bare `passed`) carries none of these and never verifies.
 */
function delegatedSummaryStatus(text) {
  const statuses = [
    testRunnerSummaryStatus(text),
    nodeTestSummaryStatus(text),
    pytestSummaryStatus(text),
    cargoTestSummaryStatus(text),
    goTestSummaryStatus(text),
    mochaSummaryStatus(text),
    unittestSummaryStatus(text),
  ];
  if (statuses.includes('failed')) return 'failed';
  if (statuses.includes('passed')) return 'passed';
  if (skipMajorityDetail(text)) return null;
  if (/\b[1-9]\d*\s+(?:tests?\s+)?passed\b/i.test(text)
    || /\ball tests passed\b|\btests passed\b|\btest suite passed\b/i.test(text)) return 'passed';
  return null;
}

/**
 * Silent-known check scripts: tsc/eslint/prettier (and the
 * typecheck/lint script names) print nothing on success, so exit 0
 * is their evidence — but only when the check definition actually
 * names one. An arbitrary `npm run check` (echo hi) is not
 * silent-known and needs summary evidence like any other runner.
 */
const SILENT_KNOWN_SCRIPT = /(?:^|[\s;&|])(?:npx\s+|pnpm\s+(?:exec\s+)?|yarn\s+)?(?:tsc|eslint|prettier)\b|(?:^|[\s;&|])npm\s+run\s+(?:typecheck|lint)\b/;
export function isSilentKnownCheckScript(script) {
  const cmd = String(script ?? '').trim();
  return Boolean(cmd) && !isTrivialCheckScript(cmd) && SILENT_KNOWN_SCRIPT.test(cmd);
}

/** Direct silent-known command shapes: `npx tsc --noEmit` etc. */
const SILENT_KNOWN_COMMAND = /^(?:npx\s+)?(?:tsc(?:\s+--noEmit)?|eslint\s+[\w./*-]+(?:\s+[\w./*-]+)*|prettier\s+--check\s+[\w./*-]+(?:\s+[\w./*-]+)*)$/;

/**
 * Bounded snapshot of build artifact dirs (dist/build/out/.next/
 * target): relative path -> mtime+size, plus a content hash for
 * small files so a same-size same-mtime rewrite still counts.
 * Symlinks are never followed; traversal is sorted and capped, so
 * a huge target/ tree costs a bounded stat walk, never a hang.
 */
export const ARTIFACT_DIRS = ['dist', 'build', 'out', '.next', 'target'];
const ARTIFACT_FILE_LIMIT = 500;
const ARTIFACT_HASH_LIMIT = 64 * 1024;
export async function snapshotArtifacts(root) {
  const base = path.resolve(String(root ?? ''));
  const snap = new Map();
  let budget = ARTIFACT_FILE_LIMIT;
  const walk = async (dir, rel, depth) => {
    if (budget <= 0 || depth > 6) return;
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (budget <= 0) return;
      const childRel = `${rel}/${entry.name}`;
      const childAbs = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(childAbs, childRel, depth + 1);
      else if (entry.isFile()) {
        budget -= 1;
        try {
          const info = await fs.lstat(childAbs);
          let hash = '';
          if (info.size <= ARTIFACT_HASH_LIMIT) {
            hash = createHash('sha256').update(await fs.readFile(childAbs)).digest('hex');
          }
          snap.set(childRel, `${info.mtimeMs}:${info.size}:${hash}`);
        } catch { /* vanished mid-walk: absent from snapshot */ }
      }
    }
  };
  for (const dir of ARTIFACT_DIRS) {
    const abs = path.join(base, dir);
    const info = await fs.lstat(abs).catch(() => null);
    if (!info?.isDirectory()) continue;
    snap.set(`${dir}/`, 'dir');
    await walk(abs, dir, 0);
  }
  return snap;
}

/** True when two artifact snapshots differ (added/removed/changed). */
export function artifactsChanged(before, after) {
  if (!(before instanceof Map) || !(after instanceof Map)) return false;
  if (before.size !== after.size) return true;
  for (const [key, value] of before) if (after.get(key) !== value) return true;
  return false;
}

export function localCheckStatus(command, output, opts = {}) {
  const rawCmd = String(command ?? '').trim();
  const text = String(output ?? '');
  // Live round-11 t2: the model ran the requested `node main.js` with a
  // status-echo suffix (`node main.js; echo "EXIT_CODE=$?"`). The run passed
  // and printed both lines, but the suffix hid it from local check evidence.
  // Strip only that status echo, and remove its own output line so an empty
  // script still proves nothing.
  const echoSuffix = /\s*;\s*echo\s+["']?(?:EXIT_CODE|exit[ _-]?code)=?\$\?["']?\s*$/i;
  if (echoSuffix.test(rawCmd)) {
    const stripped = rawCmd.replace(echoSuffix, '').trim();
    const cleaned = text.replace(/\r?\n(?:EXIT_CODE|exit[ _-]?code)=\d+\s*$/i, '');
    return stripped ? localCheckStatus(stripped, cleaned, opts) : null;
  }
  const cmd = rawCmd;
  if (!cmd || cmd.length > 300) return null;
  const exit = /^exit (\d+)\r?(?:\n|$)/.exec(text);
  if (!exit) return null;
  const code = Number(exit[1]);
  if (isPlainShellFileCheck(cmd)) return code === 0 ? 'passed' : 'failed';
  const rel = String.raw`(?:\.\/)?[A-Za-z0-9_][A-Za-z0-9_.\/-]*`;
  const isPythonScript = new RegExp(`^python3? ${rel}\\.py(?: [A-Za-z0-9_][A-Za-z0-9_.\\/-]*)?$`).test(cmd);
  const isPyModule = /^python3? -m (?:unittest|py_compile|pytest)\b[ A-Za-z0-9_.\/-]*$/.test(cmd);
  const isPytest = /^pytest\b[ A-Za-z0-9_.\/-]*$/.test(cmd);
  const isSyntax = new RegExp(`^(?:node --check|sh -n|bash -n) ${rel}\\.(?:mjs|cjs|js|sh)$`).test(cmd);
  // Round-9 t2: the prompt said "Run `node main.js` and make sure it exits 0
  // and prints both lines", the model ran it (exit 0, both lines), but the
  // only recognized local checks were Python scripts / node tests / syntax,
  // so the passing run was ignored and the budget ended on a syntax-only
  // `node --check lib/format.js` instead. Plain node scripts that print
  // output are execution evidence; empty/no-output runs still prove nothing.
  const promptText = String(opts.promptText ?? '');
  const promptScript = scriptRunCommandForPrompt(promptText);
  const isNodeScript = new RegExp(`^node ${rel}\\.(?:mjs|cjs|js)$`).test(cmd)
    && !/\.test\.(?:mjs|cjs|js)$/.test(cmd)
    // Only a command the user prompt names ("Run `node main.js`") or the
    // script the prompt asked to write and run ("write t.js ... run it") is
    // the requested check; `node unrelated.mjs` must not become a repair.
    && (promptText.includes(cmd) || promptScript === cmd);
  // Loopback probe: curl needs -f so an HTTP error is a nonzero exit;
  // wget -qO- already fails on HTTP errors. Public URLs never count.
  const curl = /^curl ((?:-[A-Za-z]+ )+)(https?:\/\/(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])(?::\d+)?(?:\/[^\s]*)?)$/.exec(cmd);
  const isLoopbackProbe = Boolean(curl && /f/.test(curl[1])) ||
    /^wget -qO- https?:\/\/(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])(?::\d+)?(?:\/[^\s]*)?$/.test(cmd);
  if (!isPythonScript && !isPyModule && !isPytest && !isSyntax && !isNodeScript && !isLoopbackProbe) return null;
  if (/Ran 0 tests/.test(text)) return null;
  if (code !== 0) return 'failed';
  if (/Traceback \(most recent call last\)|AssertionError|^FAILED\b|SyntaxError/m.test(text)) return 'failed';
  if (skipMajorityDetail(text)) return null; // 1 passed, 99 skipped is partial
  // Empty script, empty output: exit 0 with no evidence proves
  // nothing (an empty .py "passed" forever). py_compile / syntax
  // checks legitimately print nothing; a script or test runner
  // must say something. "(no output)" is the tool's placeholder.
  const body = text.replace(/^exit \d+\r?(?:\n|$)/, '').trim();
  const emptyBody = !body || /^\(no output\)$/i.test(body);
  const isPyRunner = isPytest || /-m (?:unittest|pytest)\b/.test(cmd);
  if (emptyBody && (isPythonScript || isNodeScript || isPyRunner)) return null;
  // A pytest/unittest exit 0 with echo output is not evidence: the
  // runner must print its summary/count (audit 444). A plain script
  // keeps its own output as evidence (st.py `ok 1`).
  if (isPytest || /-m pytest\b/.test(cmd)) return pytestSummaryStatus(text);
  if (/-m unittest\b/.test(cmd)) return unittestSummaryStatus(text);
  return 'passed';
}

/** True when a check ran zero tests: exit 0 proves nothing. */
export function isVacuousCheckOutput(output) {
  const text = String(output ?? '');
  return skipMajorityDetail(text) !== null
    || /Ran 0 tests/.test(text)
    || /^(?:[ℹ#]\s*)?(?:tests|pass)\s+0\s*$/m.test(text)
    || /^Tests:\s+(?:0 passed,\s*)?0 total\s*$/m.test(text)
    || /\b0 passing\b/.test(text)
    // Mixed suites: one empty suite/package beside a passing one is
    // not vacuous; only an all-empty run proves nothing.
    || (/running 0 tests/.test(text) && cargoTestSummaryStatus(text) !== 'passed')
    || (/\[no test files\]/.test(text) && goTestSummaryStatus(text) !== 'passed')
    || /no tests ran|collected 0 items/i.test(text)
    || /OK \(skipped=\d+\)/.test(text) && !/OK \(skipped=0\)/.test(text) && /Ran (\d+) tests?/.test(text) && Number(/Ran (\d+) tests?/.exec(text)[1]) <= Number(/skipped=(\d+)/.exec(text)?.[1] || 0)
    || /^Tests:\s+\d+ skipped,\s*\d+ total\s*$/m.test(text)
    || (/\b\d+ skipped\b/.test(text) && !/\b\d+ passed\b/.test(text) && /pytest|skipped in \d/.test(text));
}

/**
 * One evidence classifier for every check path: what does this
 * command+output actually prove? Vacuous and existence-only checks
 * never verify a coding task (audit 2026-12-23).
 */
export function checkEvidence(command, output, opts = {}) {
  const cmd = String(command ?? '').trim();
  if (isVacuousCheckOutput(output)) return 'vacuous';
  if (isPlainShellFileCheck(cmd)) return 'existence_only';
  const status = observedCheckStatus(command, output, opts);
  if (status === 'passed' || status === 'failed' || status === 'syntax_only') return status;
  return null;
}

/** Conservative evidence for a simple, recognized shell check. Do not treat
 * echoed commands, compound scripts, or arbitrary tool output as test proof. */
export function observedCheckStatus(command, output, opts = {}) {
  const cmd = String(command ?? '').trim();
  const text = String(output ?? '');
  // `cd paygate && python st.py`: the check runs in a project subdir.
  // Judge the check half; the cd half must be a plain relative path.
  const cd = /^cd ([A-Za-z0-9_][A-Za-z0-9_.\/-]*) && (.+)$/.exec(cmd);
  if (cd && !cd[1].split('/').includes('..')) return observedCheckStatus(cd[2].trim(), text, opts);
  const local = localCheckStatus(cmd, text, opts);
  if (local) return local === 'passed' && isPlainShellFileCheck(cmd) ? 'existence_only' : local === 'passed' && isSyntaxOnlyCommand(cmd) ? 'syntax_only' : local; // existence never milestones/verifies
  // Summaries can be printed by any program. Only recognize them after
  // checking the invoked runner. Preserve this exact historical wrapper
  // for summary-based checks, but never trust its masked zero exit alone.
  const runner = cmd.replace(/ 2>&1 \|\| true$/, '');
  const masked = runner !== cmd;
  const plainTestFile = isTestFileCommand(runner);
  // Summary runners (audit 444): exit 0 with empty/echo output used
  // to fall through to a bare `passed` below — an `echo hi` test
  // script verified. Each must print its summary/count evidence;
  // no summary is null (unverified), never passed. npm test/check
  // delegate to the underlying runner's summary in the output.
  const summaryRunner = /^(?:npm test|npm run (?:test|check)|node --test|npx jest(?:\s+(?!-)[\w./-]+)?|npx vitest run(?:\s+(?!-)[\w./-]+)?)$/.test(runner);
  const exit = /^exit (\d+)\r?(?:\n|$)/.exec(text);
  if (!exit) return null;
  if (plainTestFile || summaryRunner) {
    if (Number(exit[1]) !== 0) return 'failed';
    if (isVacuousCheckOutput(text)) return null; // zero-test / skip-majority
    if (opts.testSource != null && !nodeTestSourceHasCases(opts.testSource)) return null;
    const summary = /^npm (?:test|run (?:test|check))$/.test(runner)
      ? delegatedSummaryStatus(text)
      : /^node --test$/.test(runner)
        ? nodeTestSummaryStatus(text)
        : plainTestFile
          ? (testRunnerSummaryStatus(text) || nodeTestSummaryStatus(text))
          : testRunnerSummaryStatus(text);
    if (summary) return summary;
    // Silent-known only via the check definition: `npm run check`
    // whose script is tsc/eslint/prettier prints nothing on
    // success. Without that definition it needs a summary.
    if (runner === 'npm run check' && isSilentKnownCheckScript(opts.checkScript)) return 'passed';
    if (plainTestFile && !masked) return plainNodeTestStatus(cmd, text, opts);
    return null;
  }
  // Explicit single-file node --test remains the focused path's job.
  if (masked) return null;
  const plain = plainNodeTestStatus(cmd, text, opts);
  if (plain) return plain;
  // Direct silent-known tools print nothing on success.
  if (SILENT_KNOWN_COMMAND.test(cmd)) return Number(exit[1]) === 0 ? 'passed' : 'failed';
  if (!/^(?:npm run (?:build|lint|typecheck)|python3? -m pytest(?: -q)?|pytest(?: -q)?|cargo test|go test \.\/\.\.\.|make (?:test|build))$/.test(cmd)) return null;
  if (Number(exit[1]) !== 0) return 'failed';
  if (isVacuousCheckOutput(text)) return null; // zero-test / skip-majority
  // Build/make exit 0 with any (or no) output was a fake pass:
  // a build needs a success summary or artifact evidence, make
  // test needs a test summary/count. Lint/typecheck legitimately
  // print nothing on success, so they keep exit-0 evidence.
  // Cargo/go/pytest need their own summary lines.
  if (/^(?:npm run build|make build)$/.test(cmd)) {
    return buildEvidence(text, opts) ? 'passed' : null;
  }
  if (cmd === 'make test') return makeTestEvidence(text) ? 'passed' : null;
  if (cmd === 'cargo test') return cargoTestSummaryStatus(text);
  if (cmd === 'go test ./...') return goTestSummaryStatus(text);
  if (/pytest/.test(cmd)) return pytestSummaryStatus(text);
  return 'passed'; // npm run lint / typecheck: silent on success
}

/**
 * Recognize a plain `node <file>.js` run of a model-written test script.
 * No runner summary exists for these: the script prints its own PASS
 * lines. Live 2026-12-10 the T7 run's `node api.test.js` exited 0 with
 * 4 PASS lines and "All tests passed!", but no recognizer matched, so
 * the passing check was never recorded and the run ended "Completion
 * was not verified" even though the deliverable was correct.
 *
 * Conservative by design: the file must look like a test, the run must
 * start with an exit code, a nonzero exit is 'failed', a failure marker
 * anywhere is 'failed', and a zero exit with no PASS evidence at all is
 * not evidence (null). The output comes from the bash tool result, not
 * from model text, same trust level as the jest summary path.
 *
 * Silent assert scripts (audit 451): `node api.test.js` whose body is
 * bare assert/expect calls prints nothing and exits 0 — that IS the
 * pass signal for assert-style scripts, but output alone cannot tell
 * it from an echo/no-op script (audit 445). So the caller passes the
 * test file body (bounded read) or a precomputed assert count:
 * exit 0 + >=1 reachable assertion = passed with the count as
 * evidence; zero reachable assertions stays null; a failing assert
 * exits nonzero = failed.
 *
 * Reachable (audit 453): the old count was purely lexical, so
 * `if (false) { assert(x) }` and a never-called helper containing an
 * assert both "passed" a silent script that tested nothing, while an
 * assert inside a template interpolation counted 0. Now only
 * top-level assertions, assertions in test/it/describe (and hook)
 * callbacks, in helpers actually called from reachable code, in
 * assert.throws-style callbacks, and in immediately-invoked functions
 * count. Assertions inside if/for/while/try blocks, dead branches,
 * and never-called functions do not.
 *
 * Audit 459 (audit-455 rank 4) lexical false passes on top of that:
 * test.skip/it.todo callbacks counted, a shadowed local `assert`/
 * `expect` binding counted, a helper called only from a dead branch
 * or short-circuit (`false && check()`, `if (x) check()`) counted,
 * and assertions after process.exit/return/throw counted. All are
 * rejected now; reachable top-level/test/helper assertions still pass.
 */
function blankNonCode(src) {
  // Same-length blanking of comments, strings, regex literals and
  // template-literal text, so offsets stay true. Template
  // interpolations are code: `${assert(x)}` keeps its assert, with
  // the ${ } delimiters blanked so it reads at the enclosing depth.
  const out = new Array(src.length).fill(' ');
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') out[i] = '\n';
  const stack = []; // {kind:'template'} | {kind:'interp', depth}
  const prevSignificant = (i) => {
    for (let j = i - 1; j >= 0; j--) if (!/\s/.test(out[j])) return j;
    return -1;
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1] ?? '';
    const top = stack[stack.length - 1];
    if (top?.kind === 'template') {
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { stack.pop(); i += 1; continue; }
      if (c === '$' && next === '{') { stack.push({ kind: 'interp', depth: 0 }); i += 2; continue; }
      i += 1; continue;
    }
    if (c === '/' && next === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2; continue;
    }
    if (c === "'" || c === '"') {
      i += 1;
      while (i < src.length && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') i += 1; i += 1; }
      i += 1; continue;
    }
    if (c === '`') { stack.push({ kind: 'template' }); i += 1; continue; }
    if (c === '/') {
      // Regex literal vs division, by the previous significant token.
      const p = prevSignificant(i);
      const prevChar = p >= 0 ? out[p] : '';
      const prevWord = p >= 0 ? (out.slice(Math.max(0, p - 12), p + 1).join('').match(/([A-Za-z_$][\w$]*)$/)?.[1] || '') : '';
      const regexAllowed = p < 0 || '([{,;:=!&|?+-*%<>^~'.includes(prevChar)
        || ['return', 'typeof', 'case', 'delete', 'void', 'in', 'instanceof', 'new', 'yield', 'await', 'else', 'do'].includes(prevWord);
      if (regexAllowed) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < src.length && src[j] !== '\n') {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '[') inClass = true;
          else if (src[j] === ']') inClass = false;
          else if (src[j] === '/' && !inClass) { closed = true; break; }
          j += 1;
        }
        if (closed) {
          j += 1;
          while (j < src.length && /[a-z]/i.test(src[j])) j += 1; // flags
          i = j; continue;
        }
      }
    }
    if (top?.kind === 'interp' && c === '{') top.depth += 1;
    if (top?.kind === 'interp' && c === '}') {
      if (top.depth === 0) { stack.pop(); i += 1; continue; }
      top.depth -= 1;
    }
    out[i] = c;
    i += 1;
  }
  return out.join('');
}

export function countTestAssertions(body) {
  const src = String(body ?? '').slice(0, 256 * 1024);
  const code = blankNonCode(src);
  const segmentBefore = (index) => {
    const from = Math.max(0, index - 400);
    const slice = code.slice(from, index);
    const boundary = Math.max(slice.lastIndexOf(';'), slice.lastIndexOf('{'), slice.lastIndexOf('}'));
    return slice.slice(boundary + 1);
  };
  // A statement segment that only runs conditionally: unbraced
  // if/else/for/while body, short-circuit, or ternary arm. `?.` is
  // not conditional for this purpose; `??` is.
  const conditionalSegment = (segment) => /\b(?:if|else|for|while)\b/.test(segment)
    || /&&|\|\|/.test(segment)
    || /\?/.test(segment.replace(/\?\./g, ''));
  const skippedSegment = (segment) => /\b(?:test|it|describe|beforeEach|afterEach|before|after)(?:\.\w+)*\.(?:skip|todo)\b/.test(segment)
    || /\b(?:skip|todo)\s*:\s*true\b/.test(segment)
    || /\b(?:xit|xtest|xdescribe)\s*\(/.test(segment);
  // Brace frames: test callback / invoked callback / function / block.
  const frames = [];
  const frameByStart = new Map();
  const stack = [];
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '{') {
      const segment = segmentBefore(i);
      const arrowOrFunction = segment.includes('=>') || /\bfunction\b/.test(segment);
      let kind = 'block';
      let name = null;
      const testAt = segment.search(/\b(?:test|it|describe|beforeEach|afterEach|before|after)(?:\.\w+)*\s*\(|\b\w+\.(?:test|it)\s*\(/);
      const invokedAt = segment.search(/\bassert\.(?:throws|rejects|doesNotThrow|doesNotReject)\s*\(/);
      if (arrowOrFunction && testAt >= 0) {
        // test.skip/it.todo/describe.skip and conditionally
        // registered callbacks never run their assertions.
        kind = skippedSegment(segment) || conditionalSegment(segment.slice(0, testAt))
          ? 'dead' : 'test';
      } else if (arrowOrFunction && invokedAt >= 0) {
        kind = conditionalSegment(segment.slice(0, invokedAt)) ? 'dead' : 'invoked';
      } else if (arrowOrFunction || /(?:^|\s)(?:async\s+)?(?:get\s+|set\s+)?[A-Za-z_$][\w$]*\s*\([^()]*\)\s*$/.test(segment.trim())) {
        const method = /([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*$/.exec(segment.trim());
        if (arrowOrFunction || (method && !['if', 'for', 'while', 'switch', 'catch', 'with'].includes(method[1]))) {
          kind = 'function';
          name = /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(segment)?.[1]
            || /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(segment)?.[1]
            || /([A-Za-z_$][\w$]*)\s*(?<![=!<>])=(?!=)/.exec(segment)?.[1]
            || method?.[1] || null;
        }
      }
      const frame = {
        id: frames.length, kind, name, start: i, end: code.length,
        parent: stack.length ? stack[stack.length - 1].id : -1, segment,
      };
      frames.push(frame);
      frameByStart.set(i, frame);
      stack.push(frame);
    } else if (code[i] === '}') {
      const frame = stack.pop();
      if (frame) frame.end = i;
    }
  }
  for (const frame of frames) {
    frame.iife = frame.kind === 'function'
      && !/^\s*(?:async\s+)?function\b/.test(frame.segment)
      && /^\s*\)?\s*\(/.test(code.slice(frame.end + 1, frame.end + 9));
    // `false && (() => { assert })()` may never invoke.
    if (frame.iife) {
      const fnAt = frame.segment.search(/=>|\bfunction\b/);
      frame.dead = fnAt >= 0 && conditionalSegment(frame.segment.slice(0, fnAt));
    }
  }
  // Innermost frame for a set of offsets, one sweep.
  const frameAt = (offsets) => {
    const result = new Map();
    const sorted = [...offsets].sort((a, b) => a - b);
    const open = [];
    let at = 0;
    for (const offset of sorted) {
      while (at < offset) {
        if (code[at] === '{' && frameByStart.has(at)) open.push(frameByStart.get(at));
        else if (code[at] === '}') open.pop();
        at += 1;
      }
      result.set(offset, open.length ? open[open.length - 1].id : -1);
    }
    return result;
  };
  // Terminators (audit 459): unconditional process.exit/return/throw
  // in a frame makes later assertions, helper calls, callback
  // registrations and non-hoisted function definitions in that same
  // frame unreachable. Conditional terminators (`if (x) return;`)
  // and terminators in nested blocks do not.
  const terminators = [];
  for (const m of code.matchAll(/\bprocess\.exit\s*\(/g)) {
    if (conditionalSegment(segmentBefore(m.index))) continue;
    let depth = 0;
    let close = code.length;
    for (let i = m.index + m[0].length - 1; i < code.length; i++) {
      if (code[i] === '(') depth += 1;
      else if (code[i] === ')' && --depth === 0) { close = i + 1; break; }
    }
    terminators.push({ index: m.index, from: close, exit: true });
  }
  for (const m of code.matchAll(/\b(?:return|throw)\b/g)) {
    const segment = segmentBefore(m.index);
    if (conditionalSegment(segment)) continue;
    if (!/^\s*(?:[A-Za-z_$][\w$]*\s*:\s*)?$/.test(segment)) continue;
    terminators.push({ index: m.index, from: m.index + m[0].length, exit: false });
  }
  {
    const enclosingTerm = frameAt(terminators.map((t) => t.index));
    for (const t of terminators) t.frame = enclosingTerm.get(t.index) ?? -1;
  }
  const deadAfterTerminator = (index, frameId) => terminators.some((t) => {
    if (t.frame !== frameId || index <= t.index) return false;
    if (t.exit) return index >= t.from;
    // `return assert(x)` runs the assert; `return; assert(x)` and
    // `return\nassert(x)` do not. A statement boundary at depth 0
    // between the keyword and the offset decides.
    let depth = 0;
    for (let i = t.from; i < index; i++) {
      const c = code[i];
      if ('([{'.includes(c)) depth += 1;
      else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
      else if (depth === 0 && (c === ';' || c === '\n')) return true;
    }
    return false;
  });
  const frameDeadAfterTerminator = (frame) => {
    // Hoisted function declarations survive a later return in the
    // same frame when called before it; arrows/consts do not.
    if (/^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*[A-Za-z_$]/.test(frame.segment)) return false;
    return deadAfterTerminator(frame.start, frame.parent);
  };

  // Shadowed assert/expect bindings (audit 459): a local binding of
  // either name taints its scope, so assertions through it prove
  // nothing. Real imports/requires of node:assert (and expect from
  // vitest/@jest/globals/chai/expect) are not shadows.
  const legitModule = (name, rawAround) => {
    const mod = /(?:from\s*|require\s*\(\s*|import\s*\(\s*)['"]([^'"]+)['"]/.exec(rawAround)?.[1] || '';
    return name === 'assert'
      ? /^(?:node:)?assert(?:\/strict)?$/.test(mod)
      : /^(?:vitest|@jest\/globals|chai|expect)$/.test(mod);
  };
  const taints = []; // {name, from, to}
  const taintScope = (name, index, wholeScope = true) => {
    const frameId = frameAt([index]).get(index) ?? -1;
    const frame = frameId >= 0 ? frames[frameId] : null;
    taints.push({
      name,
      from: wholeScope ? (frame ? frame.start : 0) : index,
      to: frame ? frame.end : code.length,
    });
  };
  for (const m of code.matchAll(/\bimport\s+(?:\*\s+as\s+)?(assert|expect)\b|\bimport\s*\{([^}]*)\}/g)) {
    const names = m[1] ? [m[1]] : [...m[2].matchAll(/\b(?:[A-Za-z_$][\w$]*\s+as\s+)?(assert|expect)\b/g)]
      .filter((x) => !new RegExp(`\\b${x[1]}\\s+as\\s+(?!${x[1]}\\b)`).test(m[2]))
      .map((x) => x[1]);
    for (const name of names) {
      if (!legitModule(name, src.slice(m.index, m.index + 200).split(';')[0])) {
        taints.push({ name, from: 0, to: code.length });
      }
    }
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s+(assert|expect)\b|\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    const names = m[1] ? [m[1]] : [...m[2].matchAll(/(?:^|,)\s*(?:[A-Za-z_$][\w$]*\s*:\s*)?(assert|expect)\b/g)]
      .filter((x) => !new RegExp(`(?:^|,)\\s*${x[1]}\\s*:`).test(m[2]))
      .map((x) => x[1]);
    for (const name of names) {
      if (!legitModule(name, src.slice(m.index, m.index + 200).split(';')[0])) taintScope(name, m.index);
    }
  }
  for (const m of code.matchAll(/\b(?:function\s*\*?|class)\s+(assert|expect)\b/g)) {
    taintScope(m[1], m.index);
  }
  for (const m of code.matchAll(/\(([^()]*)\)\s*(=>|\{)/g)) {
    const before = code.slice(Math.max(0, m.index - 24), m.index);
    if (m[2] === '{' && /\b(?:if|for|while|switch|with)\s*$/.test(before)) continue;
    if (m[2] === '{' && !/(?:[A-Za-z_$][\w$]*|\})\s*$/.test(before.trimEnd()) && !/\bcatch\s*$/.test(before)) continue;
    const params = m[1].split(',').map((p) => p.trim());
    for (const name of ['assert', 'expect']) {
      const isParam = params.some((p) => new RegExp(`^(?:\\.\\.\\.)?${name}\\b`).test(p)
        || new RegExp(`^\\{[^}]*\\b${name}\\b[^}]*\\}`).test(p) && !new RegExp(`\\b${name}\\s*:`).test(p));
      if (!isParam) continue;
      if (m[2] === '{') {
        const frame = frameByStart.get(m.index + m[0].length - 1);
        taints.push({ name, from: frame ? frame.start : m.index, to: frame ? frame.end : code.length });
      } else {
        const semi = code.indexOf(';', m.index + m[0].length);
        taints.push({ name, from: m.index, to: semi < 0 ? code.length : semi });
      }
    }
  }
  for (const m of code.matchAll(/\b(assert|expect)\s*=>/g)) {
    if (code[m.index - 1] === '.') continue;
    const semi = code.indexOf(';', m.index + m[0].length);
    taints.push({ name: m[1], from: m.index, to: semi < 0 ? code.length : semi });
  }
  for (const m of code.matchAll(/(?:^|[;{}(),\n])\s*(assert|expect)\s*=(?![=>])/g)) {
    const at = m.index + m[0].indexOf(m[1]);
    if (!legitModule(m[1], src.slice(at, at + 200).split(';')[0])) taintScope(m[1], at, false);
  }
  const shadowed = (name, index) => Boolean(name)
    && taints.some((t) => t.name === name && index >= t.from && index <= t.to);

  const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'new', 'delete', 'void', 'in', 'of', 'instanceof', 'await', 'yield', 'else', 'do', 'test', 'it', 'describe', 'beforeEach', 'afterEach', 'before', 'after', 'assert', 'expect', 'should']);
  const callSites = [];
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (KEYWORDS.has(m[1])) continue;
    if (code[m.index - 1] === '.') continue; // property call, not a bare helper
    if (/\bfunction\s*\*?\s*$/.test(code.slice(Math.max(0, m.index - 16), m.index))) continue;
    callSites.push({ name: m[1], index: m.index });
  }
  const callbackRefs = [];
  for (const m of code.matchAll(/\b(?:test|it|describe)((?:\.\w+)*)\s*\((?:[^()]|\([^()]*\))*?,\s*([A-Za-z_$][\w$]*)\s*\)|\bassert\.(?:throws|rejects|doesNotThrow|doesNotReject)\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) {
    // Helper handed to a skipped/todo test, or to a shadowed
    // assert.throws, never runs (audit 459).
    if (/\.(?:skip|todo)\b/.test(m[1] || '') || /\b(?:skip|todo)\s*:\s*true\b/.test(m[0])) continue;
    if (m[3] && shadowed('assert', m.index)) continue;
    callbackRefs.push({ name: m[2] || m[3], index: m.index });
  }
  const assertions = [...code.matchAll(/(\bassert(?:\.\w+)?|\bexpect|\.should(?:\.\w+)*|\bshould)\s*\(/g)]
    .map((m) => ({
      index: m.index,
      name: m[1].startsWith('assert') ? 'assert' : m[1].startsWith('expect') ? 'expect' : null,
    }));
  const enclosing = frameAt([
    ...callSites.map((c) => c.index),
    ...callbackRefs.map((c) => c.index),
    ...assertions.map((a) => a.index),
  ]);
  for (const c of [...callSites, ...callbackRefs]) {
    c.frame = enclosing.get(c.index) ?? -1;
    // Dead-branch / short-circuit / post-terminator call sites do
    // not make a helper reachable (audit 459).
    c.dead = conditionalSegment(segmentBefore(c.index))
      || deadAfterTerminator(c.index, c.frame);
  }
  // Fixpoint: a frame counts when its parent context is reachable and
  // (test/invoked callback, IIFE, or a named function called or handed
  // to a test from reachable code). Blocks never become reachable, so
  // anything nested in an if/for/try block stays uncounted.
  const reachable = new Set([-1]);
  const calledFromReachable = (name) => Boolean(name) && (
    callSites.some((c) => c.name === name && !c.dead && reachable.has(c.frame))
    || callbackRefs.some((c) => c.name === name && !c.dead && reachable.has(c.frame))
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const frame of frames) {
      if (reachable.has(frame.id) || !reachable.has(frame.parent)) continue;
      if (frame.dead || frameDeadAfterTerminator(frame)) continue;
      if (frame.kind === 'invoked' && shadowed('assert', frame.start)) continue;
      if (frame.kind === 'test' || frame.kind === 'invoked'
        || (frame.kind === 'function' && (frame.iife || calledFromReachable(frame.name)))) {
        reachable.add(frame.id);
        changed = true;
      }
    }
  }
  let count = 0;
  for (const { index, name: assertName } of assertions) {
    const frame = enclosing.get(index) ?? -1;
    const segment = segmentBefore(index);
    if (shadowed(assertName, index)) continue;
    if (deadAfterTerminator(index, frame)) continue;
    if (segment.includes('=>')) {
      // Unbraced arrow body: `test('x', () => assert(y))` counts,
      // `const f = () => assert(y)` counts only when f is called.
      // Skipped/todo and conditionally registered callbacks do not.
      if (!reachable.has(frame)) continue;
      if (skippedSegment(segment)) continue;
      const testAt = segment.search(/\b(?:test|it|describe|beforeEach|afterEach|before|after)(?:\.\w+)*\s*\(|\bassert\.(?:throws|rejects|doesNotThrow|doesNotReject)\s*\(/);
      if (testAt >= 0) {
        if (!conditionalSegment(segment.slice(0, testAt))) count += 1;
        continue;
      }
      const name = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(segment)?.[1]
        || /([A-Za-z_$][\w$]*)\s*(?<![=!<>])=(?!=)/.exec(segment)?.[1];
      if (calledFromReachable(name) || /^\s*\(/.test(segment)) count += 1;
      continue;
    }
    // Single-statement conditional / short-circuit asserts may not run.
    if (conditionalSegment(segment)) continue;
    if (reachable.has(frame)) count += 1;
  }
  return count;
}

export function plainNodeTestEvidence(command, output, opts = {}) {
  const cmd = String(command ?? '').trim();
  if (cmd.length > 220) return { status: null, assertCount: 0, evidence: '' };
  if (!isTestFileCommand(cmd)) return { status: null, assertCount: 0, evidence: '' };
  const text = String(output ?? '');
  const exit = /^exit (\d+)\r?(?:\n|$)/.exec(text);
  if (!exit) return { status: null, assertCount: 0, evidence: '' };
  const assertCount = Number.isFinite(opts.assertCount)
    ? Math.max(0, Math.floor(opts.assertCount))
    : (typeof opts.testFileBody === 'string' ? countTestAssertions(opts.testFileBody) : 0);
  if (Number(exit[1]) !== 0) return { status: 'failed', assertCount, evidence: `exit ${exit[1]}` };
  // A "0 failed" count is not a failure; strip it before looking for
  // failure markers so "4 passed, 0 failed" reads as passed.
  const withoutZeroFailed = text.replace(/\b0\s+failed\b/gi, '');
  if (/\b(?:FAIL|failed|AssertionError)\b|Error:/.test(withoutZeroFailed)) return { status: 'failed', assertCount, evidence: 'failure marker in output' };
  if (skipMajorityDetail(text)) return { status: null, assertCount, evidence: '' };
  // Bare PASS print is not evidence: require a count or a summary
  // phrase ("4 passed", "4 PASS", "All tests passed!"). A script
  // that only prints PASS proved nothing about what ran.
  if (/(?:\b[1-9]\d*\s+(?:tests?\s+)?passed\b|\b[1-9]\d*\s+PASS\b|all tests passed|tests passed|test suite passed)/i.test(text)) {
    return { status: 'passed', assertCount, evidence: 'PASS summary in output' };
  }
  if (assertCount >= 1) {
    return { status: 'passed', assertCount, evidence: `${assertCount} assertion(s) in test file, exit 0, no failure output` };
  }
  return { status: null, assertCount, evidence: '' };
}

export function plainNodeTestStatus(command, output, opts = {}) {
  return plainNodeTestEvidence(command, output, opts).status;
}

/** Bounded read of the test file a plain `node <file>` command runs,
 * for the silent-assert evidence above. Returns the body or null. */
export async function readPlainTestFileBody(root, command) {
  let cmd = String(command ?? '').trim();
  let base = String(root ?? '');
  const cd = /^cd ([A-Za-z0-9_][A-Za-z0-9_.\/-]*) && (.+)$/.exec(cmd);
  if (cd && !cd[1].split('/').includes('..')) { base = path.join(base, cd[1]); cmd = cd[2].trim(); }
  if (!root || !isTestFileCommand(cmd)) return null;
  const rel = cmd.replace(/^node\s+(?:\.\/)?/, '');
  if (!rel || rel.split('/').includes('..')) return null;
  try {
    const abs = path.join(path.resolve(base), rel);
    const info = await fs.lstat(abs);
    if (!info.isFile() || info.size > 256 * 1024) return null;
    return await fs.readFile(abs, 'utf8');
  } catch { return null; }
}

/** A `node <file>` command whose file looks like a test script. Shared
 * with the plain-run recognizer above so the two never drift apart. */
export function isTestFileCommand(command) {
  const cmd = String(command ?? '').trim();
  if (cmd.length > 220) return false;
  return /^node (?:\.\/)?(?:[a-z0-9][a-z0-9_.-]*\/)*[a-z0-9][a-z0-9_.-]*\.(?:test|spec)\.(?:mjs|cjs|js)$/i.test(cmd) ||
    /^node (?:\.\/)?(?:test|tests)\/[a-z0-9][a-z0-9_.\/-]*\.(?:mjs|cjs|js)$/i.test(cmd) ||
    /^node (?:\.\/)?test\.js$/i.test(cmd);
}

/** A file path that looks like a test file (the write side of the same
 * rule): `api.test.js`, `test.js`, `tests/foo.js`, `foo.spec.js`. */
export function isTestFilePath(filePath) {
  const p = String(filePath ?? '').trim().replace(/^\.\//, '');
  if (!p || p.length > 220) return false;
  const base = p.split('/').pop();
  if (/^(?:test\.(?:mjs|cjs|js)|[a-z0-9][a-z0-9_.-]*\.(?:test|spec)\.(?:mjs|cjs|js))$/i.test(base)) return true;
  if (/^(?:test_[a-z0-9_.-]*|[a-z0-9_.-]*_test)\.py$/i.test(base)) return true;
  return /^(?:test|tests)\//i.test(p) && /\.(?:mjs|cjs|js|py)$/i.test(base);
}

/**
 * Parse a jest or vitest run summary out of tool output. Returns
 * 'passed', 'failed', or null (no unambiguous summary present).
 * Passed needs a real count: at least one suite/file and one test passed,
 * and zero failures anywhere in the summary. A summary that mentions a
 * failure count above zero is 'failed'. Anything else is not evidence:
 * the runner may have crashed before printing a summary, or the text may
 * be a model echo rather than runner output.
 */
export function testRunnerSummaryStatus(output) {
  const text = String(output ?? '');
  // Jest: "Test Suites: 1 passed, 1 total" / "Tests: 4 passed, 4 total".
  // Vitest: "Test Files  1 passed (1)" / "Tests  4 passed (4)".
  // A mixed run prints both counts on the Tests line ("1 failed, 3 passed").
  const summaryLine = (label) => {
    const all = [...text.matchAll(new RegExp(`^${label}\\s*:?\\s*(.*)$`, 'gim'))];
    return all.length ? all[all.length - 1][1] : null; // last summary wins
  };
  const parseCounts = (line) => {
    if (line == null) return null;
    const counts = { passed: 0, failed: 0, skipped: 0 };
    let found = false;
    for (const m of line.matchAll(/(\d+)\s+(passed|failed|skipped|todo)/gi)) {
      counts[m[2].toLowerCase() === 'todo' ? 'skipped' : m[2].toLowerCase()] += Number(m[1]);
      found = true;
    }
    return found ? counts : null;
  };
  const suite = parseCounts(summaryLine('(?:Test Suites|Test Files)'));
  const tests = parseCounts(summaryLine('Tests'));
  if (!suite || !tests) return null;
  if (suite.failed > 0 || tests.failed > 0) return 'failed';
  if (suite.passed < 1 || tests.passed < 1) return null;
  if (skipMajorityDetail(text)) return null; // 1 passed, 99 skipped: partial
  return 'passed';
}

/**
 * Parse a node --test run summary out of tool output. The spec reporter
 * prints "ℹ tests 2 / ℹ pass 2 / ℹ fail 0", the TAP reporter "# tests 2 /
 * # pass 2 / # fail 0". Returns 'passed', 'failed', or null (no complete
 * node summary present). Live 2026-12-10: `node search.test.mjs` passed
 * 2/2 but matched no recognizer, so a resumed debug run ended unverified
 * with the evidence in hand. Kept separate from testRunnerSummaryStatus
 * because a single-file `node --test <file>` summary must stay on the
 * focused path, not count as a full check (see observedCheckStatus).
 */
export function nodeTestSummaryStatus(output) {
  const text = String(output ?? '');
  const nodeCount = (label) => {
    // Last summary wins: a fake passing block printed before the
    // real failing block must not verify (masked-summary forge).
    const all = [...text.matchAll(new RegExp(`^(?:ℹ|#)\\s+${label}\\s+(\\d+)\\s*$`, 'gim'))];
    return all.length ? Number(all[all.length - 1][1]) : null;
  };
  const nodeTests = nodeCount('tests');
  const nodePass = nodeCount('pass');
  const nodeFail = nodeCount('fail');
  if (nodeTests === null && nodePass === null && nodeFail === null) return null;
  if (nodeFail !== null && nodeFail > 0) return 'failed';
  const nodeSkipped = (nodeCount('skipped') || 0) + (nodeCount('todo') || 0) + (nodeCount('cancelled') || 0);
  if (nodeTests !== null && nodePass !== null && nodePass + (nodeFail || 0) + nodeSkipped > nodeTests) return 'failed';
  if (skipMajorityDetail(text)) return null; // 1 pass, 99 skipped: partial
  // tests+pass counts are summary evidence even when a truncated
  // tail cut the fail line, and a pass+fail pair is evidence even
  // without the tests count; pass alone is not.
  if (nodePass !== null && nodePass >= 1
    && ((nodeTests !== null && nodeTests >= 1 && (nodeFail === 0 || nodeFail === null))
      || (nodeTests === null && nodeFail === 0))) return 'passed';
  return null;
}

/** A node:test file that defines no tests is not a check: Node's runner
 * reports the file itself as one passing test (`tests 1 / pass 1`), so a
 * no-test file with a passing summary looks green. Require at least one
 * node:test test/it/describe call in the source. */
export function nodeTestSourceHasCases(source) {
  const text = String(source ?? '');
  if (!text.trim()) return false;
  const hasAssert = /(?:^|[^\w$.])(?:assert\s*\.\s*[A-Za-z_$][\w$]*\s*\(|assert\s*\(|expect\s*\()/m.test(text);
  if (/\bnode:test\b/.test(text)) return hasAssert && /(?:^|[^\w$.])(?:test|it)(?:\.(?:only|concurrent))?\s*\(/m.test(text);
  // Plain assertion scripts run by `node --test` (no node:test import) still
  // exercise code: count assert./expect calls, but not import-only files.
  return /(?:^|[^\w$.])(?:assert\s*\.\s*[A-Za-z_$][\w$]*\s*\(|assert\s*\(|expect\s*\()/m.test(text);
}

/** Bounded read of the test file(s) a `node --test` command runs, so
 * focused/whole-project checks can reject a test file with no test cases.
 * Returns undefined when the command is not a supported node --test form. */
export async function readNodeTestSource(root, command) {
  let cmd = String(command ?? '').trim();
  let base = String(root ?? '');
  const cd = /^cd ([A-Za-z0-9_][A-Za-z0-9_.\/-]*) && (.+)$/.exec(cmd);
  if (cd && !cd[1].split('/').includes('..')) { base = path.join(base, cd[1]); cmd = cd[2].trim(); }
  if (!root) return undefined;
  let nodeArgs = null;
  const m = /^node --test(?:\s+(.+))?$/.exec(cmd);
  if (m) {
    nodeArgs = m[1] ? m[1].trim().split(/\s+/) : [];
  } else if (/^(?:npm test|npm run test)$/.test(cmd)) {
    // `npm test` is a node --test command only when package.json says so.
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(path.resolve(base), 'package.json'), 'utf8'));
      const script = String(pkg?.scripts?.test ?? '').trim();
      const sm = /^node --test(?:\s+(.+))?$/.exec(script);
      if (!sm) return undefined;
      nodeArgs = sm[1] ? sm[1].trim().split(/\s+/) : [];
    } catch { return undefined; }
  } else {
    return undefined;
  }
  const explicit = nodeArgs.length ? nodeArgs : null;
  let files = [];
  if (explicit) {
    for (const arg of explicit) {
      const rel = arg.replace(/^\.\//, '');
      if (rel.split('/').includes('..') || !isTestFilePath(rel)) return undefined;
      files.push(rel);
    }
  } else {
    const skip = new Set(['node_modules', '.git', '.termux-code']);
    const walk = async (dir, rel) => {
      if (files.length >= 40) return;
      let entries;
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (files.length >= 40) return;
        if (entry.isDirectory()) {
          if (!skip.has(entry.name)) await walk(path.join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
        } else if (entry.isFile()) {
          const p = rel ? `${rel}/${entry.name}` : entry.name;
          if (isTestFilePath(p)) files.push(p);
        }
      }
    };
    await walk(path.resolve(base), '');
  }
  if (!files.length) return null;
  let source = '';
  for (const rel of files.slice(0, 40)) {
    try {
      const abs = path.join(path.resolve(base), rel);
      const info = await fs.lstat(abs);
      if (!info.isFile() || info.size > 256 * 1024) continue;
      source += `\n${await fs.readFile(abs, 'utf8')}`;
    } catch { /* unreadable file is not evidence */ }
  }
  return source;
}

/** Check whether a test command has real test cases, with a plain reason.
 * Returns { status, reason } where reason is "test file has no test cases"
 * when the runner printed a passing summary but the source defines no tests. */
export async function testEvidenceWithSource(root, command, output, opts = {}) {
  let testSource = opts.testSource;
  if (testSource === undefined) {
    testSource = await readNodeTestSource(root, command).catch(() => undefined);
  }
  if (testSource !== undefined && testSource !== null && !nodeTestSourceHasCases(testSource)) {
    return { status: null, reason: 'test file has no test cases', testSource };
  }
  const merged = testSource !== undefined ? { ...opts, testSource } : opts;
  return { status: observedCheckStatus(command, output, merged), reason: null, testSource };
}

/** Recognize a single relative Node test file, without accepting shell
 * composition, flags, or paths outside the workspace. Discovered tests are not
 * evidence of passing assertions: the runner also counts skipped and TODO tests. */
export function focusedNodeCheckStatus(command, output, opts = {}) {
  const cmd = String(command ?? '').trim();
  if (cmd.length > 220 || !/^node --test (?:\.\/)?(?:[a-z0-9][a-z0-9_.-]*\/)*[a-z0-9][a-z0-9_.-]*\.(?:test|spec)\.(?:mjs|cjs|js)$/i.test(cmd)) return null;
  if (opts.testSource != null && !nodeTestSourceHasCases(opts.testSource)) return null;
  const text = String(output ?? '');
  const exit = /^exit (\d+)\r?(?:\n|$)/.exec(text);
  if (!exit || !(/^(?:#|ℹ) tests [1-9]\d*\r?$/m.test(text))) return null;
  if (Number(exit[1]) !== 0) return 'failed';
  return nodeTestSummaryStatus(text);
}

/**
 * Is a focused single-file check actually the whole project's check?
 * Live 2026-12-16: a from-scratch build created exactly one test file
 * and ran `node --test src/store.test.mjs` three times, all passing,
 * yet the run ended "unverified" because a focused check never counts
 * as project verification. When that file is the only test file in the
 * workspace, focused and whole-project are the same thing. With other
 * test files present the focused rule stands: one file passing does
 * not verify the rest.
 */
export async function focusedIsWholeProject(root, command) {
  const cmd = String(command ?? '').trim();
  const match = /^node --test (?:\.\/)?(\S+)$/.exec(cmd);
  if (!root || !match || !isTestFilePath(match[1])) return false;
  const target = match[1].replace(/^\.\//, '');
  const skip = new Set(['node_modules', '.git', '.termux-code']);
  let found = 0;
  const walk = async (dir, rel) => {
    if (found > 1) return;
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (found > 1) return;
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) await walk(path.join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
      } else if (entry.isFile()) {
        const p = rel ? `${rel}/${entry.name}` : entry.name;
        if (isTestFilePath(p)) found += 1;
      }
    }
  };
  await walk(root, '');
  return found === 1;
}

/** Extensions `node --check` can parse without executing. */
const SYNTAX_CHECK_EXTS = new Set(['.js', '.mjs', '.cjs']);
const SYNTAX_CHECK_MAX_FILES = 20;
const SYNTAX_CHECK_TIMEOUT_MS = 5_000;

/** Parse one JS file with `node --check`: syntax only, never executed. */
/** One `node --check` run on one path. */
function nodeCheckOnce(absPath, timeoutMs) {
  return new Promise((resolve) => {
    let timedOut = false;
    const child = spawn(process.execPath, ['--check', absPath], { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ ok: false, error: 'could not run node --check', timeout: false });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return resolve({ ok: false, error: 'timed out', timeout: true });
      if (code === 0) return resolve({ ok: true });
      const detail = stderr.split('\n')
        .filter((line) => !/^\s+at\s/.test(line) && !/^Node\.js v/.test(line))
        .join('\n').trim().split('\n').slice(-3).join('\n').trim();
      resolve({ ok: false, error: detail || `node --check exited ${code}`, timeout: false });
    });
  });
}

/**
 * `node --check` on a JS file, with a second pass for the Node 20/22 hole:
 * a `.js` file that reads like ESM exits 0 there even with a real syntax
 * error (verified: `export const x = ;` passes `node --check` on Node 22
 * and fails on Node 24). When the first check passes but the file has a
 * top-level import/export, the same content is checked again as `.mjs`,
 * where the ESM parser runs on every version; the temp path is rewritten
 * to the real file in the error. A timeout on the second pass is a skip,
 * not a failure — the first pass already passed.
 */
async function nodeCheckSyntax(absPath, timeoutMs) {
  const first = await nodeCheckOnce(absPath, timeoutMs);
  if (!first.ok || path.extname(absPath).toLowerCase() !== '.js') return first;
  let text = '';
  try { text = await fs.readFile(absPath, 'utf8'); } catch { return first; }
  if (!/^\s*(import|export)\s/m.test(text)) return first;
  const tmp = path.join(tmpdir(), `tc-syntax-${process.pid}-${randomUUID()}.mjs`);
  try {
    await fs.writeFile(tmp, text);
    const second = await nodeCheckOnce(tmp, timeoutMs);
    if (second.ok || second.timeout) return first;
    return { ok: false, error: String(second.error || '').replaceAll(tmp, absPath), timeout: false };
  } catch {
    return first;
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
}

/** One argv spawn for a syntax parse; never a shell, never executes the file. */
function spawnCheckOnce(bin, args, timeoutMs, label) {
  return new Promise((resolve) => {
    let timedOut = false;
    let child;
    try {
      child = spawn(bin, args, { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch {
      return resolve({ ok: false, error: `could not run ${label}`, timeout: false, missing: true });
    }
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: `could not run ${label}`, timeout: false, missing: err?.code === 'ENOENT' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return resolve({ ok: false, error: 'timed out', timeout: true });
      if (code === 0) return resolve({ ok: true });
      const detail = stderr.trim().split('\n').slice(-3).join('\n').trim();
      resolve({ ok: false, error: detail || `${label} exited ${code}`, timeout: false });
    });
  });
}

/**
 * Parse one Python file without executing it and without writing
 * __pycache__: compile() the source in a throwaway interpreter.
 * python3 first, then python (Termux ships `python`); if neither
 * exists the file is skipped by the caller, never failed — a missing
 * interpreter is a runner problem, not a syntax error in the work.
 */
async function pythonCheckSyntax(absPath, timeoutMs) {
  const code = 'import sys; compile(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1], "exec")';
  let result = await spawnCheckOnce('python3', ['-c', code, absPath], timeoutMs, 'python compile check');
  if (result.missing) result = await spawnCheckOnce('python', ['-c', code, absPath], timeoutMs, 'python compile check');
  if (result.missing) return { ok: false, error: 'no python interpreter found', timeout: true };
  return result;
}

async function jsonCheckSyntax(absPath) {
  try {
    JSON.parse(await fs.readFile(absPath, 'utf8'));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err).split('\n')[0], timeout: false };
  }
}

/**
 * Cheap targeted syntax pre-check on changed files: `node --check` for
 * JS (.js/.mjs/.cjs — parsed, never executed; the nearest package.json
 * type decides ESM vs CommonJS), a compile() parse for .py, `sh -n`
 * for .sh, and JSON.parse for .json. Python was missing here, so a
 * plain .py project could never pass this gate (live 2026-12-16/17).
 * Only the files
 * the run actually changed, never a whole-workspace scan (that is
 * verifyLocalProject's job). Returns { checked, failures }: checked is
 * [{ file, command }], failures is [{ file, command, error }]. Files that
 * cannot be read, time out, escape the workspace, or are not checkable
 * are skipped, never counted as failures — a stuck syntax check must not
 * block the finish it exists to enable.
 */
export async function syntaxCheckChangedFiles(root, files, { maxFiles = SYNTAX_CHECK_MAX_FILES, timeoutMs = SYNTAX_CHECK_TIMEOUT_MS } = {}) {
  const base = path.resolve(String(root ?? ''));
  const seen = new Set();
  const targets = [];
  for (const raw of files ?? []) {
    const rel = String(raw ?? '').trim();
    if (!rel || rel.startsWith('(')) continue;
    const ext = path.extname(rel).toLowerCase();
    if (!SYNTAX_CHECK_EXTS.has(ext) && !['.json', '.py', '.sh'].includes(ext)) continue;
    const abs = path.resolve(base, rel);
    const relToBase = path.relative(base, abs);
    if (relToBase.startsWith('..') || path.isAbsolute(relToBase)) continue;
    if (seen.has(abs)) continue;
    seen.add(abs);
    targets.push({ rel, abs, ext });
    if (targets.length >= maxFiles) break;
  }
  const outcomes = new Array(targets.length);
  let next = 0;
  async function check(target) {
    const isFile = await fs.stat(target.abs).then((s) => s.isFile(), () => false);
    if (!isFile) return null;
    const command = target.ext === '.json' ? `json parse ${target.rel}`
      : target.ext === '.py' ? `python compile ${target.rel}`
      : target.ext === '.sh' ? `sh -n ${target.rel}`
      : `node --check ${target.rel}`;
    const result = target.ext === '.json'
      ? await jsonCheckSyntax(target.abs)
      : target.ext === '.py'
        ? await pythonCheckSyntax(target.abs, timeoutMs)
        : target.ext === '.sh'
          ? await spawnCheckOnce('sh', ['-n', target.abs], timeoutMs, 'sh -n')
          : await nodeCheckSyntax(target.abs, timeoutMs);
    return { file: target.rel, command, result };
  }
  // Independent parse-only checks can overlap, but small devices should
  // never have more than three check processes competing for resources.
  const workers = Math.min(targets.length, availableParallelism(), 3);
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < targets.length) {
      const index = next++;
      outcomes[index] = await check(targets[index]);
    }
  }));
  const checked = [];
  const failures = [];
  for (const outcome of outcomes) {
    if (!outcome) continue;
    const { file, command, result } = outcome;
    if (result.ok) checked.push({ file, command });
    else if (!result.timeout) failures.push({ file, command, error: result.error });
  }
  return { checked, failures };
}

/** The message that sends a syntax pre-check failure back to the model. */
export function syntaxFailureMessage(failures, attempt, maxAttempts) {
  return [
    `[verify] Syntax check failed on ${failures.length === 1 ? 'the changed file' : 'changed files'}. Attempt ${attempt} of ${maxAttempts}.`,
    '',
    ...failures.map((f) => `- ${f.file}: ${f.error}`),
    '',
    'Fix the syntax error in the code, then the check runs again automatically. If this failure is unrelated to your change, say so in one line instead of changing unrelated code.',
  ].join('\n');
}
