/**
 * Public guest chat: the uncensored model with no sign-in and no account.
 *
 * The guest endpoint (app/api/guest/chat) routes through the same free
 * keyless backend chain the CLI uses — AI Horde (uncensored workers) first,
 * then Kilo's live free list — and nothing that needs a key. Two rules keep
 * a public, unauthenticated endpoint from burning one backend's free limit
 * or Jay's keys:
 *
 *   1. Rotation: inside one guest session the backend switches every 5
 *      user turns. The server keeps no session store (Pages Functions are
 *      stateless), so the rotation is derived from what the client sends:
 *      the session id it got back plus the number of user turns in the
 *      message history. A fresh session also starts on a different backend
 *      per session id, so load spreads even before anyone rotates.
 *   2. Keyless by default: the default chain is built only from keyless
 *      sources, and completions run with an empty env, so no API key is
 *      ever sent even if one happens to be set in the deployment
 *      environment. Venice's API is NOT keyless — verified live
 *      2026-12-02: POST /api/v1/chat/completions with no key returns HTTP
 *      402 with an x402 payment demand (USDC on Base/Solana), and the docs
 *      say auth is "API key or x402 wallet". A key needs a Venice account
 *      (free to create, no card) and every call is pay-per-use at published
 *      rates (venice-uncensored-1-2: $0.20 in / $0.90 out per 1M tokens); a
 *      free account gets no bundled API allowance. No key is provided or
 *      asked for by this app. The opt-in GUEST_VENICE_ENABLED=1 +
 *      VENICE_API_KEY path exists only for a deployer who supplies their own
 *      key; it stays off by default and must not be presented as something
 *      to turn on later. The venice.ai/chat
 *      web app itself does allow guest use with no account (10 text
 *      prompts/day on Free), and since 2026-12-09 it IS callable
 *      server-side — but only through a real browser: the venice-guest
 *      Worker (workers/venice-guest) mints the guest in Cloudflare
 *      Browser Rendering and chats on the page. That is a separate
 *      provider, not a guest-chain rung: it is slow (~1 min/call), the
 *      budget is about 8 prompts/day on the Worker's egress IP, and a
 *      spent budget answers capped so the chain fails over. It is on by
 *      default since 2026-12-09 (Rocket: "U set it") with the Worker URL
 *      baked in; VENICE_GUEST_ENDPOINT overrides the URL. There is no
 *      identity rotation to dodge the cap: one egress IP, one budget,
 *      a cap is a cap. LLM7's
 *      uncensored entry is likewise NOT in the chain: it needs an
 *      LLM7_API_KEY, so it is not keyless.
 *
 * Failover walks the rotated chain forward on any failure (error, 429,
 * timeout) or a blank generation — the same walk the CLI's failover chain
 * does. Refusal-like text is returned unchanged as the model's answer.
 * One exception, mirroring the CLI: a provider-wide denial ends the
 * whole provider family for the turn instead of burning every model on it.
 * Horde answers 403 TimeoutIP when the server's egress IP is in timeout —
 * an IP-level block, not a per-model failure — so the first TimeoutIP
 * proves the remaining Horde models would fail identically, and they are
 * recorded as skips (never called), not failures.
 * The attempt record is returned so a client can see exactly which hop
 * answered and which ones failed.
 */

import { fetchHordeLiveModels, fetchKiloModels, PROVIDERS, hordeQueueSkipReason, directModels } from './models.mjs';
import { isUnusableReply } from './failover.mjs';
import { VENICE_GUEST_UNRESTRICTED_MODEL } from './venice-guest-models.mjs';

/** User turns on one backend before the session rotates to the next. */
export const GUEST_ROTATE_EVERY = 5;
/** Guest replies are capped well under the CLI's 4096-token budget. */
export const GUEST_MAX_REPLY_CHARS = 8192;
/** Best-effort per-IP abuse cap (per isolate; see createGuestRateLimiter). */
export const GUEST_RATE_WINDOW_MS = 10 * 60 * 1000;
export const GUEST_RATE_MAX = 30;
/** A client-supplied session id longer than this is ignored, not trusted. */
export const GUEST_MAX_SESSION_ID_CHARS = 128;
/**
 * The Venice model the guest endpoint uses when Venice is opted in.
 * Verified present in Venice's live keyless /api/v1/models on 2026-12-02.
 * Pay-per-use: $0.20 in / $0.90 out per 1M tokens (Venice pricing page,
 * read 2026-10-27 by an independent review of the official page).
 */
