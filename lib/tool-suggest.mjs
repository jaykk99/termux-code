/**
 * Did-you-mean for tool names.
 *
 * Small text models routinely call a tool by a near-miss name — `readfile`
 * for `read_file`, `writ_file` for `write_file`, `fetchurl` for
 * `fetch_url` — and the bare "Unknown tool" reply used to send them round
 * in circles until the error-streak guard killed the run. Suggesting the
 * closest real names turns that dead end into a one-step repair.
 *
 * Pure, no imports: lib/tools.mjs and lib/tool-schema.mjs both use it,
 * and neither may import the other (tool-schema already imports
 * TOOL_SCHEMA from tools).
 */

/** Levenshtein distance over short strings; tool names are tiny. */
function editDistance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i][j] = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return rows[a.length][b.length];
}

/** Strip separators so `readfile`, `read-file` and `read_file` compare equal. */
function squashed(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export { editDistance, squashed as squashToolName };

/**
 * Verb synonyms small models reach for from other agents' tool sets.
 * Only names whose meaning here is unambiguous: `open_file` can only be
 * a read, `run_command` can only be bash. Deliberately absent:
 * `search_files` (grep or glob?), `edit` (edit_file or multi_edit?),
 * generic `run`/`execute` (see GENERIC_TOOL_NAMES) — those stay
 * unknown and get the did-you-mean reply instead of a guess.
 */
const TOOL_ALIASES = Object.freeze({
  openfile: 'read_file', viewfile: 'read_file', catfile: 'read_file', getfile: 'read_file',
  createfile: 'write_file', savefile: 'write_file', newfile: 'write_file',
  appendtofile: 'append_file',
  removefile: 'delete_file', deletefiles: 'delete_file',
  listfiles: 'list_dir', listdirectory: 'list_dir', lsdir: 'list_dir', readdir: 'list_dir',
  makedirectory: 'make_dir', createdirectory: 'make_dir', createdir: 'make_dir',
  runcommand: 'bash', executecommand: 'bash', runshell: 'bash', shellcommand: 'bash', terminal: 'bash',
  searchweb: 'web_search', websearch: 'web_search', searchinternet: 'web_search',
  search: 'web_search', googlesearch: 'web_search', websearchquery: 'web_search', onlinesearch: 'web_search',
  fetchwebpage: 'fetch_url', geturl: 'fetch_url', openurl: 'fetch_url', fetchurl: 'fetch_url', fetchpage: 'fetch_url', readurl: 'fetch_url',
  findfiles: 'glob', searchcode: 'grep', grepsearch: 'grep',
  runtests: 'run_tests', testrunner: 'run_tests',
  movefile: 'move_file', renamefile: 'move_file',
  copyfile: null, // no copy tool; bash cp is a guess too far
});

/** The real tool a known synonym meant, or null. Target must exist. */
export function aliasToolName(name, names) {
  const target = TOOL_ALIASES[squashed(name)];
  return target && (names ?? []).includes(target) ? target : null;
}

/**
 * The one real tool a typo'd name plainly meant, or null.
 *
 * Stricter than suggestToolNames (which feeds a human/model-readable
 * hint): a repair EXECUTES, so it needs a unique winner with margin.
 * Rules: squashed edit distance <= 1 for short names, <= 2 for names
 * of 7+ squashed chars, first letter must agree (the writ_file /
 * edit_file shared-tail trap), and the runner-up must be at least one
 * edit farther than the winner. `writ_file` -> write_file (1 vs 2),
 * `reed_file` -> read_file, `bashh` -> bash; `edit` matches nothing
 * (too far from both edit_file and multi_edit), `read_fil` is 1 from
 * read_file and 2 from read_files, so it repairs.
 *
 * @returns {{name:string, distance:number, runnerUp:number|null}|null}
 */
export function fuzzyToolName(name, names) {
  const want = squashed(name);
  if (!want || isGenericToolName(name)) return null;
  const scored = [];
  for (const candidate of names ?? []) {
    const have = squashed(candidate);
    if (!have || have[0] !== want[0]) continue;
    scored.push({ candidate, distance: editDistance(want, have) });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate));
  const [best, second] = scored;
  const allowed = want.length >= 7 ? 2 : 1;
  if (best.distance === 0 || best.distance > allowed) return null;
  if (second && second.distance <= best.distance) return null;
  return { name: best.candidate, distance: best.distance, runnerUp: second?.distance ?? null };
}

// Generic requests describe an action, not a typo of a particular tool.
const GENERIC_TOOL_NAMES = new Set(['run', 'execute', 'exec', 'shell', 'command']);

export function isGenericToolName(name) {
  return GENERIC_TOOL_NAMES.has(squashed(name));
}

