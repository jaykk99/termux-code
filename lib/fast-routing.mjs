/**
 * Fast-route preference and capability gate for every model call.
 *
 * The owner brief (2026-12-28): task, subagent, repair and money calls must
 * prefer the fastest healthy route that can take the prompt and its tools,
 * then fall back down the list on error. Live keyless numbers from the same
 * day: FLM 360 ms median, Kilo free 649 ms, APIsFreeLLM 864 ms; Inferway
 * was a 55 s timeout on a tool step.
 *
 * This module is pure and display-friendly: it returns the ordered plan plus
 * one decision row per considered route (kept/dropped, reason, estimate) so
 * the CLI can print the real path instead of guessing.
 */
import { capabilities, isGuestModel } from './models.mjs';

/** Live-measured medians and conservative defaults, in ms. */
export const ROUTE_SPEED_MS = Object.freeze({
  flm: 360,
  kilo: 649,
  apisfreellm: 864,
  apiaifree: 900,
  blockrun: 1100,
  abliteratedai: 1300,
  grexlabs: 1500,
  ovh: 3000,
  inferway: 18000,
  horde: 20000,
  'venice-guest': 60000,
});

/** Fast-routed calls get a short per-call cap instead of 55 s. */
export const FAST_DIRECT_ROUTE_WAIT_MS = 12_000;
export const FAST_DIRECT_PROVIDERS = new Set(['flm', 'kilo', 'apisfreellm', 'apiaifree', 'blockrun']);

const DEFAULT_SPEED_MS = 2500;

export function providerSpeedMs(model) {
  const p = String(model?.provider ?? '').trim().toLowerCase();
  const known = ROUTE_SPEED_MS[p];
  if (Number.isFinite(known)) return known;
  const eta = Number(model?.eta);
  if (Number.isFinite(eta) && eta > 0) return 5000 + eta * 1000;
  return DEFAULT_SPEED_MS;
}

/** Observed route latency when fresh, else the measured/default estimate. */
export function routeLatencyEstimateMs(model, { health = null, taskKind = 'general', swarmHealth = null } = {}) {
  const route = `${model?.provider}/${model?.id}`;
  try {
    const p50 = health?.latencyP50Ms?.(route, taskKind);
    if (Number.isFinite(p50) && p50 > 0) return Math.round(p50);
  } catch { /* health is advisory */ }
  try {
    const snap = swarmHealth?.snapshot?.(model);
    const observed = Number(snap?.ttftMs ?? snap?.fullAnswerMs);
    if (Number.isFinite(observed) && observed > 0) return Math.round(observed);
  } catch { /* swarm health is advisory */ }
  return providerSpeedMs(model);
}

/** Can this route take the prompt's tool needs and context size? */
export function routeCapabilityDecision(model, { requiresTools = false, promptChars = 0, maxOutputTokens = 2048 } = {}) {
  const caps = capabilities(model || {});
  // Live c2 evidence 2026-12-28: the AbliteratedAI DeepSeek trial wrote
  // real files through tool calls, but its catalogue flag stays false so
  // the 32 KB no-signup payload does not grow with tool schemas. Let the
  // capability gate use it as a tool-capable fallback without changing
  // its request shape.
  const liveToolFallback = String(model?.provider ?? '').toLowerCase() === 'abliteratedai'
    && String(model?.id ?? '').trim() === 'deepseek-v4.1-flash-abliterated';
  if (requiresTools && !caps.tools && !liveToolFallback) {
    return { ok: false, reason: 'no native tools' };
  }
  // Live probe 2026-12-28: only kilo-auto/free and recursive/flint-v1.1:free
  // returned native tool_calls; lightning returned text/no tool_calls,
  // ultra 404, particle 429. Keep those three out of tool-call tasks even
  // when live catalogue metadata advertises the tools parameter.
  if (requiresTools && String(model?.provider ?? '').toLowerCase() === 'kilo') {
    const id = String(model?.id ?? '').trim();
    const probedToolIds = new Set(['kilo-auto/free', 'recursive/flint-v1.1:free']);
    if (!probedToolIds.has(id)) return { ok: false, reason: 'no native tools (Kilo id not tool-probed)' };
  }
  const ctx = Number(caps.contextWindow);
  if (Number.isFinite(ctx) && ctx > 0 && Number(promptChars) > 0) {
    const promptTokens = Math.ceil(Number(promptChars) / 4);
    const reserve = Math.max(256, Math.min(Number(maxOutputTokens) || 2048, 4096));
    if (promptTokens > ctx - reserve) {
      return { ok: false, reason: `context ${ctx} too small for ~${promptTokens} tokens` };
    }
  }
  return { ok: true, reason: '' };
}