export const GUEST_VENICE_MODEL_ID = VENICE_GUEST_UNRESTRICTED_MODEL;
/** Explicit opt-in flag: Venice joins the guest chain only when this is '1'. */
export const GUEST_VENICE_ENABLED_ENV = 'GUEST_VENICE_ENABLED';

/**
 * Venice is available to guests only when the deployer opted in AND a key
 * is present. Either one alone is not enough: a stray VENICE_API_KEY in the
 * environment must never open guest spending, and the flag without a key
 * cannot complete anything.
 */
export function veniceGuestEnabled(env = process.env) {
  const e = env || {};
  return (
    e[GUEST_VENICE_ENABLED_ENV] === '1' &&
    typeof e.VENICE_API_KEY === 'string' &&
    e.VENICE_API_KEY.trim() !== ''
  );
}

/** The Venice chain entry: first when opted in, never in the default chain. */
export function veniceModel() {
  const cfg = PROVIDERS.venice;
  const entry = (cfg.models || []).find((m) => m.id === GUEST_VENICE_MODEL_ID) || cfg.models?.[0];
  return {
    id: entry?.id || GUEST_VENICE_MODEL_ID,
    label: entry?.label || 'Venice Uncensored',
    provider: 'venice',
    providerLabel: cfg.label,
    source: 'direct',
    free: false,
    auth: cfg.auth,
    url: cfg.url,
    needsKey: true,
  };
}

/** FNV-1a 32-bit hash: deterministic spread of sessions across backends. */
export function hashSessionId(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < String(id).length; i++) {
    h ^= String(id).charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Rotation number for a conversation: 0 for turns 1-5, 1 for 6-10, ... */
export function guestRotation(turns) {
  const t = Math.max(1, Number(turns) || 1);
  return Math.floor((t - 1) / GUEST_ROTATE_EVERY);
}

/**
 * Where in the chain this request starts: a per-session offset (so fresh
 * sessions spread across backends) plus the rotation for its turn count.
 */
export function guestStartIndex({ sessionId, turns, chainLength }) {
  if (!chainLength) return 0;
  const offset = sessionId ? hashSessionId(sessionId) % chainLength : 0;
  return (offset + guestRotation(turns)) % chainLength;
}

/** The chain reordered to start at `startIndex`, wrapping around. */
export function rotateChain(chain, startIndex) {
  const list = [...(chain || [])];
  if (!list.length) return list;
  const at = ((startIndex % list.length) + list.length) % list.length;
  return [...list.slice(at), ...list.slice(0, at)];
}

/** User turns in a sanitized message array. */
export function countUserTurns(messages) {
  return (messages || []).filter((m) => m?.role === 'user').length;
}

/** A fresh guest session id. The client sends it back on later turns. */
export function newSessionId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Accept a client-supplied session id, or null when it is not usable. */
export function cleanSessionId(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > GUEST_MAX_SESSION_ID_CHARS) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(value)) return null;
  return value;
}

function hordeAnyModel() {
  const cfg = PROVIDERS.horde;
  return {
    id: 'any',
    label: 'Any uncensored worker online (auto)',
    provider: 'horde',
    providerLabel: cfg.label,
    source: 'direct',
    free: true,
    auth: cfg.auth,
    url: cfg.url,
  };
}

/**
 * Why the whole guest chain failed, in plain words the route can show the
 * caller. Horde answers 403 TimeoutIP when it has put the server's egress
 * IP in timeout for abuse prevention — the Pages Functions egress IPs have
 * been in that state since at least Dec 1, 2026, so every Horde attempt
 * from the deployed site fails before it is even queued. That is not a
 * quota the caller can wait out and not a bug in the chain: the same
 * request from the CLI on the caller's own machine works, because it
 * leaves from the caller's own IP. Returns null when the attempts do not
 * point at a known cause.
 */
export function guestFailureHint(attempts) {
  const failed = (attempts || []).filter((a) => a && !a.ok);
  if (!failed.length) return null;
  if (failed.some((a) => /timeoutip/i.test(String(a.error || '')))) {
    return 'AI Horde has put this server’s IP in timeout (abuse prevention), so no keyless backend can answer from the deployed site right now. The CLI on your own machine works — it calls Horde from your IP, not this server’s — or wait for the timeout to clear.';
  }
  return null;
}

