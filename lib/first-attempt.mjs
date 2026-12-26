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

/** Insert commas between adjacent values: {"a":1 "b":2}, ["a" "b"]. */
function insertMissingCommas(s) {
  let out = '';
  let prev = ''; // last significant char written
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') {
      // A string right after a value end is the next key/item.
      if (prev && /[}\]"0-9]/.test(prev)) out += ',';
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === '\\') { j += 2; continue; }
        if (s[j] === '"') { j++; break; }
        j++;
      }
      out += s.slice(i, j);
      prev = '"';
      i = j - 1;
      continue;
    }
    if ((ch === '{' || ch === '[') && prev && /[}\]"0-9]/.test(prev)) out += ',';
    // [1 2 3]: digit after digit with only whitespace between.
    if (/[0-9]/.test(ch) && /[0-9]/.test(prev) && /\s$/.test(out)) out += ',';
    out += ch;
    if (!/\s/.test(ch)) prev = ch;
  }
  return out;
}

/**
 * How JSON text was cut off, or null when it is balanced:
 * 'in-string' (stopped mid-value — the content itself is partial,
 * never execute), 'missing-tail' (values complete, only closing
 * braces/brackets gone — salvageable for non-write tools).
 */
export function truncationKind(text) {
  const s = String(text ?? '');
  let inString = false;
  let esc = false;
  const stack = [];
  for (const ch of s) {
    if (inString) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  if (inString) return 'in-string';
  return stack.length ? 'missing-tail' : null;
}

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
  // String-aware repair: tokenize string literals first and apply
  // key/True/None/comma fixes only OUTSIDE them, so a write payload
  // containing "True, }" or an apostrophe is never silently
  // corrupted by the repair that was meant to save the step.
  const parts = [];
  {
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < s.length) {
          if (s[j] === '\\') { j += 2; continue; }
          if (s[j] === ch) break;
          j += 1;
        }
        const raw = s.slice(i, Math.min(j + 1, s.length));
        // Single-quoted value -> JSON string, escaping inner doubles.
        parts.push(ch === "'"
          ? '"' + raw.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"') + '"'
          : raw);
        i = j + 1;
      } else {
        let j = i;
        while (j < s.length && s[j] !== '"' && s[j] !== "'") j += 1;
        parts.push(s.slice(i, j)
          // {name="x"} and {name: "x"}: unquoted key, either separator.
          .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*[:=]/g, '$1"$2":')
          // {"name"="x"}: quoted key, equals separator (this segment
          // sits between two string parts, so a leading = is syntax,
          // never content).
          .replace(/^(\s*)=/, '$1:')
          // Semicolon separators: {"a":1;"b":2}. Outside strings a
          // semicolon has no JSON meaning, so it can only be a comma
          // the model wrote in another dialect.
          .replace(/;/g, ',')
          .replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\bNone\b/g, 'null')
          // JS literals JSON has no spelling for: undefined/NaN/
          // Infinity mean "no value" here, i.e. null, which the
          // schema gate then drops or defaults.
          .replace(/\bundefined\b/g, 'null').replace(/-?\bNaN\b/g, 'null')
          .replace(/-?\bInfinity\b/g, 'null')
          // Unquoted string value: {path: src/app.mjs}. One token of
          // path-ish characters before a comma/brace; literals and
          // numbers already handled above stay bare.
          .replace(/:\s*((?:https?|ftp):\/\/[^\s,}\]]+)(?=\s*[,}\]])/g, ':"$1"')
          .replace(/:\s*([A-Za-z][A-Za-z0-9_./~-]*)(?=\s*[,}\]])/g,
            (m, v) => (['true', 'false', 'null'].includes(v) ? m : `:"${v}"`))
          .replace(/,\s*([}\]])/g, '$1'));
        i = j;
      }
    }
  }
  let repaired = parts.join('');
  attempts.push(repaired);
  // Missing commas: {"name":"read_file" "args":{...}}, ["a" "b"],
  // [{"a":1} {"b":2}]. String-aware scan: a value-start token right
  // after a value-end token (only whitespace between) gets the comma
  // the model dropped. Content strings are single tokens, so text
  // inside them is never touched.
  const commaFixed = insertMissingCommas(repaired);
  if (commaFixed !== repaired) {
    attempts.push(commaFixed);
    repaired = commaFixed;
  }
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
 * failures sink. Persistable as plain JSON. Scores decay back
 * toward neutral 0.5 with a 30-minute half-life (see
 * effectiveScore), and compositeScore folds in live queue/eta
 * and recorded latency so lib/failover.mjs can reorder the
 * actual walk, not just report a ranking.
 */
