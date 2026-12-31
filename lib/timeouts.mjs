/**
 * Every deadline in one place.
 *
 * The phone is behind a slow mobile link, so the old caps (12s fast / 25s
 * balanced / 45s deep for a whole completion, 30s for the gateway) cut real
 * generations off mid-answer. These defaults are deliberately generous and
 * split by what is actually being waited on:
 *
 *   connect    — until response headers arrive (DNS/TLS/queue)
 *   firstToken — from request start until the first content byte
 *   streamIdle — between chunks once tokens are flowing (no total cap)
 *   responseIdle — bytes in a non-streaming body (no total cap either)
 *   tool       — a shell command or test run
 *
 * Once a stream is flowing, a long generation is never cut off: only a
 * silence longer than streamIdleMs counts as a dead connection.
 *
 * Overrides: env var (ms), the ~/.termux-code config under `timeouts`, or the
 * CLI's --timeout <seconds> (which sets the two provider waits a person
 * actually feels: first token and stream idle). The separate --provider-wait
 * limits silent waiting across the entire completion chain, including queue polls.
 */

/**
 * Bounded waits for a staged multi-phase build (for example the 100k
 * HookWatch run). A staged step must spend its time on file work, not on a
 * queue: every route call is capped at 30s, one step waits at most 60s,
 * and a failed walk is retried once at most. These caps apply even when a
 * phase passes a larger maxCallMs (the old code let maxCallMs skip the cap
 * and turned a 30s call into a 150s-420s queue wait).
 */
export const STAGED_WAIT_POLICY = Object.freeze({
  callWaitMs: 30_000,
  stepWaitMs: 60_000,
  maxAttempts: 2,
  maxRewalks: 1,
  maxRewalkElapsedMs: 60_000,
  rewalkBaseDelayMs: 1_500,
  rewalkMaxDelayMs: 5_000,
});

export const TIMEOUT_DEFAULTS = Object.freeze({
  /** Wait for response headers before a body starts. */
  connectMs: 30_000,
  /** Time across the whole completion chain before visible output. 300s:
   * one Horde queue wait alone is 60-120s, so 120s starved the failover
   * chain after a single slow route; 300s leaves room for a queue wait
   * plus a fallback route. Per-route waits are routeWaitMs(), below. */
  providerWaitMs: 120_000,
  /** Total provider-outage wait a task turn survives across cycles
   * (lib/outage.mjs): when every route times out mid-task, the turn
   * checkpoints and re-walks with backoff instead of ending, for up
   * to this long. Plain chat never uses it. 0 disables survival. */
  outageWaitMs: 300_000,
  /** Request start -> first content byte. Covers a queued free provider. */
  firstTokenMs: 60_000,
  /** Per model-call wait cap, independent of the whole-task --timeout.
   * One slow queue must not eat the task time: after this wait the call
   * rotates to another route while the task time budget keeps the turn alive.
   * Owner decision 3: keyless per-step wait is 45-60s, not minutes. */
  callWaitMs: 55_000,
  /** Longest silence between stream chunks once tokens are flowing. */
  streamIdleMs: 30_000,
  /** Longest silence while reading a non-streaming body. */
  responseIdleMs: 60_000,
  /** Transport attempts per model (includes the first try). */
  maxAttempts: 4,
  /** Exponential backoff base and ceiling. */
  retryBaseMs: 1_000,
  retryMaxMs: 20_000,
  /** Default and maximum for bash / run_tests. */
  toolMs: 300_000,
  toolMaxMs: 3_600_000,
  /** After this long, a tool run prints "move it to process". */
  backgroundAfterMs: 120_000,
  /** Silence before a waiting turn prints an elapsed-time line. */
  heartbeatMs: 15_000,
  /** No token/tool progress for this long = stuck route: cancel
   * it, checkpoint, narrate once, resume the same step on the next
   * route (lib/stall.mjs). 90s (the low end of the 90-120s band) cuts
   * the dead wait when a model is not answering; moving Horde queues
   * still keep their queue-move wait. Queue polling alone never resets
   * it: a static queue is still stuck. */
  stallMs: 60_000,
  /** Hard ceiling for one model step, output flowing or not. The
   * provider-wait timer is cleared by first output; this one never
   * is, so a trickling stream cannot hold a step forever. */
  stepCeilingMs: 180_000,
  /** Compaction / summary model call. */
  summaryMs: 60_000,
  /** A PreToolUse/PostToolUse/Stop hook: never allowed to hang a turn. */
  hookMs: 30_000,
  /** Hard ceiling for a hook even when settings.json asks for longer. */
  hookMaxMs: 120_000,
  /** MCP initialize handshake and each tools/resources/prompts call. */
  mcpMs: 30_000,
  /** Hard ceiling for one MCP call even when a server asks for longer. */
  mcpMaxMs: 120_000,
});

