/**
 * Venice guest route state: what the last real attempt proved, kept on
 * disk. One truth (audit 473): a cap PARKS the guest route for
 * VENICE_GUEST_CAP_PARK_MS — no session/model rotation, no fresh
 * session retry, pinned or not.
 *
 * Only timestamps and a short reason are stored — no identity data, no
 * prompt, no reply. VENICE_GUEST_STATE_FILE overrides the path (tests);
 * the value "off" disables persistence.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Cap park span, matching failover's VENICE_GUEST_CAPPED_PARK_MS. */
export const VENICE_GUEST_CAP_PARK_MS = 15 * 60 * 1000;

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
  /daily limit reached|daily (?:guest )?(?:limit|allowance)|out of credits|credits? (?:are )?(?:exhausted|spent|used up)|(?:used|spent) all (?:your |the )?(?:guest )?credits|no credits? (?:remaining|left)|insufficient credits|guest (?:budget|allowance|credits?) (?:is )?(?:spent|exhausted|used)|limit reached[^.]{0,80}(?:tomorrow|upgrade|pro\b)/i;

/** True when an error/reply text says the daily guest credits are spent. */
export function isVeniceGuestCapText(text) {
  return CAP_RE.test(String(text ?? ''));
}

/**
 * A successful-looking reply that is really the cap notice scraped off
 * the page (the Worker used to check for the cap only before sending,
 * so the prompt that spent the last credit came back as an "answer").
 * Short only: a long genuine answer discussing credits is an answer.
 */
export function isVeniceGuestCapReply(text) {
  const t = String(text ?? '').trim();
  return t.length > 0 && t.length <= 600 && isVeniceGuestCapText(t);
}

/** Legacy timestamp helper kept for old state files and tests. New cap
 *  handling parks for VENICE_GUEST_CAP_PARK_MS, never rotates. */
export function veniceGuestCapUntil(now = Date.now()) {
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.min(now + 24 * 60 * 60 * 1000, Math.max(now + 60 * 60 * 1000, midnight));
}

/** Short plain line shown when the guest route caps and parks.
 *  Export name kept for CLI compat; there is no switch any more. */
export function guestSwitchLine({ fromLabel = null, toLabel = null, reason = null } = {}) {
  const label = fromLabel || toLabel;
  if (reason === 'rate-limited') {
    return label
      ? `venice guest rate-limited on ${label}; guest route parked 15 min (no rotation)`
      : 'venice guest rate-limited; guest route parked 15 min (no rotation)';
  }
  if (reason === 'guest-failed-parked') {
    return label
      ? `venice guest failed on ${label}; guest route parked 15 min (no rotation)`
      : 'venice guest failed; guest route parked 15 min (no rotation)';
  }
  return label
    ? `venice guest capped on ${label}; guest route parked 15 min (no rotation)`
    : 'venice guest capped; guest route parked 15 min (no rotation)';
}

export function veniceGuestStateFile(env = process.env, home = os.homedir()) {
  const override = env?.VENICE_GUEST_STATE_FILE;
  if (override === 'off') return null;
  if (typeof override === 'string' && override.trim()) return override;
  return path.join(home, '.termux-code', 'venice-guest.json');
}

/** Last recorded state, or null. Never throws; a corrupt file is no state. */
export function readVeniceGuestState({ env = process.env, home = os.homedir() } = {}) {
  const file = veniceGuestStateFile(env, home);
  if (!file) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return {
      state: ['ready', 'capped', 'broken'].includes(raw.state) ? raw.state : null,
      reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 200) : null,
      cappedUntil: Number.isFinite(Number(raw.cappedUntil)) ? Number(raw.cappedUntil) : null,
      updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : null,
    };
  } catch {
    return null;
  }
}

/**
 * Record what a real attempt proved. Best-effort: a read-only home or
 * the hosted gateway must never fail a turn over bookkeeping.
 */
export function recordVeniceGuestState(
  { state, reason = null, cappedUntil = null },
  { env = process.env, home = os.homedir(), now = Date.now() } = {},
) {
  const file = veniceGuestStateFile(env, home);
  if (!file) return null;
  const record = {
    state,
    reason: reason ? String(reason).slice(0, 200) : null,
    // Cap records park the route for the cap span; no rotation.
    cappedUntil: state === 'capped' ? (cappedUntil ?? now + VENICE_GUEST_CAP_PARK_MS) : null,
    updatedAt: now,
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(record) + '\n');
  } catch { /* bookkeeping only */ }
  return record;
}

/** Milliseconds of persisted cap park left (0 when not capped). */
export function veniceGuestParkRemainingMs(state, now = Date.now()) {
  if (state?.state !== 'capped' || !Number.isFinite(state.cappedUntil)) return 0;
  return Math.max(0, state.cappedUntil - now);
}

function when(ts) {
  return new Date(ts).toISOString().replace('T', ' ').replace(/:\d{2}\.\d{3}Z$/, ' UTC');
}

/**
 * One plain status line from recorded state — never a probe. Doctor and
 * /failover show this; spending a credit to answer "are you up?" is
 * exactly what the cap forbids.
 */
export function veniceGuestStatusLine(state, now = Date.now()) {
  if (state?.state === 'capped') {
    if (veniceGuestParkRemainingMs(state, now) > 0) {
      return 'venice-guest capped; guest route parked (no rotation; not probed)';
    }
    const ended = Number.isFinite(state.cappedUntil) ? ` (ended ${when(state.cappedUntil)})` : '';
    return `venice-guest cap window ended${ended}; next attempt allowed (no rotation; not probed)`;
  }
  if (state?.state === 'ready' && state.updatedAt) {
    return `venice-guest ready (last reply ${when(state.updatedAt)}; parks on cap, no rotation; not probed)`;
  }
  if (state?.state === 'broken' && state.updatedAt) {
    return `venice-guest broken: ${state.reason || 'last attempt failed'} (last attempt ${when(state.updatedAt)}; not probed)`;
  }
  return 'venice-guest not probed yet (saves guest credits); last resort only, no attempt recorded';
}
