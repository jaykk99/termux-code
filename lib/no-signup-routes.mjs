/**
 * No-signup hosted model routes (brief 2026-12-27):
 *   - APIsFreeLLM: main keyless uncensored daily route (10,000 req + 10M
 *     tokens per UTC day per IP, 2 parallel, 1 req/sec burst 3, 32k ctx).
 *   - AbliteratedAI public trial: small daily bonus route (fixed public
 *     trial bearer, ~20 req/day/IP after verification, ~$1/day sitewide).
 *   - GrexLabs: fallback only, standard GLM/DeepSeek builds (100 req/UTC
 *     day per IP, 60/min). A Cloudflare challenge is a route failure, not
 *     a crash.
 *   - OVH AI Endpoints: last fallback, standard models (no key, no auth,
 *     2 requests/minute per IP per model, 2 MB payload). A 429 is normal:
 *     short cooldown and fail over, never a whole-day rest.
 *
 * Every route has a simple persisted UTC-day request counter. When the
 * cap is hit (or the provider says the daily allowance/verification is
 * spent) the route rests until 00:00 UTC and the failover walk moves on.
 * The state file is local and never contains keys or user prompts.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withFileLock } from './file-lock.mjs';
import { readGrexCached } from './grex-reachability.mjs';
import { abliteratedPromptTooLongMessage } from './abliterated-prompt.mjs';

const RESET_LABEL = '00:00 UTC';
/** Plain words for the uncensored free pool when its daily cap is spent. */
export const FREE_UNCENSORED_POOL_OUT_LINE = 'free uncensored pool is out for now; returns at 00:00 UTC';
/** Short rest for a transient 429; a day rest is only for a real daily cap. */
export const NO_SIGNUP_COOLDOWN_DEFAULT_MS = 60_000;

export const NO_SIGNUP_ROUTES = Object.freeze({
  abliteratedai: Object.freeze({
    label: 'AbliteratedAI',
    displayName: 'AbliteratedAI',
    publicTrial: true,
    publicBearer: 'sk-public-abliterated-trial',
    dailyRequests: 20,
    dailyTokens: null,
    perMinute: null,
    maxPayloadBytes: 32_768,
    sharedModels: true,
    resetLabel: RESET_LABEL,
  }),
  apiaifree: Object.freeze({
    label: 'APIsFreeLLM (api.apiaifree.com)',
    displayName: 'APIsFreeLLM',
    mainDailyRoute: true,
    dailyRequests: 10_000,
    dailyTokens: 10_000_000,
    perMinute: null,
    maxParallel: 2,
    contextWindow: 32_768,
    maxOutput: 16_384,
    resetLabel: RESET_LABEL,
  }),
  flm: Object.freeze({
    label: 'FLM',
    displayName: 'FLM',
    dailyRequests: 20_000,
    dailyTokens: 10_000_000,
    perMinute: 60,
    contextWindow: 65_536,
    maxInput: 65_536,
    maxOutput: 8_192,
    limitsReportedByProvider: true,
    resetLabel: RESET_LABEL,
  }),
  apisfreellm: Object.freeze({
    label: 'APIsFreeLLM (apisfreellm.com)',
    displayName: 'APIsFreeLLM',
    dailyRequests: 10_000,
    dailyTokens: 10_000_000,
    perMinute: null,
    contextWindow: 32_768,
    limitsReportedByProvider: true,
    resetLabel: RESET_LABEL,
  }),
  kilo: Object.freeze({
    label: 'Kilo Gateway',
    displayName: 'Kilo Gateway free',
    dailyRequests: null,
    dailyTokens: null,
    perMinute: null,
    hourlyRequests: 200,
    freeIdsOnly: true,
    limitsReportedByProvider: true,
    resetLabel: RESET_LABEL,
  }),
  blockrun: Object.freeze({
    label: 'BlockRun',
    displayName: 'BlockRun free',
    dailyRequests: null,
    dailyTokens: null,
    perMinute: 10,
    hourlyRequests: 100,
    freeIdsOnly: true,
    limitsReportedByProvider: true,
    resetLabel: RESET_LABEL,
  }),
  grexlabs: Object.freeze({
    label: 'GrexLabs',
    displayName: 'GrexLabs',
    fallbackOnly: true,
    dailyRequests: 100,
    dailyTokens: null,
    perMinute: 60,
    sharedModels: true,
    reachabilityProbed: true,
    resetLabel: RESET_LABEL,
  }),
  ovh: Object.freeze({
    label: 'OVH AI Endpoints',
    displayName: 'OVH AI Endpoints',
    fallbackOnly: true,
    dailyRequests: null,
    dailyTokens: null,
    perMinute: 2,
    paceMs: 31_000,
    maxPayloadBytes: 2 * 1024 * 1024,
    resetLabel: RESET_LABEL,
  }),
  vireonix: Object.freeze({
    label: 'Vireonix (vireonix/auto)',
    displayName: 'Vireonix',
    dailyRequests: null,
    dailyTokens: null,
    perMinute: null,
    hourlyInputTokens: 20_000_000,
    hourlyOutputTokens: 200_000,
    limitsReportedByProvider: true,
    resetLabel: 'rolling hour',
  }),
  freeseek: Object.freeze({
    label: 'freeseek (deepseek-flash)',
    displayName: 'freeseek',
    fallbackOnly: true,
    dailyRequests: 30,
    dailyTokens: null,
    dailyInputTokens: 60_000,
    dailyOutputTokens: 20_000,
    perMinute: null,
    maxPayloadBytes: 128 * 1024,
    maxOutput: 4_096,
    powEnrolment: true,
    compactPayload: true,
    poolEmptyParkMs: 30 * 60_000,
    limitsReportedByProvider: true,
    resetLabel: RESET_LABEL,
  }),
  // AI Horde GLM Steam filler: no fixed daily cap; anonymous lowest-priority
  // queue; only REAL qualified answers are recorded by recordNoSignupAnswer.
  // Up to maxParallel jobs at once, each with its own Horde job id.
  'horde-glm-steam': Object.freeze({
    label: 'AI Horde GLM Steam (horde-glm-steam)',
    displayName: 'AI Horde GLM Steam',
    fillerOnly: true,
    dailyRequests: null,
    dailyTokens: null,
    perMinute: null,
    maxParallel: 3,
    limitsReportedByProvider: true,
    resetLabel: RESET_LABEL,
  }),
});

