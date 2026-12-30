/**
 * Live provider swarm pool for termux-code.
 *
 * One per-route record answers: is this route usable right now, how often
 * did it succeed recently, how long to first token and full answer, and is
 * it reporting processing. Route order comes from that live state, never a
 * fixed list. A route that just failed fast is demoted on the next step.
 *
 * Swarm work:
 *  - race: lib/queue-race.mjs sends one step to several healthy routes;
 *    first verified good answer wins, losers are cancelled.
 *  - hedge: learned per-route window; if the lead has no first token or
 *    tool call yet, a second route starts while the lead keeps running.
 *  - fan out: independent parts go to different healthy routes at once and
 *    are merged in order.
 *  - shared prompt: one prepared compact prompt array is reused by every
 *    racer (no duplicated prompt build or token cost multiplication).
 *  - error repair: a failed step is retried on a different healthy route
 *    with the error text attached, bounded by maxRepairAttempts.
 *
 * Busy is not broken. A route reporting processing is kept usable; the
 * stall watchdog (lib/stall.mjs) gives bounded repeated extensions while it
 * reports progress and shows a calm line.
 */
import { numEta } from './eta-policy.mjs';
import { isGuestModel } from './models.mjs';

export const SWARM_DEFAULT_HEDGE_MS = 8_000;
export const SWARM_MIN_HEDGE_MS = 1_500;
export const SWARM_MAX_HEDGE_MS = 45_000;
export const SWARM_FAST_FAILURE_MS = 8_000;
export const SWARM_HALF_LIFE_MS = 30 * 60_000;
export const SWARM_MAX_REPAIR_ATTEMPTS = 2;

export const swarmRouteKey = (m) => `${m?.provider ?? 'unknown'}/${m?.id ?? m?.modelId ?? 'model'}`;

const num = numEta; // boolean/negative unknown, never idle

/** Failure classes that mean the route is not usable right now. */
export function isHardUnusableFailure({ status = null, error = '', kind = '' } = {}) {
  const code = Number(status);
  const text = String(error || kind || '').toLowerCase();
  if (code === 401 || code === 402 || code === 403 || code === 429) return true;
  if (code >= 400 && code < 500 && code !== 408 && code !== 409) return true;
  if (/rate.?limit|quota|too many requests|\b429\b|\b401\b|\b402\b/.test(text)) return true;
  if (/unauthor|forbidden|authentication|denied access|auth\/access/.test(text)) return true;
  if (/no eligible workers|bad model|unknown model|model_not_found/.test(text)) return true;
  return false;
}

/** Failure kinds that can be retried on another route without parking this one long. */
export function failureKindOf({ status = null, error = '', kind = '' } = {}) {
  if (kind) return kind;
  const code = Number(status);
  const text = String(error || '').toLowerCase();
  if (code === 429 || /rate.?limit|quota|too many requests/.test(text)) return 'rate-limited';
  if (code === 401 || code === 402 || code === 403 || /unauthor|forbidden|denied access|auth\/access/.test(text)) return 'auth';
  if (code === 404 || /bad model|unknown model|model_not_found/.test(text)) return 'bad-model';
  if (/timed? ?out|timeout|stall|no token/.test(text)) return 'timeout';
  if (/empty|unusable|refus|truncat|garbled|invalid tool/.test(text)) return 'unusable-reply';
  if (/network|fetch failed|socket|econn|hang up/.test(text)) return 'network';
  if (/no eligible workers|worker status unavailable/.test(text)) return 'no-workers';
  return 'error';
}

export class SwarmHealth {
  constructor({
    now = Date.now,
    halfLifeMs = SWARM_HALF_LIFE_MS,
    defaultHedgeMs = SWARM_DEFAULT_HEDGE_MS,
    minHedgeMs = SWARM_MIN_HEDGE_MS,
    maxHedgeMs = SWARM_MAX_HEDGE_MS,
    fastFailureMs = SWARM_FAST_FAILURE_MS,
    failureParkMs = 30_000,
    maxRecent = 20,
  } = {}) {
    this.now = typeof now === 'function' ? now : Date.now;
    this.halfLifeMs = halfLifeMs;
    this.defaultHedgeMs = defaultHedgeMs;
    this.minHedgeMs = minHedgeMs;
    this.maxHedgeMs = maxHedgeMs;
    this.fastFailureMs = fastFailureMs;
    this.failureParkMs = failureParkMs;
    this.maxRecent = maxRecent;
    this.routes = new Map();
  }

