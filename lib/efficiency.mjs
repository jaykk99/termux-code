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

export function compactDescription(desc, max = 140) {
  const s = String(desc ?? '').trim();
  if (!s) return s;
  const first = s.split(/(?<=[.!?])\s+/)[0];
  const out = first.length >= 24 ? first : s;
  return out.length > max ? out.slice(0, max - 3).trimEnd() + '...' : out;
}

function compactNode(node) {
  if (Array.isArray(node)) return node.map(compactNode);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] = k === 'description' ? compactDescription(v, 100) : compactNode(v);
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
