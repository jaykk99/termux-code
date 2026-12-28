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
    resetLabel: RESET_LABEL,
  }),
  ovh: Object.freeze({
    label: 'OVH AI Endpoints',
    displayName: 'OVH AI Endpoints',
    fallbackOnly: true,
    dailyRequests: null,
    dailyTokens: null,
    perMinute: 2,
    maxPayloadBytes: 2 * 1024 * 1024,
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

export function noSignupStateFile(env = process.env) {
  if (env?.TERMUX_CODE_NO_SIGNUP_CAPS_FILE) return env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
  const home = env?.HOME || os.homedir();
  return path.join(home, '.termux-code', 'no-signup-caps.json');
}

function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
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
    tokens: 0,
    capped: false,
    cappedReason: null,
    cappedAt: null,
    cooldownUntil: null,
    cooldownReason: null,
    minute: [],
  };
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
    route.tokens = Math.max(0, Number(route.tokens) || 0);
    route.capped = route.capped === true;
    route.cappedReason = typeof route.cappedReason === 'string' ? route.cappedReason : null;
    route.cappedAt = typeof route.cappedAt === 'string' ? route.cappedAt : null;
    route.cooldownUntil = typeof route.cooldownUntil === 'string' ? route.cooldownUntil : null;
    route.cooldownReason = typeof route.cooldownReason === 'string' ? route.cooldownReason : null;
    const cutoff = now - 60_000;
    route.minute = Array.isArray(route.minute)
      ? route.minute.map(Number).filter((t) => Number.isFinite(t) && t > cutoff && t <= now).slice(-120)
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
  return `daily token limit reached (${cfg.dailyTokens.toLocaleString('en-US')} tokens per UTC day; resets ${cfg.resetLabel})`;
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
  if (route.cooldownUntil) {
    const until = Date.parse(route.cooldownUntil);
    if (!Number.isFinite(until) || until <= now) {
      route.cooldownUntil = null;
      route.cooldownReason = null;
    }
  }
  return route;
}

/**
 * Reserve one request on a no-signup route for the current UTC day.
 * Returns {ok:true, ...} when the request may be sent, or
 * {ok:false, capped:true|rateLimited:true, reason} when the route must rest.
 */
export async function reserveNoSignupCall(provider, { env = process.env, now = Date.now() } = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  if (!cfg) return { ok: true, provider: key, noSignup: false };
  return withState(env, now, (state) => {
    const route = routeStateFor(state, key, now);
    const reset = resetInfo(now);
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
    if (route.cooldownUntil) {
      return {
        ok: false, provider: key, capped: false, rateLimited: true,
        reason: route.cooldownReason || 'rate-limited (HTTP 429; try again shortly)',
        cooldownUntil: route.cooldownUntil,
        ...reset,
        resetsAt: route.cooldownUntil,
      };
    }
    if (cfg.perMinute && route.minute.length >= cfg.perMinute) {
      return {
        ok: false, provider: key, capped: false, rateLimited: true,
        reason: `rate-limited (${cfg.perMinute} requests per minute limit; try again in a moment)`,
        ...reset,
      };
    }
    route.requests += 1;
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
      ...reset,
    };
  });
}

/**
 * Record estimated or provider-reported token use for a no-signup route.
 * Request caps are the hard daily gate; token totals feed the APIsFreeLLM
 * 10M-token/day cap and plain status lines.
 */
