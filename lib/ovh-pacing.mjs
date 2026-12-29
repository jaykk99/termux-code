/**
 * OVH AI Endpoints DeepSeek pacing (owner brief 2026-12-28 round 2).
 *
 * OVH allows 2 requests/minute per IP per model. Pace at least 31s between
 * calls so a burst cannot burn quota on 429s. A provider 429 parks the route
 * for its Retry-After/reset window (up to 7 days) and is never bypassed.
 */
import {
  reserveNoSignupCall,
  markNoSignupCooldown,
} from './no-signup-routes.mjs';
import { capacitySnapshotSync } from './model-capacity.mjs';

export const OVH_DEEPSEEK_MODEL_ID = 'DeepSeek-V4.1-Flash-1017';
export const OVH_PACE_DEFAULT_MS = 31_000;

function nowMs(now) {
  return typeof now === 'function' ? Number(now()) : Number(now);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

export function ovhPaceMs(env = process.env) {
  const raw = Number(env?.TERMUX_CODE_OVH_PACE_MS);
  return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : OVH_PACE_DEFAULT_MS;
}

function ovhRowAvailable(row, now) {
  // OVH is a normal failover route: usable for failover/pacing, never counted toward 200.
  if (!row || row.key === 'vireonix') return false;
  const s = row.state || {};
  if (s.blocked || s.capped || s.poolEmpty) return false;
  if (s.coolingDown) {
    const until = Date.parse(s.cooldownUntil || '');
    if (Number.isFinite(until) && until > now) return false;
  }
  return true;
}

/** Time to wait before the next paced OVH DeepSeek call (2/min => >=31s gap). */
export function ovhPaceInfo({ env = process.env, now = Date.now, paceMs = null, snapshot = null } = {}) {
  const at = nowMs(now);
  const snap = snapshot || capacitySnapshotSync({ env, now: at });
  const row = snap?.models?.deepseek?.sources?.find((s) => s.key === 'ovh') || null;
  const state = row?.state || {};
  const pace = paceMs != null && Number.isFinite(Number(paceMs)) ? Math.max(0, Math.round(Number(paceMs))) : ovhPaceMs(env);
  const lastAtMatch = state.models?.[OVH_DEEPSEEK_MODEL_ID]?.lastAt;
  const lastAt = Date.parse(lastAtMatch || '');
  const cooldownUntil = Date.parse(state.cooldownUntil || '');
  let waitMs = 0;
  const reasons = [];
  if (Number.isFinite(lastAt) && pace > 0) {
    const w = lastAt + pace - at;
    if (w > waitMs) { waitMs = w; reasons.push(`pace ${pace}ms after last OVH call`); }
  }
  if (Number.isFinite(cooldownUntil) && cooldownUntil > at) {
    const w = cooldownUntil - at;
    if (w > waitMs) { waitMs = w; reasons.push('OVH cooldown/Retry-After'); }
  }
  return {
    waitMs: Math.max(0, Math.ceil(waitMs)),
    nextAt: new Date(at + Math.max(0, waitMs)).toISOString(),
    lastAt: Number.isFinite(lastAt) ? new Date(lastAt).toISOString() : null,
    cooldownUntil: Number.isFinite(cooldownUntil) ? new Date(cooldownUntil).toISOString() : null,
    paceMs: pace,
    reason: reasons.join('; '),
    available: ovhRowAvailable(row, at),
  };
}

/**
 * Reserve one OVH DeepSeek request only when its paced slot and cooldown are
 * open, waiting in between (2/min, 31s apart, not a burst). Never bypasses
 * 2/min; a burst attempt is waited out instead of burning a 429.
 */
export async function reserveOvhPaced({
  env = process.env,
  now = Date.now,
  sleep = defaultSleep,
  maxWaitMs = 180_000,
  paceMs = null,
} = {}) {
  const nowFn = () => nowMs(now);
  let waited = 0;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const t = nowFn();
    const info = ovhPaceInfo({ env, now: t, paceMs });
    if (!info.available) {
      const snap = capacitySnapshotSync({ env, now: t });
      const row = snap?.models?.deepseek?.sources?.find((s) => s.key === 'ovh') || null;
      const state = row?.state || {};
      return {
        ok: false, provider: 'ovh', capped: state.capped === true, blocked: state.blocked === true,
        rateLimited: true, poolEmpty: state.poolEmpty === true, paced: true,
        reason: state.reason || (state.capped ? 'daily cap reached' : 'OVH route parked; retry later'),
        waitMs: info.waitMs,
        cooldownUntil: state.cooldownUntil || null,
        ...(Number.isFinite(Date.parse(state.cooldownUntil || '')) && Date.parse(state.cooldownUntil) > t
          ? { retryAfterMs: Date.parse(state.cooldownUntil) - t } : {}),
        waitedMs: waited,
      };
    }
    if (info.waitMs > 0) {
      if (waited + info.waitMs > maxWaitMs) {
        return {
          ok: false, provider: 'ovh', capped: false, rateLimited: true, paced: true,
          reason: `OVH pacing wait ${Math.ceil(info.waitMs / 1000)}s exceeds the ${Math.ceil(maxWaitMs / 1000)}s wait limit (${info.reason})`,
          retryAfterMs: info.waitMs,
          waitMs: info.waitMs, waitedMs: waited,
        };
      }
      await sleep(info.waitMs);
      waited += info.waitMs;
      continue;
    }
    const cap = await reserveNoSignupCall('ovh', { env, now: nowFn(), modelId: OVH_DEEPSEEK_MODEL_ID });
    if (cap.ok) return { ...cap, waitedMs: waited, paced: true };
    if (cap.rateLimited && attempt < 5) {
      const w = Math.max(100, Number(cap.retryAfterMs) || ovhPaceMs(env) || OVH_PACE_DEFAULT_MS);
      if (waited + w > maxWaitMs) return { ...cap, waitedMs: waited, paced: true };
      await sleep(w);
      waited += w;
      continue;
    }
    return { ...cap, waitedMs: waited, paced: true };
  }
  return { ok: false, provider: 'ovh', rateLimited: true, capped: false, paced: true, reason: 'OVH pacing retries exhausted', waitedMs: waited };
}

/** Park OVH for its full Retry-After window (short or multi-day reset). */
export async function parkOvhRateLimit({ seconds = null, ms = null, env = process.env, now = Date.now(), reason = null } = {}) {
  const at = nowMs(now);
  const hintMs = Number(ms) > 0 ? Number(ms) : (Number(seconds) > 0 ? Number(seconds) * 1000 : 60_000);
  const waitMs = Math.max(1000, Math.min(7 * 24 * 60 * 60 * 1000, Math.round(hintMs)));
  const until = new Date(at + waitMs).toISOString();
  const label = reason || `rate-limited (HTTP 429; Retry-After ${Math.round(waitMs / 1000)}s; parked until ${until}; provider cap respected, never bypassed)`;
  const info = await markNoSignupCooldown('ovh', { ms: waitMs, reason: label, env, now: at });
  return { ...info, waitMs, until };
}
