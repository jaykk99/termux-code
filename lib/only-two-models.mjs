/**
 * The default face of the catalogue: exactly two uncensored models.
 *
 * Owner brief 2026-12-29: `/models`, the model picker, `--list-models` and
 * the gateway `/api/models` endpoint show by default only:
 *   1. DeepSeek V4.1 Flash (uncensored)
 *   2. GLM 5.3 Flash (uncensored)
 * with the real uncensored sources and today's honest uncensored count out
 * of the 200/day target. Counts come from lib/model-capacity.mjs, which only
 * counts real answers from uncensored routes (AbliteratedAI trial and AI
 * Horde GLM Steam filler for GLM; AbliteratedAI trial for DeepSeek). Normal
 * filtered routes (GrexLabs, freeseek, OVH) stay in the full internal pool
 * as failover and are never shown as these two models; `all` lists
 * everything.
 */
import { capacitySnapshotSync, DAILY_TARGET } from './model-capacity.mjs';
import { veniceTwoVirtualModel, isVeniceTwoModel } from './venice-two.mjs';
import { isUncensoredModel } from './uncensored.mjs';

export const HORDE_GLM_STEAM_MODEL_ID = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
export const AUTO_UNCENSORED_MODEL_ID = 'auto';
export const AUTO_UNCENSORED_LABEL = 'Auto (uncensored only)';

/** The only three routes the `auto` model may ever call, in stable family order. */
export const AUTO_UNCENSORED_ROUTE_DEFS = Object.freeze([
  Object.freeze({
    key: 'abliteratedai/deepseek-v4.1-flash-abliterated',
    provider: 'abliteratedai',
    id: 'deepseek-v4.1-flash-abliterated',
    family: 'deepseek',
    label: 'AbliteratedAI DeepSeek V4.1 Flash (uncensored)',
    capKey: 'abliteratedai',
    finiteDailyCap: true,
  }),
  Object.freeze({
    key: 'abliteratedai/glm-5.3-flash-abliterated',
    provider: 'abliteratedai',
    id: 'glm-5.3-flash-abliterated',
    family: 'glm',
    label: 'AbliteratedAI GLM 5.3 Flash (uncensored)',
    capKey: 'abliteratedai',
    finiteDailyCap: true,
  }),
  Object.freeze({
    key: `horde/${HORDE_GLM_STEAM_MODEL_ID}`,
    provider: 'horde',
    id: HORDE_GLM_STEAM_MODEL_ID,
    family: 'glm',
    label: 'AI Horde GLM Steam 320B (uncensored)',
    capKey: 'horde-glm-steam',
    finiteDailyCap: false,
  }),
]);

/** True only for the virtual `auto` model, never for provider/auto or FLM auto. */
export function isAutoUncensoredModel(value) {
  if (typeof value === 'string') {
    const key = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return key === 'auto' || key === 'auto uncensored only';
  }
  if (!value || typeof value !== 'object') return false;
  const id = String(value.id ?? '').trim().toLowerCase();
  if (id !== AUTO_UNCENSORED_MODEL_ID) return false;
  const provider = String(value.provider ?? '').trim().toLowerCase();
  const source = String(value.source ?? '').trim().toLowerCase();
  return (!provider || provider === 'auto') && (!source || source === 'auto');
}

/** True for `--model auto` / `/model auto` spellings, never provider/auto. */
export function isAutoUncensoredPin(value) {
  const key = String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return key === 'auto' || key === 'auto uncensored only';
}

/** The virtual model row returned by resolveModel('auto') and listed in pickers. */
export function autoVirtualModel() {
  return {
    id: AUTO_UNCENSORED_MODEL_ID,
    label: AUTO_UNCENSORED_LABEL,
    provider: 'auto',
    providerLabel: 'Auto',
    source: 'auto',
    free: true,
    auth: 'none',
    tools: false,
    uncensored: true,
    uncensoredOnly: true,
    autoUncensored: true,
  };
}

export const ONLY_TWO_MODEL_DEFS = Object.freeze([
  Object.freeze({
    family: 'deepseek',
    id: 'deepseek-v4.1-flash-abliterated',
    provider: 'abliteratedai',
    label: 'DeepSeek V4.1 Flash (uncensored)',
  }),
  Object.freeze({
    family: 'glm',
    id: 'glm-5.3-flash-abliterated',
    provider: 'abliteratedai',
    label: 'GLM 5.3 Flash (uncensored)',
  }),
]);

