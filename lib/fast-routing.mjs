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
import { slowRouteKey, SLOW_FALLBACK_CAP } from './slow-fallback.mjs';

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
  vireonix: 60000,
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
  // An operator-configured gateway forwards native tool schemas itself; its
  // models are not keyless direct endpoints and must not be dropped by the
  // direct-route capability probes (including the Kilo id probe below).
  if (String(model?.source ?? '').toLowerCase() === 'gateway') {
    return { ok: true, reason: '' };
  }
  // Live c2 evidence 2026-12-28: the AbliteratedAI DeepSeek trial wrote
  // real files through tool calls, but its catalogue flag stays false so
  // the 32 KB no-signup payload does not grow with tool schemas. Let the
  // capability gate use it as a tool-capable fallback without changing
  // its request shape.
  const ablId = String(model?.id ?? '').trim();
  const liveToolFallback = String(model?.provider ?? '').toLowerCase() === 'abliteratedai'
    && (ablId === 'deepseek-v4.1-flash-abliterated' || ablId === 'glm-5.3-flash-abliterated');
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
  const provider = String(model?.provider ?? '').toLowerCase();
  // Horde's call path trims the transcript to the worker's real
  // context budget before submit (hordePromptBudgetChars), so its raw
  // prompt length is not a capability gate.
  if (provider !== 'horde' && Number.isFinite(ctx) && ctx > 0 && Number(promptChars) > 0) {
    const promptTokens = Math.ceil(Number(promptChars) / 4);
    // Reserve output only from the room the prompt leaves. The old
    // clamp reserved 4096 (TERMUX_MAX_TOKENS=8192) even on a 4096
    // context, so every Horde/4k worker was dropped as "too small"
    // for a 2732-token prompt that actually fit.
    const room = Math.max(0, ctx - promptTokens);
    const reserve = Math.max(256, Math.min(Number(maxOutputTokens) || 2048, 4096, Math.max(256, room)));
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
 * this run). If every route is dropped, the fallback ladder still enforces
 * the native-tool/context capability gate: a tools=required call never falls
 * back to vireonix/auto, BlockRun or any other route without native tools.
 * When no capability-safe route remains, the plan is empty and failover
 * waits or fails loudly instead of accepting a tool-less answer.
 */
