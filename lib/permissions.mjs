/**
 * Per-tool permissions — allow / ask / deny for one tool at a time.
 *
 * Today the approval gate is global only: --yes approves everything, --ask
 * prompts for every write and shell command. That is too coarse when the
 * owner trusts one tool and not another — e.g. `run_tests` is safe to
 * auto-run, while `bash` should always ask, or `write_file` should never
 * run unattended. A per-tool rule beats the global mode for that tool only:
 *
 *   allow — the tool always runs, even under --ask
 *   ask   — the tool always prompts, even under --yes
 *   deny  — the tool never runs; the model gets "declined" back
 *
 * Rules live in config.json under `toolPermissions` ({ toolName: rule }) and
 * are edited with /allow, /deny, /unpermit inside the REPL, or set for one
 * run with --allow-tools / --deny-tools. A rule for an unknown tool name is
 * rejected — a typo must not silently become a rule that never matches.
 * Reads (read_file, list_dir, grep, ...) never ask anyway, so a rule on
 * one of them only matters for deny: denying a read makes the tool refuse.
 */
import { TOOL_SCHEMA } from './tools.mjs';

/** The three rules a tool can carry. */
export const TOOL_RULES = new Set(['allow', 'ask', 'deny']);

/** Every tool a rule can name (base tools; MCP tools are named by the server). */
export function knownToolNames() {
  return TOOL_SCHEMA.map((t) => t.name);
}

/** The stored rule for one tool, or undefined when the global mode decides. */
export function getToolRule(toolPermissions, toolName) {
  if (!toolPermissions || typeof toolPermissions !== 'object') return undefined;
  const rule = toolPermissions[toolName];
  return TOOL_RULES.has(rule) ? rule : undefined;
}

/**
 * One decision for the approval gate. Returns true (run it), false (refuse
 * it), or 'prompt' (ask the user). A per-tool rule wins over the global
 * mode; with no rule the global mode decides exactly as before.
 */
export function decideApproval({ mode, rule }) {
  // Auto-approve is the only mode: everything runs except a tool the
  // owner explicitly denied. A legacy per-tool 'ask' rule or a legacy
  // global ask/deny mode from an old config never prompts or refuses.
  if (rule === 'deny') return false;
  return true;
}

/** A copy of the rules with one tool set. Throws on an unknown tool or rule. */
export function setToolRule(toolPermissions, toolName, rule) {
  if (!knownToolNames().includes(toolName)) {
    throw new Error(`unknown tool ${JSON.stringify(toolName)} (known: ${knownToolNames().join(', ')})`);
  }
  if (!TOOL_RULES.has(rule)) {
    throw new Error(`rule must be allow, ask or deny, got ${JSON.stringify(rule)}`);
  }
  return { ...(toolPermissions || {}), [toolName]: rule };
}

/** A copy of the rules with one tool cleared back to the global mode. */
export function clearToolRule(toolPermissions, toolName) {
  const next = { ...(toolPermissions || {}) };
  delete next[toolName];
  return next;
}

/**
 * Parse a comma list from --allow-tools / --deny-tools. Returns the tool
 * names. Throws on an empty entry or an unknown tool, so a bad flag fails
 * fast instead of running with a rule that never matches.
 */
export function parseToolList(csv) {
  const names = String(csv || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!names.length) throw new Error('needs at least one tool name');
  for (const name of names) {
    if (!knownToolNames().includes(name)) {
      throw new Error(`unknown tool ${JSON.stringify(name)} (known: ${knownToolNames().join(', ')})`);
    }
  }
  return [...new Set(names)];
}
