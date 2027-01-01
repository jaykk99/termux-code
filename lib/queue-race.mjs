/**
 * Queue latency: preflight, bounded speculative race, sticky fast
 * route, identical-prompt cache, queue-vs-generation timing
 * (J, 2026-12-19: free Horde eats 100-250s of queue per case).
 *
 * The sequential walk pays the slowest queue it touches: submit to
 * rung A, poll 100-250s, time out, submit to rung B at the back of
 * ITS queue. This module attacks the wait itself, in order of how
 * much load it puts on a volunteer network:
 *
 *  1. Preflight (zero submits): the live catalogue already carries
 *     eta/queued/jobs/workers per rung and route health carries a
 *     latency EMA. A rung whose feed eta says the queue alone eats
 *     the step is skipped BEFORE submit when a healthier sibling
 *     exists, instead of being discovered 180s later by timeout.
 *  2. Sticky fast route (zero submits): the route that answered
 *     this task kind fastest recently leads, while it is still
 *     healthy and not busy.
 *  3. Identical-prompt cache (zero submits): a repeat of the exact
 *     prompt against an unchanged workspace returns the recorded
 *     reply. TTL + workspace-stamp invalidation; tool-call replies
 *     are not cached unless the caller opts in (replaying a call
 *     is a side effect, replaying an answer is not).
 *  4. Bounded speculative race (the only load-adding piece): the
 *     same step is submitted to 2 (hard max 3) distinct healthy
 *     routes, first VALID reply wins, losers are aborted locally
 *     and cancelled server-side (Horde: DELETE the status path).
 *     Etiquette bounds, all hard: never venice-guest (its ~8/day
 *     cap is picker/last-resort only), never an exact pin (the
 *     user named one route), never a busy/parked/cooling rung,
 *     one race at a time per process by default, an optional hedge
 *     delay so a fast first route never spawns a duplicate at all,
 *     and any 429 parks racing for that provider for the window
 *     the limit names (Retry-After is a floor) — no new race
 *     submits, no identity/session/IP rotation, ever. The cost is
 *     at most one extra queued job per step, cancelled the moment
 *     a sibling answers; the saving is the difference between the
 *     fastest and slowest queue, which live is minutes.
 *
 * Timing: every case records queueMs (submit -> worker picked it
 * up, from the provider-status stream), generationMs (picked up
 * -> valid reply) and totalMs, exported as plain rows for bench.
 * No status stream = queue/generation stay null, never invented.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hordeQueueSkipReason, backendKeyOf, distinctBackendCount, isGuestModel, collectServedIdentities, HORDE_PREFERRED_ORDER } from './models.mjs';
import { ETA_RACE_BUSY_SECONDS, ETA_PROMOTE_MAX_SECONDS, ETA_MAX_QUEUED, ETA_IDLE_SECONDS, numEta } from './eta-policy.mjs';
import { RateLimiter, retryAfterHeaderMs } from './rate-limit.mjs';
import { SLOW_DEMOTE_TTL_MS } from './first-attempt.mjs';

export const RACE_MAX_CONCURRENT = 3;
export const RACE_DEFAULT_CONCURRENT = 2;
/** Feed eta past this = the queue alone eats the step; skip pre-submit. */
/** Race gate, separate from extreme sequential skip (1800s): a
 *  racer whose queue alone exceeds this eats the step budget. */
export const PREFLIGHT_BUSY_ETA_SECONDS = ETA_RACE_BUSY_SECONDS;
/** A 429 with no Retry-After parks racing this long (floor, grows). */
export const RACE_429_PARK_MS = 5 * 60_000;

export const routeKeyOf = (m) => `${m?.provider}/${m?.id}`;
const isGuest = isGuestModel; // audit 475: provider OR auth alias
const num = numEta; // boolean/negative eta is unknown, never idle 0

/* ---------------- 1. queue preflight ---------------- */

/**
 * Why a route must not be submitted to right now, or null. Reads
 * only data already in hand: catalogue eta/queued/jobs/workers,
 * tracker parks/cooldowns/queue-backoff, health latency EMA.
 * `busyEtaSeconds` is the skip line; a rung with no eta is unknown,
 * not busy (cold catalogue must not empty the pool).
 */
export function preflightSkipReason(model, { tracker = null, swarmHealth = null, busyEtaSeconds = PREFLIGHT_BUSY_ETA_SECONDS } = {}) {
  if (!model) return 'no route';
  if (isGuest(model)) return 'venice-guest is never raced or preflight-promoted (picker/last-resort cap)';
  if (swarmHealth && !swarmHealth.isUsable(model, { tracker })) {
    const snap = swarmHealth.snapshot?.(model, { tracker });
    return `route not usable right now (${snap?.reason || 'unavailable'})`;
  }
  if (model.disabled) return 'disabled in catalogue';
  if (num(model.workers) === 0) return 'no workers online in live feed';
  if (tracker?.isCoolingDown?.(model.provider)) return 'provider cooling down';
  if (tracker?.modelParked?.(model.provider, model.id)) return 'route parked';
  if (tracker?.isBadModel?.(model.provider, model.id)) return 'route blacklisted as bad model';
  if (tracker?.isQuotaBlocked?.(model.provider)) return 'provider quota-blocked';
  if ((tracker?.queueCooldownRemainingMs?.(model.provider, model.id) || 0) > 0) {
    return 'queue-timeout backoff still running';
  }
  // Live queue state: queued over 100 or eta over 60s (plus a warm eta
  // with a deep per-worker backlog) is too long to send a job into.
  let queueReason = hordeQueueSkipReason(model, { maxEtaSeconds: busyEtaSeconds });
  if (queueReason && isHordeRoute(model) && model.id !== 'any'
      && PROVEN_HORDE_RACE_IDS.has(String(model.id))
      && /^queue too long: eta /.test(queueReason)
      && (num(model.queued) ?? 0) <= ETA_MAX_QUEUED
      && (num(model.eta) ?? Infinity) <= PROVEN_HORDE_RACE_BUSY_ETA_SECONDS) {
    queueReason = null;
  }
  if (queueReason) return queueReason;
  return null;
}

/**
 * Cold-cost seeds (audit 452). A direct front route (Inferway
 * guest) carries no queue eta and no health EMA on a cold process,
 * so its predicted cost was null and the sort put it LAST: the
 * race pair was Horde+Horde and the proven ~1-4s front rung never
 * raced. Seed the proven Inferway front route at ~3s (live-proved
 * warm time); unproven direct routes keep null, never promoted.
 * A cold Horde eta is queue only, generation uncounted, so eta 0
 * read as free; seed cold Horde generation so the pair is
 * Inferway lead + Horde hedge. Warm EMA replaces both seeds, so
 * learned ordering is unchanged. Unknown-eta Horde stays null
 * (unknown queue is never idle) and venice-guest stays null.
 */