/**
 * Reorder a failover plan by fastest healthy route that fits the call.
 *
 * A route is dropped when it cannot take the tools/context, is guest-only
 * last resort, or is blocked (quota/cooling/parked/bad model/failed twice
 * this run). If every route is dropped, the original plan is returned so an
 * honest provider failure is reported instead of an empty chain.
 */
export function rankFastRoutes(plan, {
  tracker = null,
  health = null,
  swarmHealth = null,
  taskKind = 'general',
  requiresTools = false,
  promptChars = 0,
  maxOutputTokens = 2048,
} = {}) {
  const rows = [];
  for (let index = 0; index < (plan || []).length; index += 1) {
    const model = plan[index];
    const route = `${model.provider}/${model.id}`;
    let reason = '';
    if (isGuestModel(model)) reason = 'guest is last-resort (pin only)';
    else if (tracker?.isQuotaBlocked?.(model.provider)) reason = 'provider quota/rate parked';
    else if (tracker?.isCoolingDown?.(model.provider)) reason = 'provider cooling down';
    else if (tracker?.modelParked?.(model.provider, model.id)) reason = 'route parked after failure';
    else if (tracker?.isBadModel?.(model.provider, model.id)) reason = 'bad model this session';
    else if (tracker?.isRunFailed?.(model.provider, model.id)) reason = 'failed earlier this run';
    else if (tracker?.routeErrorDeprioritized?.(model.provider, model.id)) reason = 'failed twice this run (invalid/empty reply)';
    else if (swarmHealth && typeof swarmHealth.isUsable === 'function') {
      let usable = true;
      try { usable = swarmHealth.isUsable(model, { tracker }); } catch { usable = true; }
      if (!usable) {
        let detail = '';
        try { detail = swarmHealth.snapshot?.(model, { tracker })?.reason || ''; } catch { /* advisory */ }
        reason = `health unusable${detail ? ` (${detail})` : ''}`;
      }
    }
    if (!reason) {
      const cap = routeCapabilityDecision(model, { requiresTools, promptChars, maxOutputTokens });
      if (!cap.ok) reason = cap.reason;
    }
    const estimateMs = routeLatencyEstimateMs(model, { health, taskKind, swarmHealth });
    rows.push({
      model, index, route, estimateMs,
      kept: !reason,
      reason: reason || `fastest healthy fit (~${estimateMs}ms)`,
      rawReason: reason,
    });
  }
  const kept = rows.filter((r) => r.kept).sort((a, b) => a.estimateMs - b.estimateMs || a.index - b.index);
  const dropped = rows.filter((r) => !r.kept).sort((a, b) => a.index - b.index);
  if (!kept.length) {
    // Every route was dropped (cooldowns, parks, health). Still walk the
    // fallback ladder by estimate, never the old catalogue order: a 12 s
    // Horde queue must not run before a 1.3 s route that only cooled down.
    const fallback = [...rows].sort((a, b) => a.estimateMs - b.estimateMs || a.index - b.index);
    const decisions = fallback.map(({ route, reason, rawReason, estimateMs }) => ({
      route, kept: true, reason: `fallback after all dropped: ${rawReason || reason}`,
      droppedReason: rawReason || reason, estimateMs,
    }));
    return {
      plan: fallback.map((r) => r.model),
      decisions,
      keptCount: 0,
      droppedCount: rows.length,
      fellBack: true,
    };
  }
  const decisions = [...kept, ...dropped].map(({ route, kept: k, reason, rawReason, estimateMs }) => ({
    route, kept: k, reason, droppedReason: rawReason || reason, estimateMs,
  }));
  return {
    plan: kept.map((r) => r.model),
    decisions,
    keptCount: kept.length,
    droppedCount: dropped.length,
    fellBack: false,
  };
}

/** One compact decision line for verbose output. */
export function formatRouteDecision(event) {
  const rows = Array.isArray(event?.decisions) ? event.decisions : [];
  const kept = rows.filter((r) => r.kept).map((r) => `${r.route}~${r.estimateMs}ms`).join(', ') || 'none';
  const dropped = rows.filter((r) => !r.kept).slice(0, 8)
    .map((r) => `${r.route} (${r.reason})`).join(', ') || 'none';
  const fallback = event?.fellBack
    ? ` | fallback because: ${rows.slice(0, 4).map((r) => `${r.route} (${r.droppedReason || r.reason})`).join(', ')}`
    : '';
  return `[route-decision] call=${event?.callPurpose || 'task'} promptChars=${event?.promptChars ?? '?'} tools=${event?.requiresTools ? 'required' : 'optional'} kept: ${kept} | dropped: ${dropped}${fallback}`;
}