const NO_SIGNUP_SET = new Set(Object.keys(NO_SIGNUP_ROUTES).map((p) => p.toLowerCase()));

export function isNoSignupProvider(provider) {
  return NO_SIGNUP_SET.has(String(provider ?? '').trim().toLowerCase());
}

/** True when this MODEL row reserves/cooldowns through the no-signup state.
 * The 2026-12-28 routes require model.noSignup === true (all registered rows
 * set it), so legacy raw test/harness mocks that only say provider:'kilo'
 * keep ordinary provider-quota behaviour instead of local day caps. */
export function modelUsesNoSignupCaps(model) {
  const provider = String(model?.provider ?? '').trim().toLowerCase();
  if (!isNoSignupProvider(provider)) return false;
  if (provider === 'flm' || provider === 'apisfreellm' || provider === 'kilo' || provider === 'blockrun') {
    return model?.noSignup === true;
  }
  return true;
}

export function noSignupRouteConfig(provider) {
  const key = String(provider ?? '').trim().toLowerCase();
  return NO_SIGNUP_ROUTES[key] || null;
}

/** Marks a call already inside the process-wide AbliteratedAI gate. */
export const NO_SIGNUP_SINGLE_FLIGHT_HELD = Symbol.for('termux-code.noSignupSingleFlightHeld');

/** Providers with one shared trial bucket: never call two models at once. */
export function isNoSignupSingleFlightProvider(provider) {
  return String(provider ?? '').trim().toLowerCase() === 'abliteratedai';
}

const noSignupSingleFlightTails = new Map();

/**
 * Process-wide one-at-a-time gate for a shared no-signup trial provider.
 * The returned release function must be called in a finally block. A waiter
 * that aborts leaves the queue cleanly so later calls are not stuck behind it.
 */
export async function acquireNoSignupSingleFlight(provider, { signal = null } = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  if (!isNoSignupSingleFlightProvider(key)) return () => {};
  const previous = noSignupSingleFlightTails.get(key) || Promise.resolve();
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const mine = previous.catch(() => {}).then(() => gate);
  noSignupSingleFlightTails.set(key, mine);
  let releaseOnce = () => {};
  releaseOnce = () => { releaseGate(); if (noSignupSingleFlightTails.get(key) === mine) noSignupSingleFlightTails.delete(key); };
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        const err = new Error('Aborted while waiting for the AbliteratedAI trial slot.');
        err.aborted = true;
        err.terminal = true;
        reject(err);
      };
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener?.('abort', onAbort, { once: true });
      previous.catch(() => {}).then(() => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener?.('abort', onAbort);
        resolve();
      });
    });
  } catch (err) {
    releaseOnce();
    throw err;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseOnce();
  };
}

export function noSignupStateFile(env = process.env) {
  if (env?.TERMUX_CODE_NO_SIGNUP_CAPS_FILE) return env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
  const home = env?.HOME || os.homedir();
  return path.join(home, '.termux-code', 'no-signup-caps.json');
}

function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

/** Exported day key for read-only capacity summaries. */
export function utcDayForCapacity(now = Date.now()) {
  return utcDay(now);
}

function resetInfo(now = Date.now()) {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return {
    day: utcDay(now),
    resetLabel: RESET_LABEL,
    resetsAt: new Date(next).toISOString(),
  };
}

function freshRouteState(day) {
  return {
    day,
    requests: 0,
    answers: 0,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    capped: false,
    cappedReason: null,
    cappedAt: null,
    cooldownUntil: null,
    cooldownReason: null,
    poolEmptyUntil: null,
    poolEmptyReason: null,
    minute: [],
    hourly: [],
    models: {},
  };
}

function freshModelCounter() {
  return { requests: 0, answers: 0, tokens: 0, inputTokens: 0, outputTokens: 0, lastAt: null };
}

function normalizeModelCounters(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, entry] of Object.entries(raw)) {
    const key = String(id || '').trim();
    if (!key || !entry || typeof entry !== 'object') continue;
    out[key] = {
      requests: Math.max(0, Number(entry.requests) || 0),
      answers: Math.max(0, Number(entry.answers) || 0),
      tokens: Math.max(0, Number(entry.tokens) || 0),
      inputTokens: Math.max(0, Number(entry.inputTokens) || 0),
      outputTokens: Math.max(0, Number(entry.outputTokens) || 0),
      lastAt: typeof entry.lastAt === 'string' ? entry.lastAt : null,
    };
  }
  return out;
}

function freshState(now = Date.now()) {
  return { version: 1, day: utcDay(now), routes: {} };
}