// Exact ids the app uses, plus the provider-prefixed spellings and the AI
// Horde GLM Steam worker id. Case folds; nothing else resolves here.
const CANONICAL_ROUTES = new Map([
  ['deepseek-v4.1-flash-abliterated', { provider: 'abliteratedai', id: 'deepseek-v4.1-flash-abliterated', family: 'deepseek' }],
  ['abliteratedai/deepseek-v4.1-flash-abliterated', { provider: 'abliteratedai', id: 'deepseek-v4.1-flash-abliterated', family: 'deepseek' }],
  ['glm-5.3-flash-abliterated', { provider: 'abliteratedai', id: 'glm-5.3-flash-abliterated', family: 'glm' }],
  ['abliteratedai/glm-5.3-flash-abliterated', { provider: 'abliteratedai', id: 'glm-5.3-flash-abliterated', family: 'glm' }],
  [HORDE_GLM_STEAM_MODEL_ID.toLowerCase(), { provider: 'horde', id: HORDE_GLM_STEAM_MODEL_ID, family: 'glm' }],
  [`horde/${HORDE_GLM_STEAM_MODEL_ID}`.toLowerCase(), { provider: 'horde', id: HORDE_GLM_STEAM_MODEL_ID, family: 'glm' }],
]);

/** Map a canonical uncensored model id to the real route that serves it. */
export function canonicalRouteForId(value) {
  const key = String(value ?? '').trim().toLowerCase();
  if (!key) return null;
  const hit = CANONICAL_ROUTES.get(key);
  return hit ? { ...hit } : null;
}

function sourceRowsForFamily(cap, family) {
  const rows = Array.isArray(cap?.uncensoredSources) ? cap.uncensoredSources : [];
  return rows.map((s) => {
    let modelId = null;
    if (s.key === 'abliteratedai') {
      modelId = family === 'glm' ? 'glm-5.3-flash-abliterated' : 'deepseek-v4.1-flash-abliterated';
    } else if (s.key === 'horde-glm-steam') {
      modelId = HORDE_GLM_STEAM_MODEL_ID;
    } else if (Array.isArray(s.familyModelIds?.[family]) && s.familyModelIds[family][0]) {
      modelId = s.familyModelIds[family][0];
    }
    const provider = s.key === 'horde-glm-steam' ? 'horde' : s.provider;
    const used = Number(s.usedToday) || 0;
    return {
      key: s.key,
      label: s.label,
      provider,
      modelId,
      route: provider && modelId ? `${provider}/${modelId}` : null,
      uncensored: true,
      countedToward200: true,
      usedToday: used,
      realAnswers: used,
      cap: s.capacityPerDay ?? null,
      filler: s.filler === true,
      confirmed: s.confirmed === true,
      status: s.state?.blocked ? 'blocked'
        : s.state?.poolEmpty ? 'pool out of credit'
          : s.state?.capped ? 'daily cap reached'
            : s.state?.coolingDown ? 'cooldown'
              : used > 0 ? 'ready' : 'not used today',
      reason: s.state?.reason || null,
    };
  });
}

/**
 * Turn a full internal model pool into the two default rows. The full pool
 * is never mutated and hidden routes stay in the caller's internal list for
 * failover. When the pool has no canonical uncensored source at all (for
 * example a test stub with made-up ids), the pool is returned unchanged so
 * scripted callers keep working.
 */
