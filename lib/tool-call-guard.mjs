/**
 * Pre-dispatch tool-call guard.
 *
 * Every model call is parsed and validated before dispatch. On invalid JSON,
 * an unknown tool, a missing required argument or a tool outside the scoped
 * list: send exactly ONE repair message naming the exact problem and valid
 * tool names. A second invalid attempt drops only that call with a note and
 * the turn continues. Repairs and drops are counted per step.
 */
import { repairCall } from './tool-repair.mjs';

function scopedAllowed(scopedTools) {
  if (typeof scopedTools === 'function') return (name) => Boolean(scopedTools({ name }));
  if (Array.isArray(scopedTools) && scopedTools.length) {
    const set = new Set(scopedTools.map(String));
    return (name) => set.has(String(name));
  }
  return null;
}

function toolNames(knownTools = [], scopedTools = null) {
  const all = (knownTools || []).map((t) => (typeof t === 'string' ? t : t?.name)).filter(Boolean);
  const allowed = scopedAllowed(scopedTools);
  if (!allowed) return [...new Set(all)].sort();
  return [...new Set(all.filter((n) => allowed(n)))].sort();
}

function callKey(call) {
  let args = '';
  try { args = JSON.stringify(call?.args ?? {}).slice(0, 300); } catch { args = String(call?.args ?? '').slice(0, 300); }
  return `${call?.name || '(no name)'}:${args}`;
}

/** Validate one model call and decide repair or drop. Pure, no dispatch. */
export function guardToolCall(call, {
  knownTools = [], scopedTools = null, repairCounts = new Map(), step = 0,
} = {}) {
  const validNames = toolNames(knownTools, scopedTools);
  const scopeSet = scopedAllowed(scopedTools);
  const repaired = repairCall(call, { knownTools, allowUnknownTools: false });
  const name = repaired.call?.name || call?.name || '';
  const problems = [];
  if (repaired.ok && scopeSet && !scopeSet(name)) {
    problems.push(`tool ${JSON.stringify(name)} is not in the scoped tool list`);
  }
  if (!repaired.ok) problems.push(...(repaired.errors || ['invalid tool call']));
  if (!problems.length) {
    return { action: 'run', ok: true, call: repaired.call, problem: null, validTools: validNames };
  }
  const key = `${name}|${callKey(call)}`;
  const seen = repairCounts.get(key) || 0;
  repairCounts.set(key, seen + 1);
  const problem = problems.join('; ');
  const list = validNames.join(', ');
  if (seen === 0) {
    const feedback =
      `TOOL_CALL_REPAIRED_ONCE: nothing ran. Exact problem: ${problem}. ` +
      `Valid tool names${scopeSet ? ' in this scope' : ''}: ${list}. ` +
      'Send one call with complete JSON and the required arguments ONCE, or continue without it.';
    return { action: 'repair', ok: false, call: repaired.call, problem, validTools: validNames, feedback, repairs: 1 };
  }
  const note =
    `TOOL_CALL_DROPPED: ${call?.name || '(missing name)'} was malformed again (${problem}); ` +
    'Send one call with complete JSON was already requested; it was dropped and the turn continues without it. Do not resend the same call.';
  return { action: 'drop', ok: false, call: repaired.call, problem, validTools: validNames, note, repairs: 1 };
}

/** Per-step counters used by the turn loop and metrics. */
export function createToolCallGuard({ knownTools = [], scopedTools = null } = {}) {
  let step = 0;
  let repairs = 0;
  let dropped = 0;
  const counts = new Map();
  const byStep = [];
  return {
    beginStep() { step += 1; byStep[step] = { step, repairs: 0, dropped: 0 }; },
    check(call) {
      const r = guardToolCall(call, { knownTools, scopedTools, repairCounts: counts, step });
      const row = byStep[step] || (byStep[step] = { step, repairs: 0, dropped: 0 });
      if (r.action === 'repair') { repairs += 1; row.repairs += 1; }
      if (r.action === 'drop') { dropped += 1; row.dropped += 1; }
      return r;
    },
    stats() { return { repairs, dropped, steps: byStep.filter(Boolean).map((r) => ({ ...r })) }; },
  };
}
