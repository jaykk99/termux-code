/**
 * Extra-tool discipline (audit 451).
 *
 * Live: a read-intent ask ("list the files") came back as a batch of
 * list_dir + an unrequested write_file, and auto-approve executed the
 * write. The allowedTools guard only scopes named runs; a normal turn
 * had no notion that the prompt itself asked for reads only, or for
 * exactly one tool. This gate holds the extra calls (heldResults, the
 * same mechanism as invalid args / batch limits): read calls in the
 * batch still execute, the dropped call is named back to the model,
 * and nothing mutating runs silently. Legit edit tasks (any edit verb
 * in the ask) are untouched, unknown tools keep their existing
 * repair/reject path (already held before this runs), and
 * deterministic lanes never pass through here.
 */
import { isReadOnlyTool } from './permission-modes.mjs';

const WRITE_TOOLS = new Set([
  'write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch',
  'delete_file', 'move_file', 'make_dir', 'download_file',
]);

/** Shell commands that only observe. Anything else via bash mutates
 * (or is unknown enough that a read-only ask must not run it). */
const READ_ONLY_SHELL = /^(?:true|false|:|ls|cat|head|tail|wc|pwd|echo|printf|grep|rg|find|stat|file|which|type|env|printenv|date|whoami|hostname|df|du|ps|node\s+--check\b|node\s+--version|node\s+--test\b|node\s+(?:\.\/)?[\w./-]+\.(?:test|spec)\.(?:mjs|cjs|js)\b|npm\s+(?:test|run\s+(?:test|check|lint|typecheck))\b|npx\s+(?:jest|vitest)\b|git\s+(?:status|diff|log|show|branch|rev-parse|ls-files)\b|python3?\s+-m\s+(?:pytest|unittest)\b|pytest\b|cargo\s+test\b|go\s+test\b|make\s+test\b)/;
const MUTATING_SHELL = /(?:^|[\s;&|])(?:rm|rmdir|mv|cp|mkdir|touch|tee|chmod|chown|ln|dd|truncate|install|shred)\b|>>?\s*\S|\bsed\s+-i\b|\bgit\s+(?:commit|push|add|checkout|reset|rebase|merge|stash|clean|rm|mv)\b|\b(?:npm|pnpm|yarn|pip3?|apt|apt-get|brew)\s+(?:install|add|remove|uninstall|update|upgrade)\b|\bcurl\b[^|]*\s-(?:o|O)\b|\bwget\b/;

export function isMutatingCall(call) {
  if (!call || typeof call.name !== 'string') return false;
  const name = call.name;
  if (WRITE_TOOLS.has(name)) return true;
  if (name === 'bash') {
    const cmd = String(call.args?.command ?? '').trim();
    if (!cmd) return false;
    if (MUTATING_SHELL.test(cmd)) return true;
    // A plain test/check run observes; it is not an extra write.
    if (READ_ONLY_SHELL.test(cmd) && !/[;&|]/.test(cmd.replace(/\|\|\s*true$/, ''))) return false;
    // Unknown shell on a read-only ask: do not silently execute it.
    return true;
  }
  if (name === 'run_tests') return false; // verification observes
  if (name === 'checkpoint') return call.args?.action === 'restore';
  if (name === 'process') return !['list', 'logs'].includes(String(call.args?.action || '').toLowerCase());
  if (name === 'todo' || name === 'todo_write' || name === 'remember') return false;
  // Everything else: the permission layer's read-only classification
  // decides (browser click/type, http POST, phone/device changes,
  // mcp/composio unknowns all count as mutating here).
  return !isReadOnlyTool(name, call.args ?? {});
}

const EXACTLY_ONE = /\bone\s+tool(?:\s+call)?\s+only\b|\bonly\s+call\s+(?:one|a\s+single)\b|\b(?:exactly\s+(?:one|1|a\s+single)|only\s+(?:one|a\s+single)|a\s+single|just\s+one|one\s+single)\s+(?:tool(?:\s+call)?|call)\b|\b(?:tool(?:\s+call)?|call)\s+only\b[^.]{0,40}\bonce\b|\bcall\s+(?:exactly\s+)?(?:one|a\s+single)\s+tool\b/i;