export function onlyTwoModelRows(models, { env = process.env, now = Date.now(), snapshot = null } = {}) {
  const list = (Array.isArray(models) ? models : []).filter(Boolean);
  const hasCanonical = list.some((m) => canonicalRouteForId(`${m.provider}/${m.id}`) || canonicalRouteForId(m.id));
  if (!hasCanonical) return list.slice();
  const snap = snapshot || capacitySnapshotSync({ env, now });
  const rows = [];
  for (const def of ONLY_TWO_MODEL_DEFS) {
    let base = list.find((m) => m.provider === def.provider && String(m.id) === def.id);
    if (!base && def.family === 'glm') {
      base = list.find((m) => m.provider === 'horde' && String(m.id) === HORDE_GLM_STEAM_MODEL_ID);
    }
    if (!base) {
      base = {
        id: def.id,
        label: def.label,
        provider: def.provider,
        providerLabel: def.provider === 'abliteratedai' ? 'AbliteratedAI public trial (no signup)' : def.provider,
        source: 'direct',
        free: true,
        auth: 'none',
      };
    }
    const cap = snap.models?.[def.family] || {};
    const used = Number(cap.uncensoredToday ?? cap.used ?? 0) || 0;
    const left = Number.isFinite(Number(cap.leftToTarget)) ? Number(cap.leftToTarget) : Math.max(0, DAILY_TARGET - used);
    const sources = sourceRowsForFamily(cap, def.family);
    const usage = `${used}/${DAILY_TARGET} used, ${left} left today`;
    rows.push({
      ...base,
      label: def.label,
      uncensored: true,
      uncensoredOnly: true,
      onlyTwoModel: true,
      modelFamily: def.family,
      canonicalId: def.id,
      usage,
      countText: usage,
      uncensoredToday: used,
      usedToday: used,
      target: DAILY_TARGET,
      leftToday: left,
      leftTo200: left,
      leftToTarget: left,
      sources,
      uncensoredSources: sources,
      capacity: { target: DAILY_TARGET, used, left, usage },
    });
  }
  return rows;
}

/** One plain line for `/models`, `--list-models` and reports. */
export function onlyTwoRowLine(row) {
  const sources = (row?.uncensoredSources || row?.sources || [])
    .map((s) => `${s.label} ${s.usedToday} today`)
    .join(' + ');
  return `${row.label}: ${row.usage}${sources ? ` · uncensored sources: ${sources}` : ''}`;
}

/**
 * Preferred route family label for a manual pin. Routing no longer filters
 * failover to this family: on a provider timeout or 403 gate the turn falls
 * through to the next uncensored route (for example Horde GLM Steam).
 */
export function uncensoredRouteFamilyFor(primary, manualModel = false) {
  if (!manualModel) return null;
  const id = String(primary?.id || '');
  if (/deepseek/i.test(id)) return 'deepseek';
  if (/glm/i.test(id)) return 'glm';
  return null;
}


/**
 * Build the virtual `auto` row shown after the two uncensored model rows.
 * It only ever picks between the three canonical uncensored routes below.
 */
export function autoUncensoredRow(models = [], { env = process.env, now = Date.now(), snapshot = null } = {}) {
  const snap = snapshot || capacitySnapshotSync({ env, now });
  const dsSources = Array.isArray(snap.models?.deepseek?.uncensoredSources) ? snap.models.deepseek.uncensoredSources : [];
  const glmSources = Array.isArray(snap.models?.glm?.uncensoredSources) ? snap.models.glm.uncensoredSources : [];
  const rowFor = (list, key) => list.find((s) => s.key === key) || null;
  const dsAblit = rowFor(dsSources, 'abliteratedai');
  const glmAblit = rowFor(glmSources, 'abliteratedai');
  const glmHorde = rowFor(glmSources, 'horde-glm-steam');
  const sources = [
    {
      key: 'abliteratedai',
      label: 'AbliteratedAI DeepSeek V4.1 Flash',
      provider: 'abliteratedai',
      modelId: 'deepseek-v4.1-flash-abliterated',
      route: 'abliteratedai/deepseek-v4.1-flash-abliterated',
      uncensored: true,
      countedToward200: true,
      usedToday: Number(dsAblit?.usedToday) || 0,
      cap: 20,
    },
    {
      key: 'abliteratedai',
      label: 'AbliteratedAI GLM 5.3 Flash',
      provider: 'abliteratedai',
      modelId: 'glm-5.3-flash-abliterated',
      route: 'abliteratedai/glm-5.3-flash-abliterated',
      uncensored: true,
      countedToward200: true,
      usedToday: Number(glmAblit?.usedToday) || 0,
      cap: 20,
    },
    {
      key: 'horde-glm-steam',
      label: 'AI Horde GLM Steam 320B',
      provider: 'horde',
      modelId: HORDE_GLM_STEAM_MODEL_ID,
      route: `horde/${HORDE_GLM_STEAM_MODEL_ID}`,
      uncensored: true,
      countedToward200: true,
      usedToday: Number(glmHorde?.usedToday) || 0,
      cap: null,
    },
  ];
  const used = sources.reduce((n, s) => n + s.usedToday, 0);
  const usage = 'auto-picks 3 uncensored routes; never normal routes';
  return {
    ...autoVirtualModel(),
    usage,
    countText: usage,
    uncensoredToday: used,
    usedToday: used,
    target: DAILY_TARGET,
    leftToday: Math.max(0, DAILY_TARGET - used),
    leftTo200: Math.max(0, DAILY_TARGET - used),
    leftToTarget: Math.max(0, DAILY_TARGET - used),
    sources,
    uncensoredSources: sources,
    capacity: { target: DAILY_TARGET, used, left: Math.max(0, DAILY_TARGET - used), usage },
  };
}