  _entry(model, at = null) {
    const key = typeof model === 'string' ? model : swarmRouteKey(model);
    let e = this.routes.get(key);
    if (!e) {
      e = {
        key,
        successes: 0,
        failures: 0,
        consecutiveFailures: 0,
        recent: [],
        ttftEmaMs: null,
        fullEmaMs: null,
        hedgeEmaMs: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastFailureFast: false,
        lastFailureKind: null,
        lastError: null,
        processing: false,
        processingAt: null,
        usable: true,
        unusableReason: null,
        blockedUntil: 0,
        updatedAt: at ?? this.now(),
      };
      this.routes.set(key, e);
    }
    return e;
  }

  _decay(e, at) {
    if (!Number.isFinite(e.updatedAt)) return;
    const age = Math.max(0, at - e.updatedAt);
    if (!age) return;
    // Recent outcomes fade by half-life; EMA timings fade back toward null.
    const fresh = 0.5 ** (age / this.halfLifeMs);
    if (e.ttftEmaMs !== null) e.ttftEmaMs = e.ttftEmaMs * fresh + (1 - fresh) * (e.ttftEmaMs);
    if (fresh < 0.5) {
      // Keep the value but treat old evidence as weak in score().
    }
  }

  _pushRecent(e, ok, at) {
    e.recent.push({ ok, at });
    if (e.recent.length > this.maxRecent) e.recent.splice(0, e.recent.length - this.maxRecent);
  }

  noteProcessing(model, processing = true, at = null) {
    const when = at ?? this.now();
    const e = this._entry(model, when);
    e.processing = Boolean(processing);
    if (processing) e.processingAt = when;
    e.updatedAt = when;
    return e;
  }

  recordFirstToken(model, ttftMs, at = null) {
    const ms = num(ttftMs);
    if (ms === null || ms < 0) return null;
    const when = at ?? this.now();
    const e = this._entry(model, when);
    e.ttftEmaMs = e.ttftEmaMs === null ? Math.round(ms) : Math.round(e.ttftEmaMs * 0.65 + ms * 0.35);
    e.updatedAt = when;
    return e.ttftEmaMs;
  }

  recordSuccess(model, { ttftMs = null, totalMs = null, at = null, raceLost = false } = {}) {
    const when = at ?? this.now();
    const e = this._entry(model, when);
    if (raceLost) return e;
    e.successes += 1;
    e.consecutiveFailures = 0;
    e.lastSuccessAt = when;
    e.lastFailureFast = false;
    e.usable = true;
    e.unusableReason = null;
    e.blockedUntil = 0;
    e.processing = false;
    if (num(ttftMs) !== null && num(ttftMs) >= 0) {
      e.ttftEmaMs = e.ttftEmaMs === null ? Math.round(Number(ttftMs)) : Math.round(e.ttftEmaMs * 0.65 + Number(ttftMs) * 0.35);
    }
    if (num(totalMs) !== null && num(totalMs) >= 0) {
      e.fullEmaMs = e.fullEmaMs === null ? Math.round(Number(totalMs)) : Math.round(e.fullEmaMs * 0.65 + Number(totalMs) * 0.35);
    }
    this._pushRecent(e, true, when);
    e.updatedAt = when;
    return e;
  }

  recordFailure(model, { error = '', status = null, kind = '', fastMs = null, at = null, retryAfterMs = null, cancelled = false, skipped = false } = {}) {
    const when = at ?? this.now();
    const e = this._entry(model, when);
    if (cancelled || skipped) return e;
    const failureKind = failureKindOf({ status, error, kind });
    const hard = isHardUnusableFailure({ status, error: error instanceof Error ? error.message : error, kind: failureKind });
    e.failures += 1;
    e.consecutiveFailures += 1;
    e.lastFailureAt = when;
    e.lastFailureKind = failureKind;
    e.lastError = String(error?.message ?? error ?? '').slice(0, 240) || failureKind;
    e.processing = false;
    const took = num(fastMs);
    e.lastFailureFast = failureKind === 'timeout' && (took === null || took >= this.fastFailureMs)
      ? false
      : (took === null ? true : took <= this.fastFailureMs);
    if (hard) {
      e.usable = false;
      e.unusableReason = failureKind;
      const hinted = num(retryAfterMs);
      const park = hinted && hinted > 0 ? hinted : failureKind === 'rate-limited' ? 5 * 60_000 : this.failureParkMs;
      e.blockedUntil = Math.max(e.blockedUntil, when + park);
    }
    this._pushRecent(e, false, when);
    e.updatedAt = when;
    return e;
  }

