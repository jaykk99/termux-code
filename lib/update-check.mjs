/**
 * Silent, once-a-day startup update check.
 *
 * The check must never delay or break a session: all I/O is injectable, every
 * failure returns quietly, and the result is cached for 24 hours. `--no-update
 * -check` (or disabled:true) performs no network or cache reads.
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const UPDATE_CACHE_MS = 24 * 60 * 60 * 1000;
export const UPDATE_REPO = 'jaykk99/termux-code';

export function compareVersions(a, b) {
  const parse = (v) => String(v ?? '').replace(/^v/i, '').split('-')[0].split('.').map((n) => {
    const x = Number.parseInt(n, 10);
    return Number.isFinite(x) ? x : 0;
  });
  const left = parse(a);
  const right = parse(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const x = left[i] || 0;
    const y = right[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export async function readPackageVersion(packageUrl = new URL('../package.json', import.meta.url)) {
  const pkg = JSON.parse(await fs.readFile(packageUrl, 'utf8'));
  return String(pkg.version || '0.0.0');
}

function defaultCachePath(home = os.homedir()) {
  return path.join(home, '.termux-code', 'update-check.json');
}

export function formatUpdateLine(result) {
  if (!result?.available || !result.latest) return '';
  const current = result.current ? ` (installed ${result.current})` : '';
  return `Update available: termux-code ${result.latest}${current} — npm i -g termux-code`;
}

/**
 * @returns {Promise<{available:boolean, latest:string|null, current:string,
 *   checkedAt:number, source:'cache'|'network'|'disabled'|'error'}>}
 */
export async function checkForUpdate({
  currentVersion = null,
  repo = UPDATE_REPO,
  fetchImpl = globalThis.fetch,
  cachePath = defaultCachePath(),
  now = Date.now(),
  maxAgeMs = UPDATE_CACHE_MS,
  disabled = false,
} = {}) {
  const current = String(currentVersion || await readPackageVersion().catch(() => '0.0.0'));
  if (disabled) {
    return { available: false, latest: null, current, checkedAt: now, source: 'disabled' };
  }

  let cached = null;
  try {
    cached = JSON.parse(await fs.readFile(cachePath, 'utf8'));
  } catch {
    cached = null;
  }
  if (cached && Number.isFinite(Number(cached.checkedAt)) && now - Number(cached.checkedAt) < maxAgeMs) {
    return {
      available: Boolean(cached.latest && compareVersions(cached.latest, current) > 0),
      latest: cached.latest || null,
      current,
      checkedAt: Number(cached.checkedAt),
      source: 'cache',
    };
  }

  // A failed check is cached too: without this, a 429/offline answer
  // re-hit the host on every single startup instead of once a day.
  const fallback = async () => {
    try {
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      await fs.writeFile(cachePath,
        JSON.stringify({ latest: cached?.latest || null, current, checkedAt: now }) + '\n', { mode: 0o600 });
    } catch { /* read-only home: the check stays best-effort */ }
    return {
      available: Boolean(cached?.latest && compareVersions(cached.latest, current) > 0),
      latest: cached?.latest || null,
      current,
      checkedAt: now,
      source: cached ? 'cache' : 'error',
    };
  };

  try {
    if (typeof fetchImpl !== 'function') return fallback();
    const url = `https://raw.githubusercontent.com/${repo}/main/package.json`;
    const res = await fetchImpl(url, { headers: { accept: 'application/json' } });
    if (!res?.ok) return fallback();
    const body = await res.json();
    const latest = String(body?.version || '').trim();
    if (!latest) return fallback();
    const result = {
      available: compareVersions(latest, current) > 0,
      latest,
      current,
      checkedAt: now,
      source: 'network',
    };
    try {
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      await fs.writeFile(cachePath, JSON.stringify({ latest, current, checkedAt: now }) + '\n', { mode: 0o600 });
    } catch {
      // A read-only home must not turn a successful check into a failure.
    }
    return result;
  } catch {
    return fallback();
  }
}