export function rankFastRoutes(plan, {
  tracker = null,
  health = null,
  swarmHealth = null,
  taskKind = 'general',
  requiresTools = false,
  promptChars = 0,
  maxOutputTokens = 2048,
  sticky = null,
  allowTextToolFallback = false,
  slowFallbackState = null,
  slowFallbackLimit = SLOW_FALLBACK_CAP,
} = {}) {
  const rows = [];
  for (let index = 0; index < (plan || []).length; index += 1) {
    const model = plan[index];
    const route = `${model.provider}/${model.id}`;
    let unavailable = '';
    if (isGuestModel(model)) unavailable = 'guest is last-resort (pin only)';
    else if (slowFallbackState?.isBanned?.(model)) unavailable = 'banned for this prompt (text-only no tool call in build task)';
    else if (tracker?.isSliceParked?.(model.provider, model.id)) unavailable = `parked for this slice (${tracker.sliceParkReason?.(model.provider, model.id) || 'timeout/429'})`;
    else if (tracker?.isQuotaBlocked?.(model.provider)) unavailable = 'provider quota/rate parked';
    else if (tracker?.isCoolingDown?.(model.provider)) unavailable = 'provider cooling down';
    else if (tracker?.modelParked?.(model.provider, model.id)) unavailable = 'route parked after failure';
    else if (tracker?.isBadModel?.(model.provider, model.id)) unavailable = 'bad model this session';
    else if (tracker?.isRunFailed?.(model.provider, model.id)) unavailable = 'failed earlier this run';
    else if (tracker?.routeErrorDeprioritized?.(model.provider, model.id)) unavailable = 'failed twice this run (invalid/empty reply)';
    else if (swarmHealth && typeof swarmHealth.isUsable === 'function') {
      let usable = true;
      try { usable = swarmHealth.isUsable(model, { tracker }); } catch { usable = true; }
      if (!usable) {
        let detail = '';
        try { detail = swarmHealth.snapshot?.(model, { tracker })?.reason || ''; } catch { /* advisory */ }
        unavailable = `health unusable${detail ? ` (${detail})` : ''}`;
      }
    }
    let reason = unavailable;
    if (!reason) {
      const cap = routeCapabilityDecision(model, { requiresTools, promptChars, maxOutputTokens });
      if (!cap.ok) reason = cap.reason;
    }
    const estimateMs = routeLatencyEstimateMs(model, { health, taskKind, swarmHealth });
    rows.push({
      model, index, route, estimateMs, unavailable: Boolean(unavailable),
      kept: !reason,
      reason: reason || `fastest healthy fit (~${estimateMs}ms)`,
      rawReason: reason,
    });
  }
  const kept = rows.filter((r) => r.kept).sort((a, b) => a.estimateMs - b.estimateMs || a.index - b.index);
  const dropped = rows.filter((r) => !r.kept).sort((a, b) => a.index - b.index);
  let stickyKey = null;
  try { stickyKey = sticky?.stickyKey?.(taskKind) || null; } catch { /* advisory */ }
  if (stickyKey && kept.length > 1) {
    // Last-good route for this task kind leads the healthy fast plan; it is
    // only promoted when it is still kept (capability + health checks pass).
    const idx = kept.findIndex((r) => r.route === stickyKey);
    if (idx > 0) {
      const [row] = kept.splice(idx, 1);
      row.reason = `sticky last-good for ${taskKind} (~${row.estimateMs}ms)`;
      kept.unshift(row);
    }
  }
  // Slow no-cap text-protocol candidates: routes that cannot take native
  // tool schemas still drive tools through lib/text-tools.mjs. They go after
  // every kept fast route (sticky first, then health/estimate order) and
  // respect the per-prompt cap and prompt-scoped no-tool bans.
  const slowLimit = Math.max(0, Number.isFinite(Number(slowFallbackState?.limit))
    ? Number(slowFallbackState.limit) : Number(slowFallbackLimit));
  const slowUsed = Number(slowFallbackState?.calls) || 0;
  const slowRemaining = Math.max(0, slowLimit - slowUsed);
  const slowEligible = () => {
    if (!allowTextToolFallback) return [];
    const priority = new Map([
      ['blockrun', 0], ['grexlabs', 1], ['ovh', 2], ['horde', 3],
      ['flm', 4], ['apisfreellm', 5], ['kilo', 6], ['apiaifree', 7],
      ['abliteratedai', 8], ['inferway', 9],
    ]);
    const eligibleText = rows.filter((r) => {
      if (isGuestModel(r.model) || r.unavailable) return false;
      const key = slowRouteKey(r.model);
      if (!key) return false;
      if (slowFallbackState?.isBanned?.(r.model)) return false;
      const provider = String(r.model?.provider ?? '').toLowerCase();
      if (provider === 'vireonix') return false;
      return priority.has(provider) && routeCapabilityDecision(r.model, {
        requiresTools: false, promptChars, maxOutputTokens,
      }).ok;
    }).sort((a, b) => {
      const pa = String(a.model.provider).toLowerCase();
      const pb = String(b.model.provider).toLowerCase();
      // Prefer the big Horde worker (GLM Steam 320B) over small CPU rungs.
      const ha = pa === 'horde' && /glm|320b/i.test(String(a.model.id)) ? -1 : 0;
      const hb = pb === 'horde' && /glm|320b/i.test(String(b.model.id)) ? -1 : 0;
      return (priority.get(pa) - priority.get(pb)) || (ha - hb)
        || a.estimateMs - b.estimateMs || a.index - b.index;
    });
    // Cap Horde to two rungs: trying ten queue workers serially turns a
    // fallback into minutes of queue waits; the GLM rung is first.
    let hordeKept = 0;
    return eligibleText.filter((r) => {
      if (String(r.model.provider).toLowerCase() !== 'horde') return true;
      hordeKept += 1;
      return hordeKept <= 2;
    });
  };
  const appendSlowFallback = (fastRows, fellBack) => {
    const fastKeys = new Set(fastRows.map((r) => r.route));
    const textFallback = slowEligible().filter((r) => !fastKeys.has(r.route));
    const slowRoutes = textFallback.map((r) => r.route);
    const slowCapReached = slowRemaining <= 0 && textFallback.length === 0;
    if (slowRemaining <= 0 && allowTextToolFallback) {
      // Cap spent or every slow candidate banned: never call a slow route.
      const rowsAll = [...fastRows, ...dropped].map(({ route, kept: k, reason, rawReason, estimateMs, unavailable, slowFallback }) => ({
        route, kept: Boolean(k) && !slowFallback, reason, droppedReason: rawReason || reason, estimateMs,
      }));
      const decisions = rowsAll.map((r) => {
        const src = [...fastRows, ...dropped].find((x) => x.route === r.route);
        return {
          ...r,
          reason: src?.slowFallback
            ? `slow fallback skipped: cap reached (${slowUsed}/${slowLimit}) or route banned for this prompt`
            : r.reason,
        };
      });
      return {
        plan: fastRows.map((r) => r.model),
        decisions,
        keptCount: fastRows.length,
        droppedCount: dropped.length + (rows.length - fastRows.length - dropped.length),
        fellBack,
        textProtocolFallback: false,
        slowFallbackRoutes: [],
        slowCap: { limit: slowLimit, used: slowUsed, remaining: 0, reached: true },
        noToolCapableRoute: fastRows.length === 0 && Boolean(requiresTools),
        toolsRequired: Boolean(requiresTools),
        stickyKey,
      };
    }
    if (!textFallback.length) return null;
    const chosen = new Set(textFallback.map((r) => r.route));
    const slowRows = textFallback.map((r) => ({ ...r, slowFallback: true }));
    const allRows = [
      ...fastRows.map((r) => ({ ...r, slowFallback: false })),
      ...dropped.filter((r) => !chosen.has(r.route)).map((r) => ({ ...r, slowFallback: false })),
      ...slowRows,
    ];
    const decisions = allRows.map(({ route, kept: k, reason, rawReason, estimateMs, slowFallback }) => {
      if (slowFallback) {
        return {
          route, kept: chosen.has(route) && slowRemaining > 0,
          reason: `slow no-cap text-protocol fallback after fast routes: ${rawReason || reason}`,
          droppedReason: rawReason || reason, estimateMs, slowFallback: true,
        };
      }
      return { route, kept: Boolean(k), reason, droppedReason: rawReason || reason, estimateMs };
    });
    return {
      plan: [...fastRows.map((r) => r.model), ...(slowRemaining > 0 ? textFallback.map((r) => r.model) : [])],
      decisions,
      keptCount: fastRows.length + (slowRemaining > 0 ? textFallback.length : 0),
      droppedCount: rows.length - fastRows.length - (slowRemaining > 0 ? textFallback.length : 0),
      fellBack,
      textProtocolFallback: slowRemaining > 0,
      slowFallbackRoutes: slowRemaining > 0 ? slowRoutes : [],
      slowCap: { limit: slowLimit, used: slowUsed, remaining: slowRemaining, reached: slowRemaining <= 0 },
      noToolCapableRoute: false,
      toolsRequired: Boolean(requiresTools),
      stickyKey,
    };
  };
  if (!kept.length) {
    // Every route was dropped (cooldowns, parks, health). Walk the fallback
    // ladder by estimate, but keep the native-tool/context gate: a
    // tools=required call never falls back to vireonix/auto, BlockRun or any
    // other route that cannot call tools. With allowTextToolFallback (the
    // CLI's deliberate slow fallback), already parked/cooling routes stay
    // excluded and a free text-protocol route is used only after every
    // native-tool route is unavailable.
    const fallback = rows.filter((r) => {
      if (isGuestModel(r.model)) return false;
      if (tracker?.isSliceParked?.(r.model.provider, r.model.id)) return false;
      if (allowTextToolFallback && r.unavailable) return false;
      return routeCapabilityDecision(r.model, { requiresTools, promptChars, maxOutputTokens }).ok;
    }).sort((a, b) => a.estimateMs - b.estimateMs || a.index - b.index);
    if (fallback.length) {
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
        textProtocolFallback: false,
        slowFallbackRoutes: [],
        slowCap: { limit: slowLimit, used: slowUsed, remaining: slowRemaining, reached: slowRemaining <= 0 },
        noToolCapableRoute: false,
        toolsRequired: Boolean(requiresTools),
        stickyKey,
      };
    }
    const slowOnly = appendSlowFallback([], true);
    if (slowOnly) return slowOnly;
    // No capability-safe fallback exists: return an empty plan plus every
    // dropped row (with its real reason) so the caller waits for a route to
    // reopen instead of sending tools=required to a tool-less endpoint.
    const decisions = rows.map(({ route, reason, rawReason, estimateMs }) => ({
      route, kept: false, reason, droppedReason: rawReason || reason, estimateMs,
    }));
    return {
      plan: [],
      decisions,
      keptCount: 0,
      droppedCount: rows.length,
      fellBack: true,
      textProtocolFallback: false,
      slowFallbackRoutes: [],
      slowCap: { limit: slowLimit, used: slowUsed, remaining: slowRemaining, reached: slowRemaining <= 0 },
      noToolCapableRoute: Boolean(requiresTools),
      toolsRequired: Boolean(requiresTools),
      stickyKey,
    };
  }
  // Slow fallback is appended only AFTER every kept fast route: the sticky
  // fast route and health-ordered fast routes must fail fast first.
  const withSlow = appendSlowFallback(kept, false);
  if (withSlow) return withSlow;
  const decisions = [...kept, ...dropped].map(({ route, kept: k, reason, rawReason, estimateMs }) => ({
    route, kept: k, reason, droppedReason: rawReason || reason, estimateMs,
  }));
  return {
    plan: kept.map((r) => r.model),
    decisions,
    keptCount: kept.length,
    droppedCount: dropped.length,
    fellBack: false,
    textProtocolFallback: false,
    slowFallbackRoutes: [],
    slowCap: { limit: slowLimit, used: slowUsed, remaining: slowRemaining, reached: slowRemaining <= 0 },
    stickyKey,
  };
}

