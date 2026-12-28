/**
 * Honest daily keyless capacity for DeepSeek V4.1 Flash and GLM 5.3 Flash.
 *
 * One source's allowance is never split across both models:
 *   - AbliteratedAI (20/day) and GrexLabs (100/day) are shared across their
 *     two model ids, so this table assigns each shared allowance ONCE, to
 *     GLM 5.3 Flash. DeepSeek does not count them.
 *   - freeseek deepseek-flash: 30 requests/day dedicated to DeepSeek.
 *   - OVH DeepSeek-V4.1-Flash-1017: 2 requests/minute per IP, no advertised
 *     daily cap (up to 2,880/day by rate), dedicated to DeepSeek.
 *   - Vireonix vireonix/auto: hourly token limits, no daily request cap, and
 *     auto selects; the owner brief says the pool includes GLM, while the
 *     live /v1/models description says MiniMax M3.1 Flash/M3 fallback and
 *     local models. It is listed as an uncertain GLM-pool source and is NOT
 *     added to confirmed GLM capacity.
 *   - AI Horde GLM Steam: no fixed daily cap, one volunteer worker and a long
 *     anonymous queue. Listed, not added to confirmed capacity.
 *
 * Only confirmed per-model allowances are summed. The target is 200 real
 * requests per day per model; a shortfall is printed plainly.
 */
import fsSync from 'node:fs';
import { noSignupStateFile, noSignupCapsSnapshot, utcDayForCapacity } from './no-signup-routes.mjs';

export const DAILY_TARGET = 200;

export const CAPACITY_SOURCES = Object.freeze([
  Object.freeze({
    key: 'abliteratedai',
    label: 'AbliteratedAI public trial',
    modelFamily: 'glm',
    provider: 'abliteratedai',
    modelIds: ['glm-5.3-flash-abliterated', 'deepseek-v4.1-flash-abliterated'],
    allocatedModelIds: ['glm-5.3-flash-abliterated'],
    realLimit: '20 requests/UTC day per IP, shared across both uncensored ids (assigned to GLM; never split)',
    capacityPerDay: 20,
    confirmed: true,
    shared: true,
    note: 'owner Playground check enables the trial; resets 00:00 UTC',
  }),
  Object.freeze({
    key: 'grexlabs',
    label: 'GrexLabs free (GLM/DeepSeek)',
    modelFamily: 'glm',
    provider: 'grexlabs',
    modelIds: ['zhipu/glm-5.3:free', 'deepseek/deepseek-v4:free', 'auto:free'],
    allocatedModelIds: ['zhipu/glm-5.3:free'],
    realLimit: '100 requests/UTC day per IP, 60/min, shared across the free ids (assigned to GLM; never split)',
    capacityPerDay: 100,
    confirmed: true,
    shared: true,
    note: 'phone IP only; cloud VM gets Cloudflare 403 and is skipped by the reachability probe',
  }),
  Object.freeze({
    key: 'vireonix',
    label: 'Vireonix vireonix/auto (auto router)',
    modelFamily: 'glm',
    provider: 'vireonix',
    modelIds: ['auto'],
    allocatedModelIds: ['auto'],
    realLimit: '20,000,000 input / 200,000 output tokens per hour per IP; no daily request cap advertised; auto selects',
    capacityPerDay: null,
    confirmed: false,
    shared: false,
    note: 'owner brief: pool includes GLM; live /v1/models says MiniMax M3.1 Flash + M3 fallback and local models. Not guaranteed GLM, not counted',
  }),
  Object.freeze({
    key: 'horde',
    label: 'AI Horde GLM Steam 320B',
    modelFamily: 'glm',
    provider: 'horde',
    modelIds: ['GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', 'any'],
    allocatedModelIds: ['GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3'],
    realLimit: 'no fixed daily cap advertised; anonymous low-priority queue; GLM Steam 1 worker, 4,058 queued / eta 201s at live probe',
    capacityPerDay: null,
    confirmed: false,
    shared: false,
    note: 'long queue; not counted toward 200/day',
  }),
  Object.freeze({
    key: 'freeseek',
    label: 'freeseek deepseek-flash',
    modelFamily: 'deepseek',
    provider: 'freeseek',
    modelIds: ['deepseek-flash'],
    allocatedModelIds: ['deepseek-flash'],
    realLimit: '30 requests, 60,000 input tokens and 20,000 output tokens per UTC day per enrolment (PoW token)',
    capacityPerDay: 30,
    confirmed: true,
    shared: false,
    note: 'one enrolment per install, token valid 7 days; shared pool live probe returned HTTP 402 free_tier_exhausted (parked briefly)',
  }),
  Object.freeze({
    key: 'ovh',
    label: 'OVH AI Endpoints DeepSeek',
    modelFamily: 'deepseek',
    provider: 'ovh',
    modelIds: ['DeepSeek-V4.1-Flash-1017'],
    allocatedModelIds: ['DeepSeek-V4.1-Flash-1017'],
    realLimit: '2 requests/minute per IP per model, no auth header; no daily cap advertised (up to 2,880/day by rate)',
    capacityPerDay: 2_880,
    confirmed: true,
    shared: false,
    rateDerived: true,
    note: 'fallback only; live VM probe returned HTTP 429 rate limit, so 2,880/day is a rate ceiling, not a live-answered count',
  }),
]);

