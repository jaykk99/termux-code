/**
 * Provider-outage survival for real tasks.
 *
 * Live failure class (Rocket, 2026-12-15): "all models time out b4 task
 * is done". One model step gets a 300s provider-wait budget and at most
 * two chain re-walks, and a walk that already burned 120s is never
 * re-walked (lib/failover.mjs retryChainWalk — that bound fixed plain
 * chat saying "thinking" for five minutes, Dec 14). For a chat reply
 * that is right. For a task mid-run it is fatal: one Horde queue wait
 * eats the whole step budget, every route times out, the turn ends,
 * and the work only resumes if Rocket notices and says "continue".
 * Free queues clear on their own; the task should wait them out.
 *
 * This module is the bounded policy for that wait. The turn loop asks
 * it after every completion failure; it says retry (after a growing
 * backoff, checkpoint first) or stop, and it never loops forever:
 * a total outage budget (default 30 minutes, --outage-wait), a cycle
 * cap, and the caller's deadline/abort all bound it. Plain chat is
 * never eligible — no tool work, no coding/research request, no open
 * plan means the Dec 14 fast ending stands.
 *
 * Second live failure class (J, 2026-12-15, same night): doing his
 * normal uncensored tasks, it would "instantly stop saying every
 * model wasn't available". Reproduced exactly: when one bad stretch
 * parks every provider (Horde quota park + venice-guest park), the
 * failover plan is empty, zero requests are sent, and the walk stops
 * in ~2ms with "No models available for failover." An all-refusing
 * walk (every route returns an unusable reply on an uncensored
 * prompt) stops in ~5ms, and a Horde IP block with venice parked
 * stops in ~2ms. None of those reached this module: the retryable
 * predicate excludes empty-reply and IP-block walks and has no failed
 * attempt to judge when every route is parked, so outage survival
 * never triggered on the instant-failure path — only on timeouts.
 * Waiting does fix all three: parks expire, IP timeouts lift, and a
 * re-walk lands on different Horde workers, which is the whole point
 * of a volunteer pool on an uncensored prompt. So those walks are
 * outage failures here, with the measured park wait honoured, while
 * the short chain re-walk keeps its narrower predicate (re-walking
 * 5s later into a 5-minute park helps nobody).
 */
import { FailoverError, isBadModelError, isRetryableFailover } from './failover.mjs';
import { providerFailureKind } from './provider-diagnostics.mjs';
import { ProviderWaitLimitError } from './timeouts.mjs';

export const DEFAULT_OUTAGE_WAIT_MS = 30 * 60_000;
export const MAX_OUTAGE_CYCLES = 24;
export const OUTAGE_BASE_DELAY_MS = 30_000;
/**
 * The longest single silent stretch between tries. A measured park
 * used to bypass this cap entirely: live 2026-12-17 a coding task
 * announced "waiting 12m42s before trying again" and sat there,
 * even though other routes reopen, workers rotate, and the
 * catalogue refreshes on a much shorter clock than one provider's
 * park. Two minutes, then the chain is walked again — a re-walk
 * into a still-parked route sends zero requests and burns no cycle
 * (below), so trying sooner costs nothing but finds a route that
 * came back early. The total budget still bounds the whole outage.
 */
export const OUTAGE_MAX_DELAY_MS = 120_000;
// Round-8 c2 measurement: with fast direct routes parked per slice, an all-down
// re-walk usually finds a route again within seconds. Idle outage sleeps of
// 30s -> 60s were pure wait share (observed 60s + 29s in one c2 slice).
export const FAST_TASK_OUTAGE_BASE_DELAY_MS = 10_000;
export const FAST_TASK_OUTAGE_MAX_DELAY_MS = 60_000;
/** How often the wait re-narrates itself while it runs. */
export const OUTAGE_NARRATION_TICK_MS = 30_000;
/**
 * Bounded park for an already-troubled task (2026-12-18): the loop
 * breaker had tripped once on an impossible/research task, then a
 * provider-outage retry (30m budget, 24 cycles) ate the whole 600s
 * external timeout before ladder trip 3 could fire. Waiting out an
 * outage is right for a healthy task making progress; for a task
 * already loop-tripped or research-gate-failed it just burns the
 * clock. Troubled tasks get a short park: 2 cycles, 2 minutes total,
 * 30s max per wait — then the honest stop with checkpoint + full
 * report, ladder advanced, inside a reasonable time.
 */
