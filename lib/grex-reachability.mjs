/**
 * GrexLabs reachability probe, persisted per install/environment with a TTL.
 *
 * GrexLabs free ids answer keyless from a phone IP, but the cloud VM gets
 * a Cloudflare challenge (HTTP 403). Probe GET /api/v1/models once per TTL:
 * reachable hosts use the route normally; a blocked host is skipped fast
 * instead of burning a request on an HTML challenge page. No proxy rotation
 * and no Cloudflare bypass: the answer is recorded as blocked until the TTL
 * expires and the owner can retry from the phone IP.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { proxyFetch } from './proxy.mjs';

export const GREX_MODELS_URL = 'https://www.grexlabs.in/api/v1/models';
export const GREX_REACHABLE_TTL_MS = 6 * 60 * 60 * 1000;
export const GREX_BLOCKED_TTL_MS = 60 * 60 * 1000;
export const GREX_ERROR_TTL_MS = 5 * 60 * 1000;

function looksLikeCloudflare(status, text) {
  const body = String(text || '');
  if (/just a moment\.\.\.|checking your browser before accessing|cf-chl-|challenge-platform|cloudflare ray id|attention required!\s*\|\s*cloudflare/i.test(body)) return true;
  if (/<html[\s>]/i.test(body) && /cloudflare|challenge/i.test(body)) return true;
  return Number(status) === 403 && /<html[\s>]/i.test(body);
}

export function grexReachabilityKey(env = process.env) {
  return String(env?.TERMUX_CODE_GREX_REACHABILITY_KEY || 'default');
}

export function grexReachabilityFile(env = process.env) {
  if (env?.TERMUX_CODE_GREX_REACHABILITY_FILE) return env.TERMUX_CODE_GREX_REACHABILITY_FILE;
  // Tests isolate caps with TERMUX_CODE_NO_SIGNUP_CAPS_FILE; keep the probe
  // cache beside that file so a live VM result cannot leak into temp tests.
  if (env?.TERMUX_CODE_NO_SIGNUP_CAPS_FILE) return `${env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE}.grex-reachability.json`;
  const home = env?.HOME || os.homedir();
  return path.join(home, '.termux-code', 'grex-reachability.json');
}

async function readState(file) {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : { version: 1, probes: {} };
  } catch {
    return { version: 1, probes: {} };
  }
}

async function writeState(file, state) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  await fs.rename(tmp, file);
}

function normalizeEntry(entry, now) {
  if (!entry || typeof entry !== 'object') return null;
  const until = Date.parse(entry.until || entry.blockedUntil || '');
  if (Number.isFinite(until) && until <= now) return null;
  return {
    reachable: entry.reachable === true,
    status: Number(entry.status) || null,
    reason: typeof entry.reason === 'string' ? entry.reason : '',
    checkedAt: entry.checkedAt || null,
    until: Number.isFinite(until) ? new Date(until).toISOString() : null,
  };
}

/** Return a fresh persisted probe result, or null when absent/expired. */
export async function readGrexCached({ env = process.env, now = Date.now() } = {}) {
  const override = String(env?.TERMUX_CODE_GREX_REACHABILITY || '').trim().toLowerCase();
  if (override === 'blocked' || override === '0' || override === 'false') {
    return {
      reachable: false,
      status: 403,
      reason: 'blocked (Cloudflare challenge from this IP; override TERMUX_CODE_GREX_REACHABILITY=blocked)',
      checkedAt: new Date(now).toISOString(),
      until: new Date(now + GREX_BLOCKED_TTL_MS).toISOString(),
      source: 'env',
    };
  }
  if (override === 'reachable' || override === '1' || override === 'true') {
    return {
      reachable: true,
      status: 200,
      reason: 'reachable',
      checkedAt: new Date(now).toISOString(),
      until: new Date(now + GREX_REACHABLE_TTL_MS).toISOString(),
      source: 'env',
    };
  }
  const file = grexReachabilityFile(env);
  const state = await readState(file);
  const entry = normalizeEntry(state.probes?.[grexReachabilityKey(env)], now);
  return entry ? { ...entry, source: 'cache' } : null;
}

