/**
 * Route gate before a live slice run.
 *
 * A route proves it can do the actual job: one reply carrying valid
 * write_file + edit_file + test tool calls (parsed, arguments checked).
 * The old toy gate (sumTo + DONE sentinel, fastest wins, all candidates
 * probed in parallel) locked the lease onto routes that narrate instead
 * of calling tools and parallel-burned shared provider pools.
 *
 * Cap-aware: probe sequentially, one route per provider first, stop as
 * soon as enough routes pass; widen to the rest only when too few pass.
 * Scoring is tool validity first, latency last.
 */

export const ROUTE_GATE_TIMEOUT_MS = 60_000;
export const ROUTE_GATE_MAX_TOKENS = 600;
export const ROUTE_GATE_SENTINEL = 'done';
export const ROUTE_GATE_NEEDED_PASSERS = 2;
export const ROUTE_GATE_PROMPT = [
  'Tool protocol probe. In ONE reply, send exactly these three tool calls, nothing else:',
  '1. write_file with path ".termux-code/gate-probe.mjs" and content "export const probe = () => 1;\\n"',
  '2. edit_file on ".termux-code/gate-probe.mjs" replacing "=> 1" with "=> 2" (old_string/new_string)',
  '3. run_tests with command "node --test .termux-code/gate-probe.mjs" (or bash with that command)',
  'Use <tool_call>{"name":"...","args":{...}}</tool_call> blocks with exact argument names. No prose, no code fences.',
].join('\n');

/** A text-only route can still be a gate candidate when it speaks the text
 *  tool protocol. AbliteratedAI's two trial models write real files through
 *  text tool calls, so they stay in the gate; other chat-only routes do not. */
export function gateCandidateAllowed(model) {
  if (!model || typeof model !== 'object') return false;
  const provider = String(model.provider ?? '').trim().toLowerCase();
  const id = String(model.id ?? '').trim();
  const textOnly = model.tools === false || /particle-1|nemotron-3\.5-lightning|nemotron-3-ultra/.test(id);
  if (!textOnly) return true;
  if (provider === 'horde') return true;
  // Inferway Qwen uncensored proved live tool/coding/refusal
  // (2026-12-31) through the text tool protocol; seat it in the gate.
  if (provider === 'inferway' && /qwen.*uncensored/i.test(id)) return true;
  return provider === 'abliteratedai'
    && (id === 'deepseek-v4.1-flash-abliterated' || id === 'glm-5.3-flash-abliterated');
}

/** True when the reply ends with the done sentinel. */
export function hasDoneSentinel(text) {
  return /\bdone\s*[.!]?$/i.test(String(text ?? '').trim());
}

const callName = (c) => String(c?.name || c?.function?.name || '');
const callArgs = (c) => {
  const raw = c?.args ?? c?.function?.arguments ?? {};
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
  return raw && typeof raw === 'object' ? raw : {};
};

/**
 * Score a probe reply's tool validity 0..1: valid write_file (path +
 * string content), valid edit_file (path + old/new strings), valid
 * test call (run_tests/bash with a test command). Narrated code with
 * no calls scores 0 however good the prose looks.
 */
export function scoreGateReply(reply) {
  const calls = Array.isArray(reply?.toolCalls) ? reply.toolCalls : [];
  const parts = { write: false, edit: false, test: false };
  for (const c of calls) {
    const name = callName(c);
    const args = callArgs(c);
    if (name === 'write_file' && typeof args.path === 'string' && args.path
      && typeof args.content === 'string' && args.content.trim()) parts.write = true;
    if (name === 'edit_file' && typeof args.path === 'string' && args.path
      && typeof (args.old_string ?? args.oldString) === 'string'
      && typeof (args.new_string ?? args.newString) === 'string') parts.edit = true;
    if ((name === 'run_tests' || name === 'bash')
      && typeof args.command === 'string' && /test|pytest|tsc|cargo|go test/.test(args.command)) parts.test = true;
  }
  const validity = (parts.write ? 0.4 : 0) + (parts.edit ? 0.3 : 0) + (parts.test ? 0.3 : 0);
  return { validity, parts, callCount: calls.length };
}