export const DIRECT_NO_ETA_SEED_MS = 3_000;
export const HORDE_COLD_GENERATION_SEED_MS = 15_000;
const isHordeRoute = (m) => m?.provider === 'horde' || m?.auth === 'horde';
// Proven healthy named Horde workers (including GLM-Steam-320B) stay raceable
// at a warm queue eta up to 300s instead of being preflight-skipped at 120s.
const PROVEN_HORDE_RACE_IDS = new Set(HORDE_PREFERRED_ORDER);
export const PROVEN_HORDE_RACE_BUSY_ETA_SECONDS = 300;

/** Idle Horde: known short queue (unknown eta is never idle). */
export function isIdleHordeRoute(model) {
  const eta = num(model?.eta);
  return isHordeRoute(model) && eta !== null && eta <= ETA_IDLE_SECONDS
    && num(model?.workers) !== 0 && !model?.disabled;
}

/** Audit 461: Inferway backend earned a slow demotion (2 samples
 *  >15s in persisted route health, alias ids merged). Health stubs
 *  without the provider method simply never demote. */
export function inferwaySlowDemoted(health, taskKind = 'general') {
  try { return health?.providerSlowDemoted?.('inferway') === true; } catch { return false; }
}
/** Audit 472: one fresh >15s sample, provisional only. */
export function inferwaySlowProvisional(health) {
  try { return health?.providerSlowProvisional?.('inferway') === true; } catch { return false; }
}

/**
 * Move a slow-demoted Inferway backend (both alias ids, one
 * backend) behind the first idle Horde rung. No idle Horde = no
 * demotion (never behind a busy queue or venice-guest on latency
 * alone); warm/fast or expired evidence keeps the front. Caller
 * owns the pin rule: never call this under an exact pin.
 */
export function demoteSlowInferway(plan, health, { taskKind = 'general', tracker = null } = {}) {
  const list = [...(plan ?? [])];
  const full = inferwaySlowDemoted(health, taskKind);
  // Provisional (one slow sample) demotes only behind an eta-0
  // idle Horde: a merely idle (eta>0) queue still needs the
  // two-sample demotion, and no idle Horde never demotes.
  const provisional = !full && inferwaySlowProvisional(health);
  if (!full && !provisional) return list;
  const idleIdx = list.findIndex((m) => isIdleHordeRoute(m)
    && (!provisional || num(m?.eta) === 0)
    && !tracker?.isQuotaBlocked?.(m.provider)
    && !tracker?.isCoolingDown?.(m.provider)
    && !tracker?.modelParked?.(m.provider, m.id));
  if (idleIdx === -1) return list;
  const inferway = list.filter((m) => m?.provider === 'inferway');
  if (!inferway.length || list.indexOf(inferway[0]) > idleIdx) return list;
  const rest = list.filter((m) => m?.provider !== 'inferway');
  const at = rest.indexOf(list[idleIdx]) + 1;
  rest.splice(at, 0, ...inferway);
  return rest;
}

/** Hedge window when Inferway leads an idle Horde hedge: clamp the
 *  learned window into 6-8s. Learned hedge can widen to 45s after
 *  primary-answered wins (provider-swarm), which pays the full slow
 *  latency before the idle hedge even starts; a fast learned window
 *  must not burn a duplicate at t0 either. No idle Horde = learned
 *  window unchanged. */
export const INFERWAY_HEDGE_MIN_MS = 6_000;
export const INFERWAY_HEDGE_MAX_MS = 8_000;
export function hedgeDelayForLead(lead, routes = [], learnedMs = null) {
  const learned = Number.isFinite(Number(learnedMs)) && learnedMs !== null
    ? Math.max(0, Number(learnedMs)) : INFERWAY_HEDGE_MAX_MS;
  if (learned <= 0) return 0;
  if (lead?.provider !== 'inferway') return learned;
  const idleHedge = (routes ?? []).some((m) => m !== lead && isIdleHordeRoute(m)
    && backendKeyOf(m) && backendKeyOf(m) !== backendKeyOf(lead)); // audit 484: unknown (null) backend is not proven distinct
  if (!idleHedge) return learned;
  return Math.min(INFERWAY_HEDGE_MAX_MS, Math.max(INFERWAY_HEDGE_MIN_MS, learned));
}

/** Predicted step cost for ordering racers: queue eta + health latency.
 *  Audit 461: the cold 3s seed is floored by observed persisted p50
 *  (route + Inferway-backend merged), so a backend that just paid
 *  27.1s live is not re-seeded at 3s next process; EMA alone
 *  flatters it ([3s,27s] EMA ~10s, p50 27s). */
export function predictedCostMs(model, health = null, taskKind = 'general') {
  // Audit 466: exact-tool demoted rungs never lead a race ahead of
  // exact-pass siblings on idle eta alone (bounded cost penalty,
  // still race-eligible as depth when nothing else is idle).
  const exactPenalty = health?.exactToolDemoted?.(routeKeyOf(model)) ? 600_000 : 0;
  const eta = num(model?.eta);
  const entry = health?.entry?.(routeKeyOf(model), taskKind) ?? null;
  // A stale EMA must not floor the seed forever: past the demotion
  // window the backend is re-probed at the cold seed (audit 461).
  let latency = entry && Number.isFinite(entry.updatedAt)
    && Date.now() - entry.updatedAt > SLOW_DEMOTE_TTL_MS
    ? null : num(entry?.latencyEmaMs);
  const p50 = num(health?.latencyP50Ms?.(routeKeyOf(model), taskKind));
  if (p50 !== null) latency = Math.max(latency ?? 0, p50);
  if (model?.provider === 'inferway') {
    const backendP50 = num(health?.providerLatencyP50Ms?.('inferway'));
    if (backendP50 !== null) latency = Math.max(latency ?? 0, backendP50);
  }
  if (latency !== null) {
    const base = Math.round((eta ?? 0) * 1000 + latency);
    return (eta === null && model?.provider === 'inferway'
      ? Math.max(DIRECT_NO_ETA_SEED_MS, base) : base) + exactPenalty;
  }
  if (eta !== null) return Math.round(eta * 1000 + (isHordeRoute(model) ? HORDE_COLD_GENERATION_SEED_MS : 0)) + exactPenalty;
  if (model?.provider !== 'inferway') return exactPenalty || null;
  return DIRECT_NO_ETA_SEED_MS + exactPenalty;
}

/**
 * Split a plan into race-eligible routes (healthy, not busy,
 * cheapest predicted cost first, plan order breaking ties) and
 * skipped routes with reasons. If every route has a queue too long
 * (or is otherwise skipped), eligible is empty: the caller skips the
 * race and the walk continues to direct/browser routes right away.
 * Preflight never promotes a deep-queue route just to have a racer.
 */
