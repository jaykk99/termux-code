/**
 * Round 34 route pre-check before a live slice run.
 *
 * One 1-token reply per candidate route, all probes together, at most 30s.
 * If every route is gated, capped or silent, the run exits before slice 1.
 * Pure helpers take a probe function so tests can use fake routes.
 */

export const ROUTE_PRECHECK_BUDGET_MS = 30_000;
export const ROUTE_PRECHECK_PER_ROUTE_MS = 7_000;

/** Real status code and error text from a failed probe. */
export function routeFailureText(err, { timedOut = false, timeoutMs = ROUTE_PRECHECK_PER_ROUTE_MS } = {}) {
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
 * Probe every candidate once with a 1-token reply.
 * Returns rows in candidate order and the first route that answered.
 */
export async function runRoutePrecheck(candidates = [], probe = async () => null, {
  budgetMs = ROUTE_PRECHECK_BUDGET_MS,
  perRouteMs = ROUTE_PRECHECK_PER_ROUTE_MS,
} = {}) {
  const started = Date.now();
  const totalMs = Math.max(1, Math.min(ROUTE_PRECHECK_BUDGET_MS, Number(budgetMs) || ROUTE_PRECHECK_BUDGET_MS));
  const eachMs = Math.max(1, Math.min(totalMs, Number(perRouteMs) || ROUTE_PRECHECK_PER_ROUTE_MS));
  const rows = await Promise.all((Array.isArray(candidates) ? candidates : []).map(async (model) => {
    const name = `${model?.provider || '?'}/${model?.id || '?'}`;
    const t0 = Date.now();
    const ctl = new AbortController();
    let timedOut = false;
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        try { ctl.abort(new Error('precheck timeout')); } catch { /* already aborted */ }
        resolve({ __precheckTimedOut: true });
      }, eachMs);
      timer.unref?.();
    });
    try {
      const reply = await Promise.race([
        Promise.resolve().then(() => probe(model, ctl.signal)),
        timeout,
      ]);
      if (timer) clearTimeout(timer);
      const ms = Date.now() - t0;
      if (reply?.__precheckTimedOut || timedOut) {
        return { name, model, ok: false, status: null, ms, detail: `silent (no reply in ${eachMs}ms)` };
      }
      const text = String(reply?.text ?? '').trim();
      if (text || (Array.isArray(reply?.toolCalls) && reply.toolCalls.length)) {
        return { name, model, ok: true, status: 200, ms, detail: `answered in ${ms}ms` };
      }
      return { name, model, ok: false, status: 200, ms, detail: 'silent (empty reply)' };
    } catch (err) {
      if (timer) clearTimeout(timer);
      const ms = Date.now() - t0;
      return {
        name, model, ok: false,
        status: Number(err?.status || err?.statusCode || 0) || null,
        ms,
        detail: routeFailureText(err, { timedOut, timeoutMs: eachMs }),
      };
    }
  }));
  const chosen = rows.find((r) => r.ok) || null;
  return { ok: Boolean(chosen), chosen, routes: rows, elapsedMs: Date.now() - started };
}

/** Printed lines: routes and real errors, or All routes unavailable:. */
export function routePrecheckLines(result = {}) {
  const rows = Array.isArray(result.routes) ? result.routes : [];
  if (!result.ok || !result.chosen) {
    const lines = ['All routes unavailable:'];
    for (const r of rows) lines.push(`  ${r.name}: ${r.detail || 'silent'}`);
    return lines;
  }
  const lines = rows.map((r) => `  [route-precheck] ${r.name} · ${r.ok ? `OK (${r.detail})` : r.detail}`);
  lines.push(`Route pre-check: use ${result.chosen.name} (${result.chosen.detail || 'answered'})`);
  return lines;
}