function emptyStats() {
  return { used: 0, tokens: 0, vireonixUsed: 0, unconfirmedUsed: 0, sharedPoolUsed: 0 };
}

function addRouteModelUsage(stats, source, route, models) {
  const keys = Object.keys(models || {});
  if (!keys.length) {
    // Legacy state with no per-model counters: only attribute single-model
    // dedicated routes; shared routes stay visibly unattributed.
    if (!source.shared && source.confirmed && source.modelIds.length === 1) {
      stats.used += Number(route?.requests) || 0;
      stats.tokens += Number(route?.tokens) || 0;
    }
    return;
  }
  for (const id of source.modelIds) {
    const entry = models[id];
    if (!entry) continue;
    if (source.shared) stats.sharedPoolUsed += Number(entry.requests) || 0;
    if (source.allocatedModelIds.includes(id)) {
      // Only confirmed per-model allowances feed the numerator/denominator;
      // uncertain sources (vireonix/auto, Horde) stay visible as used-today
      // rows but are never counted as confirmed GLM capacity.
      if (source.confirmed) {
        stats.used += Number(entry.requests) || 0;
        stats.tokens += Number(entry.tokens) || 0;
      }
      if (!source.confirmed && source.key === 'vireonix') stats.vireonixUsed += Number(entry.requests) || 0;
      if (!source.confirmed && source.key === 'horde') stats.unconfirmedUsed += Number(entry.requests) || 0;
    }
  }
  if (source.key === 'vireonix' && !models.auto) {
    stats.vireonixUsed += Number(route?.requests) || 0;
  }
}