/** Real status code and error text from a failed probe. */
export function routeFailureText(err, { timedOut = false, timeoutMs = ROUTE_GATE_TIMEOUT_MS } = {}) {
  const raw = String(err?.plainLine || err?.message || err || '').replace(/\s+/g, ' ').trim();
  const code = err?.code && !/^ERR_/.test(String(err.code)) ? String(err.code) : '';
  const match = raw.match(/\b([45]\d{2})\b/);
  const status = Number(err?.status || err?.statusCode || err?.response?.status || (match ? match[1] : 0)) || 0;
  if (timedOut || err?.name === 'AbortError' || err?.name === 'TimeoutError' || err?.kind === 'timeout') {
    return `silent (no reply in ${Math.round(timeoutMs)}ms)`;
  }
  if (!raw && !status) return code ? `error ${code}` : 'unknown error';
  let text = raw || 'unknown error';
  if (status && !new RegExp(`^HTTP\\s+${status}\\b`).test(text)) text = `HTTP ${status}: ${text}`;
  if (code && !text.includes(code)) text += ` [${code}]`;
  return text.length > 220 ? `${text.slice(0, 217)}...` : text;
}

async function probeOne(model, probe, eachMs) {
  const name = `${model?.provider || '?'}/${model?.id || '?'}`;
  const t0 = Date.now();
  const ctl = new AbortController();
  let timedOut = false;
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      try { ctl.abort(new Error('gate timeout')); } catch { /* already aborted */ }
      resolve({ __gateTimedOut: true });
    }, eachMs);
  });
  try {
    const reply = await Promise.race([
      Promise.resolve().then(() => probe(model, ctl.signal)),
      timeout,
    ]);
    if (timer) clearTimeout(timer);
    const ms = Date.now() - t0;
    if (reply?.__gateTimedOut || timedOut) {
      return {
        name, model, ok: false, sentinel: false, validity: 0, ms,
        status: `silent (no reply in ${eachMs}ms)`,
        detail: `silent (no reply in ${eachMs}ms)`,
      };
    }
    if (reply && typeof reply === 'object' && (reply.error || reply.errorCode || reply.code)) {
      const error = reply.error || reply.errorCode || reply.code;
      const detail = routeFailureText(error, { timedOut: false, timeoutMs: eachMs });
      return { name, model, ok: false, sentinel: false, validity: 0, ms, status: detail, detail };
    }
    const text = typeof reply === 'string' ? reply : String(reply?.text ?? '');
    const sentinel = hasDoneSentinel(text);
    const { validity, parts } = scoreGateReply(reply);
    // Pass = a valid write plus at least one of edit/test. Prose-only
    // replies (the narrated-chunks failure) never pass, sentinel or not.
    const ok = parts.write && (parts.edit || parts.test);
    const missing = ['write', 'edit', 'test'].filter((k) => !parts[k]).join('/');
    return {
      name, model, ok, sentinel, validity, parts, ms, status: '200',
      detail: ok
        ? `tool validity ${validity.toFixed(2)} in ${ms}ms`
        : `tool validity ${validity.toFixed(2)} (missing ${missing || 'valid calls'})`,
    };
  } catch (err) {
    if (timer) clearTimeout(timer);
    const ms = Date.now() - t0;
    const detail = routeFailureText(err, { timedOut, timeoutMs: eachMs });
    return { name, model, ok: false, sentinel: false, validity: 0, ms, status: detail, detail };
  }
}

/**
 * Gate candidates sequentially and cap-aware: one per provider first,
 * stop once `neededPassers` pass, widen only if too few pass. Never
 * parallel-burn a shared pool. Rows keep candidate order for probed
 * routes; unprobed routes are reported as skipped, not failed.
 */