const ENV_KEYS = {
  connectMs: 'TERMUX_CODE_CONNECT_TIMEOUT_MS',
  providerWaitMs: 'TERMUX_CODE_PROVIDER_WAIT_MS',
  outageWaitMs: 'TERMUX_CODE_OUTAGE_WAIT_MS',
  firstTokenMs: 'TERMUX_CODE_FIRST_TOKEN_TIMEOUT_MS',
  callWaitMs: 'TERMUX_CODE_CALL_WAIT_MS',
  streamIdleMs: 'TERMUX_CODE_STREAM_IDLE_TIMEOUT_MS',
  responseIdleMs: 'TERMUX_CODE_RESPONSE_TIMEOUT_MS',
  maxAttempts: 'TERMUX_CODE_MAX_ATTEMPTS',
  retryBaseMs: 'TERMUX_CODE_RETRY_BASE_MS',
  retryMaxMs: 'TERMUX_CODE_RETRY_MAX_MS',
  toolMs: 'TERMUX_CODE_TOOL_TIMEOUT_MS',
  toolMaxMs: 'TERMUX_CODE_TOOL_MAX_MS',
  backgroundAfterMs: 'TERMUX_CODE_BACKGROUND_AFTER_MS',
  heartbeatMs: 'TERMUX_CODE_HEARTBEAT_MS',
  stallMs: 'TERMUX_CODE_STALL_MS',
  stepCeilingMs: 'TERMUX_CODE_STEP_CEILING_MS',
  summaryMs: 'TERMUX_CODE_SUMMARY_TIMEOUT_MS',
  hookMs: 'TERMUX_CODE_HOOK_TIMEOUT_MS',
  hookMaxMs: 'TERMUX_CODE_HOOK_MAX_MS',
  mcpMs: 'TERMUX_CODE_MCP_TIMEOUT_MS',
  mcpMaxMs: 'TERMUX_CODE_MCP_MAX_MS',
};

/** Config-file names accepted under `.termux-code/config` -> `timeouts`. */
const CONFIG_KEYS = {
  connectMs: ['connectMs', 'connect_timeout_ms'],
  providerWaitMs: ['providerWaitMs', 'provider_wait_ms'],
  outageWaitMs: ['outageWaitMs', 'outage_wait_ms'],
  firstTokenMs: ['firstTokenMs', 'first_token_timeout_ms'],
  callWaitMs: ['callWaitMs', 'call_wait_ms'],
  streamIdleMs: ['streamIdleMs', 'stream_idle_timeout_ms'],
  responseIdleMs: ['responseIdleMs', 'response_timeout_ms', 'response_idle_timeout_ms'],
  maxAttempts: ['maxAttempts', 'max_attempts'],
  retryBaseMs: ['retryBaseMs', 'retry_base_ms'],
  retryMaxMs: ['retryMaxMs', 'retry_max_ms'],
  toolMs: ['toolMs', 'tool_timeout_ms'],
  toolMaxMs: ['toolMaxMs', 'tool_max_ms'],
  backgroundAfterMs: ['backgroundAfterMs', 'background_after_ms'],
  heartbeatMs: ['heartbeatMs', 'heartbeat_ms'],
  stallMs: ['stallMs', 'stall_ms'],
  stepCeilingMs: ['stepCeilingMs', 'step_ceiling_ms'],
  summaryMs: ['summaryMs', 'summary_timeout_ms'],
  hookMs: ['hookMs', 'hook_timeout_ms'],
  hookMaxMs: ['hookMaxMs', 'hook_max_ms'],
  mcpMs: ['mcpMs', 'mcp_timeout_ms'],
  mcpMaxMs: ['mcpMaxMs', 'mcp_max_ms'],
};

