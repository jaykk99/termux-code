/**
 * Provider failover chain for termux-code.
 *
 * Free-tier providers flap: a 429, a 502, or a 45s hang is routine. Before
 * this module, one failing provider ended the turn with a red box. Now the
 * CLI and the gateway build an ordered chain of candidate models and walk
 * it until one answers, collecting an honest attempt record along the way
 * (provider, model, latency, and the exact error that knocked it out).
 *
 * Ordering policy (buildFailoverPlan):
 *   0. uncensored-lineage models ONLY (see lib/uncensored.mjs) — aligned
 *      models are not a fallback tier, they are dropped from the plan
 *      entirely, so the chain can never run one even if a caller hands
 *      it in. Within the uncensored pool:
 *   1. keyless + tool-capable first — no key to exhaust, tools work
 *   2. keyed + tool-capable next — the paid/keyed pool
 *   3. chat-only models last — the turn still gets an answer, just
 *      without tool calls
 *   4. disabled models are skipped entirely
 *   5. providers inside a cooldown (FailureTracker) drop to the back, so a
 *      provider that just 429'd three times in a row isn't tried first again
 *   6. a model the provider rejected as unknown (BAD_MODEL) is
 *      blacklisted for the session after the first rejection — it is
 *      never retried turn after turn (a stale hardcoded id used to burn
 *      a call on every candidate walk, and each bad attempt counted
 *      against the OTHER providers' rate limits)
 *   7. a route that failed for a reason which can clear on its own (a 429,
 *      a 5xx, a dropped socket, a blank generation that earned no delivery
 *      retry) gets ONE second pass once the walk runs dry, before the red
 *      box — never a provider the breaker or an explicit quota has parked.
 *      Horde is the exception that proves the rule: a fresh Horde attempt
 *      is a fresh queue job, so Horde never re-enters the second pass as a
 *      new submit. What it CAN do is resume: a Horde queue timeout means
 *      the shared anonymous backlog is congested, not that one model is
 *      bad, so the first timeout in a turn skips the rest of the Horde
 *      family with no known-idle queue (a sibling the live feed showed
 *      idle waits on its own workers and still gets its attempt, capped
 *      at three Horde queue timeouts per walk) and the second pass
 *      polls the first already-submitted job by its id
 *      — the job keeps its queue position, a resubmit would not. A queue
 *      timeout is congestion, not an outage, so it never trips the
 *      circuit breaker either: it is recorded distinctly and Horde stays
 *      eligible for the next turn.
 *   8. recorded route health (first-attempt success per route+task
 *      kind, queue/eta, latency — lib/first-attempt.mjs) reorders the
 *      walk within structural bands when the caller passes it
 *      (reorderPlanByHealth): proven first-attempt rungs lead their
 *      band, chronic first-attempt failures sink, stale scores decay
 *      to neutral, venice-guest and cooling/parked routes are never
 *      promoted, and a pin is never reordered. Cold start = the
 *      order above, unchanged.
 *
 * Three consecutive failures cool a provider down for ten minutes, then
 * it becomes eligible again automatically. Quota/429 parks and cooldown
 * trips persist beside route-health (lib/route-health-store.mjs, audit
 * 456) so a restart or parallel process honours the wait instead of
 * re-burning the front rung; expiry is capped and pruned, so nothing
 * stale outlives its window. Queue timeouts are the one failure that
 * does not count toward the breaker (see recordQueueTimeout).
 */

import { slowRouteKey, SLOW_FALLBACK_CAP } from './slow-fallback.mjs';
import { reserveOvhPaced, parkOvhRateLimit } from './ovh-pacing.mjs';
import {
  capabilities,
  HORDE_IDLE_ETA_SECONDS,
  HORDE_PREFERRED_ORDER,
  HORDE_MAX_QUEUED,
  HORDE_MAX_QUEUE_ETA_SECONDS,
  hordeQueueSkipReason,
  hordeWorkerBad,
  noteHordeWorkerFailure,
  modelSettingsFor,
  distinctBackendCount,
  isGuestModel,
  normalizeModelIdentity,
  normalizeIdentityPart,
  mergeDuplicateModelRows,
  collectServedIdentities,
  servedAliasExempt,
  isDemotedServedId,
  isKnownServedId,
  sameModelFamily,
} from './models.mjs';
import { orderRoutes, modelTier, isWeakRung, isBigFlagship, isSlowRung } from './task-routing.mjs';
import { classifyAttemptFailure } from './first-attempt.mjs';
import { swarmRouteKey, withRepairContext } from './provider-swarm.mjs';
import { retryReason, sleepAbortable } from './http-client.mjs';
import { isHordeIpBlock, providerFailureKind, providerFailureSummary, safeProviderFailureLines, safeFailureLabel } from './provider-diagnostics.mjs';
import { UNCENSORED_MARK, isUncensoredModel, isUncensoredLiveModel } from './uncensored.mjs';
import { routeWaitMs, ABLITERATEDAI_ROUTE_WAIT_MS } from './timeouts.mjs';
import { startStallBudget, StallError, DEFAULT_STALL_MS } from './stall.mjs';
import { preflightRoutes, preflightSkipReason, raceRoutes, cancelHordeJob, demoteSlowInferway, hedgeDelayForLead } from './queue-race.mjs';
import { numEta, stallMsForEta } from './eta-policy.mjs';
import { repairAssistantReply } from './tool-repair.mjs';
import { exampleCall } from './tool-schema.mjs';
import { TOOL_SCHEMA } from './tools.mjs';
import {
  isNoSignupProvider,
  noSignupRouteConfig,
  modelUsesNoSignupCaps,
  isNoSignupSingleFlightProvider,
  acquireNoSignupSingleFlight,
  NO_SIGNUP_SINGLE_FLIGHT_HELD,
  reserveNoSignupCall,
  noSignupCapError,
  shouldRestNoSignupOnError,
  isNoSignupTransientRateLimit,
  markNoSignupCapped,
  markNoSignupCooldown,
  markNoSignupPoolEmpty,
  providerRestReason,
  noSignupAllOutLine,
  noSignupCapsSnapshot,
} from './no-signup-routes.mjs';
import { probeGrexReachability, grexBlockedError } from './grex-reachability.mjs';
import { rankFastRoutes, FAST_DIRECT_PROVIDERS, FAST_DIRECT_ROUTE_WAIT_MS } from './fast-routing.mjs';
import { autoUncensoredAllOutLines, autoAttemptPlainReason } from './auto-uncensored.mjs';
import { isStrictUncensoredModel, isDefaultUncensoredSeat } from './only-two-models.mjs';
import { raceVeniceTwo, veniceTwoAllOutText, VENICE_TWO_DEFS } from './venice-two.mjs';

export { UNCENSORED_MARK, isUncensoredModel, isUncensoredLiveModel, routeWaitMs, StallError, isGuestModel };

/**
 * True when a reply carries no answer at all: no tool calls and blank,
 * whitespace-only, or missing text. An empty generation is a provider-side
 * non-answer (a volunteer worker with nothing to say), not a reply, so the
 * chain treats it as a failed attempt and walks on. Lives here because the
 * failover chain and the hosted chat are its only consumers.
 */
export function isBlankReply(reply) {
  if (!reply) return true;
  if (Array.isArray(reply.toolCalls) && reply.toolCalls.length > 0) return false;
  return !String(reply.text ?? '').trim();
}

/**
 * A reply that is only a status placeholder ("Working...", "Thinking...",
 * "please wait") is not an answer. Live 2026-12-15: a command task's
 * winning reply was literally "Working...\nThinking...", the turn ended
 * exit 0, and nothing had run — a false success J would read as done.
 * Whole-reply only and short: prose that mentions thinking while also
 * answering is an answer.
 */
const PLACEHOLDER_REPLY = /^(?:(?:working|thinking|loading|processing|generating|please wait|one moment|just a moment|hold on|let me think|on it)[.!…\s]*)+$/i;
export function isPlaceholderReply(reply) {
  const text = String(reply?.text ?? '').trim();
  if (!text || text.length > 60) return false;
  if (Array.isArray(reply?.toolCalls) && reply.toolCalls.length > 0) return false;
  return PLACEHOLDER_REPLY.test(text);
}

export function isGarbledReply(reply) {
  if (!reply || (Array.isArray(reply.toolCalls) && reply.toolCalls.length)) return false;
  const text = String(reply.text ?? '');
  if (!text.trim()) return false;
  const bad = (text.match(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/g) || []).length;
  if (bad >= Math.max(4, Math.ceil(text.length * 0.02))) return true;
  if (/([\s\S])\1{199,}/.test(text)) return true;
  return false;
}

export function isUnusableReply(reply) {
  if (!reply) return true;
  const text = String(reply.text ?? '').trim();
  const calls = Array.isArray(reply.toolCalls) ? reply.toolCalls : [];
  if (calls.length > 0) return false;
  if (!text) return true;
  if (isPlaceholderReply(reply)) return true;
  if (isGarbledReply(reply)) return true;
  return false;
}

/**
 * True for a provider's guardrail fallback sentence, e.g. Vireonix's
 * "Unable to answer question due to internal guardrails". It is a failed
 * attempt, not a model answer: the chain walks to the next route. This
 * checks one explicit provider fallback marker, not model refusal prose.
 */
export function isGuardrailFallbackReply(reply) {
  if (!reply) return false;
  if (Array.isArray(reply.toolCalls) && reply.toolCalls.length > 0) return false;
  const text = String(reply.text ?? '').trim();
  if (!text || text.length > 500) return false;
  if (!/\bguardrails?\b/i.test(text)) return false;
  return /\b(?:unable|can(?:'|’)?t|cannot|could not|can not|won(?:'|’)?t|will not|refus\w*|declin\w*|blocked)\b/i.test(text);
}

/**
 * True when a reply tried to call a tool and every call was invalid:
 * parse errors recorded, no usable call survived. A small model emitting
 * a malformed call is expected behaviour to recover from, never a reason
 * to stop the turn while untried models remain in the chain — so the
 * chain treats it exactly like an unusable reply: one correction retry
 * on the same route, then walk to the next model. A reply with at least
 * one valid call is doing work (the invalid sibling is reported back by
 * the turn loop), and a truncated call is the turn loop's continue-in-
 * smaller-pieces case, so neither counts here.
 */
/** Remember which Horde worker sent an unusable/invalid reply this session. */
function rememberHordeReplyFailure(reply, reason, { emitEvent = null, model = null } = {}) {
  const worker = typeof reply?.hordeWorker === 'string' ? reply.hordeWorker.trim() : '';
  if (!worker) return false;
  const entry = noteHordeWorkerFailure(worker, reason || 'unusable reply');
  const bad = Boolean(entry?.bad || hordeWorkerBad(worker));
  if (bad && emitEvent && model) {
    emitEvent({
      type: 'provider-status',
      status: 'worker-bad',
      provider: model.provider,
      modelId: model.id,
      worker,
      reason: reason || 'unusable reply',
    });
  }
  return bad;
}

/** True when a Horde served substitute is labelled and same model family. */
export function isLabelledSameFamilySubstitute(requestedId, servedId) {
  const requested = String(requestedId ?? '').trim();
  const served = String(servedId ?? '').trim();
  if (!requested || !served || requested === 'any' || requested === served) return false;
  return sameModelFamily(requested, served);
}

/**
 * True when the requested id is itself a router/auto seat: the host
 * chooses the real served model per request (kilo/kilo-auto/free,
 * flm/auto, vireonix/auto, grexlabs/auto:free, horde/any). For such
 * a seat a different served id is the design, not a substitution:
 * the gate passes the router, so the step must not then kill the
 * reply for naming an unknown served model (live 2026-12-31:
 * kilo-auto/free served upstage/solar-mini-4-5-free and the step
 * failed as "unknown"). Careful shapes only: bare auto/any,
 * auto:free / auto/<tier>, a provider/auto seat, and *-auto with an
 * optional /<tier> or :<tier> suffix. A concrete id that merely
 * contains "auto" (autoencoder, my-auto-model-v2) is not a router.
 */
export function isRouterAutoRequestedId(id) {
  const s = String(id ?? '').trim().toLowerCase();
  if (!s) return false;
  if (s === 'auto' || s === 'any') return true;
  if (/^auto[/:][a-z0-9][a-z0-9._-]*$/.test(s)) return true;
  if (/^[a-z0-9][a-z0-9._-]*\/auto(?::[a-z0-9][a-z0-9._-]*)?$/.test(s)) return true;
  if (/^[a-z0-9][a-z0-9._-]*-auto(?:[/:][a-z0-9][a-z0-9._-]*)?$/.test(s)) return true;
  if (/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*-auto(?:[/:][a-z0-9][a-z0-9._-]*)?$/.test(s)) return true;
  return false;
}

export function isInvalidToolCallReply(reply) {
  if (!reply || reply.truncated) return false;
  if (Array.isArray(reply.toolCalls) && reply.toolCalls.length > 0) return false;
  return Array.isArray(reply.textProtocolErrors) && reply.textProtocolErrors.length > 0;
}

/** A tool call cut off mid-value also gets the short format retry. */
function isBrokenToolReply(reply) {
  if (!reply) return false;
  if (Array.isArray(reply.toolCalls) && reply.toolCalls.length > 0) return false;
  if (isInvalidToolCallReply(reply)) return true;
  return Boolean(reply.truncated && Array.isArray(reply.textProtocolErrors) && reply.textProtocolErrors.length > 0);
}

/**
 * The correction handed back on the same route after an invalid tool
 * call: what failed, and the exact shape to resend. Only the intended
 * tool NAME is ever included — never the raw malformed text, which can
 * carry file content.
 */
export function protocolCorrection(reply) {
  return shortFormatHint(reply);
}

/** Shorter empty/truncated retry: repeats current phase and next deliverable. */
export function emptyReplyHint(reply, { currentPhase = '', nextDeliverable = '' } = {}) {
  const phase = String(currentPhase || 'current phase').slice(0, 160);
  const next = String(nextDeliverable || 'the next deliverable').slice(0, 160);
  return `[Delivery retry] Empty reply. Current phase: ${phase}. Next deliverable: ${next}. Send ONE valid tool call or the final answer now.`;
}

/** Format hint carrying the ACTUAL error plus a concrete example call
 * with real argument names (a generic {...} taught weak models nothing). */
