/**
 * Efficiency + fewer errors (J, 2026-12-19): "much more efficient at
 * getting shit done and getting its models like the 120B one more
 * efficient as well, less errors."
 *
 * Profiled burn (2026-12-19, main 50f4689): one wasted step costs
 * 20-105s of Horde queue; the native tool schema shipped 42k chars
 * (~10.5k tokens) on EVERY call; a plain "git status?" ask burned
 * 120s+ of model steps (timed out) for a deterministic answer;
 * identical reads re-ran and re-billed; edit anchors that matched
 * whitespace-insensitively bounced for a full round trip; invented
 * imports were only caught at the finish gate, after test steps.
 *
 * Fixes here are pure/local, zero extra model round trips:
 *  - compact tool schema (all 46 names kept, first-sentence
 *    descriptions, enums/required/types untouched): -36% chars;
 *  - read-result cache with mtime/size validation + write
 *    invalidation, so a repeated read is free and says so;
 *  - whitespace-unique edit anchor auto-repair with re-indent;
 *  - deterministic local intents (git status/diff/log, list files,
 *    run tests) answered with zero model steps;
 *  - first-failure extraction from test output;
 *  - error taxonomy counters keyed by class for route health;
 *  - big-model (100B+) planner discipline: short structured plan,
 *    plan cache key, per-size sampling params, skip rules so the
 *    320B/120B never burns on trivial or formatting steps.
 */

import { createHash } from 'node:crypto';

/* ---------------- compact tool schema ---------------- */

// Keep the first two sentences and enough room for the actionable phrase:
// native descriptions were cut to 140 chars and small models lost the tail
// ("...so they are not cut"). ~400 chars native, ~200 for parameters.
export function compactDescription(desc, max = 400) {
  const s = String(desc ?? '').trim();
  if (!s) return s;
  const sentences = s.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) || [s];
  let out = sentences.slice(0, 2).join('').trim();
  if (out.length < 24) out = s;
  return out.length > max ? out.slice(0, max - 3).trimEnd() + '...' : out;
}

function compactNode(node) {
  if (Array.isArray(node)) return node.map(compactNode);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] = k === 'description' ? compactDescription(v, 200) : compactNode(v);
  }
  return out;
}

/** Same tools, same names/params/enums; descriptions trimmed. */
export function compactToolSchema(schema = []) {
  return schema.map((t) => ({
    ...t,
    description: compactDescription(t.description),
    parameters: compactNode(t.parameters),
  }));
}

/* ---------------- read-result cache ---------------- */

// Stamp-validated file reads plus short-TTL repeated multi-file reads,
// searches and web fetches within a run. Mutating tools clear the cache.
export const CACHEABLE_READ_TOOLS = new Set([
  'read_file', 'read_range', 'read_files', 'file_info', 'outline',
  'web_search', 'fetch_url',
]);
export const MUTATING_TOOLS = new Set([
  'write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch',
  'move_file', 'delete_file', 'make_dir', 'bash', 'run_tests',
  'process', 'git', 'download_file', 'checkpoint', 'todo_write', 'expand_app_spec', 'app_spec',
]);

// Shell-ish tools whose command text decides whether the read cache must clear.
// A read-only command (ls, cat, git status, node --check) must not flush cached
// reads; a command with a write target or mutating verb must.
export const SHELL_TOOLS = new Set(['bash', 'run_tests', 'process']);

const READ_ONLY_COMMANDS = new Set([
  'ls', 'dir', 'pwd', 'cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep',
  'rg', 'ag', 'ack', 'wc', 'stat', 'file', 'which', 'whereis', 'type', 'command', 'test',
  '[', 'true', 'false', 'echo', 'printf', 'basename', 'dirname', 'realpath', 'readlink',
  'find', 'sort', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'comm', 'du', 'df', 'date', 'uname',
  'whoami', 'id', 'env', 'printenv', 'ps', 'netstat', 'ss', 'lsof', 'sed', 'awk', 'jq',
  'tree', 'sha256sum', 'md5sum', 'git', 'node', 'npm', 'npx', 'python', 'python3',
  'cd',
]);