function readCapsStateSync(env, now) {
  try {
    const raw = JSON.parse(fsSync.readFileSync(noSignupStateFile(env), 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    const today = utcDayForCapacity(now);
    if (raw.day !== today) return { day: today, routes: {} };
    return raw;
  } catch {
    return null;
  }
}

function summarizeFromState(state, now) {
  const today = utcDayForCapacity(now);
  const routes = state && state.day === today && state.routes && typeof state.routes === 'object' ? state.routes : {};
  const models = {
    deepseek: { key: 'deepseek', label: 'DeepSeek V4.1 Flash', ...emptyStats(), sources: [] },
    glm: { key: 'glm', label: 'GLM 5.3 Flash', ...emptyStats(), sources: [] },
  };
  for (const source of CAPACITY_SOURCES) {
    const target = models[source.modelFamily];
    const route = routes[source.provider] || null;
    addRouteModelUsage(target, source, route, route?.models);
    const rowUsed = source.shared
      ? source.modelIds.reduce((n, id) => n + (Number(route?.models?.[id]?.requests) || 0), 0)
      : source.allocatedModelIds.reduce((n, id) => n + (Number(route?.models?.[id]?.requests) || 0), 0) ||
        (!source.shared && source.modelIds.length === 1 && route ? Number(route.requests) || 0 : 0);
    target.sources.push({
      ...source,
      usedToday: rowUsed,
      state: {
        requests: Number(route?.requests) || 0,
        capped: route?.capped === true,
        coolingDown: Boolean(route?.cooldownUntil && Date.parse(route.cooldownUntil) > now),
        poolEmpty: Boolean(route?.poolEmptyUntil && Date.parse(route.poolEmptyUntil) > now),
        blocked: route?.blocked === true,
        blockedReason: route?.blockedReason || (route?.blocked ? route?.reason || null : null),
        blockedUntil: route?.blockedUntil || null,
        reason: route?.blockedReason || route?.poolEmptyReason || (route?.capped ? route.cappedReason : null) || (route?.cooldownUntil && Date.parse(route.cooldownUntil) > now ? route.cooldownReason : null),
        models: route?.models || {},
      },
    });
  }
  for (const target of Object.values(models)) {
    const confirmed = target.sources.filter((s) => s.confirmed && Number.isFinite(s.capacityPerDay));
    // The headline total must equal the sum of the confirmed rows shown
    // under it. Shared pools are consumed by either shared model id, so a
    // shared row's usedToday (both ids) is what the row displays and what
    // the total counts; never a different per-id slice.
    target.used = confirmed.reduce((n, s) => n + (Number(s.usedToday) || 0), 0);
    target.dailyTotal = confirmed.reduce((n, s) => n + s.capacityPerDay, 0);
    target.confirmedSources = confirmed.length;
    target.shortfall = Math.max(0, DAILY_TARGET - target.dailyTotal);
    target.targetMetOnPaper = target.dailyTotal >= DAILY_TARGET;
    target.uncertainSources = target.sources.filter((s) => !s.confirmed);
  }
  return { day: today, models };
}

/** Synchronous summary for model-info, /models, and task reports. */
export function capacitySnapshotSync({ env = process.env, now = Date.now() } = {}) {
  return summarizeFromState(readCapsStateSync(env, now), now);
}

/** Async summary from the caps file (same shape as the sync view). */
export async function capacitySnapshot({ env = process.env, now = Date.now() } = {}) {
  try {
    const rows = await noSignupCapsSnapshot({ env, now });
    const day = utcDayForCapacity(now);
    const routes = {};
    for (const row of rows) {
      routes[row.provider] = {
        day,
        requests: row.requests,
        tokens: row.tokens,
        capped: row.capped,
        cappedReason: row.reason,
        blocked: row.blocked === true,
        blockedReason: row.blocked ? row.reason || null : null,
        blockedUntil: row.blocked ? row.blockedUntil || null : null,
        cooldownUntil: row.coolingDown ? row.cooldownUntil : null,
        cooldownReason: row.coolingDown ? row.reason : null,
        poolEmptyUntil: row.poolEmpty ? row.poolEmptyUntil : null,
        poolEmptyReason: row.poolEmpty ? row.reason : null,
        models: row.models || {},
      };
    }
    return summarizeFromState({ day, routes }, now);
  } catch {
    return capacitySnapshotSync({ env, now });
  }
}

/** The short line required by /model-info and the task report. */
export function capacityTodayLine({ env = process.env, now = Date.now(), snapshot = null } = {}) {
  const snap = snapshot || capacitySnapshotSync({ env, now });
  const glm = snap.models.glm;
  const ds = snap.models.deepseek;
  const short = glm.shortfall > 0
    ? `GLM short ${glm.shortfall} of ${DAILY_TARGET} confirmed; vireonix/auto and Horde GLM Steam are uncounted/uncertain`
    : `GLM confirmed target met on paper (${DAILY_TARGET})`;
  return `GLM today: ${glm.used}/${glm.dailyTotal}, DeepSeek today: ${ds.used}/${ds.dailyTotal} — ${short}; DeepSeek ${ds.targetMetOnPaper ? `meets ${DAILY_TARGET} on paper by OVH 2/min rate` : `short ${ds.shortfall} of ${DAILY_TARGET}`}`
    + ` (shared pools assigned once to GLM; never split)`;
}

function formatRemaining(until, now) {
  const t = Date.parse(until || '');
  if (!Number.isFinite(t)) return '';
  const left = Math.max(0, t - now);
  if (left < 60_000) return `${Math.max(1, Math.round(left / 1000))}s`;
  const mins = Math.ceil(left / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

function stateWord(row, now) {
  const s = row.state || {};
  if (s.blocked || (s.reason && String(s.reason).toLowerCase().includes('blocked'))) {
    const left = formatRemaining(s.blockedUntil, now);
    return left ? `blocked (resumes in ${left})` : 'blocked';
  }
  if (s.poolEmpty) return 'pool out of credit (parked briefly)';
  if (s.capped) return 'daily cap reached';
  if (s.coolingDown) return 'cooldown';
  if (!s.requests) return 'not used today';
  return 'ready';
}

/** Full per-source capacity table for `/routes usage`. */
export function capacityLines({ snapshot, now = Date.now() } = {}) {
  const lines = [];
  const snap = snapshot || capacitySnapshotSync({ now });
  lines.push(capacityTodayLine({ snapshot: snap, now }));
  for (const key of ['glm', 'deepseek']) {
    const m = snap.models[key];
    lines.push(`${m.label}: ${m.used} used today / ${m.dailyTotal} confirmed per day` +
      (m.shortfall > 0 ? ` — ${m.shortfall} short of ${DAILY_TARGET}/day` : ` — meets ${DAILY_TARGET}/day on paper`) +
      (m.uncertainSources.length ? `; uncounted uncertain: ${m.uncertainSources.map((s) => s.label).join(', ')}` : ''));
    for (const row of m.sources) {
      const cap = row.confirmed && Number.isFinite(row.capacityPerDay)
        ? `${row.capacityPerDay.toLocaleString('en-US')}/day${row.rateDerived ? ' by rate' : ''}`
        : 'uncertain / uncounted';
      lines.push(`  [${key}] ${row.label} — used ${row.usedToday} today · limit ${cap} · ${row.realLimit} · status: ${stateWord(row, now)}` +
        (row.note ? ` · ${row.note}` : ''));
    }
  }
  lines.push('  Shared sources are assigned once (AbliteratedAI + GrexLabs -> GLM) so the same allowance is never counted for both models. No provider cap is bypassed and no key or signup is used.');
  return lines;
}

export async function routesUsageLines({ env = process.env, now = Date.now() } = {}) {
  const snapshot = await capacitySnapshot({ env, now });
  return capacityLines({ snapshot, now });
}
