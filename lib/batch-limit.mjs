/**
 * Tool-call batch limits (owner fix list 2026-12-19).
 *
 * Calls in a batch already run sequentially in the turn loop, so a
 * normal multi-file batch (write 3 modules + tests) must run whole:
 * holding all but one forced a model re-ask per file and dead-ended
 * tasks (J 2026-12-23 BATCH_LIMIT report; bench t2 27 held calls).
 * Only absurd batches (55 scripts in one reply, seen live) are split:
 * the first slice runs now, the rest are QUEUED by the turn loop and
 * run automatically as the next steps, in order, no re-ask.
 */
export const MUTATING_TOOL_NAMES = new Set([
  'write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch',
  'move_file', 'delete_file', 'checkpoint', 'bash', 'process', 'money', 'browser', 'phone',
]);
export const MAX_MUTATING_PER_BATCH = 8;
export const MAX_SHELL_PER_BATCH = 4;
export const MAX_CALLS_PER_BATCH = 16;

export function isShellTool(name, args = {}) {
  if (name === 'bash') return true;
  return name === 'process' && String(args?.action || '').toLowerCase() === 'start';
}

/**
 * Hold over-limit calls in `heldResults` (Map call -> reason). Mutates the
 * map and returns the reason list. Calls already held (invalid args etc.)
 * count toward nothing and keep their existing reason.
 */
export function applyBatchLimits(calls = [], heldResults = new Map()) {
  let mutating = 0;
  let shell = 0;
  let total = 0;
  const blocked = [];
  for (const call of calls) {
    if (!call || heldResults.has(call)) continue;
    const mut = MUTATING_TOOL_NAMES.has(call.name);
    const sh = isShellTool(call.name, call.args);
    total += 1;
    if ((mut && mutating >= MAX_MUTATING_PER_BATCH) ||
        (sh && shell >= MAX_SHELL_PER_BATCH) ||
        total > MAX_CALLS_PER_BATCH) {
      const reason = 'Queued: this batch was split for safety and this call runs automatically ' +
        'in order as the next step. Do not resend it.';
      heldResults.set(call, reason);
      blocked.push({ name: call.name, reason, call });
      continue;
    }
    if (mut) mutating += 1;
    if (sh) shell += 1;
  }
  return blocked;
}