export const ROUTE_HEALTH_HALF_LIFE_MS = 30 * 60 * 1000;
/** Audit 461: a sample past this is slow; two in a row demote the
 *  backend behind an idle Horde rung until a fresh fast sample or
 *  the demotion window expires. Samples persist with route health,
 *  so a restart does not re-pay the stale 3s seed (live 27.1s). */
export const SLOW_SAMPLE_MS = 15_000;
export const SLOW_DEMOTE_SAMPLES = 2;
export const SLOW_DEMOTE_TTL_MS = 30 * 60_000;
const LATENCY_SAMPLE_CAP = 12;
/** Audit 466: an exact-tool failure in a production turn (invalid
 *  tool calls after the correction retry) demotes the route below
 *  exact-pass rungs for this long, persisted in route health so a
 *  restart / second process does not forget it and re-seat a weak
 *  idle rung high. A later exact pass (a reply carrying a valid
 *  tool call) restores it at once; expiry also restores, so a
 *  repaired worker is never buried forever. Static demotions
 *  (HORDE_DEMOTED_ORDER, audit 465) are separate and unchanged. */
export const EXACT_TOOL_DEMOTE_TTL_MS = 6 * 60 * 60_000;

function freshSamples(entry, at) {
  if (!Array.isArray(entry?.latencySamples)) return [];
  return entry.latencySamples
    .filter((x) => Number.isFinite(x?.ms) && Number.isFinite(x?.at) && at - x.at <= SLOW_DEMOTE_TTL_MS && x.at <= at)
    .map((x) => ({ ms: Math.round(x.ms), at: x.at }))
    .sort((a, b) => a.at - b.at);
}
function p50Of(samples) {
  const sorted = samples.map((x) => x.ms).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
function demotedFromSamples(samples) {
  if (samples.length < SLOW_DEMOTE_SAMPLES) return false;
  return samples.slice(-SLOW_DEMOTE_SAMPLES).every((x) => x.ms > SLOW_SAMPLE_MS);
}
/** Audit 472 provisional: the latest fresh sample alone is slow.
 *  One >15s sample used to keep the front until a second slow
 *  sample paid the same latency again (live Inferway 17s vs idle
 *  Horde 5.5-6.6s). Provisional demotion is narrower than the
 *  two-sample demotion: behind an eta-0 idle Horde only (see
 *  demoteSlowInferway), same TTL, a fresh fast success restores
 *  at once because the latest sample is then fast. */
function provisionalFromSamples(samples) {
  return samples.length > 0 && samples[samples.length - 1].ms > SLOW_SAMPLE_MS;
}

export class RouteHealth {
  constructor(state = {}, { now = Date.now, halfLifeMs = ROUTE_HEALTH_HALF_LIFE_MS } = {}) {
    this.routes = state.routes && typeof state.routes === 'object' ? state.routes : {};
    this.now = typeof now === 'function' ? now : Date.now;
    this.halfLifeMs = Number(halfLifeMs) > 0 ? Number(halfLifeMs) : ROUTE_HEALTH_HALF_LIFE_MS;
  }

  key(route, taskKind = 'general') { return `${taskKind}:${route}`; }

  /** Stored entry for route+task kind, falling back to 'general'. */
  entry(route, taskKind = 'general') {
    return this.routes[this.key(route, taskKind)]
      ?? (taskKind !== 'general' ? this.routes[this.key(route, 'general')] : undefined)
      ?? null;
  }

  /** True when any outcome is recorded for this route+task kind. */
  hasEvidence(route, taskKind = 'general') {
    return (this.entry(route, taskKind)?.attempts ?? 0) > 0;
  }

  /** 1 = just recorded, 0.5 = one half-life old, -> 0 as it stales.
   *  Entries persisted before updatedAt existed read as fresh. */
  freshness(entry, at = this.now()) {
    if (!entry) return 0;
    if (!Number.isFinite(entry.updatedAt)) return 1;
    const age = Math.max(0, at - entry.updatedAt);
    return 0.5 ** (age / this.halfLifeMs);
  }

  /** Score decayed toward neutral 0.5 by evidence age: stale
   *  health neither pins a dead route first nor buries a revived
   *  one at the back. */
  effectiveScore(route, taskKind = 'general', at = this.now()) {
    const entry = this.entry(route, taskKind);
    if (!entry) return 0.5;
    const base = Number.isFinite(entry.score) ? entry.score : 0.5;
    return 0.5 + (base - 0.5) * this.freshness(entry, at);
  }

  record(route, { taskKind = 'general', ok = false, firstAttempt = false, latencyMs = null, waitMs = null, failureKind = '', etaSeconds = null, queued = null, at = null, exactTool = null } = {}) {
    const when = Number.isFinite(at) ? at : this.now();
    const key = this.key(route, taskKind);
    const r = this.routes[key] ??= { attempts: 0, firstOk: 0, ok: 0, failures: {}, latencyEmaMs: null, etaEmaSeconds: null, queuedEma: null, score: 0.5, updatedAt: null };
    // Stale evidence fades before the new outcome lands, so one
    // fresh failure can demote a long-dead former winner instead
    // of it coasting on an hour-old score.
    if (Number.isFinite(r.updatedAt)) {
      r.score = Math.round((0.5 + (r.score - 0.5) * this.freshness(r, when)) * 1000) / 1000;
    }
    r.attempts += 1;
    if (ok) r.ok += 1;
    if (ok && firstAttempt) r.firstOk += 1;
    if (!ok && failureKind) r.failures[failureKind] = (r.failures[failureKind] || 0) + 1;
    if (Number.isFinite(latencyMs)) {
      r.latencyEmaMs = r.latencyEmaMs === null ? latencyMs : Math.round(r.latencyEmaMs * 0.7 + latencyMs * 0.3);
      // Observed samples for p50/demotion (audit 461): successes at
      // any speed, plus slow non-answers (no reply inside the slow
      // line is latency evidence). A fast failure (429 in 500ms) is
      // NOT a fast sample and must never clear a demotion.
      if (ok || latencyMs > SLOW_SAMPLE_MS) {
        if (!Array.isArray(r.latencySamples)) r.latencySamples = [];
        r.latencySamples.push({ ms: Math.round(latencyMs), at: when });
        if (r.latencySamples.length > LATENCY_SAMPLE_CAP) {
          r.latencySamples.splice(0, r.latencySamples.length - LATENCY_SAMPLE_CAP);
        }
      }
    }
    if (Number.isFinite(waitMs) && waitMs >= 0) {
      r.waitEmaMs = r.waitEmaMs === null || r.waitEmaMs === undefined
        ? Math.round(waitMs)
        : Math.round(r.waitEmaMs * 0.6 + waitMs * 0.4);
    }
    if (Number.isFinite(etaSeconds) && etaSeconds >= 0) {
      r.etaEmaSeconds = r.etaEmaSeconds === null ? etaSeconds : Math.round((r.etaEmaSeconds * 0.6 + etaSeconds * 0.4) * 10) / 10;
    }
    if (Number.isFinite(queued) && queued >= 0) {
      r.queuedEma = r.queuedEma === null ? queued : Math.round((r.queuedEma * 0.6 + queued * 0.4) * 10) / 10;
    }
    // Decay toward recent form: each outcome moves score 25%.
    const outcome = ok ? (firstAttempt ? 1 : 0.7) : 0;
    r.score = Math.round((r.score * 0.75 + outcome * 0.25) * 1000) / 1000;
    r.updatedAt = when;
    if (exactTool === 'fail' || exactTool === 'pass') {
      r.exactTool = exactTool === 'fail'
        ? { status: 'fail', at: when, until: when + EXACT_TOOL_DEMOTE_TTL_MS }
        : { status: 'pass', at: when, until: null };
    }
    return r;
  }

  /** Fresh observed latency samples for one route, oldest first. */
  latencySamples(route, taskKind = 'general', at = this.now()) {
    const entry = this.entry(route, taskKind);
    return freshSamples(entry, at);
  }

  /** Observed p50 latency, or null cold/stale. Upper median, so
   *  [3s, 27s] reads 27s, not an EMA-flattered ~10s. Entries
   *  persisted before samples existed fall back to a fresh EMA. */
  latencyP50Ms(route, taskKind = 'general', at = this.now()) {
    const samples = this.latencySamples(route, taskKind, at);
    if (samples.length) return p50Of(samples);
    const entry = this.entry(route, taskKind);
    if (entry && Number.isFinite(entry.latencyEmaMs)
      && (!Number.isFinite(entry.updatedAt) || at - entry.updatedAt <= SLOW_DEMOTE_TTL_MS)) {
      return Math.round(entry.latencyEmaMs);
    }
    return null;
  }

  /** Samples merged across every id of one provider: the two
   *  Inferway ids are one backend, so alias evidence counts once
   *  toward the same demotion, never as a fresh front rung. */
  providerLatencySamples(provider, at = this.now()) {
    const out = [];
    for (const [key, entry] of Object.entries(this.routes)) {
      const route = key.slice(key.indexOf(':') + 1);
      if (route.startsWith(`${provider}/`)) out.push(...freshSamples(entry, at));
    }
    return out.sort((a, b) => a.at - b.at);
  }

  providerLatencyP50Ms(provider, at = this.now()) {
    const samples = this.providerLatencySamples(provider, at);
    return samples.length ? p50Of(samples) : null;
  }

  /** True after SLOW_DEMOTE_SAMPLES consecutive slow samples, until
   *  a fresh fast (<= slow line) success or TTL expiry. */
  slowDemoted(route, taskKind = 'general', at = this.now()) {
    return demotedFromSamples(this.latencySamples(route, taskKind, at));
  }

  providerSlowDemoted(provider, at = this.now()) {
    return demotedFromSamples(this.providerLatencySamples(provider, at));
  }

  /** One fresh slow sample (latest), alias ids merged. */
  providerSlowProvisional(provider, at = this.now()) {
    return provisionalFromSamples(this.providerLatencySamples(provider, at));
  }

  /** Latest exact-tool event for a route across task kinds (the
   *  verdict is about the model's tool format, not the task), or
   *  null. Latest event wins, so a pass after a fail restores. */
  exactToolEvent(route) {
    let best = null;
    for (const [key, entry] of Object.entries(this.routes)) {
      if (!key.endsWith(`:${route}`)) continue;
      const ev = entry?.exactTool;
      if (!ev || (ev.status !== 'fail' && ev.status !== 'pass') || !Number.isFinite(ev.at)) continue;
      if (!best || ev.at > best.at) best = ev;
    }
    return best;
  }

  /** True while a persisted exact-tool failure is unexpired and
   *  no later exact pass restored the route. */
  exactToolDemoted(route, at = this.now()) {
    const ev = this.exactToolEvent(route);
    return Boolean(ev && ev.status === 'fail' && Number.isFinite(ev.until) && ev.until > at);
  }

  exactToolPassed(route) {
    return this.exactToolEvent(route)?.status === 'pass';
  }

  score(route, taskKind = 'general') {
    return this.effectiveScore(route, taskKind);
  }

  /**
   * Ordering score for one route in a live walk: decayed
   * first-attempt health minus queue/latency penalties. Live
   * eta/queued from the catalogue win; stored EMAs are the
   * fallback and fade with freshness, as does the latency
   * penalty, so an old slow queue cannot demote a route that is
   * idle now. Penalties are bounded (queue <= 0.4, latency
   * <= 0.2): they reorder siblings, never outweigh repeated
   * first-attempt failure on their own.
   */
  compositeScore(route, taskKind = 'general', { etaSeconds = null, queued = null, at = null } = {}) {
    const when = Number.isFinite(at) ? at : this.now();
    const entry = this.entry(route, taskKind);
    const fresh = this.freshness(entry, when);
    let score = this.effectiveScore(route, taskKind, when);
    const eta = Number.isFinite(etaSeconds) && etaSeconds >= 0
      ? etaSeconds
      : (Number.isFinite(entry?.etaEmaSeconds) ? entry.etaEmaSeconds * fresh : null);
    const queue = Number.isFinite(queued) && queued >= 0
      ? queued
      : (Number.isFinite(entry?.queuedEma) ? entry.queuedEma * fresh : null);
    let queuePenalty = 0;
    if (eta !== null) queuePenalty += Math.min(0.35, Math.max(0, eta - 15) / 600);
    if (queue !== null) queuePenalty += Math.min(0.15, queue * 0.001);
    score -= Math.min(0.4, queuePenalty);
    if (Number.isFinite(entry?.latencyEmaMs)) {
      score -= fresh * Math.min(0.2, Math.max(0, entry.latencyEmaMs - 20_000) / 300_000);
    }
    // Recent measured route wait: a route that just waited minutes ranks
    // behind a responsive one instead of a fixed list order.
    if (Number.isFinite(entry?.waitEmaMs)) {
      score -= fresh * Math.min(0.3, Math.max(0, entry.waitEmaMs - 5_000) / 120_000);
    }
    return Math.round(score * 1000) / 1000;
  }

  /** Rank route labels best-first; stable for equal scores. */
  rank(routes, taskKind = 'general') {
    return [...routes].map((route, i) => ({ route, i, score: this.score(route, taskKind) }))
      .sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.route);
  }

  /** Order routes by recent measured wait first, then health score. */
  orderByRecentWait(routes, taskKind = 'general') {
    const waitOf = (route) => {
      const e = this.entry(route, taskKind);
      return Number.isFinite(e?.waitEmaMs) ? e.waitEmaMs : Infinity;
    };
    return [...routes].map((route, i) => ({ route, i, wait: waitOf(route), score: this.score(route, taskKind) }))
      .sort((a, b) => a.wait - b.wait || b.score - a.score || a.i - b.i).map((x) => x.route);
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
  static fromJSON(state, opts) { return new RouteHealth(state && typeof state === 'object' ? state : {}, opts); }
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
