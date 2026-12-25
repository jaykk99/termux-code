import { isSyntaxOnlyCommand } from './verify.mjs';

// Render only observed runtime state, never model-authored claims or tool output.
const reasons = Object.freeze({
  awaiting_design_input: ['awaiting_input', 'Waiting for a design answer'],
  awaiting_brand_brief: ['awaiting_input', 'Waiting for design brief answers'],
  provider_error: ['interrupted', 'Model provider failed'],
  provider_wait_limit: ['interrupted', 'Provider wait limit reached'],
  cancelled: ['interrupted', 'Turn cancelled'],
  tool_protocol_error: ['interrupted', 'Model returned invalid tool calls'],
  step_budget: ['interrupted', 'Step budget reached'],
  budget: ['interrupted', 'Time budget reached'],
  repeated_failures: ['interrupted', 'Tool calls kept failing'],
  repeated_tool_call: ['interrupted', 'Tool calls kept repeating'],
  empty_answer: ['interrupted', 'Model returned no answer'],
  verification_failed: ['blocked', 'Project checks failed'],
  simulation_unresolved: ['blocked', 'Simulation markers remain in changed files'],
  real_transaction_not_run: ['blocked', 'Real transaction test was not run'],
  real_transaction_failed: ['blocked', 'Real transaction test failed'],
  research_unresolved: ['blocked', 'Integration code was guessed, not researched'],
  output_file_uncited: ['blocked', 'Saved report does not cite its fetched sources'],
  answer_uncited: ['blocked', 'Current-facts answer cites no fetched source'],
  research_without_writing: ['blocked', 'Research gathered without writing the deliverable'],
  verification_runner_error: ['blocked', 'Project check could not run to completion'],
  verification_timeout: ['blocked', 'Project checks timed out'],
  local_check_failed: ['blocked', 'Local project check failed'],
  local_check_stale: ['unverified', 'Check pending after later edits'],
  task_blocked: ['blocked', 'Task blocked'],
  no_implementation_evidence: ['blocked', 'No implementation observed'],
  no_change_evidence: ['blocked', 'No successful edit observed'],
  verification_declined: ['unverified', 'Verification was declined'],
  resume_unverified: ['unverified', 'Resumed work still needs its check'],
  unverified_changes: ['unverified', 'Edits still need a check'],
  verified_answer: ['unverified', 'Check result was not recorded'],
  spec_drift_unresolved: ['blocked', 'Spec gaps remain in the deliverables'],
  finish_check_failed: ['blocked', 'Finish check failed: a named deliverable is missing or invalid'],
  output_file_unwritten: ['blocked', 'The named output file was never saved'],
  todos_open: ['blocked', 'Todo items are still open'],
  steps_without_writing: ['blocked', 'Steps ran without writing the deliverable'],
  internal_error: ['interrupted', 'Internal error stopped the turn'],
  open_errors: ['blocked', 'Open errors remain from this run'],
  model_answer: ['answered', 'Model answered'],
});

/** Evidence that can pair with a verified_answer ending (audit448):
 *  a recorded passed check (grounding alone is not an artifact
 *  check), a deterministic lane id/evidence, or a passed finish
 *  check. verified_answer + a verification string alone is partial. */
export function verifiedAnswerEvidence(metrics = {}) {
  const checks = Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [];
  const recorded = checks.find((check) => check?.status === 'passed'
    && !/^grounding check\b/i.test(String(check?.command || ''))
    && !isSyntaxOnlyCommand(String(check?.command || '')));
  if (recorded) return String(recorded.command || 'recorded passed check');
  for (const candidate of [metrics.deterministicLane, metrics.laneEvidence]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (candidate && typeof candidate === 'object' && candidate.ok !== false) {
      const id = candidate.id || candidate.name || candidate.command;
      if (typeof id === 'string' && id.trim()) return id.trim();
    }
  }
  if (metrics.finishCheck?.ok === true) return 'deterministic finish check';
  return null;
}

export function turnOutcome(metrics = {}) {
  const reason = metrics.stopReason ?? 'incomplete';
  const [status, label] = reason === 'verified_answer' && metrics.verification === 'passed'
    && verifiedAnswerEvidence(metrics)
    ? ['verified', 'Project checks passed']
    : reason === 'verification_declined' && metrics.verificationApproval === 'unavailable_in_one_shot'
      ? ['unverified', 'Verification needs interactive approval']
      : Object.hasOwn(reasons, reason)
        ? reasons[reason]
        : ['interrupted', 'Turn stopped before finishing'];
  return { status, label, reason, toolResults: metrics.toolResults ?? 0 };
}

export function outcomeLine(outcome) {
  if (outcome.status === 'answered') return '';
  const count = outcome.toolResults;
  return `  [result] ${outcome.label} · ${count} tool result${count === 1 ? '' : 's'} recorded`;
}
