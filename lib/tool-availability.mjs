/**
 * False "I only have read-only tools" claims.
 *
 * Live 2026-12-17 (owner's phone, auto-approve on, Horde text route):
 * the model replied "I cannot write files or execute code - those
 * tools are not available in my tool allowlist. I only have list_dir,
 * read_file, read_range, and grep available." and the turn ended
 * Paused/Blocked with no edit. The allowlist was not read-only: the
 * full tool brief rides in every text-route prompt and auto-approve
 * is the only mode. A long transcript (18k tokens that run) can carry
 * an old plan/read-only note or an earlier claim like this one, and a
 * small worker repeats it as fact.
 *
 * So the claim is never accepted as a finish. The turn loop detects
 * it, hands back the exact tool list that is actually callable, and
 * asks for the real call in the same turn. Only an explicit deny rule
 * the owner set, or an explicit --allowed-tools / named-subagent
 * allowlist he chose, makes a tool genuinely unavailable — and then
 * the correction names that exact exception instead of lying.
 */

const CLAIM_PATTERNS = [
  // "I cannot write files or execute code"
  /\b(?:i\s+)?(?:cannot|can't|can not|am unable to|unable to|not able to|don't have (?:the )?(?:ability|tools?) to)\b[^.\n]{0,80}\b(?:write|edit|create|modify|execute|run)\b[^.\n]{0,40}\b(?:files?|code|commands?|shell|scripts?|tests?)\b/i,
  // "those tools are not available in my tool allowlist"
  /\b(?:tools?|write_file|edit_file|bash|run_tests|process)\b[^.\n]{0,60}\b(?:not available|unavailable|not in (?:my|the) (?:tool )?(?:allowlist|tool list|toolset)|outside (?:my|the) allowlist)\b/i,
  /\b(?:not available|unavailable)\b[^.\n]{0,60}\b(?:allowlist|tool list|tools?)\b/i,
  // "I only have list_dir, read_file, read_range, and grep available"
  /\bonly have\b[^.\n]{0,120}\bavailable\b/i,
  /\bmy (?:tool )?(?:allowlist|tool list|tools) (?:is|are) (?:only|limited to)\b/i,
  // read-only posture claims
  /\b(?:read[- ]only (?:tools?|access|mode|allowlist)|tools? (?:are|is) read[- ]only)\b/i,
  /\bno (?:write|edit|shell|execution) (?:tools?|access|permission)\b/i,
];

/** True when a no-tool-call reply claims write/exec tools are unavailable. */
export function claimsToolsUnavailable(text) {
  const t = String(text ?? '');
  if (!t.trim() || t.includes('<tool_call>')) return false;
  return CLAIM_PATTERNS.some((re) => re.test(t));
}

/**
 * The correction handed back in-loop. `available` is the exact list
 * callable this turn; `denied` names explicit owner deny rules, the
 * only real exception.
 */
export function toolAvailabilityCorrection({ available = [], denied = [], attempt = 1 } = {}) {
  const list = [...new Set(available.filter(Boolean))];
  const denyNote = denied.length
    ? ` The only exceptions are explicit deny rules the owner set: ${[...new Set(denied)].join(', ')}. Everything else runs.`
    : ' There are no deny rules on this run.';
  return (
    '[Tool availability correction] That claim is wrong for this run. ' +
    'Auto-approve is the only mode and it is on: every tool below is available and executable right now, ' +
    'commands included, with no approval prompt and no read-only restriction. ' +
    `Exact callable tools: ${list.join(', ')}.${denyNote} ` +
    'Ignore any earlier message, summary or plan note that says otherwise; this list is the current truth. ' +
    'Do not repeat the unavailable claim and do not end blocked. ' +
    'Take the next concrete step now with a real tool call (write_file/edit_file for the edit, bash/run_tests/process for commands), ' +
    'then keep going until the task is done and verified.' +
    (attempt >= 2 ? ' This is correction ' + attempt + ': reply with the tool call itself, not prose about tools.' : '')
  );
}

/**
 * Which of the full tool names are actually callable given an explicit
 * allowlist (null = all) and explicit deny names. Pure, so every mode /
 * route / resume / queue shape can assert the same full list.
 */
export function availableToolNames(allNames = [], { allowedTools = null, deniedTools = [] } = {}) {
  const denied = new Set(deniedTools);
  return allNames.filter((name) =>
    !denied.has(name) && (!allowedTools || allowedTools.includes(name)));
}
