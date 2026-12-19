/**
 * First-attempt success (J, 2026-12-18): "error trying to text
 * model back, third attempt, should be good on first."
 *
 * Why attempt 1/2 fail on small models, audited: tool JSON slips
 * (single quotes, trailing commas, unquoted keys, Python
 * True/None, missing closing brace), empty replies, truncation
 * from oversized context/chunk, refusal, queue timeout, schema
 * arg shapes. Fixes here are local, no extra model round trip:
 *  - salvageToolJson: grammar-ish repair of near-JSON tool bodies;
 *  - route health scoring: routes that answer clean first try
 *    rank ahead of routes that keep failing, per task kind;
 *  - attempt metrics: first-attempt success rate per route/task,
 *    retries only for genuine outage;
 *  - context right-sizing per route class.
 */

const WRITE_TOOLS = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch']);

/**
 * Repair near-JSON into parsed JSON, or null. Handles single
 * quotes, trailing commas, unquoted keys, Python literals,
 * smart quotes, and a missing closing brace/bracket tail.
 * Never repairs a truncated write: a cut-off content value must
 * not land as a broken file (caller flags truncation instead).
 */
export function salvageToolJson(text, { toolName = '' } = {}) {
  let s = String(text ?? '').trim()
    .replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
    .replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'");
  const start = s.indexOf('{');
  if (start === -1) return null;
  s = s.slice(start);
  const attempts = [s];
  let repaired = s
    .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":')
    .replace(/:\s*'([^']*)'/g, ': "$1"')
    .replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\bNone\b/g, 'null')
    .replace(/,\s*([}\]])/g, '$1');
  attempts.push(repaired);
  // Missing closing tail: balance braces/brackets outside strings.
  let depth = 0; let inStr = false; let esc = false; const stack = [];
  for (const ch of repaired) {
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') inStr = !inStr;
    if (inStr) continue;
    if (ch === '{' || ch === '[') { stack.push(ch); depth += 1; }
    if (ch === '}' || ch === ']') { stack.pop(); depth -= 1; }
  }
  if (!inStr && stack.length && !WRITE_TOOLS.has(toolName)) {
    attempts.push(repaired + stack.reverse().map((c) => (c === '{' ? '}' : ']')).join(''));
  }
  for (const candidate of attempts) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === 'object') return value;
    } catch { /* next repair */ }
  }
  return null;
}

/** Classify why an attempt failed, for metrics and plain status. */
export function classifyAttemptFailure(errorOrText) {
  const s = String(errorOrText?.message ?? errorOrText ?? '').toLowerCase();
  if (/refus/.test(s)) return 'refusal';
  if (/truncat|cut off|token limit/.test(s)) return 'truncation';
  if (/invalid tool|tool call|parse|json|schema|invalid_args/.test(s)) return 'tool-format';
  if (/empty|no usable|nothing usable/.test(s)) return 'empty';
  if (/queue|timeout|timed out|stall/.test(s)) return 'queue-timeout';
  if (/quota|rate|429|402/.test(s)) return 'quota';
  if (/network|fetch failed|econn|socket/.test(s)) return 'network';
  return 'other';
}

/**
 * Route health: exponentially-decayed first-attempt success per
 * route+task kind. Score in [0,1]; unseen routes sit at 0.5 so
 * exploration still happens, proven routes rank first, chronic
 * failures sink. Persistable as plain JSON.
 */
export class RouteHealth {
  constructor(state = {}) {
    this.routes = state.routes && typeof state.routes === 'object' ? state.routes : {};
  }

  key(route, taskKind = 'general') { return `${taskKind}:${route}`; }

