/**
 * IP rotation layer for the Venice guest endpoint.
 *
 * Sits on top of lib/proxy.mjs without modifying it. When rotation is
 * on, every proxied call goes through the next pool entry and that
 * entry's counter bumps; after N calls (default 40) the pool advances
 * to the next IP. Five IPs at forty each is the 200/day target.
 *
 * Pool lives in ~/.termux-code/proxy/rotate.json alongside local.json.
 * CLI: /proxy rotate on|off|every N|add <url>|load <file>|status.
 *
 * Honest limit: rotation only helps if pool entries are real remote
 * proxies with different egress IPs. A local spawned proxy does not
 * change geolocation.
 */

import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { parseProxyUrl, maskProxyUrl, proxyStateDir } from './proxy.mjs';

const ROTATE_FILE = 'rotate.json';
const DEFAULT_EVERY = 40;

function rotateFile(home = os.homedir()) {
  return path.join(proxyStateDir(home), ROTATE_FILE);
}

async function readState(home) {
  try {
    const raw = await fs.readFile(rotateFile(home), 'utf8);
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return emptyState();
    return {
      enabled: Boolean(data.enabled),
      every: Number.isInteger(data.every) && data.every > 0 ? data.every : DEFAULT_EVERY,
      index: Number.isInteger(data.index) && data.index >= 0 ? data.index : 0,
      counts: data.counts && typeof data.counts === 'object' ? data.counts : {},
      urls: Array.isArray(data.urls) ? data.urls.filter((u) => typeof u === 'string') : [],
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') return emptyState();
    throw err;
  }
}

function emptyState() {
  return { enabled: false, every: DEFAULT_EVERY, index: 0, counts: {}, urls: [] };
}

async function writeState(home, state) {
  await fs.mkdir(proxyStateDir(home), { recursive: true });
  const tmp = rotateFile(home) + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(state, null, 2) + '
', 'utf8);
  await fs.rename(tmp, rotateFile(home));
}

/** Validate and normalize a pool URL; returns { ok, url } or { ok:false, reason }. */
export function validatePoolUrl(value) {
  const parsed = parseProxyUrl(value);
  if (!parsed.ok) return parsed;
  return { ok: true, url: parsed.proxy.url };
}

/**
 * Return the proxy URL the next call should use, bumping its counter.
 * Returns null when rotation is off or the pool is empty.
 */
export async function nextProxy(home = os.homedir()) {
  const state = await readState(home);
  if (!state.enabled || state.urls.length === 0) return null;
  const i = state.index % state.urls.length;
  const url = state.urls[i];
  const key = maskProxyUrl(url);
  state.counts[key] = (state.counts[key] || 0) + 1;
  if (state.counts[key] >= state.every) {
    state.counts[key] = 0;
    state.index = (i + 1) % state.urls.length;
  }
  await writeState(home, state);
  return url;
}

export async function getRotateStatus(home = os.homedir()) {
  const state = await readState(home);
  return {
    enabled: state.enabled,
    every: state.every,
    poolSize: state.urls.length,
    currentIndex: state.index,
    entries: state.urls.map((u) => ({
      url: maskProxyUrl(u),
      used: state.counts[maskProxyUrl(u)] || 0,
      budget: state.every,
    })),
  };
}

export async function setRotateEnabled(enabled, home = os.homedir()) {
  const state = await readState(home);
  state.enabled = Boolean(enabled);
  await writeState(home, state);
  return state.enabled;
}

export async function setRotateEvery(n, home = os.homedir()) {
  const every = Number(n);
  if (!Number.isInteger(every) || every < 1) {
    return { ok: false, reason: 'every must be a positive integer' };
  }
  const state = await readState(home);
  state.every = every;
  await writeState(home, state);
  return { ok: true, every };
}

export async function addPoolUrl(value, home = os.homedir()) {
  const parsed = validatePoolUrl(value);
  if (!parsed.ok) return parsed;
  const state = await readState(home);
  if (state.urls.includes(parsed.url)) {
    return { ok: false, reason: 'url already in pool' };
  }
  state.urls.push(parsed.url);
  await writeState(home, state);
  return { ok: true, url: maskProxyUrl(parsed.url), poolSize: state.urls.length };
}

export async function removePoolUrl(value, home = os.homedir()) {
  const parsed = validatePoolUrl(value);
  if (!parsed.ok) return parsed;
  const state = await readState(home);
  const before = state.urls.length;
  state.urls = state.urls.filter((u) => u !== parsed.url);
  if (state.urls.length === before) return { ok: false, reason: 'url not in pool' };
  if (state.index >= state.urls.length) state.index = 0;
  delete state.counts[maskProxyUrl(parsed.url)];
  await writeState(home, state);
  return { ok: true, poolSize: state.urls.length };
}

export async function loadPoolFile(filePath, home = os.homedir()) {
  const raw = await fs.readFile(filePath, 'utf8);
  const lines = raw.split(/?
/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const added = [];
  const errors = [];
  for (const line of lines) {
    const r = await addPoolUrl(line, home);
    if (r.ok) added.push(r.url);
    else errors.push(`${maskProxyUrl(line)}: ${r.reason}`);
  }
  return { added, errors };
}

export async function resetCounts(home = os.homedir()) {
  const state = await readState(home);
  state.counts = {};
  state.index = 0;
  await writeState(home, state);
  return { ok: true };
}

/**
 * Wrap proxyFetch (or any fetch-like fn) so rotation applies when on.
 */
export function withRotation(fetchFn) {
  return async function rotatedFetch(url, init = {}) {
    const proxyUrl = await nextProxy();
    if (proxyUrl) {
      init = { ...init, proxy: proxyUrl };
    }
    return fetchFn(url, init);
  };
}