  recordHedge(model, delayMs, outcome = 'launched', at = null) {
    const when = at ?? this.now();
    const e = this._entry(model, when);
    // Faster useful answers shrink the next hedge window; a slow route
    // widens it a little, bounded by maxHedgeMs.
    const d = num(delayMs);
    if (d === null || d < 0) return null;
    // Primary answered before hedge needed: widen window (hedge
    // less eagerly). Hedge won: primary was too slow, shrink.
    const target = outcome === 'primary-answered' ? Math.min(this.maxHedgeMs, d * 1.15)
      : outcome === 'hedge-won' ? Math.max(this.minHedgeMs, d * 0.8)
      : Math.min(this.maxHedgeMs, d * 1.05);
    e.hedgeEmaMs = e.hedgeEmaMs === null ? Math.round(target) : Math.round(e.hedgeEmaMs * 0.6 + target * 0.4);
    e.hedgeEmaMs = Math.max(this.minHedgeMs, Math.min(this.maxHedgeMs, e.hedgeEmaMs));
    e.updatedAt = when;
    return e.hedgeEmaMs;
  }

  /** Learned hedge window for this route. */
  learnedHedgeMs(model) {
    const key = typeof model === 'string' ? model : swarmRouteKey(model);
    const e = this.routes.get(key);
    if (e && num(e.hedgeEmaMs) !== null) {
      return Math.max(this.minHedgeMs, Math.min(this.maxHedgeMs, e.hedgeEmaMs));
    }
    if (e && num(e.ttftEmaMs) !== null) {
      // Start the second route well before the learned full-answer time so
      // a buffered provider still gets a head start, but after a fast
      // first token would normally arrive.
      const base = e.ttftEmaMs > 0 ? e.ttftEmaMs * 0.75 : this.defaultHedgeMs;
      return Math.max(this.minHedgeMs, Math.min(this.maxHedgeMs, Math.round(base)));
    }
    const probeEta = num(model?.eta);
    if (probeEta !== null && probeEta > 0) {
      return Math.max(this.minHedgeMs, Math.min(this.maxHedgeMs, Math.round(probeEta * 1000 * 0.5)));
    }
    return this.defaultHedgeMs;
  }

  /** Is this route usable right now? Tracker parks/cooldowns also count. */
  isUsable(model, { tracker = null, now = null } = {}) {
    const when = now ?? this.now();
    const key = swarmRouteKey(model);
    const e = this.routes.get(key);
    if (e) {
      if (e.blockedUntil > when) return false;
      if (e.usable === false && e.blockedUntil <= when) {
        // Park expired: route becomes eligible again, with its failure
        // history still demoting it until a success lands.
        e.usable = true;
        e.unusableReason = null;
      }
    }
    if (tracker) {
      if (tracker.isQuotaBlocked?.(model.provider)) return false;
      if (tracker.modelParked?.(model.provider, model.id)) return false;
      if (tracker.isBadModel?.(model.provider, model.id)) return false;
      if (tracker.isCoolingDown?.(model.provider)) return false;
    }
    return true;
  }

  /** Recent success rate over the sliding recent window (0..1). */
  recentSuccessRate(model) {
    const key = typeof model === 'string' ? model : swarmRouteKey(model);
    const e = this.routes.get(key);
    if (!e || !e.recent.length) return null;
    const ok = e.recent.filter((r) => r.ok).length;
    return Math.round((ok / e.recent.length) * 1000) / 1000;
  }

