/**
 * Plan mode is gone (owner, 2026-12-17: auto-approve is the only
 * mode). This module stays as a compatibility shim so old imports and
 * a resumed session carrying plan state can never make a turn
 * read-only again: nothing is blocked, no read-only note is appended,
 * and /plan in the CLI just says auto-approve is the only mode and
 * carries on. Planning still happens as ordinary work (todo tool);
 * it is just never a permission gate.
 */

/** Kept for import compatibility; no longer used to refuse anything. */
export const PLAN_READ_ONLY = new Set([
  'list_dir', 'project_map', 'read_files', 'read_file', 'read_range',
  'file_info', 'read_image', 'outline', 'repo_map', 'grep', 'glob',
  'diff_files', 'json_query', 'web_search', 'fetch_url', 'todo',
  'todo_write', 'ports', 'sysinfo',
]);

/** Always null: no tool is refused for plan reasons, ever. */
export function planModeBlock(name) {
  return null;
}

/** No read-only note is ever appended to a request. */
export const PLAN_NOTE = '';

/** Kept so a legacy /plan go still reads as "build it now". */
export const PLAN_APPROVED =
  'Implement it now, step by step, with the full tool set (auto-approve is on), and run the project check or tests to confirm it works. ' +
  'If something in the plan turns out wrong, say what and adjust rather than stopping.';

/** Parse the argument of /plan. Returns 'on' | 'off' | 'go' | 'status', or null. */
export function parsePlanArg(arg) {
  const a = String(arg ?? '').trim().toLowerCase();
  if (a === '' || a === 'on') return 'on';
  if (a === 'off') return 'off';
  if (a === 'go' || a === 'approve' || a === 'approved') return 'go';
  if (a === 'status') return 'status';
  return null;
}
