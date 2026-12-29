/**
 * Honest daily keyless capacity for DeepSeek V4.1 Flash and GLM 5.3 Flash.
 *
 * Per-model usage and source caps (brief 2026-12-28 fill):
 *   - AbliteratedAI (20/day) and GrexLabs (100/day) are shared across their
 *     GLM and DeepSeek ids. Both models list the shared source in their plan
 *     (providers cap the pool once, across both ids), while each model's
 *     `usedToday` counts only that model's own request counter so the rows
 *     shown under a model add up to its used-today total.
 *   - freeseek deepseek-flash: 30 requests/day dedicated to DeepSeek.
 *   - OVH DeepSeek-V4.1-Flash-1017: 2 requests/minute per IP, no advertised
 *     daily cap (up to 2,880/day by rate), dedicated to DeepSeek and paced
 *     at one slot every 30s so the bonus is not wasted in burst 429s.
 *   - AI Horde GLM Steam (`horde-glm-steam`): no fixed daily cap, one
 *     volunteer worker and the anonymous lowest-priority queue. It is the
 *     GLM filler only when faster GLM sources are used up or parked and GLM
 *     used today is under 200. Only real usable Horde answers are counted.
 *   - Vireonix `vireonix/auto`: live /v1/models says MiniMax M3.1 Flash/M3
 *     fallback, not GLM or DeepSeek. Listed for visibility but NEVER counted
 *     toward either model.
 *
 * Only finite confirmed source caps are summed into `dailyTotal`. `used` is
 * the sum of counted rows (including real Horde GLM answers), and
 * `leftToTarget` is what remains to 200 for that model.
 */
import fsSync from 'node:fs';
import { noSignupStateFile, noSignupCapsSnapshot, utcDayForCapacity } from './no-signup-routes.mjs';

export const DAILY_TARGET = 200;

const GLM_MODEL_ID = 'glm-5.3-flash-abliterated';
const DS_MODEL_ID = 'deepseek-v4.1-flash-abliterated';
const GREX_GLM_ID = 'zhipu/glm-5.3:free';
const GREX_DS_ID = 'deepseek/deepseek-v4:free';
const HORDE_GLM_ID = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
const OVH_DS_ID = 'DeepSeek-V4.1-Flash-1017';

export const CAPACITY_SOURCES = Object.freeze([
  Object.freeze({
    key: 'abliteratedai',
    label: 'AbliteratedAI public trial',
    modelFamily: 'glm',
    provider: 'abliteratedai',
    modelIds: [GLM_MODEL_ID, DS_MODEL_ID],
    allocatedModelIds: [GLM_MODEL_ID, DS_MODEL_ID],
    countedIn: ['glm', 'deepseek'],
    familyModelIds: { glm: [GLM_MODEL_ID], deepseek: [DS_MODEL_ID] },
    realLimit: '20 requests/UTC day per IP, shared across the GLM and DeepSeek ids (one provider-level pool)',
    capacityPerDay: 20,
    confirmed: true,
    counted: true,
    shared: true,
    note: 'owner Playground check enables the trial; resets 00:00 UTC',
  }),
  Object.freeze({
    key: 'grexlabs',
    label: 'GrexLabs free (GLM/DeepSeek)',
    modelFamily: 'glm',
    provider: 'grexlabs',
    modelIds: [GREX_GLM_ID, GREX_DS_ID, 'auto:free'],
    allocatedModelIds: [GREX_GLM_ID, GREX_DS_ID],
    countedIn: ['glm', 'deepseek'],
    familyModelIds: { glm: [GREX_GLM_ID], deepseek: [GREX_DS_ID] },
    realLimit: '100 requests/UTC day per IP, 60/min, shared across the free ids (one provider-level pool); auto:free never counted',
    capacityPerDay: 100,
    confirmed: true,
    counted: true,
    shared: true,
    note: 'phone IP only; cloud VM gets Cloudflare 403 and is skipped by the reachability probe',
  }),
  Object.freeze({
    key: 'vireonix',
    label: 'Vireonix vireonix/auto (uncounted: MiniMax M3.1 Flash auto router)',
    modelFamily: 'glm',
    provider: 'vireonix',
    modelIds: ['auto'],
    allocatedModelIds: ['auto'],
    countedIn: ['glm'],
    familyModelIds: { glm: ['auto'] },
    realLimit: '20,000,000 input / 200,000 output tokens per hour per IP; no daily request cap advertised; auto selects',
    capacityPerDay: null,
    confirmed: false,
    counted: false,
    shared: false,
    note: 'live /v1/models says MiniMax M3.1 Flash + M3 fallback and local models; not GLM or DeepSeek, NEVER counted toward either model',
  }),
  Object.freeze({
    key: 'horde-glm-steam',
    label: 'AI Horde GLM Steam 320B (horde-glm-steam)',
    modelFamily: 'glm',
    provider: 'horde-glm-steam',
    modelIds: [HORDE_GLM_ID],
    allocatedModelIds: [HORDE_GLM_ID],
    countedIn: ['glm'],
    familyModelIds: { glm: [HORDE_GLM_ID] },
    realLimit: 'no fixed daily cap advertised; anonymous lowest-priority queue; up to 3 concurrent jobs, each with its own Horde job id; no fake kudos',
    capacityPerDay: null,
    confirmed: true,
    counted: true,
    filler: true,
    shared: false,
    note: 'GLM filler only when faster GLM sources are used up or parked and GLM used < 200; only real usable Horde answers are counted',
  }),
  Object.freeze({
    key: 'freeseek',
    label: 'freeseek deepseek-flash',
    modelFamily: 'deepseek',
    provider: 'freeseek',
    modelIds: ['deepseek-flash'],
    allocatedModelIds: ['deepseek-flash'],
    countedIn: ['deepseek'],
    familyModelIds: { deepseek: ['deepseek-flash'] },
    realLimit: '30 requests, 60,000 input tokens and 20,000 output tokens per UTC day per enrolment (PoW token)',
    capacityPerDay: 30,
    confirmed: true,
    counted: true,
    shared: false,
    note: 'one enrolment per install, token valid 7 days; shared pool live probe returned HTTP 402 free_tier_exhausted (parked briefly)',
  }),
  Object.freeze({
    key: 'ovh',
    label: 'OVH AI Endpoints DeepSeek',
    modelFamily: 'deepseek',
    provider: 'ovh',
    modelIds: [OVH_DS_ID],
    allocatedModelIds: [OVH_DS_ID],
    countedIn: ['deepseek'],
    familyModelIds: { deepseek: [OVH_DS_ID] },
    realLimit: 'reported 2 requests/minute per IP per model, no auth header (up to 2,880/day by rate); paced 31s between calls; any 429 parks the route for its Retry-After/reset window (never bypassed)',
    capacityPerDay: 2_880,
    confirmed: true,
    counted: true,
    shared: false,
    rateDerived: true,
    paceMs: 31_000,
    note: 'DeepSeek first-class route after the other DeepSeek sources cover the first 150; paced 2/min (31s apart), retries short 429s with backoff and parks on 429 for the provider reset window; cap is respected and never bypassed',
  }),
]);

