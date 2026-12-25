/**
 * Venice guest route state: what the last real attempt proved, kept on
 * disk. A cap no longer parks the route until UTC midnight: the Worker
 * drops the capped browser session and tries the next guest model, and
 * termux-code switches to the next guest model / fresh session too.
 *
 * Only timestamps and a short reason are stored — no identity data, no
 * prompt, no reply. VENICE_GUEST_STATE_FILE overrides the path (tests);
 * the value "off" disables persistence.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
 *  handling does not wait for this time; it switches session and model. */
export function veniceGuestCapUntil(now = Date.now()) {
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.min(now + 24 * 60 * 60 * 1000, Math.max(now + 60 * 60 * 1000, midnight));
}

/** Short plain line shown when a guest model is capped and the CLI switches. */
export function guestSwitchLine({ fromLabel = null, toLabel = null, retry = null, total = null, pinned = false } = {}) {
  if (pinned || Number(retry) > 0) {
    const label = toLabel || fromLabel || 'the pinned model';
    const n = Number(retry);
    const t = Number(total);
    const count = n > 0 ? (t > 0 ? ` (retry ${n} of ${t})` : ` (retry ${n})`) : '';
    return `venice guest capped; retrying ${label} on a fresh browser session${count}`;
  }
  if (toLabel) return `venice guest capped; switching to ${toLabel} on a fresh browser session`;
  if (fromLabel) return `venice guest capped on ${fromLabel}; switching to a fresh browser session`;
  return 'venice guest capped; switching to a fresh browser session';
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
    // New cap records expire at once: the next request switches to a fresh
    // browser session and the next guest model instead of waiting for UTC
    // midnight. Explicit old timestamps still display as legacy state.
    cappedUntil: state === 'capped' ? (cappedUntil ?? now) : null,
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
    return 'venice-guest capped; next request switches to a fresh browser session and next model (not probed)';
  }
  if (state?.state === 'ready' && state.updatedAt) {
    return `venice-guest ready (last reply ${when(state.updatedAt)}; switches model/session on cap; not probed)`;
  }
  if (state?.state === 'broken' && state.updatedAt) {
    return `venice-guest broken: ${state.reason || 'last attempt failed'} (last attempt ${when(state.updatedAt)}; not probed)`;
  }
  return 'venice-guest not probed yet (saves guest credits); last resort only, no attempt recorded';
}
