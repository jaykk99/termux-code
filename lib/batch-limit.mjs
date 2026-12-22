/**
 * Tool-call batch limits (owner fix list 2026-12-19).
 *
 * One file or script at a time: a model reply may propose many writes or
 * dozens of shell scripts in one shot (seen live: 55 shell scripts in one
 * batch on Horde), which produces stubs and loop trips because each call
 * gets a tiny reply. Only the first mutating call and first shell/process
 * call run; the rest are held with a plain explanation and can be sent
 * one per following step.
 */
export const MUTATING_TOOL_NAMES = new Set([
  'write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch',
  'move_file', 'delete_file', 'checkpoint',
]);
export const MAX_MUTATING_PER_BATCH = 1;
export const MAX_SHELL_PER_BATCH = 1;
export const MAX_CALLS_PER_BATCH = 8;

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
      const reason = 'BATCH_LIMIT: one file or script at a time — this call did not run. ' +
        'Read the result of the call that ran, then send this as the next single call.';
      heldResults.set(call, reason);
      blocked.push({ name: call.name, reason });
      continue;
    }
    if (mut) mutating += 1;
    if (sh) shell += 1;
  }
  return blocked;
}