export async function recordNoSignupUsage(provider, { messages = [], reply = null, usage = null, env = process.env, now = Date.now() } = {}) {
  const key = String(provider ?? '').trim().toLowerCase();
  const cfg = NO_SIGNUP_ROUTES[key];
  if (!cfg) return null;
  const providerTokens = Number(usage?.total_tokens ?? usage?.totalTokens);
  let tokens = Number.isFinite(providerTokens) && providerTokens > 0 ? Math.round(providerTokens) : 0;
  if (!tokens) {
    let chars = 0;
    for (const m of Array.isArray(messages) ? messages : []) {
      chars += String(m?.content ?? '').length;
    }
    chars += String(reply?.text ?? '').length;
    tokens = Math.ceil(chars / 4);
  }
  if (!tokens) return null;
  return withState(env, now, (state) => {
    const route = routeStateFor(state, key, now);
    route.tokens += tokens;
    if (cfg.dailyTokens && route.tokens >= cfg.dailyTokens) {
      route.capped = true;
      route.cappedReason = dailyTokenReason(cfg);
      route.cappedAt = new Date(now).toISOString();
    }
    return { provider: key, tokens, totalTokens: route.tokens, remainingTokens: cfg.dailyTokens ? Math.max(0, cfg.dailyTokens - route.tokens) : null };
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
  const message = rateLimited
    ? `${reason.startsWith('rate-limited') ? reason : `rate-limited: ${reason}`}`
    : `capped: ${label} ${reason}`;
  const err = new Error(message);
  err.code = capped ? 'NO_SIGNUP_DAILY_CAP' : 'NO_SIGNUP_RATE_LIMIT';
  err.capped = capped;
  err.rateLimited = rateLimited;
  err.status = 429;
  err.retryable = false;
  err.provider = key;
  if (info.resetsAt) err.resetsAt = info.resetsAt;
  return err;
}

/** Plain-language reason for one failed no-signup attempt, built only from
 *  trusted local categories and our own error prefixes — never raw upstream
 *  text. */
export function noSignupFailureReason(attempt) {
  if (!attempt || !isNoSignupProvider(attempt.provider)) return null;
  const error = String(attempt.error ?? '');
  const provider = String(attempt.provider).trim().toLowerCase();
  if (attempt.cloudflareChallenge || /cloudflare|challenge page|just a moment/i.test(error)) {
    return 'Cloudflare challenge page (route blocked)';
  }
  if (attempt.capped || /^capped:|\bcapped\b|daily (?:limit|cap|allowance)|daily token limit|verification|credits? (?:are )?(?:spent|exhausted)|budget/i.test(error)) {
    if (/verification|verify/i.test(error)) {
      return provider === 'abliteratedai'
        ? 'trial verification required (verify in the Playground or use a personal key); route rests until 00:00 UTC'
        : 'verification required (rests until 00:00 UTC)';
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
  return Object.keys(NO_SIGNUP_ROUTES).map((provider) => {
    const cfg = NO_SIGNUP_ROUTES[provider];
    const route = routeStateFor(state, provider, now);
    const coolingDown = Boolean(route.cooldownUntil && Date.parse(route.cooldownUntil) > now);
    return {
      provider,
      label: cfg.label,
      requests: route.requests,
      dailyRequests: cfg.dailyRequests,
      tokens: route.tokens,
      dailyTokens: cfg.dailyTokens,
      capped: route.capped || (cfg.dailyRequests ? route.requests >= cfg.dailyRequests : false),
      coolingDown,
      cooldownUntil: coolingDown ? route.cooldownUntil : null,
      reason: route.cappedReason || (coolingDown ? route.cooldownReason : null),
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
  // A payload-size rejection is not a spent daily cap: skip the route for
  // this step only, never rest it until 00:00 UTC.
  if (Number(err?.status ?? err?.statusCode) === 413 || err?.code === 'PAYLOAD_TOO_LARGE') return false;
  if (err?.code === 'NO_SIGNUP_RATE_LIMIT' || err?.rateLimited === true) return false;
  if (err?.code === 'NO_SIGNUP_DAILY_CAP' || err?.capped === true) return true;
  const text = `${err?.status ?? ''} ${err?.message ?? ''}`.toLowerCase();
  if (/\b(?:401|403|404)\b/.test(text) && key === 'abliteratedai' && /verif|credit|budget|quota|trial/i.test(text)) return true;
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
  if (err?.code === 'NO_SIGNUP_DAILY_CAP' || err?.capped === true) return false;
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
  if (isNoSignupTransientRateLimit(key, err)) {
    return `rate-limited${status ? ` (HTTP ${status})` : ''}; try again shortly`;
  }
  if (/verification|verify/i.test(text)) {
    return key === 'abliteratedai'
      ? `trial verification required${status ? ` (HTTP ${status})` : ''}; verify in the Playground or use a personal key; route rests until 00:00 UTC`
      : `verification required${status ? ` (HTTP ${status})` : ''}; resets 00:00 UTC`;
  }
  if (key === 'abliteratedai') {
    return `free uncensored pool is out for now${status ? ` (HTTP ${status})` : ''}; returns at 00:00 UTC`;
  }
  if (key === 'apiaifree' && /token/i.test(text)) {
    return `provider token allowance spent${status ? ` (HTTP ${status})` : ''}; resets 00:00 UTC`;
  }
  return `daily limit reached${status ? ` (HTTP ${status})` : ''}; resets 00:00 UTC`;
}
