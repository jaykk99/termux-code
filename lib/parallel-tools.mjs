import { explainError } from './errors.mjs';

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
  'read_image',
  'project_map',
  'outline',
  'json_query',
  'diff_files',
  'web_search',
  'fetch_url',
  'run_tests',
  'ports',
  'sysinfo',
]);

/** True when every call in this reply is an independent, side-effect-free read. */
export function parallelReadCalls(calls) {
  return Array.isArray(calls) && calls.length > 1 &&
    calls.every((c) => c && PARALLEL_READ_TOOLS.has(c.name));
}

/**
 * The subset of a read batch that may run ahead of the sequential loop.
 *
 * Prefetching runs a tool before the loop reaches it, so a call may only
 * prefetch when every gate the loop would apply is already known to pass:
 * permission allow (not ask, not deny), no excluded path, no blocked
 * command, no plan-mode block, no malformed-args error. The caller passes
 * that verdict as `gateClear(call)`. A call that is not clear stays
 * sequential, where its gate runs before the tool does; it must never be
 * executed first and judged afterwards. Fewer than two clear calls is not
 * worth prefetching, so the whole batch stays sequential then.
 */
export function selectPrefetchCalls(calls, gateClear) {
  if (!parallelReadCalls(calls) || typeof gateClear !== 'function') return [];
  const clear = calls.filter((call) => {
    try { return gateClear(call) === true; } catch { return false; }
  });
  return clear.length > 1 ? clear : [];
}

/**
 * Read calls to prefetch from a mixed reply (reads plus writes/shell calls).
 * Only side-effect-free calls whose gate is already clear are returned; the
 * other calls stay in the sequential loop in their original order. One clear
 * read in a mixed batch is still worth starting ahead of a write.
 */
export function selectMixedPrefetchCalls(calls, gateClear) {
  if (!Array.isArray(calls) || calls.length < 2 || typeof gateClear !== 'function') return [];
  const clear = calls.filter((call) => {
    // run_tests observes the workspace and must stay in order behind any
    // write/shell call in the same reply; only pure reads prefetch ahead.
    if (!call || !PARALLEL_READ_TOOLS.has(call.name) || call.name === 'run_tests') return false;
    try { return gateClear(call) === true; } catch { return false; }
  });
  return clear.length ? clear : [];
}

/**
 * Run the calls together and return results in the same order as the calls.
 * The Map is keyed by the call object, so the loop can consume the result
 * for the exact call it is printing without matching on name or arguments.
 */
const NETWORK_READ_TOOLS = new Set(['web_search', 'fetch_url']);

export async function runReadsTogether(calls, runOne) {
  // Independent local reads, searches, checks and test runs execute
  // together; identical calls in one batch are deduplicated. Network
  // searches/fetches stay serialized to avoid bursting one backend, and
  // writes never enter this helper so same-file writes keep model order.
  const shared = new Map();
  let networkChain = Promise.resolve();
  const runShared = (call) => {
    const key = call.name + '\n' + JSON.stringify(call.args ?? {});
    if (!shared.has(key)) {
      const execute = () => Promise.resolve().then(() => runOne(call))
        // Same one-line contract as the sequential path: no stack, a path or
        // command, the likely cause and a next step.
        .catch((err) => 'Error: ' + explainError(err, {
          path: call?.args?.path,
          command: call?.args?.command,
          target: call?.args?.url,
        }));
      if (NETWORK_READ_TOOLS.has(call.name)) {
        const queued = networkChain.then(execute, execute);
        networkChain = queued.catch(() => {});
        shared.set(key, queued);
      } else {
        shared.set(key, execute());
      }
    }
    return shared.get(key);
  };
  const results = await Promise.all(calls.map(runShared));
  return new Map(calls.map((call, i) => [call, results[i]]));
}