function rowModelIds(source, family) {
  if (source.familyModelIds && source.familyModelIds[family]) return source.familyModelIds[family];
  if (source.modelFamily === family) return source.allocatedModelIds || source.modelIds;
  return [];
}

function rowUsedToday(source, family, route) {
  const models = route?.models || {};
  const ids = rowModelIds(source, family);
  let used = 0;
  for (const id of ids) {
    const m = models[id];
    if (!m) continue;
    if (source.counted === false) {
      // Display-only uncounted row: show real answers when known, else attempts.
      used += Number(m.answers) > 0 ? Number(m.answers) : (Number(m.requests) || 0);
    } else if (source.key === 'horde-glm-steam') {
      // Horde's requests counter only ever counted real answers; legacy state
      // has no answers field, so fall back to requests for this row only.
      used += Number.isFinite(Number(m.answers)) && Number(m.answers) > 0
        ? Number(m.answers) : (Number(m.requests) || 0);
    } else {
      used += Number(m.answers) || 0;
    }
  }
  if (!Object.keys(models).length && source.counted === false && !source.shared && ids.length === 1) {
    used = Number(route?.answers ?? route?.requests) || 0;
  }
  return used;
}

function rowTokensToday(source, family, route) {
  const models = route?.models || {};
  let tokens = 0;
  for (const id of rowModelIds(source, family)) tokens += Number(models[id]?.tokens) || 0;
  return tokens;
}

