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
 */
import { isRetryableFailover } from './failover.mjs';
import { ProviderWaitLimitError } from './timeouts.mjs';

export const DEFAULT_OUTAGE_WAIT_MS = 30 * 60_000;
export const MAX_OUTAGE_CYCLES = 12;
export const OUTAGE_BASE_DELAY_MS = 30_000;
export const OUTAGE_MAX_DELAY_MS = 300_000;

/**
 * Is this turn a task worth keeping alive through a provider wipeout?
 * Evidence, not vibes: tool work already done, files changed, an open
 * plan, or a request the progress tracker classified as coding or
 * named-output research. A plain question with none of that ends fast
 * exactly as before.
 */
export function outageEligibleTask({ toolResults = 0, changedSize = 0, coding = false, outputFile = null, planOpen = false, resumed = false } = {}) {
  return toolResults > 0 || changedSize > 0 || coding === true ||
    Boolean(outputFile) || planOpen === true || resumed === true;
}

/**
 * Can waiting plausibly change this failure? Timeouts, queue waits,
 * congestion, network and service errors clear on their own. Auth,
 * bad-model, empty-reply-only and IP-block walks do not (the same
 * predicate the chain re-walk uses), and a wait-limit stop whose
 * completed attempts were all empty replies is not an outage either.
 */
export function isOutageFailure(err) {
  if (!err || err.name === 'AbortError' || err.aborted) return false;
  if (err instanceof ProviderWaitLimitError) return err.emptyRepliesOnly !== true;
  return isRetryableFailover(err);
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
export function createOutageSurvivor({ budgetMs = DEFAULT_OUTAGE_WAIT_MS, maxCycles = MAX_OUTAGE_CYCLES, baseDelayMs = OUTAGE_BASE_DELAY_MS, maxDelayMs = OUTAGE_MAX_DELAY_MS, now = Date.now } = {}) {
  const budget = Number.isFinite(Number(budgetMs)) ? Math.max(0, Number(budgetMs)) : DEFAULT_OUTAGE_WAIT_MS;
  let cycle = 0;
  let outageStartedAt = null;
  let delayMs = baseDelayMs;
  return {
    get cycles() { return cycle; },
    get budgetMs() { return budget; },
    noteSuccess() {
      cycle = 0;
      outageStartedAt = null;
      delayMs = baseDelayMs;
    },
    decision(err, { eligible = false, verifiedDone = false, deadlineMs = null } = {}) {
      const at = now();
      if (outageStartedAt === null) outageStartedAt = at;
      const waitedMs = at - outageStartedAt;
      const stop = (reason) => ({ retry: false, delayMs: 0, cycle, maxCycles, waitedMs, budgetMs: budget, reason });
      if (budget <= 0) return stop('outage wait disabled');
      if (!eligible) return stop('not a task turn');
      if (verifiedDone) return stop('work already verified');
      if (!isOutageFailure(err)) return stop('failure waiting cannot fix');
      if (cycle >= maxCycles) return stop('outage cycle cap reached');
      if (waitedMs >= budget) return stop('outage budget spent');
      // Honour a quota park the walk already measured, within the cap:
      // re-walking into a known park just burns attempts.
      const quotaWait = Number(err?.quotaWaitMs);
      const wait = Math.min(
        Math.max(delayMs, Number.isFinite(quotaWait) && quotaWait > 0 ? quotaWait : 0),
        maxDelayMs,
        budget - waitedMs,
      );
      if (deadlineMs !== null && at + wait >= deadlineMs) return stop('turn deadline first');
      cycle += 1;
      delayMs = Math.min(delayMs * 2, maxDelayMs);
      return { retry: true, delayMs: wait, cycle, maxCycles, waitedMs, budgetMs: budget, reason: 'provider outage' };
    },
  };
}