const READ_VERB = /\b(?:list|read|show|search|find|grep|explain|describe|summar(?:ize|ise)|inspect|look\s+at|tell\s+me|review|audit|report|count|print|display|view)\b/i;
// Edit verbs anywhere in the ask make it an edit task: discipline off.
const EDIT_VERB = /\b(?:edit|write|create|fix|change|update|delete|remove|add|implement|build|make|refactor|rename|move|install|commit|push|save|generate|modify|patch|replace|insert|append|set\s+up|setup|run|execute|start|stop|deploy|publish|send|download|upload|convert|migrate|upgrade|downgrade|configure|enable|disable|apply|finish|complete|continue|resume|draft|research)\b/i;

/**
 * Classify the ask. Negated edit clauses ("do not edit the tests",
 * "don't change anything") are stripped before the edit-verb scan so
 * a protected-tests edit task stays an edit task via its real verb,
 * and a pure "don't change anything, just explain" stays read-only.
 */
export function promptToolIntent(prompt) {
  const text = String(prompt ?? '');
  const exactlyOne = EXACTLY_ONE.test(text);
  const explicitReadOnly = /\bread[-\s]?only\b|\bdo\s+not\s+(?:edit|write|change|modify|create|delete)\s+(?:anything|any\s+files?|files?)\b|\bdon'?t\s+(?:edit|write|change|modify|create|delete)\s+(?:anything|any\s+files?|files?)\b|\bno\s+(?:edits?|changes?|writes?)\b/i.test(text);
  const stripped = text
    .replace(/\b(?:do\s+not|don'?t|never|no)\s+(?:edit|write|change|modify|create|delete|remove|touch)\b[^.,;]*/gi, ' ')
    .replace(/\bwithout\s+(?:editing|writing|changing|modifying|creating|deleting)\b[^.,;]*/gi, ' ');
  // An edit verb outside a negated clause always wins, even over an
  // explicit read-only phrase: "fix src, no changes to tests" is an
  // edit task, not a read-only one.
  const readOnly = !EDIT_VERB.test(stripped) && (explicitReadOnly || READ_VERB.test(stripped) || /^\s*(?:ls|cat|grep)\b/i.test(stripped) || /\b(?:list_dir|read_file|read_files|grep|glob)\b/.test(stripped));
  return { exactlyOne, readOnly };
}

/**
 * Hold extra calls in `heldResults`. Returns the dropped list
 * [{call, reason}]. Calls already held (unknown/invalid) are skipped
 * and keep their existing reason; they also do not consume the
 * exactly-one slot.
 */
export function applyToolDiscipline(calls = [], heldResults = new Map(), { prompt = '', exactlyOne = null, readOnly = null } = {}) {
  const intent = promptToolIntent(prompt);
  const one = exactlyOne ?? intent.exactlyOne;
  const ro = readOnly ?? intent.readOnly;
  if (!one && !ro) return [];
  const live = (Array.isArray(calls) ? calls : []).filter((c) => c && !heldResults.has(c));
  if (live.length < 1) return [];
  const dropped = [];
  const hold = (call, why) => {
    const reason = `EXTRA_TOOL_DROPPED: ${call.name} was NOT executed — ${why} ` +
      'The other call(s) in this batch ran. Do not resend the dropped call unless the user asks for that change; answer from the results you got.';
    heldResults.set(call, reason);
    dropped.push({ call, reason });
  };
  if (one && live.length > 1) {
    // Keep the tool the prompt named, else the first call.
    const named = live.find((c) => new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(String(prompt ?? '')));
    const keep = named || live[0];
    for (const call of live) {
      if (call !== keep) hold(call, `the prompt asked for exactly one tool call and ${keep.name} was the one kept.`);
    }
    return dropped;
  }
  if (ro) {
    // Extra-tool discipline is about extras riding along with the
    // asked-for reads. A lone mutating call is the model choosing to
    // act (resume/fix flows send exactly that); dropping it leaves no
    // progress and loops the recovery nudge, so it executes as before.
    if (!live.some((call) => !isMutatingCall(call))) return dropped;
    for (const call of live) {
      if (isMutatingCall(call)) {
        hold(call, 'the prompt asked for a read-only look (list/read/search/explain) with no edit requested.');
      }
    }
  }
  return dropped;
}
