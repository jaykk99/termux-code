/**
 * Natural stop (Dec 13, owner's order): done and verified means conclude
 * cleanly and stop; truly blocked means stop with the blocker named.
 * No looping nudges forever, no grinding past done, no awkward paused
 * ending when the task actually finished.
 *
 * Each finish gate (verify, no-simulation, research-first, todo,
 * artifact, citation) is bounded on its own, but stacked they could
 * chain into ~17 extra provider calls on one finish. The helpers here
 * bound the whole stop path together:
 *
 * - one shared finish-nudge budget across every gate;
 * - a post-verification non-progress streak that counts any step that
 *   changes nothing after a check passed (re-running the passing
 *   check or ticking todos used to reset the old read-only streak);
 * - an honest verified conclusion when a grind stop (step budget,
 *   repeated failures, repeated call, wall-clock budget) lands after
 *   the work already verified, the sibling of the Dec 12 provider-
 *   death fix;
 * - a research hard cap behind the mid-loop research note, so
 *   gathering sources forever concludes instead of grinding;
 * - a repeated-identical-failing-check detector for the interleaved
 *   case the identical-call loop detector cannot see.
 *
 * Nothing here weakens a gate: budgets conclude incomplete with the
 * gate's own stop reason, and a verified conclusion requires a
 * passing check after the last edit with no open todo parts.
 */

/** Safety cap across all finish gates in one turn. Each gate has its own
 *  repair allowance (MAX_GATE_NUDGES) so one noisy gate cannot starve the
 *  others; the total still stops a model that cycles every gate. */
export const MAX_FINISH_NUDGES = 24;
/** Repair nudges one gate may spend in a turn. */
export const MAX_GATE_NUDGES = 2;
/** Total reserved claims for correctness/spec gates. */
export const MAX_SPEC_NUDGES = 4;
export function createFinishNudgeBudget(max = MAX_FINISH_NUDGES, perGate = MAX_GATE_NUDGES) {
  let used = 0;
  let specUsed = 0;
  const gates = new Map();
  const specGates = new Map();
  const takeFrom = (map, gate, cap) => {
    const key = String(gate || 'general');
    const spent = map.get(key) || 0;
    if (spent >= cap) return false;
    map.set(key, spent + 1);
    return true;
  };
  return {
    claim(gate = 'general') {
      const key = String(gate || 'general');
      if ((gates.get(key) || 0) >= perGate) return false;
      if (used >= max) return false;
      gates.set(key, (gates.get(key) || 0) + 1);
      used += 1;
      return true;
    },
    claimSpec(gate = 'spec') {
      const key = String(gate || 'spec');
      if ((specGates.get(key) || 0) >= perGate) return false;
      if (used < max) {
        specGates.set(key, (specGates.get(key) || 0) + 1);
        used += 1;
        return true;
      }
      if (specUsed >= MAX_SPEC_NUDGES) return false;
      specGates.set(key, (specGates.get(key) || 0) + 1);
      specUsed += 1;
      return true;
    },
    // Peek without spending: a spec gate that cannot nudge must stop
    // incomplete, not fall through to success (ca rerun-m).
    canClaimSpec(gate = 'spec') {
      const key = String(gate || 'spec');
      if ((specGates.get(key) || 0) >= perGate) return false;
      return used < max || specUsed < MAX_SPEC_NUDGES;
    },
    usedFor(gate = 'general') { return gates.get(String(gate || 'general')) || 0; },
    get used() { return used; },
    get specUsed() { return specUsed; },
    get max() { return max; },
    get perGate() { return perGate; },
  };
}

/** Steps with no file change after a check passed: nudge, then finish.
 *  Tightened Dec 16: each step costs 20-50s of Horde queue, and ca
 *  spent dozens of steps re-reading after tests already passed. */
export const POST_CHECK_NUDGE_AT = 2;
export const POST_CHECK_FINISH_AT = 3;
/** With todo parts still open the run may not claim verified done, so
 *  it escalates once and then stops incomplete (resumable) instead. */
export const POST_CHECK_ESCALATE_AT = 4;
export const POST_CHECK_STOP_AT = 6;

/** Research turns with zero writes on a coding task: note at 6 (the
 *  existing mid-loop cap), escalate at 10, conclude at 16. Output-file
 *  report tasks are exempt: gathering many sources before one write
 *  is their legitimate shape, and the artifact/citation gates own
 *  their finish. */
export const RESEARCH_ESCALATE_TURNS = 10;
export const RESEARCH_HARD_CAP_TURNS = 16;

/** Identical failing check, no edit between runs: nudge, then stop. */
export const REPEATED_FAILURE_NUDGE_AT = 3;
export const REPEATED_FAILURE_STOP_AT = 5;

/**
 * The work is verified done: a check passed after the last edit, files
 * actually changed, and nothing latched blocked. Open todo parts are
 * the caller's check, because a passing check proves the part that
 * was checked, not every part of a complex task. The same goes for a
 * named output file that was never written, an open plan, and project
 * checks still pending after a failure: a passing check on one part
 * does not finish the rest. Live shape 2026-12-16: "add the command
 * and save the summary as report.md", the check passed, the step
 * budget died, and the shortcut endings claimed Done with report.md
 * never written and the checkpoint cleared as concluded.
 */
export function verifiedDone({
  observedCheck, verification, changedSize, blocked,
  outputFile = null, outputWritten = false, outputReadback = false,
  planOpen = false, pendingChecks = 0,
} = {}) {
  return Boolean(observedCheck === 'passed' || verification === 'passed' ||
    (outputFile && outputWritten && outputReadback)) &&
    changedSize > 0 && !blocked &&
    !(outputFile && !outputWritten) && !planOpen && !(pendingChecks > 0);
}