export function preflightRoutes(plan, { tracker = null, health = null, swarmHealth = null, taskKind = 'general', busyEtaSeconds, excludeBigFlagship = null, preserveOrder = false } = {}) {
  const eligible = [];
  const skipped = [];
  const seen = new Set();
  for (const model of plan ?? []) {
    const key = routeKeyOf(model);
    if (seen.has(key)) { skipped.push({ model, reason: 'duplicate route' }); continue; }
    seen.add(key);
    const reason = (typeof excludeBigFlagship === 'function' && excludeBigFlagship(model))
      ? '100B+ flagship is planner/reviewer only, never a race driver'
      : preflightSkipReason(model, { tracker, swarmHealth, busyEtaSeconds });
    if (reason) skipped.push({ model, reason });
    else eligible.push(model);
  }
  const cost = new Map(eligible.map((m, i) => [m, {
    c: predictedCostMs(m, health, taskKind), i,
    swarmScore: swarmHealth ? swarmHealth.score(m, { tracker, taskKind }) : null,
  }]));
  if (!preserveOrder) eligible.sort((a, b) => {
    const ca = cost.get(a); const cb = cost.get(b);
    // Owner decision 3: owner route priority outranks cold predicted cost,
    // so live Horde rows with a numeric eta cannot jump ahead of
    // AbliteratedAI/GrexLabs/OVH and burn the first 55s step (probe 3).
    const priority = (m) => {
      const p = String(m?.provider || '').trim().toLowerCase();
      if (p === 'abliteratedai') return 0;
      if (p === 'grexlabs') return 1;
      if (p === 'vireonix') return 2;
      if (p === 'ovh') return 3;
      if (p === 'freeseek') return 4;
      if (p === 'inferway') return 5;
      if (p === 'apiaifree') return 6;
      if (p === 'horde' || m?.auth === 'horde') return 7;
      return null;
    };
    const pa = priority(a); const pb = priority(b);
    if (pa !== null && pb !== null && pa !== pb) return pa - pb;
    // Predicted cost (queue eta + latency) picks first; swarm
    // score is a bounded tiebreak inside a 15s cost band. Warm
    // eta-600 must never outrank cold eta-0 on health score.
    if (ca.c !== null && cb.c !== null && Math.abs(ca.c - cb.c) > 15_000) return ca.c - cb.c;
    if (ca.swarmScore !== null && cb.swarmScore !== null && ca.swarmScore !== cb.swarmScore) {
      return cb.swarmScore - ca.swarmScore;
    }
    if (ca.c !== null && cb.c !== null && ca.c !== cb.c) return ca.c - cb.c;
    if ((ca.c === null) !== (cb.c === null)) return ca.c === null ? 1 : -1;
    return ca.i - cb.i;
  });
  // Slow-demoted Inferway sits behind the first idle Horde even
  // when swarm score / cost band would keep it leading (audit 461).
  // A fast-route preference plan is already ordered by fastest healthy
  // fit, so keep that order intact.
  const ordered = preserveOrder ? eligible : demoteSlowInferway(eligible, health, { taskKind, tracker });
  eligible.length = 0;
  eligible.push(...ordered);
  if (!eligible.length) {
    // All routes busy: still race the best two by eta rather than
    // emptying the pool into a sequential queue lottery. Only
    // queue-too-long skips promote; parked/dead/guest never do.
    const promotable = skipped.filter((x) => /queue too long/.test(x.reason)
        && (num(x.model.eta) ?? Infinity) <= ETA_PROMOTE_MAX_SECONDS && (num(x.model.queued) ?? 0) <= ETA_MAX_QUEUED)
      .sort((a, b) => (num(a.model.eta) ?? Infinity) - (num(b.model.eta) ?? Infinity))
      .slice(0, 2);
    for (const x of promotable) {
      eligible.push(x.model);
      skipped.splice(skipped.indexOf(x), 1);
    }
  }
  return { eligible, skipped };
}

/* ---------------- 2. sticky fast route ---------------- */

/**
 * Per-task-kind sticky route from observed latency. A route sticks
 * only while fresh (TTL), proven (enough samples or a health entry
 * with attempts), and still preflight-healthy; a busy or parked
 * sticky route is dropped, never forced. Seeded from route health
 * latency EMA so a fresh process inherits what health learned.
 */
export class StickyRoutes {
  constructor({ ttlMs = 30 * 60_000, now = Date.now, file = null, scope = '' } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.file = file;
    this.scope = String(scope || '');
    this.byKind = new Map(); // scoped taskKind -> { key, latencyEmaMs, samples, at }
    this.load();
  }

  bucket(taskKind) {
    return this.scope ? `${this.scope}::${taskKind}` : String(taskKind);
  }

  /** Scope persistence per (prompt, model) so a resumed auto-continue
   *  slice starts on the route that answered this prompt before. */
  setScope(scope) {
    const next = String(scope || '');
    if (next === this.scope) return this;
    this.scope = next;
    this.byKind.clear();
    this.load();
    return this;
  }

  load() {
    if (!this.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const entries = raw?.entries && typeof raw.entries === 'object' ? raw.entries : {};
      const now = this.now();
      for (const [bucket, entry] of Object.entries(entries)) {
        if (!entry || typeof entry.key !== 'string' || !Number.isFinite(entry.at)) continue;
        if (now - entry.at > this.ttlMs) continue;
        if (this.scope && !bucket.startsWith(`${this.scope}::`)) continue;
        this.byKind.set(bucket, { key: entry.key, latencyEmaMs: Number(entry.latencyEmaMs) || 1000,
          samples: Number(entry.samples) || 1, at: entry.at });
      }
    } catch { /* corrupt/missing sticky store = cold start */ }
  }

