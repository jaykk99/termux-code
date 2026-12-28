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
} = {}) {
  const rows = [];
  for (let index = 0; index < (plan || []).length; index += 1) {
    const model = plan[index];
    const route = `${model.provider}/${model.id}`;
    let unavailable = '';
    if (isGuestModel(model)) unavailable = 'guest is last-resort (pin only)';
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
  if (!kept.length) {
    // Every route was dropped (cooldowns, parks, health). Walk the fallback
    // ladder by estimate, but keep the native-tool/context gate: a
    // tools=required call never falls back to vireonix/auto, BlockRun or any
    // other route that cannot call tools. With allowTextToolFallback (the
    // CLI's deliberate slow no-cap fallback), already parked/cooling routes
    // stay excluded and a free text-protocol route is used only after every
    // native-tool route is unavailable.
    const fallback = rows.filter((r) => {
      if (isGuestModel(r.model)) return false;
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
        noToolCapableRoute: false,
        toolsRequired: Boolean(requiresTools),
        stickyKey,
      };
    }
    if (allowTextToolFallback) {
      // Slow no-cap text-protocol fallback: routes that cannot take native
      // tool schemas still drive tools through lib/text-tools.mjs. Prefer the
      // named no-cap routes (Horde GLM, FLM/APIsFreeLLM/Kilo, BlockRun), then
      // other free text routes. Parked routes were filtered out above.
      const priority = new Map([
        ['blockrun', 0], ['grexlabs', 1], ['ovh', 2], ['horde', 3],
        ['flm', 4], ['apisfreellm', 5], ['kilo', 6], ['apiaifree', 7],
        ['abliteratedai', 8], ['inferway', 9],
      ]);
      const eligibleText = rows.filter((r) => {
        if (isGuestModel(r.model) || r.unavailable) return false;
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
      const textFallback = eligibleText.filter((r) => {
        if (String(r.model.provider).toLowerCase() !== 'horde') return true;
        hordeKept += 1;
        return hordeKept <= 2;
      });
      if (textFallback.length) {
        const chosen = new Set(textFallback.map((r) => r.route));
        const decisions = rows.map(({ route, reason, rawReason, estimateMs, unavailable }) => ({
          route,
          kept: chosen.has(route) && !unavailable,
          reason: chosen.has(route) && !unavailable
            ? `slow no-cap text-protocol fallback (native tools unavailable): ${rawReason || reason}`
            : reason,
          droppedReason: rawReason || reason, estimateMs,
        }));
        return {
          plan: textFallback.map((r) => r.model),
          decisions,
          keptCount: 0,
          droppedCount: rows.length - textFallback.length,
          fellBack: true,
          textProtocolFallback: true,
          noToolCapableRoute: false,
          toolsRequired: Boolean(requiresTools),
          stickyKey,
        };
      }
    }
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
      noToolCapableRoute: Boolean(requiresTools),
      toolsRequired: Boolean(requiresTools),
      stickyKey,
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
    textProtocolFallback: false,
    stickyKey,
  };
}

/** One compact decision line for verbose output. */
export function formatRouteDecision(event) {
  const rows = Array.isArray(event?.decisions) ? event.decisions : [];
  const kept = rows.filter((r) => r.kept).map((r) => `${r.route}~${r.estimateMs}ms`).join(', ') || 'none';
  const dropped = rows.filter((r) => !r.kept).slice(0, 8)
    .map((r) => `${r.route} (${r.reason})`).join(', ') || 'none';
  const slowFallback = event?.textProtocolFallback
    ? ` | slow no-cap text-protocol fallback: ${rows.filter((r) => r.kept).map((r) => `${r.route} (${r.reason})`).join(', ')}`
    : '';
  const fallback = event?.fellBack && !event?.textProtocolFallback
    ? ` | fallback because: ${rows.slice(0, 4).map((r) => `${r.route} (${r.droppedReason || r.reason})`).join(', ')}`
    : '';
  return `[route-decision] call=${event?.callPurpose || 'task'} promptChars=${event?.promptChars ?? '?'} tools=${event?.requiresTools ? 'required' : 'optional'} kept: ${kept} | dropped: ${dropped}${fallback}${slowFallback}`;
}