export const TROUBLED_OUTAGE_BUDGET_MS = 120_000;
export const TROUBLED_OUTAGE_MAX_CYCLES = 2;
export const TROUBLED_OUTAGE_MAX_DELAY_MS = 30_000;
/**
 * Finish-stage outage bound: once a build is at verification / finish
 * (files landed, generated suite present, tests/smoke stage), waiting out
 * a 30-minute provider outage just burns the wall budget before an external
 * timeout kills the run. Detect quickly, bounded retries only, then stop with
 * an honest state and checkpoint.
 */
export const FINISH_OUTAGE_BUDGET_MS = 45_000;
export const FINISH_OUTAGE_MAX_CYCLES = 2;
export const FINISH_OUTAGE_MAX_DELAY_MS = 10_000;

/**
 * Is this turn a task worth keeping alive through a provider wipeout?
 * Evidence, not vibes: tool work already done, files changed, an open
 * plan, or a request the progress tracker classified as coding or
 * named-output research. J's uncensored tasks are often none of
 * those — "write me a story about…", "make a script that…" with no
 * artifact keyword the coding classifier recognises — and they were
 * the ones instantly stopping. So a substantive request also counts:
 * an imperative task verb up front, or a request of eight-plus words.
 * A greeting or a short question ("hi", "what is the capital of
 * France?") still ends fast exactly as before.
 */
const TASK_VERB = /^(?:please\s+|can you\s+|could you\s+|hey\s+)?(?:write|make|create|generate|build|code|fix|run|scan|check|find|give|tell|show|explain|describe|list|convert|translate|summari[sz]e|continue|finish|complete|add|remove|update|change|search|research|draw|design|plan|help)\b/i;
// Filler J actually types before the verb: "hey bro write a dark
// story", "um so like write me a story". Stripped before the verb
// test so those tasks are not read as plain chat.
const FILLER = /^(?:(?:hey|yo|um+|uh+|so|like|bro|please|ok(?:ay)?)[\s,]+)+/i;
export function outageEligibleTask({ toolResults = 0, changedSize = 0, coding = false, outputFile = null, planOpen = false, resumed = false, request = '' } = {}) {
  if (toolResults > 0 || changedSize > 0 || coding === true ||
    Boolean(outputFile) || planOpen === true || resumed === true) return true;
  const text = String(request ?? '').trim();
  if (!text) return false;
  if (TASK_VERB.test(text.replace(FILLER, ''))) return true;
  // Short substantive requests ("dark story about pirates", "do it
  // again but darker", "story about a pirate crew at sea") are tasks,
  // not chat. A question still ends fast: word count alone must not
  // turn "what is the capital of France?" into a 30-minute wait.
  const question = /\?\s*$/.test(text) ||
    /^(?:what|who|whom|whose|when|where|why|how|is|are|was|were)\b/i.test(text) ||
    /^(?:do|does|did)\s+(?:you|we|they|he|she)\b/i.test(text) ||
    /^(?:can|could|would|should)\s+(?:you|i|we)\b/i.test(text);
  if (question) return false;
  return text.split(/\s+/).filter(Boolean).length >= 4;
}

/**
 * Which instant/all-down shape a failed walk took, for narration and
 * for the outage predicate: 'parked' (zero requests sent, every route
 * quota-parked), 'ip-block' (Horde IP timeout, siblings skipped),
 * 'refused' (every route returned an unusable reply), 'outage'
 * (timeouts/network/service errors), or null when waiting cannot fix
 * it (auth, bad model, a plain error).
 */
