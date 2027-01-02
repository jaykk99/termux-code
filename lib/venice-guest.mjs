/**
 * Venice guest route state: per-model request counters and cap/error status.
 * The provider enforces its guest cap; failover parks the shared route for
 * 15 minutes. No browser, session, fingerprint or IP rotation is used.
 * Only timestamps and short reasons are stored — no identity data, prompt or reply.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Conservative shared daily guest budget, based on the live ~8/day limit. */
export const VENICE_GUEST_DAILY_BUDGET = 8;
export const VENICE_GUEST_STATE_PARK_MS = 15 * 60 * 1000;

export const VENICE_WORKER_DEPLOY_COMMAND = 'cd workers/venice-guest && npm install && npx wrangler deploy';

/** One clear line the CLI prints when the live Worker is the old build. */
export function veniceWorkerDeployLine() {
  return `Venice guest Worker is the old build; the owner must deploy it once with: ${VENICE_WORKER_DEPLOY_COMMAND}`;
}

/** Pull the human reason out of a runner/Worker error body, including nested
 *  { error: { message, attempts, lastReason } } from the local Venice runner. */
export function veniceRunnerFailureReason({ status = null, data = null, rawBody = '' } = {}) {
  const parseMaybe = (v) => {
    if (typeof v !== 'string') return v;
    const t = v.trim();
    if (!t.startsWith('{') && !t.startsWith('[')) return v;
    try { return JSON.parse(t); } catch { return v; }
  };
  const root = parseMaybe(data && typeof data === 'object' ? data : rawBody);
  let err = root && typeof root === 'object' ? root.error : null;
  err = parseMaybe(err);
  const obj = err && typeof err === 'object' ? err : null;
  const attempts = obj?.attempts ?? (root && typeof root === 'object' ? root.attempts : null);
  const lastReason = obj?.lastReason ?? (root && typeof root === 'object' ? root.lastReason : '') ?? '';
  let message = obj ? (obj.message || obj.lastReason || '') : (typeof err === 'string' ? err : '');
  if (!message && root && typeof root === 'object') message = root.message || root.lastReason || '';
  if (!message) message = String(rawBody || '').trim().slice(0, 200);
  let code = Number(status);
  if (!Number.isFinite(code) || code < 400) code = null;
  let reason = String(lastReason || message || '').trim();
  reason = reason.replace(/^venice\s+(?:guest\s+)?call failed:\s*/i, '');
  const prefixed = reason.match(/^(\d{3}):\s*([\s\S]*)$/);
  if (prefixed) {
    if (code === null) code = Number(prefixed[1]);
    reason = prefixed[2].trim();
  }
  if (!reason) reason = String(message || '').replace(/^\d{3}:\s*/, '').trim() || 'no reply';
  const n = Number(attempts);
  if (Number.isFinite(n) && n > 0 && !/after \d+ attempts?/i.test(reason)) {
    reason = `${reason} after ${n} attempt${n === 1 ? '' : 's'}${code ? ` (${code})` : ''}`;
  } else if (code && !reason.includes(`(${code})`)) {
    reason = `${reason} (${code})`;
  }
  return reason;
}

/** CLI-facing failure line: reason plus the runner URL that answered. */
export function formatVeniceRunnerFailure({ status = null, data = null, rawBody = '', url = '', label = 'venice' } = {}) {
  const reason = veniceRunnerFailureReason({ status, data, rawBody });
  const where = url ? ` at ${String(url).replace(/\/$/, '')}` : '';
  return `${label}: ${reason}${where}`;
}

/** Plain line for the Worker's DeepSeek login-only answer (HTTP 502 / code 1214). */
export const VENICE_DEEPSEEK_LOGIN_ONLY_MESSAGE =
  'venice guest: DeepSeek is login-only now, use GLM 4.7 Flash Heretic or Venice Unrestricted 1.2';

const VENICE_DEEPSEEK_LOGIN_ONLY_RE =
  /needs a login for DeepSeek|DeepSeek[^\n]{0,100}\(1214\)|\(1214\)[^\n]{0,100}DeepSeek|login-only now/i;

/** True when a Worker failure body says DeepSeek now needs a login. */
export function isVeniceDeepSeekLoginOnly(data, rawBody = '') {
  const text = [
    typeof data === 'string' ? data : JSON.stringify(data ?? ''),
    String(rawBody ?? ''),
  ].join(' ');
  return VENICE_DEEPSEEK_LOGIN_ONLY_RE.test(text);
}

/** One plain failure line; DeepSeek login-only always gets the exact reason. */
export function veniceGuestFailureLine({ status = null, data = null, rawBody = '', url = '', label = 'venice' } = {}) {
  if (isVeniceDeepSeekLoginOnly(data, rawBody)) return VENICE_DEEPSEEK_LOGIN_ONLY_MESSAGE;
  return formatVeniceRunnerFailure({ status, data, rawBody, url, label });
}