/** One compact decision line for verbose output. */
export function formatRouteDecision(event) {
  const rows = Array.isArray(event?.decisions) ? event.decisions : [];
  const kept = rows.filter((r) => r.kept).map((r) => `${r.route}~${r.estimateMs}ms`).join(', ') || 'none';
  const dropped = rows.filter((r) => !r.kept).slice(0, 8)
    .map((r) => `${r.route} (${r.reason})`).join(', ') || 'none';
  const slowRows = event?.slowFallbackRoutes?.length
    ? rows.filter((r) => event.slowFallbackRoutes.includes(r.route))
    : rows.filter((r) => r.kept && (r.slowFallback === true || event?.textProtocolFallback));
  const slowFallback = event?.textProtocolFallback
    ? ` | slow no-cap text-protocol fallback: ${slowRows.map((r) => `${r.route} (${r.reason})`).join(', ')}`
    : '';
  const capReached = event?.slowCap?.reached && Number(event.slowCap.used) > 0
    ? ` | slow_fallback cap=${event.slowCap.used}/${event.slowCap.limit} reason=cap reached; slow routes skipped; next call must write`
    : '';
  const fallback = event?.fellBack && !event?.textProtocolFallback
    ? ` | fallback because: ${rows.slice(0, 4).map((r) => `${r.route} (${r.droppedReason || r.reason})`).join(', ')}`
    : '';
  return `[route-decision] call=${event?.callPurpose || 'task'} promptChars=${event?.promptChars ?? '?'} tools=${event?.requiresTools ? 'required' : 'optional'} kept: ${kept} | dropped: ${dropped}${fallback}${slowFallback}${capReached}`;
}