function normalizeState(raw, now = Date.now()) {
  const today = utcDay(now);
  const state = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : freshState(now);
  if (state.day !== today) {
    state.day = today;
    state.routes = {};
  }
  if (!state.routes || typeof state.routes !== 'object' || Array.isArray(state.routes)) state.routes = {};
  for (const provider of NO_SIGNUP_SET) {
    let route = state.routes[provider];
    if (!route || typeof route !== 'object' || Array.isArray(route) || route.day !== today) {
      route = freshRouteState(today);
      state.routes[provider] = route;
    }
    route.requests = Math.max(0, Number(route.requests) || 0);
    route.answers = Math.max(0, Number(route.answers) || 0);
    route.tokens = Math.max(0, Number(route.tokens) || 0);
    route.inputTokens = Math.max(0, Number(route.inputTokens) || 0);
    route.outputTokens = Math.max(0, Number(route.outputTokens) || 0);
    route.capped = route.capped === true;
    route.cappedReason = typeof route.cappedReason === 'string' ? route.cappedReason : null;
    route.cappedAt = typeof route.cappedAt === 'string' ? route.cappedAt : null;
    route.cooldownUntil = typeof route.cooldownUntil === 'string' ? route.cooldownUntil : null;
    route.cooldownReason = typeof route.cooldownReason === 'string' ? route.cooldownReason : null;
    route.poolEmptyUntil = typeof route.poolEmptyUntil === 'string' ? route.poolEmptyUntil : null;
    route.poolEmptyReason = typeof route.poolEmptyReason === 'string' ? route.poolEmptyReason : null;
    route.models = normalizeModelCounters(route.models);
    const cutoff = now - 60_000;
    route.minute = Array.isArray(route.minute)
      ? route.minute.map(Number).filter((t) => Number.isFinite(t) && t > cutoff && t <= now).slice(-120)
      : [];
    const hourCutoff = now - 3_600_000;
    route.hourly = Array.isArray(route.hourly)
      ? route.hourly.filter((e) => e && Number.isFinite(Number(e.at)) && Number(e.at) > hourCutoff && Number(e.at) <= now)
        .map((e) => ({ at: Number(e.at), inputTokens: Math.max(0, Number(e.inputTokens) || 0), outputTokens: Math.max(0, Number(e.outputTokens) || 0) }))
        .slice(-500)
      : [];
  }
  return state;
}

async function readState(file, now) {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    return normalizeState(raw, now);
  } catch {
    return normalizeState(freshState(now), now);
  }
}