/**
 * Cap wording Venice's guest page / Worker can produce. Deliberately
 * about credits and daily limits, not generic errors: "rate limit" is
 * the browser-launch limit (minutes), a spent credit budget is the day.
 */
const CAP_RE =
  /daily limit reached|daily (?:guest )?(?:limit|allowance)|out of credits|credits? (?:are )?(?:exhausted|spent|used up)|(?:used|spent) all (?:your |the )?(?:guest )?credits|no credits? (?:remaining|left)|insufficient credits|guest (?:budget|allowance|credits?) (?:is )?(?:spent|exhausted|used)|limit reached[^.]{0,80}(?:tomorrow|upgrade|pro)/i;

/** True when an error/reply text says the daily guest credits are spent. */
export function isVeniceGuestCapText(text) {
  return CAP_RE.test(String(text ?? ''));
}

/**
 * A successful-looking reply that is really the cap notice scraped off
 * the page. Short only: a long genuine answer discussing credits is an answer.
 */
export function isVeniceGuestCapReply(text) {
  const t = String(text ?? '').trim();
  return t.length > 0 && t.length <= 600 && isVeniceGuestCapText(t);
}

/** Legacy helper kept for old state files and tests. */
export function veniceGuestCapUntil(now = Date.now()) {
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.min(now + 24 * 60 * 60 * 1000, Math.max(now + 60 * 60 * 1000, midnight));
}

/** Short plain line the CLI prints on guest events. */
export function guestSwitchLine({ fromLabel = null, toLabel = null, reason = null } = {}) {
  const label = fromLabel || toLabel;
  const normalized = String(reason || '').toLowerCase();
  if (normalized.includes('rate')) {
    return label
      ? `venice guest rate-limited on ${label}; guest route parked 15 min (no rotation)`
      : 'venice guest rate-limited; guest route parked 15 min (no rotation)';
  }
  if (normalized.includes('cap') || normalized.includes('credit')) {
    return label
      ? `venice guest capped on ${label}; guest route parked 15 min (no rotation)`
      : 'venice guest capped; guest route parked 15 min (no rotation)';
  }
  if (normalized.includes('fail') || normalized.includes('broken')) {
    return label
      ? `venice guest failed on ${label}; guest route parked 15 min (no rotation)`
      : 'venice guest failed; guest route parked 15 min (no rotation)';
  }
  return label
    ? `venice guest event on ${label}`
    : 'venice guest event';
}

export function veniceGuestStateFile(env = process.env, home = os.homedir()) {
  const override = env?.VENICE_GUEST_STATE_FILE;
  if (override === 'off') return null;
  if (typeof override === 'string' && override.trim()) return override;
  return path.join(home, '.termux-code', 'venice-guest.json');
}

function emptyState() {
  return {
    date: null,
    count: 0,
    capped: false,
    state: null,
    cappedUntil: null,
    resetAt: null,
    reason: null,
    models: {},
    updatedAt: null,
  };
}

/** Last recorded state, or null. Never throws; a corrupt file is no state. */
export function readVeniceGuestState({ env = process.env, home = os.homedir() } = {}) {
  const file = veniceGuestStateFile(env, home);
  if (!file) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return {
      date: typeof raw.date === 'string' ? raw.date : null,
      count: Number.isFinite(Number(raw.count)) ? Math.max(0, Number(raw.count)) : 0,
      capped: raw.capped === true,
      state: typeof raw.state === 'string' ? raw.state : null,
      cappedUntil: Number.isFinite(Number(raw.cappedUntil)) ? Number(raw.cappedUntil) : null,
      resetAt: Number.isFinite(Number(raw.resetAt)) ? Number(raw.resetAt) : null,
      reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 200) : null,
      models: raw.models && typeof raw.models === 'object' ? raw.models : {},
      updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : null,
    };
  } catch {
    return null;
  }
}

/**
 * Record a model attempt: bump its daily counter, mark capped if budget hit.
 * Best-effort: a read-only home or the hosted gateway must never fail a turn.
 */