  snapshot(model, { tracker = null, now = null } = {}) {
    const when = now ?? this.now();
    const key = typeof model === 'string' ? model : swarmRouteKey(model);
    const e = this.routes.get(key);
    const usable = typeof model === 'string' ? !(e && (!e.usable && e.blockedUntil > when)) : this.isUsable(model, { tracker, now: when });
    return {
      route: key,
      usable,
      reason: !usable ? (e?.unusableReason || 'parked') : null,
      successRate: this.recentSuccessRate(key),
      attempts: e ? e.successes + e.failures : 0,
      successes: e?.successes ?? 0,
      failures: e?.failures ?? 0,
      ttftMs: e?.ttftEmaMs ?? null,
      fullAnswerMs: e?.fullEmaMs ?? null,
      hedgeMs: this.learnedHedgeMs(key),
      processing: e?.processing === true,
      lastFailureFast: e?.lastFailureFast === true,
      lastFailureKind: e?.lastFailureKind ?? null,
      blockedUntil: e?.blockedUntil && e.blockedUntil > when ? e.blockedUntil : null,
    };
  }

  score(model, { tracker = null, taskKind = 'general', now = null } = {}) {
    const when = now ?? this.now();
    if (!this.isUsable(model, { tracker, now: when })) return -10;
    const e = this.routes.get(swarmRouteKey(model));
    if (!e || e.successes + e.failures === 0) {
      const eta = num(model?.eta);
      let cold = 0.5;
      if (eta !== null) cold -= Math.min(0.2, Math.max(0, eta - 15) / 600);
      if (isGuestModel(model)) cold -= 1;
      return Math.round(Math.max(-1, Math.min(1, cold)) * 1000) / 1000;
    }
    const rate = e.recent.length ? e.recent.filter((r) => r.ok).length / e.recent.length : 0.5;
    const fresh = e.updatedAt ? 0.5 ** (Math.max(0, when - e.updatedAt) / this.halfLifeMs) : 0;
    let score = 0.5 + (rate - 0.5) * (0.55 + 0.45 * fresh);
    if (e.lastFailureFast) score -= 0.4;
    if (e.consecutiveFailures) score -= Math.min(0.35, e.consecutiveFailures * 0.12);
    const ttft = num(e.ttftEmaMs);
    const full = num(e.fullEmaMs);
    const eta = num(model?.eta);
    const latency = ttft ?? full;
    if (latency !== null) score -= Math.min(0.25, Math.max(0, latency - 10_000) / 240_000);
    if (eta !== null) score -= Math.min(0.2, Math.max(0, eta - 15) / 600);
    if (e.processing) score += 0.03; // busy but alive: not penalised
    if (isGuestModel(model)) score -= 1; // last resort cap (audit 476 alias too)
    // Task kind param is kept for API compatibility; health is shared.
    void taskKind;
    return Math.round(Math.max(-1, Math.min(1, score)) * 1000) / 1000;
  }

  /**
   * Order models by live usable state + score. Never drops a route from the
   * caller's list unless exclude is set; venice-guest stays last by score.
   */
  order(models = [], { tracker = null, taskKind = 'general', now = null, exclude = null, routeClass = null, isBig = null } = {}) {
    const when = now ?? this.now();
    const list = Array.isArray(models) ? models : [];
    const excluded = exclude instanceof Set ? exclude : new Set(Array.isArray(exclude) ? exclude : []);
    const indexed = list
      .filter((m) => !excluded.has(swarmRouteKey(m)))
      .map((m, i) => ({ m, i, usable: this.isUsable(m, { tracker, now: when }), score: this.score(m, { tracker, taskKind, now: when }),
        guest: isGuestModel(m) ? 1 : 0,
        big: routeClass === 'heavy' && typeof isBig === 'function' && isBig(m) ? 1 : 0 }));
    return indexed
      .sort((a, b) => {
        if (a.usable !== b.usable) return a.usable ? -1 : 1;
        // Structural bands outrank score: venice-guest last, and on
        // heavy the 100B+ flagship behind workhorses (planner role).
        if (a.guest !== b.guest) return a.guest - b.guest;
        if (a.big !== b.big) return a.big - b.big;
        if (a.score !== b.score) return b.score - a.score;
        return a.i - b.i;
      })
      .map((x) => x.m);
  }
}

/** Per-process shared live health instance; sessions may create their own. */
export const sharedSwarmHealth = new SwarmHealth();

/**
 * One shared prepared prompt per message list. build(messages) runs once;
 * every racer in the swarm gets the same compact array (no prompt
 * multiplication across providers). WeakMap means no memory leak.
 */