function positiveInt(value, fallback, { min = 1, max = 24 * 60 * 60 * 1000 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * Resolve the effective policy.
 *
 * @param {object} env process.env (or a test object)
 * @param {object|string} config the `timeouts` object from the CLI config; a
 *        bare number is accepted as --timeout seconds
 * @param {number|null} cliTimeoutSeconds --timeout <seconds>
 */
export function resolveTimeouts(env = process.env, config = {}, cliTimeoutSeconds = null, providerWaitSeconds = null, outageWaitSeconds = null) {
  const cfg = typeof config === 'number' ? {} : (config || {});
  const out = { ...TIMEOUT_DEFAULTS };

  for (const [key, names] of Object.entries(CONFIG_KEYS)) {
    for (const name of names) {
      if (cfg[name] !== undefined) {
        out[key] = positiveInt(cfg[name], out[key]);
        break;
      }
    }
  }
  for (const [key, name] of Object.entries(ENV_KEYS)) {
    if (env?.[name] !== undefined && env[name] !== '') {
      out[key] = positiveInt(env[name], out[key]);
    }
  }

  // --timeout is the wait a person means: how long before I give up waiting
  // for this provider. It moves the first-token deadline and the stream-idle
  // deadline together; the non-streaming body keeps its own (longer) value,
  // because a provider that buffers a whole answer sends nothing until the end.
  if (cliTimeoutSeconds !== null && cliTimeoutSeconds !== undefined) {
    const ms = positiveInt(Number(cliTimeoutSeconds) * 1000, out.firstTokenMs, { min: 5_000, max: 3_600_000 });
    out.firstTokenMs = ms;
    out.streamIdleMs = ms;
    out.connectMs = Math.min(out.connectMs, ms);
  }

  // Coherence, not user-facing knobs: the first token cannot arrive after the
  // stream idle budget if headers never did, and the tool ceiling can never be
  // below the default.
  out.firstTokenMs = Math.max(out.firstTokenMs, out.connectMs);
  out.toolMaxMs = Math.max(out.toolMaxMs, out.toolMs);
  out.retryMaxMs = Math.max(out.retryMaxMs, out.retryBaseMs);
  out.hookMaxMs = Math.max(out.hookMaxMs, out.hookMs);
  out.mcpMaxMs = Math.max(out.mcpMaxMs, out.mcpMs);
  const providerWaitMs = providerWaitSeconds == null ? out.providerWaitMs : Number(providerWaitSeconds) * 1000;
  out.providerWaitMs = positiveInt(providerWaitMs, TIMEOUT_DEFAULTS.providerWaitMs, { min: 5000, max: 3_600_000 });
  // Per-call wait budget: defaults to 150s, never above the request's own
  // first-token wait. A whole-task --timeout (e.g. 1860s) must not turn one
  // route call into a 31-minute stall; each call rotates when this expires.
  out.callWaitMs = Math.min(
    positiveInt(out.callWaitMs, TIMEOUT_DEFAULTS.callWaitMs, { min: 5_000, max: 3_600_000 }),
    out.firstTokenMs,
  );
  // Outage survival is the one budget 0 legitimately disables, so it
  // bypasses positiveInt's fallback: an explicit 0 from CLI, env or
  // config means "end the task on a wipeout, like before".
  const outageRaw = outageWaitSeconds != null ? Number(outageWaitSeconds) * 1000
    : env?.TERMUX_CODE_OUTAGE_WAIT_MS !== undefined && env.TERMUX_CODE_OUTAGE_WAIT_MS !== '' ? Number(env.TERMUX_CODE_OUTAGE_WAIT_MS)
    : cfg.outageWaitMs !== undefined ? Number(cfg.outageWaitMs)
    : cfg.outage_wait_ms !== undefined ? Number(cfg.outage_wait_ms)
    : out.outageWaitMs;
  out.outageWaitMs = Number.isFinite(outageRaw) && outageRaw >= 0
    ? Math.min(7_200_000, Math.round(outageRaw))
    : TIMEOUT_DEFAULTS.outageWaitMs;
  out.stallMs = positiveInt(out.stallMs, TIMEOUT_DEFAULTS.stallMs, { min: 5_000, max: 600_000 });
  out.stepCeilingMs = Math.max(
    positiveInt(out.stepCeilingMs, TIMEOUT_DEFAULTS.stepCeilingMs, { min: 30_000, max: 3_600_000 }),
    out.providerWaitMs,
  );
  out.maxAttempts = positiveInt(out.maxAttempts, TIMEOUT_DEFAULTS.maxAttempts, { min: 1, max: 10 });
  // Hard wall-clock caps (2026-12-30 quota/hang fix): no env/config/CLI
  // value may recreate a silent multi-minute wait. Progress heartbeat
  // 5-30s, one call <=60s silent, one step <=180s total, walk <=120s
  // silent, outage survival <=600s with narration/checkpoint between cycles.
  const HARD_CAPS = { connectMs:60_000, providerWaitMs:120_000, firstTokenMs:60_000, callWaitMs:60_000, streamIdleMs:60_000, responseIdleMs:60_000, stallMs:60_000, stepCeilingMs:180_000, summaryMs:60_000, outageWaitMs:600_000 };
  for (const [k,cap] of Object.entries(HARD_CAPS)) out[k]=Math.min(out[k],cap);
  out.heartbeatMs=Math.min(30_000,Math.max(250,out.heartbeatMs));
  out.stepCeilingMs=Math.max(out.stepCeilingMs,out.providerWaitMs);
  return out;
}

/** The policy for a single request: per-effort overrides only where asked. */
export function requestTimeouts(policy, model = null) {
  // The account-wide values are the truth. This function exists so callers
  // never re-introduce the old effort-based total caps (12/25/45s).
  return policy;
}

/**
 * Per-route wait budget: how long ONE route attempt may wait for its first
 * token before the failover walk moves on to the next route. Derived from
 * firstTokenMs — the wait that already covers a queued free provider (one
 * Horde queue wait alone is 60-120s) — not from the chain-level
 * providerWaitMs, which bounds the whole walk. routeIndex is accepted so
 * a future policy can shrink budgets deeper in the chain; today every
 * route gets the same budget.
 */
/**
 * Effective waits for one staged model step. `maxCallMs` may lower the
 * per-call wait, never raise it above STAGED_WAIT_POLICY.callWaitMs while a
 * staged prompt is active. Without a staged prompt the previous behaviour is
 * kept (maxCallMs lowers baseCallWaitMs).
 */
export function stagedWaitPolicy({ timeouts = {}, callCapMs = 0, hasStagedPrompt = false } = {}) {
  const firstTokenMs = positiveInt(timeouts.firstTokenMs, TIMEOUT_DEFAULTS.firstTokenMs);
  const policyCallWaitMs = positiveInt(timeouts.callWaitMs, TIMEOUT_DEFAULTS.callWaitMs);
  const baseCallWaitMs = Math.min(firstTokenMs, policyCallWaitMs);
  const stagedCallWaitMs = hasStagedPrompt ? Math.min(baseCallWaitMs, STAGED_WAIT_POLICY.callWaitMs) : baseCallWaitMs;
  const cap = Number(callCapMs) > 0 ? Math.round(Number(callCapMs)) : 0;
  const perCallWaitMs = cap > 0 ? Math.min(stagedCallWaitMs, cap) : stagedCallWaitMs;
  const providerWaitMs = positiveInt(timeouts.providerWaitMs, TIMEOUT_DEFAULTS.providerWaitMs);
  const stagedStepWaitMs = hasStagedPrompt ? Math.min(providerWaitMs, STAGED_WAIT_POLICY.stepWaitMs) : providerWaitMs;
  const stepWaitMs = cap > 0 ? Math.min(stagedStepWaitMs, cap) : stagedStepWaitMs;
  return {
    perCallWaitMs: Math.max(1_000, Math.round(perCallWaitMs)),
    stepWaitMs: Math.max(1_000, Math.round(stepWaitMs)),
    maxAttempts: hasStagedPrompt ? STAGED_WAIT_POLICY.maxAttempts : undefined,
    maxRewalks: hasStagedPrompt ? STAGED_WAIT_POLICY.maxRewalks : undefined,
    maxRewalkElapsedMs: hasStagedPrompt ? Math.min(stepWaitMs, STAGED_WAIT_POLICY.maxRewalkElapsedMs) : undefined,
    rewalkBaseDelayMs: STAGED_WAIT_POLICY.rewalkBaseDelayMs,
    rewalkMaxDelayMs: STAGED_WAIT_POLICY.rewalkMaxDelayMs,
  };
}

/**
 * Round-9 t6: a staged prompt (99,159 chars) still applied the 60s staged
 * step wait to a manually pinned Horde GLM Steam call whose queue wait was
 * 300-400s. The queue budget was raised to 10m, but the outer provider-wait
 * timer still fired at 60s seven times, submitted 7 Horde jobs, and P1 failed
 * with zero model calls. A pinned per-call wait raises the step wait too.
 */
export function pinnedCallStepWaitMs(baseStepWaitMs, pinnedCallWaitMs) {
  const base = Number(baseStepWaitMs) || 0;
  const call = Number(pinnedCallWaitMs) || 0;
  if (call <= 0) return base;
  return Math.min(180_000, Math.max(base, call + 30_000));
}

/**
 * Venice guest pin waits (2026-12-31 client audit): one guest call is a
 * whole browser session and callVeniceGuest allows it 240s, but the
 * generic outer stack (first-token 60s / call 55s / stall 60s /
 * provider 120s / step 180s) aborted a pinned Venice call long before
 * its own deadline, after the guest reply was already spent. A Venice
 * pin (single guest model or venice-two) aligns every outer wait to
 * the call: first-token/call 240s, provider/step 300s for one call
 * (route deadline), 540s for venice-two (lead + a pre-submit sibling
 * failure may still run the second route), stall watchdog off (no
 * progress signals exist before the first token; the 240s call cap is
 * the bound), and a 5s phase heartbeat so the wait is never silent.
 * Non-Venice routes keep the generic caps untouched.
 */
export const VENICE_GUEST_CALL_MS = 240_000;
export const VENICE_PIN_HEARTBEAT_MS = 5_000;
export function venicePinWaits({ two = false } = {}) {
  const outerMs = two ? 540_000 : 300_000;
  return Object.freeze({
    firstTokenMs: VENICE_GUEST_CALL_MS,
    callWaitMs: VENICE_GUEST_CALL_MS,
    connectMs: VENICE_GUEST_CALL_MS,
    streamIdleMs: VENICE_GUEST_CALL_MS,
    stallMs: 0,
    providerWaitMs: outerMs,
    stepCeilingMs: outerMs,
    heartbeatMs: VENICE_PIN_HEARTBEAT_MS,
  });
}
/** Align a resolved timeouts policy to a Venice pin; never shrinks a wait. */
export function alignVenicePinTimeouts(timeouts = {}, { two = false } = {}) {
  const waits = venicePinWaits({ two });
  const out = { ...(timeouts || {}) };
  for (const [k, v] of Object.entries(waits)) {
    if (k === 'stallMs') { out[k] = 0; continue; }
    if (k === 'heartbeatMs') { out[k] = Math.min(Number(out[k]) > 0 ? Number(out[k]) : v, v); continue; }
    out[k] = Math.max(Number(out[k]) || 0, v);
  }
  return out;
}
/**
 * Honest Venice wait line for the 5s heartbeat: names the real phase
 * (not submitted yet / submitted, no token yet / streaming) and the
 * real cap, never a generic "switches by Xs" the pin will not do.
 */
export function venicePhaseLine({ elapsedMs = 0, capMs = 300_000, phase = 'preparing', firstTokenMs = null } = {}) {
  const s = Math.max(0, Math.round((Number(elapsedMs) || 0) / 1000));
  const cap = Math.round((Number(capMs) || 300_000) / 1000);
  if (phase === 'streaming' || firstTokenMs !== null) {
    const ttft = firstTokenMs !== null && Number.isFinite(Number(firstTokenMs))
      ? `, first token at ${(Number(firstTokenMs) / 1000).toFixed(1)}s` : '';
    return `Venice guest streaming: ${s}s elapsed${ttft}, cap ${cap}s.`;
  }
  if (phase === 'submitted') {
    return `Venice guest submitted: waiting for first token, ${s}s elapsed, no token yet, cap ${cap}s (one guest reply spent, no sibling retry).`;
  }
  return `Venice guest preparing: ${s}s elapsed, not submitted yet (no guest reply spent), cap ${cap}s.`;
}

export const KEYLESS_STEP_WAIT_MS = 55_000;

/**
 * AbliteratedAI public trial per-route budget. Measured live 2026-12-29 17:25
 * UTC: a short DeepSeek answer took 2443 ms with max_tokens 300; with
 * max_tokens 8 the reply had content null and reasoning text, so real
 * reasoning answers need room. The route keeps the full 55 s per-call wait
 * instead of the 12 s fast-direct cap, and its buffered header wait is 45 s.
 */
export const ABLITERATEDAI_ROUTE_WAIT_MS = 55_000;
export const ABLITERATEDAI_CONNECT_MS = 45_000;

export function routeWaitMs(policy = TIMEOUT_DEFAULTS, routeIndex = 0) {
  void routeIndex;
  const first = Number(policy?.firstTokenMs);
  const call = Number(policy?.callWaitMs);
  const firstMs = Number.isFinite(first) && first > 0 ? first : TIMEOUT_DEFAULTS.firstTokenMs;
  const callMs = Number.isFinite(call) && call > 0 ? call : TIMEOUT_DEFAULTS.callWaitMs;
  // Owner decision 3: the first-token route window is 45-60s even when a
  // whole-task --timeout is larger. One slow keyless route must rotate fast.
  return Math.min(firstMs, callMs, KEYLESS_STEP_WAIT_MS);
}

/** One-line summary for /doctor. */
export function timeoutSummary(policy) {
  const s = (ms) => (ms >= 60_000 ? `${Math.round(ms / 60_000)}m` : `${Math.round(ms / 1000)}s`);
  return `headers ${s(policy.connectMs)} · first token ${s(policy.firstTokenMs)} · stream idle ${s(policy.streamIdleMs)} · provider wait ${s(policy.providerWaitMs ?? TIMEOUT_DEFAULTS.providerWaitMs)} · stall switch ${s(policy.stallMs ?? TIMEOUT_DEFAULTS.stallMs)} · step ceiling ${s(policy.stepCeilingMs ?? TIMEOUT_DEFAULTS.stepCeilingMs)} · retries ${policy.maxAttempts}`;
}

/** Human line for a retry, shared by the client and the CLI. */
export function retryLine({ attempt, maxAttempts, delayMs, reason }) {
  const wait = delayMs >= 1000 ? `${(delayMs / 1000).toFixed(delayMs % 1000 ? 1 : 0)}s` : `${delayMs}ms`;
  return `retrying in ${wait} · attempt ${attempt}/${maxAttempts} · ${reason}`;
}

/** A deliberately stopped completion, not a provider outage or quota failure. */
export class ProviderWaitLimitError extends Error {
  constructor(ms) {
    super(`Provider wait limit reached (${ms / 1000}s).`);
    this.name = 'ProviderWaitLimitError';
  }
}

/** One clock across routes, queue polling and backoff. Local tool calls are
 * outside this scope. A direct stream with content uses its existing idle
 * timeout from that point; a buffered provider stays bounded here. */
export async function withProviderWaitLimit(work, { ms, ceilingMs = null, parentSignal, onHeartbeat = null, heartbeatMs = 15_000 } = {}) {
  parentSignal?.throwIfAborted();
  const ctl = new AbortController();
  const forwardAbort = () => ctl.abort(parentSignal.reason);
  parentSignal?.addEventListener('abort', forwardAbort, { once: true });
  let onAbort;
  const abort = new Promise((_, reject) => {
    onAbort = () => reject(ctl.signal.reason);
    ctl.signal.addEventListener('abort', onAbort, { once: true });
  });
  const timer = setTimeout(() => ctl.abort(new ProviderWaitLimitError(ms)), ms);
  // Hard per-step ceiling: first output clears the silent-wait timer
  // above, but never this one. A stream trickling a token a minute
  // used to hold a step with no bound at all (2026-12-17 stall audit).
  let ceilingTimer = null;
  if (ceilingMs > 0) {
    ceilingTimer = setTimeout(() => {
      const err = new ProviderWaitLimitError(ceilingMs);
      err.ceiling = true;
      err.message = `Step ceiling reached (${ceilingMs / 1000}s): one model step may not run longer, output flowing or not.`;
      ctl.abort(err);
    }, ceilingMs);
  }
  const startedAt = Date.now();
  let heartbeat = null;
  if (typeof onHeartbeat === 'function' && heartbeatMs > 0) {
    heartbeat = setInterval(() => { try { onHeartbeat({ elapsedMs: Date.now()-startedAt, capMs: ms }); } catch {} }, Math.min(30_000, Math.max(10, heartbeatMs)));
    heartbeat?.unref?.();
  }
  const outputStarted = () => clearTimeout(timer);
  try {
    return await Promise.race([
      abort,
      Promise.resolve().then(() => {
        ctl.signal.throwIfAborted();
        return work(ctl.signal, outputStarted);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (heartbeat) clearInterval(heartbeat);
    if (ceilingTimer) clearTimeout(ceilingTimer);
    ctl.signal.removeEventListener('abort', onAbort);
    parentSignal?.removeEventListener('abort', forwardAbort);
  }
}