  save() {
    if (!this.file) return;
    try {
      let entries = {};
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (raw?.entries && typeof raw.entries === 'object') entries = { ...raw.entries };
      } catch { /* start fresh */ }
      const now = this.now();
      for (const [bucket, entry] of this.byKind) entries[bucket] = { ...entry };
      for (const [bucket, entry] of Object.entries(entries)) {
        if (!entry || now - Number(entry.at || 0) > this.ttlMs) delete entries[bucket];
      }
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }));
      fs.renameSync(tmp, this.file);
    } catch { /* persistence must never break routing */ }
  }

  record(taskKind, model, latencyMs, { lastGood = false } = {}) {
    if (!model || isGuest(model) || !Number.isFinite(latencyMs)) return;
    const bucket = this.bucket(taskKind);
    const prev = this.byKind.get(bucket);
    const key = routeKeyOf(model);
    if (prev && prev.key === key) {
      prev.latencyEmaMs = Math.round(prev.latencyEmaMs * 0.7 + latencyMs * 0.3);
      prev.samples += 1;
      prev.at = this.now();
    } else if (lastGood || !prev || latencyMs < prev.latencyEmaMs || this.now() - prev.at > this.ttlMs) {
      // A route that just answered stays warm even when it was slow: the
      // fast routes are parked, so the slow answerer is the last-good one.
      this.byKind.set(bucket, { key, latencyEmaMs: Math.round(latencyMs), samples: 1, at: this.now() });
    }
    this.save();
  }

  /** Sticky route key for a task kind, or null when stale/absent. */
  stickyKey(taskKind) {
    const s = this.byKind.get(this.bucket(taskKind));
    if (!s || this.now() - s.at > this.ttlMs) return null;
    return s.key;
  }

  /**
   * Plan with the sticky route first. Falls back to route-health
   * latency (lowest EMA among proven, non-busy routes) when no
   * sticky record exists yet. Never promotes venice-guest, a pin
   * is the caller's business (do not call this under a pin).
   */
  reorder(plan, taskKind = 'general', { health = null, tracker = null } = {}) {
    const list = [...(plan ?? [])];
    if (list.length < 2) return list;
    let key = this.stickyKey(taskKind);
    if (!key && health?.entry) {
      let best = null;
      for (const m of list) {
        if (preflightSkipReason(m, { tracker })) continue;
        const e = health.entry(routeKeyOf(m), taskKind);
        if (!e || (e.attempts ?? 0) < 2 || !Number.isFinite(e.latencyEmaMs)) continue;
        if (Number.isFinite(e.score) && e.score < 0.5) continue;
        if (!best || e.latencyEmaMs < best.latencyEmaMs) best = { key: routeKeyOf(m), latencyEmaMs: e.latencyEmaMs };
      }
      key = best?.key ?? null;
    }
    if (!key) return list;
    const idx = list.findIndex((m) => routeKeyOf(m) === key);
    if (idx <= 0) return list;
    if (preflightSkipReason(list[idx], { tracker })) return list; // busy sticky never forced
    const [sticky] = list.splice(idx, 1);
    list.unshift(sticky);
    return list;
  }
}

/* ---------------- 3. identical-prompt cache ---------------- */

export function promptCacheKey({ messages = [], taskKind = 'general', routeClass = '', workspaceStamp = '' } = {}) {
  const body = JSON.stringify({ messages, taskKind, routeClass, workspaceStamp });
  return createHash('sha256').update(body).digest('hex');
}

export class PromptResultCache {
  constructor({ ttlMs = 5 * 60_000, max = 64, now = Date.now, cacheToolCalls = false } = {}) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.now = now;
    this.cacheToolCalls = cacheToolCalls;
    this.map = new Map();
    this.workspaceStamp = null;
    this.hits = 0;
    this.misses = 0;
  }

  /** Any workspace change invalidates everything recorded against it. */
  setWorkspaceStamp(stamp) {
    if (this.workspaceStamp !== null && stamp !== this.workspaceStamp) this.map.clear();
    this.workspaceStamp = stamp;
  }

  get(key) {
    const e = this.map.get(key);
    if (!e) { this.misses += 1; return null; }
    if (this.now() - e.at > this.ttlMs) { this.map.delete(key); this.misses += 1; return null; }
    this.hits += 1;
    return structuredClone(e.reply);
  }

  set(key, reply) {
    if (!reply || typeof reply !== 'object') return false;
    const calls = Array.isArray(reply.toolCalls) ? reply.toolCalls : [];
    if (calls.length && !this.cacheToolCalls) return false;
    if (!calls.length && !String(reply.text ?? '').trim()) return false;
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(key, { reply: structuredClone(reply), at: this.now() });
    return true;
  }

  invalidate() { this.map.clear(); }
}

/* ---------------- 5. timing instrumentation ---------------- */

export class TimingLedger {
  constructor({ max = 500 } = {}) {
    this.max = max;
    this.rows = [];
  }

  record(row) {
    const r = {
      route: row.route ?? 'unknown',
      taskKind: row.taskKind ?? 'general',
      outcome: row.outcome ?? 'ok',
      queueMs: Number.isFinite(row.queueMs) ? Math.round(row.queueMs) : null,
      generationMs: Number.isFinite(row.generationMs) ? Math.round(row.generationMs) : null,
      totalMs: Number.isFinite(row.totalMs) ? Math.round(row.totalMs) : null,
      raced: row.raced === true,
      cacheHit: row.cacheHit === true,
      at: row.at ?? new Date().toISOString(),
    };
    this.rows.push(r);
    if (this.rows.length > this.max) this.rows.splice(0, this.rows.length - this.max);
    return r;
  }

  /** Bench export: plain rows, queue vs generation vs total per case. */
  exportRows() { return this.rows.map((r) => ({ ...r })); }

  summary() {
    const byRoute = {};
    for (const r of this.rows) {
      const b = byRoute[r.route] ??= { cases: 0, ok: 0, cacheHits: 0, queueMs: [], generationMs: [], totalMs: [] };
      b.cases += 1;
      if (r.outcome === 'ok') b.ok += 1;
      if (r.cacheHit) b.cacheHits += 1;
      for (const k of ['queueMs', 'generationMs', 'totalMs']) {
        if (r[k] !== null) b[k].push(r[k]);
      }
    }
    const stat = (xs) => (xs.length ? {
      n: xs.length,
      avg: Math.round(xs.reduce((a, b) => a + b, 0) / xs.length),
      p50: [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)],
      max: Math.max(...xs),
    } : null);
    for (const b of Object.values(byRoute)) {
      b.queue = stat(b.queueMs); b.generation = stat(b.generationMs); b.total = stat(b.totalMs);
      delete b.queueMs; delete b.generationMs; delete b.totalMs;
    }
    return byRoute;
  }
}

/* ---------------- 4. bounded speculative race ---------------- */

/** Process-wide race gate: one race at a time unless raised. */
export class RaceBudget {
  constructor({ maxRaces = 1 } = {}) {
    this.maxRaces = Math.max(1, maxRaces);
    this.active = 0;
  }
  acquire() {
    if (this.active >= this.maxRaces) return false;
    this.active += 1;
    return true;
  }
  release() { this.active = Math.max(0, this.active - 1); }
}
export const sharedRaceBudget = new RaceBudget();

/**
 * 429 park for racing, on the shared RateLimiter machinery:
 * Retry-After is a floor, repeats grow, expiry rechecks honestly.
 * Keyed per provider (Horde's anonymous limit is per egress/IP,
 * so every Horde rung shares the park — racing a sibling model
 * would hit the same limit).
 */