export class SharedPromptCache {
  constructor({ maxChars = 0 } = {}) {
    this.maxChars = Number(maxChars) > 0 ? Number(maxChars) : 0;
    this.cache = new WeakMap();
    this.builds = 0;
    this.hits = 0;
  }

  /** Compact without dropping the system message or the latest user turn. */
  compact(messages = []) {
    const list = Array.isArray(messages) ? messages : [];
    if (!this.maxChars) return list;
    const total = list.reduce((n, m) => n + String(m?.content ?? '').length, 0);
    if (total <= this.maxChars) return list;
    const out = list.map((m) => ({ ...m }));
    // Trim the longest non-system middle message first, then next longest.
    const order = out
      .map((m, i) => ({ i, len: String(m.content ?? '').length, role: m.role }))
      .filter((x) => x.role !== 'system' && x.i !== out.length - 1)
      .sort((a, b) => b.len - a.len);
    let over = total - this.maxChars;
    for (const x of order) {
      if (over <= 0) break;
      const m = out[x.i];
      const keep = Math.max(200, String(m.content ?? '').length - over);
      const trimmed = String(m.content ?? '').slice(0, keep) + '\n[trimmed for shared swarm prompt]';
      over -= String(m.content ?? '').length - trimmed.length;
      m.content = trimmed;
    }
    return out;
  }

  prepare(messages, build = null) {
    const list = Array.isArray(messages) ? messages : [];
    if (!build) return this.compact(list);
    const hit = this.cache.get(list);
    if (hit) {
      this.hits += 1;
      return hit;
    }
    this.builds += 1;
    const prepared = this.compact(build(list));
    this.cache.set(list, prepared);
    return prepared;
  }
}

/**
 * Fan out independent parts to different routes at once and merge results
 * in input order. Each part has its own route; a part that fails is reported
 * honestly and never passed off as done. Bounded concurrency respects each
 * provider's own cap through the submitted function/signal.
 */
export async function fanOutTasks(parts = [], {
  routes = [],
  submit,
  validate = null,
  merge = null,
  maxConcurrent = 3,
  signal = null,
  onEvent = null,
} = {}) {
  if (typeof submit !== 'function') throw new TypeError('fanOutTasks: submit is required');
  const list = Array.isArray(parts) ? parts : [];
  const pool = Array.isArray(routes) ? routes.filter((m) => m && !isGuestModel(m)) : [];
  if (!list.length) return { ok: true, results: [], attempts: [], merged: [], failed: [] };
  if (!pool.length) throw new Error('fanOutTasks: no healthy routes');
  const emit = (e) => { try { onEvent?.(e); } catch { /* display only */ } };
  const cap = Math.max(1, Math.min(6, Math.floor(maxConcurrent) || 3));
  const results = new Array(list.length);
  const attempts = [];
  let next = 0;
  const worker = async (slot) => {
    while (true) {
      const i = next++;
      if (i >= list.length) return;
      const part = list[i];
      const model = pool[i % pool.length];
      const started = Date.now();
      emit({ type: 'fanout-start', index: i, route: swarmRouteKey(model) });
      try {
        signal?.throwIfAborted();
        const ctl = new AbortController();
        const onAbort = () => ctl.abort(signal?.reason);
        signal?.addEventListener?.('abort', onAbort, { once: true });
        let raw;
        try {
          raw = await submit(model, part, { signal: ctl.signal, index: i, part });
        } finally {
          signal?.removeEventListener?.('abort', onAbort);
        }
        const good = validate ? validate(raw, model, part) === true : Boolean(raw && (String(raw.text ?? '').trim() || raw.toolCalls?.length));
        if (!good) throw new Error('invalid fan-out reply');
        results[i] = { index: i, ok: true, model, part, reply: raw, latencyMs: Date.now() - started };
        attempts.push({ route: swarmRouteKey(model), ok: true, index: i, latencyMs: results[i].latencyMs });
        emit({ type: 'fanout-done', index: i, route: swarmRouteKey(model), ok: true });
      } catch (err) {
        if (signal?.aborted) throw err;
        const failure = { message: String(err?.message ?? err), status: err?.status ?? null, kind: failureKindOf({ status: err?.status, error: err }) };
        results[i] = { index: i, ok: false, model, part, error: failure.message, failure, latencyMs: Date.now() - started };
        attempts.push({ route: swarmRouteKey(model), ok: false, index: i, latencyMs: results[i].latencyMs, error: failure });
        emit({ type: 'fanout-done', index: i, route: swarmRouteKey(model), ok: false });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(cap, list.length) }, (_, i) => worker(i)));
  const failed = results.filter((r) => !r.ok);
  const ok = failed.length === 0;
  const merged = typeof merge === 'function' ? merge(results) : results.filter((r) => r.ok).map((r) => r.reply);
  return { ok, results, attempts, merged, failed };
}

