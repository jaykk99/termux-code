/**
 * Parallel read-only tool calls.
 *
 * A model can ask for several tools in one reply. Running independent reads
 * one after another made a "read these five files" step take five round
 * trips of latency. Reads have no side effects and need no approval, so a
 * batch of them can run together and be returned together; writes, shell
 * commands and anything with an approval gate stay sequential, where their
 * ordering and confirmation still mean something.
 *
 * The loop uses this only when the whole batch is safe and no PreToolUse
 * hooks are configured (a hook may block a read, so it needs its own turn).
 */
export const PARALLEL_READ_TOOLS = new Set([
  'read_file',
  'read_files',
  'list_dir',
  'grep',
  'glob',
  'file_info',
  'read_range',
  'project_map',
]);

/** True when every call in this reply is an independent, side-effect-free read. */
export function parallelReadCalls(calls) {
  return Array.isArray(calls) && calls.length > 1 &&
    calls.every((c) => c && PARALLEL_READ_TOOLS.has(c.name));
}

/**
 * Run the calls together and return results in the same order as the calls.
 * The Map is keyed by the call object, so the loop can consume the result
 * for the exact call it is printing without matching on name or arguments.
 */
export async function runReadsTogether(calls, runOne) {
  const results = await Promise.all(
    // One failed read must not reject the whole batch: the loop turns each
    // result into that call's tool message, exactly like the sequential path.
    calls.map((call) => Promise.resolve().then(() => runOne(call))
      .catch((err) => `Error: ${err?.message || err}`))
  );
  return new Map(calls.map((call, i) => [call, results[i]]));
}