export async function runRoutePrecheck(candidates = [], probe = async () => null, {
  perRouteMs = ROUTE_GATE_TIMEOUT_MS,
  timeoutMs = null,
  budgetMs = null,
  neededPassers = ROUTE_GATE_NEEDED_PASSERS,
  prefer = null,
} = {}) {
  const started = Date.now();
  const requested = Number(timeoutMs) > 0 ? Number(timeoutMs) : Number(perRouteMs);
  const capMs = Number(budgetMs) > 0 ? Math.min(Number(budgetMs), ROUTE_GATE_TIMEOUT_MS) : ROUTE_GATE_TIMEOUT_MS;
  const eachMs = Math.max(1, Math.min(capMs, Number.isFinite(requested) && requested > 0 ? requested : ROUTE_GATE_TIMEOUT_MS));
  const list = Array.isArray(candidates) ? candidates : [];
  const needed = Math.max(1, Number(neededPassers) || ROUTE_GATE_NEEDED_PASSERS);
  // Round 1: first route of each provider. Round 2: the rest.
  const seenProviders = new Set();
  const round1 = [];
  const round2 = [];
  for (const model of list) {
    const provider = String(model?.provider || '?');
    if (!seenProviders.has(provider)) { seenProviders.add(provider); round1.push(model); }
    else round2.push(model);
  }
  const rowsByName = new Map();
  let passers = [];
  for (const round of [round1, round2]) {
    for (const model of round) {
      if (passers.length >= needed) break;
      const row = await probeOne(model, probe, eachMs);
      rowsByName.set(row.name, row);
      if (row.ok) passers.push(row);
    }
    if (passers.length >= needed) break;
  }
  const rows = list.map((model) => {
    const name = `${model?.provider || '?'}/${model?.id || '?'}`;
    return rowsByName.get(name) || {
      name, model, ok: false, sentinel: false, validity: 0, ms: 0,
      status: 'skipped (gate already satisfied)', detail: 'skipped: enough routes passed, pool not burned',
      skipped: true,
    };
  });
  passers = rows.filter((r) => r.ok);
  const priority = (r) => {
    if (typeof prefer !== 'function') return 0;
    const n = Number(prefer(r.model));
    return Number.isFinite(n) ? n : 0;
  };
  passers.sort((x, y) => (y.validity - x.validity) || priority(x) - priority(y) || (x.ms - y.ms));
  const chosen = passers[0] || null;
  return { ok: Boolean(chosen), chosen, passers, routes: rows, elapsedMs: Date.now() - started };
}

/** Printed lines: every route with status, ms and validity, then result. */
export function routePrecheckLines(result = {}, { verbose = false } = {}) {
  const rows = Array.isArray(result.routes) ? result.routes : [];
  const rowLine = (r) => `${r.name} · status ${r.status || 'unknown'} · ${r.ms}ms · sentinel ${r.sentinel ? 'yes' : 'no'} · tool validity ${Number(r.validity || 0).toFixed(2)}`;
  if (!result.ok || !result.chosen) {
    return ['All routes unavailable:', ...rows.map((r) => `  ${rowLine(r)}`)];
  }
  const lines = verbose ? rows.map((r) => `  [gate] ${rowLine(r)}`) : [`  [gate] ${rows.filter((r) => r.ok).length}/${rows.length} routes passed tool-validity gate`];
  lines.push(`Route gate: use ${result.chosen.name} (tool validity ${Number(result.chosen.validity || 0).toFixed(2)}, ${result.chosen.ms}ms)`);
  return lines;
}

/**
 * Round 38: the AbliteratedAI public trial is small and shared. Do not spend
 * it on a gate probe; keep its uncapped models as reserved passers so the
 * first real slice request is their gate. A capped/blocked provider is left
 * out. Other routes still pass through the normal real probe.
 */
export function addReservedTrialRoutes(result = {}, models = [], { prefer = null, blocked = new Set() } = {}) {
  const rows = [...(Array.isArray(result.routes) ? result.routes : [])];
  const seen = new Set(rows.map((r) => r?.name).filter(Boolean));
  for (const model of Array.isArray(models) ? models : []) {
    if (!model || String(model.provider || '').trim().toLowerCase() !== 'abliteratedai') continue;
    if (!gateCandidateAllowed(model)) continue;
    const name = `${model.provider || '?'}/${model.id || '?'}`;
    if (seen.has(name)) continue;
    if (blocked?.has?.('abliteratedai') || blocked?.has?.(name)) continue;
    seen.add(name);
    rows.push({
      name, model, ok: true, sentinel: false, ms: 0,
      status: 'reserved for real slice (trial pool not probed)',
      detail: 'real slice request is the gate; probe pool saved',
    });
  }
  const priority = (r) => {
    if (typeof prefer !== 'function') return 0;
    const n = Number(prefer(r.model));
    return Number.isFinite(n) ? n : 0;
  };
  const passers = rows.filter((r) => r.ok).sort((a, b) => priority(a) - priority(b) || a.ms - b.ms);
  const chosen = passers[0] || null;
  return { ...result, ok: Boolean(chosen), chosen, passers, routes: rows };
}
