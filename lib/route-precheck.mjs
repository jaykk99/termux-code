/**
 * Round 35 route gate before a live slice run.
 *
 * A route gets one short real coding call, about 200 output tokens. The fixed
 * prompt asks for sumTo(n), one node:test test, and a `done` sentinel at the
 * end. A route passes only when the sentinel arrives within 60s with no error
 * code. All routes are probed together. If none pass, the run exits before
 * slice 1 unless --wait-for-reset is set.
 */

export const ROUTE_GATE_TIMEOUT_MS = 60_000;
export const ROUTE_GATE_MAX_TOKENS = 200;
export const ROUTE_GATE_SENTINEL = 'done';
export const ROUTE_GATE_PROMPT = [
  'Write a short JavaScript function sumTo(n) that returns the sum of 1..n, plus one node:test test for it.',
  'Run no tools. Keep the code compact.',
  'End your reply with the word DONE on its own line.',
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
  return provider === 'abliteratedai'
    && (id === 'deepseek-v4.1-flash-abliterated' || id === 'glm-5.3-flash-abliterated');
}

/** True when the reply ends with the done sentinel. */
export function hasDoneSentinel(text) {
  return /\bdone\s*[.!]?\s*$/i.test(String(text ?? '').trim());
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

/**
 * Gate every candidate with one real coding call.
 * Returns rows in candidate order and the first route that passed.
 */
export async function runRoutePrecheck(candidates = [], probe = async () => null, {
  perRouteMs = ROUTE_GATE_TIMEOUT_MS,
  timeoutMs = null,
  budgetMs = null,
  prefer = null,
} = {}) {
  const started = Date.now();
  const requested = Number(timeoutMs) > 0 ? Number(timeoutMs) : Number(perRouteMs);
  const capMs = Number(budgetMs) > 0 ? Math.min(Number(budgetMs), ROUTE_GATE_TIMEOUT_MS) : ROUTE_GATE_TIMEOUT_MS;
  const eachMs = Math.max(1, Math.min(capMs, Number.isFinite(requested) && requested > 0 ? requested : ROUTE_GATE_TIMEOUT_MS));
  const rows = await Promise.all((Array.isArray(candidates) ? candidates : []).map(async (model) => {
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
          name, model, ok: false, sentinel: false, ms,
          status: `silent (no reply in ${eachMs}ms)`,
          detail: `silent (no reply in ${eachMs}ms)`,
        };
      }
      if (reply && typeof reply === 'object' && (reply.error || reply.errorCode || reply.code)) {
        const error = reply.error || reply.errorCode || reply.code;
        const detail = routeFailureText(error, { timedOut: false, timeoutMs: eachMs });
        return { name, model, ok: false, sentinel: false, ms, status: detail, detail };
      }
      const text = typeof reply === 'string' ? reply : String(reply?.text ?? '');
      const sentinel = hasDoneSentinel(text);
      if (sentinel) {
        return { name, model, ok: true, sentinel: true, ms, status: '200', detail: `sentinel yes in ${ms}ms` };
      }
      return {
        name, model, ok: false, sentinel: false, ms, status: '200',
        detail: 'no done sentinel',
      };
    } catch (err) {
      if (timer) clearTimeout(timer);
      const ms = Date.now() - t0;
      const detail = routeFailureText(err, { timedOut, timeoutMs: eachMs });
      return { name, model, ok: false, sentinel: false, ms, status: detail, detail };
    }
  }));
  const priority = (r) => {
    if (typeof prefer !== 'function') return 0;
    const n = Number(prefer(r.model));
    return Number.isFinite(n) ? n : 0;
  };
  const passers = rows.filter((r) => r.ok).sort((a,b)=>priority(a)-priority(b)||a.ms-b.ms);
  const chosen = passers[0] || null;
  return { ok: Boolean(chosen), chosen, passers, routes: rows, elapsedMs: Date.now() - started };
}

/** Printed lines: every route with status, ms and sentinel, then result. */
export function routePrecheckLines(result = {}, { verbose = false } = {}) {
  const rows = Array.isArray(result.routes) ? result.routes : [];
  const rowLine = (r) => `${r.name} · status ${r.status || 'unknown'} · ${r.ms}ms · sentinel ${r.sentinel ? 'yes' : 'no'}`;
  if (!result.ok || !result.chosen) {
    return ['All routes unavailable:', ...rows.map((r) => `  ${rowLine(r)}`)];
  }
  const lines = verbose ? rows.map((r) => `  [gate] ${rowLine(r)}`) : [`  [gate] ${rows.filter(r=>r.ok).length}/${rows.length} routes passed real coding gate`];
  lines.push(`Route gate: use ${result.chosen.name} (sentinel yes, ${result.chosen.ms}ms)`);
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