async function withState(env, now, fn) {
  const file = noSignupStateFile(env);
  const lock = `${file}.lock`;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(lock, async () => {
    const state = await readState(file, now);
    const out = await fn(state, file);
    await fs.writeFile(file, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
    return out;
  }, { waitMs: 10_000, staleMs: 5_000, pollMs: 10 });
}

function dailyRequestReason(cfg, key = '') {
  if (key === 'abliteratedai') {
    return `free uncensored pool is out for now (${cfg.dailyRequests.toLocaleString('en-US')} requests per UTC day used; returns at ${cfg.resetLabel})`;
  }
  if (cfg.dailyRequests === null || cfg.dailyRequests === undefined) {
    return `rate-limited (${cfg.perMinute || 60}/minute; try again shortly)`;
  }
  return `daily limit reached (${cfg.dailyRequests.toLocaleString('en-US')} requests per UTC day; resets ${cfg.resetLabel})`;
}

function dailyTokenReason(cfg) {
  if (cfg.dailyTokens) return `daily token limit reached (${cfg.dailyTokens.toLocaleString('en-US')} tokens per UTC day; resets ${cfg.resetLabel})`;
  return `daily token limit reached (resets ${cfg.resetLabel})`;
}

function hourlyTokenReason(cfg, kind = 'input') {
  const limit = kind === 'output' ? cfg.hourlyOutputTokens : cfg.hourlyInputTokens;
  return `rate-limited (reported hourly ${kind} token allowance ${Number(limit).toLocaleString('en-US')} spent; ${cfg.resetLabel}; try again shortly)`;
}

function routeStateFor(state, provider, now) {
  const today = utcDay(now);
  if (state.day !== today) {
    state.day = today;
    state.routes = {};
  }
  let route = state.routes[provider];
  if (!route || route.day !== today) {
    route = freshRouteState(today);
    state.routes[provider] = route;
  }
  const cutoff = now - 60_000;
  route.minute = (Array.isArray(route.minute) ? route.minute : []).filter((t) => t > cutoff && t <= now);
  if (!route.models || typeof route.models !== 'object' || Array.isArray(route.models)) route.models = {};
  const hourCutoff = now - 3_600_000;
  route.hourly = (Array.isArray(route.hourly) ? route.hourly : [])
    .filter((e) => e && Number(e.at) > hourCutoff && Number(e.at) <= now);
  if (route.cooldownUntil) {
    const until = Date.parse(route.cooldownUntil);
    if (!Number.isFinite(until) || until <= now) {
      route.cooldownUntil = null;
      route.cooldownReason = null;
    }
  }
  if (route.poolEmptyUntil) {
    const until = Date.parse(route.poolEmptyUntil);
    if (!Number.isFinite(until) || until <= now) {
      route.poolEmptyUntil = null;
      route.poolEmptyReason = null;
    }
  }
  return route;
}

/**
 * Reserve one request on a no-signup route for the current UTC day.
 * Returns {ok:true, ...} when the request may be sent, or
 * {ok:false, capped|rateLimited|poolEmpty|blocked, reason} when the route must rest.
 * `modelId` feeds the per-model daily counter on the route (used by the app
 * to spread calls and by /routes usage); it never splits a shared allowance.
 */
export async function reserveNoSignupCall(provider, { env = process.env, now = Date.now(), modelId = null } = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  if (!cfg) return { ok: true, provider: key, noSignup: false };
  const reset = resetInfo(now);
  if (key === 'grexlabs') {
    const reach = await readGrexCached({ env, now });
    if (reach && reach.reachable === false) {
      return {
        ok: false, provider: key, capped: false, rateLimited: false, blocked: true,
        reason: `blocked: ${reach.reason || 'GrexLabs is blocked from this IP'}`,
        blockedUntil: reach.until || null,
        ...reset,
      };
    }
  }
  const mKey = String(modelId ?? '').trim();
  return withState(env, now, (state) => {
    const route = routeStateFor(state, key, now);
    if (route.poolEmptyUntil) {
      return {
        ok: false, provider: key, capped: false, rateLimited: false, poolEmpty: true,
        reason: route.poolEmptyReason || 'pool out of credit (free tier exhausted); parked briefly',
        poolEmptyUntil: route.poolEmptyUntil,
        ...reset,
        resetsAt: route.poolEmptyUntil,
      };
    }
    if (route.capped) {
      return {
        ok: false, provider: key, capped: true, rateLimited: false,
        reason: route.cappedReason || dailyRequestReason(cfg, key),
        ...reset,
      };
    }
    if (cfg.dailyRequests && route.requests >= cfg.dailyRequests) {
      route.capped = true;
      route.cappedReason = dailyRequestReason(cfg, key);
      route.cappedAt = new Date(now).toISOString();
      return { ok: false, provider: key, capped: true, rateLimited: false, reason: route.cappedReason, ...reset };
    }
    if (cfg.dailyTokens && route.tokens >= cfg.dailyTokens) {
      route.capped = true;
      route.cappedReason = dailyTokenReason(cfg);
      route.cappedAt = new Date(now).toISOString();
      return { ok: false, provider: key, capped: true, rateLimited: false, reason: route.cappedReason, ...reset };
    }
    if (cfg.dailyInputTokens && route.inputTokens >= cfg.dailyInputTokens) {
      route.capped = true;
      route.cappedReason = `daily input token limit reached (${cfg.dailyInputTokens.toLocaleString('en-US')} tokens per UTC day; resets ${cfg.resetLabel})`;
      route.cappedAt = new Date(now).toISOString();
      return { ok: false, provider: key, capped: true, rateLimited: false, reason: route.cappedReason, ...reset };
    }
    if (cfg.dailyOutputTokens && route.outputTokens >= cfg.dailyOutputTokens) {
      route.capped = true;
      route.cappedReason = `daily output token limit reached (${cfg.dailyOutputTokens.toLocaleString('en-US')} tokens per UTC day; resets ${cfg.resetLabel})`;
      route.cappedAt = new Date(now).toISOString();
      return { ok: false, provider: key, capped: true, rateLimited: false, reason: route.cappedReason, ...reset };
    }
    if (cfg.hourlyInputTokens || cfg.hourlyOutputTokens) {
      const inputUsed = (route.hourly || []).reduce((n, e) => n + (Number(e.inputTokens) || 0), 0);
      const outputUsed = (route.hourly || []).reduce((n, e) => n + (Number(e.outputTokens) || 0), 0);
      if (cfg.hourlyInputTokens && inputUsed >= cfg.hourlyInputTokens) {
        return { ok: false, provider: key, capped: false, rateLimited: true, reason: hourlyTokenReason(cfg, 'input'), ...reset };
      }
      if (cfg.hourlyOutputTokens && outputUsed >= cfg.hourlyOutputTokens) {
        return { ok: false, provider: key, capped: false, rateLimited: true, reason: hourlyTokenReason(cfg, 'output'), ...reset };
      }
    }
    if (route.cooldownUntil) {
      const wait = Math.max(0, Date.parse(route.cooldownUntil) - now);
      return {
        ok: false, provider: key, capped: false, rateLimited: true,
        reason: route.cooldownReason || 'rate-limited (HTTP 429; try again shortly)',
        cooldownUntil: route.cooldownUntil,
        retryAfterMs: wait,
        ...reset,
        resetsAt: route.cooldownUntil,
      };
    }
    if (cfg.perMinute && route.minute.length >= cfg.perMinute) {
      const oldest = Math.min(...route.minute.map(Number).filter(Number.isFinite));
      const wait = Number.isFinite(oldest) ? Math.max(0, oldest + 60_000 - now) : 1000;
      return {
        ok: false, provider: key, capped: false, rateLimited: true,
        reason: `rate-limited (${cfg.perMinute} requests per minute limit; try again in a moment)`,
        retryAfterMs: wait,
        ...reset,
      };
    }
    route.requests += 1;
    if (mKey) {
      if (!route.models[mKey]) route.models[mKey] = freshModelCounter();
      route.models[mKey].requests += 1;
      route.models[mKey].lastAt = new Date(now).toISOString();
    }
    if (cfg.perMinute) route.minute.push(now);
    if (cfg.dailyRequests && route.requests >= cfg.dailyRequests) {
      // The limit request is allowed; mark the route at its cap so the next
      // caller sees it resting immediately until 00:00 UTC.
      route.capped = true;
      route.cappedReason = dailyRequestReason(cfg, key);
      route.cappedAt = new Date(now).toISOString();
    }
    return {
      ok: true, provider: key, noSignup: true,
      requests: route.requests,
      remaining: cfg.dailyRequests ? Math.max(0, cfg.dailyRequests - route.requests) : null,
      modelId: mKey || null,
      ...reset,
    };
  });
}

/**
 * Record estimated or provider-reported token use for a no-signup route.
 * Request caps are the hard daily gate; token totals feed the APIsFreeLLM
 * 10M-token/day cap, freeseek token quota and Vireonix's rolling hourly
 * token allowance.
 */
export async function recordNoSignupUsage(provider, { messages = [], reply = null, usage = null, env = process.env, now = Date.now(), modelId = null, answer = true } = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  if (!cfg) return null;
  const providerTokens = Number(usage?.total_tokens ?? usage?.totalTokens);
  let tokens = Number.isFinite(providerTokens) && providerTokens > 0 ? Math.round(providerTokens) : 0;
  let inputChars = 0;
  for (const m of Array.isArray(messages) ? messages : []) inputChars += String(m?.content ?? '').length;
  inputChars += String(reply?.text ?? '').length;
  const estimated = inputChars ? Math.ceil(inputChars / 4) : 0;
  if (!tokens) tokens = estimated;
  const promptTokens = Number(usage?.prompt_tokens ?? usage?.input_tokens ?? usage?.promptTokens);
  const completionTokens = Number(usage?.completion_tokens ?? usage?.output_tokens ?? usage?.completionTokens);
  let inputTokens = Number.isFinite(promptTokens) && promptTokens >= 0 ? Math.round(promptTokens) : 0;
  let outputTokens = Number.isFinite(completionTokens) && completionTokens >= 0 ? Math.round(completionTokens) : 0;
  if (!inputTokens && !outputTokens && estimated) {
    let msgChars = 0;
    for (const m of Array.isArray(messages) ? messages : []) msgChars += String(m?.content ?? '').length;
    inputTokens = msgChars ? Math.ceil(msgChars / 4) : 0;
    outputTokens = Math.max(0, Math.ceil(String(reply?.text ?? '').length / 4));
  }
  const countedAnswer = answer === true;
  if (!tokens && !inputTokens && !outputTokens && !countedAnswer) return null;
  const mKey = String(modelId ?? '').trim();
  return withState(env, now, (state) => {
    const route = routeStateFor(state, key, now);
    if (countedAnswer) {
      route.answers += 1;
      if (mKey) {
        if (!route.models[mKey]) route.models[mKey] = freshModelCounter();
        route.models[mKey].answers += 1;
      }
    }
    route.tokens += tokens;
    route.inputTokens += inputTokens;
    route.outputTokens += outputTokens;
    if (mKey) {
      if (!route.models[mKey]) route.models[mKey] = freshModelCounter();
      route.models[mKey].tokens += tokens;
      route.models[mKey].inputTokens += inputTokens;
      route.models[mKey].outputTokens += outputTokens;
    }
    if (inputTokens || outputTokens) {
      route.hourly.push({ at: now, inputTokens, outputTokens });
      if (route.hourly.length > 500) route.hourly = route.hourly.slice(-500);
    }
    if (cfg.dailyTokens && route.tokens >= cfg.dailyTokens) {
      route.capped = true;
      route.cappedReason = dailyTokenReason(cfg);
      route.cappedAt = new Date(now).toISOString();
    } else if (cfg.dailyInputTokens && route.inputTokens >= cfg.dailyInputTokens) {
      route.capped = true;
      route.cappedReason = `daily input token limit reached (${cfg.dailyInputTokens.toLocaleString('en-US')} tokens per UTC day; resets ${cfg.resetLabel})`;
      route.cappedAt = new Date(now).toISOString();
    } else if (cfg.dailyOutputTokens && route.outputTokens >= cfg.dailyOutputTokens) {
      route.capped = true;
      route.cappedReason = `daily output token limit reached (${cfg.dailyOutputTokens.toLocaleString('en-US')} tokens per UTC day; resets ${cfg.resetLabel})`;
      route.cappedAt = new Date(now).toISOString();
    }
    return {
      provider: key, tokens, totalTokens: route.tokens,
      answers: route.answers, countedAnswer,
      inputTokens, outputTokens,
      remainingTokens: cfg.dailyTokens ? Math.max(0, cfg.dailyTokens - route.tokens) : null,
    };
  });
}

/**
 * Record a verified real provider answer on a no-signup route without
 * pre-reserving it as an attempt. Used by the AI Horde GLM Steam filler:
 * Horde has no fixed daily cap, so only a usable answer from the real worker
 * increments the daily total (own `horde-glm-steam` row). Shared providers
 * still reserve their provider-level cap before any call; this helper never
 * bypasses a cap.
 */
export async function recordNoSignupAnswer(provider, {
  modelId = null, count = 1, tokens = 0, inputTokens = 0, outputTokens = 0,
  env = process.env, now = Date.now(),
} = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  if (!cfg) return null;
  const n = Math.max(1, Math.round(Number(count) || 1));
  const tok = Math.max(0, Math.round(Number(tokens) || 0));
  const inTok = Math.max(0, Math.round(Number(inputTokens) || 0));
  const outTok = Math.max(0, Math.round(Number(outputTokens) || 0));
  const mKey = String(modelId ?? '').trim();
  return withState(env, now, (state) => {
    const route = routeStateFor(state, key, now);
    route.requests += n;
    route.answers += n;
    route.tokens += tok;
    route.inputTokens += inTok;
    route.outputTokens += outTok;
    if (mKey) {
      if (!route.models[mKey]) route.models[mKey] = freshModelCounter();
      route.models[mKey].requests += n;
      route.models[mKey].answers += n;
      route.models[mKey].tokens += tok;
      route.models[mKey].inputTokens += inTok;
      route.models[mKey].outputTokens += outTok;
      route.models[mKey].lastAt = new Date(now).toISOString();
    }
    if (cfg.dailyRequests && route.requests >= cfg.dailyRequests) {
      route.capped = true;
      route.cappedReason = dailyRequestReason(cfg, key);
      route.cappedAt = new Date(now).toISOString();
    }
    return {
      provider: key, requests: route.requests, answers: route.answers, tokens: route.tokens,
      inputTokens: route.inputTokens, outputTokens: route.outputTokens,
      modelId: mKey || null, modelRequests: mKey ? route.models[mKey].requests : null,
      ...resetInfo(now),
    };
  });
}

/** Park a route briefly when its shared pool is out of credit (not a daily cap). */
export async function markNoSignupPoolEmpty(provider, { reason = null, ms = null, env = process.env, now = Date.now() } = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  if (!cfg) return null;
  const span = Number(ms) > 0 ? Math.round(Number(ms)) : Number(cfg.poolEmptyParkMs) > 0 ? Number(cfg.poolEmptyParkMs) : 30 * 60_000;
  return withState(env, now, (state) => {
    const route = routeStateFor(state, key, now);
    const until = Math.max(Date.parse(route.poolEmptyUntil || 0) || 0, now + span);
    route.poolEmptyUntil = new Date(until).toISOString();
    route.poolEmptyReason = String(reason || 'pool out of credit (free tier exhausted); parked briefly');
    return { provider: key, poolEmpty: true, capped: false, rateLimited: false, reason: route.poolEmptyReason, poolEmptyUntil: route.poolEmptyUntil, ...resetInfo(now), resetsAt: route.poolEmptyUntil };
  });
}

/** Rest a route until 00:00 UTC after the provider says its allowance is spent. */
export async function markNoSignupCapped(provider, { reason = null, env = process.env, now = Date.now() } = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  if (!cfg) return null;
  return withState(env, now, (state) => {
    const route = routeStateFor(state, key, now);
    route.capped = true;
    route.cappedReason = String(reason || dailyRequestReason(cfg, key));
    route.cappedAt = new Date(now).toISOString();
    return { provider: key, capped: true, reason: route.cappedReason, ...resetInfo(now) };
  });
}

/** Rest a route briefly after a transient rate limit; never sets the daily cap. */
export async function markNoSignupCooldown(provider, { reason = null, ms = NO_SIGNUP_COOLDOWN_DEFAULT_MS, env = process.env, now = Date.now() } = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  if (!cfg) return null;
  const span = Number(ms) > 0 ? Math.round(Number(ms)) : NO_SIGNUP_COOLDOWN_DEFAULT_MS;
  return withState(env, now, (state) => {
    const route = routeStateFor(state, key, now);
    const until = Math.max(Date.parse(route.cooldownUntil || 0) || 0, now + span);
    route.cooldownUntil = new Date(until).toISOString();
    route.cooldownReason = String(reason || 'rate-limited (HTTP 429; try again shortly)');
    return { provider: key, capped: false, rateLimited: true, reason: route.cooldownReason, cooldownUntil: route.cooldownUntil, resetsAt: route.cooldownUntil, ...resetInfo(now) };
  });
}

export function noSignupCapError(provider, info = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  const label = cfg?.label || 'Free route';
  const reason = String(info.reason || info.error || 'daily limit reached; resets 00:00 UTC');
  const capped = info.capped === true;
  const rateLimited = info.rateLimited === true;
  const poolEmpty = info.poolEmpty === true;
  const blocked = info.blocked === true;
  const message = blocked
    ? `${label} is ${reason.startsWith('blocked') ? reason : `blocked: ${reason}`}`
    : poolEmpty
      ? `${label}: ${reason.startsWith('pool out of credit') ? reason : `pool out of credit: ${reason}`}`
      : rateLimited
        ? `${reason.startsWith('rate-limited') ? reason : `rate-limited: ${reason}`}`
        : `capped: ${label} ${reason}`;
  const err = new Error(message);
  err.code = blocked ? 'NO_SIGNUP_BLOCKED' : poolEmpty ? 'NO_SIGNUP_POOL_EMPTY' : capped ? 'NO_SIGNUP_DAILY_CAP' : 'NO_SIGNUP_RATE_LIMIT';
  err.capped = capped;
  err.rateLimited = rateLimited;
  err.poolEmpty = poolEmpty;
  err.blocked = blocked;
  const verificationGate = /trial[_ ]verification|verification required|\bverify\b/i.test(reason);
  err.status = blocked || verificationGate ? 403 : poolEmpty ? 402 : 429;
  err.retryable = false;
  err.provider = key;
  if (info.resetsAt) err.resetsAt = info.resetsAt;
  if (info.poolEmptyUntil) err.poolEmptyUntil = info.poolEmptyUntil;
  if (info.blockedUntil) err.blockedUntil = info.blockedUntil;
  return err;
}

function abliteratedVerifyReason(status = null) {
  return `trial verification required${status ? ` (HTTP ${status})` : ''}; verify in the Playground at https://abliteratedai.io/playground or use a personal key`;
}

/** Plain-language reason for one failed no-signup attempt, built only from
 *  trusted local categories and our own error prefixes — never raw upstream
 *  text. */
export function noSignupFailureReason(attempt) {
  if (!attempt || !isNoSignupProvider(attempt.provider)) return null;
  const error = String(attempt.error ?? '');
  const provider = String(attempt.provider).trim().toLowerCase();
  if (attempt.promptLengthGate || attempt.error?.promptLengthGate
      || attempt.error?.code === 'ABLITERATED_PROMPT_TOO_LONG'
      || /AbliteratedAI trial refuses prompts longer than/i.test(error)) {
    const exact = /AbliteratedAI trial refuses prompts longer than[\s\S]*?Shrink the prompt or use another route\.?/i.exec(error)?.[0];
    if (exact) return exact;
    const chars = attempt.promptChars ?? attempt.error?.promptChars ?? 0;
    return abliteratedPromptTooLongMessage(chars);
  }
  if (attempt.cloudflareChallenge || /cloudflare|challenge page|just a moment/i.test(error)) {
    return 'Cloudflare challenge page (route blocked)';
  }
  if (attempt.blocked || /blocked from this ip|^blocked:|grex_blocked|no_signup_blocked/i.test(error)) {
    return 'blocked from this IP (route skipped fast; use the phone IP or retry later)';
  }
  if (attempt.poolEmpty || /pool out of credit|free_tier_exhausted|run out of credit|out of credit/i.test(error)) {
    return 'pool out of credit (free tier exhausted); parked briefly';
  }
  if (attempt.capped || /^capped:|\bcapped\b|daily (?:limit|cap|allowance)|daily token limit|verification|credits? (?:are )?(?:spent|exhausted)|budget/i.test(error)) {
    if (/verification|verify/i.test(error)) {
      return provider === 'abliteratedai'
        ? abliteratedVerifyReason(403)
        : 'verification required; verify with the provider or use another route';
    }
    if (provider === 'abliteratedai') return FREE_UNCENSORED_POOL_OUT_LINE;
    if (provider === 'apiaifree' && /token/i.test(error)) return 'daily token limit reached (resets 00:00 UTC)';
    const limit = NO_SIGNUP_ROUTES[provider]?.dailyRequests;
    return limit
      ? `daily limit reached (${limit.toLocaleString('en-US')} requests/day; resets 00:00 UTC)`
      : 'daily limit reached (resets 00:00 UTC)';
  }
  if (attempt.rateLimited || /^rate-limited|per minute|minute limit/i.test(error)) {
    const perMinute = NO_SIGNUP_ROUTES[provider]?.perMinute;
    return perMinute
      ? `rate-limited (${perMinute}/minute; try again shortly)`
      : 'rate-limited (HTTP 429; try again shortly)';
  }
  if (/\b429\b|too many requests|rate.?limit|quota/i.test(error)) return 'rate-limited (HTTP 429)';
  if (/\b(?:fetch failed|network error|connection refused|connection failed|econnrefused|econnreset|enotfound|eai_again|socket hang up|dns|offline)\b/i.test(error)) return 'network unreachable';
  if (/timed? out|timeout|route wait limit reached/i.test(error)) return 'timed out';
  if (/\b(?:500|502|503|504)\b|service unavailable|bad gateway/i.test(error)) return 'server error';
  if (/\b401\b|unauthorized|invalid api key|invalid token/i.test(error)) return 'access refused (HTTP 401)';
  if (/\b403\b|forbidden|access denied/i.test(error)) return 'access refused (HTTP 403)';
  if (/\b400\b|bad request|invalid model|unknown model|model not found/i.test(error)) return 'request rejected (HTTP 400)';
  if (/empty reply|blank reply|unusable reply|truncated reply/i.test(error)) return 'empty or unusable reply';
  return 'route failed';
}

/** One plain line naming every no-signup route tried and why it failed. */
export function noSignupAllOutLine(attempts) {
  const allFailed = (Array.isArray(attempts) ? attempts : []).filter((a) => a && !a.ok && !a.skipped);
  const free = allFailed.filter((a) => isNoSignupProvider(a.provider));
  if (!free.length) return null;
  const byRoute = new Map();
  for (const attempt of free) {
    const provider = String(attempt.provider).trim().toLowerCase();
    const cfg = NO_SIGNUP_ROUTES[provider];
    const model = String(attempt.modelId ?? '').trim();
    const key = `${provider}/${model}`;
    if (!byRoute.has(key)) {
      byRoute.set(key, {
        label: cfg?.label || 'Free route',
        model,
        reason: noSignupFailureReason(attempt),
      });
    }
  }
  const parts = [...byRoute.values()].map(({ label, model, reason }) =>
    model ? `${label} (${model}) — ${reason}` : `${label} — ${reason}`);
  const everyTriedIsFree = free.length === allFailed.length;
  return `${everyTriedIsFree ? 'All free routes are out right now' : 'Free routes tried'}: ${parts.join('; ')}.`;
}

export async function noSignupCapsSnapshot({ env = process.env, now = Date.now() } = {}) {
  const state = await readState(noSignupStateFile(env), now);
  const reset = resetInfo(now);
  const grexReach = await readGrexCached({ env, now });
  return Object.keys(NO_SIGNUP_ROUTES).map((provider) => {
    const cfg = NO_SIGNUP_ROUTES[provider];
    const route = routeStateFor(state, provider, now);
    const coolingDown = Boolean(route.cooldownUntil && Date.parse(route.cooldownUntil) > now);
    const poolEmpty = Boolean(route.poolEmptyUntil && Date.parse(route.poolEmptyUntil) > now);
    const blocked = provider === 'grexlabs' && Boolean(grexReach && grexReach.reachable === false);
    const blockedReason = blocked ? `blocked: ${grexReach.reason || 'GrexLabs is blocked from this IP'}` : null;
    return {
      provider,
      label: cfg.label,
      requests: route.requests,
      answers: route.answers,
      dailyRequests: cfg.dailyRequests,
      tokens: route.tokens,
      dailyTokens: cfg.dailyTokens,
      inputTokens: route.inputTokens,
      outputTokens: route.outputTokens,
      dailyInputTokens: cfg.dailyInputTokens || null,
      dailyOutputTokens: cfg.dailyOutputTokens || null,
      models: route.models,
      capped: route.capped || (cfg.dailyRequests ? route.requests >= cfg.dailyRequests : false),
      coolingDown,
      cooldownUntil: coolingDown ? route.cooldownUntil : null,
      poolEmpty,
      poolEmptyUntil: poolEmpty ? route.poolEmptyUntil : null,
      blocked,
      blockedReason,
      blockedUntil: blocked ? (grexReach.until || null) : null,
      reason: blockedReason || (poolEmpty ? route.poolEmptyReason : null) || route.cappedReason || (coolingDown ? route.cooldownReason : null),
      ...reset,
    };
  });
}

/** Reset local cap counters (tests and owner recovery); never touches provider state. */
export async function resetNoSignupCaps({ env = process.env, now = Date.now() } = {}) {
  const file = noSignupStateFile(env);
  const state = normalizeState(freshState(now), now);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  return { ok: true, file };
}

/** True when a body is a Cloudflare browser challenge/interstitial, not JSON. */
export function isCloudflareChallenge(status, body) {
  const text = String(body ?? '');
  if (!text) return false;
  if (/just a moment\.\.\.|checking your browser before accessing|cf-chl-|challenge-platform|cloudflare ray id|attention required!\s*\|\s*cloudflare/i.test(text)) return true;
  if (/<html[\s>]/i.test(text) && /cloudflare|challenge/i.test(text)) return true;
  return false;
}

export function cloudflareChallengeError(label = 'the provider', status = 403) {
  const err = new Error(`${label} returned a Cloudflare challenge page (HTTP ${status || 403}) instead of a model answer. The route is blocked right now; try another route or retry later.`);
  err.code = 'CLOUDFLARE_CHALLENGE';
  err.routeFailure = 'cloudflare-challenge';
  err.cloudflareChallenge = true;
  err.status = Number(status) || 403;
  err.retryable = false;
  return err;
}

/** True only when a provider error means its daily allowance/verification is spent. */
export function shouldRestNoSignupOnError(provider, err) {
  const key = String(provider ?? '').trim().toLowerCase();
  if (!NO_SIGNUP_ROUTES[key]) return false;
  if (err?.cloudflareChallenge || err?.routeFailure === 'cloudflare-challenge') return false;
  if (err?.blocked || err?.code === 'GREX_BLOCKED' || err?.code === 'NO_SIGNUP_BLOCKED' || err?.routeFailure === 'blocked') return false;
  if (err?.poolEmpty || err?.code === 'NO_SIGNUP_POOL_EMPTY') return false;
  // A payload-size rejection is not a spent daily cap: skip the route for
  // this step only, never rest it until 00:00 UTC.
  if (Number(err?.status ?? err?.statusCode) === 413 || err?.code === 'PAYLOAD_TOO_LARGE') return false;
  // AbliteratedAI's 403 on a long request is a prompt-length gate, not a
  // daily cap. Only that request failed; short prompts still work today.
  if (err?.promptLengthGate === true || err?.code === 'ABLITERATED_PROMPT_TOO_LONG'
      || /AbliteratedAI trial refuses prompts longer than/i.test(String(err?.message ?? err ?? ''))) return false;
  if (err?.code === 'NO_SIGNUP_RATE_LIMIT' || err?.rateLimited === true) return false;
  if (err?.code === 'NO_SIGNUP_DAILY_CAP' || err?.capped === true) return true;
  const text = `${err?.status ?? ''} ${err?.message ?? ''}`.toLowerCase();
  // freeseek's shared pool out of credit is a short park, not a day cap.
  if (key === 'freeseek' && /free_tier_exhausted|pool out of credit|run out of credit|free tier has run out of credit/i.test(text)) return false;
  if (key === 'vireonix' && Number(err?.status ?? err?.statusCode) === 429) return false;
  if (/\b(?:401|403|404)\b/.test(text) && key === 'abliteratedai' && /verif|credit|budget|quota|trial[_ ](?:verif|credit|budget|allowance|limit|quota|requests?|exhaust)/i.test(text)) return true;
  if (/trial_verification_required|trial verification required/i.test(text)) return true;
  // A day rest needs a clear daily-cap/verification/credits signal. A plain
  // 429 or generic quota reply is only a short cooldown.
  if (/verification|verify|daily (?:limit|cap|quota|allowance|budget)|per utc day|per day|requests? per (?:utc )?day|tokens? per (?:utc )?day|credits? (?:are )?(?:spent|exhausted)|budget (?:spent|exhausted|exceeded)|allowance (?:spent|exhausted)|trial (?:credits?|budget|allowance)|free uncensored pool is out/i.test(text)) {
    return true;
  }
  return false;
}

/** True for a plain transient rate-limit answer (HTTP 429 / too many requests). */
export function isNoSignupTransientRateLimit(provider, err) {
  const key = String(provider ?? '').trim().toLowerCase();
  if (!NO_SIGNUP_ROUTES[key]) return false;
  if (err?.cloudflareChallenge || err?.routeFailure === 'cloudflare-challenge') return false;
  if (err?.blocked || err?.code === 'GREX_BLOCKED' || err?.code === 'NO_SIGNUP_BLOCKED' || err?.routeFailure === 'blocked') return false;
  if (err?.poolEmpty || err?.code === 'NO_SIGNUP_POOL_EMPTY') return false;
  if (err?.code === 'NO_SIGNUP_DAILY_CAP' || err?.capped === true) return false;
  const poolText = String(err?.message ?? '');
  if (key === 'freeseek' && /free_tier_exhausted|pool out of credit|run out of credit|free tier has run out of credit/i.test(poolText)) return false;
  if (shouldRestNoSignupOnError(key, err)) return false;
  if (err?.code === 'NO_SIGNUP_RATE_LIMIT' || err?.rateLimited === true) return true;
  const status = Number(err?.status ?? err?.statusCode);
  if (status === 429 || status === 402) return true;
  const text = String(err?.message ?? '');
  return /\b429\b|too many requests|rate.?limit|per.?minute|minute limit|quota|limit (?:reached|exceeded)|exceeded .*(?:quota|limit)/i.test(text) && !/verification|verify|daily (?:limit|cap|allowance|quota)|credit|budget|exhausted|per (?:utc )?day/i.test(text);
}

export function providerRestReason(provider, err) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  const status = Number(err?.status) || null;
  const text = String(err?.message ?? '');
  if (err?.code === 'PAYLOAD_TOO_LARGE' || status === 413 || /payload too large|request (?:is )?(?:larger|too large)|exceeds? .*payload|too large/i.test(text)) {
    const limit = cfg?.maxPayloadBytes ? `${Math.round(cfg.maxPayloadBytes / 1024)} KB ` : '';
    return `prompt is over ${cfg?.label || key}'s ${limit}payload limit; route skipped`;
  }
  if (err?.blocked || err?.code === 'GREX_BLOCKED' || err?.code === 'NO_SIGNUP_BLOCKED') {
    return `blocked from this IP${status ? ` (HTTP ${status})` : ''}; route skipped fast, use the phone IP or retry later`;
  }
  if (err?.poolEmpty || err?.code === 'NO_SIGNUP_POOL_EMPTY' || (key === 'freeseek' && /free_tier_exhausted|pool out of credit|run out of credit/i.test(text))) {
    return `pool out of credit (free tier exhausted)${status ? ` (HTTP ${status})` : ''}; parked briefly, try again later`;
  }
  if (isNoSignupTransientRateLimit(key, err)) {
    if (key === 'vireonix') return `rate-limited${status ? ` (HTTP ${status})` : ''}; Retry-After header cooldown; try again shortly`;
    return `rate-limited${status ? ` (HTTP ${status})` : ''}; try again shortly`;
  }
  if (err?.promptLengthGate === true || err?.code === 'ABLITERATED_PROMPT_TOO_LONG'
      || /AbliteratedAI trial refuses prompts longer than/i.test(text)) {
    const parsed = Number((text.match(/this one was ([\d,]+)/i)?.[1] || '').replace(/,/g, '')) || 0;
    const chars = err?.promptChars ?? parsed;
    return abliteratedPromptTooLongMessage(chars);
  }
  if (/verification|verify/i.test(text)) {
    return key === 'abliteratedai'
      ? abliteratedVerifyReason(status)
      : `verification required${status ? ` (HTTP ${status})` : ''}; verify with the provider or use another route`;
  }
  if (key === 'abliteratedai') {
    return `free uncensored pool is out for now${status ? ` (HTTP ${status})` : ''}; returns at 00:00 UTC`;
  }
  if (key === 'apiaifree' && /token/i.test(text)) {
    return `provider token allowance spent${status ? ` (HTTP ${status})` : ''}; resets 00:00 UTC`;
  }
  return `daily limit reached${status ? ` (HTTP ${status})` : ''}; resets 00:00 UTC`;
}
