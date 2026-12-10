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

import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

/** Tools whose success means files on disk changed. */
export const WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'multi_edit',
  'apply_patch',
  // Frontier surgery: these change the tree too, so the project's check runs
  // after them just as it does after an edit.
  'move_file',
  'delete_file',
  'download_file',
]);

/** True when a write tool's result says it actually wrote something. */
export function wroteFiles(name, result) {
  // A checkpoint SNAPSHOT writes only under .termux-code/ and returns
  // "Created checkpoint ..."; running the project's tests for that would make
  // the safety step cost a test run. Only its restore counts as a change.
  if (name === 'checkpoint') return /^Restored\b/.test(String(result ?? ''));
  return WRITE_TOOLS.has(name) && /^(Wrote|Edited|Created|Patched|Deleted|Moved|Downloaded|Restored)\b/.test(String(result ?? ''));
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
        if (entry.isFile() && /^test_.*\.py$/.test(entry.name)) return true;
      }
    } finally { await entries.close(); }
  } catch {}
  return false;
}

const PLACEHOLDER_TEST = /no test specified/i;

/**
 * The project's own check command, or null. Order: an npm test script
 * (not the npm-init placeholder), an npm build/typecheck/lint script,
 * `make test`, pytest, cargo, go.
 */
export async function detectVerifyCommand(root) {
  const pkg = await readJSON(path.join(root, 'package.json'));
  if (pkg?.scripts) {
    const s = pkg.scripts;
    if (typeof s.test === 'string' && s.test.trim() && !PLACEHOLDER_TEST.test(s.test)) return 'npm test';
    for (const name of ['typecheck', 'check', 'lint', 'build']) {
      if (typeof s[name] === 'string' && s[name].trim()) return `npm run ${name}`;
    }
  }
  try {
    const mk = await readManifest(path.join(root, 'Makefile'));
    if (/^test\s*:/m.test(mk)) return 'make test';
  } catch {
    /* no Makefile */
  }
  if (
    (await isRegularFile(path.join(root, 'pytest.ini'))) ||
    /pytest/.test(await readManifest(path.join(root, 'pyproject.toml'))) ||
    (await hasPythonTests(path.join(root, 'tests')))
  ) {
    return 'python -m pytest -q';
  }
  if (await isRegularFile(path.join(root, 'Cargo.toml'))) return 'cargo test';
  if (await isRegularFile(path.join(root, 'go.mod'))) return 'go test ./...';
  return null;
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

/** Conservative evidence for a simple, recognized shell check. Do not treat
 * echoed commands, compound scripts, or arbitrary tool output as test proof. */
export function observedCheckStatus(command, output) {
  const cmd = String(command ?? '').trim();
  if (!/^(?:npm test|npm run (?:test|build|lint|typecheck|check)|node --test|python3? -m pytest(?: -q)?|pytest(?: -q)?|cargo test|go test \.\/\.\.\.|make test)$/.test(cmd)) return null;
  const match = /^exit (\d+)\r?(?:\n|$)/.exec(String(output ?? ''));
  if (!match) return null;
  return Number(match[1]) === 0 ? 'passed' : 'failed';
}

/** Recognize a single relative Node test file, without accepting shell
 * composition, flags, or paths outside the workspace. The reporter's count keeps
 * a missing file or a zero-test run from counting as observed test evidence. */
export function focusedNodeCheckStatus(command, output) {
  const cmd = String(command ?? '').trim();
  if (cmd.length > 220 || !/^node --test (?:\.\/)?(?:[a-z0-9][a-z0-9_.-]*\/)*[a-z0-9][a-z0-9_.-]*\.(?:test|spec)\.(?:mjs|cjs|js)$/i.test(cmd)) return null;
  const text = String(output ?? '');
  const exit = /^exit (\d+)\r?(?:\n|$)/.exec(text);
  if (!exit || !(/^(?:#|ℹ) tests [1-9]\d*\r?$/m.test(text))) return null;
  return Number(exit[1]) === 0 ? 'passed' : 'failed';
}