/** Default picker/list rows: the two uncensored models first, then auto. */
const NORMAL_ROUTE_PROVIDERS = new Set([
  'grexlabs', 'ovh', 'freeseek', 'blockrun', 'vireonix', 'apisfreellm', 'kilo',
  'cloudflare', 'flm', 'openrouter', 'groq', 'cerebras', 'sambanova', 'nvidia',
  'zhipu', 'deepseek', 'moonshot', 'together', 'fireworks', 'mistral', 'cohere',
  'gemini', 'openai', 'anthropic', 'xai', 'venice',
]);
/** Normal (censored/uncensored-labelled but ordinary) catalogue routes that a
 * strict uncensored seat must never use, even as a last resort. */
export function isNormalRouteModel(model) {
  if (!model || typeof model !== 'object') return true;
  if (isVeniceTwoModel(model)) return false;
  const provider = String(model.provider ?? '').trim().toLowerCase();
  const auth = String(model.auth ?? '').trim().toLowerCase();
  const id = String(model.id ?? '').trim().toLowerCase();
  const label = String(model.label ?? '').trim().toLowerCase();
  if (NORMAL_ROUTE_PROVIDERS.has(provider) || provider === 'venice-guest' && !isVeniceTwoModel(model)) {
    // A gateway row can still be an explicitly uncensored route; keep those.
    if (!isUncensoredModel(model)) return true;
  }
  if (model.fallbackOnly === true || model.stock === true || model.role === 'stock') return true;
  // Anything not explicitly marked uncensored (name/id/label/route marker)
  // is a normal route for this purpose.
  return !isStrictUncensoredModel(model);
}
export function isStrictUncensoredModel(model) {
  if (!model || typeof model !== 'object') return false;
  if (isVeniceTwoModel(model)) return true;
  if (model.autoUncensored === true || model.strictUncensored === true || model.uncensoredOnly === true) return true;
  if (!isUncensoredModel(model)) return false;
  const provider = String(model.provider ?? '').trim().toLowerCase();
  if (NORMAL_ROUTE_PROVIDERS.has(provider)) return false;
  if (model.fallbackOnly === true || model.stock === true || model.role === 'stock') return false;
  return true;
}
export function isStrictUncensoredRoute(model) {
  return isStrictUncensoredModel(model);
}
/** The chosen default uncensored seats (AbliteratedAI DeepSeek/GLM). */
export function isDefaultUncensoredSeat(model) {
  if (!model || typeof model !== 'object') return false;
  if (model.onlyTwoModel === true) return true;
  const provider = String(model.provider ?? '').trim().toLowerCase();
  const id = String(model.id ?? '').trim().toLowerCase();
  return provider === 'abliteratedai'
    && (id === 'deepseek-v4.1-flash-abliterated' || id === 'glm-5.3-flash-abliterated');
}
export function defaultModelRows(models, opts = {}) {
  const base = onlyTwoModelRows(models, opts);
  const withoutAuto = base.filter((m) => !isAutoUncensoredModel(m));
  return [...withoutAuto, autoUncensoredRow(models, opts)];
}

/** `all` view: every real visible route plus the auto row at the end. */
export function allModelRows(models, opts = {}) {
  const list = (Array.isArray(models) ? models : []).filter((m) => m && !isAutoUncensoredModel(m));
  return [...list, autoUncensoredRow(list, opts), veniceTwoVirtualModel()];
}