/**
 * The guest chain, Horde first — Venice first when opted in. Live lists
 * are best-effort: a Horde status feed that will not answer (or lists no
 * uncensored workers) falls back to the static 'any' entry, and a Kilo
 * list with no uncensored free model contributes nothing — the chain still
 * works. The Hugging Face pool used to be last, but it was removed
 * 2026-12-08: api-inference.huggingface.co answers 530 (error 1016) on
 * every keyless call, so the leg only burned six attempts per turn and
 * never answered. Kilo's live free list likewise carries no
 * uncensored-lineage model today (checked 2026-12-08: ten :free ids, all
 * aligned), so it contributes nothing until one appears — the live list
 * is the source of truth and a new free uncensored entry flows in on its
 * own. Venice joins only via veniceGuestEnabled()
 * (GUEST_VENICE_ENABLED=1 + VENICE_API_KEY); see the header comment for
 * why it is never in the default chain.
 *
 * The chain membership is cached for 60s (module-level, per isolate) so a
 * chat turn does not pay two catalogue fetches every time; the rotation
 * itself is computed per request from the session and turn count.
 */
const CHAIN_CACHE_TTL_MS = 60_000;
let chainCache = null;

export function clearGuestChainCache() {
  chainCache = null;
}

export async function guestChain(env = process.env, deps = {}) {
  const now = Date.now();
  // The cache is keyed on the Venice opt-in state, so flipping the flag
  // (or adding/removing the key) takes effect on the next call instead of
  // serving a stale keyless chain for up to a minute.
  const cacheKey = veniceGuestEnabled(env) ? 'venice' : 'keyless';
  if (chainCache && chainCache.key === cacheKey && now - chainCache.at < CHAIN_CACHE_TTL_MS) {
    return chainCache.chain;
  }
  const chain = [];
  if (cacheKey === 'venice') chain.push(veniceModel());
  // Inferway guest first: proven keyless 1-4s front rung (Dec 24),
  // ahead of Horde queue. Text protocol, 429 parks in walk.
  if (!deps.noInferway) {
    const inferway = (deps.directModels ?? directModels)({}).filter((m) => m.provider === 'inferway');
    chain.push(...inferway.slice(0, 1));
  }
  const fetchHorde = deps.fetchHordeLiveModels ?? fetchHordeLiveModels;
  const fetchKilo = deps.fetchKiloModels ?? fetchKiloModels;
  const [hordeLive, kiloLive] = await Promise.all([
    fetchHorde(env).catch(() => []),
    fetchKilo().catch(() => []),
  ]);
  const live = Array.isArray(hordeLive) ? hordeLive : [];
  // Skip workers whose live queue is too long (queued > 100 or eta > 60s)
  // instead of sending calls into a long Horde queue. If the feed lists
  // workers but every one is too busy, leave Horde out so the chain goes
  // straight to Kilo/Venice; keep the `any` fallback only when the feed
  // itself gave no worker rows (unavailable/empty).
  // Tier-aware slice: biggest proven rungs first, not first-4-by-eta
  // weak rungs. Jobs>0 answer evidence breaks ties.
  const workers = live.filter((m) => !hordeQueueSkipReason(m))
    .sort((a, b) => (b.params ?? 0) - (a.params ?? 0)
      || (Number(b.jobs) > 0) - (Number(a.jobs) > 0)
      || (a.eta ?? 999) - (b.eta ?? 999))
    .slice(0, 4);
  if (workers.length) chain.push(...workers);
  else if (!live.length) chain.push(hordeAnyModel());
  chain.push(...(Array.isArray(kiloLive) ? kiloLive : []));
  chainCache = { at: now, key: cacheKey, chain };
  return chain;
}

/**
 * A provider-wide denial: an error that proves the whole provider, not
 * just one model, cannot answer this turn. Horde's 403 TimeoutIP is an
 * IP-level abuse-prevention block — every model on that provider leaves
 * from the same egress IP and fails identically. Narrow on purpose:
 * a 429, a timeout, or an empty reply is per-model and still walks on.
 */
export function isProviderWideDenial(error) {
  return /timeoutip/i.test(String(error?.message || error || ''));
}