export function recordVeniceGuestState(
  { model, capped = false, reason = null },
  { env = process.env, home = os.homedir(), now = Date.now() } = {},
) {
  const file = veniceGuestStateFile(env, home);
  if (!file) return null;
  const state = readVeniceGuestState({ env, home }) || emptyState();
  const today = new Date(now).toISOString().slice(0, 10);
  if (state.date !== today) {
    state.date = today;
    state.count = 0;
    state.capped = false;
    state.state = null;
    state.cappedUntil = null;
    state.resetAt = null;
    state.reason = null;
  }
  state.count += 1;
  if (capped) {
    state.capped = true;
    state.state = 'capped';
    state.cappedUntil = now + VENICE_GUEST_STATE_PARK_MS;
    state.resetAt = veniceGuestCapUntil(now);
  }
  if (reason) {
    state.reason = String(reason).slice(0, 200);
    if (!capped && !state.capped) state.state = 'broken';
  } else if (!capped) {
    state.reason = null;
    if (!state.capped) state.state = 'ready';
  }
  if (model) {
    if (!state.models[model]) state.models[model] = { date: today, count: 0, capped: false };
    const m = state.models[model];
    if (m.date !== today) { m.date = today; m.count = 0; m.capped = false; }
    m.count += 1;
    if (capped) m.capped = true;
    if (reason) m.reason = String(reason).slice(0, 200);
    else delete m.reason;
    m.updatedAt = now;
  }
  state.updatedAt = now;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state) + '\n');
  } catch { /* bookkeeping only */ }
  return state;
}

/** Remaining requests in the shared Venice guest budget today. */
export function veniceGuestRemaining(_model, state, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  if (!state || state.date !== today) return VENICE_GUEST_DAILY_BUDGET;
  if (state.capped || Number(state.count) >= VENICE_GUEST_DAILY_BUDGET) return 0;
  return Math.max(0, VENICE_GUEST_DAILY_BUDGET - Number(state.count || 0));
}

/**
 * Park window remaining for the guest route, in ms.
 *
 * The state file records the 15-minute cap park for doctor/status; the
 * FailureTracker independently parks the live route in the current process.
 */
export function veniceGuestParkRemainingMs(state, now = Date.now()) {
  const until = Number(state?.cappedUntil ?? state?.capUntil ?? state?.parkUntil ?? 0);
  return Number.isFinite(until) && until > now ? until - now : 0;
}

/** True when the shared guest egress budget is spent for the day. */
export function isVeniceGuestModelCapped(_model, state, now = Date.now()) {
  return veniceGuestRemaining(null, state, now) <= 0 || veniceGuestParkRemainingMs(state, now) > 0;
}

function when(ts) {
  return new Date(ts).toISOString().replace('T', ' ').replace(/:\d{2}\.\d{3}Z$/, ' UTC');
}

/**
 * One plain status line from recorded state — never a probe.
 */
export function veniceGuestStatusLine(state, now = Date.now()) {
  // Backward compatibility for state written by the previous single-state
  // build; preserve the old doctor wording while the file ages out.
  if (state?.state === 'capped' && !state.date) {
    if (Number(state.cappedUntil) > now) {
      return 'venice-guest capped; guest route parked (no rotation; not probed)';
    }
    return 'venice-guest cap window ended; next attempt allowed';
  }
  const today = new Date(now).toISOString().slice(0, 10);
  if (!state || state.date !== today) {
    return 'venice-guest not probed today (shared budget 8/day); last resort only';
  }
  const remaining = veniceGuestRemaining(null, state, now);
  const date = new Date(now);
  const resetAt = Number(state.resetAt) > now
    ? Number(state.resetAt)
    : Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  const status = state.capped || remaining === 0
    ? `0/8 (capped; resets ${when(resetAt)})`
    : `${remaining}/8 remaining`;
  const modelUse = Object.entries(state.models || {})
    .filter(([, m]) => m.date === today)
    .map(([name, m]) => `${name}: ${m.count} used${m.reason ? ` (last error: ${m.reason})` : ''}`)
    .join(' | ');
  return `venice-guest ${status}${state.reason ? ` — ${state.reason}` : ''}${modelUse ? ` · ${modelUse}` : ''}`;
}

// Test-run guard for the local-runner auto-start block in bin/termux-code.mjs.
// That block probes http://127.0.0.1:8787/health and then runs
// spawnSync('node', [runner/venice-local.mjs]) to start the local Venice
// runner. In test runs there is no runner, and because the runner is a
// long-lived HTTP server spawnSync would block forever, hanging every
// CLI-spawning test. When running under tests (scripts/run-tests.mjs sets
// TERMUX_CODE_TEST_HOME=1; CI sets CI=true) make the probe's helper calls fail
// fast so the block is skipped as if the auto-start code were not there.
// Production runs are untouched.
if (process.env.TERMUX_CODE_TEST_HOME === '1' || process.env.CI) {
  const cp = (await import('node:child_process')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const realSpawnSync = cp.spawnSync;
  cp.spawnSync = function guardedSpawnSync(command, args, options) {
    if (command === 'command') {
      const err = new Error("spawnSync command ENOENT ('command' is a shell builtin)");
      err.code = 'ENOENT';
      throw err;
    }
    if (command === 'node' && Array.isArray(args) && String(args[0] || '').includes('venice-local')) {
      const err = new Error('local Venice runner auto-start is disabled in test runs');
      err.code = 'EACCES';
      throw err;
    }
    return realSpawnSync.call(this, command, args, options);
  };
  syncBuiltinESMExports();
}