/** Repair message that carries the real error text to the next route. */
export function repairMessageFor(error, route = null) {
  const text = String(error?.message ?? error ?? 'unknown error').replace(/\s+/g, ' ').trim().slice(0, 900);
  const from = route ? ` on ${swarmRouteKey(route)}` : '';
  return {
    role: 'user',
    content: `[swarm repair] The previous step failed${from}: ${text}. Fix this failure and return the same requested step with a valid answer or tool call. Do not restate the error only.`,
  };
}

export function withRepairContext(messages = [], error, route = null) {
  const list = Array.isArray(messages) ? messages : [];
  if (error === null || error === undefined || error === '') return list;
  return [...list, repairMessageFor(error, route)];
}

/**
 * Retry a failed step on a different healthy route with the error attached,
 * bounded by maxRepairs. Used by callers/tests and the failover walk's
 * repair context. Never reports success unless validation passes.
 */
export async function repairWithSwarm({
  routes = [],
  messages = [],
  error = null,
  submit,
  validate = null,
  health = null,
  tracker = null,
  taskKind = 'general',
  maxRepairs = SWARM_MAX_REPAIR_ATTEMPTS,
  exclude = null,
  signal = null,
  onEvent = null,
} = {}) {
  if (typeof submit !== 'function') throw new TypeError('repairWithSwarm: submit is required');
  const pool = health
    ? health.order(routes, { tracker, taskKind, exclude })
    : [...routes];
  const healthy = pool.filter((m) => !isGuestModel(m) && (!health || health.isUsable(m, { tracker })));
  const ordered = healthy.length ? healthy : pool.filter((m) => !isGuestModel(m));
  const limit = Math.max(1, Math.min(4, Math.floor(maxRepairs) || 1));
  const attempts = [];
  const failedRoutes = new Set(exclude instanceof Set ? exclude : Array.isArray(exclude) ? exclude : []);
  if (failedRoutes.size === 0 && routes.length) {
    // Caller often passes exclude; if not, still start from ordered head.
  }
  let lastError = error;
  for (const model of ordered) {
    const key = swarmRouteKey(model);
    if (failedRoutes.has(key)) continue;
    if (attempts.length >= limit) break;
    signal?.throwIfAborted();
    const started = Date.now();
    const msgs = withRepairContext(messages, lastError);
    try {
      onEvent?.({ type: 'repair-start', route: key, attempt: attempts.length + 1 });
      const raw = await submit(model, msgs, { signal, repair: true });
      const good = validate ? validate(raw, model) === true : Boolean(raw && (String(raw.text ?? '').trim() || raw.toolCalls?.length));
      if (!good) throw new Error('invalid repair reply');
      health?.recordSuccess(model, { totalMs: Date.now() - started });
      const a = { route: key, ok: true, latencyMs: Date.now() - started, attempt: attempts.length + 1 };
      attempts.push(a);
      onEvent?.({ type: 'repair-done', ...a });
      return { ok: true, model, reply: raw, attempts, error: null };
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
      health?.recordFailure(model, { error: err, status: err?.status ?? null, fastMs: Date.now() - started });
      const a = {
        route: key, ok: false, latencyMs: Date.now() - started, attempt: attempts.length + 1,
        error: String(err?.message ?? err),
      };
      attempts.push(a);
      onEvent?.({ type: 'repair-done', ...a });
    }
  }
  return { ok: false, model: null, reply: null, attempts, error: lastError };
}

/**
 * Provider timing ledger with provider wait counted apart from app time.
 * Route calls/wasted calls and first action let real before/after numbers be
 * read from one report line instead of inferred from logs.
 */