export class RaceLimiter {
  constructor({ limiter = null, now = Date.now } = {}) {
    this.now = now;
    this.limiter = limiter ?? new RateLimiter({ now });
  }
  key(provider) { return `race:${provider}`; }
  remainingMs(provider) { return this.limiter.remainingMs(this.key(provider)); }
  allowed(provider) { return this.remainingMs(provider) <= 0; }
  note429(provider, err = null) {
    const hinted = Math.max(
      Number(err?.retryAfterMs) || 0,
      retryAfterHeaderMs(err?.headers, this.now()),
    );
    return this.limiter.noteLimited(this.key(provider), {
      floorMs: Math.max(RACE_429_PARK_MS, hinted),
    });
  }
}
export const sharedRaceLimiter = new RaceLimiter();

export function isRateLimitError(err) {
  const status = Number(err?.status ?? err?.statusCode);
  return status === 429 || err?.rateLimited === true
    || /\b429\b|rate.?limit|too many requests/i.test(String(err?.message ?? err ?? ''));
}

/**
 * Cancel a submitted Horde job server-side: DELETE the same status
 * path the poll loop GETs. Best-effort and bounded; a failed cancel
 * leaves the job to expire in queue, it never blocks the winner.
 */
export async function cancelHordeJob({ jobId, apiKey = '0000000000', fetchFn = globalThis.fetch, baseUrl = 'https://aihorde.net/api/v2/generate/text', clientAgent = null, timeoutMs = 3_000 } = {}) {
  if (!jobId || typeof fetchFn !== 'function') return { cancelled: false, reason: 'no job id or fetch' };
  try {
    // Bounded fetch: race wait was capped but the socket hung on,
    // holding phone radio/process. AbortSignal.timeout when avail.
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(Math.max(100, timeoutMs)) : undefined;
    const res = await fetchFn(`${baseUrl}/status/${encodeURIComponent(jobId)}`, {
      method: 'DELETE', signal,
      headers: { apikey: apiKey, ...(clientAgent ? { 'Client-Agent': clientAgent } : {}) },
    });
    return { cancelled: res?.ok !== false && (res?.status ?? 200) < 400, status: res?.status ?? null };
  } catch (err) {
    return { cancelled: false, reason: String(err?.message ?? err) };
  }
}

export class RaceError extends Error {
  constructor(message, attempts = []) {
    super(message);
    this.name = 'RaceError';
    this.attempts = attempts;
  }
}

const defaultValidate = (reply) => Boolean(
  reply && (String(reply.text ?? '').trim() || (Array.isArray(reply.toolCalls) && reply.toolCalls.length)),
);

/**
 * Race one step across distinct healthy routes.
 *
 * submit(route, { signal, onJobId, onStatus }) -> reply, or
 * { reply, jobId?, queueMs?, generationMs? }. onStatus receives
 * provider-status facts ({ status:'processing'|'queued', ... });
 * the first processing sighting splits queue from generation.
 * cancel(route, jobId) -> optional server-side cancel for losers.
 * validate(reply, route) -> first VALID reply wins; an invalid
 * reply is a loser, not a stop, while siblings still run.
 *
 * Never races: venice-guest, an exact pin (opts.pinned), duplicate
 * routes, or while the provider's 429 race-park runs — those all
 * degrade to a single submit on the best route. Returns
 * { model, reply, attempts, raced, timing, cacheHit }.
 */
