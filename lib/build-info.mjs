/**
 * Build identity: which exact copy of termux-code is running.
 *
 * Live complaint (2026-12-18): fixes merged to main but the phone
 * still showed the old glimpse report, and nothing on screen said
 * whether the install was current — package version has been 0.2.0
 * forever, so --version could not tell two builds apart. The
 * installer stamps .build-info.json (commit + install date) into
 * the app dir; a repo checkout falls back to its git HEAD. Startup
 * banner, --version and /doctor all show it, and the update check
 * compares the stamp against main so a stale install says so
 * plainly with the installer line.
 */
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const INSTALLER_LINE = 'curl -fsSL https://termux-code.pages.dev/install.sh | bash';
export const BUILD_INFO_FILE = '.build-info.json';

const APP_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const cleanSha = (value) => {
  const sha = String(value ?? '').trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha : null;
};

/** Parse installer stamp content; null when unusable. */
export function parseBuildStamp(text) {
  try {
    const raw = JSON.parse(String(text ?? ''));
    const commit = cleanSha(raw?.commit);
    if (!commit) return null;
    return {
      commit,
      installedAt: typeof raw.installedAt === 'string' ? raw.installedAt : null,
      source: 'installer',
    };
  } catch {
    return null;
  }
}

function gitHead(root) {
  return new Promise((resolvePromise) => {
    execFile('git', ['-C', root, 'rev-parse', 'HEAD'], { timeout: 2_000 },
      (err, stdout) => resolvePromise(err ? null : cleanSha(stdout)));
  });
}

/**
 * { version, commit, installedAt, source } for the running copy.
 * commit is null only when neither stamp nor git can name it.
 */
export async function readBuildInfo({ root = APP_ROOT, readFile = fs.readFile, head = gitHead } = {}) {
  let version = null;
  try {
    version = String(JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))?.version || '') || null;
  } catch { /* version stays null, said plainly */ }
  let stamp = null;
  try {
    stamp = parseBuildStamp(await readFile(path.join(root, BUILD_INFO_FILE), 'utf8'));
  } catch { /* repo checkout: no stamp */ }
  if (stamp) return { version, ...stamp };
  const commit = await head(root).catch(() => null);
  return { version, commit, installedAt: null, source: commit ? 'git' : 'unknown' };
}

/** One plain line: termux-code 0.2.0 · build abc1234 (installed 2026-12-18) */
export function formatBuildLine(info = {}) {
  const version = info.version ? `termux-code ${info.version}` : 'termux-code (version unavailable)';
  if (!info.commit) return `${version} · build unknown — reinstall to stamp it: ${INSTALLER_LINE}`;
  const when = info.installedAt ? ` (installed ${String(info.installedAt).slice(0, 10)})` : '';
  return `${version} · build ${info.commit.slice(0, 7)}${when}`;
}

/**
 * Stale verdict from an update-check result: true only when both
 * commits are known and differ. Unknown never reads as current.
 */
export function staleInstallLine(info = {}, update = null) {
  const latest = cleanSha(update?.latestCommit);
  if (!latest) return '';
  if (!info.commit) {
    return `Install build is unknown, main is ${latest.slice(0, 7)} — reinstall so fixes land: ${INSTALLER_LINE}`;
  }
  if (latest.startsWith(info.commit) || info.commit.startsWith(latest)) return '';
  return `Stale install: build ${info.commit.slice(0, 7)}, main is ${latest.slice(0, 7)} — update with: ${INSTALLER_LINE}`;
}