export class ProviderTiming {
  constructor({ now = Date.now } = {}) {
    this.now = typeof now === 'function' ? now : Date.now;
    this.startedAt = null;
    this.endedAt = null;
    this.providerWaitMs = 0;
    this.appMs = 0;
    this.routeCalls = 0;
    this.wastedCalls = 0;
    this.cancelledCalls = 0;
    this.firstActionMs = null;
    this.interruptions = 0;
    this.falseSuccess = 0;
    this.steps = 0;
    this.waitOpen = null;
    this.phaseMs = { queueMs: 0, streamMs: 0, toolMs: 0, finishGateMs: 0, retrySleepMs: 0 };
    this.routeMs = {};
  }
  addPhase(name, ms) {
    if (!Object.hasOwn(this.phaseMs, name)) this.phaseMs[name] = 0;
    const n = Number(ms);
    if (Number.isFinite(n) && n > 0) this.phaseMs[name] += Math.round(n);
  }
  addRouteMs(route, ms) {
    const key = String(route || '').trim();
    const n = Number(ms);
    if (!key || !Number.isFinite(n) || n <= 0) return;
    this.routeMs[key] = (this.routeMs[key] || 0) + Math.round(n);
  }
  phaseSummary() {
    return { phaseMs: { ...this.phaseMs }, routeMs: { ...this.routeMs } };
  }

  start(at = null) { if (this.startedAt === null) this.startedAt = at ?? this.now(); }
  end(at = null) { this.endedAt = at ?? this.now(); }
  beginProviderWait(at = null) {
    this.start(at);
    if (this.waitOpen === null) this.waitOpen = at ?? this.now();
  }
  endProviderWait(at = null) {
    if (this.waitOpen === null) return 0;
    const when = at ?? this.now();
    const ms = Math.max(0, when - this.waitOpen);
    this.providerWaitMs += ms;
    this.waitOpen = null;
    this.steps += 1;
    return ms;
  }
  noteRouteCall({ ok = false, cancelled = false, skipped = false } = {}) {
    if (skipped) return;
    this.routeCalls += 1;
    if (cancelled) { this.cancelledCalls += 1; this.wastedCalls += 1; }
    else if (!ok) this.wastedCalls += 1;
  }
  noteFirstAction(at = null) {
    if (this.firstActionMs !== null) return;
    this.start();
    const when = at ?? this.now();
    this.firstActionMs = Math.max(0, when - this.startedAt);
  }
  noteInterruption() { this.interruptions += 1; }
  noteFalseSuccess() { this.falseSuccess += 1; }
  summary(at = null) {
    const when = at ?? this.endedAt ?? this.now();
    const elapsedMs = this.startedAt === null ? 0 : Math.max(0, when - this.startedAt);
    const pendingWait = this.waitOpen !== null ? Math.max(0, when - this.waitOpen) : 0;
    const providerWaitMs = this.providerWaitMs + pendingWait;
    return {
      elapsedMs,
      providerWaitMs,
      appMs: Math.max(0, elapsedMs - providerWaitMs),
      routeCalls: this.routeCalls,
      wastedCalls: this.wastedCalls,
      cancelledCalls: this.cancelledCalls,
      firstActionMs: this.firstActionMs,
      interruptions: this.interruptions,
      falseSuccess: this.falseSuccess,
      steps: this.steps,
      phaseMs: { ...this.phaseMs },
      routeMs: { ...this.routeMs },
    };
  }
  line(at = null) {
    const s = this.summary(at);
    const sec = (ms) => `${(ms / 1000).toFixed(1)}s`;
    const ph = s.phaseMs || {};
    const phaseBit = ` · queue ${sec(ph.queueMs || 0)} · stream ${sec(ph.streamMs || 0)} · tool ${sec(ph.toolMs || 0)} · finish gate ${sec(ph.finishGateMs || 0)} · retry sleep ${sec(ph.retrySleepMs || 0)}`;
    return `provider wait ${sec(s.providerWaitMs)} · app ${sec(s.appMs)} · elapsed ${sec(s.elapsedMs)} · route calls ${s.routeCalls} (wasted ${s.wastedCalls}) · first action ${s.firstActionMs === null ? 'n/a' : sec(s.firstActionMs)} · interruptions ${s.interruptions} · false success ${s.falseSuccess}${phaseBit}`;
  }
}
