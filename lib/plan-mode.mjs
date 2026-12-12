// Plan mode: research and plan first, change nothing until the user approves.
//
//   /plan        turn it on. The agent may read, search and think, but every
//                tool that writes, runs a command or reaches an outside
//                service is refused with a reason it can act on.
//   /plan go     turn it off and tell the agent the plan is approved.
//   /plan off    turn it off without approving anything.
//
// This is enforced here, in the tool gate, not by asking the model nicely: a
// model that ignores the instruction still cannot touch the project. The
// allow-list is deliberately short and names only tools that cannot change
// anything. A tool that is not on it (including every MCP and Composio tool,
// whose effects we cannot see) is refused, so a new tool is blocked by
// default rather than silently allowed.

/** Tools that only read. Anything else is refused while plan mode is on. */
export const PLAN_READ_ONLY = new Set([
  'list_dir',
  'project_map',
  'read_files',
  'read_file',
  'read_range',
  'file_info',
  'read_image',
  'outline',
  'repo_map',
  'grep',
  'glob',
  'diff_files',
  'json_query',
  'web_search',
  'fetch_url',
  'todo', // the agent's own checklist; touches no project file
  'todo_write',
  'ports',
  'sysinfo',
]);

/** Null when the call may run, else the reason to hand back to the model. */
export function planModeBlock(name) {
  if (PLAN_READ_ONLY.has(name)) return null;
  return (
    `Plan mode is on, so ${name} was not run. Nothing may change yet. ` +
    'Finish the plan using read-only tools, then present it and stop. The user runs /plan go to approve it.'
  );
}

/** Appended to the user's request while plan mode is on. */
export const PLAN_NOTE =
  '\n\n[Plan mode] Do not change anything yet: no edits, no shell commands, no installs. ' +
  'Explore with read-only tools, then reply with a numbered plan: what you will build, the files you will create or change, ' +
  'the commands you will run, and how you will verify it works. Keep it short and concrete, then stop and wait for approval.';

/** Sent as the user's next message when /plan go approves the plan. */
export const PLAN_APPROVED =
  'The plan is approved. Implement it now, step by step, and run the project check or tests to confirm it works. ' +
  'If something in the plan turns out wrong, say what and adjust rather than stopping.';

/** Parse the argument of /plan. Returns 'on' | 'off' | 'go' | 'status', or null if unrecognised. */
export function parsePlanArg(arg) {
  const a = String(arg ?? '').trim().toLowerCase();
  if (a === '' || a === 'on') return 'on';
  if (a === 'off') return 'off';
  if (a === 'go' || a === 'approve' || a === 'approved') return 'go';
  if (a === 'status') return 'status';
  return null;
}