/**
 * One guest turn: walk the rotated chain until a backend answers with real
 * text. A blank generation is a failed attempt, not an answer — the chain
 * walks on to the next backend. Refusal-like text is a real answer and is
 * returned unchanged.
 * A provider-wide denial (403 TimeoutIP) skips the rest of that provider's
 * models for the turn, recorded as skips, mirroring the CLI failover's
 * Horde-family skip. Throws with `.attempts` when every backend failed,
 * so the route can report which hop failed instead of a bare 502.
 */
export async function guestChat({ messages, sessionId, chain, completeFn, env = {}, veniceKey = null }) {
  const list = [...(chain || [])];
  if (!list.length) {
    const err = new Error('Guest chain is empty: no keyless backend is reachable.');
    err.attempts = [];
    throw err;
  }
  const turns = countUserTurns(messages);
  const startIndex = guestStartIndex({ sessionId, turns, chainLength: list.length });
  const ordered = rotateChain(list, startIndex);
  const attempts = [];
  const deniedProviders = new Set();
  for (const model of ordered) {
    if (deniedProviders.has(model.provider)) {
      // The first TimeoutIP this turn already proved this provider's
      // egress IP is blocked — this model would fail identically, so do
      // not burn its call. Logged as a skip, not a failure: it was
      // never called, and the attempts log must say why.
      attempts.push({
        provider: model.provider,
        model: model.id,
        ok: false,
        latencyMs: 0,
        skipped: true,
        error: `skipped: ${model.provider} denied this turn — first 403 TimeoutIP proved the provider-wide IP block`,
      });
      continue;
    }
    const started = Date.now();
    // A keyed rung (Venice, opt-in only) gets its key and nothing else
    // does: every other attempt runs with the empty env it was given, so
    // no key from the deployment environment can leak into a keyless call.
    // A keyed rung with no key is skipped with a clear error instead of
    // being called and coming back 402.
    if (model.needsKey && !veniceKey) {
      attempts.push({ provider: model.provider, model: model.id, ok: false, latencyMs: 0, error: 'key not configured' });
      continue;
    }
    const attemptEnv = model.needsKey ? { VENICE_API_KEY: veniceKey } : env;
    try {
      const reply = await completeFn(model, messages, attemptEnv);
      const latencyMs = Date.now() - started;
      if (isUnusableReply(reply)) {
        attempts.push({ provider: model.provider, model: model.id, ok: false, latencyMs, error: 'unusable reply' });
        continue;
      }
      attempts.push({ provider: model.provider, model: model.id, ok: true, latencyMs });
      return {
        text: reply.text,
        model,
        rotation: guestRotation(turns),
        startIndex,
        turns,
        attempts,
      };
    } catch (err) {
      attempts.push({
        provider: model.provider,
        model: model.id,
        ok: false,
        latencyMs: Date.now() - started,
        error: String(err?.message || err).slice(0, 200),
      });
      if (isProviderWideDenial(err)) deniedProviders.add(model.provider);
    }
  }
  const err = new Error(
    `Guest chain exhausted: ${attempts.map((a) => `${a.provider} (${a.error || 'failed'})`).join('; ')}`
  );
  err.attempts = attempts;
  err.hint = guestFailureHint(attempts);
  throw err;
}

/**
 * Best-effort per-IP rate limit. Pages Functions run on many isolates
 * with no shared store, so one IP can still exceed the cap across
 * isolates — this stops a single client hammering one isolate, it is not
 * a hard global quota. Counts are kept in memory and reset on restart.
 */
export function createGuestRateLimiter({ windowMs = GUEST_RATE_WINDOW_MS, max = GUEST_RATE_MAX, now = Date.now } = {}) {
  const hits = new Map(); // ip -> [timestamps]
  return {
    check(ip) {
      const key = String(ip || 'unknown');
      const t = now();
      const list = (hits.get(key) || []).filter((ts) => t - ts < windowMs);
      if (list.length >= max) {
        const retryAfterSeconds = Math.max(1, Math.ceil((list[0] + windowMs - t) / 1000));
        return { allowed: false, retryAfterSeconds };
      }
      list.push(t);
      hits.set(key, list);
      return { allowed: true, retryAfterSeconds: 0 };
    },
    _size() {
      return hits.size;
    },
  };
}
