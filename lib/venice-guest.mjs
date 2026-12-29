/**
 * Venice guest route state: per-model request counters and cap/error status.
 * The provider enforces its guest cap; failover parks the shared route for
 * 15 minutes. No browser, session, fingerprint or IP rotation is used.
 * Only timestamps and short reasons are stored — no identity data, prompt or reply.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Daily request budget per model. */
export const VENICE_GUEST_DAILY_BUDGET = 200;

export const VENICE_WORKER_DEPLOY_COMMAND = 'cd workers/venice-guest && npm install && npx wrangler deploy';

/** One clear line the CLI prints when the live Worker is the old build. */
export function veniceWorkerDeployLine() {
  return `Venice guest Worker is the old build; the owner must deploy it once with: ${VENICE_WORKER_DEPLOY_COMMAND}`;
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
  if (reason === 'rate-limited') {
    return label
      ? `venice guest rate-limited on ${label}; guest route parked 15 min (no rotation)`
      : 'venice guest rate-limited; guest route parked 15 min (no rotation)';
  }
  if (reason === 'guest-failed') {
    return label
      ? `venice guest failed on ${label}; guest route parked 15 min (no rotation)`
      : 'venice guest failed; guest route parked 15 min (no rotation)';
  }
  if (reason === 'capped') {
    return label
      ? `venice guest capped on ${label}; guest route parked 15 min (no rotation)`
      : 'venice guest capped; guest route parked 15 min (no rotation)';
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
  if (!state.models[model]) {
    state.models[model] = { date: today, count: 0, capped: false };
  }
  const m = state.models[model];
  if (m.date !== today) {
    m.date = today;
    m.count = 0;
    m.capped = false;
  }
  m.count += 1;
  if (capped) m.capped = true;
  if (reason) m.reason = String(reason).slice(0, 200);
  else delete m.reason;
  m.updatedAt = now;
  state.updatedAt = now;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state) + '\n');
  } catch { /* bookkeeping only */ }
  return state;
}

/** Remaining requests for a model today (budget minus used). */
export function veniceGuestRemaining(model, state, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  const m = state?.models?.[model];
  if (!m || m.date !== today) return VENICE_GUEST_DAILY_BUDGET;
  if (m.capped) return 0;
  return Math.max(0, VENICE_GUEST_DAILY_BUDGET - m.count);
}

/**
 * Park window remaining for the guest route, in ms.
 *
 * Persistent park compatibility for older state files. The live route's
 * 15-minute provider park is managed by FailureTracker; this helper only
 * reads a stored expiry if one exists.
 */
export function veniceGuestParkRemainingMs(state, now = Date.now()) {
  const until = Number(state?.capUntil ?? state?.parkUntil ?? 0);
  return Number.isFinite(until) && until > now ? until - now : 0;
}

/** True when a model's daily budget is spent. */
export function isVeniceGuestModelCapped(model, state, now = Date.now()) {
  return veniceGuestRemaining(model, state, now) <= 0;
}

function when(ts) {
  return new Date(ts).toISOString().replace('T', ' ').replace(/:\d{2}\.\d{3}Z$/, ' UTC');
}

/**
 * One plain status line from recorded state — never a probe.
 */
export function veniceGuestStatusLine(state, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  const models = state?.models || {};
  const parts = [];
  for (const [name, m] of Object.entries(models)) {
    if (m.date !== today) {
      parts.push(`${name}: 200/200 (reset)`);
    } else if (m.capped) {
      parts.push(`${name}: 0/200 (capped)`);
    } else {
      parts.push(`${name}: ${VENICE_GUEST_DAILY_BUDGET - m.count}/200${m.reason ? ` (last error: ${m.reason})` : ''}`);
    }
  }
  if (parts.length === 0) return 'venice-guest not probed yet (saves guest credits); last resort only';
  return 'venice-guest ' + parts.join(' | ');
}