export async function raceRoutes({
  routes = [],
  submit,
  validate = defaultValidate,
  cancel = null,
  maxConcurrent = RACE_DEFAULT_CONCURRENT,
  hedgeDelayMs = 0,
  hedgeDelayFor = null,
  hedgeHealth = null,
  pinned = false,
  limiter = sharedRaceLimiter,
  budget = sharedRaceBudget,
  cache = null,
  cacheKey = null,
  timing = null,
  taskKind = 'general',
  sticky = null,
  now = Date.now,
  sleep = (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener?.('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  }),
  cancelTimeoutMs = 3_000,
  timeoutMs = null,
  maxProcessingExtensions = 4,
  onEvent = null,
  signal = null,
} = {}) {
  if (typeof submit !== 'function') throw new TypeError('raceRoutes: submit is required');
  const emit = (e) => { try { onEvent?.(e); } catch { /* narration never breaks the race */ } };
  const startedAt = now();

  if (cache && cacheKey) {
    const hit = cache.get(cacheKey);
    if (hit) {
      const row = timing?.record({
        route: 'cache', taskKind, outcome: 'ok', queueMs: 0, generationMs: 0,
        totalMs: now() - startedAt, cacheHit: true,
      });
      emit({ type: 'race-cache-hit', taskKind });
      return { model: null, reply: hit, attempts: [], raced: false, cacheHit: true, timing: row ?? null };
    }
  }

  // Distinct, raceable routes only. venice-guest is removed from
  // the race set entirely (the sequential walk still owns it as
  // last resort); it is never a speculative submit.
  const seen = new Set();
  const candidates = [];
  for (const m of routes) {
    const key = routeKeyOf(m);
    if (isGuest(m) || seen.has(key)) continue;
    seen.add(key);
    candidates.push(m);
  }
  if (!candidates.length) throw new RaceError('raceRoutes: no raceable routes', []);

  const cap = Math.max(1, Math.min(RACE_MAX_CONCURRENT, Math.floor(maxConcurrent) || 1));
  // Racer selection (audit 452): the hedge should be a different
  // provider than a direct lead when one is available — the two
  // Inferway ids are the same backend, so Inferway+alias is one
  // route submitted twice, not a hedge. Horde+Horde stays allowed
  // (distinct volunteer workers). Remaining slots fill in order.
  // AbliteratedAI's two models share one small trial bucket. Never race two
  // models from that provider against each other: one attempt at a time.
  const singleFlightProvider = (m) => ['abliteratedai'].includes(String(m?.provider ?? '').trim().toLowerCase());
  const providerBlockedInRace = (m, picked) => singleFlightProvider(m)
    && picked.some((c) => singleFlightProvider(c) && String(c.provider).toLowerCase() === String(m.provider).toLowerCase());
  const chosen = [candidates[0]];
  if (cap > 1 && candidates.length > 1) {
    const lead = candidates[0];
    // Distinct BACKEND, not just distinct id/provider spelling:
    // the Inferway alias is the lead's own backend (audit 456).
    const hedge = candidates.slice(1).find((m) => !providerBlockedInRace(m, chosen)
      && backendKeyOf(m) && backendKeyOf(m) !== backendKeyOf(lead)) // audit 484: unknown (null) backend is not proven distinct
      ?? candidates.slice(1).find((m) => !providerBlockedInRace(m, chosen));
    if (hedge) chosen.push(hedge);
    for (const m of candidates) {
      if (chosen.length >= cap) break;
      if (!chosen.includes(m) && !providerBlockedInRace(m, chosen)
        && !chosen.some((c) => backendKeyOf(c) === backendKeyOf(m))) chosen.push(m);
    }
    for (const m of candidates) {
      if (chosen.length >= cap) break;
      if (!chosen.includes(m) && !providerBlockedInRace(m, chosen)) chosen.push(m);
    }
  }
  // 429 park check covers only the chosen racers: a parked third
  // candidate that would never submit must not kill a clean pair.
  // A parked racer still means no race (single submit, as before).
  const parkMs = limiter ? Math.max(...chosen.map((m) => limiter.remainingMs(m.provider))) : 0;
  const mayRace = !pinned && cap > 1 && distinctBackendCount(candidates) > 1 && parkMs <= 0;
  const racers = mayRace ? chosen : candidates.slice(0, 1);
  if (!mayRace) {
    emit({
      type: 'race-single',
      reason: pinned ? 'exact pin is never raced'
        : parkMs > 0 ? `429 race-park running (${Math.ceil(parkMs / 1000)}s left)`
        : candidates.length < 2 ? 'only one healthy route' : 'race cap 1',
      route: routeKeyOf(racers[0]),
    });
  }

  let budgetHeld = false;
  if (racers.length > 1 && budget) {
    budgetHeld = budget.acquire();
    if (!budgetHeld) {
      // Another race is already spending the duplicate-submit
      // budget; this step goes single rather than stacking load.
      racers.length = 1;
      emit({ type: 'race-single', reason: 'race budget busy', route: routeKeyOf(racers[0]) });
    }
  }

  const attempts = [];
  const states = racers.map((model) => ({
    model, key: routeKeyOf(model), ctl: new AbortController(),
    jobId: null, jobIds: [], submittedAt: null, processingAt: null, lastProcessingAt: null,
    processingExtensions: 0, settled: false, firstProgressAt: null, lastProgressAt: null, waiters: [],
  }));
  const noteJobId = (state, id) => {
    if (!id) return;
    state.jobId = id;
    if (!state.jobIds.includes(id)) state.jobIds.push(id);
  };
  const forwardAbort = () => { for (const s of states) s.ctl.abort(signal?.reason); };
  if (signal) {
    if (signal.aborted) forwardAbort();
    else signal.addEventListener('abort', forwardAbort, { once: true });
  }

  const hedgeMode = typeof hedgeDelayFor === 'function' || typeof hedgeDelayMs === 'function' || Number(hedgeDelayMs) > 0;
  // Race budget split: timeoutMs is the TOTAL race wall budget, not
  // a fresh budget per racer. A hedge launched at +10s gets the
  // remaining budget, and processing extensions draw from one
  // shared pool instead of multiplying per racer.
  let raceDeadlineAt = timeoutMs > 0 ? startedAt + timeoutMs : null;
  let extensionsUsed = 0;
  let winner = null;
  let rateLimited = null;
  let launched = 0;
  let settledCount = 0;
  let wake;
  const notify = (state = null) => {
    const w = wake; wake = null; w?.();
    const list = state ? state.waiters : states.flatMap((s) => s.waiters);
    const callbacks = list.splice(0);
    for (const fn of callbacks) { try { fn(); } catch { /* waiting only */ } }
  };
  const changed = () => notify(null);
  const markFirstProgress = (state, kind = 'token') => {
    if (!state.firstProgressAt) state.firstProgressAt = now();
    state.lastProgressAt = now();
    // Real token/tool progress is the only thing that suppresses a hedge;
    // queue/processing status does not count as a first token.
    if (kind === 'token' || kind === 'tool' || kind === 'deliverable') notify(state);
  };
  const waitForProgressOrWake = (state) => new Promise((resolve) => {
    let done = false;
    const fin = () => { if (done) return; done = true; resolve(); };
    state.waiters.push(fin);
  });
  // Sleep that loses its race is cancelled, not left as a live timer
  // holding the process (an 8s hedge wait used to linger 8s after a
  // fast lead answer won the wake race).
  const sleepRace = async (ms, others = []) => {
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    if (signal?.aborted) ctl.abort();
    else signal?.addEventListener?.('abort', onAbort, { once: true });
    try { return await Promise.race([sleep(ms, ctl.signal), ...others]); }
    finally { ctl.abort(); signal?.removeEventListener?.('abort', onAbort); }
  };

  const launch = (state) => {
    launched += 1;
    state.submittedAt = now();
    emit({ type: 'race-submit', route: state.key, taskKind });
    (async () => {
      try {
        const submitPromise = submit(state.model, {
          signal: state.ctl.signal,
          onJobId: (id) => {
            noteJobId(state, id);
            // Job id learned after the race was already lost (the
            // submit was still in flight at the win): cancel now,
            // or the loser sits in the volunteer queue to expiry.
            if (state.lost && winner && cancel) {
              Promise.resolve(cancel(state.model, id)).catch(() => {});
              emit({ type: 'race-cancel', route: state.key, jobId: id, late: true });
            }
          },
          onFirstToken: (kind = 'token') => markFirstProgress(state, kind),
          onProgress: (kind = 'token') => markFirstProgress(state, kind),
          onStatus: (info) => {
            if (info?.jobId) noteJobId(state, info.jobId);
            if (info?.processing === true || info?.status === 'processing') {
              if (state.processingAt === null) state.processingAt = now();
              state.lastProcessingAt = now();
            }
            try { hedgeHealth?.noteProcessing?.(state.model, info?.processing === true || info?.status === 'processing'); } catch { /* health only */ }
            if (info?.firstToken || info?.token || info?.tool || info?.firstTokenAt) markFirstProgress(state, 'token');
          },
        });
        // Per-racer deadline: a submit that ignores its abort signal
        // must not hold the step hostage. A route that reports processing
        // is still generating (Horde buffers its answer): give it bounded
        // repeated extensions instead of cutting off a live worker. Once
        // reports stop or the extension budget is spent, timeout as before.
        let timer = null;
        const maxExt = Math.max(0, Math.floor(Number(maxProcessingExtensions)) || 0);
        const extensionMs = Math.min(timeoutMs, 60_000);
        const freshMs = Math.max(5_000, Math.min(35_000, extensionMs));
        const out = timeoutMs > 0
          ? await Promise.race([
            submitPromise,
            new Promise((_, reject) => {
              const arm = () => {
                const delay = Math.max(0, raceDeadlineAt - now());
                timer = setTimeout(() => {
                  if (state.lost || state.settled || winner) return;
                  // Another racer extended the shared deadline.
                  if (raceDeadlineAt > now()) { arm(); return; }
                  const processingFresh = state.processingAt !== null && state.lastProcessingAt !== null &&
                    (now() - state.lastProcessingAt) <= freshMs;
                  if (processingFresh && extensionsUsed < maxExt) {
                    extensionsUsed += 1;
                    state.processingExtensions += 1;
                    raceDeadlineAt = now() + extensionMs;
                    emit({ type: 'race-processing-extend', route: state.key, extensions: extensionsUsed, extensionMs });
                    arm();
                    return;
                  }
                  state.timedOut = true;
                  state.lost = true;
                  state.ctl.abort(new Error('race route timeout'));
                  // Preserve, do not DELETE: if no racer wins, this job
                  // is still queued server-side and failover resumes
                  // polling it. Winner path cancels timed-out losers.
                  const err = new Error(`race route ${state.key} timed out after ${timeoutMs}ms in queue/generation`);
                  err.queueTimeout = true;
                  if (state.jobId) err.hordeJobId = state.jobId;
                  if (state.jobIds.length) err.hordeJobIds = [...state.jobIds];
                  reject(err);
                }, delay);
              };
              arm();
            }),
          ]).finally(() => clearTimeout(timer))
          : await submitPromise;
        const reply = out && typeof out === 'object' && 'reply' in out ? out.reply : out;
        if (out?.jobId) noteJobId(state, out.jobId);
        const totalMs = now() - state.submittedAt;
        const queueMs = Number.isFinite(out?.queueMs) ? out.queueMs
          : state.processingAt !== null ? state.processingAt - state.submittedAt : null;
        const generationMs = Number.isFinite(out?.generationMs) ? out.generationMs
          : queueMs !== null ? Math.max(0, totalMs - queueMs) : null;
        const valid = !state.ctl.signal.aborted && validate(reply, state.model);
        const attempt = {
          route: state.key, provider: state.model.provider, modelId: state.model.id,
          auth: state.model.auth ?? null,
          // Audit 476: exact served Horde worker rides the attempt
          // so health/exact verdicts credit who answered.
          // Audit 480: bare model/meta.model/empty identities
          // conflict on the race attempt too (reply:true), and a
          // conflict with no surviving values still stamps.
          ...(() => {
            const ids = collectServedIdentities(reply || {}, { reply: true });
            return {
              ...(typeof reply?.hordeWorker === 'string' && reply.hordeWorker.trim()
                ? { hordeWorker: reply.hordeWorker.trim() } : {}),
              ...(ids.values.length ? { servedModel: ids.values[0] } : {}),
              ...(ids.values.length > 1 ? { servedModels: ids.values } : {}),
              ...(ids.conflict ? { servedConflict: true, servedMismatch: true } : {}),
            };
          })(),
          ok: valid, latencyMs: totalMs, queueMs, generationMs,
          ...(state.jobId ? { hordeJobId: state.jobId, hordeJobIds: [...state.jobIds] } : {}),
          ...(valid ? {} : { error: state.ctl.signal.aborted ? 'cancelled: sibling won' : 'invalid reply' }),
        };
        attempts.push(attempt);
        timing?.record({
          route: state.key, taskKind, outcome: valid ? 'ok' : 'invalid',
          queueMs, generationMs, totalMs, raced: racers.length > 1,
        });
        if (valid && !winner) winner = { state, reply, attempt };
      } catch (err) {
        const totalMs = now() - state.submittedAt;
        const queueMs = state.processingAt !== null ? state.processingAt - state.submittedAt : null;
        const cancelled = state.ctl.signal.aborted && winner;
        if (err?.hordeJobId) noteJobId(state, err.hordeJobId);
        for (const id of err?.hordeJobIds || []) noteJobId(state, id);
        attempts.push({
          route: state.key, provider: state.model.provider, modelId: state.model.id,
          auth: state.model.auth ?? null,
          ...(() => {
            const ids = collectServedIdentities(err || {});
            return {
              ...(typeof err?.hordeWorker === 'string' && err.hordeWorker.trim()
                ? { hordeWorker: err.hordeWorker.trim() } : {}),
              ...(ids.values.length ? { servedModel: ids.values[0] } : {}),
              ...(ids.values.length > 1 ? { servedModels: ids.values } : {}),
              ...(ids.conflict ? { servedConflict: true } : {}),
              // Audit 482: string servedMismatch stamps too.
              ...((err?.servedMismatch !== false && err?.servedMismatch !== undefined)
                || ids.conflict ? { servedMismatch: true } : {}),
            };
          })(),
          ok: false, latencyMs: totalMs, queueMs,
          generationMs: queueMs !== null ? Math.max(0, totalMs - queueMs) : null,
          error: cancelled ? 'cancelled: sibling won' : String(err?.message ?? err),
          ...(Number(err?.status) ? { status: Number(err.status) } : {}),
          ...(state.jobId ? { hordeJobId: state.jobId, hordeJobIds: [...state.jobIds] } : {}),
        });
        if (err?.queueTimeout || err?.hordeJobId) state.queueTimedOut = true;
        timing?.record({
          route: state.key, taskKind,
          outcome: cancelled ? 'cancelled' : isRateLimitError(err) ? 'rate-limited' : 'error',
          queueMs, generationMs: queueMs !== null ? Math.max(0, totalMs - queueMs) : null,
          totalMs, raced: racers.length > 1,
        });
        if (isRateLimitError(err) && !cancelled) {
          // Hard stop on racing this provider for the window: park
          // it, launch nothing new. Jobs already in flight finish
          // (cancelling a possibly-winning job helps nobody); the
          // park governs every later step until it expires.
          rateLimited = { provider: state.model.provider, err };
          limiter?.note429(state.model.provider, err);
          emit({ type: 'race-rate-limited', route: state.key, parkMs: limiter?.remainingMs(state.model.provider) ?? null });
        }
      } finally {
        state.settled = true;
        settledCount += 1;
        changed();
      }
    })();
  };

  try {
    launch(states[0]);
    while (!winner) {
      const mayLaunchMore = launched < states.length && !rateLimited && !signal?.aborted;
      if (mayLaunchMore) {
        const lead = states[0];
        if (launched === 1) {
          if (lead.firstProgressAt !== null && !lead.settled) {
            // First token suppresses hedge only while progress keeps
            // coming: token-then-stall must hedge, not hold the step
            // to the full deadline with the hedge getting zero budget.
            const stallMs = Math.max(200, Math.min(30_000, (Number(hedgeDelayMs) || 10_000) * 4));
            await sleepRace(stallMs, [
              new Promise((r) => { wake = r; }),
              waitForProgressOrWake(lead),
            ]);
            if (lead.settled && !winner) { launch(states[launched]); continue; }
            if (!winner && lead.lastProgressAt && now() - lead.lastProgressAt >= stallMs) {
              if (raceDeadlineAt) raceDeadlineAt = Math.max(raceDeadlineAt, now() + Math.min(timeoutMs || 60_000, 60_000));
              emit({ type: 'race-stall-hedge', route: lead.key, stallMs });
              launch(states[launched]);
            }
            continue;
          }
          const delay = typeof hedgeDelayFor === 'function'
            ? Math.max(0, Number(hedgeDelayFor(lead.model, lead)) || 0)
            : typeof hedgeDelayMs === 'function'
              ? Math.max(0, Number(hedgeDelayMs(lead.model, lead)) || 0)
              : Math.max(0, Number(hedgeDelayMs) || 0);
          if (delay <= 0 && !lead.settled) {
            launch(states[launched]);
            continue;
          }
          if (delay > 0 && lead.firstProgressAt === null && !lead.settled) {
            // Hedge: the lead gets its learned window to produce a first
            // token or tool call. If none arrives, start one second route
            // while the lead keeps running and reporting progress; never
            // cancel the lead just because it is busy.
            emit({ type: 'race-hedge-wait', route: lead.key, hedgeMs: delay });
            await sleepRace(delay, [
              new Promise((r) => { wake = r; }),
              waitForProgressOrWake(lead),
            ]);
            if (winner || rateLimited || signal?.aborted) continue;
            if (lead.firstProgressAt !== null && !lead.settled) {
              const stallMs = Math.max(200, Math.min(30_000, delay * 4));
              await sleepRace(stallMs, [
                new Promise((r) => { wake = r; }),
                waitForProgressOrWake(lead),
              ]);
              if (lead.settled && !winner) { launch(states[launched]); continue; }
              if (!winner && lead.lastProgressAt && now() - lead.lastProgressAt >= stallMs) {
                if (raceDeadlineAt) raceDeadlineAt = Math.max(raceDeadlineAt, now() + Math.min(timeoutMs || 60_000, 60_000));
                emit({ type: 'race-stall-hedge', route: lead.key, stallMs });
                launch(states[launched]);
              }
              continue;
            }
            if (!lead.settled) {
              if (hedgeHealth) {
                try { hedgeHealth.recordHedge(lead.model, delay, 'launched'); } catch { /* bookkeeping only */ }
              }
              emit({ type: 'race-hedge', route: lead.key, hedgeMs: delay });
              launch(states[launched]);
              continue;
            }
          }
          if (lead.settled && !winner) { launch(states[launched]); continue; }
        } else {
          // Without a hedge window, race every route up to the cap at
          // once. In hedge mode, wait until a racer settles before
          // launching further routes.
          if (!hedgeMode || launched - settledCount < cap) { launch(states[launched]); continue; }
          await new Promise((r) => { wake = r; });
          continue;
        }
      }
      if (settledCount >= launched && (launched >= states.length || rateLimited)) break;
      await new Promise((r) => { wake = r; });
    }
  } finally {
    if (budgetHeld) budget.release();
    if (signal) signal.removeEventListener?.('abort', forwardAbort);
  }

  if (!winner) {
    const err = new RaceError(
      rateLimited
        ? `race stopped: ${rateLimited.provider} rate-limited (429); racing parked for the window`
        : 'race: no route returned a valid reply',
      attempts,
    );
    err.rateLimited = Boolean(rateLimited);
    // Preserved from racer states, not attempt snapshots: every job
    // id any racer submitted survives for resume, deduped.
    const seenJobs = new Set();
    // Only still-queued jobs preserve: a settled refusal/unusable/
    // faulted generation is finished server-side; preserving it
    // reseeds a dead job and replays its stale reply.
    err.preservedJobs = states.filter((s) => !s.settled || s.queueTimedOut || s.timedOut).flatMap((s) => s.jobIds
      .filter((jobId) => !seenJobs.has(jobId) && seenJobs.add(jobId))
      .map((jobId) => ({ jobId, provider: s.model.provider, modelId: s.model.id, status: 'preserved' })));
    throw err;
  }

  // Cancel losers: abort locally at once, DELETE server-side when
  // a job id is known. Bounded wait so a hung cancel cannot eat
  // the latency the race just saved.
  // Settled queue-timeout loser still has a live server job: cancel
  // it too (was only race-timer timedOut, agent queue-timeout with
  // hordeJobId settled and leaked into the volunteer queue).
  const losers = states.filter((s) => s !== winner.state
    && (!s.settled || ((s.timedOut || s.queueTimedOut) && s.jobId)));
  for (const s of losers) { s.lost = true; s.ctl.abort(new Error('race lost: sibling answered first')); }
  // One submit can create several jobs (worker switch/retry): cancel
  // every loser id and winner's superseded ids, never winning id.
  const cancelTargets = [
    ...losers.flatMap((s) => s.jobIds.map((jobId) => ({ s, jobId }))),
    ...winner.state.jobIds.filter((id) => id !== winner.state.jobId)
      .map((jobId) => ({ s: winner.state, jobId })),
  ];
  if (cancelTargets.length && cancel) {
    const cancels = cancelTargets.map(async ({ s, jobId }) => {
        try {
          const res = await cancel(s.model, jobId);
          emit({ type: 'race-cancel', route: s.key, jobId, cancelled: res?.cancelled !== false });
        } catch { emit({ type: 'race-cancel', route: s.key, jobId, cancelled: false }); }
      });
    if (cancels.length) {
      await sleepRace(cancelTimeoutMs, [Promise.allSettled(cancels)]);
    }
  }
  // Loser attempts that settle after the win still land in the
  // ledger via their own handlers; the winner never waits on them.

  if (cache && cacheKey) cache.set(cacheKey, winner.reply);
  sticky?.record(taskKind, winner.state.model, winner.attempt.latencyMs);
  if (hedgeHealth && racers.length > 1) {
    try {
      const lead = states[0];
      const delay = typeof hedgeDelayFor === 'function'
        ? Math.max(0, Number(hedgeDelayFor(lead.model, lead)) || 0) : Math.max(0, Number(hedgeDelayMs) || 0);
      hedgeHealth.recordHedge(lead.model, delay, winner.state === lead ? 'primary-answered' : 'hedge-won');
    } catch { /* bookkeeping only */ }
  }
  emit({ type: 'race-winner', route: winner.state.key, latencyMs: winner.attempt.latencyMs, raced: racers.length > 1 });
  return {
    model: winner.state.model,
    reply: winner.reply,
    attempts,
    raced: racers.length > 1,
    cacheHit: false,
    timing: {
      route: winner.state.key, taskKind,
      queueMs: winner.attempt.queueMs, generationMs: winner.attempt.generationMs,
      totalMs: winner.attempt.latencyMs,
    },
  };
}