const GIT_READ_ONLY = new Set([
  'status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'ls-files', 'ls-tree',
  'describe', 'blame', 'grep', 'shortlog', 'reflog', 'remote', 'tag', 'config',
  'check-ignore', 'name-rev', 'cat-file', 'show-ref', 'for-each-ref', 'symbolic-ref',
]);
const GIT_WRITE_FLAGS_BY_SUBCOMMAND = {
  branch: /(?:^|\s)(?:-[dDmMcC]|--delete|--move|--copy|--force|--set-upstream)/,
  tag: /(?:^|\s)(?:-[adfs]|--delete|--annotate|--force)/,
  remote: /(?:^|\s)(?:add|remove|rm|rename|set-url|set-head|prune|update)(?:\s|$)/,
};

function stripQuoted(command) {
  return String(command ?? '')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

/** Split a shell command into simple command segments for classification. */
function shellSegments(command) {
  const s = String(command ?? '').trim();
  if (!s) return [];
  // Segment on command separators outside quotes, keeping redirections visible.
  const segments = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === quote && s[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === ';' || ch === '\n') { if (cur.trim()) segments.push(cur.trim()); cur = ''; continue; }
    if (ch === '&' && s[i + 1] === '&') { if (cur.trim()) segments.push(cur.trim()); cur = ''; i += 1; continue; }
    if (ch === '|' && s[i + 1] === '|') { if (cur.trim()) segments.push(cur.trim()); cur = ''; i += 1; continue; }
    if (ch === '|') { if (cur.trim()) segments.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function commandWrites(command) {
  const raw = String(command ?? '').trim();
  if (!raw) return false;
  const unwrapped = raw.replace(/^(?:cd\s+\S+\s*(?:&&|;)\s*)+/i, '');
  for (const segment of shellSegments(unwrapped)) {
    // Unquoted output redirection writes a file (fd redirects to /dev/null
    // and fd duplication stay read-only). Heredoc is also a write/input shape.
    const unquoted = stripQuoted(segment);
    if (/\d*>>?\s*(?!\/dev\/null\b|&\d)(?:[^\s>&])/.test(unquoted) || /<</.test(unquoted)) return true;
    const cleaned = segment.replace(/\d*>>?\s*(?:\/dev\/null|&\d)\b/g, '').trim();
    if (!cleaned) continue;
    const tokens = cleaned.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
    if (!tokens.length) continue;
    let idx = 0;
    // Skip leading env assignments and simple wrappers.
    while (tokens[idx] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx += 1;
    while (tokens[idx] && /^(?:env|time|nohup|nice|xargs|stdbuf|timeout)$/.test(tokens[idx])) {
      idx += 1;
      if (tokens[idx] && /^\d+[smhd]?$/.test(tokens[idx])) idx += 1;
    }
    const cmd = String(tokens[idx] || '').replace(/^.*\//, '');
    if (!cmd) continue;
    if (!READ_ONLY_COMMANDS.has(cmd)) return true;
    const args = tokens.slice(idx + 1);
    const has = (re) => args.some((a) => re.test(a));
    if (cmd === 'git') {
      let sub = '';
      for (const a of args) {
        if (a.startsWith('-')) continue;
        sub = a; break;
      }
      if (!GIT_READ_ONLY.has(sub)) return true;
      const flagWrite = GIT_WRITE_FLAGS_BY_SUBCOMMAND[sub];
      if (flagWrite && flagWrite.test(args.join(' '))) return true;
      if (sub === 'config') {
        const joined = args.join(' ');
        if (/(?:^|\s)(?:--add|--replace-all|--unset|--unset-all|--rename-section|--remove-section)(?:\s|=|$)/.test(joined)) return true;
        if (/(?:^|\s)(?:--get|--get-all|--get-regexp|--list|-l)(?:\s|=|$)/.test(joined)) continue;
        const positional = args.filter((a) => !a.startsWith('-'));
        if (positional.length >= 2) return true;
      }
      continue;
    }
    if (cmd === 'find' && has(/^-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/)) return true;
    if (cmd === 'sed' && has(/^(?:-i|--in-place)/)) return true;
    if (cmd === 'awk' && has(/(?:system\s*\(|print\s*>|printf\s*\|)/)) return true;
    if (cmd === 'node' && !has(/^(?:--check|-c|-v|--version|--test|-e|--eval|-p|--print)$/)) {
      // Running a script or REPL may write files; only syntax/version/eval
      // checks are known safe here.
      if (args.some((a) => /\.(?:mjs|cjs|js)$/i.test(a)) || args.length === 0) return true;
    }
    if (cmd === 'node' && has(/^(?:-e|--eval|-p|--print)$/)) {
      const code = args.join(' ');
      if (/writeFile|appendFile|createWriteStream|mkdir|unlink|rmSync|rename|cpSync|spawnSync|execSync|child_process|\.write\(/i.test(code)) return true;
    }
    if (cmd === 'npm' || cmd === 'npx') {
      const sub = args.find((a) => !a.startsWith('-')) || '';
      if (cmd === 'npx' || !['-v', '--version', 'ls', 'list', 'view', 'info', 'test', 'run', 'run-script', 'exec'].includes(sub)) return true;
      if ((sub === 'run' || sub === 'run-script' || sub === 'test') && /(?:build|generate|scaffold|migrate|seed)/i.test(args.join(' '))) return true;
    }
    if (cmd === 'python' || cmd === 'python3') {
      if (!has(/^(?:-V|--version|-c)$/)) return true;
    }
    if (cmd === 'command' && args[0] !== '-v' && args[0] !== '-V') return true;
    if (cmd === 'date' && has(/^(?:-s|--set)/)) return true;
  }
  return false;
}

/**
 * True when a shell-ish tool call may change the workspace, so cached reads
 * must be invalidated. Pure: `bash ls`, `git status`, `node --check file`
 * return false; redirections, mutating verbs and unknown commands return true.
 */
export function shellMayWrite(nameOrCommand, args = {}) {
  let name = typeof nameOrCommand === 'string' ? nameOrCommand.trim() : '';
  let callArgs = args && typeof args === 'object' ? args : {};
  if (name && !SHELL_TOOLS.has(name) && name !== 'git') {
    // Also accept a raw command string for callers that classify text only.
    return commandWrites(name);
  }
  if (name === 'git') {
    // The git tool carries { args: [...] } or { command } or argv-like fields.
    const parts = Array.isArray(callArgs.args) ? callArgs.args : Array.isArray(callArgs.argv) ? callArgs.argv : null;
    if (parts) return commandWrites(`git ${parts.map((p) => String(p)).join(' ')}`);
    return commandWrites(`git ${callArgs.command ?? callArgs.subcommand ?? ''}`);
  }
  const command = callArgs.command ?? callArgs.cmd ?? callArgs.code ?? callArgs.text ?? '';
  if (name === 'bash' || name === 'run_tests' || name === 'process') return commandWrites(command);
  return commandWrites(String(nameOrCommand ?? ''));
}

/**
 * Decide whether one tool call invalidates the read cache. Non-shell mutating
 * tools always do; shell/git calls only when their command really writes.
 */
export function shouldInvalidateReadCache(name, args = {}) {
  if (!MUTATING_TOOLS.has(name)) return false;
  if (SHELL_TOOLS.has(name) || name === 'git') return shellMayWrite(name, args);
  return true;
}

/**
 * Identical reads inside a turn return the cached result with an
 * "unchanged" note instead of re-running. File reads validate
 * mtime+size via the caller's stat probe; directory/search reads
 * use a short TTL. Any mutating tool clears the whole cache —
 * correctness first, the cache only ever saves a repeat.
 */
export class ReadCache {
  constructor({ ttlMs = 120_000, max = 128 } = {}) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }
  key(root, name, args) {
    return `${root}\n${name}\n${JSON.stringify(args ?? {})}`;
  }
  get(root, name, args, stamp = null, now = Date.now()) {
    const e = this.map.get(this.key(root, name, args));
    if (!e) { this.misses += 1; return null; }
    if (stamp !== null && e.stamp !== null && stamp !== e.stamp) {
      this.map.delete(this.key(root, name, args));
      this.misses += 1;
      return null;
    }
    if (stamp === null && now - e.at > this.ttlMs) {
      this.map.delete(this.key(root, name, args));
      this.misses += 1;
      return null;
    }
    this.hits += 1;
    return e.result;
  }
  set(root, name, args, result, stamp = null, now = Date.now()) {
    if (typeof result !== 'string' || result.length > 200_000) return;
    if (/^(Error|Unknown tool)/.test(result) || /not found/i.test(result.slice(0, 80))) return;
    // Never cache a failed web read or bot/paywall wall as a successful fetch.
    if (name === 'fetch_url' && /^(Could not read|fetch_url needs|HTTP \d+ .*returned (a paywall|no readable text))/i.test(result)) return;
    if (name === 'web_search' && /^(Search unavailable|web_search needs|Error)/i.test(result)) return;
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(this.key(root, name, args), { result, stamp, at: now });
  }
  invalidate() { this.map.clear(); }
}

/* ---------------- whitespace-unique edit anchor ---------------- */

/**
 * old_string that matches exactly one line-window when indentation
 * is ignored: return the real anchor text plus new_string re-indented
 * by the first line's indent delta, so the edit lands in this call
 * instead of bouncing to the model for a re-copy round trip.
 * Returns null unless the match is unique.
 */
export function whitespaceAnchorRepair(text, oldString, newString) {
  const curLines = String(text).split('\n');
  const oldLines = String(oldString).split('\n');
  if (!oldLines.length || oldLines.length > curLines.length) return null;
  const norm = (l) => l.trim().replace(/[ \t]+/g, ' ');
  const want = oldLines.map(norm);
  if (!want.some(Boolean)) return null;
  const matches = [];
  for (let i = 0; i + oldLines.length <= curLines.length; i++) {
    let ok = true;
    for (let j = 0; j < oldLines.length; j++) {
      if (norm(curLines[i + j]) !== want[j]) { ok = false; break; }
    }
    if (ok) matches.push(i);
    if (matches.length > 1) return null;
  }
  if (matches.length !== 1) return null;
  const at = matches[0];
  const anchor = curLines.slice(at, at + oldLines.length).join('\n');
  const indentOf = (l) => /^[ \t]*/.exec(l)?.[0] ?? '';
  const fileIndent = indentOf(curLines[at]);
  const modelIndent = indentOf(oldLines[0]);
  let replacement = String(newString);
  if (fileIndent !== modelIndent) {
    replacement = replacement.split('\n').map((l) => {
      if (!l.trim()) return l;
      return l.startsWith(modelIndent)
        ? fileIndent + l.slice(modelIndent.length)
        : fileIndent + l.trimStart();
    }).join('\n');
  }
  return { anchor, replacement, line: at + 1 };
}

/* ---------------- deterministic local intents ---------------- */

/**
 * Plain local asks that need no model at all. Strict patterns only:
 * a build/edit/research ask never matches, and anything with a
 * second clause ("...and fix it") falls through to the model path.
 * Returns { kind, command } for the caller to run locally, or null.
 */
export function parseLocalIntent(prompt) {
  const s = String(prompt ?? '').trim().replace(/\s+/g, ' ');
  if (!s || s.length > 120) return null;
  if (/\b(and|then|fix|change|edit|write|create|build|add|remove|delete|commit|push|explain why)\b/i.test(s)) return null;
  const ask = s.replace(/^(please |can you |could you |just |hey[, ]+|yo[, ]+)/i, '')
    .replace(/[,?.! ]+just tell me[?.!]?$/i, '').replace(/[?.!]+$/, '').trim();
  if (/^(what('s| is) )?(the )?git status( of (this|the) (repo|project|folder))?$/i.test(ask)
    || /^git status$/i.test(ask) || /^show (me )?(the )?git status$/i.test(ask)) {
    return { kind: 'git-status', command: 'git status --short --branch' };
  }
  if (/^(show (me )?(the )?)?git diff( stat)?$/i.test(ask)
    || /^what('s| is| changed| did i change)( in (the|this) (repo|project))?$/i.test(ask)) {
    return { kind: 'git-diff', command: 'git diff --stat && git diff --cached --stat' };
  }
  if (/^(show (me )?(the )?)?(git log|recent commits|last \d+ commits)$/i.test(ask)) {
    return { kind: 'git-log', command: 'git log --oneline -10' };
  }
  if (/^(list|show)( me)? (the )?files( (in|here|in this (folder|project|repo)))?$/i.test(ask)
    || /^what files are (here|in this (folder|project|repo))$/i.test(ask)
    || /^ls$/i.test(ask)) {
    return { kind: 'list-files', command: 'ls -la' };
  }
  if (/^run (the )?tests?$/i.test(ask) || /^run (the )?test suite$/i.test(ask)) {
    return { kind: 'run-tests', command: null };
  }
  if (/^what (node|nodejs) version( is (this|installed))?$/i.test(ask) || /^node (-v|--version)$/i.test(ask)) {
    return { kind: 'node-version', command: 'node -v && npm -v' };
  }
  if (/^(what('s| is) )?(the )?(current )?(working )?(directory|folder|pwd)$/i.test(ask) || /^pwd$/i.test(ask)) {
    return { kind: 'pwd', command: 'pwd' };
  }
  return null;
}

/* ---------------- first-failure extraction ---------------- */

/**
 * Reduce test output to the first failure: file:line, test name,
 * expected/actual. The model fixes from 6 lines instead of
 * re-reading a 400-line dump (and drifting to a new runner).
 */
export function firstFailureExtract(output) {
  const text = String(output ?? '');
  if (!/fail|error|✗|not ok/i.test(text)) return null;
  const lines = text.split('\n');
  const keep = [];
  const failAt = lines.findIndex((l) =>
    /^\s*(✗|×|not ok|FAIL\b|FAILED\b)|AssertionError|assert\.|expected .* to (be|equal)/i.test(l));
  if (failAt === -1) return null;
  for (let i = Math.max(0, failAt - 1); i < Math.min(lines.length, failAt + 8) && keep.length < 8; i++) {
    const l = lines[i].trim();
    if (l) keep.push(l.slice(0, 200));
  }
  const loc = /([\w./-]+\.(?:mjs|cjs|js|ts|py|rs|go)):(\d+)/.exec(text.slice(text.indexOf(lines[failAt])));
  const summary = /(\d+) (?:pass|passed)[^\n]*?(\d+) (?:fail|failed)/i.exec(text)
    || /tests?\s+(\d+) passed[^\n]*?(\d+) failed/i.exec(text);
  return {
    location: loc ? `${loc[1]}:${loc[2]}` : null,
    lines: keep,
    summary: summary ? `${summary[1]} passed, ${summary[2]} failed` : null,
  };
}

export function firstFailureNote(output) {
  const f = firstFailureExtract(output);
  if (!f) return '';
  return `\n[first failure${f.location ? ' ' + f.location : ''}${f.summary ? ' · ' + f.summary : ''}] `
    + f.lines.join(' | ')
    + '\nFix this one first; do not switch test runners.';
}

/* ---------------- error taxonomy counters ---------------- */

export const ERROR_CLASSES = [
  'invalid-args', 'tool-format', 'truncation', 'refusal', 'empty',
  'queue-timeout', 'quota', 'network', 'read-miss', 'edit-anchor',
  'import', 'test-failure', 'loop', 'other',
];

export function classifyToolError(result) {
  const s = String(result ?? '');
  if (/INVALID_ARGS|must be a string|must be an? (object|array|number|boolean)/i.test(s)) return 'invalid-args';
  if (/old_string was not found/i.test(s)) return 'edit-anchor';
  if (/imports? .* does not (resolve|export)|ERR_MODULE_NOT_FOUND|Cannot find module/i.test(s)) return 'import';
  if (/not found|No matches|does not exist/i.test(s)) return 'read-miss';
  if (/Unknown tool/i.test(s)) return 'tool-format';
  if (/AssertionError|not ok|✗|\bfail(?:ed|ure)?\b/i.test(s)) return 'test-failure';
  return null;
}

export class ErrorTaxonomy {
  constructor(state = {}) {
    this.counts = {};
    for (const k of ERROR_CLASSES) this.counts[k] = Number(state?.[k]) || 0;
  }
  record(cls) {
    if (!cls) return;
    this.counts[ERROR_CLASSES.includes(cls) ? cls : 'other'] += 1;
  }
  recordResult(result) { this.record(classifyToolError(result)); }
  top(n = 5) {
    return Object.entries(this.counts).filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1]).slice(0, n)
      .map(([k, v]) => `${k}×${v}`).join(', ');
  }
  toJSON() { return { ...this.counts }; }
}

/* ---------------- big-model planner discipline ---------------- */

/**
 * The 100B+ rungs (GLM-Steam-320B clean, demigod-goliath-120b
 * demoted until re-probed clean) are planners/reviewers only:
 * one short structured plan up front, heretic 31-35B executes,
 * deterministic verifier checks. Never burn a 2-minute big-model
 * step on trivial asks, tool formatting, or a plan already cached
 * for the same task shape.
 */
export function bigModelUse({ paramsB = null, routeClass = 'balanced', taskKind = '', trivial = false } = {}) {
  if (!paramsB || paramsB < 100) return { use: 'driver', reason: 'not a 100B+ rung' };
  if (trivial || routeClass === 'fast') {
    return { use: 'skip', reason: 'trivial/fast task never burns a 100B+ step' };
  }
  if (/format|rename|typo|one[- ]line/i.test(taskKind)) {
    return { use: 'skip', reason: 'formatting work goes to the fast rungs' };
  }
  return { use: 'planner', reason: '100B+ plans/reviews only; heretic executes' };
}

/** Short structured plan the big model must return; parsed locally. */
export const PLAN_SCHEMA_HINT =
  'Reply with ONLY a JSON array of 2-6 steps, each {"step":"<verb phrase>","files":["<path>"],"check":"<command or none>"}. No prose.';

export function parseStructuredPlan(text) {
  const s = String(text ?? '');
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start === -1 || end <= start) return null;
  try {
    const arr = JSON.parse(s.slice(start, end + 1));
    if (!Array.isArray(arr) || !arr.length || arr.length > 12) return null;
    const steps = arr.map((x) => ({
      step: String(x?.step ?? x?.title ?? '').trim().slice(0, 160),
      files: Array.isArray(x?.files) ? x.files.map(String).slice(0, 8) : [],
      check: String(x?.check ?? 'none').slice(0, 120),
    })).filter((x) => x.step);
    return steps.length ? steps : null;
  } catch { return null; }
}

export function planCacheKey(prompt, fileList = []) {
  const norm = String(prompt ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const files = [...fileList].sort().join(',');
  return createHash('sha256').update(norm + '\n' + files).digest('hex').slice(0, 16);
}

export class PlanCache {
  constructor({ max = 32 } = {}) { this.max = max; this.map = new Map(); }
  get(key) { return this.map.get(key) ?? null; }
  set(key, plan) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(key, plan);
  }
}

/**
 * Per-size sampling: big models plan at low temperature with a
 * short cap (a plan is 200 tokens, not 2000); executors get room
 * for a full chunk; small models get tight caps so truncation is
 * a salvageable chunk, not a lost step.
 */
export function modelParamsFor({ paramsB = null, role = 'driver' } = {}) {
  if (role === 'planner' || (paramsB && paramsB >= 100)) {
    return { temperature: 0.2, maxTokens: 512, topP: 0.9 };
  }
  if (paramsB && paramsB <= 8) return { temperature: 0.3, maxTokens: 1024, topP: 0.9 };
  if (paramsB && paramsB <= 40) return { temperature: 0.4, maxTokens: 2048, topP: 0.95 };
  return { temperature: 0.5, maxTokens: 4096, topP: 0.95 };
}