/**
 * What a post-verification non-progress streak should do now.
 * Returns 'nudge', 'escalate', 'finish', 'stop', or null.
 */
export function postCheckDecision({ streak = 0, nudged = false, escalated = false, todosOpen = false } = {}) {
  if (streak >= POST_CHECK_NUDGE_AT && !nudged) return 'nudge';
  if (!todosOpen && streak >= POST_CHECK_FINISH_AT) return 'finish';
  if (todosOpen && streak >= POST_CHECK_STOP_AT) return 'stop';
  if (todosOpen && streak >= POST_CHECK_ESCALATE_AT && !escalated) return 'escalate';
  return null;
}

/** Research gathered far past the cap with nothing written. */
export function researchHardCapReached({ researchTurns = 0, researchWrites = 0, coding = false, recon = false, outputFile = null } = {}) {
  return Boolean(coding) && !recon && !outputFile &&
    researchWrites === 0 && researchTurns >= RESEARCH_HARD_CAP_TURNS;
}

/**
 * Research deliverable (document output, citations required) research
 * cap. Live 2026-12-17: the model wrote a wrong research.md early, so
 * the no-write hard cap above never fired, then kept searching and
 * refetching the same pages (15+ research calls, 25 minutes) without
 * ever claiming finish, so the research gate never judged accuracy.
 * A research deliverable gets a bounded number of search/fetch calls
 * per turn whether or not it has written; at the cap the gate judges
 * the file as-is: verified, or honest incomplete. Ten calls is
 * generous for a cited document (search, fetch a few sources, repair
 * refetch) and far below thrash territory.
 */
export const RESEARCH_DELIVERABLE_CAP_TURNS = 10;

export function researchDeliverableCapReached({ researchTurns = 0, researchDeliverable = false, researchVerified = false } = {}) {
  return Boolean(researchDeliverable) && !researchVerified &&
    researchTurns >= RESEARCH_DELIVERABLE_CAP_TURNS;
}

/**
 * Signature of a failing check run: the command plus the output head
 * with numbers normalized, so timings and counts do not disguise the
 * same failure as a new one. Different failures stay different.
 */
export function failureSignature(command, output) {
  const body = String(output ?? '')
    .replace(/^exit \d+\r?\n?/, '')
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
  return `${String(command ?? '').trim()}\n${body}`;
}

/**
 * Next repeat count for a failing check. A write between runs resets
 * the streak: re-running a check after an edit is debugging, not
 * grinding. Returns { count, signature }.
 */
export function nextFailureRepeat(previous, signature, wroteSince) {
  if (wroteSince || !previous || previous.signature !== signature) {
    return { count: 1, signature };
  }
  return { count: previous.count + 1, signature };
}

/** What a repeated identical failure should do now. */
export function repeatedFailureDecision({ count = 0, nudged = false } = {}) {
  if (count >= REPEATED_FAILURE_STOP_AT) return 'stop';
  if (count >= REPEATED_FAILURE_NUDGE_AT && !nudged) return 'nudge';
  return null;
}

/** Tool steps since the last file write on a coding task: nudge at 8,
 *  escalate the route at 12, conclude incomplete at 20. Tightened
 *  2026-12-18 (was 12/18/26): at 20-50s per Horde step, 12 silent
 *  steps is 4-10 minutes of exploring before the first nudge, which
 *  is exactly the "bigger tasks take very long" complaint. The identical-
 *  call loop detector only sees the same call repeated, and the
 *  research cap only counts web calls, so varied exploration (reads,
 *  greps, shell scans, todo ticks) could burn the whole step budget
 *  without writing anything — live 2026-12-15 the uncensored task ran
 *  34 steps, drifted off-spec and never landed the deliverable. A
 *  write resets the streak, so explore-edit-explore work is untouched;
 *  output-file report tasks are exempt for the same reason as the
 *  research cap (gather first, write once is their legitimate shape). */
export const NO_WRITE_NUDGE_AT = 8;
export const NO_WRITE_ESCALATE_AT = 12;
export const NO_WRITE_STOP_AT = 20;

/**
 * What a steps-since-last-write streak should do now.
 * Returns 'nudge', 'escalate', 'stop', or null.
 */
export function noWriteDecision({ streak = 0, nudged = false, escalated = false, coding = false, recon = false, outputFile = null, blocked = false } = {}) {
  if (!coding || recon || outputFile || blocked) return null;
  if (streak >= NO_WRITE_STOP_AT) return 'stop';
  if (streak >= NO_WRITE_ESCALATE_AT && !escalated) return 'escalate';
  if (streak >= NO_WRITE_NUDGE_AT && !nudged) return 'nudge';
  return null;
}

/** The nudge handed back when exploration has replaced writing. Names
 *  the streak and the deliverable so the model re-anchors on the task
 *  instead of the last thing it read. */
export function noWriteNote({ streak = 0, escalated = false, outputFile = null, changedSize = 0 } = {}) {
  const target = outputFile ? ` Write ${outputFile} now.` : '';
  const state = changedSize > 0
    ? 'You changed files earlier, but nothing since.'
    : 'Nothing has been written yet.';
  return escalated
    ? `[No-write streak] ${streak} steps since the last file write. ${state} Stop exploring: make the smallest concrete edit that moves the original request forward, then run its check.${target} If you are truly blocked, say exactly what blocks you in one line and stop. More steps without a write end the turn incomplete.`
    : `[No-write streak] ${streak} steps since the last file write. ${state} You have enough context: stop reading and searching, make the edit now with write_file or edit_file, then run the check.${target}`;
}