export function outageFailureKind(err) {
  if (!err || err.name === 'AbortError' || err.aborted || err.terminal) return null;
  // Round 30: every uncensored route is capped or gated. Stop early with
  // the named reasons and remaining budget; never sit in an outage wait.
  if (err.noOutageWait === true || err.allUncensoredBlocked === true) return null;
  // A hard per-step ceiling kill is never outage-retried: re-walking
  // the same step with a fresh ceiling clock is how a step outlived
  // its ceiling live. The ceiling is the bound; the checkpoint and
  // an honest incomplete ending are the outcome.
  if (err instanceof ProviderWaitLimitError) {
    return err.ceiling === true || err.emptyRepliesOnly === true ? null : 'outage';
  }
  // A stalled route is waitable: the checkpoint is saved and the same
  // step resumes on the next available model. A stall must not end a
  // task that can continue.
  if (err?.stalled === true && err?.ceiling !== true) return 'outage';
  if (!(err instanceof FailoverError)) {
    // A plain provider error that never became a failover walk (a
    // gateway transport drop, a direct-route timeout) used to end the
    // task instantly: only FailoverError shapes were outage failures.
    // Waiting clears the same kinds here as inside a walk; auth and
    // bad-model errors still stop at once.
    if (isBadModelError(err)) return null;
    const kind = providerFailureKind(err);
    if (kind === 'IP access block') return 'ip-block';
    if (kind === 'quota/rate limit') return 'parked';
    if (kind === 'empty reply' || kind === 'invalid tool calls') return 'refused';
    if (['timeout', 'queue timeout', 'stalled', 'network', 'service error',
      'no eligible workers', 'worker status unavailable'].includes(kind)) return 'outage';
    return null;
  }
  // Empty plan, zero requests: every route was filtered out before the
  // walk (bad-model blacklist, quota park, cooldown). That read as an
  // instant "No models available" stop even though the filters expire.
  // The walk carries the soonest reopening as retryWaitMs; without one
  // there is nothing waiting can reopen, so it stays a stop.
  if (!(err.attempts?.length) && Number(err.retryWaitMs) > 0) return 'parked';
  const attempts = Array.isArray(err.attempts) ? err.attempts : [];
  const failed = attempts.filter((a) => a && !a.ok && !a.skipped);
  const kinds = failed.map((a) => providerFailureKind(a.error));
  if (failed.length && kinds.every((k) => k === 'stalled')) return 'outage';
  if (Number(err.quotaWaitMs) > 0 && !failed.length) return 'parked';
  if (failed.length && kinds.every((k) => k === 'IP access block')) return 'ip-block';
  if (!failed.length && attempts.some((a) => a?.skipped && /IP access block/.test(String(a.error ?? '')))) return 'ip-block';
  if (failed.length && kinds.every((k) => k === 'empty reply')) return 'refused';
  if (failed.length && kinds.every((k) => k === 'empty reply' || k === 'IP access block' || k === 'quota/rate limit')) {
    return kinds.includes('IP access block') ? 'ip-block' : 'refused';
  }
  // One dead leg must not poison a waitable walk. Horde rungs refusing
  // (empty replies a re-walk can land on different workers for) plus
  // one auth or bad-model attempt — a venice-guest 401, a stale Kilo
  // id — used to classify as "waiting cannot fix it" and instantly
  // stop, even though the refusing routes are exactly what waiting
  // fixes and the bad model is already session-blacklisted, so the
  // next walk differs. Only a walk where every failure is
  // auth/bad-model is truly unwaitable.
  const waitable = kinds.some((k) => k === 'empty reply' || k === 'IP access block' || k === 'quota/rate limit' || k === 'stalled');
  const deadLegsOnly = failed.every((a, i) => kinds[i] === 'auth/access' || isBadModelError(a.error) ||
    kinds[i] === 'empty reply' || kinds[i] === 'IP access block' || kinds[i] === 'quota/rate limit' || kinds[i] === 'stalled');
  if (failed.length && waitable && deadLegsOnly) {
    return kinds.includes('IP access block') ? 'ip-block' : 'refused';
  }
  if (Number(err.quotaWaitMs) > 0 || Number(err.retryWaitMs) > 0) return 'parked';
  return isRetryableFailover(err) ? 'outage' : null;
}