export function shortFormatHint(reply) {
  const intended = typeof reply?.textProtocolIntendedTool === 'string' && reply.textProtocolIntendedTool
    ? reply.textProtocolIntendedTool
    : null;
  const schema = intended ? TOOL_SCHEMA.find((t) => t.name === intended) : null;
  const example = schema
    ? `<tool_call>${exampleCall(intended, schema)}</tool_call>`
    : '<tool_call>{"name":"read_file","args":{"path":"src/app.js"}}</tool_call>';
  // Actual generated validation error only: raw reply text never echoes
  // back (it teaches the model to repeat its own garbage).
  const rawErrors = [
    ...(Array.isArray(reply?.textProtocolErrors) ? reply.textProtocolErrors : []),
    ...(Array.isArray(reply?.repairFeedback) ? reply.repairFeedback : []),
    reply?.formatError || '',
  ].map((e) => String(e?.message || e || '').replace(/\s+/g, ' ').trim())
    .filter((e) => /\b(?:must be|missing|invalid|unknown tool|expected|not valid|outside|extra|fabricated|cut off|required|argument|args\.)\b/i.test(e))
    .map((e) => e.replace(/"[^"]{20,}"/g, '"..."').slice(0, 200));
  const actual = rawErrors.length
    ? ` Actual error: ${rawErrors[0].slice(0, 240)}`
    : '';
  return '[Delivery retry] [Format retry] Your last reply contained invalid tool request(s); none ran or the format was unusable.' + actual + ' ' +
    `Send ONE line only: ${example} — valid JSON with those exact argument names, no prose, no code fence. ` +
    'Then stop and wait for the result. If no tool is needed, answer in plain text.';
}

export const COOLDOWN_MS = 10 * 60 * 1000;
export const FAILURES_TO_TRIP = 3;
/**
 * The longest a quota park can last. A 429 can carry a retry-after of
 * hours (a daily allowance), and without a cap that parks the provider
 * for the rest of the chat session: every later turn fails with a quota
 * error while a new chat (a fresh process, no park) works fine. Five
 * minutes bounds the damage of one 429 — the chain retries the provider
 * after that, and if the limit is real it 429s again and re-parks.
 */
export const MAX_QUOTA_PARK_MS = 5 * 60 * 1000;
/** How long one failed venice-guest attempt parks the route (cap guard). */
export const VENICE_GUEST_PARK_MS = 15 * 60 * 1000;
/** Cap park span (audit 473): a capped guest route parks the whole
 *  provider for this long. No session/model rotation, ever. */
export const VENICE_GUEST_CAPPED_PARK_MS = 15 * 60 * 1000;
/** One venice-guest call is a browser page boot plus ~1 min reply, so
 *  the route deadline clears the client's 240s fetch timeout plus boot. */
export const VENICE_GUEST_ROUTE_TIMEOUT_MS = 300_000;
/**
 * The longest a Horde IP-block park can last. The error's retry-after
 * hint is trusted for the floor (a real 10-minute timeout stays 10
 * minutes) but never uncapped: one long or misparsed hint ("retry-after:
 * 86400") parked Horde for a day, and every later turn instant-skipped
 * every Horde rung while a fresh process worked. Same reasoning as
 * MAX_QUOTA_PARK_MS — after the cap the chain probes again, and a real
 * block simply re-parks.
 */
export const MAX_IP_BLOCK_PARK_MS = 15 * 60 * 1000;
/**
 * Queue-congestion backoff (owner fix list): a model that sits in a shared
 * queue long enough to time out is not retried at once. The cooldown starts
 * at 45s and doubles per consecutive timeout, capped, so the router can
 * still reach the model after the backlog clears without hammering it.
 */
export const QUEUE_BACKOFF_BASE_MS = 45_000;
export const QUEUE_BACKOFF_MAX_MS = 12 * 60 * 1000;
/** A scope pin survives until this many consecutive failures. */
export const SCOPE_PIN_FAILURES = 2;

/**
 * Appended as a user turn when a route returns no usable answer, before
 * the chain walks on. Horde workers answer an edgy prompt with nothing at
 * all, so one plain re-ask on the same route is usually all it takes.
 * One retry per route, never a loop.
 */
export const EMPTY_REPLY_NUDGE =
  '[Delivery retry] Your last reply had no usable answer. Answer the latest user request now. ' +
  'If a tool is needed, send ONE line: <tool_call>{"name":"read_file","args":{"path":"src/app.js"}}</tool_call> ' +
  '(valid JSON, no prose), then stop and wait for its result; otherwise answer in plain text.';

/**
 * In-memory per-provider circuit breaker.
 *
 * Keys are provider names (e.g. 'kilo'), which is the right granularity:
 * a rate limit hits the whole provider, not one model on it.
 */
export class FailureTracker {
  constructor({ now = Date.now, cooldownMs = COOLDOWN_MS } = {}) {
    this.now = now;
    this.cooldownMs = cooldownMs;
    this.state = new Map(); // provider -> { failures, cooledUntil }
    this.quotaUntil = new Map();
    // "provider/id" -> last failure time. Provider cooling demotes a
    // whole family uniformly, so a re-walk used to re-ask the exact
    // same rungs in the exact same order while fresh siblings sat
    // untried behind the attempt budget (live 2026-12-15: four
    // empty Horde rungs re-asked every outage cycle, venice-guest
    // never reached). Per-model recency lets the next walk rotate to
    // rungs that have not just failed.
    this.modelFailures = new Map();
    this.modelParkReasons = new Map();
    this.quotaReasons = new Map();
    // Scope pins: "file:<path>" or "task" -> the model that last succeeded
    // for that scope. Preferred over global stickiness until 2 consecutive
    // failures or its cooldown expires.
    this.scopePins = new Map();
    this.scopePinFailures = new Map();
    // Per-run cooldown: a route that timed out or failed in this run is not
    // retried every step. Cleared by a success or a new user turn.
    this.runFailures = new Map();
    // Per-model queue-timeout backoff: "provider/id" -> { strikes, until, ms }.
    this.queueBackoff = new Map();
    // Aggregated provider-route statistics: "provider/id" -> counts.
    this.routeStats = new Map();
    // Per-route model-error memory for this run: "provider/id" ->
    // { kinds: { [kind]: count }, total }. After the same error twice the
    // route is deprioritised (demoted, never dropped) in the fallback ladder.
    this.routeErrors = new Map();
    // Slice-scoped hard parks: a route/model or provider that timed out or
    // returned 429 is not called again for the rest of this live slice.
    this.sliceParks = new Map();
  }

  /** Record one completed route attempt for the aggregated route report. */
  recordRouteStat(provider, modelId, ok) {
    if (!provider || !modelId) return;
    const key = `${provider}/${modelId}`;
    const s = this.routeStats.get(key) || { provider, modelId, used: 0, failed: 0 };
    if (ok) s.used += 1;
    else s.failed += 1;
    this.routeStats.set(key, s);
  }

  routeFailures(provider, modelId) {
    return this.routeStats.get(`${provider}/${modelId}`)?.failed || 0;
  }

  /** Record one model-quality error for a route; returns same-kind strikes. */
  recordRouteError(provider, modelId, kind) {
    if (!provider || !modelId || !kind) return 0;
    const key = `${provider}/${modelId}`;
    const k = String(kind);
    const rec = this.routeErrors.get(key) || { kinds: {}, total: 0 };
    rec.kinds[k] = (rec.kinds[k] || 0) + 1;
    rec.total += 1;
    this.routeErrors.set(key, rec);
    return rec.kinds[k];
  }

  routeErrorStrikes(provider, modelId, kind = null) {
    const rec = this.routeErrors.get(`${provider}/${modelId}`);
    if (!rec) return 0;
    if (kind) return rec.kinds[String(kind)] || 0;
    return Math.max(0, ...Object.values(rec.kinds));
  }

  routeErrorDeprioritized(provider, modelId) {
    const rec = this.routeErrors.get(`${provider}/${modelId}`);
    if (!rec) return false;
    return Object.values(rec.kinds).some((n) => n >= 2);
  }

  routeErrorSummary() {
    return [...this.routeErrors.entries()].map(([key, rec]) => {
      const [provider, ...rest] = key.split('/');
      const modelId = rest.join('/');
      const kinds = Object.entries(rec.kinds).map(([k, n]) => `${k}×${n}`).join(', ');
      return `${provider}/${modelId} — ${kinds}${this.routeErrorDeprioritized(provider, modelId) ? ' (deprioritised)' : ''}`;
    }).sort();
  }

  /** One aggregated line per model: provider/model — used N, failed M. */
  routeStatsSummary() {
    return [...this.routeStats.values()]
      .map((s) => `${s.provider}/${s.modelId} — used ${s.used}, failed ${s.failed}`)
      .sort();
  }

  /** Remember which model last answered for a per-file or task scope. */
  pinScope(scope, provider, modelId, path = 'direct') {
    if (!scope || !provider || !modelId) return;
    const key = String(scope);
    this.scopePins.set(key, { provider, modelId, path, at: this.now() });
    this.scopePinFailures.delete(key);
  }

  /** Returns the valid scope pin, releasing it after cooldown expiry. */
  pinnedForScope(scope, path = 'direct') {
    if (!scope) return null;
    const key = String(scope);
    const pin = this.scopePins.get(key);
    if (!pin) return null;
    const expired = this.now() - pin.at >= this.cooldownMs;
    const cooling = this.isCoolingDown(pin.provider) ||
      this.queueCooldownRemainingMs(pin.provider, pin.modelId) > 0 ||
      this.isBadModel(pin.provider, pin.modelId) ||
      this.modelParked(pin.provider, pin.modelId);
    if ((pin.path || 'direct') !== path || expired || cooling) {
      this.scopePins.delete(key);
      this.scopePinFailures.delete(key);
      return null;
    }
    return pin;
  }

  /** Count a consecutive scope-pin failure and release after threshhold. */
  noteScopeFailure(scope, provider, modelId) {
    if (!scope) return;
    const key = String(scope);
    const pin = this.scopePins.get(key);
    if (!pin || pin.provider !== provider || pin.modelId !== modelId) return;
    const n = (this.scopePinFailures.get(key) || 0) + 1;
    if (n >= SCOPE_PIN_FAILURES) {
      this.scopePins.delete(key);
      this.scopePinFailures.delete(key);
    } else {
      this.scopePinFailures.set(key, n);
    }
  }

  noteScopeSuccess(scope, provider, modelId, path = 'direct') {
    if (!scope) return;
    this.scopePinFailures.delete(String(scope));
    this.pinScope(scope, provider, modelId, path);
  }

  /** Current queue-congestion cooldown for one model, ms remaining. */
  queueCooldownRemainingMs(provider, modelId) {
    if (!provider || !modelId) return 0;
    const key = `${provider}/${modelId}`;
    const rec = this.queueBackoff.get(key);
    if (!rec) return 0;
    const left = rec.until - this.now();
    if (left > 0) return left;
    this.queueBackoff.delete(key);
    return 0;
  }

  /** Consecutive queue-timeout count for a model (drives backoff). */
  queueBackoffStrikes(provider, modelId) {
    if (!provider || !modelId) return 0;
    return this.queueBackoff.get(`${provider}/${modelId}`)?.strikes || 0;
  }

  recordModelFailure(provider, modelId) {
    if (!provider || !modelId) return;
    this.modelFailures.set(`${provider}/${modelId}`, this.now());
  }

  modelFailedRecently(provider, modelId) {
    const at = this.modelFailures.get(`${provider}/${modelId}`);
    if (!at) return false;
    if (this.now() - at >= COOLDOWN_MS) {
      this.modelFailures.delete(`${provider}/${modelId}`);
      return false;
    }
    return true;
  }

  clearModelFailure(provider, modelId) {
    this.modelFailures.delete(`${provider}/${modelId}`);
  }

  clearModelPark(provider, modelId) {
    this.modelParks?.delete(`${provider}/${modelId}`);
    this.modelParkReasons?.delete(`${provider}/${modelId}`);
  }

  recordFailure(provider, modelId = null) {
    const s = this.state.get(provider) || { failures: 0, cooledUntil: 0 };
    s.failures += 1;
    if (s.failures >= FAILURES_TO_TRIP && s.cooledUntil <= this.now()) {
      s.cooledUntil = this.now() + this.cooldownMs;
    }
    this.state.set(provider, s);
    return s;
  }

  /**
   * A Horde queue timeout is congestion, not an outage: the shared
   * anonymous backlog is slow this turn, and parking the provider for ten
   * minutes over "busy" is how a slow queue became a dead provider.
   * Recorded distinctly — counted, timestamped, never counted toward the
   * circuit breaker's three failures — so the tracker can say "Horde
   * timed out in the queue N times" without ever cooling it down for it.
   */
  recordQueueTimeout(provider, modelId = null) {
    const s = this.state.get(provider) || { failures: 0, cooledUntil: 0 };
    s.queueTimeouts = (s.queueTimeouts || 0) + 1;
    s.lastQueueTimeoutAt = this.now();
    this.state.set(provider, s);
    if (provider && modelId) {
      const key = `${provider}/${modelId}`;
      const prev = this.queueBackoff.get(key) || { strikes: 0, until: 0, ms: 0 };
      const strikes = prev.strikes + 1;
      const ms = Math.min(QUEUE_BACKOFF_MAX_MS, QUEUE_BACKOFF_BASE_MS * (2 ** (strikes - 1)));
      this.queueBackoff.set(key, { strikes, until: Math.max(prev.until, this.now() + ms), ms });
    }
    return s;
  }

  /** Clear queue backoff after a real success. */
  clearQueueBackoff(provider, modelId) {
    if (provider && modelId) this.queueBackoff.delete(`${provider}/${modelId}`);
  }

  queueTimeouts(provider) {
    return this.state.get(provider)?.queueTimeouts || 0;
  }

  recordQuota(provider, err) {
    if (provider) this.quotaReasons.set(provider, String(err?.reason || err?.message || err || 'quota/rate limit').slice(0, 180));
    const seconds = Number(err?.retryAfterSeconds);
    const delay = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : (parseRetryAfterMs(err) || 60_000);
    // Capped: a long retry-after must not park the provider for the rest
    // of the session (see MAX_QUOTA_PARK_MS).
    const capped = Math.min(delay, MAX_QUOTA_PARK_MS);
    this.quotaUntil.set(provider, Math.max(this.quotaUntil.get(provider) || 0, this.now() + capped));
  }

  /** Park a provider for an explicit span (no quota cap): the venice-guest
   * daily-cap guard below, where re-asking sooner only burns the cap. */
  parkProvider(provider, ms, reason = '') {
    if (!(ms > 0)) return;
    this.quotaUntil.set(provider, Math.max(this.quotaUntil.get(provider) || 0, this.now() + ms));
    if (provider && reason) this.quotaReasons?.set(provider, String(reason));
  }

  quotaParkReason(provider) {
    return this.quotaRemainingMs(provider) > 0 ? (this.quotaReasons?.get(provider) || '') : '';
  }

  quotaRemainingMs(provider) {
    const remaining = (this.quotaUntil.get(provider) || 0) - this.now();
    if (remaining > 0) return remaining;
    this.quotaUntil.delete(provider);
    return 0;
  }

  isQuotaBlocked(provider) {
    return this.quotaRemainingMs(provider) > 0;
  }

  recordSuccess(provider, modelId = null, path = 'direct', tier = null) {
    this.state.delete(provider);
    if (provider && modelId) {
      this.clearQueueBackoff(provider, modelId);
      this.clearRunFailure(provider, modelId);
    }
    // A strong rung answering resets heavy weak-rung deferral: the
    // next heavy step again prefers waiting for strength over
    // accepting a weak answer that drifts.
    if (tier != null && tier >= 2) this.heavyWeakDeferrals = 0;
    // Remember which rung actually answered. Every model step used to
    // re-walk the chain from the top, paying minutes of queue and
    // dead-rung failures per step even when the previous step's rung
    // was warm (live 2026-12-16: 7 steps in 511s, no files). The next
    // walk starts at the rung that just proved it can answer.
    if (provider && modelId) {
      this.lastSuccess = { provider, modelId, path, at: this.now() };
      this.clearModelFailure(provider, modelId);
      this.modelParks?.delete(`${provider}/${modelId}`);
      this.modelParkReasons?.delete(`${provider}/${modelId}`);
      // A route that answered is healthy: drop its timeout slice park.
      this.sliceParks?.delete(`${provider}/${modelId}`);
    }
  }

  /** Per-run failure cooldown: failed/timed-out routes rest for the run. */
  markRunFailure(provider, modelId, ms = 30 * 60 * 1000) {
    if (!provider || !modelId) return;
    this.runFailures?.set(`${provider}/${modelId}`, this.now() + ms);
  }

  clearRunFailure(provider, modelId) {
    this.runFailures?.delete(`${provider}/${modelId}`);
  }

  isRunFailed(provider, modelId) {
    const until = this.runFailures?.get(`${provider}/${modelId}`) || 0;
    if (until > this.now()) return true;
    if (until) this.runFailures?.delete(`${provider}/${modelId}`);
    return false;
  }

  resetRunFailures({ keepSliceParks = false, keepRouteParks = false } = {}) {
    this.runFailures?.clear();
    if (keepSliceParks) return;
    if (keepRouteParks) {
      for (const [key, rec] of [...(this.sliceParks || new Map())]) {
        if (rec?.scope === 'provider') this.sliceParks.delete(key);
      }
      return;
    }
    this.sliceParks?.clear();
  }

  /** Park one route for this slice (timeout); expires after ROUTE_PARK_TTL_MS so a long task does not lose it forever. */
  parkRouteForSlice(provider, modelId, reason = 'timed out') {
    if (!provider || !modelId) return;
    if (!this.sliceParks) this.sliceParks = new Map();
    const now = this.now();
    this.sliceParks.set(`${provider}/${modelId}`, { scope: 'route', provider, modelId, reason: String(reason).slice(0, 120), at: now, until: now + ROUTE_SLICE_PARK_MS });
  }

  /** Park one provider for the rest of this slice (429/402 rate or quota limit). */
  parkProviderForSlice(provider, reason = 'rate limited 429') {
    if (!provider) return;
    if (!this.sliceParks) this.sliceParks = new Map();
    const now = this.now();
    this.sliceParks.set(`${provider}/*`, { scope: 'provider', provider, reason: String(reason).slice(0, 120), at: now, until: now + ROUTE_SLICE_PARK_MS });
  }

  sliceParkReason(provider, modelId) {
    const key = this.sliceParks?.has(`${provider}/*`) ? `${provider}/*` : `${provider}/${modelId}`;
    const rec = this.sliceParks?.get(key);
    if (!rec) return '';
    const until = Number(rec.until ?? rec.at + ROUTE_SLICE_PARK_MS);
    if (until <= this.now()) {
      this.sliceParks.delete(key);
      return '';
    }
    return rec.reason || (rec.scope === 'provider' ? 'rate limited 429' : 'timed out');
  }

  isSliceParked(provider, modelId) {
    return Boolean(this.sliceParkReason(provider, modelId));
  }

  /** The rung that answered most recently, if still fresh. */
  freshSuccess(path = 'direct', maxAgeMs = 10 * 60 * 1000) {
    const s = this.lastSuccess;
    // Path-scoped like the parks: a rung answering through the
    // gateway does not prove the direct route to it works.
    if (!s || (s.path || 'direct') !== path || this.now() - s.at >= maxAgeMs) return null;
    return s;
  }

  /**
   * Park one rung briefly: the worker behind it is gone or gated right
   * now (NoEligibleWorker, KudosUpfront, no job id), so re-asking it
   * on every walk burns an attempt slot and seconds each time (live
   * 2026-12-16: the same dead Cydonia rung failed identically on
   * walk after walk). Demotion, not exclusion: a parked rung sorts
   * behind every unparked sibling but still runs when nothing else
   * is left, so parking can never manufacture an all-unavailable stop.
   */
  parkModel(provider, modelId, ms = 3 * 60 * 1000, reason = '') {
    if (!provider || !modelId || !(ms > 0)) return;
    const key = `${provider}/${modelId}`;
    this.modelParks ??= new Map();
    this.modelParks.set(key, Math.max(this.modelParks.get(key) || 0, this.now() + ms));
    if (reason) this.modelParkReasons.set(key, String(reason));
  }

  modelParkReason(provider, modelId) {
    const key = `${provider}/${modelId}`;
    const until = this.modelParks?.get(key) || 0;
    if (until <= this.now()) {
      this.modelParks?.delete(key);
      this.modelParkReasons?.delete(key);
      return '';
    }
    return this.modelParkReasons?.get(key) || '';
  }

  modelParked(provider, modelId) {
    const until = this.modelParks?.get(`${provider}/${modelId}`);
    if (!until) return false;
    if (until <= this.now()) {
      this.modelParks.delete(`${provider}/${modelId}`);
      return false;
    }
    return true;
  }

  isCoolingDown(provider) {
    if (this.isQuotaBlocked(provider)) return true;
    const s = this.state.get(provider);
    if (!s) return false;
    if (s.cooledUntil <= this.now()) {
      // Cooldown expired. Keep the failure count though: if the provider
      // fails again right away it trips again immediately instead of needing
      // three fresh failures. Clear the flag so it reads clean below.
      s.cooledUntil = 0;
      this.state.set(provider, s);
      return false;
    }
    return true;
  }

  failures(provider) {
    return this.state.get(provider)?.failures || 0;
  }

  /**
   * Session blacklist of models a provider rejected as unknown
   * (BAD_MODEL / "Unknown model"). Keyed "provider/id": the rejection
   * is about that exact model id on that provider, not the provider —
   * a bad model must NOT trip the provider's circuit breaker, or one
   * stale id would cool down every good model behind it.
   */
  recordBadModel(provider, modelId) {
    if (!this.badModels) this.badModels = new Map();
    // TTL, not forever: a rejection can be a provider-side blip (a model
    // briefly unlisted during a deploy), and a permanent blacklist with
    // no reset caller meant one bad stretch could empty the chain for
    // the rest of the session. After one cooldown the rung is probed
    // again; a truly dead id just re-blacklists.
    this.badModels.set(`${provider}/${modelId}`, this.now() + this.cooldownMs);
  }

  isBadModel(provider, modelId) {
    const until = this.badModels?.get(`${provider}/${modelId}`);
    if (!until) return false;
    if (until <= this.now()) {
      this.badModels.delete(`${provider}/${modelId}`);
      return false;
    }
    return true;
  }

  badModelList() {
    return [...(this.badModels || new Map()).keys()]
      .filter((key) => {
        const [provider, ...rest] = key.split('/');
        return this.isBadModel(provider, rest.join('/'));
      });
  }

  /** Soonest moment any parked/cooled/blacklisted route reopens, or 0. */
  soonestReopenMs() {
    const now = this.now();
    const until = [
      ...this.quotaUntil.values(),
      ...[...this.state.values()].map((s) => s.cooledUntil || 0),
      ...(this.badModels ? [...this.badModels.values()] : []),
      ...(this.modelParks ? [...this.modelParks.values()] : []),
      ...[...this.queueBackoff.values()].map((r) => r.until || 0),
      ...[...this.scopePins.values()].map((p) => p.at + this.cooldownMs),
    ].filter((t) => t > now);
    return until.length ? Math.min(...until) - now : 0;
  }

  /** Honest status for /failover or the web console: provider -> state. */
  summary() {
    const out = [];
    for (const provider of new Set([...this.state.keys(), ...this.quotaUntil.keys()])) {
      const s = this.state.get(provider) || { failures: 0, cooledUntil: 0 };
      this.isQuotaBlocked(provider);
      const until = Math.max(s.cooledUntil, this.quotaUntil.get(provider) || 0);
      out.push({
        provider,
        failures: s.failures,
        queueTimeouts: s.queueTimeouts || 0,
        coolingDown: until > this.now(),
        coolsDownInMs: Math.max(0, until - this.now()),
      });
    }
    return out;
  }

  reset() {
    this.state.clear();
    this.quotaUntil.clear();
    this.modelFailures.clear();
    if (this.badModels) this.badModels.clear();
    if (this.modelParks) this.modelParks.clear();
    this.scopePins.clear();
    this.scopePinFailures.clear();
    this.queueBackoff.clear();
    this.routeStats.clear();
    this.routeErrors.clear();
    this.runFailures?.clear();
    this.sliceParks?.clear();
    this.lastSuccess = null;
  }
}

/**
 * Order candidate models into a failover chain. Never mutates the input.
 * `tracker` is optional; without it, no cooldown demotion happens.
 *
 * The plan is uncensored-only (lib/uncensored.mjs): a candidate that is
 * not uncensored-lineage never enters the chain, whatever list it came
 * from — the gateway catalogue, a live provider list, or a caller's own
 * array. Disabled models and session-blacklisted BAD_MODELs are also
 * excluded here, so every walker inherits both rules.
 */
export function buildFailoverPlan(modelsIn, tracker = null, { includeQuotaBlocked = false, includeVeniceGuest = false, strictUncensored = false } = {}) {
  // Audit 477/478: identity normalized at plan entry and duplicate
  // rows FULL safest-merged before ranking/filtering. The 477
  // identity-only merge kept both copies and the sort kept the
  // inflated one (params/ctx/tools/free/probed/label), so a
  // duplicate claiming 320B/tools/131k ctx outranked honest rows.
  const models = mergeDuplicateModelRows(
    (Array.isArray(modelsIn) ? modelsIn : []).filter((m) => m && typeof m === 'object'),
  );
  // Venice guest is pin-only (J): ~8/day cap, never automatic. It
  // enters a plan only when the caller proves a strict user pin on it
  // (completeWithFailover passes includeVeniceGuest then). Automatic
  // last-resort burned the day in one all-empty walk (3 guest rungs,
  // audit 2026-12-24).
  const rank = (m) => {
    const caps = capabilities(m);
    const keyless = m.auth === 'none' || m.auth === 'horde';
    // Venice guest is a last-resort rung, never the chain's first attempt:
    // it is slow (~1 min per call) and capped (~8 prompts/day on the
    // Worker egress). Without this it would outrank Horde (tools, rank 1
    // vs Horde's keyless-no-tools rank 2) and every turn would start by
    // burning a minute and a slice of the daily budget.
    if (isGuestModel(m)) return 3;
    if (m.provider === 'hf') return 3; // unproven with token, dead keyless
    if (m.probed === false) return 2.5; // catalogue claim, never live-probed: depth, not front
    if (caps.tools && keyless) return 0;
    if (caps.tools) return 1;
    if (keyless) return 2;
    return 3;
  };

  // One attempt per route. The same provider/id reaches this list from
  // several sources (the direct registry, Kilo's live list, error-inbox's
  // pool), and each duplicate used to burn an attempt of its own while its
  // failure counted against that one provider — three copies of a single
  // dead route tripped the circuit breaker mid-turn and helped manufacture
  // "every uncensored provider failed". Keep the best-ranked copy.
  const seen = new Set();
  const baseEligible = (m) => !m.autoUncensored && String(m.provider ?? '').trim().toLowerCase() !== 'auto' &&
    !m.disabled && (includeVeniceGuest || !isGuestModel(m)) && isUncensoredModel(m) &&
    (!strictUncensored || isStrictUncensoredModel(m)) &&
    !((m.provider === 'horde' || m.auth === 'horde') && m.id !== 'any' && hordeWorkerBad(m.id)) &&
    !tracker?.isBadModel(m.provider, m.id) &&
    (includeQuotaBlocked || !tracker?.isQuotaBlocked?.(m.provider));
  // Per-run cooldown hides a failed route while healthy routes remain. If every
  // route failed this run, fall back to the base list so the next walk can retry
  // instead of reporting a permanently empty chain.
  const hasUnfailed = [...models].some((m) => baseEligible(m) && !tracker?.isRunFailed?.(m.provider, m.id));
  return [...models]
    .filter((m) => baseEligible(m) && (!hasUnfailed || !tracker?.isRunFailed?.(m.provider, m.id)))
    .sort((a, b) => {
      // Slice-parked (429/503/timeout this slice) goes behind every
      // unparked route, whatever its provider rank: repairs re-hit the
      // parked lead route first on every step otherwise.
      const spa = tracker?.isSliceParked?.(a.provider, a.id) ? 1 : 0;
      const spb = tracker?.isSliceParked?.(b.provider, b.id) ? 1 : 0;
      if (spa !== spb) return spa - spb;
      // A route that threw the same model error twice this run drops behind
      // healthy/untried routes, while still staying in the fallback ladder.
      const da = tracker?.routeErrorDeprioritized?.(a.provider, a.id) ? 1 : 0;
      const db = tracker?.routeErrorDeprioritized?.(b.provider, b.id) ? 1 : 0;
      if (da !== db) return da - db;
      const ra = rank(a);
      const rb = rank(b);
      // Keyless priority applies across keyless capability bands: live
      // Horde workers with tool metadata used to outrank AbliteratedAI,
      // GrexLabs and OVH just because rank 0 beat rank 2, burning the
      // first 55s step on a slow queue (live probe 2026-12-28).
      // Owner brief 2026-12-28 route order: AbliteratedAI uncensored DS/GLM
      // -> GrexLabs (reachability probe; phone IP) -> vireonix/auto -> OVH
      // DeepSeek (no auth, 2/min) -> freeseek DeepSeek (PoW token, 30/day)
      // -> existing general keyless routes -> Horde GLM Steam low priority.
      const freeOrder = (m) => {
        const p = String(m.provider || '').trim().toLowerCase();
        if (p === 'abliteratedai') return 0;
        if (p === 'grexlabs') return 1;
        if (p === 'vireonix') return 2;
        if (p === 'ovh') return 3;
        if (p === 'freeseek') return 4;
        if (p === 'inferway') return 5;
        if (p === 'flm') return 6;
        if (p === 'apisfreellm') return 7;
        if (p === 'apiaifree') return 8;
        if (p === 'kilo') return 9;
        if (p === 'blockrun') return 10;
        if (p === 'horde' || m.auth === 'horde') return 11;
        return null;
      };
      const fpa = freeOrder(a);
      const fpb = freeOrder(b);
      if (fpa !== null && fpb !== null && fpa !== fpb) return fpa - fpb;
      if (ra !== rb) return ra - rb;
      // A configured Bro gateway is the owner's first route; other
      // keyless tool routes (Free AI) tie its rank, so name it explicitly.
      const bra = a.provider === 'bro' ? 0 : 1;
      const brb = b.provider === 'bro' ? 0 : 1;
      if (bra !== brb) return bra - brb;
      const ca = tracker?.isCoolingDown(a.provider) ? 1 : 0;
      const cb = tracker?.isCoolingDown(b.provider) ? 1 : 0;
      if (ca !== cb) return ca - cb;
      // A route that threw the same model error twice this run drops behind
      // untried/healthy siblings, while still staying in the fallback ladder.
      const ea = tracker?.routeErrorDeprioritized?.(a.provider, a.id) ? 1 : 0;
      const eb = tracker?.routeErrorDeprioritized?.(b.provider, b.id) ? 1 : 0;
      if (ea !== eb) return ea - eb;
      // A rung parked as dead/gated minutes ago goes behind every
      // unparked sibling (demoted, never excluded).
      const pa2 = tracker?.modelParked?.(a.provider, a.id) ? 1 : 0;
      const pb2 = tracker?.modelParked?.(b.provider, b.id) ? 1 : 0;
      if (pa2 !== pb2) return pa2 - pb2;
      // A model cooling down after queue timeouts drops behind siblings
      // so the router does not re-hit a congested queue at once.
      const qa = (tracker?.queueCooldownRemainingMs?.(a.provider, a.id) || 0) > 0 ? 1 : 0;
      const qb = (tracker?.queueCooldownRemainingMs?.(b.provider, b.id) || 0) > 0 ? 1 : 0;
      if (qa !== qb) return qa - qb;
      // Rotate within a family: a rung that just failed goes behind
      // siblings that have not, so a re-walk asks different workers
      // instead of replaying the same empty slice.
      const ma = tracker?.modelFailedRecently?.(a.provider, a.id) ? 1 : 0;
      const mb = tracker?.modelFailedRecently?.(b.provider, b.id) ? 1 : 0;
      if (ma !== mb) return ma - mb;
      // Otherwise pick the model with the fewest recorded failures,
      // keeping catalogue order on a tie (Array.sort is stable).
      const fa = tracker?.routeFailures?.(a.provider, a.id) || 0;
      const fb = tracker?.routeFailures?.(b.provider, b.id) || 0;
      if (fa !== fb) return fa - fb;
      // Strongest first within a rank: generation/capability tier
      // (lib/task-routing.mjs) so the newest flagships lead even on a
      // balanced walk, and older big RP lineages never seat ahead of
      // them on size alone. Venice-guest keeps its last-resort rank.
      // Horde siblings keep their preferred/availability order
      // (HORDE_PREFERRED_ORDER is live evidence, not size): the tier
      // tiebreak only ranks non-Horde routes against each other.
      if (a.auth !== 'horde' && b.auth !== 'horde') {
        const ta = modelTier(a);
        const tb = modelTier(b);
        if (ta !== tb) return tb - ta;
      }
      // Free models first within a tier: nothing to lose by trying them.
      if (!!a.free !== !!b.free) return a.free ? -1 : 1;
      return 0;
    })
    .filter((m) => {
      const key = `${m.provider}/${m.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * Reorder a built plan by recorded route health (lib/first-attempt.mjs
 * RouteHealth): first-attempt success per route+task kind, minus live
 * queue/eta and recorded-latency penalties. This is what makes health
 * change the walk instead of only being reported: a rung that keeps
 * failing attempt 1 sinks behind its siblings on the next walk, and a
 * proven first-attempt rung leads.
 *
 * Health reorders WITHIN structural bands, never across them, so the
 * ordering invariants survive any health state:
 *   - venice-guest stays last, however well it scored: picker /
 *     last-resort only, its ~8/day cap is never promoted into.
 *   - a cooling-down provider or parked rung stays demoted: the
 *     breaker's verdict outranks a good old score.
 *   - heavy: capability tier, then tier-3 workhorses drive and the
 *     100B+ flagship sits behind them as planner/reviewer/escalation
 *     (orderRoutes intent, #347), then tool-capable before chat-only.
 *     Health must never re-promote the flagship to driver.
 *   - fast: smallest tier first, tools before chat-only.
 *   - balanced: buildFailoverPlan's rank (keyless tools, keyed tools,
 *     keyless chat, rest), weak rungs behind strong ones in a rank.
 * Inside a band, composite health decides; a rung that just failed
 * (tracker recency) and slow-evidence rungs (Skyfall) take a small
 * extra penalty. Equal scores keep the plan's own order.
 *
 * Cold start is exact: with no recorded evidence for any route in
 * the plan, the plan returns unchanged — live eta alone does not
 * shuffle a first walk, it only counts once health exists to
 * combine it with. Never drops or adds a route.
 */
export function reorderPlanByHealth(plan, health, { taskKind = 'general', routeClass = null, tracker = null } = {}) {
  if (!Array.isArray(plan) || plan.length < 2) return [...(plan ?? [])];
  if (!health || typeof health.compositeScore !== 'function' || typeof health.hasEvidence !== 'function') {
    return [...plan];
  }
  const routeOf = (m) => `${m.provider}/${m.id}`;
  if (!plan.some((m) => health.hasEvidence(routeOf(m), taskKind) || health.exactToolDemoted?.(routeOf(m)))) return [...plan];
  const strongExists = plan.some((m) => !isWeakRung(m) && !isGuestModel(m));
  const planRank = (m) => {
    const caps = capabilities(m);
    const keyless = m.auth === 'none' || m.auth === 'horde';
    if (m.probed === false) return 2.5;
    if (caps.tools && keyless) return 0;
    if (caps.tools) return 1;
    if (keyless) return 2;
    return 3;
  };
  const band = (m) => {
    const guest = isGuestModel(m) ? 1 : 0;
    const blocked = tracker?.isCoolingDown?.(m.provider) || tracker?.modelParked?.(m.provider, m.id) ? 1 : 0;
    // Audit 466: a persisted exact-tool failure seats below every
    // non-demoted (exact-pass or unproven) rung, whatever its idle
    // eta/pin said; venice stays last and blocked stays demoted.
    const exactDemoted = health.exactToolDemoted?.(routeOf(m)) ? 1 : 0;
    const tools = capabilities(m).tools ? 0 : 1;
    const weak = routeClass !== 'fast' && strongExists && isWeakRung(m) ? 1 : 0;
    if (routeClass === 'heavy') return [guest, blocked, exactDemoted, -modelTier(m), isBigFlagship(m) ? 1 : 0, tools, weak];
    if (routeClass === 'fast') return [guest, blocked, exactDemoted, modelTier(m), tools, weak];
    return [guest, blocked, exactDemoted, planRank(m), weak];
  };
  const scored = plan.map((m, i) => {
    let score = health.compositeScore(routeOf(m), taskKind, {
      etaSeconds: numEta(m.eta),
      queued: Number(m.queued) > 0 ? Number(m.queued) : null,
    });
    if (tracker?.modelFailedRecently?.(m.provider, m.id)) score -= 0.15;
    if (isSlowRung(m)) score -= 0.08;
    return { m, i, band: band(m), score };
  });
  scored.sort((a, b) => {
    for (let k = 0; k < a.band.length; k++) {
      if (a.band[k] !== b.band[k]) return a.band[k] - b.band[k];
    }
    return b.score - a.score || a.i - b.i;
  });
  return scored.map((x) => x.m);
}

/**
 * Render any thrown value as readable one-line text, never "[object Object]".
 * Strings pass through; Errors render via their message (recursing when a
 * message was itself clobbered with an object); plain objects — a parsed
 * JSON error body, a thrown response object — render as JSON; anything else
 * falls back to String(). Circular objects degrade to String() too.
 * Callers truncate; this function does not.
 */
export function renderError(error) {
  if (error == null) return '';
  if (typeof error === 'string') return error;
  if (error instanceof Error) {
    const m = error.message;
    return typeof m === 'string' ? m : renderError(m);
  }
  try {
    const json = JSON.stringify(error);
    return json === undefined ? String(error) : json;
  } catch {
    return String(error);
  }
}

/**
 * One entry in the honest attempt log. Every failed provider reports itself
 * here instead of vanishing into a generic "upstream error".
 */
export function makeAttempt({ provider, modelId, ok, latencyMs, error, skipped, ttftMs = null, cancelled = false, toolCalls = null, auth = null, hordeWorker = null, servedModel = null, servedModels = null, servedConflict = false, servedMismatch = false, reply = null }) {
  const status = Number(error?.status ?? error?.statusCode);
  return {
    provider,
    modelId,
    ok: !!ok,
    latencyMs: Math.round(latencyMs || 0),
    ...(Number.isFinite(Number(ttftMs)) && ttftMs !== null ? { ttftMs: Math.round(Number(ttftMs)) } : {}),
    error: error ? renderError(error).slice(0, 300) : null,
    at: new Date().toISOString(),
    ...(Number.isInteger(status) && status >= 400 && status <= 599 ? { status } : {}),
    ...(error?.capped === true ? { capped: true } : {}),
    ...(Number.isFinite(Number(error?.cappedUntil)) && error?.cappedUntil ? { cappedUntil: Number(error.cappedUntil) } : {}),
    ...(error?.rateLimited === true ? { rateLimited: true } : {}),
    ...(error?.pinnedGuest === true ? { pinnedGuest: true } : {}),
    ...(auth ? { auth } : {}),
    // Audit 476 exact served worker (reply or error-carried).
    ...((typeof hordeWorker === 'string' && hordeWorker.trim())
      || (typeof error?.hordeWorker === 'string' && error.hordeWorker.trim())
      ? { hordeWorker: String(hordeWorker || error.hordeWorker).trim() } : {}),
    // Audit 477 served identity every shape; mismatch only under
    // a strict pin (non-strict alias serves are accepted as the
    // requested route, never a phantom health route).
    // Audit 479: conflicting served identities are recorded as a
    // conflict, never first-wins — health credit must not land
    // on whichever field happened to be read first.
    ...(() => {
      // Audit 480: the whole reply rides in so bare model /
      // meta.model / guestModel / empty identities conflict on
      // the attempt too, not only in the strict-pin wrapper —
      // callers passing only servedModel+hordeWorker dropped them
      // and non-strict health credited the requested route.
      // Audit 481: collect reply and explicit params SEPARATELY
      // and merge — overriding reply fields with param values
      // (servedModel ?? reply.servedModel) hid a present null /
      // malformed reply identity behind a valid param, and a
      // string servedConflict param vanished. Null params are
      // the caller default (absent); null REPLY fields conflict.
      const replyIds = collectServedIdentities(
        reply && typeof reply === 'object' ? reply : {}, { reply: true });
      const paramIds = collectServedIdentities({
        ...(servedModel != null ? { servedModel } : {}),
        ...(hordeWorker != null ? { hordeWorker } : {}),
        ...(servedModels != null ? { servedModels } : {}),
        ...(servedConflict !== false && servedConflict !== undefined
          ? { servedConflict } : {}),
        // Audit 482: a string servedMismatch param ('true'/'false')
        // vanished behind === true; present non-false conflicts.
        ...(servedMismatch !== false && servedMismatch !== undefined
          ? { servedMismatch } : {}),
      }, { reply: true });
      const fromReply = {
        values: [...new Set([...replyIds.values, ...paramIds.values])],
        conflict: replyIds.conflict || paramIds.conflict
          || new Set([...replyIds.values, ...paramIds.values]).size > 1,
      };
      const fromError = error && typeof error === 'object'
        ? collectServedIdentities(error) : { values: [], conflict: false };
      const values = [...new Set([...fromReply.values, ...fromError.values])];
      // Audit 503: our own mismatch error carries one served
      // identity + the mismatch flag; that is a mismatch, not
      // a conflicting-identity claim.
      const ids = { values, conflict: values.length > 1
        || ((fromReply.conflict || fromError.conflict)
          && !(error?.servedMismatch503 === true && values.length <= 1
            && !error?.servedConflict)) };
      // servedModel + hordeWorker naming the same worker is one
      // identity; two distinct values is the conflict.
      return {
        ...(ids.values.length ? { servedModel: ids.values[0] } : {}),
        ...(ids.values.length > 1 ? { servedModels: ids.values } : {}),
        ...(ids.conflict ? { servedConflict: true, servedMismatch: true } : {}),
      };
    })(),
    ...((servedMismatch !== false && servedMismatch !== undefined)
      || (error?.servedMismatch !== false && error?.servedMismatch !== undefined)
      ? { servedMismatch: true } : {}),
    ...(error?.servedMissing === true ? { servedMissing: true } : {}),
    ...(error?.servedMismatch503 === true ? { servedMismatch503: true } : {}),
    ...(error?.servedDemoted === true ? { servedDemoted: true } : {}),
    ...(error?.servedUnknown === true ? { servedUnknown: true } : {}),
    ...(typeof error?.code === 'string' && error.code ? { code: error.code } : {}),
    ...(error?.viaGateway === true ? { viaGateway: true } : {}),
    ...(error?.gatewayHost === true ? { gatewayHost: true } : {}),
    ...(error?.guestAlreadyAttempted === true ? { guestAlreadyAttempted: true } : {}),
    // A model skipped without a call (Horde family skip after the first
    // queue timeout proved the shared backlog congested). It was considered
    // and deliberately not tried, which the red box must say — it is not a
    // failure, and it must not count toward "N providers failed".
    ...(skipped ? { skipped: true } : {}),
    ...(cancelled ? { cancelled: true } : {}),
    ...(Number.isFinite(Number(toolCalls)) && toolCalls !== null ? { toolCalls: Number(toolCalls) } : {}),
  };
}

/**
 * Walk the failover plan until a provider answers.
 *
 * completeFn(model, messages) is the per-model completion call — usually
 * complete() from lib/agent.mjs, or the gateway POST in the CLI. It must
 * return { text, toolCalls, assistantMessage } or throw.
 *
 * A completed call is not automatically a success: a model that answers
 * with nothing at all (blank text, no tool calls) has not answered, so an
 * empty generation counts as a FAILED attempt and the chain walks on to the
 * next candidate. Any other text is a reply and is returned as the answer.
 *
 * Returns { model, reply, attempts } where attempts is the full log
 * (including the successful one). Throws FailoverError when every candidate
 * fails — the error carries the same attempts array, so the UI can show
 * exactly what happened instead of "something went wrong".
 *
 * Options:
 *   maxAttempts — cap how far down the chain we walk (default: whole chain)
 *   pinFirst + pinStrict — an explicit user pin (--model / /model):
 *     the walk is that route alone, and a parked/dead pin fails
 *     plainly instead of substituting another provider.
 *   routeClass — 'heavy' | 'fast': task-based routing reorders the plan
 *     for this run (strongest first / smallest first, lib/task-routing.mjs).
 *     Never applied under a pinFirst: a manual model choice always wins.
 *     Never drops a route, so a preferred route being down still falls
 *     through to the rest of the chain.
 *   routeHealth — a RouteHealth (lib/first-attempt.mjs): recorded
 *     first-attempt success + queue/eta/latency reorder the walk
 *     within structural bands (reorderPlanByHealth), and every
 *     attempt records back into it. Never applied under a pin;
 *     venice-guest is never promoted by it. taskKind names the
 *     health bucket (defaults to routeClass, else 'general').
 *   queueRace   — opt-in bounded speculative race (lib/queue-race.mjs):
 *     true or { maxConcurrent (2, hard max 3), hedgeDelayMs, cache,
 *     cacheKey, sticky, timing, limiter, budget, cancel, hordeCancel,
 *     busyEtaSeconds, timeoutMs }. Preflight skips busy rungs before
 *     submit; first valid reply wins; losers abort + server-cancel.
 *     Never under a pin, never venice-guest, 429 parks racing.
 *   onAttempt   — called with each attempt as it lands, for live TUI updates
 *   onEvent     — called as the walk moves: route-start, route-failed,
 *     route-skipped, retry, queue/status updates from the completion call,
 *     and second-pass. Display only; a throwing listener never breaks
 *     failover, and events carry route/queue facts, never reply text.
 *   stopOnFailure — stop walking routes when the caller detects a shared failure
 *   routeTimeoutMs — abort deadline per route attempt, in ms (default:
 *     routeTimeoutMsFor(opts), i.e. the timeouts policy's firstTokenMs).
 *     A route that runs past it records a failed attempt and the walk
 *     moves on; it never ends the chain. The chain-level signal
 *     (opts.signal) stays the backstop for the whole walk.
 *   timeouts — the resolved timeouts policy routeTimeoutMsFor falls back
 *     to when routeTimeoutMs is not set
 *   sessionBadModels — a caller-owned Map of "provider/id" keys rejected
 *     as unknown models earlier in the session, valued by blacklist
 *     expiry (a legacy Set is still accepted and read as permanent).
 *     Unexpired entries are skipped without a call, and new BAD_MODEL
 *     rejections are added with a COOLDOWN_MS expiry (as well as to the
 *     tracker's own blacklist), so a long-lived caller like the CLI
 *     keeps the blacklist across fresh trackers without one rejection
 *     locking a rung out for the whole session.
 *
 * A thrown error with `terminal === true` is an auth/configuration failure
 * (the gateway rejecting the token, say), not a provider outage: walking
 * the rest of the chain would just repeat the same failure, so the chain
 * stops at once and the original error is rethrown instead of a
 * FailoverError, so the caller can show the fix instead of a wall of
 * identical failures.
 */
function isCancelled(err) {
  return err?.aborted === true || err?.name === 'AbortError' || err?.kind === 'aborted' || err?.code === 'ABORT_ERR';
}

function failureStatus(err, message = renderError(err)) {
  const status = Number(err?.status ?? err?.statusCode ?? message.match(/(?:^|\bHTTP\s+|\bstatus\s*[:=]\s*|\s)([45]\d{2})(?=\s|:|$)/i)?.[1]);
  return Number.isInteger(status) && status >= 400 && status < 600 ? status : null;
}

/**
 * A quota / allowance failure (429, 402, "daily limit", "out of credits").
 * The chain treats these as unusable-until-later routes, and the CLI prints
 * one line before moving to the next configured model.
 */
export function isQuotaError(error) {
  if (error?.capped === true) return true;
  const msg = renderError(error);
  return /\b(?:429|402)\b|quota|daily (?:limit|allowance)|allowance|out of credits|insufficient (?:quota|credits)|rate.?limit/i.test(msg);
}

const TRANSPORT_RETRY_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);

/**
 * Transient route failures can be retried within the caller's budget.
 * Cancellation, permanent rejections and incomplete streamed replies
 * should never trigger another generation on the same route.
 */
export function isTransientError(err) {
  if (err?.capped === true) return false; // spent daily budget: retrying burns launches, not credits back
  if (err?.terminal || isCancelled(err) || isNonRetryable(err) || isBadModelError(err) || isHordeIpBlock(renderError(err))) return false;
  const msg = renderError(err).toLowerCase();
  if (/\b(?:no_key|unauthori[sz]ed|forbidden|authentication failed|invalid (?:api key|(?:access )?token))\b/.test(msg)) return false;
  // A spent daily allowance is not a burst: retrying the same route just
  // burns the turn's time. Fall straight through to the next model (a
  // plain 429 rate limit still gets its one retry below).
  if (/quota|daily (?:limit|allowance)|allowance|out of credits|insufficient (?:quota|credits)/.test(msg)) return false;
  const status = failureStatus(err, msg);
  // Some keyless routes use 402 for short per-IP limits.
  if (status === 402) return parseRetryAfterMs(err) !== null || /rate.?limit|too many requests/.test(msg);
  if (status !== null) return [408, 429, 502, 503, 504, 529].includes(status);
  // Node fetch can put the transport error on cause rather than in the wrapper.
  if (TRANSPORT_RETRY_CODES.has(err?.code) || TRANSPORT_RETRY_CODES.has(err?.cause?.code)) return true;
  return err?.kind === 'timeout' || err?.kind === 'network' ||
    /\b(?:408|429|502|503|504)\b|too many requests|rate limit|rate_limit|timed? ?out|econnreset|etimedout|eai_again|socket hang up|fetch failed|network error|connection reset|connection refused/.test(msg);
}

/**
 * True when the provider rejected the MODEL itself as unknown — Kilo's
 * BAD_MODEL ("Unknown model. Pick one from /api/models."), OpenAI-shaped
 * model_not_found, "invalid model", and friends. This is a stale-id
 * problem, not an outage: the model goes on the session blacklist after
 * the first rejection and the chain never burns another call on it.
 * Deliberately narrow — a bare "not found" (a 404 on a URL, a missing
 * file) is not a bad-model rejection.
 */
export function isBadModelError(err) {
  const msg = renderError(err);
  if (/BAD_MODEL|model_not_found/i.test(msg)) return true;
  // "model is not available / unavailable" is deliberately NOT here:
  // providers phrase transient 503 congestion that way ("model is not
  // available right now, try again"), and reading it as a dead id
  // blacklisted every rung that hit one bad stretch, emptying the
  // chain for the session. Availability is an outage; unknown/invalid/
  // does-not-exist is a stale id.
  return /unknown model|invalid model|model .{0,40}(not found|does not exist)/i.test(msg);
}

/**
 * True when a failure through the gateway proves something about the
 * gateway path, not about the provider behind it. The gateway walk and
 * the direct fallback walk share one FailureTracker and one session
 * bad-model store, so recording these against the provider poisoned
 * the direct walk that exists precisely because the providers may be
 * fine (reproduced 2026-12-16: a gateway whose registry lagged the
 * phone answered BAD_MODEL for every candidate, each one landed on
 * the session blacklist, and the direct fallback then sent zero
 * requests — "No models available for failover" with every direct
 * route healthy; a gateway RATE_LIMIT likewise quota-parked every
 * provider for the gateway egress's limit, and a dead gateway host
 * tripped Horde's breaker and parked venice-guest for 15 minutes
 * without spending any of its cap).
 *
 * Gateway-path shapes, all tagged viaGateway by completeViaGateway:
 * the token gate (terminal / NO_KEY), losing the connection to the
 * gateway itself (gatewayTransport), a host-level answer with no
 * structured error at all (gatewayHost: paused deployment, proxy
 * 503), the gateway's own request validation (BAD_MESSAGES and
 * friends — identical for every candidate), its model registry not
 * knowing an id the phone knows (BAD_MODEL), its completion budget
 * expiring (TIMEOUT), and a rate limit on the gateway's egress
 * (RATE_LIMIT — the phone's own egress is a different limit).
 * An UPSTREAM-coded error is genuine provider evidence and keeps
 * recording normally — with one exception: an IP access block is
 * evidence about the egress that was blocked, not about the
 * provider. Horde's TimeoutIP names the gateway's IP when it arrives
 * through the gateway; the phone's own IP was never tried. Live
 * 2026-12-16 that distinction was missing: the gateway walk hit
 * BAD_MODEL then a TimeoutIP, the block parked Horde in the shared
 * access-block map, and the direct fallback then sent zero requests
 * — every outage cycle waited ~5 minutes on a park earned by a
 * different connection. Access blocks are therefore gateway-path
 * evidence here and scoped per path where they park (see
 * completeWithFailover); a direct-path block likewise never parks
 * the gateway routes.
 */
const GATEWAY_PATH_CODES = new Set([
  'NO_KEY', 'BAD_MODEL', 'BAD_MESSAGES', 'MESSAGE_TOO_LONG',
  'BAD_JSON', 'BAD_PREFS', 'TIMEOUT', 'RATE_LIMIT',
]);
export function isGatewayPathError(err) {
  if (!err?.viaGateway) return false;
  return err.terminal === true || err.gatewayTransport === true ||
    err.gatewayHost === true || GATEWAY_PATH_CODES.has(err.code) ||
    isHordeIpBlock(renderError(err));
}

/**
 * Gateway-path failures that are identical for every candidate, so
 * walking the rest of the chain through the same gate only repeats
 * the same answer before the direct fallback gets its turn. BAD_MODEL
 * (per id), TIMEOUT and RATE_LIMIT (per provider) still walk.
 */
const SHARED_GATEWAY_CODES = new Set(['BAD_MESSAGES', 'MESSAGE_TOO_LONG', 'BAD_JSON', 'BAD_PREFS']);
export function isSharedGatewayError(err) {
  return err?.viaGateway === true &&
    (err.gatewayHost === true || SHARED_GATEWAY_CODES.has(err.code));
}

/**
 * The wait a rate-limited provider asked for, in milliseconds — from a
 * Retry-After header value quoted in the error body ("retry-after: 30"),
 * or phrasing like "try again in 30s" / "wait 2 minutes". Null when the
 * error carries no usable hint. LLM7's 429 quoted a ~1324s cooldown;
 * that parses here as-is — callers cap how long they will actually
 * sleep (see MAX_BACKOFF_MS) and let the circuit breaker park the
 * provider for the rest instead of stalling the turn.
 */
export function parseRetryAfterMs(err) {
  const millis = Number(err?.retryAfterMs);
  if (Number.isFinite(millis) && millis > 0) return Math.round(millis);
  const seconds = Number(err?.retryAfterSeconds);
  if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000);
  const msg = renderError(err);
  let m = /retry[- ]after["']?\s*[:=]\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?|m|min|minutes?)?/i.exec(msg);
  if (!m) m = /(?:try again|retry|wait|available again|cooldown(?:\s*of)?)\D{0,20}?(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?|m|min|minutes?)\b/i.exec(msg);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n) || n < 0) return null;
  const unit = (m[2] || 's').toLowerCase();
  const mult = unit === 'ms' ? 1 : unit.startsWith('m') ? 60_000 : 1000;
  return Math.round(n * mult);
}

/**
 * The longest the chain will actually sleep on a provider's say-so.
 * Short waits (Pollinations' 30s-per-IP 402, a 5s 429) are worth
 * honouring so the next attempt isn't burned too; a 22-minute cooldown
 * is not a sleep, it's a parking — the FailureTracker handles those.
 */
export const MAX_BACKOFF_MS = 30_000;

/**
 * An error the route marked as not worth retrying on itself
 * (`err.retryable === false`). Horde's queue timeout is the case this
 * exists for: a job that sat through the whole poll budget without being
 * picked is still behind the same anonymous backlog, so "one more try" was
 * two more minutes of the user's turn for the identical timeout before the
 * chain could move on. A retry is only a retry when the next attempt can
 * plausibly differ.
 */
export function isNonRetryable(err) {
  return err?.retryable === false || Boolean(err?.partialText || err?.queueTimeout || err?.hordeJobId);
}

/**
 * Round 30: a route that already said no with 429, a cap, a gate, 401 or
 * 403 moves to the next route at once with zero further wait. It is never
 * retried on itself and the walk never sleeps on its behalf.
 */
export function isImmediateRouteRejection(err) {
  if (!err) return false;
  const status = Number(err.status ?? err.statusCode ?? 0);
  if ([401, 402, 403, 429].includes(status)) return true;
  if (err.capped === true || err.code === 'NO_SIGNUP_DAILY_CAP' || err.code === 'NO_SIGNUP_RATE_LIMIT'
    || err.code === 'NO_SIGNUP_BLOCKED' || err.code === 'NO_SIGNUP_POOL_EMPTY'
    || err.promptLengthGate === true || err.code === 'ABLITERATED_PROMPT_TOO_LONG') return true;
  const msg = String(err.message ?? err);
  if (/trial[_ ]verification|verification required|too many requests|\b(?:401|402|403|429)\b|quota|daily (?:limit|allowance)|capped:|rate[ _-]?limit|free_tier_exhausted|pool out of credit/i.test(msg)) return true;
  const kind = providerFailureKind(err);
  return kind === 'quota/rate limit' || kind === 'auth/access';
}

/**
 * One route attempt ran past its own wait budget. This is a per-route
 * failure, not a chain failure: the walk records it and moves on to the
 * next route. Deliberately distinct from ProviderWaitLimitError, which
 * aborts the whole chain — reusing that name here would make the CLI's
 * wait-limit handler end the turn.
 */
export class RouteTimeoutError extends Error {
  constructor(ms, provider, modelId, jobIds = []) {
    super(`Route wait limit reached (${Math.round(ms / 1000)}s) for ${provider}/${modelId}.`);
    this.name = 'RouteTimeoutError';
    this.routeTimeout = true;
    const ids = [...new Set((Array.isArray(jobIds) ? jobIds : [jobIds]).filter(Boolean))];
    if (ids.length) {
      this.jobId = ids[0];
      this.hordeJobId = ids[0];
      this.hordeJobIds = ids;
    }
  }
}

/**
 * The abort deadline for one route attempt in this walk, in ms.
 *
 * An explicit opts.routeTimeoutMs wins (the CLI passes the resolved
 * policy's per-route budget); otherwise the policy's firstTokenMs via
 * routeWaitMs (lib/timeouts.mjs). opts.timeouts is the resolved policy
 * when the caller passes one; without it the default firstTokenMs
 * (180s) applies. routeIndex is accepted so a future policy can shrink
 * budgets deeper in the chain; today every route gets the same budget.
 */
export function routeTimeoutMsFor(opts = {}, routeIndex = 0, model = null) {
  const explicit = Number(opts?.routeTimeoutMs);
  const base = Number.isFinite(explicit) && explicit > 0
    ? Math.round(explicit)
    : routeWaitMs(opts?.timeouts, routeIndex);
  // Venice guest is a whole browser session on the Worker; the generic
  // first-token budget aborts it mid-reply after the credit is spent.
  if (isGuestModel(model)) return Math.max(base, VENICE_GUEST_ROUTE_TIMEOUT_MS);
  // Horde workers are queue + buffered generation: each model carries its own
  // route timeout so a moving queue is not cut off by a generic 100s limit.
  let ms = base;
  if ((model?.provider === 'horde' || model?.auth === 'horde') && model?.id && base >= 60_000) {
    const own = Number(modelSettingsFor(model).timeoutMs);
    const configuredWait = Number(opts?.timeouts?.providerWaitMs);
    // Moving Horde queues keep waiting beyond the old 180s cap up to the
    // provider wait window (420s in the live benchmark). Static queues
    // are still abandoned early by hordeShouldAbandon.
    const movingFloor = base >= 180_000
      ? Math.min(420_000, Number.isFinite(configuredWait) && configuredWait > 0 ? configuredWait : 420_000)
      : 0;
    const floor = Math.max(base, movingFloor);
    ms = Number.isFinite(own) && own > 0 ? Math.max(floor, Math.min(300_000, own)) : floor;
  }
  // Per-call wait cap (lib/timeouts.mjs callWaitMs): independent of the
  // whole-task --timeout, so one slow queue cannot eat the task time.
  // Existing callers/tests without a callWaitMs policy keep their old budget.
  const callWait = Number(opts?.timeouts?.callWaitMs);
  if (Number.isFinite(callWait) && callWait > 0) ms = Math.min(ms, Math.round(callWait));
  // Fast-routed calls prefer the fastest healthy route and fall back on
  // error; do not let a stalled route (Horde, Inferway or a fast [direct])
  // hold the step for 55 s while another route waits behind it.
  // Fast direct routes keep the 12s cap; a Horde queue is not a fast direct
  // route, so fast-route preference must not cut its queue wait to 12s when
  // it is the uncensored fallback (live round-10 default-route run stalled
  // Horde GLM Steam at 12s). Horde still shares the 55s per-call wait above.
  const providerKey = String(model?.provider ?? '').trim().toLowerCase();
  const abliterated = providerKey === 'abliteratedai';
  const fastModel = opts?.fastRoutePreference && !opts?.pinFirst &&
    !(model?.provider === 'horde' || model?.auth === 'horde') && !abliterated;
  // A manual pin is not fast-routed: the user asked for this exact route,
  // so its normal route budget applies (reasoning models on Kilo/FLM can
  // take longer than the 12s fast-direct cap).
  const pinnedManual = Boolean(opts?.pinFirst || opts?.manualModel);
  if (!pinnedManual && (fastModel || (FAST_DIRECT_PROVIDERS.has(providerKey) && !abliterated))) {
    ms = Math.min(ms, FAST_DIRECT_ROUTE_WAIT_MS);
  }
  // AbliteratedAI answers reasoning prompts (measured 2443 ms on a short
  // 300-token reply; max_tokens 8 yielded reasoning only). Never apply the
  // 12 s fast cap to it: keep up to its measured-latency route budget, still
  // bounded by the caller's per-call wait and the 55 s public-trial floor.
  if (abliterated) {
    const cap = Number.isFinite(callWait) && callWait > 0 ? callWait : ABLITERATEDAI_ROUTE_WAIT_MS;
    ms = Math.max(ms, Math.min(cap, ABLITERATEDAI_ROUTE_WAIT_MS));
  }
  // Round-17: under auto the uncensored Horde GLM Steam route was cut to
  // the 55s per-call wait even though its real queue answers at 151-228s.
  // Give it its configured queue budget (bounded by provider wait) without
  // stretching the fast auto routes ahead of it.
  if (opts?.autoUncensored === true
    && (model?.provider === 'horde' || model?.auth === 'horde')
    && String(model?.id || '').startsWith('GLM-Steam-320B')) {
    const own = Number(modelSettingsFor(model).timeoutMs) || 300_000;
    const provider = Number(opts?.timeouts?.providerWaitMs);
    const long = Math.min(120_000, Math.max(own, Number.isFinite(provider) && provider > 0 ? provider : own));
    ms = Math.max(ms, Math.round(long));
  }
  return ms;
}

/**
 * Start one route attempt's own abort deadline. Returns
 * { signal, timeout, done() }:
 *
 *   signal  — aborts when the budget fires, or when the chain-level
 *             parent signal aborts first. Hand it to the attempt's
 *             retry/sleep machinery so an abandoned attempt dies
 *             promptly instead of lingering through its retries.
 *   timeout — a promise that rejects with RouteTimeoutError when the
 *             budget fires. Race the attempt against it: that is what
 *             actually enforces the deadline, because a completion
 *             function built as a closure over the chain signal cannot
 *             see this route's signal. The route signal is also
 *             forwarded to completeFn as its third argument
 *             ({ signal }) so a caller that builds its completion
 *             closure per attempt can abort the real request.
 *   done()  — clear the timer once the attempt settles, so a fast
 *             success does not leave a timer holding the process open.
 *
 * The timeout promise is only ever raced, never awaited on its own, so
 * a timer firing after the race settled cannot surface as unhandled.
 */
/** Skyfall-31B used to have a forced 45s no-progress cancel. Live
 * 2026-12-21 it cancelled a real Skyfall job at 45.1s while Horde was
 * still queueing/moving the job (the owner's ~50s failure). Skyfall now
 * uses the same configured stall window as every other Horde rung. */
export const SKYFALL_STALL_MS = DEFAULT_STALL_MS;
export function stallMsForRoute(model, opts = {}) {
  if (isGuestModel(model)) return 0;
  const configured = Number(opts.stallMs) > 0 ? Number(opts.stallMs)
    : Number(opts.timeouts?.stallMs) > 0 ? Number(opts.timeouts.stallMs)
    : DEFAULT_STALL_MS;
  // Promoted 100B+ flagship gets room to actually answer: eta + 90s,
  // capped 240s, never below configured. Unpromoted busy 100B+ keeps
  // the normal cap so the walk moves on instead of eating the task.
  const sizeB = model?.params ?? Number(/(\d+(?:\.\d+)?)\s*B(?![A-Za-z0-9])/i.exec(String(model?.id ?? ''))?.[1]) ?? 0;
  return stallMsForEta(model?.eta, {
    configured, flagship: isBigFlagship(model), big: sizeB >= 100,
    horde: model?.provider === 'horde' || model?.auth === 'horde',
  });
}

function startRouteBudget(model, ms, parentSignal, opts = {}) {
  // Stall watchdog (lib/stall.mjs): the route ceiling `ms` is a hard
  // cap nothing resets, and inside it an idle timer (stallMs, default
  // 105s) that only real progress resets — a token/tool delta via
  // noteProgress (token/tool only). Horde queue polls via
  // noteQueueStatus NEVER reset it — a position dropping step by
  // step kept a live step waiting 3m+ past the 105s switch.
  // No progress for stallMs = stuck: onStall runs
  // first (checkpoint + one narration line), then the attempt aborts
  // and the walk resumes the same step on the next route. Venice
  // guest is exempt from the idle timer: one buffered session, no
  // progress signals, and a mid-reply kill spends its daily cap.
  const stallMs = stallMsForRoute(model, opts);
  const budget = startStallBudget({
    // Idle stall only inside a longer ceiling; when the ceiling is
    // the tighter bound it governs alone (no same-tick race).
    stallMs: stallMs > 0 && stallMs < ms ? stallMs : 0,
    generationMs: Number(opts.generationMs) > 0 ? Number(opts.generationMs) : null,
    maxProcessingExtensions: opts.maxProcessingExtensions,
    ceilingMs: ms,
    parentSignal,
    routeLabel: `${model.provider}/${model.id}`,
    model: `${model.provider}/${model.id}`,
    phase: opts.phase ?? null,
    jobIdFor: opts.jobIdFor ?? null,
    onStall: opts.onStall,
    queueWaitForMoves: model?.provider === 'horde' || model?.auth === 'horde',
  });
  // Preserve the RouteTimeoutError shape callers classify on: a
  // ceiling fire is the old route timeout, a stall fire carries
  // stalled=true so the walk parks the route instead of retrying it.
  let converted = null;
  const timeout = budget.timeout.catch((err) => {
    if (err?.ceiling) {
      const ids = [...new Set([
        ...(Array.isArray(opts.jobIdsFor?.()) ? opts.jobIdsFor() : []),
        opts.jobIdFor?.(),
      ].filter(Boolean))];
      const routeErr = new RouteTimeoutError(ms, model.provider, model.id, ids);
      routeErr.ceiling = true;
      converted = routeErr;
      throw routeErr;
    }
    converted = err;
    throw err;
  });
  timeout.catch(() => {});
  // A completion honouring the route signal may surface the stall
  // abort as a generic AbortError/terminal error before the race
  // settles; firedError() lets the walk reclassify it as the stall
  // it was instead of ending the chain as a user cancel.
  return { ...budget, timeout, firedError: () => converted ?? budget.state().fired };
}

/**
 * Try the route once and apply the configured budget of up to two
 * transient retries. Omitted budgets retain the default single retry.
 * Honour Retry-After within the caller's delay cap and wake on abort.
 */
export async function callWithTransientRetry(model, messages, completeFn, opts = {}) {
  const configured = Number(opts.transientRetries ?? (Number(opts.transientAttempts ?? 2) - 1));
  const retries = Number.isFinite(configured) ? Math.max(0, Math.min(2, Math.floor(configured))) : 1;
  // The CLI's route retry budget must not resubmit a possibly queued job.
  // The Horde resume pass separately polls the original job by id.
  const hordeSubmit = opts.transientRetries != null && (model.auth === 'horde' || model.provider === 'horde');
  // One call per venice-guest attempt, ever: transient retries spend
  // the same ~8/day cap the park in recordAttempt protects. The same
  // rule applies to no-signup daily routes: a retry would burn another
  // counted request from a small daily cap; the walk moves on instead.
  const maxTries = hordeSubmit || isGuestModel(model) || modelUsesNoSignupCaps(model) ? 1 : retries + 1;
  const base = Math.max(0, Number(opts.retryBaseMs ?? 1000));
  const limit = Math.max(0, Number(opts.maxRetryDelayMs ?? MAX_BACKOFF_MS));
  for (let i = 1; ; i++) {
    opts.signal?.throwIfAborted();
    try {
      const reply = await completeFn(model, messages);
      opts.signal?.throwIfAborted();
      return reply;
    } catch (err) {
      opts.signal?.throwIfAborted();
      // 429, cap, gate, 401 and 403 move on at once: no same-route retry,
      // no sleep. Only an actively streaming route keeps waiting.
      if (isImmediateRouteRejection(err)) throw err;
      // With a fallback route waiting, a 503/502/504/529 or rate limit
      // moves to the next route at once: instant same-route retries
      // hammered a rate-limited flm/auto 3x per repair step (2026-12-30).
      // Single-route calls keep their transient retry.
      if (opts.noSameRouteRetryOnUnavailable) {
        const st = failureStatus(err);
        if ([429, 502, 503, 504, 529].includes(st) || isQuotaError(err)) throw err;
      }
      if (i >= maxTries || !isTransientError(err)) throw err;
      const hinted = parseRetryAfterMs(err);
      const status = failureStatus(err);
      const failureText = renderError(err);
      // Fast-route walk: a 429 or timeout is parked for the rest of this
      // slice by the caller; never sleep and retry the same route.
      // Gateway models keep the existing same-route retry (plain fast
      // questions); direct fast routes never retry a timed-out/429 route.
      if (opts.fastRouted && model?.source !== 'gateway' && (status === 429 || status === 402 || isQuotaError(err)
        || /timed out|timeout|queue timeout|route wait limit reached/i.test(failureText))) throw err;
      // Do not shorten a rate limit to fit the wait budget. The chain
      // records a cooldown and parks the provider instead.
      if (hinted > limit && (status === 429 || status === 402 || isQuotaError(err))) throw err;
      const exp = Math.min(limit, base * 2 ** (i - 1));
      // Jitter keeps several clients (or several models in one chain) from
      // retrying in lockstep against the same provider.
      const jittered = Math.round(exp * (0.75 + Math.random() * 0.5));
      const delayMs = hinted
        ? Math.max(0, Math.min(Math.max(hinted, Math.min(base, limit)), limit))
        : Math.max(0, Math.min(jittered, limit));
      const reason = /timed out|timeout/i.test(renderError(err)) ? 'timed out' : retryReason(err, status);
      try { opts.onRetry?.({ attempt: i + 1, maxAttempts: maxTries, delayMs, reason, status }); } catch { /* a printed line must not break failover */ }
      if (delayMs) await sleepAbortable(delayMs, opts.signal, 'provider retry');
    }
  }
}

// The retry notification happens before sleeping. If a turn is interrupted
// during that sleep, the normal failure handler never sees the quota error.
export function rememberQuotaBackoff(tracker, provider, { status, delayMs } = {}) {
  if (status === 429 || status === 402) {
    tracker?.parkProviderForSlice?.(provider, `rate limited ${status}`);
    if (Number.isFinite(delayMs) && delayMs > 0) {
      tracker?.recordQuota?.(provider, { retryAfterMs: delayMs });
    }
  }
}

// Session bad-model store: Map key -> expiry ms (expired entries are
// dropped on read, so the rung gets probed again), or a legacy Set
// whose entries never expire.
export function sessionBadModelHas(store, key) {
  if (!store) return false;
  if (store instanceof Map) {
    const until = store.get(key);
    if (!until) return false;
    if (until <= Date.now()) { store.delete(key); return false; }
    return true;
  }
  return store.has(key);
}

function sessionBadModelAdd(store, key) {
  if (!store) return;
  if (store instanceof Map) store.set(key, Date.now() + COOLDOWN_MS);
  else store.add(key);
}

function isOfficialGrexUrl(url) {
  return /^https:\/\/(?:www\.)?grexlabs\.in\/api\/v1\/chat\/completions\/?$/.test(String(url || ''));
}

async function applyNoSignupRestForError(model, err, env) {
  if (!modelUsesNoSignupCaps(model)) return err;
  // GrexLabs blocked IP: already recorded by the probe/agent; skip fast and
  // never treat it as a daily cap.
  if (err?.blocked || err?.code === 'GREX_BLOCKED' || err?.code === 'NO_SIGNUP_BLOCKED' || err?.routeFailure === 'blocked') {
    if (err && typeof err === 'object') { err.retryable = false; err.blocked = true; }
    return err;
  }
  // freeseek shared pool out of credit (HTTP 402 free_tier_exhausted): where
  // the error came from outside the agent, park briefly here too (never a
  // daily cap).
  if (model.provider === 'freeseek' && (err?.poolEmpty || err?.code === 'NO_SIGNUP_POOL_EMPTY' || /free_tier_exhausted|pool out of credit|run out of credit|free tier has run out of credit/i.test(String(err?.message || '')))) {
    try { await markNoSignupPoolEmpty('freeseek', { reason: 'pool out of credit (free tier exhausted); parked briefly', env }); } catch { /* local park only */ }
    if (err && typeof err === 'object') { err.retryable = false; err.poolEmpty = true; if (!err.code) err.code = 'NO_SIGNUP_POOL_EMPTY'; }
    return err;
  }
  if (!shouldRestNoSignupOnError(model.provider, err)) {
    if (isNoSignupTransientRateLimit(model.provider, err)) {
      const hint = parseRetryAfterMs(err);
      if (String(model.provider || '').trim().toLowerCase() === 'ovh') {
        // OVH's 429 may be a multi-day/yearly reset window. Park for the
        // provider's full Retry-After (up to 7 days), never shrink it to a
        // 5-minute burst window and never bypass it.
        const ms = Math.min(Math.max(hint || 60_000, 1000), 7 * 24 * 60 * 60 * 1000);
        const until = new Date(Date.now() + ms).toISOString();
        const reason = `rate-limited (HTTP ${Number(err?.status) || 429}; Retry-After ${Math.round(ms / 1000)}s; parked until ${until}; provider cap respected, never bypassed)`;
        try { await parkOvhRateLimit({ ms, reason, env }); } catch { /* best-effort local rest */ }
        if (err && typeof err === 'object') err.plainLine = reason;
      } else {
        const ms = Math.min(Math.max(hint || 60_000, 1000), MAX_QUOTA_PARK_MS);
        const reason = providerRestReason(model.provider, err);
        try { await markNoSignupCooldown(model.provider, { ms, reason, env }); } catch { /* best-effort local rest */ }
      }
    }
    return err;
  }
  const reason = providerRestReason(model.provider, err);
  try { await markNoSignupCapped(model.provider, { reason, env }); } catch { /* best-effort local rest */ }
  const cfg = noSignupRouteConfig(model.provider);
  const wrapped = new Error(`capped: ${cfg?.label || 'Free route'} ${reason}`);
  wrapped.code = 'NO_SIGNUP_DAILY_CAP';
  wrapped.capped = true;
  wrapped.status = Number(err?.status) || 429;
  wrapped.retryable = false;
  wrapped.provider = model.provider;
  wrapped.cause = err;
  return wrapped;
}

export async function completeWithFailover(modelsIn, messages, completeFn, tracker = null, optsIn = {}) {
  const opts = { ...optsIn };
  const noSignupEnv = opts.noSignupEnv || process.env;
  const models = (Array.isArray(modelsIn) ? modelsIn : []).map((m) => normalizeModelIdentity(m));
  if (opts.pinFirst) opts.pinFirst = normalizeModelIdentity(opts.pinFirst);
  if (opts.seatFirst) opts.seatFirst = normalizeModelIdentity(opts.seatFirst);
  opts.signal?.throwIfAborted();
  // Parks another process earned load before planning (audit 456).
  try { tracker?.refreshProviderParks?.(); } catch { /* never breaks the walk */ }
  // Audit 475 turn-scoped one-guest-call guard: opts.guestAttempted
  // is a shared { attempted } object the caller threads through
  // every walk of one turn (gateway walk, direct fallback,
  // retryChainWalk re-walks), so a guest call spent through the
  // gateway cannot be re-spent direct minutes later. The gate
  // wraps completeFn itself, covering main loop, race, swarm and
  // nudge dispatch alike; a failure that proves Venice was never
  // reached (gateway BAD_MODEL/NO_KEY/host, see recordAttempt)
  // clears the mark, everything else keeps it.
  const guestAttempted = (opts.guestAttempted && typeof opts.guestAttempted === 'object')
    ? opts.guestAttempted : { attempted: false };
  let pinMismatchNoticeShown = false;
  const notePinMismatch = (line) => {
    if (pinMismatchNoticeShown) return;
    pinMismatchNoticeShown = true;
    if (typeof opts.onPinMismatch === 'function') {
      try { opts.onPinMismatch(line); } catch { /* notice only */ }
    } else {
      console.error('  ' + line);
    }
  };
  const rawCompleteFn = completeFn;
  const dispatchComplete = async (model, msgs, extra) => {
    if (isGuestModel(model)) {
      const twoIds = guestAttempted.veniceTwoIds || (guestAttempted.veniceTwoIds = new Set());
      if (opts.veniceTwo && twoIds.has(model.id)) {
        const err = new Error('Venice two: route already attempted this turn (cap guard, no rotation)');
        err.guestAlreadyAttempted = true; err.retryable = false; throw err;
      }
      if (guestAttempted.attempted && !(opts.veniceTwo && twoIds.size < VENICE_TWO_DEFS.length)) {
        const err = new Error('Venice guest already attempted this turn; one guest call per turn (cap guard, no rotation)');
        err.guestAlreadyAttempted = true;
        err.retryable = false;
        throw err;
      }
      guestAttempted.attempted = true;
      if (opts.veniceTwo) twoIds.add(model.id);
    }
    // No-signup routes: cover every dispatch path that skips the first
    // loop pre-check (nudge, race, second pass) so one request is counted
    // once and a capped route rests until 00:00 UTC. The first-loop
    // pre-check reserves and passes the flag, so this is a no-op there.
    let noSignupReservedHere = extra?.noSignupCapReserved === true;
    if (model.provider === 'grexlabs' && isOfficialGrexUrl(model.url)) {
      const reach = await probeGrexReachability({ env: noSignupEnv });
      if (!reach.reachable) throw grexBlockedError(reach, model.providerLabel || 'GrexLabs');
    }
    if (modelUsesNoSignupCaps(model) && !noSignupReservedHere) {
      try {
        const cap = String(model.provider || '').trim().toLowerCase() === 'ovh'
          ? await reserveOvhPaced({ env: noSignupEnv, maxWaitMs: 65_000 })
          : await reserveNoSignupCall(model.provider, { env: noSignupEnv, modelId: model.id });
        if (!cap.ok) throw noSignupCapError(model.provider, cap);
        noSignupReservedHere = true;
      } catch (err) {
        if (err?.capped || err?.rateLimited || err?.blocked || err?.poolEmpty || err?.code === 'NO_SIGNUP_DAILY_CAP' || err?.code === 'NO_SIGNUP_RATE_LIMIT' || err?.code === 'NO_SIGNUP_BLOCKED' || err?.code === 'NO_SIGNUP_POOL_EMPTY') throw err;
        // Local cap state unavailable: never block the model request on it.
      }
    }
    const nextExtra = { ...(extra || {}) };
    if (noSignupReservedHere) nextExtra.noSignupCapReserved = true;
    if (extra?.noSignupSingleFlightHeld === true) nextExtra.noSignupSingleFlightHeld = true;
    const callModel = nextExtra.noSignupSingleFlightHeld === true
      ? { ...model, [NO_SIGNUP_SINGLE_FLIGHT_HELD]: true }
      : model;
    const reply = await rawCompleteFn(callModel, msgs, nextExtra);
    // Audit 503 served-vs-requested, computed ONCE here for
    // every shape (main walk, nudge, race, seed, second pass —
    // all dispatch through this wrapper): credit/strike lands
    // on who served, never who was requested; the winner is
    // labelled served. Registry alias (Inferway qwen3.8 ->
    // qwen4 backend) is exempt, strict pin included. A known
    // non-demoted substitute may win non-strict, labelled and
    // credited as served; a demoted or unknown served identity
    // is a failed attempt and the walk moves on; a strict-pin
    // mismatch (incl. missing/conflicting identity, 477-479)
    // is invalid and walks. Non-strict conflict/missing keeps
    // the 478/480 behaviour (answers, credits nobody).
    if (reply && typeof reply === 'object') {
      const ids = collectServedIdentities(reply, { reply: true });
      const served = ids.values[0] || null;
      const requestedId = String(model?.id ?? '').trim();
      const isPin = Boolean(opts.pinStrict && opts.pinFirst
        && normalizeIdentityPart(model?.provider) === normalizeIdentityPart(opts.pinFirst.provider)
        && requestedId === String(opts.pinFirst.id ?? '').trim()
        && requestedId !== 'any');
      const aliasExempt = served ? servedAliasExempt(model, served) : false;
      const mismatch = Boolean(served && !ids.conflict && !aliasExempt
        && requestedId !== 'any' && served !== requestedId);
      const demotedServed = Boolean(served && (isDemotedServedId(served) /* audit504 canonical demoted */
        || opts.routeHealth?.exactToolDemoted?.(`${model.provider}/${served}`)
        || opts.routeHealth?.exactToolDemoted?.(`horde/${served}`)));
      const knownServed = served
        ? isKnownServedId(served, models.map((m) => String(m.id).trim()))
        : false;
      const hordeRequested = normalizeIdentityPart(model?.provider) === 'horde'
        || normalizeIdentityPart(model?.auth) === 'horde';
      // Owner decision 1: accept a labelled same-family Horde substitute;
      // anything else (demoted, other family, conflict, missing) walks at once.
      const familySub = Boolean(mismatch && hordeRequested && served && !ids.conflict
        && ids.values.length <= 1 && !demotedServed && isLabelledSameFamilySubstitute(requestedId, served));
      // Router/auto seat: host-chosen served identity is expected.
      // Accept a non-demoted, non-conflicting served id (known or
      // not) and label/credit it as served below; demoted,
      // conflicting, and strict-pin mismatches still reject.
      const routerAuto = isRouterAutoRequestedId(requestedId);
      const verdict503 = {
        served, requestedId, mismatch, aliasExempt,
        conflict: ids.conflict, demotedServed, knownServed, strictPin: isPin, familySub,
        routerAuto,
      };
      try {
        Object.defineProperty(reply, 'servedVerdict503', {
          value: verdict503, enumerable: false, configurable: true,
        });
      } catch { /* frozen reply: verdict recomputed at record time */ }
      const strictReject = isPin && (ids.conflict || !served || (mismatch && !familySub));
      const looseReject = !isPin && (routerAuto
        ? Boolean(ids.conflict || (served && demotedServed))
        : mismatch && (demotedServed || (!knownServed && !familySub)));
      if (strictReject || looseReject) {
        const pinMismatchLine = isPin
          ? (ids.conflict
            ? `Pinned model ${model.provider}/${model.id} returned conflicting served-model identities; the pin did not hold.`
            : !served
              ? `Pinned model ${model.provider}/${model.id} returned no served-model identity; the pin did not hold.`
              : `Pinned model ${model.provider}/${model.id} was not served; ${served} answered instead; the pin did not hold.`)
          : '';
        const err = new Error(isPin
          ? pinMismatchLine
          : ids.conflict
            ? `served model ${served || '(unproven)'} conflicts with another served-model identity; the requested route was not served, walking on.`
            : `served model ${served} ${demotedServed ? 'is demoted' : 'is unknown'}; the requested route was not served, walking on.`);
        if (isPin) {
          // One plain line for the owner: never pretend the pin held.
          notePinMismatch(pinNoticeText(model, served, ids.conflict === true));
        }
        if (served) err.servedModel = served;
        if (ids.values.length > 1) err.servedModels = ids.values;
        if (ids.conflict) err.servedConflict = true;
        err.servedMismatch = true;
        // 503 bookkeeping non-enumerable (not identity claims).
        Object.defineProperty(err, 'servedMismatch503', { value: true });
        Object.defineProperty(err, 'servedDemoted', { value: demotedServed });
        Object.defineProperty(err, 'servedUnknown', { value: Boolean(served && !knownServed) });
        err.servedMissing = !served && !ids.conflict;
        // Non-enumerable: carrier fields are bookkeeping, not
        // a served-identity claim for collectServedIdentities.
        Object.defineProperty(err, 'carrierProvider', { value: model.provider });
        Object.defineProperty(err, 'carrierModelId', { value: model.id });
        if (served && !ids.conflict && (normalizeIdentityPart(model.auth) === 'horde' || normalizeIdentityPart(model.provider) === 'horde')) {
          err.hordeWorker = served;
        }
        err.retryable = false;
        throw err;
      }
    }
    return reply;
  };
  completeFn = async (model, msgs, extra) => {
    if (isNoSignupSingleFlightProvider(model?.provider) && extra?.noSignupSingleFlightHeld !== true) {
      // One AbliteratedAI trial request at a time across gate, race, walk and
      // repair paths. The reservation happens inside this gate too, so a 403
      // trial gate or 429 cooldown recorded by the first request stops a
      // waiting request before it spends another slot.
      const release = await acquireNoSignupSingleFlight(model.provider, { signal: extra?.signal || opts.signal || null });
      try {
        return await dispatchComplete(model, msgs, { ...(extra || {}), noSignupSingleFlightHeld: true });
      } finally {
        release();
      }
    }
    return dispatchComplete(model, msgs, extra);
  };
  const isStrictPinRoute = (m) => Boolean(opts.pinFirst && opts.pinStrict && m
    && String(m.id ?? '').trim() === String(opts.pinFirst.id ?? '').trim()
    && m.provider === opts.pinFirst.provider
    && (!opts.pinFirst.source || !m.source || m.source === opts.pinFirst.source));
  const venicePinned = Boolean(opts.pinFirst && opts.pinStrict && isGuestModel(opts.pinFirst));
  const guestRequested = Boolean(opts.pinFirst && isGuestModel(opts.pinFirst));
  const strictUncensored = opts.uncensoredOnly === true
    || Boolean(opts.pinFirst && isDefaultUncensoredSeat(opts.pinFirst));
  let plan = buildFailoverPlan(models, tracker, { includeVeniceGuest: venicePinned || guestRequested || opts.veniceTwo === true, strictUncensored });
  if (opts.veniceTwo) {
    const order = new Map((Array.isArray(opts.veniceTwoOrder) ? opts.veniceTwoOrder : [])
      .map((m, i) => [`${m.provider}/${m.id}`, i]));
    plan = plan.filter((m) => order.has(`${m.provider}/${m.id}`))
      .sort((a, b) => order.get(`${a.provider}/${a.id}`) - order.get(`${b.provider}/${b.id}`));
  }
  if (opts.autoUncensored) {
    const orderKeys = new Set((Array.isArray(opts.autoOrder) ? opts.autoOrder : [])
      .map((m) => `${m.provider}/${m.id}`));
    if (orderKeys.size) {
      const rank = new Map((Array.isArray(opts.autoOrder) ? opts.autoOrder : [])
        .map((m, i) => [`${m.provider}/${m.id}`, i]));
      plan = plan
        .filter((m) => orderKeys.has(`${m.provider}/${m.id}`))
        .sort((a, b) => rank.get(`${a.provider}/${a.id}`) - rank.get(`${b.provider}/${b.id}`));
    } else {
      plan = [];
    }
  }
  if (opts.sessionBadModels?.size) {
    plan = plan.filter((m) => !sessionBadModelHas(opts.sessionBadModels, `${m.provider}/${m.id}`));
  }
  // Widened gate walk: routes that just failed this step are excluded
  // for this walk only, so widening cannot re-walk the same dead gate
  // route (live 2026-12-31: widened pool walked kilo only, then every
  // later step instant-failed). Not a park/strike: the next step may
  // pick the gate route again under its normal failure count.
  const excludeRoutes = new Set((Array.isArray(opts.excludeRoutes) ? opts.excludeRoutes : [])
    .map((x) => String(x ?? '').trim()).filter(Boolean));
  if (excludeRoutes.size) {
    plan = plan.filter((m) => !excludeRoutes.has(`${m.provider}/${m.id}`));
  }
  if (opts.veniceTwo) {
    // Strict Venice two: sequential walk over exactly GLM + DeepSeek
    // guest routes (shared Worker page: never concurrent). No other
    // rung, cap parks, no rotation.
    if (!plan.length) throw new FailoverError(veniceTwoAllOutText({ rows: VENICE_TWO_DEFS.map((def) => ({ def, model: null, parked: true })) }), []);
    const started = Date.now(); let firstTokenAt = null; let submittedAt = null;
    try {
      const out = await raceVeniceTwo(plan.slice(0, VENICE_TWO_DEFS.length), async (m, { signal, onToken, onSubmitted }) => {
        const reply = await completeFn(m, messages, {
          signal, veniceTwo: true, pinned: true,
          onSubmitted: () => { submittedAt ??= Date.now(); onSubmitted?.(); try { opts.onProgress?.('submitted'); } catch { /* display only */ } },
          onProgress: (k, chunk) => {
            if (k === 'submitted') { submittedAt ??= Date.now(); onSubmitted?.(); }
            if (k === 'token') { firstTokenAt ??= Date.now(); onToken(chunk || 'x'); }
            try { opts.onProgress?.(k, chunk); } catch { /* display only */ }
          },
        });
        if (isUnusableReply(reply) || isBrokenToolReply(reply) || isGuardrailFallbackReply(reply)) {
          // A reply arrived: the guest reply is spent. Marking it
          // submitted stops raceVeniceTwo burning the sibling.
          const err = new Error('unusable reply');
          err.submitted = true;
          if (firstTokenAt !== null) err.firstToken = true;
          throw err;
        }
        return reply;
      }, { hedgeMs: opts.veniceTwoHedgeMs ?? 8000, signal: opts.signal });
      tracker?.recordSuccess?.(out.model.provider, out.model.id);
      const clientTtft = Number(out.reply?.clientTiming?.ttftMs);
      return { model: out.model, reply: out.reply, attempts: [{ provider: out.model.provider, modelId: out.model.id, ok: true, latencyMs: Date.now() - started, ttftMs: Number.isFinite(clientTtft) ? clientTtft : (firstTokenAt ? firstTokenAt - started : null), ...(submittedAt ? { submitMs: submittedAt - started } : {}) }] };
    } catch (err) {
      if (/cap|429|rate.?limit/i.test(String(err?.message ?? err))) tracker?.parkProvider?.('venice-guest', 15 * 60 * 1000);
      throw new FailoverError(`${veniceTwoAllOutText({ rows: VENICE_TWO_DEFS.map((def) => ({ def, model: plan.find((m) => m.id === def.id) || null, parked: true })) })} (${String(err?.message ?? err)})`, []);
    }
  }
  // The caller's chosen model goes first: /model must actually mean
  // something, so a pinned model jumps the rank order instead of the
  // chain re-sorting it to the back (that used to make /model horde
  // still try Kilo first).
  // An explicit user pin (opts.pinStrict, from --model / /model) is
  // exact: the walk contains that route and no other. It used to be
  // a mere preference — and in the CLI it was not even wired, so a
  // parked or cooling venice-guest pin silently answered from a weak
  // Horde rung instead (live 2026-12-17). A strict pin that is
  // quota-parked, blacklisted, disabled, or gone from the catalogue
  // fails plainly naming the pin; another provider is never
  // substituted. The quota park still holds (a spent venice-guest
  // cap is not re-burned because it was pinned), it just stops
  // being silent. A non-strict pinFirst (internal preference) keeps
  // the old promote-if-healthy behaviour.
  const fullPlan = plan;
  let strictFallbacks = [];
  let pinnedUnavailable = null;
  if (opts.pinFirst && opts.pinStrict) {
    const { id, provider } = opts.pinFirst;
    const samePin = (m) => String(m.id).trim() === String(id).trim() && m.provider === provider &&
      (!opts.pinFirst.source || !m.source || m.source === opts.pinFirst.source);
    const candidate = (Array.isArray(models) ? models : []).find(samePin) || null;
    if (isGuestModel(opts.pinFirst)) {
      // Keep the strict pin exact (one guest attempt, no sibling burn).
      // A capped failure parks the guest route (audit 473); another
      // provider is never substituted under a strict pin.
      const guestRows = plan.filter((m) => isGuestModel(m));
      const pinned = guestRows.find(samePin) || null;
      const pinnedReady = pinned &&
        !tracker?.modelFailedRecently?.(pinned.provider, pinned.id) &&
        !tracker?.modelParked?.(pinned.provider, pinned.id) &&
        !tracker?.modelParked?.('venice-guest', pinned.id) &&
        !tracker?.isQuotaBlocked?.(provider) &&
        !tracker?.isQuotaBlocked?.('venice-guest');
      plan = pinnedReady ? [pinned] : [];
      strictFallbacks = [];
    } else {
      // A pinned Horde worker keeps horde/any as the same-provider general
      // fallback: if that worker is offline or marked bad, the task still runs
      // on another uncensored Horde worker instead of failing the turn.
      const anyFallback = provider === 'horde' && id !== 'any'
        ? (Array.isArray(models) ? models : []).find((m) => m.provider === 'horde' && m.id === 'any' && !m.disabled) || null
        : null;
      // Prefer named Horde workers ahead of the random horde/any pool: the
      // any pool can win a race and then serve slow or junk workers for the
      // rest of the task. Keep horde/any as the last same-provider fallback.
      const namedHordeFallback = provider === 'horde' && id !== 'any'
        ? plan.filter((m) => m.provider === 'horde' && m.id !== 'any' && !samePin(m) && !isWeakRung(m))
        : [];
      plan = [
        ...plan.filter(samePin),
        ...namedHordeFallback,
        ...(anyFallback ? [anyFallback] : []),
      ];
      const weakHorde = (m) => (m.provider === 'horde' || m.auth === 'horde') && isWeakRung(m);
      // Audit route-wait: a pinned route that gives no answer must move to
      // the next working uncensored route by itself. The CLI sets this flag
      // for non-guest pins; the fallback ladder joins the plan (and can race
      // the pinned route), so a silent pin never stops the task or asks the
      // owner to type continue. Venice-guest stays one exact capped call.
      if (opts.pinSilentFallback && !isGuestModel(opts.pinFirst)) {
        for (const m of fullPlan) {
          if (isGuestModel(m) || weakHorde(m) || samePin(m)) continue;
          if (!plan.some((p) => p.provider === m.provider && p.id === m.id)) plan.push(m);
        }
      }
      // A route parked after a stalled/timed-out attempt is not re-hit on
      // the next walk or auto-continue slice. A pinned Horde worker may
      // still use an unparked horde/any same-provider fallback; otherwise
      // the pin fails plainly instead of repeating the same hang. Under
      // pinSilentFallback the fallback ladder stays even when the pin parks.
      plan = plan.filter((m) => (samePin(m)
        ? !tracker?.modelParked?.(provider, id)
        : !tracker?.modelParked?.(m.provider, m.id)));
      if (plan.length) {
        // Model-quality failures may still climb down the normal ladder;
        // provider/transport/auth errors keep an exact pin and never switch
        // except on a staged 100k build where a slow pinned route must not
        // sit out the provider wait while another free route can answer.
        // Fallbacks never include venice-guest: one pinned guest call
        // max, sibling guest rungs share the same ~8/day cap.
        strictFallbacks = fullPlan.filter((m) => !isGuestModel(m) && !weakHorde(m) &&
          !plan.some((p) => p.provider === m.provider && p.id === m.id));
        if (opts.bigPromptFastFallback && strictFallbacks.length && plan.length < 2) {
          const fb = strictFallbacks[0];
          plan.push(fb);
          strictFallbacks = strictFallbacks.slice(1);
        }
      }
    }
    const pinReason = !candidate
      ? 'is not in the current model catalogue'
      : candidate.disabled
        ? 'is disabled in the current model catalogue'
        : tracker?.modelParked?.(provider, id)
          ? (tracker?.modelParkReason?.(provider, id) ? `is parked: ${tracker.modelParkReason(provider, id)}` : 'is parked after a timed-out attempt')
          : tracker?.isQuotaBlocked?.(provider)
            ? `is parked or rate-limited for about ${Math.ceil(tracker.quotaRemainingMs(provider) / 1000)}s`
            : (tracker?.isBadModel?.(provider, id) ||
               sessionBadModelHas(opts.sessionBadModels, `${provider}/${id}`))
              ? 'was rejected as an unknown model this session'
              : 'is not an eligible uncensored route right now';
    if (!plan.length) {
      pinnedUnavailable = opts.pinSilentFallback && !isGuestModel(opts.pinFirst) ? null : pinReason;
    }
    // A silent manual pin whose route is parked/absent must still say plainly
    // that the pin could not be reached before any fallback answers.
    if (opts.pinSilentFallback && !isGuestModel(opts.pinFirst) && !plan.some(samePin)) {
      const fallbackRow = plan.find((m) => !samePin(m)) || strictFallbacks.find((m) => !samePin(m)) || null;
      notePinMismatch(pinUnreachableText(opts.pinFirst, pinReason.replace(/^is /, ''), fallbackRow));
    }
  } else if (opts.pinFirst) {
    const { id, provider } = opts.pinFirst;
    // A preference pin is not an override of what is known broken. A
    // pinned provider the circuit breaker has parked stays where the
    // cooldown ordering put it. Promoting it regardless used to send every
    // turn back into the same dead primary first — the shipped default pin
    // is Horde, whose queue poll runs for two minutes — so a turn paid that
    // timeout before the chain could reach a keyless route that worked.
    if (!tracker?.isCoolingDown(provider)) {
      const idx = plan.findIndex((m) => m.id === id && m.provider === provider);
      if (idx > 0) {
        const [pinned] = plan.splice(idx, 1);
        plan.unshift(pinned);
      }
    }
  }
  // Task-based routing (lib/task-routing.mjs): a heavy/fast classification
  // reorders the chain for this run only — strongest routes first for a
  // heavy task, smallest/fastest first for a fast one. A pin always wins
  // over routing (a manual --model / /model choice is never reordered),
  // and the reorder never drops a route, so a preferred route being
  // down, slow, or out of quota still falls through to the normal order.
  // The retry/backoff/skip/quota logic below is untouched.
  if (opts.routeClass && !opts.pinFirst) {
    plan = orderRoutes(plan, opts.routeClass, tracker);
  }
  // Seat preference (non-manual default model): promoted like a pin,
  // but stickiness below may outrank it. Balanced steps used to pin
  // the seat every step, ignoring the rung that just answered and
  // re-paying dead queues (audit-provider 2026-12-16 item 3a).
  // A weak seat/sticky rung never jumps a stronger route outside an
  // explicit fast route: stickiness used to promote the weak rung
  // that answered last step over flagships on every balanced coding
  // step (the heavy-only gate missed them), and a weak default seat
  // did the same. Fast work keeps its small-first speed.
  const strongExists = plan.some((m) => !isWeakRung(m) && !isGuestModel(m));
  const weakJumpBlocked = (m) => strongExists && isWeakRung(m) && opts.routeClass !== 'fast';
  // Flagship never jumps to driver on heavy via seat/sticky/scope:
  // it plans/reviews/escalates behind tier-3 workhorses (#347).
  const flagshipJumpBlocked = (m) => opts.routeClass === 'heavy' && isBigFlagship(m);
  const accessPathEarly = opts.viaGateway ? 'gateway' : 'direct';
  // Owner decision 3: the winning route from the first step stays pinned
  // for the rest of the run, even when a manual pin named another route.
  const runWinner = tracker?.freshSuccess ? tracker.freshSuccess(accessPathEarly) : null;
  const runWinnerUsable = Boolean(runWinner && !isGuestModel(runWinner) && !tracker.isSliceParked?.(runWinner.provider, runWinner.modelId)
    && !tracker.isCoolingDown(runWinner.provider)
    && !tracker.isBadModel?.(runWinner.provider, runWinner.modelId)
    && !tracker.modelParked?.(runWinner.provider, runWinner.modelId)
    && !tracker.isRunFailed?.(runWinner.provider, runWinner.modelId)
    && !tracker.isQuotaBlocked?.(runWinner.provider));
  // An explicit strict pin that is still eligible stays first on the next
  // step. A per-request prompt-size gate leaves the pinned route eligible
  // while a fallback answers that step; the fallback must not take over the
  // rest of the run. When the pin itself failed the run, it is absent here
  // and the winner still leads as before.
  const strictPinInPlan = Boolean(opts.pinFirst && opts.pinStrict
    && plan.some((m) => m.provider === opts.pinFirst.provider
      && String(m.id).trim() === String(opts.pinFirst.id ?? '').trim()
      && (!opts.pinFirst.source || !m.source || m.source === opts.pinFirst.source)));
  if (runWinnerUsable && !strictPinInPlan) {
    let idx = plan.findIndex((m) => m.provider === runWinner.provider && m.id === runWinner.modelId);
    if (idx < 0) {
      const row = fullPlan.find((m) => m.provider === runWinner.provider && m.id === runWinner.modelId);
      if (row) { plan.unshift(row); idx = 0; }
    }
    if (idx > 0 && !weakJumpBlocked(plan[idx]) && !flagshipJumpBlocked(plan[idx])) {
      const [warm] = plan.splice(idx, 1);
      plan.unshift(warm);
    }
  }
  if (!runWinnerUsable && !opts.pinFirst && opts.seatFirst && !tracker?.isCoolingDown(opts.seatFirst.provider) && !tracker?.isSliceParked?.(opts.seatFirst.provider, opts.seatFirst.id)) {
    const idx = plan.findIndex((m) => m.id === opts.seatFirst.id && m.provider === opts.seatFirst.provider);
    if (idx > 0 && !weakJumpBlocked(plan[idx]) && !flagshipJumpBlocked(plan[idx])) { const [seat] = plan.splice(idx, 1); plan.unshift(seat); }
  }
  // Stickiness: the rung that answered the previous step goes first
  // on the next walk instead of re-paying the whole chain (dead
  // rungs, queues) for every model step of one task. Gated so it
  // cannot promote a weak answerer over stronger routes on heavy
  // work: venice-guest never sticks (cap), a cooling/parked/bad rung
  // never sticks, and on a heavy route only a tier-2+ rung (20B+ or
  // a documented flagship) sticks. A pin still wins.
  const scopePin = !runWinnerUsable && !opts.pinFirst && opts.scope && tracker?.pinnedForScope
    ? tracker.pinnedForScope(opts.scope, accessPathEarly)
    : null;
  if (!runWinnerUsable && scopePin) {
    const idx = plan.findIndex((m) => m.provider === scopePin.provider && m.id === scopePin.modelId);
    if (idx > 0 && !flagshipJumpBlocked(plan[idx])) {
      const [pinned] = plan.splice(idx, 1);
      plan.unshift(pinned);
    }
  } else if (!runWinnerUsable && !opts.pinFirst && tracker?.freshSuccess) {
    const sticky = tracker.freshSuccess(opts.viaGateway ? 'gateway' : 'direct');
    if (sticky && !isGuestModel(sticky) &&
        !tracker.isCoolingDown(sticky.provider) &&
        !tracker.isBadModel?.(sticky.provider, sticky.modelId) &&
        !tracker.modelParked?.(sticky.provider, sticky.modelId)) {
      const idx = plan.findIndex((m) => m.provider === sticky.provider && m.id === sticky.modelId);
      if (idx > 0 && !weakJumpBlocked(plan[idx]) && !flagshipJumpBlocked(plan[idx])) {
        const [warm] = plan.splice(idx, 1);
        plan.unshift(warm);
      }
    }
  }
  // Route health (lib/first-attempt.mjs): recorded first-attempt
  // success per route+task kind, live queue/eta, and recorded
  // latency reorder the walk within structural bands (see
  // reorderPlanByHealth) — venice-guest stays last, cooling/parked
  // stays demoted, 100B+ flagship stays behind tier-3 workhorses
  // on heavy (planner/reviewer, not driver). Applied after seat/stickiness so a seat
  // that keeps failing attempt 1 cannot hold first place on
  // preference alone; a sticky rung's fresh success is recorded
  // health too, so it normally keeps the lead it just earned.
  // Never under a pin: an exact pin is the whole walk, and a
  // preference pin is still the caller's explicit choice. Cold
  // start (no evidence) leaves the order exactly as built.
  // Every attempt below records back into the same health object,
  // so the next walk of this task already reflects this one.
  const healthTaskKind = opts.taskKind || opts.routeClass || 'general';
  if (!opts.pinFirst && opts.routeHealth) {
    // Two-process visibility (audit 466): another process's exact
    // verdict / park-era health lands before selection, no probe.
    try { opts.routeHealth.refreshExactTool?.(); } catch { /* health never breaks the walk */ }
    plan = reorderPlanByHealth(plan, opts.routeHealth, {
      taskKind: healthTaskKind,
      routeClass: opts.routeClass ?? null,
      tracker,
    });
  }
  // Live swarm state picks the walk order: usable routes first, recent
  // success and time-to-first-token/full-answer rank them, and a route
  // that just failed fast is demoted on the next step. Never under a pin.
  if (!opts.pinFirst && opts.swarmHealth) {
    try {
      plan = opts.swarmHealth.order(plan, { tracker, taskKind: healthTaskKind, routeClass: opts.routeClass ?? null, isBig: isBigFlagship });
    } catch { /* health bookkeeping must never break the walk */ }
  }
  // Fast-route preference (owner brief 2026-12-28): every task,
  // subagent, repair and money call prefers the fastest healthy route
  // that can take the prompt's tools and context, then falls back down
  // the list on error. Cold estimates use live-measured medians; recorded
  // route/swarm latency wins once fresh. The decision rows are printed so
  // a slow route is never chosen silently.
  const stickyStore = opts.queueRace && typeof opts.queueRace === 'object' ? opts.queueRace.sticky : (opts.sticky || null);
  const recordStickySuccess = (model, latencyMs) => {
    if (!stickyStore || !model || typeof stickyStore.record !== 'function') return;
    try {
      stickyStore.record(healthTaskKind, model, Number.isFinite(latencyMs) ? latencyMs : 1000, { lastGood: true });
    } catch { /* advisory */ }
  };
  let fastRoutePlanEvent = null;
  const slowState = opts.slowFallbackState && typeof opts.slowFallbackState === 'object'
    ? opts.slowFallbackState : null;
  const slowLimit = Math.max(0, Number.isFinite(Number(slowState?.limit))
    ? Number(slowState.limit)
    : (Number.isFinite(Number(opts.slowFallbackLimit)) ? Number(opts.slowFallbackLimit) : SLOW_FALLBACK_CAP));
  let slowRouteKeys = new Set();
  // Every route fails fast in a fast-routed walk (12 s). Slow/Horde routes
  // are still only attempted after the fast routes fail, but they do not hold
  // the turn for a 45-60 s public queue: one timed-out call must not add
  // minutes of wait (round-7 measured wait share).
  // Fast preference shortens only fast direct rungs; Horde uses its normal
  // per-call queue budget (55s) so an uncensored Horde fallback can answer.
  const hordeQueueWaitFor = (model) => (
    model?.provider === 'horde' || model?.auth === 'horde' ? undefined : FAST_DIRECT_ROUTE_WAIT_MS
  );
  let localSlowCalls = 0;
  const locallyBanned = new Set();
  const slowCallsUsed = () => Math.max(localSlowCalls, Number(slowState?.calls) || 0);
  const slowBlockReason = (model) => {
    const key = slowRouteKey(model);
    if (!key) return 'missing route key';
    if (locallyBanned.has(key) || slowState?.isBanned?.(model)) return 'banned for this prompt (text-only no tool call in build task)';
    if (slowCallsUsed() >= slowLimit) return `cap reached (${slowCallsUsed()}/${slowLimit})`;
    return '';
  };
  const reserveSlowCall = (model) => {
    const key = slowRouteKey(model);
    if (!slowRouteKeys.has(key)) return true;
    const blocked = slowBlockReason(model);
    if (blocked) {
      if (/cap reached/.test(blocked)) slowState?.markCapReached?.(`slow cap reached (${slowCallsUsed()}/${slowLimit}): slow routes skipped; next call must write`);
      return false;
    }
    localSlowCalls += 1;
    try { slowState?.noteCall?.(model); } catch { /* advisory */ }
    slowState?.noteReason?.('fast routes failed; slow text fallback used');
    return true;
  };
  if (!opts.pinFirst && opts.fastRoutePreference) {
    const ranked = rankFastRoutes(plan, {
      tracker,
      health: opts.routeHealth ?? null,
      swarmHealth: opts.swarmHealth ?? null,
      taskKind: healthTaskKind,
      requiresTools: Boolean(opts.requiresTools),
      promptChars: Number(opts.promptChars) || 0,
      maxOutputTokens: Number(opts.maxOutputTokens) || 2048,
      sticky: stickyStore,
      allowTextToolFallback: opts.allowTextToolFallback === true,
      slowFallbackState: slowState,
      slowFallbackLimit: slowLimit,
    });
    plan = ranked.plan;
    slowRouteKeys = new Set(Array.isArray(ranked.slowFallbackRoutes) ? ranked.slowFallbackRoutes : []);
    opts.fastRouted = true;
    if (slowState && slowLimit > 0 && slowCallsUsed() >= slowLimit) {
      slowState.markCapReached?.(`slow cap reached (${slowCallsUsed()}/${slowLimit}): slow routes skipped; next call must write`);
    }
    fastRoutePlanEvent = {
      type: 'route-plan', phase: 'plan',
      callPurpose: opts.callPurpose || 'task',
      requiresTools: Boolean(opts.requiresTools),
      promptChars: Number(opts.promptChars) || 0,
      decisions: ranked.decisions,
      keptCount: ranked.keptCount,
      droppedCount: ranked.droppedCount,
      fellBack: ranked.fellBack,
      textProtocolFallback: ranked.textProtocolFallback === true,
      slowFallbackRoutes: [...slowRouteKeys],
      slowCap: ranked.slowCap || null,
      planCount: ranked.plan.length,
      noToolCapableRoute: ranked.noToolCapableRoute === true,
      stickyKey: ranked.stickyKey || null,
    };
    if (!ranked.plan.length && opts.requiresTools) {
      const reopen = Math.max(5_000, Math.min(30_000, Number(tracker?.soonestReopenMs?.()) || 30_000));
      const slowMsg = ranked.slowCap?.reached && slowLimit > 0
        ? ` Slow fallback cap reached (${Math.min(slowCallsUsed(), slowLimit)}/${slowLimit}); slow routes are skipped so the rest is spent writing.` : '';
      const err = new FailoverError(`No tool-capable route is available right now; waiting for one to reopen instead of answering without tools.${slowMsg}`, []);
      err.toolCapableRequired = true;
      err.zeroRequests = true;
      err.retryWaitMs = reopen;
      throw err;
    }
  }
  // Heavy weak-rung deferral. Ordering strong-first was not enough:
  // when strong rungs flap mid-task the walk fell through to weak
  // rungs (mini-magnum/Stheno/Rocinante) whose answers drifted
  // off-spec and thrashed for 43 steps (live 2026-12-16, same ca
  // task passed in 297s on strong rungs, timed out at 1200s on
  // weak ones). Weak rungs are held out entirely while a strong
  // rung is in the plan, so the walk fails honestly and outage
  // survival re-walks for the strong rung instead of landing a
  // coding/research step on a weak rung that drifts. The old
  // two-walk cap let the third walk answer weak while flagships
  // still existed in the chain — exactly the landing this prevents.
  // When every strong rung is parked/filtered out of the plan, weak
  // rungs answer again: progress in a real collapse, never weak
  // over an available flagship. Venice-guest is exempt (already
  // last resort, capped). A pin wins.
  let deferredWeakRungs = false;
  const hadRunFailedStrong = (Array.isArray(models) ? models : []).some((m) =>
    m && !m.disabled && !isWeakRung(m) && !isGuestModel(m)
    && tracker?.isRunFailed?.(m.provider, m.id)
    && !tracker?.modelParked?.(m.provider, m.id)
    && !tracker?.isQuotaBlocked?.(m.provider));
  if (opts.routeClass === 'heavy' && !opts.pinFirst && !opts.allowWeakRungs && !opts.fastRouted &&
      (plan.some((m) => !isWeakRung(m) && !isGuestModel(m)) || hadRunFailedStrong) &&
      plan.some((m) => isWeakRung(m))) {
    plan = plan.filter((m) => !isWeakRung(m));
    deferredWeakRungs = true;
  }
  // horde/any is a random G4/devstral worker with no named route. Keep it
  // behind every named Horde worker in an unpinned walk: promoting it to
  // index 1 made slow/junk workers answer ahead of known-good routes.
  if (!opts.pinFirst) {
    const isAnyHorde = (m) => (m.provider === 'horde' || m.auth === 'horde') && m.id === 'any';
    const anyModels = plan.filter(isAnyHorde);
    if (anyModels.length) {
      const named = plan.filter((m) => !isAnyHorde(m));
      let lastHorde = -1;
      named.forEach((m, i) => { if (m.provider === 'horde' || m.auth === 'horde') lastHorde = i; });
      plan = lastHorde >= 0
        ? [...named.slice(0, lastHorde + 1), ...anyModels, ...named.slice(lastHorde + 1)]
        : [...named, ...anyModels];
    }
  }
  // Audit 461 sequential demotion: race unavailable (gateway mode,
  // race budget/park, opt-out) used to pay the full slow Inferway
  // latency first every step because only race ordering knew the
  // seed was stale. Two persisted samples >15s put the backend
  // (both alias ids) behind the first idle Horde in the walk too;
  // warm/fast, expired, no-idle-Horde, and any pin keep the front.
  if (!opts.pinFirst && opts.routeHealth) {
    if (!opts.fastRouted) plan = demoteSlowInferway(plan, opts.routeHealth, { taskKind: healthTaskKind, tracker });
  }
  let maxAttempts = opts.maxAttempts || plan.length;
  // Provider diversity inside the attempt budget. The budget is small
  // (fast 4, balanced 6) and one family can fill it entirely: up to
  // twelve Horde rungs rank ahead of venice-guest, so a walk where
  // the first rungs fail never reached venice or any other
  // provider at all, and every outage re-walk repeated the same
  // truncated slice — J's "instantly stops saying every model wasn't
  // available" even after the wait-and-re-walk fix. Before a walk
  // may fail into a long outage park, it must have tried route
  // diversity: the best route of each provider the budget window
  // never reaches (up to three, non-venice first; venice-guest
  // stays the last resort) moves to just past the window and the
  // budget grows by those attempts. One diverse route was not
  // enough when that provider was down too and a third sat untried
  // behind it. The extra attempts only happen when the whole
  // window already failed, so a healthy walk is unchanged.
  if (plan.length > maxAttempts) {
    const windowProviders = new Set(plan.slice(0, maxAttempts).map((m) => m.provider));
    const beyond = plan.slice(maxAttempts)
      .filter((m) => !windowProviders.has(m.provider))
      .sort((a, b) => isGuestModel(a) - isGuestModel(b));
    const diverse = [];
    const diverseProviders = new Set();
    for (const m of beyond) {
      if (diverseProviders.has(m.provider)) continue;
      diverseProviders.add(m.provider);
      diverse.push(m);
      if (diverse.length >= 3) break;
    }
    if (diverse.length) {
      plan = plan.filter((m) => !diverse.includes(m));
      plan.splice(maxAttempts, 0, ...diverse);
      maxAttempts += diverse.length;
    }
  }
  const repairRouteReply = (reply) => {
    const repaired = repairAssistantReply(reply, {
    allowUnknownTools: true,
    baseTools: opts.baseTools,
    knownTools: opts.knownTools,
    extraSchemas: opts.extraSchemas,
    // Audit 501 exact scope, when the caller knows it.
    exactTools: opts.exactTools,
    allowedTools: opts.allowedTools,
    scopedTools: opts.scopedTools,
    allowedTool: opts.allowedTool,
    // Audit 502 exact count beside exact scope.
    exactCount: opts.exactCount,
    maxCalls: opts.maxCalls,
    exactOne: opts.exactOne,
    toolContext: opts.toolContext,
    expectedTool: opts.expectedTool,
    });
    // Audit 503: carry the served verdict across repair (a
    // repaired copy dropped it and the mismatch nudge fired).
    if (reply?.servedVerdict503 && repaired && typeof repaired === 'object'
      && !repaired.servedVerdict503) {
      try {
        Object.defineProperty(repaired, 'servedVerdict503', {
          value: reply.servedVerdict503, enumerable: false, configurable: true,
        });
      } catch { /* frozen */ }
    }
    return repaired;
  };
  // Audit 503 winner label = served: a known substitute that
  // wins is returned under its own id/label (plan row when it
  // has one), never the requested route's. Alias-exempt and
  // exact serves keep the requested row.
  const servedWinnerModel = (model, reply) => {
    const v = reply?.servedVerdict503;
    const anyServed = String(model?.id ?? '').trim() === 'any'
      ? (v?.served || reply?.hordeWorker?.trim() || null) : null;
    if (anyServed) {
      const row = plan.find((m) => String(m.id).trim() === anyServed);
      return row || { ...model, id: anyServed, label: `${anyServed} uncensored` };
    }
    if (!v?.mismatch || !v.served) return model;
    const row = plan.find((m) => String(m.id).trim() === v.served);
    if (row) return row;
    // A router's host-chosen served model is labelled as itself,
    // never dressed as an uncensored build it may not be.
    return v.routerAuto
      ? { ...model, id: v.served, label: `${v.served} (served via ${model.provider}/${model.id})` }
      : { ...model, id: v.served, label: `${v.served} uncensored` };
  };
  const servedWinnerId = (model, reply) => servedWinnerModel(model, reply).id;
  // Audit 503 strict-mismatch carrier park, once per walk: the
  // dispatch carrier that substituted is parked briefly so a
  // repin does not immediately requeue the same carrier; the
  // served substitute is not quality-struck for answering, and
  // the requested pin is not demoted (park != strike).
  const carrierParked503 = new Set();
  const parkCarrier503 = (err, model) => {
    if (!err?.servedMismatch503) return;
    const provider = err.carrierProvider || model?.provider;
    const id = err.carrierModelId || model?.id;
    if (!provider || !id) return;
    const key = `${provider}/${id}`;
    if (carrierParked503.has(key)) return;
    carrierParked503.add(key);
    tracker?.parkModel?.(provider, id);
  };
  const noteRouteError = (model, kind, reply = null) => {
    // Audit 476: strike who served, not who was asked. A Horde
    // reply with no served-worker proof strikes nobody.
    // Audit 503: every mismatch shape strikes served, never
    // requested (alias-exempt serves strike the requested row,
    // which is the same backend).
    const servedIds = collectServedIdentities(reply || {}, { reply: true });
    if (servedIds.conflict) return 0; // audit 479: who served is unproven, strike nobody
    const servedRaw = servedIds.values[0] || null;
    const hordeRoute = normalizeIdentityPart(model.provider) === 'horde'
      || normalizeIdentityPart(model.auth) === 'horde';
    const mismatch503 = Boolean(reply?.servedVerdict503?.mismatch)
      || Boolean(servedRaw && String(model.id).trim() !== 'any'
        && servedRaw !== String(model.id).trim()
        && !servedAliasExempt(model, servedRaw));
    const served = hordeRoute || mismatch503 ? servedRaw || null : null;
    if (hordeRoute && reply && !served) return 0;
    const strikes = tracker?.recordRouteError?.(model.provider, served || model.id, kind) || 0;
    emitEvent({ type: 'route-error', phase: 'first', kind, strikes, ...routeFields(model) });
    return strikes;
  };
  function pinNoticeText(model, served, conflict = false) {
    const req = `${model.provider}/${model.id}`;
    const hold = conflict
      ? 'returned conflicting served-model identities; the pin did not hold.'
      : !served
        ? 'returned no served-model identity; the pin did not hold.'
        : `was not served; ${served} answered instead; the pin did not hold.`;
    const fallback = [...plan, ...strictFallbacks].find((m) =>
      m && !(String(m.id).trim() === String(model.id).trim() && m.provider === model.provider));
    return fallback
      ? `Pinned model ${req} ${hold} Using fallback ${fallback.provider}/${fallback.id}.`
      : `Pinned model ${req} ${hold} Stopping instead of substituting silently.`;
  }
  // Plain notice when the pinned route cannot be reached at all (queue too
  // long, worker offline, timeout, unusable reply): never silently route to
  // another model when the user asked for --model.
  function pinUnreachableText(model, reason, fallbackRow = null) {
    const req = `${model.provider}/${model.id}`;
    let why = String(reason || 'the route could not be reached');
    // A provider's upstream body can be arbitrary HTML. The plain notice names
    // the failure, never its markup or payload; keep the HTTP status prefix.
    if (/<[a-z!/][^>]*>/i.test(why)) why = why.split(/<[a-z!/]/i)[0].replace(/[\s\u2014\u2013:-]+$/, '').trim();
    why = why.replace(/^is /, '').replace(/\s+/g, ' ').trim().slice(0, 180) || 'the route could not be reached';
    const fallback = fallbackRow || [...plan, ...strictFallbacks].find((m) => m && !isStrictPinRoute(m));
    return fallback
      ? `Pinned model ${req} could not be reached (${why}); using fallback ${fallback.provider}/${fallback.id}.`
      : `Pinned model ${req} could not be reached (${why}); stopping instead of substituting silently.`;
  }
  const notePinFailure = (model, reason) => {
    if (!isStrictPinRoute(model)) return;
    const fallbackRow = [...plan, ...strictFallbacks].find((m) => m && !isStrictPinRoute(m)) || null;
    notePinMismatch(pinUnreachableText(model, reason, fallbackRow));
  };
  const allowStrictFallbacks = () => {
    if (!opts.pinFirst || !opts.pinStrict || !strictFallbacks.length) return;
    for (const fb of strictFallbacks) {
      if (!plan.some((m) => m.provider === fb.provider && m.id === fb.id)) plan.push(fb);
    }
    maxAttempts = Math.max(maxAttempts, plan.length);
    strictFallbacks = [];
  };
  const attempts = [];
  const uncensoredPreFailures = [];
  if (opts.uncensoredOnly === true && !opts.autoUncensored && !opts.veniceTwo) {
    const seenPre = new Set();
    for (const m of Array.isArray(models) ? models : []) {
      if (!m || !isStrictUncensoredModel(m)) continue;
      const key = `${m.provider}/${m.id}`;
      seenPre.add(key);
      if (plan.some((p) => p.provider === m.provider && p.id === m.id) || m.disabled === true) {
        if (m.disabled === true) uncensoredPreFailures.push({ provider: m.provider, modelId: m.id, skipped: true, reason: 'disabled in the current catalogue', error: 'disabled' });
        continue;
      }
      let reason = '';
      if (tracker?.isQuotaBlocked?.(m.provider)) reason = tracker.quotaParkReason?.(m.provider) || 'capped or rate-limited after a provider quota answer';
      if (!reason && tracker?.modelParked?.(m.provider, m.id)) reason = tracker.modelParkReason?.(m.provider, m.id) || 'parked after a timed-out attempt';
      if (!reason && tracker?.isBadModel?.(m.provider, m.id)) reason = 'rejected as an unknown model this session';
      if (!reason && tracker?.isCoolingDown?.(m.provider)) reason = 'cooling down after repeated failures';
      if (!reason) reason = 'not eligible for this route';
      uncensoredPreFailures.push({ provider: m.provider, modelId: m.id, skipped: true, reason, error: reason });
    }
  }
  let lastError = null;
  let swarmFailures = 0;
  let lastFailedModel = null;
  const maxSwarmRepairs = Number.isFinite(Number(opts.maxSwarmRepairs)) ? Math.max(0, Number(opts.maxSwarmRepairs)) : 2;
  const nudged = new Set();
  const blockedThisTurn = new Set();
  // Access blocks are scoped to the egress that earned them: a
  // TimeoutIP through the gateway blocks the gateway's IP, a direct
  // TimeoutIP blocks this device's IP. Sharing one park across both
  // paths meant the direct fallback inherited the gateway's block
  // and sent zero requests for ~5 minutes a cycle (live 2026-12-16),
  // even though the phone's connection had never been tried. Within
  // one path the park still skips every sibling on the blocked
  // egress, and a block on this device's own connection is honoured
  // for its full park — the direct walk never routes around it.
  const accessPath = opts.viaGateway ? 'gateway' : 'direct';
  const accessBlocks = opts.accessBlocks ?? new Map();
  const accessKey = model => `${accessPath}:${model.provider}`;
  const accessBlocked = model => (accessBlocks.get(accessKey(model)) ?? 0) > Date.now();
  const parkIpBlock = (model, err) => {
    if (!isHordeIpBlock(renderError(err))) return false;
    const delayMs = Math.min(Math.max(300_000, parseRetryAfterMs(err) ?? 0), MAX_IP_BLOCK_PARK_MS);
    accessBlocks.set(accessKey(model), Date.now() + delayMs);
    return true;
  };
  // Routes the gateway's own registry does not know (BAD_MODEL:
  // the worker is in the phone's live catalogue but not the
  // gateway's feed, or the gateway deployment lags the phone).
  // Remembered for the session so later gateway walks skip the
  // route without spending a call, and the attempt that learned it
  // is refunded below so it does not burn a chain slot. The direct
  // walk ignores this set entirely: the route may be fine direct.
  const gatewayBadModels = opts.gatewayBadModels ?? new Set();
  const emitEvent = (event) => {
    // Per-attempt decision rows are part of fast-route preference only;
    // legacy walks keep their exact event sequence for existing callers.
    if (event?.type === 'route-decision' && !opts.fastRoutePreference) return;
    try { opts.onEvent?.({ ...event, callPurpose: event.callPurpose || opts.callPurpose || 'task' }); } catch { /* narration must not break failover */ }
  };
  if (fastRoutePlanEvent) emitEvent(fastRoutePlanEvent);
  const routeFields = (model) => ({
    provider: model.provider,
    modelId: model.id,
    ...(numEta(model.eta) !== null ? { etaSeconds: numEta(model.eta) } : {}),
    ...(Number(model.queued) > 0 ? { queued: Number(model.queued) } : {}),
    ...(Number(model.jobs) > 0 ? { jobs: Number(model.jobs) } : {}),
  });
  const recordAttempt = (attempt, phase = 'first', { sharedTracker = true } = {}) => {
    const cancelledAttempt = attempt.cancelled === true || /^cancelled|sibling won|aborted|cancelled:/i.test(String(attempt.error ?? ''));
    // A long-prompt 403 is a per-request size refusal, not a route failure.
    // Never let it park, cool, bad-mark, quota-mark, degrade health or
    // run-fail the route: the next step's smaller prompt must hit the pinned
    // route again.
    const promptLengthGateAttempt = !attempt.ok && !attempt.skipped && (attempt.promptLengthGate === true
      || attempt.error?.promptLengthGate === true
      || attempt.error?.code === 'ABLITERATED_PROMPT_TOO_LONG'
      || /AbliteratedAI trial refuses prompts longer than/i.test(String(attempt.error?.message || attempt.error || '')));
    // Audit 476: health/exact credit the exact served Horde
    // worker, never the requested pin. A Stheno dispatch served
    // by gemma-heretic demoted Stheno on gemma's invalid tool
    // call. No served proof on a Horde reply = no exact verdict.
    const hordeServedId = typeof attempt.hordeWorker === 'string' && attempt.hordeWorker.trim()
      ? attempt.hordeWorker.trim() : null;
    const attemptModel0 = plan.find((m) => m.provider === attempt.provider && m.id === attempt.modelId);
    const hordeAttempt = normalizeIdentityPart(attempt.provider) === 'horde'
      || normalizeIdentityPart(attempt.auth) === 'horde'
      || normalizeIdentityPart(attemptModel0?.auth) === 'horde' || Boolean(hordeServedId);
    // Audit 503: credit/strike served on every mismatch shape,
    // never requested. Alias-exempt serve credits the requested
    // row (same backend); horde/any credits the worker. A
    // strict-pin known substitute rejected for identity alone
    // strikes nobody (park carrier only, in the error path);
    // demoted/unknown served strikes served.
    const servedConflict = attempt.servedConflict === true
      || (Array.isArray(attempt.servedModels) && new Set(attempt.servedModels).size > 1);
    const attemptServed = typeof attempt.servedModel === 'string'
      && attempt.servedModel.trim() ? attempt.servedModel.trim() : null;
    const mismatch503 = Boolean(attemptServed
      && String(attempt.modelId).trim() !== 'any'
      && attemptServed !== String(attempt.modelId).trim()
      && !servedAliasExempt(attemptModel0 || attempt.modelId, attemptServed));
    if (mismatch503) attempt.servedMismatch = true;
    const servedId = servedConflict ? null : hordeServedId
      || (mismatch503 ? attemptServed : null);
    const effectiveId = servedId || attempt.modelId;
    const nobodyWrongly503 = attempt.servedMismatch503 === true
      && !attempt.servedDemoted && !attempt.servedUnknown && !servedConflict;
    if (opts.swarmHealth && !attempt.skipped && sharedTracker && !servedConflict && !nobodyWrongly503 && !promptLengthGateAttempt) {
      try {
        const route = swarmRouteKey({ provider: attempt.provider, id: effectiveId });
        if (attempt.ok) {
          opts.swarmHealth.recordSuccess(route, { ttftMs: attempt.ttftMs ?? null, totalMs: attempt.latencyMs });
        } else {
          opts.swarmHealth.recordFailure(route, {
            error: attempt.error, status: attempt.status ?? null, fastMs: attempt.latencyMs, cancelled: cancelledAttempt,
          });
        }
      } catch { /* live health bookkeeping must never break failover */ }
    }
    // Route health learns from the walk itself, keyed by the exact
    // provider/id the next walk will order by. First attempt means
    // first real attempt of this walk: a rung that answers after
    // siblings failed is good, but not first-attempt proof, and a
    // nudge/second-pass win is not either. Skips never ran, and a
    // gateway-path failure (sharedTracker false) is evidence about
    // the gateway, not the route — neither is recorded, or the
    // direct fallback would inherit poisoned health. An empty or
    // unusable reply arrives here as a failed attempt, so failing
    // rungs sink in health exactly like any other failure.
    if (opts.routeHealth?.record && !attempt.skipped && sharedTracker && !servedConflict && !nobodyWrongly503 && !promptLengthGateAttempt) {
      const model = plan.find((m) => m.provider === attempt.provider && m.id === attempt.modelId);
      try {
        opts.routeHealth.record(`${attempt.provider}/${effectiveId}`, {
          taskKind: healthTaskKind,
          ok: attempt.ok,
          firstAttempt: attempt.ok && phase === 'first' && attempts.every((a) => a.skipped),
          latencyMs: attempt.latencyMs,
          failureKind: attempt.ok ? '' : classifyAttemptFailure(attempt.error),
          etaSeconds: numEta(model?.eta),
          queued: Number(model?.queued) > 0 ? Number(model.queued) : null,
          // Audit 466 exact-tool verdict from the production turn:
          // invalid tool calls = exact fail (persisted demotion);
          // a reply carrying a valid tool call = exact pass
          // (restores). Plain-text answers prove neither.
          // Audit 476: demote/restore only when served exact —
          // a Horde verdict with no served worker proves neither.
          // Audit 503: a SUBSTITUTE pass never restores a
          // demoted served rung (demoted depth stays demoted;
          // one pass does not undemote). An exact-served pass
          // still restores (466).
          exactTool: hordeAttempt && !servedId ? null
            : !attempt.ok && /^invalid tool calls/i.test(String(attempt.error ?? ''))
              ? 'fail'
              : attempt.ok && Number(attempt.toolCalls) > 0
                && !((mismatch503 || (hordeServedId
                    && hordeServedId !== String(attempt.modelId).trim()))
                  && (isDemotedServedId(effectiveId)
                    || opts.routeHealth?.exactToolDemoted?.(`${attempt.provider}/${effectiveId}`)))
                ? 'pass' : null,
        });
      } catch { /* health bookkeeping must never break failover */ }
    }
    attempts.push(attempt);
    // Venice guest is capped at about 8 replies a day on the Worker
    // egress. One failed attempt parks it for 15 minutes, so outage
    // survival cycles (lib/outage.mjs) and chain re-walks cannot burn
    // the whole daily cap retrying a route that just failed; the
    // uncapped Horde queue is the route worth re-walking.
    // Audit 475: identity is provider OR auth (a gateway alias row
    // provider 'gateway' auth 'venice-guest' never parked), and a
    // gateway timeout/rate-limit/transport failure parks too —
    // sharedTracker false used to leave park 0, so the direct
    // re-walk spent a second guest call the same turn. Only a
    // failure proving Venice was never reached (gateway registry
    // BAD_MODEL, token NO_KEY, shared validation, host answer)
    // skips the park and clears the turn mark, so the direct walk
    // may spend the turn's one call itself.
    const attemptModel = plan.find((m) => m.provider === attempt.provider && m.id === attempt.modelId);
    const guestAttempt = isGuestModel({ provider: attempt.provider, auth: attempt.auth })
      || isGuestModel(attemptModel);
    if (guestAttempt && !attempt.ok && !attempt.skipped && !attempt.guestAlreadyAttempted) {
      const neverReached = attempt.viaGateway === true
        && (attempt.gatewayHost === true
          || ['BAD_MODEL', 'NO_KEY', 'BAD_MESSAGES', 'MESSAGE_TOO_LONG', 'BAD_JSON', 'BAD_PREFS']
            .includes(attempt.code));
      if (neverReached) {
        guestAttempted.attempted = false;
      } else {
        // Audit 474: ANY other failed guest attempt parks the
        // WHOLE guest provider, cap or not, rate-limit included.
        // Cap classification can miss, and a non-cap failure used
        // to walk siblings burning the ~8/day cap.
        const parkMs = attempt.capped ? VENICE_GUEST_CAPPED_PARK_MS : VENICE_GUEST_PARK_MS;
        tracker?.parkModel?.('venice-guest', attempt.modelId, parkMs);
        tracker?.parkProvider?.('venice-guest', parkMs);
        if (attempt.provider !== 'venice-guest') {
          tracker?.parkModel?.(attempt.provider, attempt.modelId, parkMs);
        }
        blockedThisTurn.add('venice-guest');
      }
    }
    // Audit 480: conflicted served identity credits/strikes
    // nobody in tracker stats either (swarm/routeHealth already
    // skipped it; recordRouteStat/recordModelFailure still
    // landed on the requested route non-strict).
    // A failed/timed-out route rests for the rest of this run instead of
    // being retried on every step. A same-walk nudge success clears it.
    const runFailureParkOnly = attempt.viaGateway === true || attempt.code === 'NoEligibleWorker'
      || promptLengthGateAttempt
      || /NoEligibleWorker|KudosUpfront/i.test(String(attempt.error?.message || attempt.error || ''));
    // A fast direct route that failed one call (for example an unclassified
    // parse error after a long compaction) must not be removed for the whole
    // run: FLM/Kilo are healthy and fast on the next step. Repeat failures
    // still fall out through routeErrorDeprioritized (2 strikes) and parks.
    // Fast-route walks keep every failed rung in the fallback ladder for
    // the next call: parks/cooldowns and repeated-error deprioritisation
    // already move it down, while one bad request must not hide a healthy
    // fallback route (for example AbliteratedAI after a 400) for the run.
    if (!attempt.ok && !attempt.skipped && !cancelledAttempt && !attempt.guestAlreadyAttempted
      && attempt.viaGateway !== true) {
      const sliceFailureText = renderError(attempt.error);
      const sliceStatus = Number(attempt.status ?? attempt.error?.status ?? 0);
      if (sliceStatus === 429 || sliceStatus === 402 || isQuotaError(attempt.error)
        || /\b(?:429|402)\b|too many requests|rate[- ]?limit(?:ed)?|quota/i.test(sliceFailureText)) {
        tracker?.parkProviderForSlice?.(attempt.provider, `rate limited ${sliceStatus || 429}`);
      } else if (opts.parkUnavailableForSlice && ([502, 503, 504, 529].includes(sliceStatus)
        || /\b(?:502|503|504|529)\b|service unavailable|bad gateway|gateway timeout|overloaded/i.test(sliceFailureText))) {
        // Slice repairs only: a 503 route is parked for the slice so the
        // next repair step seats a live route instead of re-hammering it.
        // Outside slices the second pass may still re-probe after cooldown.
        tracker?.parkRouteForSlice?.(attempt.provider, attempt.modelId, `unavailable ${sliceStatus || 503}`);
      } else if (attempt.error?.queueTimeout || attempt.error?.routeTimeout
        || /queue timeout|timed out|timeout|route wait limit reached/i.test(sliceFailureText)) {
        tracker?.parkRouteForSlice?.(attempt.provider, attempt.modelId, 'timed out');
      }
    }
    const fastRouteWalk = opts.fastRouted === true;
    if (!attempt.ok && !attempt.skipped && !cancelledAttempt && !attempt.guestAlreadyAttempted
      && fastRouteWalk && FAST_DIRECT_PROVIDERS.has(String(attempt.provider ?? '').toLowerCase())) {
      const failureText = renderError(attempt.error);
      if ((attempt.error?.queueTimeout || /queue timeout|timed out|timeout/i.test(failureText))
        && !/cancelled|sibling won|aborted/i.test(failureText)) {
        // Park only the timed-out route, never the whole provider bucket:
        // one dead model must not park every prompt on the same shared IP.
        tracker?.parkModel?.(attempt.provider, attempt.modelId, 45_000);
      }
    }
    if (sharedTracker && !attempt.ok && !attempt.skipped && !cancelledAttempt && !attempt.guestAlreadyAttempted
      && String(attemptModel0?.source ?? attempt.source ?? '').toLowerCase() !== 'gateway') {
      const failureText = renderError(attempt.error);
      const status = Number(attempt.status ?? attempt.error?.status ?? 0);
      // Real outcomes decide what is usable now: 402/403/429 and timeout
      // parks this route (or its provider for an auth/access denial) instead
      // of retrying it on every call while another route is free. 429/402
      // quota parks are handled by parkQuota; 403/401 was only cooling a
      // provider after three failures, so one 403 route kept being picked.
      const providerKey = String(attempt.provider ?? '').toLowerCase();
      if (!promptLengthGateAttempt && (status === 401 || status === 403 || /auth\/access|invalid api key|forbidden/i.test(failureText))) {
        // Horde 403 is a worker/queue state (NoEligibleWorker/TimeoutIP), not
        // an auth denial: never park the shared Horde provider from it.
        if (providerKey !== 'horde' && providerFailureKind(attempt.error) === 'auth/access') {
          const gateReason = /trial[_ ]verification|verification required/i.test(failureText)
            ? 'trial verification required (HTTP 403)'
            : (attempt.capped || attempt.error?.capped ? (autoAttemptPlainReason(attempt) || 'capped') : `access refused (HTTP ${status})`);
          tracker?.parkProvider?.(attempt.provider, 10 * 60 * 1000, gateReason);
          tracker?.parkModel?.(attempt.provider, attempt.modelId, 10 * 60 * 1000, gateReason);
        }
      } else if (!cancelledAttempt && String(attempt.provider ?? '').toLowerCase() !== 'horde'
        && (attempt.error?.queueTimeout || /queue timeout|timed out|timeout|route wait limit reached/i.test(failureText))) {
        tracker?.parkModel?.(attempt.provider, attempt.modelId, 60_000);
      }
    }
    if (!attempt.ok && !attempt.skipped && !cancelledAttempt && !attempt.guestAlreadyAttempted
      && !guestAttempt && !runFailureParkOnly && !fastRouteWalk) {
      tracker?.markRunFailure?.(attempt.provider, attempt.modelId);
    }
    if (sharedTracker && !attempt.skipped && !cancelledAttempt && !servedConflict && !nobodyWrongly503) {
      tracker?.recordRouteStat?.(attempt.provider, effectiveId, attempt.ok);
      if (attempt.ok) {
        tracker?.clearModelFailure?.(attempt.provider, effectiveId);
        tracker?.noteScopeSuccess?.(opts.scope, attempt.provider, effectiveId, accessPath);
      } else if (!promptLengthGateAttempt) {
        tracker?.recordModelFailure?.(attempt.provider, effectiveId);
        tracker?.noteScopeFailure?.(opts.scope, attempt.provider, effectiveId);
      }
    }
    try { opts.onAttempt?.(attempt); } catch { /* a printed line must not break failover */ }
    // A cancelled race loser is a clean stop after a verified win, not a
    // provider failure: no failure line, no model switch, no health strike.
    if (!attempt.ok && !attempt.skipped && !cancelledAttempt) {
      emitEvent({
        type: 'route-failed',
        phase,
        provider: attempt.provider,
        modelId: attempt.modelId,
        latencyMs: attempt.latencyMs,
        error: attempt.error,
        ...(attempt.status ? { status: attempt.status } : {}),
      });
    }
    return attempt;
  };
  const retryOptions = (model, signal = opts.signal) => ({
    ...opts,
    noSameRouteRetryOnUnavailable: opts.noSameRouteRetryOnUnavailable
      ?? (opts.transientRetries === undefined && plan.length > 1 && (opts.maxAttempts === undefined || Number(opts.maxAttempts) > 1)),
    signal,
    onRetry: info => {
      // A 429 seen through the gateway is the gateway egress's limit;
      // parking the provider in the shared tracker would block the
      // direct walk, whose egress is a different limit entirely.
      if (!opts.viaGateway) rememberQuotaBackoff(tracker, model.provider, info);
      const enriched = { ...info, provider: model.provider, modelId: model.id };
      emitEvent({ type: 'retry', ...enriched });
      opts.onRetry?.(enriched);
    },
  });
  const parkQuota = (provider, err) => {
    blockedThisTurn.add(provider);
    tracker?.recordQuota?.(provider, err);
  };

  // Audit 474: no same-model rate-limit retries for venice-guest.
  // The old wait-60s-and-retry (2x) burned guest launches on a
  // route whose cap classification is unreliable; one guest call
  // per turn, then the provider park above. The opts knobs are
  // accepted and ignored so callers do not break.
  async function withVeniceRateLimitRetry(model, fn, signal, phase = 'first') {
    void signal; void phase;
    return fn();
  }

  /**
   * One delivery retry on the route that just returned nothing. Horde workers
   * answer an edgy prompt with an empty generation (seen
   * live 2026-11-23: a keylogger-for-my-own-laptop prompt and a crack-my-own-zip
   * prompt both came back as `empty reply`), and without this a cold worker
   * looks like a dead provider. Same route, one extra ask, at most once per
   * route, and only when the caller opted in. Returns a winning reply or null;
   * the attempt log stays honest either way.
   */
  async function nudgeRetry(model, started, nudge = EMPTY_REPLY_NUDGE, route = null, { force = false } = {}) {
    const key = `${model.provider}/${model.id}`;
    // A protocol correction is not optional delivery polish: the model
    // tried to act and got the format wrong, so it always gets the exact
    // shape handed back once before the chain walks past it.
    if ((!opts.emptyRetry && !force) || nudged.has(key)) return null;
    // No second ask on venice-guest: each call spends its tiny daily
    // cap, and the failed attempt already parked the route.
    if (isGuestModel(model)) return null;
    nudged.add(key);
    // No noteProgress here: a second ask is not progress, and resetting
    // the idle clock for it would let nudge retries stretch a stall.
    emitEvent({
      type: 'route-start',
      phase: 'nudge',
      reason: force ? 'correction' : 'empty-reply',
      ...routeFields(model),
    });
    try {
      // The nudge shares this route's budget: race it against the same
      // deadline instead of starting a fresh clock for the second ask.
      const rawAgain = await Promise.race([
        callWithTransientRetry(
          model,
          [...messages, { role: 'user', content: nudge }],
          route?.completeFn || completeFn,
          retryOptions(model, route?.signal)
        ),
        ...(route ? [route.timeout] : []),
      ]);
      const again = repairRouteReply(rawAgain);
      if (isUnusableReply(again) || isBrokenToolReply(again) || isGuardrailFallbackReply(again)) {
        const brokenAgain = isBrokenToolReply(again);
        const guardrailAgain = isGuardrailFallbackReply(again);
        noteRouteError(model, brokenAgain ? 'invalid tool calls' : 'unusable reply', again);
        emitEvent({
          type: 'reply-guard', guard: brokenAgain ? 'malformed' : guardrailAgain ? 'guardrail' : (isBlankReply(again) ? 'empty' : 'unusable'),
          phase: 'nudge', action: 'switch-route', error: brokenAgain ? 'invalid tool calls after retry' : guardrailAgain ? 'guardrail fallback reply' : 'unusable reply after retry',
          replyChars: String(again?.text ?? '').length, ...routeFields(model),
        });
        if (model.auth === 'horde') {
          rememberHordeReplyFailure(again, brokenAgain ? 'invalid tool calls' : 'unusable reply after retry', { emitEvent, model });
        }
      }
      if (!isUnusableReply(again) && !isBrokenToolReply(again) && !isGuardrailFallbackReply(again)) {
        settleJobs(model, route?.jobIds, 'consumed');
        const okAttempt = makeAttempt({
          provider: model.provider,
          modelId: model.id,
          auth: model.auth, hordeWorker: again?.hordeWorker ?? null, servedModel: again?.servedModel ?? null, reply: again ?? null,
          ok: true,
          latencyMs: Date.now() - started,
          toolCalls: Array.isArray(again?.toolCalls) ? again.toolCalls.length : 0,
        });
        recordAttempt(okAttempt, 'nudge');
        if (!collectServedIdentities(again || {}, { reply: true }).conflict) tracker?.recordSuccess(model.provider, servedWinnerId(model, again), accessPath, modelTier(model));
        const nudgeWinner = servedWinnerModel(model, again);
        recordStickySuccess(nudgeWinner, okAttempt.latencyMs);
        return { model: nudgeWinner, reply: again, attempts };
      }
      settleJobs(model, route?.jobIds, 'faulted');
      const stillBlank = makeAttempt({
        provider: model.provider,
        modelId: model.id,
        auth: model.auth, hordeWorker: again?.hordeWorker ?? null, servedModel: again?.servedModel ?? null, reply: again ?? null,
        ok: false,
        latencyMs: Date.now() - started,
        error: 'unusable reply after the delivery retry',
      });
      recordAttempt(stillBlank, 'nudge');
      return null;
    } catch (err) {
      opts.signal?.throwIfAborted();
      if (err?.terminal || isCancelled(err) || opts.stopOnFailure?.(err)) throw err;
      lastError = err;
      const failed = makeAttempt({
        provider: model.provider,
        modelId: model.id,
        ok: false,
        latencyMs: Date.now() - started,
        error: err,
      });
      recordAttempt(failed, 'nudge', { sharedTracker: !isGatewayPathError(err) });
      if (isGatewayPathError(err)) {
        if (err.code === 'BAD_MODEL') gatewayBadModels.add(`${model.provider}/${model.id}`);
        if (err.code === 'RATE_LIMIT') blockedThisTurn.add(model.provider);
      } else if (err?.status === 429 || err?.status === 402 || isQuotaError(err)) parkQuota(model.provider, err);
      if (err?.queueTimeout || err?.stalled || err?.hordeJobId || err?.hordeJobIds?.length) {
        settleJobs(model, [...(route?.jobIds || []), err?.hordeJobId, ...(err?.hordeJobIds || [])], 'preserved');
        for (const jobId of [...(route?.jobIds || []), err?.hordeJobId, ...(err?.hordeJobIds || [])].filter(Boolean)) rememberResume(model, jobId);
      } else settleJobs(model, route?.jobIds, 'faulted');
      return null;
    }
  }

  /**
   * One second chance per route before the red box.
   *
   * A walk that dies on a 429 burst, a 503, a dropped socket or a cold
   * worker's blank generation has learned that the route was busy for a
   * moment, not that it is down. Ending the turn there is what made a
   * flapping provider read as "it timed out and did nothing else", so after
   * the plan runs dry every route that failed for a reason which can clear
   * on its own is asked once more — without the per-route transient retry
   * (the first pass already spent it), and without Horde as a fresh submit:
   * re-asking Horde is a new anonymous queue job, exactly the two-minute
   * poll this pass exists to avoid. Horde's second chance is different —
   * it resumes polling the job the first pass already submitted, by id
   * (see hordeResume below). Providers parked by the circuit breaker or
   * by an explicit quota stay parked.
   */
  const secondChance = new Map(); // "provider/id" -> model
  const retryLater = (model) => {
    if (model.auth === 'horde') return;
    if (isGuestModel(model)) return; // audit 474: no second guest call this turn
    secondChance.set(`${model.provider}/${model.id}`, model);
  };

  /**
   * Horde jobs that timed out in the queue this turn, keyed "provider/id":
   * { model, jobId }. The job is still queued server-side with its
   * position kept, so the second pass resumes polling it instead of
   * submitting a fresh job to the back of the same backlog. Only a
   * queue-timeout error carrying a job id lands here — any other Horde
   * failure (a 503, a faulted job) has no job to resume and stays out.
   */
  const hordeResume = new Map();
  const rememberResume = (model, jobId) => { if (model && jobId) hordeResume.set(`${model.provider}/${model.id}/${jobId}`, { model, jobId }); };
  const forgetResume = (model, jobId) => { if (model && jobId) hordeResume.delete(`${model.provider}/${model.id}/${jobId}`); };
  // Every Horde job this walk submits must reach a terminal or
  // preserved status in metrics/checkpoint. Normal success used to
  // leave status 'submitted', so continue reseeded the finished
  // job and replayed its stale reply/tool call (audit P0 #369).
  const emitJob = (model, jobId, status) => {
    if (!model || !jobId) return;
    try { opts.onHordeJob?.({ jobId, status, provider: model.provider, modelId: model.id,
      promptHash: opts.promptHash || null,
      ...(status === 'consumed' ? { consumedAt: new Date().toISOString() } : {}) }); } catch { /* diagnostics only */ }
  };
  const settleJobs = (model, jobIds, status) => {
    for (const jobId of [...new Set(jobIds || [])].filter(Boolean)) {
      emitJob(model, jobId, status);
      if (status !== 'preserved') forgetResume(model, jobId);
    }
  };
  // Build tasks that still need their first deliverable may not accept a
  // text-only reply: a route that answers prose with no tool call loses
  // health and is banned for this prompt so it is not picked again.
  const isNoToolBuildReply = (reply) => opts.mustWrite === true && !opts.viaGateway
    && Array.isArray(reply?.toolCalls) && reply.toolCalls.length === 0
    && !reply?.textProtocolIntendedTool;
  const rejectNoToolBuildReply = (reply, model, started, phase = 'first') => {
    const reason = 'no tool call in build task';
    if (model.auth === 'horde') rememberHordeReplyFailure(reply, reason, { emitEvent, model });
    noteRouteError(model, reason, reply);
    locallyBanned.add(slowRouteKey(model));
    try {
      slowState?.ban?.(model, 'text-only reply with no tool call in build task');
      slowState?.noteReason?.('slow text-only no tool call; route banned for prompt');
    } catch { /* advisory */ }
    tracker?.parkModel?.(model.provider, model.id);
    const attempt = makeAttempt({
      provider: model.provider, modelId: model.id, auth: model.auth,
      hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null,
      reply: reply ?? null, ok: false, latencyMs: Date.now() - started,
      toolCalls: 0, error: reason,
    });
    recordAttempt(attempt, phase);
    emitEvent({
      type: 'reply-guard', guard: 'no-tool', phase,
      action: 'switch-route', error: reason,
      replyChars: String(reply?.text ?? '').length, ...routeFields(model),
    });
    emitEvent({ type: 'route-decision', phase: 'attempt', decision: 'dropped', reason, waitMs: Date.now() - started, ...routeFields(model) });
    lastError = new Error(reason);
    swarmFailures += 1; lastFailedModel = model;
    notePinFailure(model, reason);
    return attempt;
  };
  // Set by the first Horde queue timeout this turn: a sibling with no
  // known queue state waits on the same anonymous backlog, so trying it
  // would burn the same poll budget for the same timeout. The family
  // is skipped as a unit (logged, not silently dropped) and the chain
  // moves straight to the non-Horde routes. The exception is a sibling
  // the live feed showed idle (eta at or under HORDE_IDLE_ETA_SECONDS):
  // a pinned job waits on that model's own workers, and live
  // 2026-12-12 the E4B queue sat at wait_time 264s while the other
  // preferred rungs were eta 0 — skipping those idle rungs because a
  // busy sibling timed out threw away the working routes. Known-idle
  // siblings still get their attempt, bounded by a cap on Horde queue
  // timeouts per walk so a stale eta snapshot cannot burn the chain
  // one full budget at a time.
  let hordeCongested = false;
  let hordeQueueTimeouts = 0;
  // Set once a Horde attempt this walk proves the API is reachable (a
  // submitted job timing out in the queue, an unusable generation): a
  // network failure after that is a transient flap, not a dead route,
  // and must not skip the idle siblings. Live 2026-12-12 the pinned
  // busy rung early-abandoned in 4.4s, the next Horde attempt hit a
  // proxy socket hang-up, and the family skip then hid the idle
  // Qwen4 rung for two whole re-walks.
  let hordeReachedApi = false;
  const MAX_HORDE_QUEUE_TIMEOUTS = 3;
  const hordeKnownIdle = (m) => { const e = numEta(m.eta); return e !== null && e <= HORDE_IDLE_ETA_SECONDS; };
  // Same idea for a network failure to Horde's API: every Horde model
  // goes through the same host, so the rest of the family would fail
  // identically. Live 2026-12-10 the T7/T9 re-runs burned all 9 attempts
  // on Horde network errors and never reached Venice guest, because only
  // queue timeouts triggered the family skip. A dead route is not a
  // breaker trip: one failure is recorded, the provider is not parked
  // for 10 minutes, and later turns try Horde again.

  let hordeNetworkDead = false;
  let routesTried = 0;
  // Counts every attempt (first pass and second pass) for the per-route
  // budget; the budget itself is the same for every route today.
  let routeIndex = 0;

  // Live queue too long (queued over 100 or eta over 60s): skip the
  // worker before submit with a plain reason, never send a job into a
  // long queue. If every listed Horde worker is over the line, the
  // "any" entry is skipped too so direct and browser routes are reached
  // right away instead of probing Horde again.
  const listedHorde = plan.filter((m) =>
    (m.provider === 'horde' || m.auth === 'horde') && m.id !== 'any');
  const hordeAllTooLong = listedHorde.length > 0 && listedHorde.every((m) => hordeQueueSkipReason(m));
  const queueSkipReason = (model) => {
    const reason = hordeQueueSkipReason(model);
    if (reason) return reason;
    if ((model.provider === 'horde' || model.auth === 'horde') && model.id === 'any' && hordeAllTooLong) {
      return `queue too long: every listed Horde worker is over the limit (${HORDE_MAX_QUEUED} queued or ${HORDE_MAX_QUEUE_ETA_SECONDS}s eta)`;
    }
    return null;
  };
  const queuePreflightNoted = new Set();

  // Checkpoint-to-failover resume seeding: a Horde job recorded
  // before a kill/stop, bound to this exact prompt hash, is polled
  // FIRST. Resubmitting fresh would lose its queue position; a job
  // from a different prompt never seeds (hash mismatch = ignored).
  if (Array.isArray(opts.seedHordeJobs) && opts.seedHordeJobs.length && opts.promptHash) {
    // Dedupe by id, terminal tombstone wins over a stale submitted
    // copy of the same job anywhere in the list (consumed reseed).
    const seedTomb = new Set(opts.seedHordeJobs.filter((j) => j?.jobId &&
      (j.consumedAt || ['done','completed','faulted','failed','cancelled','canceled','expired','consumed','unusable','race-lost']
        .includes(String(j.status || '').toLowerCase()))).map((j) => j.jobId));
    const seedList = [...new Map(opts.seedHordeJobs.filter((j) => j?.jobId && !seedTomb.has(j.jobId))
      .map((j) => [j.jobId, j])).values()].slice(-4);
    // Total seed-poll budget split across seeds: 4 preserved jobs
    // each polling a full 180s resume budget burned 12 minutes
    // before any fresh route ran (long-explain queue timeout).
    const seedBudgetTotal = Number.isFinite(Number(opts.seedBudgetMs)) && Number(opts.seedBudgetMs) > 0
      ? Number(opts.seedBudgetMs) : 180_000;
    const seedStarted = Date.now();
    for (let seedIdx = 0; seedIdx < seedList.length; seedIdx += 1) {
      const seedJob = seedList[seedIdx];
      if (seedJob.promptHash !== opts.promptHash) continue;
      const submittedMs = seedJob.submittedAt ? Date.parse(seedJob.submittedAt) : NaN;
      if (Number.isFinite(submittedMs) && (Date.now() - submittedMs > 60 * 60_000 || submittedMs - Date.now() > 5 * 60_000)) continue;
      if (opts.stepHash && seedJob.stepHash && seedJob.stepHash !== opts.stepHash) continue;
      // Exact model when the job names one: polling it as 'any'
      // misattributes the reply and can bind the wrong step.
      const seedModel = plan.find((m) => (m.provider === 'horde' || m.auth === 'horde') &&
        (seedJob.modelId ? m.id === seedJob.modelId : true));
      if (!seedModel) continue;
      // A strict pin must be asked first: an old seed job for another route
      // must not answer before the pinned model is even tried.
      if (opts.pinFirst && opts.pinStrict && !isStrictPinRoute(seedModel)) continue;
      const seedRemaining = seedBudgetTotal - (Date.now() - seedStarted);
      if (seedRemaining <= 0) break;
      const seedBudgetMs = Math.max(1_000, Math.floor(seedRemaining / (seedList.length - seedIdx)));
      try {
        emitEvent({ type: 'route-start', phase: 'resume-seed', resume: true, ...routeFields(seedModel) });
        const reply = repairRouteReply(await completeFn(seedModel, messages, {
          resumeHordeJobId: seedJob.jobId, signal: opts.signal, hordeResumeBudgetMs: seedBudgetMs,
          onJobId: (id) => { try { opts.onHordeJob?.({ jobId: id, status: 'resuming', provider: seedModel.provider, modelId: seedModel.id }); } catch { /* diagnostics only */ } },
          onProviderStatus: (info) => emitEvent({ type: 'provider-status', phase: 'resume-seed', ...routeFields(seedModel), ...(info && typeof info === 'object' ? info : {}) }),
        }));
        if (!isUnusableReply(reply) && !isBrokenToolReply(reply) && !isGuardrailFallbackReply(reply)) {
          try { opts.onHordeJob?.({ jobId: seedJob.jobId, status: 'consumed', consumedAt: new Date().toISOString(), provider: seedModel.provider, modelId: seedModel.id, promptHash: opts.promptHash }); } catch { /* diagnostics only */ }
          recordAttempt(makeAttempt({ provider: seedModel.provider, modelId: seedModel.id, ok: true, auth: seedModel.auth, hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null, reply: reply ?? null, toolCalls: Array.isArray(reply?.toolCalls) ? reply.toolCalls.length : 0 }), 'resume-seed');
          if (!collectServedIdentities(reply || {}, { reply: true }).conflict) {
            tracker?.recordSuccess(seedModel.provider, servedWinnerId(seedModel, reply), accessPath, modelTier(seedModel));
          }
          const seedWinner = servedWinnerModel(seedModel, reply);
          recordStickySuccess(seedWinner, 1000);
          return { model: seedWinner, reply, attempts, resumedJobId: seedJob.jobId };
        }
        try { opts.onHordeJob?.({ jobId: seedJob.jobId, status: 'faulted', provider: seedModel.provider, modelId: seedModel.id, promptHash: opts.promptHash }); } catch { /* diagnostics only */ }
        recordAttempt(makeAttempt({ provider: seedModel.provider, modelId: seedModel.id, ok: false, error: 'resumed job reply unusable', auth: seedModel.auth, hordeWorker: reply?.hordeWorker ?? null, reply: reply ?? null }), 'resume-seed');
      } catch (err) {
        opts.signal?.throwIfAborted();
        if (err?.terminal || isCancelled(err)) throw err;
        lastError = err;
        recordAttempt(makeAttempt({ provider: seedModel.provider, modelId: seedModel.id, ok: false, error: err }), 'resume-seed');
        // Terminal seed failure falls through to the next seed;
        // a faulted first job never shadows the rest. A queue
        // timeout is NOT terminal: the job is still queued
        // server-side, so it stays preserved for resume/checkpoint
        // instead of being tombstoned as faulted.
        const preservedSeed = Boolean(err?.queueTimeout || err?.hordeJobId || err?.hordeJobIds?.length);
        if (preservedSeed) rememberResume(seedModel, seedJob.jobId);
        try { opts.onHordeJob?.({ jobId: seedJob.jobId, status: preservedSeed ? 'preserved' : 'faulted', provider: seedModel.provider, modelId: seedModel.id, promptHash: opts.promptHash }); } catch { /* diagnostics only */ }
      }
    }
  }

  // Queue race (lib/queue-race.mjs), opt-in via opts.queueRace
  // (true or { maxConcurrent, hedgeDelayMs, cache, cacheKey, sticky,
  // timing, limiter, budget, cancel, hordeCancel }). Preflight
  // skips busy/parked rungs before any submit, the sticky fast
  // route for this task kind leads, then 2 (max 3) distinct healthy
  // routes race and the first VALID reply wins; losers abort and
  // are cancelled server-side when a job id is known. Never under
  // a pin, never venice-guest, never while a 429 race-park runs —
  // those degrade inside raceRoutes to a single submit, and a
  // single-submit "race" is just the walk, so it is skipped here
  // unless a cache is attached (a cache hit is zero submits).
  // A lost race removes its routes from the plan (no resubmit of a
  // job the race already spent) and the walk continues on the
  // remainder — busy rungs preflight skipped, venice-guest last.
  // Bounded route swarm (round 20): opt-in via opts.swarm (true or
  // { maxConcurrent }) or the legacy opts.queueRace object. Up to three
  // eligible routes start together; the first valid answer wins and the
  // rest abort. Routes at their own daily cap, cooling down, in back-off
  // or whose provider reported a pool outage never join.
  const swarmOpt = opts.swarm === true ? {} : (opts.swarm && typeof opts.swarm === 'object' ? opts.swarm : null);
  const raceOpt = opts.queueRace === true ? {} : (opts.queueRace && typeof opts.queueRace === 'object' ? opts.queueRace : null);
  const raceCfg = (opts.swarm === false || opts.queueRace === false)
    ? null
    : (swarmOpt || raceOpt || (opts.swarm === true ? {} : null));
  const swarmConfigured = Boolean(raceCfg);
  let swarmSummary = null;
  let swarmExcludedKeys = new Set();
  const swarmAbortReason = (a) => /^cancelled|sibling won|aborted/i.test(String(a?.error ?? ''));
  const swarmAttemptKey = (a) => `${a?.provider ?? ''}/${a?.modelId ?? a?.model?.id ?? ''}`;
  const pinnedHordeRace = Boolean(opts.pinFirst && opts.pinStrict &&
    (opts.pinFirst.provider === 'horde' || opts.pinFirst.auth === 'horde') && plan.length >= 2);
  const pinnedBigPromptRace = Boolean(opts.pinFirst && opts.pinStrict && opts.bigPromptFastFallback && plan.length >= 2);
  const pinnedSilentMayRace = Boolean(opts.pinFirst && opts.pinStrict && opts.pinSilentFallback &&
    !isGuestModel(opts.pinFirst) && plan.length >= 2);
  // Slow text fallback routes are never raced with fast routes: the sticky
  // fast route and health-ordered fast routes must fail fast first.
  const fastRacePlan = slowRouteKeys.size
    ? plan.filter((m) => !slowRouteKeys.has(slowRouteKey(m)))
    : plan;
  if (swarmConfigured && !runWinnerUsable && fastRacePlan.length > 0 && (!opts.pinFirst || pinnedHordeRace || pinnedBigPromptRace || pinnedSilentMayRace)) {
    // Load parks another process earned since this one started
    // (audit 456): race selection must skip a parked Inferway
    // without spending a network probe to rediscover the 429.
    try { tracker?.refreshProviderParks?.(); } catch { /* park store never breaks the walk */ }
    const qr = raceCfg || {};
    const stickyPlan = qr.sticky && !opts.fastRouted
      ? qr.sticky.reorder(fastRacePlan, healthTaskKind, { health: opts.routeHealth ?? null, tracker })
      : fastRacePlan;
    const { eligible: preflightEligible, skipped: preflightSkipped } = preflightRoutes(stickyPlan, {
      excludeBigFlagship: opts.routeClass === 'heavy' ? isBigFlagship : null,
      tracker, health: opts.routeHealth ?? null, swarmHealth: qr.swarmHealth ?? opts.swarmHealth ?? null,
      taskKind: healthTaskKind,
      busyEtaSeconds: qr.busyEtaSeconds,
      // Fast-route preference already sorted this plan by fastest healthy
      // fit; preflight must not re-sort it back to the legacy priority list.
      preserveOrder: opts.fastRouted === true,
    });
    // A pinned Horde worker must not race the random horde/any pool, and an
    // unpinned walk with a named Horde worker available must not hedge onto
    // it either: the any job can win the race before the named worker answers
    // and then random slow/junk workers serve the rest of the task. Keep
    // horde/any only as the later sequential fallback.
    const isAnyHorde = (m) => (m.provider === 'horde' || m.auth === 'horde') && m.id === 'any';
    const isNamedHorde = (m) => (m.provider === 'horde' || m.auth === 'horde') && m.id !== 'any';
    const pinId = String(opts.pinFirst?.id ?? '').trim();
    const hasNamedAlternative = pinnedHordeRace
      ? preflightEligible.some((m) => isNamedHorde(m) && String(m.id ?? '').trim() !== pinId)
      : preflightEligible.some(isNamedHorde);
    // Race only named workers when a named alternative exists. A pinned
    // worker with no same-provider named alternative still races horde/any
    // so it does not sit on one slow queue job. When every named worker is
    // over the wait cap preflight skipped it, so horde/any stays eligible.
    let eligible = hasNamedAlternative
      ? preflightEligible.filter((m) => !isAnyHorde(m))
      : preflightEligible;
    // A pinned route is never dropped by preflight and is always the lead
    // racer: the user asked for --model, so it must be called first even when
    // its live eta exceeds busyEtaSeconds.
    if (opts.pinFirst && opts.pinStrict) {
      const pinRow = stickyPlan.find(isStrictPinRoute) || null;
      if (pinRow) {
        eligible = [pinRow, ...eligible.filter((m) => m !== pinRow)];
        const skipIdx = preflightSkipped.findIndex((s) => s.model === pinRow);
        if (skipIdx >= 0) preflightSkipped.splice(skipIdx, 1);
      }
    }
    // Keep at least two keyless routes warm when the plan has them: one
    // congested queue cannot stall the step on a single racer. Never add
    // horde/any while a named Horde worker is eligible.
    const isKeylessWarm = (m) => Boolean(m) && !isGuestModel(m) &&
      (['horde', 'none'].includes(String(m.auth || '')) || ['horde', 'inferway'].includes(String(m.provider || '')));
    if (eligible.length < 2) {
      const warm = preflightEligible.find((m) => !eligible.includes(m) && isKeylessWarm(m) &&
        !(isAnyHorde(m) && hasNamedAlternative)) ||
        fastRacePlan.find((m) => !eligible.includes(m) && isKeylessWarm(m) &&
          !(isAnyHorde(m) && hasNamedAlternative) &&
          !preflightSkipReason(m, {
            tracker, health: opts.routeHealth ?? null,
            swarmHealth: qr.swarmHealth ?? opts.swarmHealth ?? null,
            busyEtaSeconds: qr.busyEtaSeconds,
          }));
      if (warm) {
        eligible.push(warm);
        emitEvent({ type: 'route-warm', phase: 'preflight', reason: 'keep two keyless routes warm', ...routeFields(warm) });
      }
    }
    // Keep a named Horde worker in the race only when no higher-priority
    // keyless route leads; never displace AbliteratedAI/GrexLabs/OVH to
    // index 1 (owner decision 3). Horde now ranks after APIsFree.
    const provenHorde = new Set(HORDE_PREFERRED_ORDER);
    const pickHorde = (m) => isNamedHorde(m) && (String(m.id).startsWith('GLM-Steam-320B') || provenHorde.has(String(m.id)));
    let pickIdx = eligible.findIndex((m) => isNamedHorde(m) && String(m.id).startsWith('GLM-Steam-320B'));
    if (pickIdx === -1) pickIdx = eligible.findIndex(pickHorde);
    const earlyProvider = (m) => ['abliteratedai', 'grexlabs', 'ovh', 'inferway', 'apiaifree'].includes(m?.provider);
    // Never displace AbliteratedAI/GrexLabs/OVH/APIsFree at the lead;
    // Inferway at index 0 may still be followed by the proven named
    // Horde worker when a caller races three routes.
    const protectedLead = (m) => ['abliteratedai', 'grexlabs', 'ovh', 'apiaifree'].includes(m?.provider);
    if (!opts.fastRouted && pickIdx > 1 && !eligible.slice(0, pickIdx).some(protectedLead)) {
      const [picked] = eligible.splice(pickIdx, 1);
      eligible.splice(1, 0, picked);
    }
    // A route at its own limit or in back-off never joins the swarm. The
    // snapshot is read-only: it checks no-signup daily caps, cooldowns,
    // pool outages and cached reachability without reserving a request.
    let capsByProvider = new Map();
    if (eligible.some((m) => isNoSignupProvider(m.provider))) {
      try {
        const rows = await noSignupCapsSnapshot({ env: noSignupEnv });
        for (const row of rows || []) capsByProvider.set(String(row.provider || '').trim().toLowerCase(), row);
      } catch { /* local cap state unavailable: never block on it */ }
    }
    const capRest = (m) => {
      if (!isNoSignupProvider(m.provider)) return null;
      const cap = capsByProvider.get(String(m.provider || '').trim().toLowerCase());
      if (!cap) return null;
      if (cap.blocked) return { reason: 'blocked', reasonText: cap.blockedReason || cap.reason || 'blocked' };
      if (cap.poolEmpty) return { reason: 'pool-empty', reasonText: cap.reason || 'pool empty' };
      if (cap.capped) return { reason: 'daily-cap', reasonText: cap.reason || 'daily cap reached' };
      if (cap.coolingDown) return { reason: 'rate-limit', reasonText: cap.reason || 'cooling down' };
      return null;
    };
    const capSkippedNow = [];
    eligible = eligible.filter((m) => {
      const rest = capRest(m);
      if (!rest) return true;
      capSkippedNow.push({ model: m, reason: rest.reason, reasonText: rest.reasonText });
      swarmExcludedKeys.add(`${m.provider}/${m.id}`);
      return false;
    });
    for (const s of preflightSkipped) {
      const queueTooLong = (s.model.provider === 'horde' || s.model.auth === 'horde')
        && (Boolean(hordeQueueSkipReason(s.model)) || (s.model.id === 'any' && hordeAllTooLong));
      const reason = queueTooLong ? 'horde-queue-too-long' : s.reason;
      const reasonText = queueTooLong ? queueSkipReason(s.model) : (s.reasonText || null);
      emitEvent({
        type: 'route-skipped',
        phase: 'preflight',
        reason,
        ...(reasonText ? { reasonText } : {}),
        ...routeFields(s.model),
      });
      if (queueTooLong) queuePreflightNoted.add(`${s.model.provider}/${s.model.id}`);
    }
    for (const s of capSkippedNow) {
      emitEvent({
        type: 'route-skipped', phase: 'preflight',
        reason: s.reason, reasonText: s.reasonText,
        ...routeFields(s.model),
      });
    }
    const swarmSkippedList = [
      ...preflightSkipped.map((s) => ({ route: `${s.model.provider}/${s.model.id}`, reason: s.reason })),
      ...capSkippedNow.map((s) => ({ route: `${s.model.provider}/${s.model.id}`, reason: s.reason, reasonText: s.reasonText })),
    ];
    const cacheAttached = Boolean(qr.cache && qr.cacheKey);
    const configuredSwarmMax = Math.max(1, Math.min(3, Math.floor(Number(qr.maxConcurrent)) || 3));
    if (configuredSwarmMax <= 1 || !(distinctBackendCount(eligible) >= 2 || cacheAttached)) {
      const singleReason = configuredSwarmMax <= 1
        ? `swarm cap is ${configuredSwarmMax} (configured); sequential failover runs`
        : eligible.length === 0
        ? `no eligible route left after preflight (${swarmSkippedList.length} skipped)`
        : eligible.length === 1
          ? `only one eligible route (${eligible[0].provider}/${eligible[0].id}); sequential failover runs`
          : `only one distinct backend among eligible routes (${eligible.length} candidates); sequential failover runs`;
      swarmSummary = {
        enabled: true,
        maxConcurrent: configuredSwarmMax,
        raced: 0,
        routes: [],
        winner: null,
        aborted: [],
        failed: [],
        skipped: swarmSkippedList,
        single: true,
        reason: singleReason,
      };
      emitEvent({ type: 'swarm-skipped', phase: 'preflight', reason: singleReason, ...swarmSummary });
    }
    if (distinctBackendCount(eligible) >= 2 || cacheAttached) {
      const racedKeys = new Set();
      const raceStartedAt = Date.now();
      const raceWarmupMs = Number(opts.warmupMs);
      const raceBaseTimeoutMs = qr.timeoutMs ?? routeTimeoutMsFor(opts, 0, eligible[0]);
      const raceTimeoutLimit = Number.isFinite(raceWarmupMs) && raceWarmupMs > 0
        ? Math.min(raceBaseTimeoutMs, Math.max(1, Math.round(raceWarmupMs)))
        : raceBaseTimeoutMs;
      if (raceTimeoutLimit < raceBaseTimeoutMs) {
        emitEvent({ type: 'warmup-window', phase: 'first', thresholdMs: raceTimeoutLimit, ...routeFields(eligible[0]) });
      }
      const swarmMaxConcurrent = Math.max(1, Math.min(3, Math.floor(Number(qr.maxConcurrent)) || 3));
      let swarmSingleReason = null;
      const swarmSubmitted = [];
      try {
        const out = await raceRoutes({
          routes: eligible,
          maxConcurrent: swarmMaxConcurrent,
          hedgeDelayMs: qr.hedgeDelayMs ?? 0,
          // Learned hedge (bin: SwarmHealth.learnedHedgeMs, default
          // 8s) verified + clamped 6-8s when Inferway leads an idle
          // Horde hedge (audit 461): widening learned windows must
          // not delay the hedge past the slow latency it hedges.
          // An explicit hedgeDelayMs caller keeps its exact timing.
          hedgeDelayFor: typeof qr.hedgeDelayFor === 'function'
            ? (m) => hedgeDelayForLead(m, eligible, qr.hedgeDelayFor(m))
            : null,
          hedgeHealth: qr.hedgeHealth ?? opts.swarmHealth ?? null,
          timeoutMs: raceTimeoutLimit,
          limiter: qr.limiter,
          budget: qr.budget,
          cache: qr.cache ?? null,
          cacheKey: qr.cacheKey ?? null,
          timing: qr.timing ?? null,
          sticky: qr.sticky ?? null,
          taskKind: healthTaskKind,
          signal: opts.signal,
          validate: (reply) => {
            const r = repairRouteReply(reply);
            return !isUnusableReply(r) && !isBrokenToolReply(r) && !isGuardrailFallbackReply(r);
          },
          cancel: async (model, jobId) => {
            // Status first: even if DELETE fails/times out, this job
            // lost the race and must never be reseeded on resume.
            try { opts.onHordeJob?.({ jobId, status: 'race-lost', provider: model.provider, modelId: model.id, promptHash: opts.promptHash }); } catch { /* diagnostics only */ }
            if (qr.cancel) return qr.cancel(model, jobId);
            if (qr.hordeCancel && (model.provider === 'horde' || model.auth === 'horde')) {
              return cancelHordeJob({ jobId, ...qr.hordeCancel });
            }
            return { cancelled: false, reason: 'no cancel route' };
          },
          onEvent: (e) => {
            if (e?.type === 'race-single') swarmSingleReason = e.reason || 'single route';
            if (e?.type === 'race-submit' && e.route && !swarmSubmitted.includes(e.route)) swarmSubmitted.push(e.route);
            emitEvent({ phase: 'race', ...e });
          },
          submit: (model, extra) => {
            racedKeys.add(`${model.provider}/${model.id}`);
            emitEvent({ type: 'route-start', phase: 'race', ...routeFields(model) });
            return Promise.resolve().then(() => completeFn(model, messages, {
              signal: extra.signal,
              ...(opts.fastRoutePreference && !opts.pinFirst
                ? { hordeQueueBudgetMs: hordeQueueWaitFor(model) } : {}),
              onJobId: (id) => {
                extra.onJobId(id);
                try { opts.onHordeJob?.({ jobId: id, status: 'submitted', provider: model.provider, modelId: model.id, promptHash: opts.promptHash }); } catch { /* diagnostics only */ }
              },
              onProgress: (kind) => {
                try { extra?.onProgress?.(kind || 'token'); } catch { /* progress only */ }
              },
              onFirstToken: (kind) => {
                try { extra?.onFirstToken?.(kind || 'token'); } catch { /* progress only */ }
              },
              onProviderStatus: (info) => {
                extra.onStatus(info);
                opts.swarmHealth?.noteProcessing?.(model, info?.processing === true || info?.status === 'processing');
                emitEvent({
                  type: 'provider-status', phase: 'race', ...routeFields(model),
                  ...(info && typeof info === 'object' ? info : {}),
                });
              },
            })).catch(async (err) => {
              // Race attempts bypass the sequential catch below. Rest a
              // no-signup route here too: a 403 trial_verification_required
              // in the default race must persist the cap/cooldown, not be
              // retried on the next auto-continue slice.
              throw await applyNoSignupRestForError(model, err, noSignupEnv);
            });
          },
        });
        for (const a of out.attempts) {
          if (!a.ok) {
            const msg = renderError(a.error);
            const kind = /invalid tool/i.test(msg) ? 'invalid tool calls'
              : /unusable|empty|garbled|truncat/i.test(msg) ? 'unusable reply' : null;
            if (kind && !(a.provider === 'horde' && !a.hordeWorker)) tracker?.recordRouteError?.(a.provider, a.hordeWorker || a.modelId, kind);
          }
          const cancelledRaceLoser = !a.ok && /^cancelled|sibling won|aborted/i.test(String(a.error ?? ''));
          if (!a.ok && !cancelledRaceLoser && opts.fastRouted
            && FAST_DIRECT_PROVIDERS.has(String(a.provider ?? '').toLowerCase())
            && /timed out|timeout|queue/i.test(renderError(a.error))) {
            tracker?.parkModel?.(a.provider, a.modelId, 45_000);
          }
          recordAttempt(makeAttempt({
            provider: a.provider, modelId: a.modelId, ok: a.ok, auth: a.auth ?? null,
            hordeWorker: a.hordeWorker ?? (a.ok ? out.reply?.hordeWorker ?? null : null), servedModel: a.servedModel ?? (a.ok ? out.reply?.servedModel ?? null : null),
            servedModels: a.servedModels ?? (a.ok ? out.reply?.servedModels ?? null : null),
            servedConflict: a.servedConflict === true || (a.ok && out.reply?.servedConflict === true),
            reply: a.ok ? out.reply ?? null : null,
            latencyMs: a.latencyMs, error: a.ok ? null : a.error,
            toolCalls: a.ok && Array.isArray(out.reply?.toolCalls) ? out.reply.toolCalls.length : 0,
            ...(cancelledRaceLoser ? { cancelled: true } : {}),
          }), 'race');
        }
        if (out.cacheHit) {
          // Zero submits: the identical prompt against an unchanged
          // workspace. Model is the plan head for display only.
          swarmSummary = {
            enabled: true, maxConcurrent: swarmMaxConcurrent, raced: 0,
            routes: [], winner: null, aborted: [], failed: [], skipped: swarmSkippedList,
            single: true, cacheHit: true, reason: 'prompt cache hit',
          };
          emitEvent({ type: 'swarm-result', phase: 'race', ok: true, ...swarmSummary });
          emitEvent({ type: 'route-decision', phase: 'result', decision: 'kept', reason: 'prompt cache hit', waitMs: Date.now() - raceStartedAt, ...routeFields(fastRacePlan[0] || eligible[0] || {}) });
          return { model: fastRacePlan[0] ?? null, reply: repairRouteReply(out.reply), attempts, cacheHit: true, timing: out.timing, swarm: swarmSummary };
        }
        // Winner job consumed: never reseed stale reply later step.
        for (const a of out.attempts) {
          if (a.ok && a.hordeJobId) {
            try { opts.onHordeJob?.({ jobId: a.hordeJobId, status: 'consumed', provider: a.provider, modelId: a.modelId, promptHash: opts.promptHash }); } catch { /* diagnostics only */ }
          }
        }
        const racePin = eligible.find((m) => isStrictPinRoute(m));
        if (racePin && !isStrictPinRoute(out.model)) {
          const pinAttempt = (out.attempts || []).find((a) => a && a.provider === racePin.provider && a.modelId === racePin.id);
          if (pinAttempt && !pinAttempt.ok) {
            notePinFailure(racePin, pinAttempt.error ? String(pinAttempt.error?.message || pinAttempt.error) : 'did not answer before the fallback');
          }
        }
        // One answer = one route identity: the winner label and the chain's
        // answered-by line both name the model that actually served it.
        const raceWinnerModel = servedWinnerModel(out.model, out.reply);
        if (!collectServedIdentities(out.reply || {}, { reply: true }).conflict) tracker?.recordSuccess(out.model.provider, out.reply?.hordeWorker?.trim() || raceWinnerModel.id, accessPath, modelTier(out.model));
        recordStickySuccess(raceWinnerModel, (out.attempts || []).find((a) => a.ok)?.latencyMs ?? out.timing?.winnerMs);
        const swarmAttempts = Array.isArray(out.attempts) ? out.attempts : [];
        const winnerKey = `${raceWinnerModel.provider}/${raceWinnerModel.id}`;
        const settledKeys = new Set(swarmAttempts.map(swarmAttemptKey));
        const swarmRoutes = [...new Set([...swarmSubmitted, ...swarmAttempts.map(swarmAttemptKey), winnerKey])];
        const swarmAborted = swarmAttempts
          .filter((a) => !a.ok && swarmAbortReason(a))
          .map((a) => ({ route: swarmAttemptKey(a), provider: a.provider ?? null, modelId: a.modelId ?? null, reason: String(a.error ?? 'cancelled: sibling won') }));
        for (const route of swarmRoutes) {
          if (route === winnerKey || settledKeys.has(route)) continue;
          // A racer launched and aborted but its transport ignored the
          // abort signal and never settled: it was still aborted.
          const [provider, ...rest] = route.split('/');
          swarmAborted.push({ route, provider, modelId: rest.join('/'), reason: 'cancelled: sibling won' });
        }
        const swarmFailed = swarmAttempts
          .filter((a) => !a.ok && !swarmAbortReason(a))
          .map((a) => ({ route: swarmAttemptKey(a), provider: a.provider ?? null, modelId: a.modelId ?? null, error: renderError(a.error) }));
        swarmSummary = {
          enabled: true,
          maxConcurrent: swarmMaxConcurrent,
          raced: swarmRoutes.length,
          routes: swarmRoutes,
          winner: winnerKey,
          winnerLatencyMs: swarmAttempts.find((a) => a.ok)?.latencyMs ?? null,
          aborted: swarmAborted,
          failed: swarmFailed,
          skipped: swarmSkippedList,
          single: out.raced !== true,
          reason: out.raced === true ? 'first valid answer won' : (swarmSingleReason || 'single route'),
        };
        emitEvent({ type: 'swarm-result', phase: 'race', ok: true, ...swarmSummary });
        {
          const win = (out.attempts || []).find((a) => a.ok);
          emitEvent({ type: 'route-decision', phase: 'result', decision: 'kept', reason: `${out.raced ? 'race winner' : 'answered'}${raceWinnerModel.id !== out.model.id ? ` as served ${raceWinnerModel.provider}/${raceWinnerModel.id}` : ''}`, waitMs: win?.latencyMs ?? 0, ...routeFields(raceWinnerModel) });
        }
        return { model: raceWinnerModel, reply: repairRouteReply(out.reply), attempts, raced: out.raced, timing: out.timing, swarm: swarmSummary };
      } catch (err) {
        opts.signal?.throwIfAborted();
        if (err?.terminal || isCancelled(err) || opts.stopOnFailure?.(err)) throw err;
        {
          const failedAttempts = Array.isArray(err?.attempts) ? err.attempts : [];
          swarmSummary = {
            enabled: true,
            maxConcurrent: swarmMaxConcurrent,
            raced: failedAttempts.length,
            routes: [...new Set(failedAttempts.map(swarmAttemptKey))],
            winner: null,
            aborted: failedAttempts.filter((a) => !a.ok && swarmAbortReason(a))
              .map((a) => ({ route: swarmAttemptKey(a), provider: a.provider ?? null, modelId: a.modelId ?? null, reason: String(a.error ?? 'cancelled: sibling won') })),
            failed: failedAttempts.filter((a) => !a.ok && !swarmAbortReason(a))
              .map((a) => ({ route: swarmAttemptKey(a), provider: a.provider ?? null, modelId: a.modelId ?? null, error: renderError(a.error) })),
            skipped: swarmSkippedList,
            single: false,
            ok: false,
            reason: `all ${failedAttempts.length} raced route(s) failed`,
          };
          emitEvent({ type: 'swarm-result', phase: 'race', ...swarmSummary });
        }
        lastError = err;
        const racePin = eligible.find((m) => isStrictPinRoute(m));
        if (racePin) {
          const pinAttempt = (err?.attempts || []).find((a) => a && a.provider === racePin.provider && a.modelId === racePin.id);
          if (pinAttempt && !pinAttempt.ok) notePinFailure(racePin, pinAttempt.error ? String(pinAttempt.error?.message || pinAttempt.error) : 'attempt failed');
        }
        if (raceTimeoutLimit < raceBaseTimeoutMs &&
            (err?.routeTimeout || /^Route wait limit reached|timed out|timeout/i.test(renderError(err)))) {
          emitEvent({ type: 'warmup-switch', phase: 'first', thresholdMs: raceTimeoutLimit, elapsedMs: Date.now(), ...routeFields(eligible[0]) });
        }
        for (const job of err?.preservedJobs ?? []) {
          const m = eligible.find((x) => x.provider === job.provider && x.id === job.modelId);
          if (m) rememberResume(m, job.jobId);
          try { opts.onHordeJob?.({ jobId: job.jobId, status: 'preserved', provider: job.provider, modelId: job.modelId, promptHash: opts.promptHash }); } catch { /* diagnostics only */ }
        }
        for (const a of err?.attempts ?? []) {
          const cancelledRaceLoser = /^cancelled|sibling won|aborted/i.test(String(a.error ?? ''));
          if (!cancelledRaceLoser && a && !a.ok && a.error) {
            const racedMsg = renderError(a.error);
            if (a.error?.routeTimeout || /route wait limit reached|timed out|timeout/i.test(racedMsg)) {
              tracker?.parkRouteForSlice?.(a.provider, a.modelId, 'timed out');
              tracker?.parkModel?.(a.provider, a.modelId, 60_000);
            }
          }
          recordAttempt(makeAttempt({
            provider: a.provider, modelId: a.modelId, ok: false, auth: a.auth ?? null,
            hordeWorker: a.hordeWorker ?? null, servedModel: a.servedModel ?? null,
            servedModels: a.servedModels ?? null, servedConflict: a.servedConflict === true,
            latencyMs: a.latencyMs, error: a.error,
            ...(cancelledRaceLoser ? { cancelled: true } : {}),
          }), 'race');
          if (a.status === 429) parkQuota(a.provider, { status: 429, message: a.error });
          if (a.hordeJobId) {
            const m = eligible.find((x) => x.provider === a.provider && x.id === a.modelId);
            if (m) for (const jobId of (a.hordeJobIds?.length ? a.hordeJobIds : [a.hordeJobId])) rememberResume(m, jobId);
          }
        }
        // Spent routes leave the plan; the walk keeps the rest.
        // The race counts as one attempt slot: it was one step,
        // hedged, not N sequential steps.
        if (racedKeys.size) {
          plan = plan.filter((m) => !racedKeys.has(`${m.provider}/${m.id}`));
          routesTried += 1;
        }
      }
    }
  }

  if (slowState || locallyBanned.size) {
    plan = plan.filter((m) => !locallyBanned.has(slowRouteKey(m)) && !slowState?.isBanned?.(m));
  }
  for (const model of plan) {
    if (routesTried >= maxAttempts) break;
    if (opts.viaGateway && gatewayBadModels.has(`${model.provider}/${model.id}`)) {
      attempts.push(makeAttempt({ provider: model.provider, modelId: model.id,
        skipped: true, error: 'skipped: gateway registry does not know this model' }));
      continue;
    }
    if (accessBlocked(model)) {
      attempts.push(makeAttempt({ provider: model.provider, modelId: model.id,
        skipped: true, error: 'skipped: provider IP access block' }));
      continue;
    }
    if (swarmConfigured && !isStrictPinRoute(model)) {
      const routeKey = `${model.provider}/${model.id}`;
      const inBackoff = Boolean(tracker?.isCoolingDown?.(model.provider)
        || (tracker?.queueCooldownRemainingMs?.(model.provider, model.id) || 0) > 0);
      if (swarmExcludedKeys.has(routeKey) || inBackoff) {
        const why = swarmExcludedKeys.has(routeKey) ? 'route at own cap or back-off, excluded from swarm' : 'route in back-off';
        attempts.push(makeAttempt({ provider: model.provider, modelId: model.id,
          skipped: true, error: `skipped: ${why}` }));
        emitEvent({ type: 'route-skipped', phase: 'first', reason: inBackoff ? 'backoff' : 'swarm-excluded', reasonText: why, ...routeFields(model) });
        continue;
      }
    }
    if (blockedThisTurn.has(model.provider) || tracker?.isQuotaBlocked?.(model.provider)) {
      emitEvent({ type: 'route-skipped', phase: 'first', reason: 'quota', ...routeFields(model) });
      continue;
    }
    if (isGuestModel(model) && (tracker?.modelParked?.(model.provider, model.id)
      || tracker?.modelParked?.('venice-guest', model.id)
      || tracker?.isQuotaBlocked?.('venice-guest'))) {
      attempts.push(makeAttempt({ provider: model.provider, modelId: model.id,
        skipped: true, error: 'skipped: guest model parked after a failed attempt' }));
      emitEvent({ type: 'route-skipped', phase: 'first', reason: 'parked', ...routeFields(model) });
      continue;
    }
    // A pinned route is called first regardless of its queue eta or family
    // congestion; its own route timeout bounds the wait, and a failure prints
    // the plain pin-unreachable notice before any fallback answers.
    const queueReason = isStrictPinRoute(model) ? null : queueSkipReason(model);
    if (queueReason) {
      lastError = new Error(`${model.provider}/${model.id}: ${queueReason}`);
      attempts.push(makeAttempt({
        provider: model.provider,
        modelId: model.id,
        ok: false,
        latencyMs: 0,
        error: `skipped: ${queueReason}`,
        skipped: true,
      }));
      const key = `${model.provider}/${model.id}`;
      if (!queuePreflightNoted.has(key)) {
        queuePreflightNoted.add(key);
        emitEvent({
          type: 'route-skipped',
          phase: 'first',
          reason: 'horde-queue-too-long',
          reasonText: queueReason,
          ...routeFields(model),
        });
      }
      continue;
    }
    if (!isStrictPinRoute(model) && (hordeCongested || hordeNetworkDead) && model.auth === 'horde' && model.id !== 'any' &&
        (hordeNetworkDead || !hordeKnownIdle(model) || hordeQueueTimeouts >= MAX_HORDE_QUEUE_TIMEOUTS)) {
      // The first Horde failure this turn already proved the shared route
      // dead (queue timeout: the shared backlog; network error: the
      // shared API host). This model would fail the same way, so do not
      // burn its poll budget. Logged as a skip, not a failure: it was
      // never called, and the red box must say why. Skips do not count
      // against maxAttempts.
      const skipped = makeAttempt({
        provider: model.provider,
        modelId: model.id,
        ok: false,
        latencyMs: 0,
        error: hordeNetworkDead
          ? 'skipped: Horde API unreachable this turn, first network failure proved the shared route dead'
          : 'skipped: Horde queue congested this turn, first timeout proved the shared backlog',
        skipped: true,
      });
      attempts.push(skipped);
      emitEvent({
        type: 'route-skipped',
        phase: 'first',
        reason: hordeNetworkDead ? 'horde-network' : 'horde-queue',
        ...routeFields(model),
      });
      continue;
    }
    // No-signup daily caps: reserve one request before the route starts.
    // A capped/limited route is recorded as a failed attempt and the walk
    // moves to the next candidate without spending an attempt slot or a
    // provider request. It rests until 00:00 UTC (daily) or a moment
    // (60/min pacing on GrexLabs).
    let noSignupCapSlot = false;
    if (isNoSignupProvider(model.provider)) {
      // GrexLabs reachability: probe once per TTL on the official URL. A
      // Cloudflare-blocked host is skipped fast without spending a request
      // count or a provider call; a phone IP that passes uses the route.
      if (model.provider === 'grexlabs' && isOfficialGrexUrl(model.url)) {
        let reach = null;
        try { reach = await probeGrexReachability({ env: noSignupEnv }); } catch { reach = null; }
        if (reach && !reach.reachable) {
          const blockedErr = grexBlockedError(reach, model.providerLabel || 'GrexLabs');
          attempts.push(makeAttempt({
            provider: model.provider, modelId: model.id, ok: false, latencyMs: 0, error: blockedErr,
          }));
          lastError = blockedErr;
          emitEvent({
            type: 'route-skipped', phase: 'first', reason: 'blocked',
            reasonText: blockedErr.message,
            ...routeFields(model),
          });
          continue;
        }
      }
      let cap = null;
      try {
        cap = String(model.provider || '').trim().toLowerCase() === 'ovh'
          ? await reserveOvhPaced({ env: noSignupEnv, maxWaitMs: 65_000 })
          : await reserveNoSignupCall(model.provider, { env: noSignupEnv, modelId: model.id });
      } catch { cap = null; }
      if (cap && !cap.ok) {
        const capErr = noSignupCapError(model.provider, cap);
        attempts.push(makeAttempt({
          provider: model.provider, modelId: model.id, ok: false, latencyMs: 0, error: capErr,
        }));
        lastError = capErr;
        emitEvent({
          type: 'route-skipped', phase: 'first',
          reason: cap.blocked ? 'blocked' : cap.poolEmpty ? 'pool-empty' : cap.capped ? 'daily-cap' : 'rate-limit',
          reasonText: capErr.message,
          ...routeFields(model),
        });
        continue;
      }
      noSignupCapSlot = Boolean(cap?.ok);
    }
    if (slowRouteKeys.has(slowRouteKey(model)) && !reserveSlowCall(model)) {
      const why = slowBlockReason(model) || 'cap reached';
      attempts.push(makeAttempt({
        provider: model.provider, modelId: model.id, ok: false, latencyMs: 0,
        error: `skipped: slow fallback ${why}`, skipped: true,
      }));
      emitEvent({
        type: 'route-skipped', phase: 'first',
        reason: /cap reached/.test(why) ? 'slow-cap' : 'slow-banned',
        reasonText: `slow fallback ${why}`, ...routeFields(model),
      });
      continue;
    }
    routesTried++;
    // Live progress: the spinner must name the route actually being
    // tried, not the model chosen at turn start. Without this a walk
    // across six dead providers reads as one frozen "Thinking" line.
    try { opts.onRouteStart?.({ model, attempt: routesTried, total: Math.min(plan.length, maxAttempts), secondPass: false }); } catch { /* display only */ }
    // Per-route wait budget: this attempt — the initial call plus its
    // delivery nudge — gets its own abort deadline. The chain-level
    // signal stays the backstop; a route that times out records a failed
    // attempt and the walk moves on, it never ends the chain. The outer
    // try/finally only owns the timer: every exit (return, continue,
    // throw) clears it.
    const baseRouteTimeoutMs = routeTimeoutMsFor(opts, routeIndex++, model);
    const warmupMs = Number(opts.warmupMs);
    // A Venice guest pin never warmup-cuts: aborting the browser
    // session early spends the guest reply and answers nothing.
    const useWarmup = routesTried === 1 && !isGuestModel(model) && Number.isFinite(warmupMs) && warmupMs > 0;
    const routeTimeoutMs = useWarmup ? Math.min(baseRouteTimeoutMs, Math.max(1, Math.round(warmupMs))) : baseRouteTimeoutMs;
    if (useWarmup && routeTimeoutMs < baseRouteTimeoutMs) {
      emitEvent({ type: 'warmup-window', phase: 'first', thresholdMs: routeTimeoutMs, ...routeFields(model) });
    }
    let routeJobId = null;
    const routeJobIds = [];
    let stallCheckpoint = null;
    let firstTokenAt = null;
    const routeBase = startRouteBudget(model, routeTimeoutMs, opts.signal, {
      ...opts,
      phase: 'first',
      jobIdFor: () => routeJobId,
      jobIdsFor: () => routeJobIds,
      onStall: (err) => {
        // Checkpoint BEFORE the cancel lands, narrate once, then the
        // walk switches route and resumes this same step.
        try {
          const pending = opts.onStallCheckpoint?.({
            model, error: err, phase: 'first',
            jobId: err.jobId || routeJobId, waitMs: err.waitMs ?? err.idleMs,
          });
          if (pending?.then) stallCheckpoint = Promise.resolve(pending).catch(() => {});
        } catch { /* checkpoint must not block the switch */ }
        emitEvent({
          type: 'route-stalled', phase: 'first', idleMs: err.idleMs,
          waitMs: err.waitMs ?? err.idleMs, jobId: err.jobId || routeJobId,
          stalled: err.stalled === true, ceiling: err.ceiling === true,
          processing: err.processing === true, ...routeFields(model),
        });
      },
    });
    const route = {
      ...routeBase,
      jobIds: routeJobIds,
      // Forward the route signal to the completion call as its third
      // argument ({ signal }) so a caller that builds its closure per
      // attempt can abort the real request; the race below enforces the
      // deadline regardless of whether the caller honours it. Queue and
      // provider status updates ride the same extra object back out as
      // display-only events.
      completeFn: (m, msgs, extra) => {
        const capReserved = noSignupCapSlot;
        noSignupCapSlot = false;
        return withVeniceRateLimitRetry(m, () => completeFn(m, msgs, {
          ...(extra || {}),
          ...(capReserved || extra?.noSignupCapReserved === true ? { noSignupCapReserved: true } : {}),
          ...(opts.fastRoutePreference && !opts.pinFirst
            ? { hordeQueueBudgetMs: hordeQueueWaitFor(m) } : {}),
          signal: routeBase.signal,
        ...(extra || {}),
        signal: routeBase.signal,
        onJobId: (id) => {
          if (id) { routeJobId = id; if (!routeJobIds.includes(id)) routeJobIds.push(id); emitJob(m, id, 'submitted'); }
          try { extra?.onJobId?.(id); } catch { /* diagnostics only */ }
        },
        onHordeJob: (job) => { if (job?.jobId && !routeJobIds.includes(job.jobId)) routeJobIds.push(job.jobId);
          try { opts.onHordeJob?.({ ...job, promptHash: job.promptHash || opts.promptHash || null }); } catch { /* diagnostics only */ } },
        onProgress: (kind, chunk) => {
          if (firstTokenAt === null && ['token', 'tool', 'deliverable'].includes(kind || 'token')) firstTokenAt = Date.now();
          routeBase.noteProgress(kind || 'token');
          try { opts.onProgress?.(kind, chunk); } catch { /* display only */ }
        },
        onFirstToken: (kind) => {
          if (firstTokenAt === null) firstTokenAt = Date.now();
          routeBase.noteProgress(kind || 'token');
        },
        onProviderStatus: (info) => {
          routeBase.noteQueueStatus(info);
          opts.swarmHealth?.noteProcessing?.(m, info?.processing === true || info?.status === 'processing');
          emitEvent({
            type: 'provider-status',
            phase: 'first',
            ...routeFields(m),
            ...(info && typeof info === 'object' ? info : {}),
          });
        },
        }), routeBase.signal, 'first');
      },
    };
    emitEvent({
      type: 'route-start',
      phase: 'first',
      attempt: routesTried,
      total: plan.length,
      routeTimeoutMs,
      ...routeFields(model),
    });
    const started = Date.now();
    try {
    try {
      const repairMessages = opts.swarmHealth && swarmFailures > 0 && swarmFailures <= maxSwarmRepairs && lastError
        ? withRepairContext(messages, lastError, lastFailedModel) : messages;
      const rawReply = await Promise.race([
        callWithTransientRetry(model, repairMessages, route.completeFn, retryOptions(model, route.signal)),
        route.timeout,
      ]);
      const reply = repairRouteReply(rawReply);
      // A reply with no usable answer is a failed attempt, not an answer:
      // a provider that returns empty text, or text that only states it
      // cannot act, must walk the chain, or the user gets a turn with no
      // answer while a later model would have answered. The task was not
      // done, so it is retried once on the same route and then walked
      // past, never shown to the user as the answer. An all-unusable
      // chain throws FailoverError (an outage with an honest attempts
      // log) rather than returning a non-answer as if it were a reply.
      // A reply whose tool calls were all invalid is a failed attempt,
      // not a stop: hand the exact correction back on this route once,
      // then walk to the next model. Invalid calls alone never end the
      // turn while untried routes remain (live 2026-12-12: three invalid
      // replies from the same small model stopped the run with the rest
      // of the chain untried). Not a breaker failure either: format
      // quality is per-model, and parking the shared provider for it
      // would hide every good sibling behind one bad generation.
      if (isBrokenToolReply(reply)) {
        if (model.auth === 'horde') {
          hordeReachedApi = true;
          rememberHordeReplyFailure(reply, 'invalid tool calls', { emitEvent, model });
        }
        noteRouteError(model, 'invalid tool calls', reply);
        const attempt = makeAttempt({
          provider: model.provider,
          modelId: model.id,
          auth: model.auth, hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null, reply: reply ?? null,
          ok: false,
          latencyMs: Date.now() - started,
          error: 'invalid tool calls',
        });
        recordAttempt(attempt, 'first');
        const retrying = !nudged.has(`${model.provider}/${model.id}`);
        emitEvent({
          type: 'reply-guard', guard: 'malformed', phase: 'first',
          action: retrying ? 'retry-once' : 'switch-route',
          error: 'invalid tool calls', textProtocolErrors: reply?.textProtocolErrors?.length ?? 0,
          ...routeFields(model),
        });
        settleJobs(model, routeJobIds.splice(0), 'faulted');
        // Audit 503: mismatch invalid walks — no same-route nudge.
        const corrected = reply?.servedVerdict503?.mismatch ? null
          : await nudgeRetry(model, started, shortFormatHint(reply), route, { force: true });
        if (corrected) {
          emitEvent({ type: 'route-decision', phase: 'result', decision: 'kept', reason: 'delivery retry fixed tool calls', waitMs: Date.now() - started, ...routeFields(model) });
          return corrected;
        }
        emitEvent({ type: 'route-decision', phase: 'attempt', decision: 'dropped', reason: 'invalid tool calls', waitMs: Date.now() - started, ...routeFields(model) });
        // This route produced invalid tool calls twice: short-park it so
        // the next step fails over to a healthy route instead of burning
        // another call on the same dead rung (case 12).
        tracker?.parkModel?.(model.provider, model.id);
        lastError = new Error('invalid tool calls'); swarmFailures += 1; lastFailedModel = model;
        notePinFailure(model, 'invalid tool calls');
        allowStrictFallbacks();
        continue;
      }
      if (isGuardrailFallbackReply(reply)) {
        if (model.auth === 'horde') rememberHordeReplyFailure(reply, 'guardrail fallback reply', { emitEvent, model });
        noteRouteError(model, 'guardrail fallback reply', reply);
        const attempt = makeAttempt({
          provider: model.provider,
          modelId: model.id,
          auth: model.auth, hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null, reply: reply ?? null,
          ok: false,
          latencyMs: Date.now() - started,
          error: 'guardrail fallback reply',
        });
        recordAttempt(attempt, 'first');
        emitEvent({
          type: 'reply-guard', guard: 'guardrail', phase: 'first', action: 'switch-route',
          error: 'guardrail fallback reply', replyChars: String(reply?.text ?? '').length,
          ...routeFields(model),
        });
        emitEvent({ type: 'route-decision', phase: 'attempt', decision: 'dropped', reason: 'guardrail fallback reply', waitMs: Date.now() - started, ...routeFields(model) });
        settleJobs(model, routeJobIds.splice(0), 'faulted');
        lastError = new Error('guardrail fallback reply'); swarmFailures += 1; lastFailedModel = model;
        notePinFailure(model, 'guardrail fallback reply');
        allowStrictFallbacks();
        continue;
      }
      if (isUnusableReply(reply)) {
        if (model.auth === 'horde') {
          hordeReachedApi = true;
          rememberHordeReplyFailure(reply, reply?.truncated ? 'truncated generation' : 'unusable reply', { emitEvent, model });
        }
        noteRouteError(model, reply?.truncated ? 'truncated reply' : isGarbledReply(reply) ? 'garbled reply' : 'unusable reply', reply);
        const attempt = makeAttempt({
          provider: model.provider,
          modelId: model.id,
          auth: model.auth, hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null, reply: reply ?? null,
          ok: false,
          latencyMs: Date.now() - started,
          error: 'unusable reply',
        });
        recordAttempt(attempt, 'first');
        // No provider failure recorded: an unusable reply is per-model
        // quality (same rule as invalid tool calls above). Counting it
        // against the provider meant three empty Horde rungs cooled
        // the whole family for ten minutes and killed the second pass
        // and the queued-job resume. The per-model recency recorded by
        // recordAttempt still rotates the next walk to fresh rungs.
        // Empty, garbled and cut-off replies get one same-route retry with the
        // short format hint. Other unusable replies (placeholders)
        // walk on or use the second pass; a forced retry already spent its
        // one chance, so the next failure switches route.
        const forceRetry = isBlankReply(reply) || isGarbledReply(reply) || Boolean(reply?.truncated);
        if (!opts.emptyRetry && !forceRetry) retryLater(model);
        const retryHint = (isBlankReply(reply) || reply?.truncated) ? emptyReplyHint(reply, opts) : shortFormatHint(reply);
        const guard = isBlankReply(reply) ? 'empty' : isGarbledReply(reply) ? 'garbled' : 'unusable';
        const retrying = (opts.emptyRetry || forceRetry) && !nudged.has(`${model.provider}/${model.id}`);
        emitEvent({
          type: 'reply-guard', guard, phase: 'first',
          action: retrying ? 'retry-once' : 'switch-route',
          error: reply?.truncated ? 'truncated reply' : `${guard} reply`,
          replyChars: String(reply?.text ?? '').length, truncated: Boolean(reply?.truncated),
          ...routeFields(model),
        });
        settleJobs(model, routeJobIds.splice(0), 'faulted');
        const nudgedWin = reply?.servedVerdict503?.mismatch ? null
          : await nudgeRetry(model, started, retryHint, route, { force: forceRetry });
        if (nudgedWin) {
          emitEvent({ type: 'route-decision', phase: 'result', decision: 'kept', reason: 'delivery retry answered', waitMs: Date.now() - started, ...routeFields(model) });
          return nudgedWin;
        }
        emitEvent({ type: 'route-decision', phase: 'attempt', decision: 'dropped', reason: reply?.truncated ? 'truncated reply' : `${guard} reply`, waitMs: Date.now() - started, ...routeFields(model) });
        tracker?.parkModel?.(model.provider, model.id);
        lastError = new Error(reply?.truncated ? 'truncated reply' : `${guard} reply`); swarmFailures += 1; lastFailedModel = model;
        notePinFailure(model, reply?.truncated ? 'truncated reply' : `${guard} reply`);
        allowStrictFallbacks();
        continue;
      }
      if (isNoToolBuildReply(reply)) {
        settleJobs(model, routeJobIds.splice(0), 'faulted');
        rejectNoToolBuildReply(reply, model, started, 'first');
        allowStrictFallbacks();
        continue;
      }
      const attempt = makeAttempt({
        provider: model.provider,
        modelId: model.id,
        auth: model.auth, hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null, reply: reply ?? null,
        ok: true,
        latencyMs: Date.now() - started,
        ttftMs: firstTokenAt !== null ? firstTokenAt - started : null,
        toolCalls: Array.isArray(reply?.toolCalls) ? reply.toolCalls.length : 0,
      });
      settleJobs(model, routeJobIds, 'consumed');
      recordAttempt(attempt, 'first');
      if (!collectServedIdentities(reply || {}, { reply: true }).conflict) tracker?.recordSuccess(model.provider, servedWinnerId(model, reply), accessPath, modelTier(model));
      const firstWinner = servedWinnerModel(model, reply);
      recordStickySuccess(firstWinner, attempt.latencyMs);
      slowState?.noteReason?.(slowRouteKeys.has(slowRouteKey(model))
        ? 'slow text fallback answered with tool call'
        : 'fast route answered; slow fallback not needed');
      emitEvent({ type: 'route-decision', phase: 'result', decision: 'kept', reason: `${reply?.toolCalls?.length ? 'answered with tool call' : 'answered'}${firstWinner.id !== model.id ? ` as served ${firstWinner.provider}/${firstWinner.id}` : ''}`, waitMs: Date.now() - started, ...routeFields(firstWinner) });
      return { model: firstWinner, reply, attempts, ...(swarmSummary ? { swarm: swarmSummary } : {}) };
    } catch (err) {
      opts.signal?.throwIfAborted();
      const firedErr = routeBase.firedError?.();
      if (firedErr && (isCancelled(err) || err?.terminal)) err = firedErr;
      if ((useWarmup || opts.bigPromptFastFallback) && routeTimeoutMs < baseRouteTimeoutMs &&
          (err?.routeTimeout || /^Route wait limit reached|timed out|timeout/i.test(renderError(err)))) {
        allowStrictFallbacks();
        emitEvent({
          type: 'warmup-switch', phase: 'first', thresholdMs: routeTimeoutMs,
          elapsedMs: Date.now() - started, ...routeFields(model),
        });
      }
      if (stallCheckpoint) {
        const pending = stallCheckpoint;
        stallCheckpoint = null;
        try { await pending; } catch { /* checkpoint must not block the switch */ }
      }
      // Job settle on error: queue/stalled/route-timeout jobs stay
      // preserved for resume; every other finished job faults.
      if (err?.queueTimeout || err?.stalled || err instanceof RouteTimeoutError || err?.hordeJobId || err?.hordeJobIds?.length) {
        settleJobs(model, [...routeJobIds, err?.jobId, err?.hordeJobId, ...(err?.hordeJobIds || [])], 'preserved');
      } else if (routeJobIds.length) settleJobs(model, routeJobIds, 'faulted');
      if (isCancelled(err)) throw err;
      if (opts.pinFirst && opts.pinStrict && err?.servedMismatch === true &&
          model.provider === opts.pinFirst.provider && String(model.id).trim() === String(opts.pinFirst.id ?? '').trim()) {
        notePinMismatch(pinNoticeText(model, err.servedModel || null, err.servedConflict === true));
      }
      if (opts.pinFirst && opts.pinStrict && strictFallbacks.length &&
          model.provider === opts.pinFirst.provider && model.id === opts.pinFirst.id &&
          (err?.servedMismatch === true
            || /unusable|invalid tool|empty reply|garbled|truncat|degenerate reply|prompt replay/i.test(renderError(err)))) {
        allowStrictFallbacks();
      }
      err = await applyNoSignupRestForError(model, err, noSignupEnv);
      lastError = err;
      swarmFailures += 1;
      lastFailedModel = model;
      notePinFailure(model, renderError(err) || providerFailureKind(err) || 'unknown error');
      const attempt = makeAttempt({
        provider: model.provider,
        modelId: model.id,
        ok: false,
        latencyMs: Date.now() - started,
        error: err,
      });
      recordAttempt(attempt, 'first', { sharedTracker: !isGatewayPathError(err) });
      if (opts.fastRouted && FAST_DIRECT_PROVIDERS.has(String(model.provider ?? '').toLowerCase())
        && !isCancelled(err)) {
        if (!(err instanceof RouteTimeoutError)) {
          tracker?.recordRouteError?.(model.provider, model.id, providerFailureKind(err) || 'unclassified error');
        }
        if (err?.queueTimeout || err instanceof RouteTimeoutError || err?.routeTimeout === true
          || /timed out|timeout/i.test(renderError(err))) {
          tracker?.parkModel?.(model.provider, model.id, 45_000);
        }
      }
      emitEvent({ type: 'route-decision', phase: 'attempt', decision: 'dropped', reason: providerFailureKind(err) || renderError(err) || 'failed', waitMs: Date.now() - started, ...routeFields(model) });
      // Evidence this walk reached Horde's API at all: an HTTP answer
      // (403 NoEligibleWorker, a 503), a submit that returned no job
      // id, a faulted/rejected job, or an error the Horde client
      // tagged after a successful submit (a socket hang-up while
      // polling a queued job). Live 2026-12-15: attempts proved the
      // API reachable, then a poll socket hang-up was read as "the
      // shared API route is unreachable" and the whole Horde family
      // was skipped for the step. A flap after contact is not a dead
      // route; only a network failure with no prior contact is.
      if (model.auth === 'horde' && !err?.viaGateway && (err?.hordeReachedApi || Number(err?.status) > 0 ||
        ['invalid provider response', 'queue rejected', 'worker job failed', 'degenerate reply', 'prompt replay', 'no eligible workers', 'empty reply']
          .includes(providerFailureKind(err)))) {
        hordeReachedApi = true;
      }
      if (parkIpBlock(model, err)) continue;
      if (!err?.viaGateway) {
        const sliceFailureText = renderError(err);
        const sliceStatus = Number(err?.status ?? err?.statusCode ?? 0);
        if (sliceStatus === 429 || sliceStatus === 402 || isQuotaError(err)
          || /\b(?:429|402)\b|too many requests|rate[- ]?limit(?:ed)?|quota/i.test(sliceFailureText)) {
          tracker?.parkProviderForSlice?.(model.provider, `rate limited ${sliceStatus || 429}`);
        } else if (opts.parkUnavailableForSlice && ([502, 503, 504, 529].includes(sliceStatus)
          || /\b(?:502|503|504|529)\b|service unavailable|bad gateway|gateway timeout|overloaded/i.test(sliceFailureText))) {
          tracker?.parkRouteForSlice?.(model.provider, model.id, `unavailable ${sliceStatus || 503}`);
        } else if (err instanceof RouteTimeoutError || err?.routeTimeout || err?.queueTimeout
          || /queue timeout|timed out|timeout|route wait limit reached/i.test(sliceFailureText)) {
          tracker?.parkRouteForSlice?.(model.provider, model.id, 'timed out');
        }
      }
      // A rung whose worker is gone or gated (NoEligibleWorker,
      // KudosUpfront, no job id, worker status unverifiable) will
      // fail identically on the next walk minutes later; park it
      // briefly so walks stop re-asking it ahead of live siblings.
      // Direct-path evidence only: gateway evidence parks nothing
      // for the direct walk.
      if (!err?.viaGateway && (['NoEligibleWorker', 'KudosUpfront'].includes(err?.rc) ||
          /no eligible workers|no job id returned|worker status unavailable/i.test(renderError(err)))) {
        tracker?.parkModel?.(model.provider, model.id);
      }
      if (err?.terminal || opts.stopOnFailure?.(err)) throw err;
      if (err?.stalled) {
        // Stuck route: park THIS model briefly so outage re-walks and
        // later steps walk different routes instead of re-paying the
        // same stall (strategy switch, not same-thing-again). Horde
        // stalls are shared-queue congestion: siblings skip as with a
        // queue timeout, and the submitted job stays resumable.
        tracker?.parkModel?.(model.provider, model.id);
        if (model.auth === 'horde' && (err.jobId || err.hordeJobId)) {
          rememberResume(model, err.jobId || err.hordeJobId); for (const jobId of err.hordeJobIds || []) rememberResume(model, jobId);
        }
        if (model.auth === 'horde') {
          tracker?.recordQueueTimeout?.(model.provider, model.id);
          hordeCongested = true;
          hordeQueueTimeouts += 1;
          hordeReachedApi = true;
        } else if (!err?.viaGateway) {
          tracker?.recordFailure(model.provider);
        }
      } else if (isGatewayPathError(err)) {
        // The gateway path failed, not the provider: nothing goes on
        // the shared tracker or the session blacklist, or the direct
        // fallback walk inherits parks for routes it never tried.
        // A gateway-egress rate limit still skips this provider's
        // siblings for the rest of this gateway walk. A failure every
        // candidate would hit identically stops the walk now so the
        // direct fallback gets its turn without six repeats.
        if (isSharedGatewayError(err)) throw err;
        if (err.code === 'BAD_MODEL') {
          // The gateway registry does not know this route: remember
          // it for later gateway walks and refund the attempt slot,
          // so a stale registry cannot starve the chain of real
          // attempts. The direct walk still tries the route.
          gatewayBadModels.add(`${model.provider}/${model.id}`);
          routesTried = Math.max(0, routesTried - 1);
        }
        if (err.code === 'RATE_LIMIT') blockedThisTurn.add(model.provider);
      } else if (err?.queueTimeout && model.auth === 'horde') {
        // Congestion, not an outage: this model's queue is slow this
        // turn. Do NOT trip the circuit breaker — a 10-minute park for
        // "busy" is how a slow queue became a dead provider. Record the
        // timeout distinctly, keep the submitted job for the
        // second-chance resume, and mark the family congested so
        // siblings with no known-idle queue are skipped, not burned;
        // a sibling the feed showed idle still gets its attempt.
        tracker?.recordQueueTimeout?.(model.provider, model.id);
        if (err.hordeJobId) rememberResume(model, err.hordeJobId); for (const jobId of err.hordeJobIds || []) rememberResume(model, jobId);
        hordeCongested = true;
        hordeQueueTimeouts += 1;
        hordeReachedApi = true;
      } else if (err instanceof RouteTimeoutError && model.auth === 'horde') {
        // Same congestion story as a queue timeout, minus the job to
        // resume: the queue was too slow this turn. Recorded
        // distinctly, never as a breaker-tripping failure, and the
        // family skip above handles the siblings the same way.
        tracker?.recordQueueTimeout?.(model.provider, model.id);
        if (err.jobId || err.hordeJobId) rememberResume(model, err.jobId || err.hordeJobId); for (const jobId of err.hordeJobIds || []) rememberResume(model, jobId);
        hordeCongested = true;
        hordeQueueTimeouts += 1;
      } else if (providerFailureKind(err) === 'network' && model.auth === 'horde') {
        // The route to Horde's API is dead, not the model: every Horde
        // model goes through the same host, so the rest of the family
        // would fail identically. Skip them for the turn (the family
        // skip above) and let the chain reach the non-Horde routes
        // instead of burning the whole attempt budget on one dead
        // route. One failure is recorded, but the provider is not
        // parked: a dead route this turn is not proof it stays dead,
        // and no second-chance retry is scheduled for the same reason.
        // Exception: if an earlier Horde attempt this walk already
        // reached the API, this failure is a transient flap (a proxy
        // socket hang-up seconds after a successful submit), not a
        // dead route — the idle siblings stay in play.
        // A network failure on the gateway's route to Horde is not
        // evidence about this device's route: no breaker record for
        // the direct walk to inherit.
        if (!err?.viaGateway) tracker?.recordFailure(model.provider);
        if (!hordeReachedApi) hordeNetworkDead = true;
      } else if (isGuestModel(model)) {
        // Audit 473: cap parks the guest route. One plain park line,
        // provider parked in recordAttempt, walk moves to non-guest
        // rungs (parked siblings skip). Never rotate session/model,
        // never re-ask a sibling or the same model on a fresh session.
        // The turn-scoped one-call guard is not a cap: no park line, no
        // guest-switch event, no second 15-min park.
        if (!err?.guestAlreadyAttempted) {
          emitEvent({
            type: 'provider-status', status: 'guest-switch', phase: 'first',
            provider: 'venice-guest', fromModelId: model.id, toModelId: null,
            fromLabel: model.label || model.id, toLabel: null,
            reason: err?.capped ? 'capped' : err?.rateLimited ? 'rate-limited' : 'guest-failed-parked',
            ...routeFields(model),
          });
          blockedThisTurn.add(model.provider);
        }
      } else if (err instanceof RouteTimeoutError || err?.routeTimeout === true) {
        // Non-Horde per-route ceiling/stall timeout: park this rung so a
        // re-walk or auto-continue slice moves on instead of hanging on
        // the same route again.
        tracker?.parkModel?.(model.provider, model.id);
        if (!err?.viaGateway) tracker?.recordFailure(model.provider);
      } else if (model.auth === 'horde' && (err?.status === 429 || err?.status === 402 || isQuotaError(err))) {
        // Horde's anonymous submit window (live 2026-12-21: "2 per 1
        // second") is burst pacing, not a spent daily allowance. The
        // Horde client already waited/retried short 429s; if one still
        // reaches here, record congestion and let the next re-walk or
        // worker try instead of parking every Horde rung for the turn.
        tracker?.recordQueueTimeout?.(model.provider, model.id);
        hordeCongested = true;
        hordeQueueTimeouts += 1;
        hordeReachedApi = true;
      } else if (err?.status === 429 || err?.status === 402 || isQuotaError(err)) {
        // A quota/allowance failure parks the provider so the rest of the
        // turn (and later turns) walks past it. The direct OpenAI-shaped
        // call throws a plain Error with the status in its message, so the
        // check cannot rely on err.status alone. A quota seen
        // through the gateway is the gateway egress's limit (Horde's
        // anonymous allowance is per IP): skip siblings for this
        // gateway walk, but do not park the provider for direct.
        if (err?.viaGateway) blockedThisTurn.add(model.provider);
        else parkQuota(model.provider, err);
      } else if (model.auth === 'horde' && providerFailureKind(err) === 'empty reply') {
        // An empty/truncated generation is one worker's reply quality, not
        // a shared Horde outage. Never count it against the Horde breaker
        // (three bad rungs would skip every good sibling in the same walk)
        // and never stop the walk: the next eligible Horde worker is tried.
        hordeReachedApi = true;
      } else if (err?.servedMismatch503) {
        // Audit 503: identity rejection is not a provider
        // outage — no breaker, no second-chance requeue of the
        // same carrier; park the carrier once (strict repin
        // does not immediately requeue it), walk on.
        parkCarrier503(err, model);
      } else if (isBadModelError(err)) {
        // The provider rejected this model id itself (stale hardcoded
        // id, delisted model). Blacklist it for the session — later
        // turns skip it without spending a call — and do NOT count it
        // against the provider's circuit breaker: the provider is
        // fine, the id is dead, and tripping the provider would park
        // every good model behind it too.
        tracker?.recordBadModel(model.provider, model.id);
        sessionBadModelAdd(opts.sessionBadModels, `${model.provider}/${model.id}`);
      } else if (err?.promptLengthGate === true || err?.code === 'ABLITERATED_PROMPT_TOO_LONG') {
        // Per-request prompt-size gate: short prompts still work on this
        // route. Never count it toward the breaker or park the provider.
        // A strict default-seat walk still allows the legacy normal fallback
        // for this prompt-size gate (it is not a route quota/gate failure).
        if (strictUncensored && opts.uncensoredOnly !== true) {
          const extras = buildFailoverPlan(models, tracker, { includeVeniceGuest: venicePinned || guestRequested || opts.veniceTwo === true })
            .filter((m) => !plan.some((p) => p.provider === m.provider && p.id === m.id));
          if (extras.length) {
            plan.push(...extras);
            maxAttempts = Math.max(maxAttempts, plan.length);
          }
        }
      } else {
        // Breaker evidence is path-scoped too: failures on the
        // gateway's egress must not cool the provider down for the
        // direct walk that exists because direct may be fine.
        if (!err?.viaGateway) tracker?.recordFailure(model.provider);
        if (isTransientError(err) && !isNonRetryable(err)) retryLater(model);
        // A rate limit carrying a retry-after is a pacing instruction,
        // not just a failure. Honour a short one before the next
        // candidate instead of hammering on: the tightest limits here
        // are per-IP (Pollinations allows one reply per 30s per IP,
        // LLM7 429s per IP), so the next candidate can be under the
        // same cap even on a different provider. Long hints are capped
        // — the circuit breaker parks that provider, the turn moves on.
        const hinted = parseRetryAfterMs(err);
        // Fast-route walks never sleep on one provider's hinted retry-after:
        // the shared IP can serve different caps per provider, and sleeping
        // held every route back together (measured c2 wait waste). Park this
        // route/provider and let the next fast route run at once.
        const fastDirectNoSleep = opts.fastRoutePreference === true && model?.source !== 'gateway';
        if (hinted && !isImmediateRouteRejection(err) && attempts.length < Math.min(plan.length, maxAttempts) && !fastDirectNoSleep) {
          const limit = Math.max(0, opts.maxRetryDelayMs ?? MAX_BACKOFF_MS);
          if (limit) await sleepAbortable(Math.min(hinted, limit), opts.signal, 'provider retry');
        }
      }
    }
    } finally {
      routeBase.done();
    }
  }

  // Second pass entries in order: the non-Horde transient retries
  // first, then every preserved Horde job resume (max 4). Resumed
  // jobs have been waiting while other routes were tried, so they go
  // last. The resume budget is split across preserved jobs (below),
  // so polling each never stacks full budgets in series.
  const resumeEntries = [...hordeResume.values()].slice(0, 4);
  const secondPass = [
    ...[...secondChance.values()].map((model) => ({ model, resumeJobId: null })),
    ...resumeEntries.map(({ model, jobId }) => ({ model, resumeJobId: jobId })),
  ];
  if (secondPass.length) {
    emitEvent({
      type: 'second-pass',
      count: secondPass.length,
      resumeCount: secondPass.filter((entry) => entry.resumeJobId).length,
    });
  }
  for (const { model, resumeJobId } of secondPass) {
    // A Horde resume polls a job already queued server-side; provider
    // cooling (three sibling failures) must not abandon it — polling
    // costs no new submit and the job may be about to be picked up.
    if (accessBlocked(model) || blockedThisTurn.has(model.provider) || tracker?.isQuotaBlocked?.(model.provider) || tracker?.isSliceParked?.(model.provider, model.id) || (!resumeJobId && tracker?.isCoolingDown(model.provider))) continue;
    if (tracker?.isBadModel(model.provider, model.id)) continue;
    if (sessionBadModelHas(opts.sessionBadModels, `${model.provider}/${model.id}`)) continue;
    if (locallyBanned.has(slowRouteKey(model)) || slowState?.isBanned?.(model)) continue;
    if (slowRouteKeys.has(slowRouteKey(model)) && !reserveSlowCall(model)) continue;
    try { opts.onRouteStart?.({ model, attempt: routesTried + 1, total: Math.min(plan.length, maxAttempts), secondPass: true, resume: Boolean(resumeJobId) }); } catch { /* display only */ }
    const started = Date.now();
    // A resume hands the job id to the completion call so it polls the
    // already-submitted job instead of submitting a fresh one. A
    // completion function that ignores the third argument (the gateway
    // path) can never see a resume entry: only a direct Horde call
    // attaches a job id, so the id is proof the route knows how to
    // resume it. The second pass gets the same per-route budget as the
    // first pass, and the route signal rides along with the resume id.
    // Preserved-job resume budget split: every preserved job gets a
    // share of one route budget, never a full budget each in series.
    const routeTimeoutMs = resumeJobId && resumeEntries.length > 1
      ? Math.max(5_000, Math.floor(routeTimeoutMsFor(opts, routeIndex++, model) / resumeEntries.length))
      : routeTimeoutMsFor(opts, routeIndex++, model);
    let routeJobId = resumeJobId || null;
    const routeJobIds = resumeJobId ? [resumeJobId] : [];
    let stallCheckpoint = null;
    let secondFirstTokenAt = null;
    const routeBase = startRouteBudget(model, routeTimeoutMs, opts.signal, {
      ...opts,
      phase: resumeJobId ? 'resume' : 'second',
      jobIdFor: () => routeJobId,
      jobIdsFor: () => routeJobIds,
      onStall: (err) => {
        try {
          const pending = opts.onStallCheckpoint?.({
            model, error: err, phase: resumeJobId ? 'resume' : 'second',
            jobId: err.jobId || routeJobId, waitMs: err.waitMs ?? err.idleMs,
          });
          if (pending?.then) stallCheckpoint = Promise.resolve(pending).catch(() => {});
        } catch { /* checkpoint must not block the switch */ }
        emitEvent({
          type: 'route-stalled', phase: resumeJobId ? 'resume' : 'second', idleMs: err.idleMs,
          waitMs: err.waitMs ?? err.idleMs, jobId: err.jobId || routeJobId,
          stalled: err.stalled === true, ceiling: err.ceiling === true,
          processing: err.processing === true, ...routeFields(model),
        });
      },
    });
    const onProviderStatus = (m) => (info) => {
      routeBase.noteQueueStatus(info);
      opts.swarmHealth?.noteProcessing?.(m, info?.processing === true || info?.status === 'processing');
      emitEvent({
        type: 'provider-status',
        phase: resumeJobId ? 'resume' : 'second',
        ...routeFields(m),
        ...(info && typeof info === 'object' ? info : {}),
      });
    };
    const resumeFn = resumeJobId
      ? (m, msgs) => completeFn(m, msgs, {
        resumeHordeJobId: resumeJobId,
        ...(opts.fastRoutePreference && !opts.pinFirst
          ? { hordeQueueBudgetMs: hordeQueueWaitFor(m) } : {}),
        signal: routeBase.signal,
        onJobId: (id) => {
          if (id) { routeJobId = id; if (!routeJobIds.includes(id)) routeJobIds.push(id); }
          try { opts.onHordeJob?.({ jobId: id, status: 'resuming', provider: m.provider, modelId: m.id, promptHash: opts.promptHash || null }); } catch { /* diagnostics only */ }
        },
        onHordeJob: (job) => { if (job?.jobId && !routeJobIds.includes(job.jobId)) routeJobIds.push(job.jobId);
          try { opts.onHordeJob?.({ ...job, promptHash: job.promptHash || opts.promptHash || null }); } catch { /* diagnostics only */ } },
        onProgress: (kind) => {
          if (secondFirstTokenAt === null && ['token', 'tool', 'deliverable'].includes(kind || 'token')) secondFirstTokenAt = Date.now();
          routeBase.noteProgress(kind || 'token');
        },
        onFirstToken: (kind) => {
          if (secondFirstTokenAt === null) secondFirstTokenAt = Date.now();
          routeBase.noteProgress(kind || 'token');
        },
        onProviderStatus: onProviderStatus(m),
      })
      : (m, msgs, extra) => completeFn(m, msgs, {
        ...(extra || {}),
        ...(opts.fastRoutePreference && !opts.pinFirst
          ? { hordeQueueBudgetMs: hordeQueueWaitFor(m) } : {}),
        signal: routeBase.signal,
        onJobId: (id) => {
          if (id) { routeJobId = id; if (!routeJobIds.includes(id)) routeJobIds.push(id); emitJob(m, id, 'submitted'); }
          try { extra?.onJobId?.(id); } catch { /* diagnostics only */ }
        },
        onHordeJob: (job) => { if (job?.jobId && !routeJobIds.includes(job.jobId)) routeJobIds.push(job.jobId);
          try { opts.onHordeJob?.({ ...job, promptHash: job.promptHash || opts.promptHash || null }); } catch { /* diagnostics only */ } },
        onProgress: (kind) => {
          if (secondFirstTokenAt === null && ['token', 'tool', 'deliverable'].includes(kind || 'token')) secondFirstTokenAt = Date.now();
          routeBase.noteProgress(kind || 'token');
        },
        onFirstToken: (kind) => {
          if (secondFirstTokenAt === null) secondFirstTokenAt = Date.now();
          routeBase.noteProgress(kind || 'token');
        },
        onProviderStatus: onProviderStatus(m),
      });
    emitEvent({
      type: 'route-start',
      phase: resumeJobId ? 'resume' : 'second',
      routeTimeoutMs,
      ...routeFields(model),
    });
    try {
    try {
      const repairMessages = opts.swarmHealth && swarmFailures > 0 && swarmFailures <= maxSwarmRepairs && lastError
        ? withRepairContext(messages, lastError, lastFailedModel) : messages;
      const rawReply = await Promise.race([
        callWithTransientRetry(model, repairMessages,
          (m, msgs) => withVeniceRateLimitRetry(m, () => resumeFn(m, msgs), routeBase.signal, resumeJobId ? 'resume' : 'second'),
          { ...retryOptions(model, routeBase.signal), transientRetries: 0 }),
        routeBase.timeout,
      ]);
      const reply = repairRouteReply(rawReply);
      if (isBrokenToolReply(reply)) {
        if (model.auth === 'horde') rememberHordeReplyFailure(reply, 'invalid tool calls', { emitEvent, model });
        noteRouteError(model, 'invalid tool calls', reply);
        const attempt = makeAttempt({
          provider: model.provider,
          modelId: model.id,
          auth: model.auth, hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null, reply: reply ?? null,
          ok: false,
          latencyMs: Date.now() - started,
          error: 'invalid tool calls',
        });
        recordAttempt(attempt, 'second');
        lastError = new Error('invalid tool calls'); swarmFailures += 1; lastFailedModel = model;
        emitEvent({
          type: 'reply-guard', guard: 'malformed', phase: resumeJobId ? 'resume' : 'second',
          action: 'switch-route', error: 'invalid tool calls',
          textProtocolErrors: reply?.textProtocolErrors?.length ?? 0, ...routeFields(model),
        });
        continue;
      }
      if (isGuardrailFallbackReply(reply)) {
        if (model.auth === 'horde') rememberHordeReplyFailure(reply, 'guardrail fallback reply', { emitEvent, model });
        noteRouteError(model, 'guardrail fallback reply', reply);
        const attempt = makeAttempt({
          provider: model.provider,
          modelId: model.id,
          auth: model.auth, hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null, reply: reply ?? null,
          ok: false,
          latencyMs: Date.now() - started,
          error: 'guardrail fallback reply',
        });
        recordAttempt(attempt, 'second');
        settleJobs(model, routeJobIds, 'faulted');
        lastError = new Error('guardrail fallback reply'); swarmFailures += 1; lastFailedModel = model;
        emitEvent({
          type: 'reply-guard', guard: 'guardrail', phase: resumeJobId ? 'resume' : 'second', action: 'switch-route',
          error: 'guardrail fallback reply', replyChars: String(reply?.text ?? '').length, ...routeFields(model),
        });
        emitEvent({ type: 'route-decision', phase: 'attempt', decision: 'dropped', reason: 'guardrail fallback reply', waitMs: Date.now() - started, ...routeFields(model) });
        continue;
      }
      if (isUnusableReply(reply)) {
        if (model.auth === 'horde') rememberHordeReplyFailure(reply, reply?.truncated ? 'truncated generation' : 'unusable reply', { emitEvent, model });
        noteRouteError(model, 'unusable reply', reply);
        const attempt = makeAttempt({
          provider: model.provider,
          modelId: model.id,
          auth: model.auth, hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null, reply: reply ?? null,
          ok: false,
          latencyMs: Date.now() - started,
          error: 'unusable reply',
        });
        recordAttempt(attempt, 'second');
        lastError = new Error(reply?.truncated ? 'truncated reply' : 'unusable reply'); swarmFailures += 1; lastFailedModel = model;
        emitEvent({
          type: 'reply-guard', guard: isBlankReply(reply) ? 'empty' : isGarbledReply(reply) ? 'garbled' : 'unusable',
          phase: resumeJobId ? 'resume' : 'second', action: 'switch-route',
          error: reply?.truncated ? 'truncated reply' : 'unusable reply',
          replyChars: String(reply?.text ?? '').length, ...routeFields(model),
        });
        emitEvent({ type: 'route-decision', phase: 'attempt', decision: 'dropped', reason: reply?.truncated ? 'truncated reply' : 'unusable reply', waitMs: Date.now() - started, ...routeFields(model) });
        tracker?.parkModel?.(model.provider, model.id);
        settleJobs(model, routeJobIds, 'faulted');
        continue;
      }
      if (isNoToolBuildReply(reply)) {
        settleJobs(model, routeJobIds.splice(0), 'faulted');
        rejectNoToolBuildReply(reply, model, started, resumeJobId ? 'resume' : 'second');
        continue;
      }
      const attempt = makeAttempt({
        provider: model.provider,
        modelId: model.id,
        auth: model.auth, hordeWorker: reply?.hordeWorker ?? null, servedModel: reply?.servedModel ?? null, reply: reply ?? null,
        ok: true,
        latencyMs: Date.now() - started,
        ttftMs: secondFirstTokenAt !== null ? secondFirstTokenAt - started : null,
        toolCalls: Array.isArray(reply?.toolCalls) ? reply.toolCalls.length : 0,
      });
      settleJobs(model, routeJobIds, 'consumed');
      recordAttempt(attempt, 'second');
      if (!collectServedIdentities(reply || {}, { reply: true }).conflict) tracker?.recordSuccess(model.provider, servedWinnerId(model, reply), accessPath, modelTier(model));
      const secondWinner = servedWinnerModel(model, reply);
      recordStickySuccess(secondWinner, attempt.latencyMs);
      emitEvent({ type: 'route-decision', phase: 'result', decision: 'kept', reason: `answered on second pass${secondWinner.id !== model.id ? ` as served ${secondWinner.provider}/${secondWinner.id}` : ''}`, waitMs: Date.now() - started, ...routeFields(secondWinner) });
      return { model: secondWinner, reply, attempts, ...(swarmSummary ? { swarm: swarmSummary } : {}) };
    } catch (err) {
      opts.signal?.throwIfAborted();
      const firedErr = routeBase.firedError?.();
      if (firedErr && (isCancelled(err) || err?.terminal)) err = firedErr;
      if (stallCheckpoint) {
        const pending = stallCheckpoint;
        stallCheckpoint = null;
        try { await pending; } catch { /* checkpoint must not block the switch */ }
      }
      const timedOutJobs = [...new Set([...routeJobIds, err?.jobId, err?.hordeJobId, ...(err?.hordeJobIds || [])].filter(Boolean))];
      if (err?.queueTimeout || err?.stalled || err instanceof RouteTimeoutError || err?.hordeJobId || err?.hordeJobIds?.length) {
        settleJobs(model, timedOutJobs, 'preserved');
        if (model.auth === 'horde' && (err?.queueTimeout || err?.stalled || err instanceof RouteTimeoutError)) {
          for (const jobId of timedOutJobs) rememberResume(model, jobId);
        }
      } else if (routeJobIds.length) settleJobs(model, routeJobIds, 'faulted');
      if (isCancelled(err)) throw err;
      err = await applyNoSignupRestForError(model, err, noSignupEnv);
      lastError = err;
      swarmFailures += 1;
      lastFailedModel = model;
      notePinFailure(model, renderError(err) || providerFailureKind(err) || 'unknown error');
      const attempt = makeAttempt({
        provider: model.provider,
        modelId: model.id,
        ok: false,
        latencyMs: Date.now() - started,
        error: err,
      });
      recordAttempt(attempt, 'second', { sharedTracker: !isGatewayPathError(err) });
      emitEvent({ type: 'route-decision', phase: 'attempt', decision: 'dropped', reason: providerFailureKind(err) || renderError(err) || 'failed', waitMs: Date.now() - started, ...routeFields(model) });
      if (parkIpBlock(model, err)) continue;
      if (!err?.viaGateway && (['NoEligibleWorker', 'KudosUpfront'].includes(err?.rc) ||
          /no eligible workers|no job id returned|worker status unavailable/i.test(renderError(err)))) {
        tracker?.parkModel?.(model.provider, model.id);
      }
      if (err?.terminal || opts.stopOnFailure?.(err)) throw err;
      if (err?.stalled) {
        tracker?.parkModel?.(model.provider, model.id);
        if (model.auth === 'horde') tracker?.recordQueueTimeout?.(model.provider, model.id);
        else if (!err?.viaGateway) tracker?.recordFailure(model.provider);
      } else if (isGatewayPathError(err)) {
        // Same rule as the first pass: gateway-path evidence never
        // parks the provider for the direct walk.
        if (isSharedGatewayError(err)) throw err;
        if (err.code === 'BAD_MODEL') gatewayBadModels.add(`${model.provider}/${model.id}`);
        if (err.code === 'RATE_LIMIT') blockedThisTurn.add(model.provider);
      } else if (err?.queueTimeout || (err instanceof RouteTimeoutError && model.auth === 'horde')) {
      // A resumed Horde job timing out again is still congestion, not an
      // outage: record it distinctly, never as a breaker-tripping failure.
      // A per-route timeout on a Horde route is the same congestion
      // story; on any other provider it is a plain failure below.
        tracker?.recordQueueTimeout?.(model.provider, model.id);
      } else if (err instanceof RouteTimeoutError || err?.routeTimeout === true) {
        tracker?.parkModel?.(model.provider, model.id, 45_000);
        if (!err?.viaGateway) tracker?.recordFailure(model.provider);
      } else if (model.auth === 'horde' && (err?.status === 429 || err?.status === 402 || isQuotaError(err))) {
        tracker?.recordQueueTimeout?.(model.provider, model.id);
        hordeCongested = true;
        hordeQueueTimeouts += 1;
      } else if (err?.status === 429 || err?.status === 402 || isQuotaError(err)) {
        if (err?.viaGateway) blockedThisTurn.add(model.provider);
        else parkQuota(model.provider, err);
      } else if (err?.promptLengthGate === true || err?.code === 'ABLITERATED_PROMPT_TOO_LONG') {
        // Per-request prompt-size gate: no cooldown, no day cap.
      } else if (!err?.viaGateway) {
        tracker?.recordFailure(model.provider);
      }
    }
    } finally {
      routeBase.done();
    }
  }

  opts.signal?.throwIfAborted();
  // When every failed attempt was an unusable reply, say so plainly:
  // all providers returned nothing usable (empty, placeholder or
  // garbled replies).
  const failedAttempts = attempts.filter((a) => !a.skipped && !a.ok);
  const allUnusable = failedAttempts.length > 0 &&
    failedAttempts.every((a) => /unusable reply/.test(String(a.error?.message || a.error || '')));
  const strictPin = opts.pinFirst && opts.pinStrict && !opts.pinSilentFallback ? opts.pinFirst : null;
  const pinnedInfo = opts.pinFirst && opts.pinStrict ? opts.pinFirst : null;
  const error = new FailoverError(
    strictPin && pinnedUnavailable
      ? `Pinned model ${strictPin.provider}/${strictPin.id} ${pinnedUnavailable}; no other provider was substituted. Pick another with /model, or wait for it to reopen.`
      : strictPin
        ? allUnusable
          ? `Pinned model ${strictPin.provider}/${strictPin.id} returned no usable answer; no other provider was substituted. Ask again, or /model for a different brain.`
          : `Pinned model ${strictPin.provider}/${strictPin.id} failed; no other provider was substituted. Last error: ${renderError(lastError) || 'unknown'}`
        : plan.length === 0
          ? 'No models available for failover.'
          : allUnusable
            ? `All providers returned no usable answer (${failedAttempts.length} attempt(s)). Ask again, or /model for a different brain.`
            : `All ${attempts.filter((a) => !a.skipped).length} provider attempt(s) failed. Last error: ${renderError(lastError) || 'unknown'}`,
    attempts
  );
  if (pinnedInfo) {
    error.pinnedModel = { provider: pinnedInfo.provider, id: pinnedInfo.id };
    if (pinnedUnavailable) error.pinnedUnavailable = pinnedUnavailable;
    if (attempts.some((a) => a?.servedMismatch) || lastError?.servedMismatch) error.pinMismatch = true;
  }
  if (attempts.some((a) => a?.guestAlreadyAttempted)) error.guestTurnSpent = true;
  if (lastError?.capped === true) error.capped = true;
  if (lastError?.plainLine) error.plainLine = lastError.plainLine;
  if (lastError?.pinnedGuest === true) error.pinnedGuest = true;
  if (swarmSummary) error.swarm = swarmSummary;
  if (opts.uncensoredOnly === true && !opts.autoUncensored && !opts.veniceTwo) {
    const recorded = new Set([...attempts, ...uncensoredPreFailures].map((a) => `${a?.provider}/${a?.modelId ?? a?.id}`));
    for (const m of Array.isArray(models) ? models : []) {
      if (!m || !isStrictUncensoredModel(m)) continue;
      const key = `${m.provider}/${m.id}`;
      if (recorded.has(key)) continue;
      recorded.add(key);
      let why = '';
      if (tracker?.isQuotaBlocked?.(m.provider)) why = tracker.quotaParkReason?.(m.provider) || '';
      if (!why && tracker?.modelParked?.(m.provider, m.id)) why = tracker.modelParkReason?.(m.provider, m.id) || '';
      if (!why && tracker?.isBadModel?.(m.provider, m.id)) why = 'rejected as an unknown model this session';
      if (!why && tracker?.isCoolingDown?.(m.provider)) why = 'cooling down after repeated failures';
      // A sibling route on the same provider inherits the real provider
      // failure (for example a trial-verification gate or daily cap) so the
      // stop names a real reason for every uncensored route, not "not tried".
      if (!why) {
        const sibling = attempts.find((a) => a && !a.ok && !a.skipped && a.provider === m.provider);
        if (sibling) why = autoAttemptPlainReason(sibling) || oneLine(renderError(sibling.error), 160);
      }
      uncensoredPreFailures.push({ provider: m.provider, modelId: m.id, skipped: true, reason: why || 'not tried after the other uncensored routes failed', error: why || 'not tried' });
    }
    error.uncensoredOnly = true;
    error.uncensoredPreFailures = uncensoredPreFailures;
    const rows = [...attempts, ...uncensoredPreFailures].filter((a) => a && (a.provider || a.modelId));
    const failing = rows.filter((a) => !a.skipped || /quota|cap|gate|park|rate|verification|blocked|disabled/i.test(String(a.reason || a.error || '')));
    const allBlocked = failing.length > 0 && failing.every((a) => a.skipped
      || isImmediateRouteRejection(a.error) || a.capped === true
      || /capped|trial[_ ]verification|verification required|quota|rate[ _-]?limit|daily (?:cap|limit)|blocked|disabled/i.test(String(a.reason || a.error || a.message || '')));
    if (allBlocked) {
      error.allUncensoredBlocked = true;
      error.noOutageWait = true;
    }
    error.message = chainFailureLines(error, { oneShot: true }).join('\n');
  }
  if (tracker?.quotaRemainingMs) {
    const eligible = buildFailoverPlan(models, tracker, { includeQuotaBlocked: true })
      .filter((m) => !sessionBadModelHas(opts.sessionBadModels, `${m.provider}/${m.id}`))
      .filter((m) => !excludeRoutes.has(`${m.provider}/${m.id}`))
      // A strict pin's reopening is the pinned route's alone; an
      // unparked substitute must not zero or manufacture its wait.
      .filter((m) => !strictPin || (m.provider === strictPin.provider && m.id === strictPin.id));
    const waits = [...new Set(eligible.map((m) => m.provider))]
      .map((provider) => tracker.quotaRemainingMs(provider));
    if (waits.length && waits.every((wait) => wait > 0)) {
      error.quotaWaitMs = Math.min(...waits);
    } else if (waits.some((wait) => wait > 0)) {
      // Mixed walk: some routes quota-parked (filtered from the plan,
      // so they left no attempt record) and the unparked ones tried
      // and dead-ended (auth, bad model). Requiring EVERY provider
      // parked zeroed the wait, so outage survival never triggered
      // even though a parked route reopens in a minute — the instant
      // stop through the other door. Carry the soonest reopening when
      // every unparked eligible model was actually attempted or
      // skipped this walk; an untried route beyond the attempt budget
      // must not manufacture a wait.
      const seen = new Set(attempts.map((a) => `${a.provider}/${a.modelId}`));
      const unparkedUntried = eligible.some((m) =>
        tracker.quotaRemainingMs(m.provider) <= 0 && !seen.has(`${m.provider}/${m.id}`));
      if (!unparkedUntried) {
        error.quotaWaitMs = Math.min(...waits.filter((wait) => wait > 0));
      }
    }
  }
  // A walk that only hit a Horde IP timeout (siblings skipped, other
  // routes parked) measured how long the block lasts: carry the
  // soonest expiry so outage survival (lib/outage.mjs) waits for the
  // block to lift instead of instantly stopping or re-walking into
  // it. Only for the pure IP-block shape — a mixed walk with timeouts
  // retries on the normal backoff, not the block's clock.
  const ipOnly = failedAttempts.length
    ? failedAttempts.every((a) => providerFailureKind(a.error) === 'IP access block')
    : attempts.some((a) => a.skipped && a.error === 'skipped: provider IP access block');
  if (ipOnly) {
    const remaining = [...accessBlocks.entries()]
      .filter(([key]) => key.startsWith(`${accessPath}:`))
      .map(([, until]) => until - Date.now())
      .filter((ms) => ms > 0);
    if (remaining.length) error.retryWaitMs = Math.min(...remaining);
  }
  // Zero requests sent (every route parked/skipped): outage survival
  // must not burn a cycle re-walking into the same park.
  error.zeroRequests = attempts.every((a) => a.skipped);
  // Exact parked state for the checkpoint/report: which providers were
  // parked or blocked when the walk gave up, so a resumed run knows
  // what was unavailable instead of re-deriving it from the box text.
  error.parkedRoutes = [...new Set([
    ...(tracker?.summary?.() ?? []).filter((s) => s.coolingDown).map((s) => s.provider),
    ...blockedThisTurn,
    ...attempts.filter((a) => a.skipped && /IP access block|quota/i.test(String(a.error ?? '')))
      .map((a) => a.provider),
  ])].slice(0, 8);
  // Empty plan with models on offer: every route was filtered out
  // (bad-model blacklist, quota, cooldown) before a single request.
  // Carry the soonest reopening so outage survival waits for it
  // instead of instantly stopping with "No models available".
  if (plan.length === 0 && models.some((m) => !m.disabled) && !(Number(error.retryWaitMs) > 0)) {
    const reopen = strictPin
      ? (tracker?.quotaRemainingMs?.(strictPin.provider) || 0)
      : (tracker?.soonestReopenMs?.() || 0);
    if (reopen > 0) error.retryWaitMs = reopen;
  }
  // Silent pinned route with fallbacks all parked/failed: keep the task
  // waiting for a route to reopen instead of ending at attempt 2 and asking
  // the owner to type continue.
  if (opts.pinSilentFallback && plan.length === 0 && models.some((m) => !m.disabled)
      && !(Number(error.retryWaitMs) > 0)) {
    error.retryWaitMs = 30_000;
  }
  if (deferredWeakRungs && tracker) {
    tracker.heavyWeakDeferrals = (tracker.heavyWeakDeferrals || 0) + 1;
    error.weakRungsDeferred = true;
  }
  throw error;
}

export class FailoverError extends Error {
  constructor(message, attempts) {
    super(message);
    this.name = 'FailoverError';
    this.attempts = attempts;
  }
}

/**
 * Failure kinds a short wait can plausibly clear. Auth failures, empty
 * replies and bad-model rejections never improve by waiting, so a walk
 * made only of those is not retryable.
 */
const NON_RETRYABLE_FAILOVER_KINDS = new Set(['auth/access', 'IP access block', 'empty reply', 'guest call limit']);

/**
 * True when a failed failover walk is worth running again after a short
 * wait: at least one attempt failed for a reason that can clear on its
 * own (no workers online, congestion, timeout, network, service error,
 * a quota park that can lift). A walk with no failed attempts (empty
 * plan: nothing was eligible) has nothing to retry with. The caller
 * (the CLI's provider-wait loop) re-walks the chain until the wait
 * budget is spent; this predicate only says whether the next walk can
 * plausibly differ from the last one.
 */
export function isRetryableFailover(err) {
  if (!(err instanceof FailoverError)) return false;
  if (err.autoUncensored === true) return false;
  if (err.uncensoredOnly === true || err.allUncensoredBlocked === true || err.noOutageWait === true) return false;
  if (err.pinMismatch === true) return false;
  const failed = (err.attempts ?? []).filter((a) => a && !a.ok && !a.skipped);
  if (!failed.length) return false;
  // Every route said no with 429, a cap, a gate, 401 or 403: waiting and
  // re-walking cannot fix it, so stop early at once (zero further wait).
  if (failed.every((a) => a.capped || a.status === 401 || a.status === 403 || a.status === 429
    || a.error?.status === 401 || a.error?.status === 403 || a.error?.status === 429
    || isImmediateRouteRejection(a.error))) return false;
  if (failed.some((a) => a.promptLengthGate === true || a.error?.promptLengthGate === true
    || a.error?.code === 'ABLITERATED_PROMPT_TOO_LONG'
    || /AbliteratedAI trial refuses prompts longer than/i.test(String(a.error?.message ?? a.error ?? '')))) return false;
  return failed.some((a) => {
    if (a.capped || /^capped:|daily (?:limit|quota)|resets 00:00 UTC/i.test(String(a.error ?? ''))) return false;
    if (isBadModelError(a.error)) return false;
    return !NON_RETRYABLE_FAILOVER_KINDS.has(providerFailureKind(a.error));
  });
}

// Extended waits are for explicitly scoped local review runs only.
const LOCAL_REVIEW_TOOLS = new Set(['list_dir', 'read_file', 'read_range', 'read_files', 'grep', 'glob', 'outline', 'project_map', 'repo_map']);
const LOCAL_WAIT_FAILURES = new Set(['timeout', 'network', 'service error', 'worker status unavailable', 'no eligible workers']);
export function localReviewRetryOptions({ tools, explicitSeconds, budgetMs, recon = false } = {}) {
  // Explicitly scoped read-only tool list + explicit long wait only.
  // No permission mode is consulted: auto-approve is the only mode.
  if (recon || !(explicitSeconds > 120) || !tools?.length ||
      !tools.every(name => LOCAL_REVIEW_TOOLS.has(name))) return {};
  return {
    maxRetries: 20, maxElapsedMs: Math.min(budgetMs, 900_000),
    baseDelayMs: 15_000, maxDelayMs: 60_000,
    shouldRetry(err) {
      if (!(err instanceof FailoverError) || err.quotaWaitMs > 0) return false;
      const attempts = err.attempts ?? [];
      if (attempts.some(a => isHordeIpBlock(a.error) || a.error === 'skipped: provider IP access block')) return false;
      const failed = attempts.filter(a => !a.ok && !a.skipped);
      return failed.length > 0 && failed.every(a => ![401, 402, 403, 429].includes(Number(a.status)) &&
        LOCAL_WAIT_FAILURES.has(providerFailureKind(a.error)));
    },
  };
}

/**
 * Run one chain walk, and run it again after a growing backoff while the
 * failure is transient. A walk that fails fast (Horde with no workers
 * online, Venice out of quota) must not end the turn in 20s while the
 * provider-wait budget is 300s: workers come back and quotas lift, so
 * the next walk can succeed. The caller's abort signal bounds the whole
 * loop: when it fires (wait limit, Ctrl-C, turn deadline) the sleep and
 * any in-flight walk stop and the abort reason propagates. A
 * non-retryable walk (auth, empty replies, bad models) throws at once.
 * `sleep` is injectable for tests; the default is the real abortable sleep.
 *
 * Bounded, though (live 2026-12-14: "every time I chat with it it just
 * says thinking and stops"). Unbounded, a transient failure re-walked
 * until the 300s wait limit fired, so even instant 503s became five
 * minutes of "Thinking" and then a stop with no answer. Two re-walks
 * cover a flap; a walk that already burned maxElapsedMs proved the
 * routes slow or down (queue timeouts), and re-walking only resubmits
 * fresh queue jobs behind the same backlog. Past either bound the
 * FailoverError surfaces at once, with the full attempts box, instead
 * of the wait-limit stop.
 */
// Timeout slice park lifetime: long enough to cover the next auto-continue
// slice/resumed process (no 12s dead-route re-probe), short enough that a
// congested queue gets another chance inside a long task.
export const ROUTE_SLICE_PARK_MS = 90_000;

export const MAX_CHAIN_REWALKS = 2;
export const MAX_REWALK_ELAPSED_MS = 120_000;
export async function retryChainWalk(attempt, { signal, onRetry, beforeRetry, sleep = sleepAbortable, baseDelayMs = 5_000, maxDelayMs = 30_000, maxRetries = MAX_CHAIN_REWALKS, maxElapsedMs = MAX_REWALK_ELAPSED_MS, shouldRetry = isRetryableFailover, now = Date.now } = {}) {
  let delayMs = baseDelayMs;
  let retries = 0;
  const started = now();
  for (;;) {
    try {
      return await attempt();
    } catch (err) {
      if (signal?.aborted) throw err;
      if (!shouldRetry(err)) throw err;
      if (retries >= maxRetries || now() - started >= maxElapsedMs) throw err;
      retries += 1;
      onRetry?.({ error: err, delayMs, retry: retries, maxRetries });
      if (delayMs > 0) await sleep(delayMs, signal, 'provider re-walk');
      // Between walks, let the caller refresh what the next walk reads
      // (the model catalogue: workers and eta move while a walk waits).
      // A refresh failure must never block the re-walk itself.
      if (beforeRetry) {
        try { await beforeRetry({ error: err, retry: retries, maxRetries }); } catch { /* re-walk anyway */ }
      }
      if (signal?.aborted) throw err;
      delayMs = Math.min(delayMs * 2, maxDelayMs);
    }
  }
}

/**
 * Why a gateway failure falls back to the keyless direct chain:
 *   - 'terminal': the gateway rejected the token (auth/config). Every
 *     model would fail identically through the same gate.
 *   - 'upstream-access': every completed gateway attempt was denied by
 *     an upstream provider. The local gateway token was not rejected.
 *   - 'failover': every provider failed THROUGH the gateway (dead host,
 *     paused deployment, gateway outage). The providers themselves may
 *     be fine — the gateway path is what broke, so the direct chain
 *     still deserves a try. Without this, a dead gateway prints
 *     "failover exhausted" while a working route exists.
 *   - 'transport': the CLI lost its connection to the gateway itself.
 * Anything else (including a lone transport error that never became a
 * FailoverError) returns null and is rethrown unchanged. A completed reply
 * is never an error here: completeWithFailover returns it as the reply, so
 * it never reaches this decision.
 */
export function gatewayFallbackReason(err) {
  if (!err || isCancelled(err)) return null;
  if (err.terminal) return 'terminal';
  if (err.gatewayTransport) return 'transport';
  // A shared gateway-path failure stops the gateway walk on the first
  // candidate (isSharedGatewayError) instead of exhausting it, so it
  // arrives here as a lone error, not a FailoverError. It still earns
  // the direct walk: the providers were never actually tried.
  if (isGatewayPathError(err)) return 'failover';
  if (err instanceof FailoverError) {
    const attempted = (err.attempts ?? []).filter(a => a && !a.ok && !a.skipped);
    // An IP block mixed with gateway-registry rejections (live
    // 2026-12-16: BAD_MODEL on one rung, TimeoutIP on the next) is
    // still an egress block, not a generic failover: classifying it
    // 'failover' retried the gateway after 30s into the same block.
    if (attempted.length && attempted.some(a => isHordeIpBlock(a.error)) &&
        attempted.every(a => isHordeIpBlock(a.error) || isBadModelError(a.error))) return 'provider-ip-block';
    if (attempted.length && attempted.every(a => ['auth/access', 'IP access block'].includes(providerFailureKind(a.error)))) {
      return 'upstream-access';
    }
    return 'failover';
  }
  return null;
}

// Access issues are not momentary network errors. Leave time for the
// gateway operator to fix upstream credentials without rechecking each turn.
export function gatewayRetryDelayMs(reason) {
  if (reason === 'terminal') return Infinity;
  // An egress IP block parks for up to MAX_IP_BLOCK_PARK_MS (15m);
  // retrying the gateway sooner only re-walks into the same block
  // each outage cycle while the direct routes do the real work.
  if (reason === 'provider-ip-block') return MAX_IP_BLOCK_PARK_MS;
  return reason === 'upstream-access' ? 300_000 : 30_000;
}

/**
 * One-line-per-attempt status for the TUI. Green check for the winner,
 * red crosses for the failures with their errors — no silent skipping.
 */
/** Squash a provider error onto one line. A stack trace or a JSON blob must
 *  never paint the terminal, and the box is two lines of text, not a log. */
export function oneLine(value, limit = 110) {
  const flat = String(value ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? flat.slice(0, limit - 1) + '…' : flat;
}

/**
 * The body of the "no provider answered" box.
 *
 * Quiet by default: how many attempts failed, a few safe labels, and
 * where to look next. The raw per-attempt table belongs to --verbose,
 * because nineteen lines of provider noise is not a useful answer to "hi".
 */
export function isHordeIpBlockOnly(err) {
  const attempts = Array.isArray(err?.attempts) ? err.attempts : [];
  const failed = attempts.filter(a => !a.ok && !a.skipped);
  return !(Number.isFinite(err?.quotaWaitMs) && err.quotaWaitMs > 0) &&
    (failed.some(a => isHordeIpBlock(a.error)) ||
      attempts.some(a => a.skipped && a.error === 'skipped: provider IP access block')) &&
    failed.every(a => isHordeIpBlock(a.error));
}

export function chainFailureLines(err, { verbose = false, oneShot = false } = {}) {
  const attempts = Array.isArray(err?.attempts) ? err.attempts : [];
  if (err?.uncensoredOnly === true) {
    const pre = Array.isArray(err.uncensoredPreFailures) ? err.uncensoredPreFailures : [];
    const rows = [...pre, ...attempts].filter((a) => a && (a.provider || a.modelId));
    const seen = new Set();
    const lines = [];
    for (const a of rows) {
      const key = `${a.provider}/${a.modelId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`${key} — ${autoAttemptPlainReason(a)}`);
    }
    return [
      'All uncensored routes are out right now. No normal route was used.',
      '',
      ...(lines.length ? lines : ['No uncensored route was eligible.']),
      ...(verbose ? ['', ...formatAttempts(attempts)] : []),
    ];
  }
  if (err?.autoUncensored === true) {
    return [
      ...autoUncensoredAllOutLines({ attempts, preFailures: err.autoPreFailures }),
      ...(verbose ? ['', ...formatAttempts(attempts)] : []),
    ];
  }
  const failed = attempts.filter((a) => !a.ok && !a.skipped);
  const tried = failed.length;
  const isHordeQueueTimeout = (a) => a.provider === 'horde' && providerFailureKind(a.error) === 'queue timeout';
  const hordeQueueOnly = tried > 0 && failed.every(isHordeQueueTimeout);
  const isHordeNetwork = (a) => a.provider === 'horde' && providerFailureKind(a.error) === 'network';
  const hordeNetworkOnly = tried > 0 && failed.every(isHordeNetwork);
  const hordeSkipped = attempts.filter((a) => a.skipped && a.provider === 'horde').length;
  const skipNote = `Skipped ${hordeSkipped} other Horde ${hordeSkipped === 1 ? 'model' : 'models'} on the same queue.`;
  const networkSkipNote = `Skipped ${hordeSkipped} other Horde ${hordeSkipped === 1 ? 'model' : 'models'} on the same dead route.`;
  // In a one-shot run there is no interactive /model or /verbose to point
  // at; say what to do instead (live 2026-12-10: a -p run printed
  // "Run /model to switch" to a user with no /model).
  const nextStep = oneShot
    ? 'Re-run later, or re-run with --model <provider/model> to try a different backend.'
    : 'Run /model to switch, or /verbose last for the failed attempts.';
  const freeLine = noSignupAllOutLine(attempts);
  const allFailedAreFree = tried > 0 && failed.every((a) => isNoSignupProvider(a.provider));
  let quotaHint;
  if (Number.isFinite(err?.quotaWaitMs) && err.quotaWaitMs > 0) {
    const seconds = Math.ceil(err.quotaWaitMs / 1000);
    const wait = seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)} min`;
    quotaHint = `Try again in about ${wait}.`;
    if (!tried) return ['All available providers are still rate-limited (0 tried).', '',
      `${quotaHint} No new request was sent on these routes.`];
  }
  if (hordeQueueOnly && !quotaHint) {
    return [
      `Horde queue timed out (${tried} ${tried === 1 ? 'attempt' : 'attempts'}).`,
      'This is a queue delay, not a quota error.',
      ...(hordeSkipped ? [skipNote] : []),
      '',
      oneShot
        ? 'Re-run with --model <provider/model> for a different provider if one is configured, or retry later.'
        : 'Use /model for a different provider if one is configured, or retry later.',
      ...(verbose ? ['', ...formatAttempts(attempts)] : []),
    ];
  }
  if (isHordeIpBlockOnly(err)) {
    return ['Horde blocked access from this connection. Other Horde models were skipped.',
      'Wait and try again later, or use a different provider if configured.',
      ...(verbose ? ['', ...formatAttempts(attempts)] : [])];
  }
  if (!tried && !quotaHint) {
    return ['No model request was sent (0 tried).', '',
      oneShot
        ? 'No route was eligible. Re-run with --model <provider/model> to name one, or retry later.'
        : 'Check available models with /model.'];
  }
  // Every route tried was a no-signup free route and all are out: say so
  // plainly, naming each route and why it failed. A capped route rests
  // until 00:00 UTC (provider caps never change); a blocked/challenged
  // route is simply down right now.
  if (allFailedAreFree && freeLine) {
    const anyDayCap = failed.some((a) => a.capped || a.error?.capped === true || /daily limit reached|verification required|free uncensored pool is out|returns? at 00:00 UTC|resets 00:00 UTC/i.test(noSignupAllOutLine([a]) || ''));
    return [
      freeLine,
      '',
      anyDayCap
        ? 'Wait for the daily caps to reset at 00:00 UTC, or try again shortly for a rate limit. No key or signup is needed; the routes rest themselves.'
        : 'Wait a minute or two and try again. No key or signup is needed; the routes rest themselves.',
      ...(verbose ? ['', ...formatAttempts(attempts)] : []),
    ];
  }
  // Every backend that answered is at its limit: say so plainly, with the
  // limits that are actually known, instead of a per-route table the user
  // has to decode. Live 2026-12-10 the T9 run died on Horde plus a
  // Venice-guest quota error and the box said "unclassified error" and
  // "unlabelled route".
  const allQuota = tried > 0 && failed.every((a) => providerFailureKind(a.error) === 'quota/rate limit');
  if (allQuota && !quotaHint && !verbose) {
    const summary = providerFailureSummary(attempts);
    const details = safeProviderFailureLines(attempts);
    const notes = [];
    const veniceCapped = failed.find((a) => String(a.provider ?? '').toLowerCase() === 'venice-guest' && a.capped);
    if (veniceCapped) {
      notes.push('Venice guest capped; guest route parked 15 min (no rotation)');
    } else if (failed.some((a) => String(a.provider ?? '').toLowerCase() === 'venice-guest')) notes.push('Venice guest failed; guest route parked (no rotation)');
    if (failed.some((a) => String(a.provider ?? '').toLowerCase() === 'horde')) notes.push('the Horde queue is anonymous-worker limited');
    const wait = notes.length ? notes.join(', ') + '. ' : '';
    return [
      `Every backend is at its limit right now (${tried} ${tried === 1 ? 'attempt' : 'attempts'}).`,
      '',
      ...(summary ? [oneLine(summary, 140), ''] : []),
      ...details,
      ...(freeLine ? ['', freeLine] : []),
      '',
      `${wait}Wait and retry later — more attempts right now hit the same limit.`,
    ];
  }
  if (verbose) {
    return ['No provider answered.', '', ...formatAttempts(attempts),
      ...(quotaHint ? ['', quotaHint] : []), '', nextStep];
  }
  const lines = [`No provider answered (${tried} ${tried === 1 ? 'attempt' : 'attempts'}).`];
  const summary = providerFailureSummary(attempts);
  if (summary) lines.push('', oneLine(summary, 140));
  const details = safeProviderFailureLines(attempts);
  if (details.length) lines.push('', ...details);
  if (freeLine) lines.push('', freeLine);
  if (hordeSkipped && failed.some(isHordeQueueTimeout)) {
    lines.push('', skipNote);
  } else if (hordeSkipped && hordeNetworkOnly) {
    lines.push('', networkSkipNote);
  }
  lines.push('', quotaHint || nextStep);
  return lines;
}

const SAFE_SKIP_REASON_RE = /^(?:skipped:|Horde API unreachable|provider IP access block|same provider unavailable|queue unavailable|no eligible workers)/i;

export function formatAttempts(attempts) {
  return attempts.map((a) => {
    const mark = a.ok ? 'ok' : a.skipped ? 'skip' : 'fail';
    const ms = Number.isFinite(Number(a.latencyMs)) ? `${a.latencyMs}ms` : 'time unknown';
    // Never print free-form provider/model error text, even in verbose mode.
    // Failures show only a known safe category; skipped rows keep only a
    // fixed internal reason or fall back to a safe category.
    let tail = '';
    if (!a.ok) {
      if (a.skipped) {
        tail = ` — ${SAFE_SKIP_REASON_RE.test(String(a.error || '')) ? String(a.error).slice(0, 80) : safeFailureLabel(a)}`;
      } else {
        tail = ` — ${safeFailureLabel(a)}`;
      }
    }
    return `[${mark}] ${a.provider}/${a.modelId} ${ms}${tail}`;
  });
}
