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
 *
 * Audit 452: a LONE mutating call on a read-only ask executed too
 * (the 451 gate only held extras riding with a read). Now it is held
 * with the same named nudge and the turn continues so the model can
 * answer or make the read it was asked for. Checkpoint-resume / fix
 * objectives pass allowMutating explicitly from the caller instead
 * of relying on the lone-call hole. Edit verbs inside filenames,
 * paths, quoted spans and code spans no longer turn a read ask
 * ("read fix-notes.md", 'explain "fix it"', "explain how to run
 * tests") into an edit task; a real edit verb outside them wins.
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

// The user explicitly asked for a bash fetch (audit Task 2: "Use the bash
// tool to fetch a live public price or quote"). Only then may a read-only
// GET/HEAD curl pass the read-only guard; writes, money actions and
// secret reads stay held even when the prompt names bash.
const EXPLICIT_CURL_ASK = /\b(?:use|using|with)\s+(?:the\s+)?bash\b|\bbash\s+tool\b|\bcurl\b|\bfetch\s+(?:a\s+|the\s+)?(?:live|public|current)\b|\blive\s+(?:public\s+)?(?:price|quote)\b|\bpublic\s+(?:price|quote)\b/i;
const CURL_WRITE_OR_SECRET = /\s(?:-X|--request)\s*(?:POST|PUT|PATCH|DELETE)\b|\s(?:-d|--data(?:-[a-z]+)?|-F|--form|-T|--upload-file|-o|--output|-O|--remote-name|-u|--user|-b|--cookie|-c|--cookie-jar|-K|--config|-D|--dump-header)\b|\s-H\s*['"]?(?:Authorization|Proxy-Authorization|Cookie|X-Api-Key|X-API-Key|Api-Key)['"]?\s*:|\b(?:private[_-]?key|privatekey|mnemonic|seed[_-]?phrase|secret[_-]?phrase|recovery[_-]?seed|seed[_-]?words|\.env\b|id_rsa|authorization|password|passwd|api[_-]?key|bearer|sendrawtransaction|sendtoaddress|eth_sendrawtransaction|eth_sendtransaction|withdraw|wallet\s+send|sign\s+transaction)\b|\bfile:\/\//i;

function isReadOnlyCurl(cmd) {
  const s = String(cmd ?? '').trim();
  if (!/^curl\b/i.test(s)) return false;
  if (/[\n\r;&|<>`$()]/.test(s)) return false;
  if (CURL_WRITE_OR_SECRET.test(s)) return false;
  if (!/https?:\/\//i.test(s)) return false;
  return true;
}

export function isMutatingCall(call, { prompt = '' } = {}) {
  if (!call || typeof call.name !== 'string') return false;
  const name = call.name;
  if (WRITE_TOOLS.has(name)) return true;
  if (name === 'bash') {
    const cmd = String(call.args?.command ?? '').trim();
    if (!cmd) return false;
    if (MUTATING_SHELL.test(cmd)) return true;
    // A plain test/check run observes; it is not an extra write.
    if (READ_ONLY_SHELL.test(cmd) && !/[;&|]/.test(cmd.replace(/\|\|\s*true$/, ''))) return false;
    // A read-only GET/HEAD curl is allowed only when the user explicitly
    // asked for bash/curl or a live public fetch. Money/secret verbs and
    // mutating curl flags are still rejected above.
    if (EXPLICIT_CURL_ASK.test(String(prompt ?? '')) && isReadOnlyCurl(cmd)) return false;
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
  // Strip spans whose words are being talked ABOUT, not asked for,
  // before the edit-verb scan: code fences/spans, quoted spans,
  // paths and filenames (fix-notes.md, src/run-tests.mjs), and the
  // verb inside a how-to question ("explain how to run tests" asks
  // for an explanation, not a run). A verb outside these spans
  // ("fix `a.js`", 'read "notes" and update it') still wins below.
  const unquoted = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/"[^"\n]*"/g, ' ')
    .replace(/(^|[\s(])'[^'\n]+'(?=[\s).,;:!?]|$)/g, '$1 ')
    .replace(/[\u201c\u201d][^\u201c\u201d\n]*[\u201c\u201d]/g, ' ')
    .replace(/\S*\/[\w.\/-]*/g, ' ')
    .replace(/\b[\w-]+\.(?:mjs|cjs|js|ts|tsx|jsx|json|md|txt|py|sh|html|css|ya?ml|toml|lock)\b/gi, ' ')
    .replace(/\bhow\s+(?:to|do\s+i|can\s+i|does\s+\w+|would\s+i)\s+\w+/gi, 'how');
  const stripped = unquoted
    .replace(/\b(?:do\s+not|don'?t|never|no)\s+(?:edit|write|change|modify|create|delete|remove|touch)\b[^.,;]*/gi, ' ')
    .replace(/\bwithout\s+(?:editing|writing|changing|modifying|creating|deleting)\b[^.,;]*/gi, ' ');
  // An edit verb outside a negated clause always wins, even over an
  // explicit read-only phrase: "fix src, no changes to tests" is an
  // edit task, not a read-only one.
  const readOnly = !EDIT_VERB.test(stripped) && (explicitReadOnly || READ_VERB.test(stripped) || /^\s*(?:ls|cat|grep)\b/i.test(stripped) || /\b(?:list_dir|read_file|read_files|grep|glob)\b/.test(text));
  return { exactlyOne, readOnly };
}

/**
 * Hold extra calls in `heldResults`. Returns the dropped list
 * [{call, reason}]. Calls already held (unknown/invalid) are skipped
 * and keep their existing reason; they also do not consume the
 * exactly-one slot.
 */
export function applyToolDiscipline(calls = [], heldResults = new Map(), { prompt = '', exactlyOne = null, readOnly = null, allowMutating = false } = {}) {
  const intent = promptToolIntent(prompt);
  const one = exactlyOne ?? intent.exactlyOne;
  // Explicit caller context (checkpoint resume / fix objective)
  // bypasses the read-only hold; exactly-one still applies.
  const ro = allowMutating ? false : (readOnly ?? intent.readOnly);
  if (!one && !ro) return [];
  const live = (Array.isArray(calls) ? calls : []).filter((c) => c && !heldResults.has(c));
  if (live.length < 1) return [];
  const dropped = [];
  const hold = (call, why, lone = false) => {
    const reason = `EXTRA_TOOL_DROPPED: ${call.name} was NOT executed — ${why} ` +
      (lone
        ? 'Nothing ran. Do not resend it unless the user asks for that change; answer the read-only ask directly or make a read call (list/read/search) instead.'
        : 'The other call(s) in this batch ran. Do not resend the dropped call unless the user asks for that change; answer from the results you got.');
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
    // Lone mutating calls are held too (audit 452): a read ask that
    // comes back as only a write/rm must not execute it. The held
    // result feeds back and the turn continues, so the model can
    // answer or read instead. Resume/fix flows pass allowMutating.
    const lone = !live.some((call) => !isMutatingCall(call, { prompt }));
    for (const call of live) {
      if (isMutatingCall(call, { prompt })) {
        hold(call, 'the prompt asked for a read-only look (list/read/search/explain) with no edit requested.', lone);
      }
    }
  }
  return dropped;
}