  record(route, { taskKind = 'general', ok = false, firstAttempt = false, latencyMs = null, failureKind = '' } = {}) {
    const key = this.key(route, taskKind);
    const r = this.routes[key] ??= { attempts: 0, firstOk: 0, ok: 0, failures: {}, latencyEmaMs: null, score: 0.5 };
    r.attempts += 1;
    if (ok) r.ok += 1;
    if (ok && firstAttempt) r.firstOk += 1;
    if (!ok && failureKind) r.failures[failureKind] = (r.failures[failureKind] || 0) + 1;
    if (Number.isFinite(latencyMs)) {
      r.latencyEmaMs = r.latencyEmaMs === null ? latencyMs : Math.round(r.latencyEmaMs * 0.7 + latencyMs * 0.3);
    }
    // Decay toward recent form: each outcome moves score 25%.
    const outcome = ok ? (firstAttempt ? 1 : 0.7) : 0;
    r.score = Math.round((r.score * 0.75 + outcome * 0.25) * 1000) / 1000;
    return r;
  }

  score(route, taskKind = 'general') {
    return this.routes[this.key(route, taskKind)]?.score
      ?? this.routes[this.key(route, 'general')]?.score ?? 0.5;
  }

  /** Rank route labels best-first; stable for equal scores. */
  rank(routes, taskKind = 'general') {
    return [...routes].map((route, i) => ({ route, i, score: this.score(route, taskKind) }))
      .sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.route);
  }

  firstAttemptRate(route = null, taskKind = null) {
    let attempts = 0; let firstOk = 0;
    for (const [key, r] of Object.entries(this.routes)) {
      if (route && !key.endsWith(`:${route}`)) continue;
      if (taskKind && !key.startsWith(`${taskKind}:`)) continue;
      attempts += r.attempts; firstOk += r.firstOk;
    }
    return attempts ? { attempts, firstOk, rate: Math.round((firstOk / attempts) * 1000) / 1000 } : { attempts: 0, firstOk: 0, rate: null };
  }

  toJSON() { return { routes: this.routes }; }
  static fromJSON(state) { return new RouteHealth(state && typeof state === 'object' ? state : {}); }
}

/** Attempt metrics for one benchmark/turn set. */
export function attemptMetrics(records = []) {
  const byRoute = {};
  let firstOk = 0;
  for (const r of records) {
    const route = r.route || 'unknown';
    byRoute[route] ??= { attempts: 0, firstOk: 0, failures: {} };
    byRoute[route].attempts += 1;
    if (r.ok && r.attempt === 1) { byRoute[route].firstOk += 1; firstOk += 1; }
    if (!r.ok) {
      const kind = r.failureKind || classifyAttemptFailure(r.error || '');
      byRoute[route].failures[kind] = (byRoute[route].failures[kind] || 0) + 1;
    }
  }
  const total = records.length;
  return {
    total, firstOk,
    firstAttemptRate: total ? Math.round((firstOk / total) * 1000) / 1000 : null,
    byRoute,
  };
}

/**
 * Right-size context/chunk per route class so attempt 1 does not
 * truncate: small text-protocol routes get a tighter prompt and
 * chunk; flagship/native routes carry more.
 */
export function contextBudgetForRoute(route = '') {
  const s = String(route).toLowerCase();
  if (/320b|405b|120b|flagship/.test(s)) return { promptChars: 24_000, chunkChars: 2000, maxToolsPerReply: 4 };
  if (/31b|35b|heretic|skyfall/.test(s)) return { promptChars: 16_000, chunkChars: 2000, maxToolsPerReply: 3 };
  if (/8b|7b|small|mini/.test(s)) return { promptChars: 8_000, chunkChars: 1200, maxToolsPerReply: 1 };
  return { promptChars: 12_000, chunkChars: 1600, maxToolsPerReply: 2 };
}

/** Constrained tool-format example injected for small routes. */
export const TOOL_FORMAT_EXAMPLE =
  'Reply with ONE tool call exactly like: <tool_call>{"name":"read_file","args":{"path":"src/app.mjs"}}</tool_call> — double quotes, no trailing commas, no prose inside the block.';