/** Record a probe result (used by the probe and by a live Cloudflare failure). */
export async function recordGrexReachability({
  reachable,
  status = null,
  reason = '',
  env = process.env,
  now = Date.now(),
  ttlMs = null,
} = {}) {
  const ok = reachable === true;
  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : ok ? GREX_REACHABLE_TTL_MS : (Number(status) === 0 ? GREX_ERROR_TTL_MS : GREX_BLOCKED_TTL_MS);
  const file = grexReachabilityFile(env);
  const state = await readState(file);
  if (!state.probes || typeof state.probes !== 'object') state.probes = {};
  const entry = {
    reachable: ok,
    status: Number(status) || null,
    reason: String(reason || (ok ? 'reachable' : 'blocked')),
    checkedAt: new Date(now).toISOString(),
    until: new Date(now + ttl).toISOString(),
  };
  state.version = 1;
  state.probes[grexReachabilityKey(env)] = entry;
  await writeState(file, state);
  return { ...entry, source: 'probe' };
}

/**
 * Probe GrexLabs models endpoint (keyless) and persist the result for the
 * TTL. With force=false a fresh cached result is returned without a network
 * call. Never throws: a network error becomes a short blocked/unreachable
 * record so the failover walk can skip fast.
 */
export async function probeGrexReachability({
  env = process.env,
  now = Date.now(),
  fetchImpl = proxyFetch,
  force = false,
  timeoutMs = 8_000,
} = {}) {
  const override = String(env?.TERMUX_CODE_GREX_REACHABILITY || '').trim().toLowerCase();
  if (!force) {
    if (override) {
      const cached = await readGrexCached({ env, now });
      if (cached) return cached;
    }
    const cached = await readGrexCached({ env, now });
    if (cached) return cached;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, Number(timeoutMs) || 8_000));
  try {
    const res = await fetchImpl(GREX_MODELS_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    let text = '';
    try { text = await res.text(); } catch { text = ''; }
    const status = Number(res?.status) || 0;
    if (looksLikeCloudflare(status, text)) {
      return await recordGrexReachability({
        reachable: false,
        status: status || 403,
        reason: `blocked (Cloudflare challenge, HTTP ${status || 403}; use the phone IP or retry later)`,
        env, now,
      });
    }
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    const hasModels = parsed && (Array.isArray(parsed.data) || Array.isArray(parsed.models));
    if (res?.ok && hasModels) {
      return await recordGrexReachability({
        reachable: true,
        status,
        reason: `reachable (HTTP ${status}; models list answered keyless)`,
        env, now,
      });
    }
    return await recordGrexReachability({
      reachable: false,
      status,
      reason: `blocked (HTTP ${status || 'error'} from GrexLabs models probe; use the phone IP or retry later)`,
      env, now,
    });
  } catch (err) {
    const aborted = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    const reason = aborted
      ? 'unreachable (GrexLabs models probe timed out; route skipped briefly)'
      : 'unreachable (GrexLabs models probe failed; route skipped briefly)';
    return await recordGrexReachability({ reachable: false, status: 0, reason, env, now, ttlMs: GREX_ERROR_TTL_MS });
  } finally {
    clearTimeout(timer);
  }
}

export function grexBlockedError(reach, label = 'GrexLabs') {
  const detail = reach?.reason || 'blocked from this IP';
  const err = new Error(`${label} is ${detail}. The route is skipped fast; try from a phone IP or retry later.`);
  err.code = 'GREX_BLOCKED';
  err.routeFailure = 'blocked';
  err.blocked = true;
  err.status = Number(reach?.status) || 403;
  err.retryable = false;
  if (reach?.until) err.blockedUntil = reach.until;
  return err;
}