/**
 * Can waiting plausibly change this failure? Timeouts, queue waits,
 * congestion, network and service errors clear on their own — and so
 * do the instant shapes: quota parks expire, Horde IP timeouts lift,
 * and an all-refusing walk re-asked after a backoff lands on
 * different workers. Auth and bad-model walks do not, and a
 * wait-limit stop whose completed attempts were all empty replies
 * already burned the full provider-wait budget, so it is not stacked
 * with an outage wait on top.
 */
export function isOutageFailure(err) {
  return outageFailureKind(err) !== null;
}

/**
 * One survivor per turn. decision(err, { eligible, verifiedDone,
 * deadlineMs }) returns { retry, delayMs, cycle, maxCycles,
 * waitedMs, budgetMs, reason }. The budget clock starts at the first
 * wipeout, not at turn start: a task that worked for an hour and then
 * hits an outage still gets its full wait. A successful completion
 * resets the clock (noteSuccess), so separate short outages across a
 * long task each get room, while one continuous outage stays bounded.
 */
export function createOutageSurvivor({
  budgetMs = DEFAULT_OUTAGE_WAIT_MS, maxCycles = MAX_OUTAGE_CYCLES,
  baseDelayMs = OUTAGE_BASE_DELAY_MS, maxDelayMs = OUTAGE_MAX_DELAY_MS,
  finishBudgetMs = FINISH_OUTAGE_BUDGET_MS, finishMaxCycles = FINISH_OUTAGE_MAX_CYCLES,
  finishMaxDelayMs = FINISH_OUTAGE_MAX_DELAY_MS, now = Date.now,
} = {}) {
  const budget = Number.isFinite(Number(budgetMs)) ? Math.max(0, Number(budgetMs)) : DEFAULT_OUTAGE_WAIT_MS;
  let cycle = 0;
  let outageStartedAt = null;
  let delayMs = baseDelayMs;
  // Cumulative troubled park across the whole turn: a success
  // between outage stretches resets the healthy clock, but a
  // loop-tripped / gate-failed / impossible task must not get a
  // fresh 2-minute park every stretch and eat the external timeout
  // in slices (live 2026-12-18 impossible run, 600s).
  let troubledWaitMs = 0;
  let troubledCycles = 0;
  return {
    get cycles() { return cycle; },
    get budgetMs() { return budget; },
    noteSuccess() {
      cycle = 0;
      outageStartedAt = null;
      delayMs = baseDelayMs;
    },
    decision(err, { eligible = false, verifiedDone = false, deadlineMs = null, stepElapsedMs = null, stepCeilingMs = null, troubled = false, finishStage = false } = {}) {
      const at = now();
      if (outageStartedAt === null) outageStartedAt = at;
      const waitedMs = at - outageStartedAt;
      // Troubled = loop breaker already tripped, or the research/
      // citation gate already failed this turn. The park shrinks to
      // the bounded budget above; cycles already spent count.
      // Finish stage: bounded retries only, then honest stop.
      const effBudget = finishStage ? Math.min(budget, finishBudgetMs)
        : troubled ? Math.min(budget, TROUBLED_OUTAGE_BUDGET_MS) : budget;
      const effMaxCycles = finishStage ? Math.min(maxCycles, finishMaxCycles)
        : troubled ? Math.min(maxCycles, TROUBLED_OUTAGE_MAX_CYCLES) : maxCycles;
      const effMaxDelay = finishStage ? Math.min(maxDelayMs, finishMaxDelayMs)
        : troubled ? Math.min(maxDelayMs, TROUBLED_OUTAGE_MAX_DELAY_MS) : maxDelayMs;
      const stop = (reason) => ({
        retry: false, delayMs: 0, cycle, maxCycles: effMaxCycles, waitedMs, budgetMs: effBudget,
        reason, troubled: Boolean(troubled), finishStage: Boolean(finishStage),
      });
      const boundStop = (generic) => stop(finishStage
        ? 'finish-stage outage budget spent: bounded retries only, stopping honestly'
        : troubled
          ? 'bounded park spent: task already loop-tripped or gate-failed, stopping honestly instead of waiting out the outage'
          : generic);
      if (budget <= 0) return stop('outage wait disabled');
      if (!eligible) return stop('not a task turn');
      if (verifiedDone) return stop('work already verified');
      if (!isOutageFailure(err)) return stop('failure waiting cannot fix');
      // Hard per-step ceiling across outage cycles: each re-walk gets
      // a fresh provider-wait/ceiling clock inside completeFor, so
      // without this the same step could wait cycle after cycle past
      // its ceiling. Elapsed step time + the wait itself must fit.
      if (Number(stepCeilingMs) > 0 && Number(stepElapsedMs) >= Number(stepCeilingMs)) {
        return stop('hard per-step ceiling reached');
      }
      if (troubled && (troubledCycles >= TROUBLED_OUTAGE_MAX_CYCLES || troubledWaitMs >= TROUBLED_OUTAGE_BUDGET_MS)) {
        return boundStop('outage budget spent');
      }
      if (finishStage && (cycle >= effMaxCycles || waitedMs >= effBudget)) {
        return boundStop('outage budget spent');
      }
      if (cycle >= effMaxCycles) return boundStop('outage cycle cap reached');
      if (waitedMs >= effBudget) return boundStop('outage budget spent');
      // A park the walk already measured informs the wait but never
      // stretches one silent stretch past the cap: the soonest known
      // reopening (quota park or IP-block expiry) is honoured up to
      // maxDelayMs, then the chain is walked again anyway. Routes
      // the park does not cover may have come back, Horde workers
      // rotate, and a zero-request re-walk into a still-parked route
      // burns no cycle (below) — the old uncapped park wait sat
      // silent for 12m42s without trying anything (2026-12-17).
      const knownWaits = [Number(err?.quotaWaitMs), Number(err?.retryWaitMs)]
        .filter((w) => Number.isFinite(w) && w > 0);
      const knownWait = knownWaits.length ? Math.min(...knownWaits) : 0;
      const ceilingRoom = Number(stepCeilingMs) > 0 && Number(stepElapsedMs) >= 0
        ? Math.max(0, Number(stepCeilingMs) - Number(stepElapsedMs)) : Infinity;
      const wait = Math.min(
        Math.max(Math.min(delayMs, effMaxDelay), Math.min(knownWait, effMaxDelay)),
        effMaxDelay,
        effBudget - waitedMs,
        troubled ? TROUBLED_OUTAGE_BUDGET_MS - troubledWaitMs : Infinity,
        ceilingRoom,
      );
      if (deadlineMs !== null && at + wait >= deadlineMs) return stop('turn deadline first');
      if (!(err?.zeroRequests || err?.attemptsSent === 0)) cycle += 1;
      if (troubled) { troubledCycles += 1; troubledWaitMs += wait; }
      delayMs = Math.min(delayMs * 2, effMaxDelay);
      return {
        retry: true, delayMs: wait, cycle, maxCycles: effMaxCycles, waitedMs, budgetMs: effBudget,
        troubled: Boolean(troubled), finishStage: Boolean(finishStage),
        reason: finishStage ? 'provider outage (finish stage, bounded retries)' : 'provider outage',
        kind: outageFailureKind(err),
        knownWaitMs: knownWait, waitCapped: knownWait > wait,
      };
    },
  };
}