/**
 * Closest real tool names for a name the model tried, best first.
 *
 * @param {string} name — the attempted name.
 * @param {string[]} names — the real tool names to match against.
 * @param {number} [limit=3] — max suggestions.
 * @returns {string[]} up to `limit` names, [] when nothing is close.
 * Generic execution words are never guessed. Otherwise, a name matches when the squashed forms are equal or one contains the
 * other, or the edit distance is at most a third of the longer name
 * (at least 2, so a one-letter typo on a short name still matches).
 */
export function suggestToolNames(name, names, limit = 3) {
  const want = squashed(name);
  if (!want || isGenericToolName(name)) return [];
  const scored = [];
  for (const candidate of names ?? []) {
    if (candidate === name) continue;
    const have = squashed(candidate);
    if (!have) continue;
    if (have === want) {
      // Same letters modulo separators: `readfile` for `read_file`. This
      // is the strongest signal, not a reason to skip the candidate.
      scored.push({ candidate, distance: 0 });
      continue;
    }
    if (have.includes(want) || want.includes(have)) {
      scored.push({ candidate, distance: 0 });
      continue;
    }
    const distance = editDistance(want, have);
    const allowed = Math.max(2, Math.floor(Math.max(want.length, have.length) / 3));
    // A close edit on a shared tail is not a match on its own (`writ_file`
    // is 2 edits from `edit_file` via the shared `itfile` tail, but the
    // model meant `write_file`): the first letter must agree.
    if (distance <= allowed && want[0] === have[0]) scored.push({ candidate, distance });
  }
  scored.sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate));
  return scored.slice(0, Math.max(0, limit)).map((s) => s.candidate);
}

/**
 * Shell commands small models emit as tool names. Live 2026-12-16 the
 * first answering rung (an 8B Horde worker) spent its whole batch on
 * invented tools — mkdir, touch, touch, node — and repeated the same
 * batch two steps later; eight unknown-tool results, zero files, and
 * the task died blocked after 511s. The intent was unambiguous shell
 * work, so the call is read as the bash call it plainly is and still
 * faces every bash gate (approval, deny rules, destructive checks,
 * plan mode) under the real name. Only plain command names map; a
 * generic word (run/exec/shell) stays unknown, and anything with
 * shell metacharacters in an argument is quoted, never interpolated.
 */
const SHELL_TOOL_NAMES = new Set([
  'mkdir', 'touch', 'cp', 'mv', 'rm', 'cat', 'ls', 'echo', 'printf', 'pwd',
  'node', 'npm', 'npx', 'python', 'python3', 'pip', 'pip3', 'git', 'curl',
  'wget', 'chmod', 'head', 'tail', 'wc', 'find', 'sed', 'awk', 'tar',
  'unzip', 'zip', 'ln', 'stat', 'du', 'df', 'which', 'date', 'env',
  'whoami', 'hostname', 'uname', 'test', 'true', 'false', 'tee', 'kill',
  'ps', 'sleep', 'basename', 'dirname', 'realpath', 'sort', 'uniq', 'cut',
  'tr', 'xargs', 'diff', 'sha256sum', 'md5sum', 'base64', 'jq',
]);

function shellQuote(token) {
  const s = String(token);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * The bash command a shell-name tool call meant, or null when the name
 * is not a plain shell command. Argument shapes small models send:
 * {path}, {file}, {directory}, {args:[...]}, {arguments:"..."},
 * {command:"..."}, a bare string, or flag-ish {options:"-p"}.
 */
export function shellCommandForToolCall(name, args) {
  const cmd = String(name ?? '').trim().toLowerCase();
  if (!SHELL_TOOL_NAMES.has(cmd)) return null;
  if (typeof args === 'string') {
    const rest = args.trim();
    return rest ? `${cmd} ${rest}` : cmd;
  }
  if (Array.isArray(args)) {
    return [cmd, ...args.map(shellQuote)].join(' ');
  }
  const a = args && typeof args === 'object' ? args : {};
  if (typeof a.command === 'string' && a.command.trim()) {
    const inner = a.command.trim();
    return inner === cmd || inner.startsWith(`${cmd} `) ? inner : `${cmd} ${inner}`;
  }
  const tokens = [];
  for (const key of ['options', 'flags', 'option', 'flag']) {
    if (typeof a[key] === 'string' && a[key].trim()) tokens.push(...a[key].trim().split(/\s+/));
    if (Array.isArray(a[key])) tokens.push(...a[key].map(String));
  }
  for (const key of ['args', 'arguments', 'argv']) {
    if (Array.isArray(a[key])) tokens.push(...a[key].map(String));
    else if (typeof a[key] === 'string' && a[key].trim()) tokens.push(a[key].trim());
  }
  for (const key of ['path', 'file', 'filename', 'directory', 'dir', 'target', 'source', 'src', 'destination', 'dest', 'url', 'pattern', 'text', 'message', 'name']) {
    if (typeof a[key] === 'string' && a[key]) tokens.push(a[key]);
  }
  return [cmd, ...tokens.map(shellQuote)].join(' ');
}
