/**
 * /update run seam: pinned, verified, non-blocking.
 * Old path froze REPL, executed streaming
 * unpinned script, installer cloned whatever main was then.
 * Now resolve main sha, download install.sh at that sha, verify
 * shape + sha256, temp file, async bash with TERMUX_CODE_REF;
 * installer checks out + verifies exact commit. Fail closed.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const UPDATE_REPO = 'https://github.com/jaykk99/termux-code.git';
export const UPDATE_TIMEOUT_MS = 600_000;
const SHA_RE = /^[a-f0-9]{40}$/i;

export function installerUrlForRef(ref) {
  if (!SHA_RE.test(String(ref || ''))) return null;
  return `https://raw.githubusercontent.com/jaykk99/termux-code/${String(ref).toLowerCase()}/public/install.sh`;
}

export function verifyInstallerText(text) {
  const body = String(text ?? '');
  if (body.length < 1000 || body.length > 200_000) return { ok: false, reason: 'installer size out of range' };
  if (!/^#!.*\bbash\b/.test(body)) return { ok: false, reason: 'installer has no bash shebang' };
  if (!body.includes('termux-code installer')) return { ok: false, reason: 'installer marker missing' };
  if (!body.includes('TERMUX_CODE_REF')) return { ok: false, reason: 'installer does not honour the pinned ref' };
  // Truncation guard: main() wrapper called on the last line; a
  // download cut off before it must never execute partial code.
  if (!/^main "\$@"\s*$/m.test(body.trimEnd().split('\n').slice(-2).join('\n'))) {
    return { ok: false, reason: 'installer truncated (no main call at end)' };
  }
  return { ok: true, sha256: createHash('sha256').update(body).digest('hex') };
}

const ENV_ALLOW = ['HOME','PATH','PREFIX','TERM','LANG','LC_ALL','TMPDIR','TERMUX_CODE_GATEWAY','TERMUX_CODE_TOKEN','HTTPS_PROXY','HTTP_PROXY','https_proxy','http_proxy','NO_PROXY','no_proxy','TERMUX_CODE_BRO_URL','TERMUX_CODE_BRO_CODE'];
export function sanitizedUpdateEnv(env = {}) {
  const out = {};
  for (const k of ENV_ALLOW) if (env[k] !== undefined) out[k] = env[k];
  return out;
}
function runCapture(command, args, { timeoutMs = 30_000, env = process.env, spawnFn = spawn } = {}) {
  return new Promise((resolve) => {
    let out = ''; let err = ''; let done = false;
    let child;
    try { child = spawnFn(command, args, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { resolve({ status: 1, stdout: '', stderr: '', error: e }); return; }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true;
      // Kill whole group: bash-only kill orphaned curl/git/installer.
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (d) => { if (out.length < 4_194_304) out += d; });
    child.stderr?.on('data', (d) => { if (err.length < 4_194_304) err += d; });
    child.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); resolve({ status: 1, stdout: out, stderr: err, error: e }); } });
    child.on('close', (status) => { if (!done) { done = true; clearTimeout(timer); resolve({ status: status ?? 1, stdout: out, stderr: err, timedOut }); } });
  });
}

export async function resolveMainRef({ repo = UPDATE_REPO, spawnFn = spawn, timeoutMs = 30_000 } = {}) {
  let res = await runCapture('git', ['ls-remote', repo, 'refs/heads/main'], { spawnFn, timeoutMs });
  if (res.status !== 0) res = await runCapture('git', ['ls-remote', repo, 'refs/heads/main'], { spawnFn, timeoutMs });
  const sha = String(res.stdout || '').trim().split(/\s+/)[0] || '';
  if (res.status !== 0 || !SHA_RE.test(sha)) {
    return { ok: false, reason: `could not resolve main HEAD (${String(res.stderr || res.error?.message || res.status).slice(0, 200)})` };
  }
  return { ok: true, ref: sha.toLowerCase() };
}

export async function runPinnedUpdate({
  fetchFn = globalThis.fetch, spawnFn = spawn, env = process.env,
  timeoutMs = UPDATE_TIMEOUT_MS, repo = UPDATE_REPO, tmpDir = null, failedCommit = null,
} = {}) {
  const resolved = await resolveMainRef({ repo, spawnFn });
  if (!resolved.ok) return { status: 1, log: `pinned update aborted: ${resolved.reason}\n`, ref: null };
  const { ref } = resolved;
  if (failedCommit && (ref.startsWith(String(failedCommit).toLowerCase()) || String(failedCommit).toLowerCase().startsWith(ref))) {
    return { status: 1, alreadyFailed: true, log: `pinned update skipped: ${ref} already failed its start smoke; waiting for a newer build\n`, ref };
  }
  let text;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetchFn(installerUrlForRef(ref), { signal: AbortSignal.timeout(30_000) });
      if (!res?.ok) {
        if (attempt === 0 && (res?.status >= 500 || res?.status === 429)) continue;
        return { status: 1, log: `pinned update aborted: installer download HTTP ${res?.status ?? '?'}\n`, ref };
      }
      text = await res.text();
      break;
    } catch (err) {
      if (attempt === 1) return { status: 1, log: `pinned update aborted: installer download failed: ${err?.message || err}\n`, ref };
    }
  }
  const verified = verifyInstallerText(text);
  if (!verified.ok) return { status: 1, log: `pinned update aborted: ${verified.reason}\n`, ref };
  let dir;
  try { dir = tmpDir || await fs.mkdtemp(path.join(os.tmpdir(), 'tc-update-')); }
  catch (err) { return { status: 1, log: `pinned update aborted: temp dir failed: ${err?.message || err}\n`, ref }; }
  const file = path.join(dir, 'install.sh');
  try {
    await fs.writeFile(file, text, { mode: 0o600 });
    const res = await runCapture('bash', [file], { spawnFn, timeoutMs, env: { ...sanitizedUpdateEnv(env), TERMUX_CODE_REF: ref } });
    return {
      status: res.status,
      log: `pinned ref ${ref}\ninstaller sha256 ${verified.sha256}\n${res.timedOut ? 'installer timed out and was killed\n' : ''}${res.stdout || ''}${res.stderr || ''}${res.error ? `\n${res.error.message}` : ''}`,
      ref, sha256: verified.sha256,
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const short = (commit) => String(commit || '').slice(0, 7);

/** True when the installer log proves the new build swapped onto disk. */
export function updateSwappedFromLog(log) {
  const text = String(log ?? '');
  return /(?:Updated on disk|new build is already on disk|^\s*›?\s*Installed termux-code\b|^Installed termux-code\b)/m.test(text);
}

/** One plain result line, always: silent no-switch read as broken. */
export function updateResultLine({ status, before, after, switchWillHappen, swapped = false }) {
  if (status !== 0) {
    // Truthful: swap may have landed before a late failure/timeout.
    const onDiskChanged = Boolean(after && before && !after.startsWith(before) && !before.startsWith(after));
    if (after && (swapped || onDiskChanged)) {
      if (switchWillHappen) return `Updated to ${short(after)}, switching this session to it.`;
      return swapped
        ? `Updated on disk to ${short(after)}; restart termux-code to use it. /details update shows why.`
        : `Updated to ${short(after)}. Restart termux-code to use it.`;
    }
    return 'Update failed, kept the current build. /details update shows why.';
  }
  if (before && after && (after.startsWith(before) || before.startsWith(after))) {
    return `Already on the latest build (${short(after)}).`;
  }
  if (after && switchWillHappen) return `Updated to ${short(after)}, switching this session to it.`;
  if (after) return `Updated to ${short(after)}. Restart termux-code to use it.`;
  return 'Update finished, but the new build could not be confirmed. /details update shows the log.';
}