function sharedPoolUsed(source, route) {
  if (!source.shared) return null;
  const models = route?.models || {};
  const keys = Object.keys(models);
  if (!keys.length) return Number(route?.requests) || 0;
  return source.modelIds.reduce((n, id) => n + (Number(models[id]?.requests) || 0), 0);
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

function routeState(route, now) {
  const s = route || {};
  const coolingDown = Boolean(s.cooldownUntil && Date.parse(s.cooldownUntil) > now);
  const poolEmpty = Boolean(s.poolEmptyUntil && Date.parse(s.poolEmptyUntil) > now);
  const blocked = s.blocked === true;
  return {
    requests: Number(s.requests) || 0,
    answers: Number(s.answers) || 0,
    tokens: Number(s.tokens) || 0,
    capped: s.capped === true,
    coolingDown,
    cooldownUntil: coolingDown ? s.cooldownUntil : null,
    poolEmpty,
    poolEmptyUntil: poolEmpty ? s.poolEmptyUntil : null,
    blocked,
    blockedReason: s.blockedReason || (blocked ? s.reason || null : null),
    blockedUntil: blocked ? s.blockedUntil || null : null,
    reason: s.blockedReason || s.poolEmptyReason || (s.capped ? s.cappedReason : null) || (coolingDown ? s.cooldownReason : null),
    models: s.models || {},
  };
}

function summarizeFromState(state, now) {
  const today = utcDayForCapacity(now);
  const routes = state && state.day === today && state.routes && typeof state.routes === 'object' ? state.routes : {};
  const models = {
    deepseek: { key: 'deepseek', label: 'DeepSeek V4.1 Flash', used: 0, tokens: 0, dailyTotal: 0, leftToTarget: DAILY_TARGET, shortfall: 0, fillerUsed: 0, sources: [] },
    glm: { key: 'glm', label: 'GLM 5.3 Flash', used: 0, tokens: 0, dailyTotal: 0, leftToTarget: DAILY_TARGET, shortfall: 0, fillerUsed: 0, sources: [] },
  };
  for (const source of CAPACITY_SOURCES) {
    const route = routes[source.provider] || null;
    const families = source.countedIn || [source.modelFamily];
    for (const family of families) {
      const target = models[family];
      if (!target) continue;
      target.sources.push({
        ...source,
        usedToday: rowUsedToday(source, family, route),
        tokensToday: rowTokensToday(source, family, route),
        sharedPoolUsed: sharedPoolUsed(source, route),
        state: routeState(route, now),
      });
    }
  }
  for (const target of Object.values(models)) {
    const countedRows = target.sources.filter((s) => s.counted !== false);
    const confirmedRows = countedRows.filter((s) => s.confirmed && Number.isFinite(s.capacityPerDay));
    target.used = countedRows.reduce((n, s) => n + (Number(s.usedToday) || 0), 0);
    target.tokens = countedRows.reduce((n, s) => n + (Number(s.tokensToday) || 0), 0);
    target.dailyTotal = confirmedRows.reduce((n, s) => n + s.capacityPerDay, 0);
    target.confirmedSources = confirmedRows.length;
    target.shortfall = Math.max(0, DAILY_TARGET - target.dailyTotal);
    target.leftToTarget = Math.max(0, DAILY_TARGET - target.used);
    target.targetMetOnPaper = target.dailyTotal >= DAILY_TARGET;
    target.targetMetToday = target.used >= DAILY_TARGET;
    target.fillerUsed = target.sources.filter((s) => s.filler).reduce((n, s) => n + (Number(s.usedToday) || 0), 0);
    target.fillerSources = target.sources.filter((s) => s.filler);
    target.uncertainSources = target.sources.filter((s) => s.counted === false || !s.confirmed);
  }
  return { day: today, models };
}

/** Synchronous summary for model-info, /models, /routes usage, and task reports. */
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
        answers: row.answers,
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
  return `GLM today: ${glm.used} used, ${glm.leftToTarget} left to 200 (confirmed caps ${glm.dailyTotal.toLocaleString('en-US')}/day; Horde GLM Steam real answers counted ${glm.fillerUsed}, no fixed daily cap`
    + `${glm.shortfall > 0 ? `; ${glm.shortfall} short by fixed caps, filler covers when faster GLM sources are used up/parked` : ''}); `
    + `DeepSeek today: ${ds.used} used, ${ds.leftToTarget} left to 200 (confirmed caps ${ds.dailyTotal.toLocaleString('en-US')}/day by provider; other DeepSeek sources cover first 150, OVH 2/min (31s apart) paced after); `
    + 'vireonix/auto never counted (MiniMax M3.1 Flash); shared AbliteratedAI/GrexLabs pools are one cap total across GLM and DeepSeek';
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
  if (row.counted === false) return 'not counted';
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

function rowCapLabel(row) {
  if (row.counted === false) return 'uncounted (never counted toward either model)';
  if (row.filler) return 'no fixed daily cap (filler; counted real answers only)';
  if (Number.isFinite(row.capacityPerDay)) {
    return `${row.capacityPerDay.toLocaleString('en-US')}/day${row.rateDerived ? ' by rate' : ''}`
      + `${row.shared ? ' (shared pool total across GLM + DeepSeek; one cap)' : ''}`
      + `${row.paceMs ? ` (paced ${Math.round(row.paceMs / 1000)}s between calls)` : ''}`;
  }
  return 'none advertised / uncounted';
}

function rowUsedLabel(row, familyKey) {
  if (row.counted === false) return `used ${row.usedToday} today (not counted)`;
  if (row.shared) {
    const pool = Number.isFinite(row.sharedPoolUsed) ? ` · shared pool total ${row.sharedPoolUsed}/${row.capacityPerDay} across both models` : '';
    return `used ${row.usedToday} today for ${familyKey}${pool}`;
  }
  return `used ${row.usedToday} today`;
}

/** Full per-source capacity table for `/routes usage`. */
export function capacityLines({ snapshot, now = Date.now() } = {}) {
  const lines = [];
  const snap = snapshot || capacitySnapshotSync({ now });
  lines.push(capacityTodayLine({ snapshot: snap, now }));
  for (const key of ['glm', 'deepseek']) {
    const m = snap.models[key];
    lines.push(`${m.label}: ${m.used} used today · ${m.leftToTarget} left to 200 · confirmed caps ${m.dailyTotal.toLocaleString('en-US')}/day`
      + (m.shortfall > 0 ? ` · ${m.shortfall} short by fixed caps` : '')
      + (m.fillerSources.length ? ` · filler real answers counted ${m.fillerUsed}, no fixed daily cap` : '')
      + (m.uncertainSources.length ? ` · uncounted: ${m.uncertainSources.map((s) => s.label).join(', ')}` : ''));
    for (const row of m.sources) {
      const why = row.state?.reason ? String(row.state.reason).replace(/\s+/g, ' ').trim().slice(0, 260) : '';
      lines.push(`  [${key}] ${row.label} — ${rowUsedLabel(row, key)} · cap ${rowCapLabel(row)} · ${row.realLimit} · status: ${stateWord(row, now)}`
        + (why ? ` · why: ${why}` : '')
        + (row.note ? ` · ${row.note}` : ''));
    }
  }
  lines.push('  Fill plan: GLM -> AbliteratedAI GLM (20/day) -> GrexLabs GLM (100/day) -> AI Horde GLM Steam filler only when both faster GLM sources are used up/parked and GLM used < 200 (max 3 concurrent, separate Horde job ids, anonymous, no fake kudos, same quality checks as other routes, background slices keep going until GLM reaches 200 or the queue refuses). '
    + 'DeepSeek -> AbliteratedAI DS + GrexLabs DS + freeseek cover the first 150, then OVH 2/min paced at least 31s apart so burst 429s do not waste the bonus; any OVH 429 parks the route for its Retry-After/reset window.');
  lines.push('  Shared AbliteratedAI and GrexLabs allowances are one provider-level cap total across GLM and DeepSeek; each model row shows only that model\'s own usage so model sums add up. Vireonix auto and every non-GLM/non-DeepSeek route are never counted. No provider cap is bypassed and no key or signup is used.');
  return lines;
}

export function capacitySnapshotJson(snapshot, { now = Date.now() } = {}) {
  const snap = snapshot || { day: utcDayForCapacity(now), models: {} };
  const models = {};
  for (const key of ['glm', 'deepseek']) {
    const m = snap.models?.[key];
    if (!m) continue;
    models[key] = {
      label: m.label,
      target: DAILY_TARGET,
      used: m.used,
      leftTo200: m.leftToTarget,
      leftToTarget: m.leftToTarget,
      dailyTotal: m.dailyTotal,
      shortfall: m.shortfall,
      fillerUsed: m.fillerUsed,
      targetMetToday: m.targetMetToday,
      realAnswersOnly: true,
      sources: (m.sources || []).map((s) => ({
        key: s.key,
        provider: s.provider,
        label: s.label,
        counted: s.counted !== false,
        filler: s.filler === true,
        usedToday: s.usedToday,
        realAnswers: s.usedToday,
        cap: s.capacityPerDay ?? null,
        confirmed: s.confirmed === true,
        status: stateWord(s, now),
        reason: s.state?.reason || null,
        cooldownUntil: s.state?.cooldownUntil || null,
        capped: Boolean(s.state?.capped),
        shared: s.shared === true,
      })),
    };
  }
  const out = {
    day: snap.day,
    target: DAILY_TARGET,
    realAnswersOnly: true,
    models,
  };
  // Short top-level aliases are easy to consume while models.<family> keeps
  // the per-source breakdown. Both come from real answers only.
  for (const key of ['glm', 'deepseek']) {
    if (models[key]) {
      out[key] = {
        label: models[key].label,
        used: models[key].used,
        usedToday: models[key].used,
        leftTo200: models[key].leftTo200,
        leftToTarget: models[key].leftToTarget,
        target: DAILY_TARGET,
        realAnswersOnly: true,
      };
    }
  }
  return out;
}

export async function routesUsageJson({ env = process.env, now = Date.now() } = {}) {
  const snapshot = await capacitySnapshot({ env, now });
  return capacitySnapshotJson(snapshot, { now });
}

export async function routesUsageLines({ env = process.env, now = Date.now() } = {}) {
  const snapshot = await capacitySnapshot({ env, now });
  return capacityLines({ snapshot, now });
}
