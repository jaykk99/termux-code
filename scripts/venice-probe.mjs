#!/usr/bin/env node
/**
 * Post-reset Venice guest speed probe (max 3 guest replies, hard cap).
 *
 * Plan (SUMMARY 2026-12-30): after the Cloudflare Browser Rendering
 * daily quota resets (2026-12-31T00:00Z), GET limits first and only
 * proceed if browser seconds are low; then ONE stream:true PONG per
 * model (cold DeepSeek, then GLM), then ONE warm repeat of the lead
 * model inside the 60s keep_alive window. Stop on cap/429, never
 * retry after submit, no rotation of any kind.
 *
 * Dry-run by default: prints the plan, touches no network.
 *   node scripts/venice-probe.mjs           # plan only
 *   node scripts/venice-probe.mjs --live    # spend <=3 guest replies
 * Endpoint: VENICE_GUEST_ENDPOINT or the baked-in Worker URL.
 */
import { recordVeniceGuestState, readVeniceGuestState, veniceGuestRemaining } from '../lib/venice-guest.mjs';

const ENDPOINT = (process.env.VENICE_GUEST_ENDPOINT
  || 'https://venice-guest.jayomer1234.workers.dev').replace(/\/$/, '');
const RESET_AT = (() => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); })();
const MAX_CALLS = 3;
const MODELS = ['deepseek-v4-1-flash-uncensored', 'olafangensan-glm-4.7-flash-heretic'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function probePlan(now = Date.now()) {
  return {
    endpoint: ENDPOINT,
    resetAt: new Date(RESET_AT).toISOString(),
    quotaReady: true, // browser quota resets daily 00:00 UTC; GET limits is the real check
    maxCalls: MAX_CALLS,
    steps: [
      'GET endpoint; proceed only if browserLimits.usedBrowserTimeSeconds is low (<550 of 600/day)',
      `POST stream:true PONG ${MODELS[0]} (cold), record ttftMs/elapsedMs/phases`,
      `POST stream:true PONG ${MODELS[1]}, record ttftMs/elapsedMs/phases`,
      `POST stream:true PONG ${MODELS[0]} warm repeat inside 60s keep_alive, record warm TTFT`,
      'Stop on cap/429/parked. Claim sub-second only if measured ttftMs or elapsedMs < 1000.',
    ],
  };
}

async function getLimits() {
  const res = await fetch(ENDPOINT, { headers: { Accept: 'application/json', 'User-Agent': UA } });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

/**
 * Incremental SSE collector: timestamps the FIRST delta as it
 * arrives off the wire. The old probe awaited res.text() (full
 * body) before looking for deltas, so its firstDeltaAt was really
 * "when the whole reply finished" and true TTFT was unmeasurable
 * from the client side. Status events are timed too, so a silent
 * launch-pacing wait is visible instead of reading as a hang.
 */
export async function collectProbeStream(body, started = Date.now()) {
  let firstByteAt = null;
  let firstDeltaAt = null;
  let deltas = 0;
  let done = null;
  const statuses = [];
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done: readDone, value } = await reader.read();
    if (readDone) break;
    firstByteAt ??= Date.now();
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, idx); buf = buf.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        let evt = null;
        try { evt = JSON.parse(line.slice(5).trim()); } catch { continue; }
        if (typeof evt?.delta === 'string' && evt.delta) {
          deltas += 1;
          firstDeltaAt ??= Date.now();
        } else if (typeof evt?.status === 'string') {
          statuses.push({ status: evt.status, atMs: Date.now() - started, ...(evt.waitMs ? { waitMs: evt.waitMs } : {}) });
        } else if (evt && typeof evt === 'object') done = evt;
      }
    }
  }
  return { firstByteAt, firstDeltaAt, deltas, done, statuses };
}

/**
 * Probe accounting: a submitted probe spends from the same shared
 * ~8/day guest budget the slice planner reads, so record it in
 * ~/.termux-code/venice-guest.json. Pre-submit failures (launch
 * 429, quota park) spent no guest reply and are not counted;
 * a cap answer marks the route capped.
 */
export function recordProbeResult(result, { env = process.env } = {}) {
  const statuses = Array.isArray(result?.statuses) ? result.statuses.map((s) => String(s?.status || '')) : [];
  const submitted = result?.ok === true || Number(result?.deltas) > 0
    || statuses.some((s) => /submitting|submitted|generating|streaming/i.test(s))
    || result?.capped === true;
  if (!submitted) return { recorded: false, submitted: false, remaining: veniceGuestRemaining(null, readVeniceGuestState({ env })) };
  recordVeniceGuestState({
    model: result.model,
    capped: result.capped === true,
    reason: result.ok ? null : String(result.error || 'probe failed after submit').slice(0, 200),
  }, { env });
  return { recorded: true, submitted: true, remaining: veniceGuestRemaining(null, readVeniceGuestState({ env })) };
}

async function probeModel(model) {
  const started = Date.now();
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'User-Agent': UA },
    body: JSON.stringify({ prompt: 'Reply with only the single word PONG.', model, stream: true, pinned: true }),
  });
  const headersMs = Date.now() - started;
  const { firstByteAt, firstDeltaAt, deltas, done, statuses } = res.body
    ? await collectProbeStream(res.body, started)
    : { firstByteAt: null, firstDeltaAt: null, deltas: 0, done: null, statuses: [] };
  return {
    model,
    httpStatus: res.status,
    headersMs,
    firstByteWallMs: firstByteAt ? firstByteAt - started : null,
    firstDeltaWallMs: firstDeltaAt ? firstDeltaAt - started : null,
    statuses,
    ok: done?.ok === true,
    text: done?.text ?? null,
    capped: done?.capped === true,
    rateLimited: done?.rateLimited === true || res.status === 429,
    error: done?.error ?? null,
    ttftMs: done?.ttftMs ?? null,
    elapsedMs: done?.elapsedMs ?? (Date.now() - started),
    wallMs: Date.now() - started,
    phases: done?.phases ?? null,
    deltas,
  };
}

async function main() {
  const live = process.argv.includes('--live');
  const plan = probePlan();
  console.log(JSON.stringify({ mode: live ? 'live' : 'dry-run', ...plan }, null, 2));
  if (!live) return;
  if (!plan.quotaReady) {
    console.error(`Refusing: browser quota resets ${plan.resetAt}; a POST now only eats a 429.`);
    process.exitCode = 2;
    return;
  }
  const { status, data } = await getLimits();
  const used = Number(data?.browserLimits?.usedBrowserTimeSeconds);
  console.log(JSON.stringify({ get: status, parked: data?.parked ?? null, usedBrowserTimeSeconds: Number.isFinite(used) ? used : null, speed: data?.speed ?? null }));
  if (!data?.ok || data?.parked || (Number.isFinite(used) && used >= 550)) {
    console.error('Refusing: endpoint parked or browser quota nearly spent.');
    process.exitCode = 2;
    return;
  }
  const order = [MODELS[0], MODELS[1], MODELS[0]];
  const results = [];
  for (const model of order.slice(0, MAX_CALLS)) {
    const result = await probeModel(model);
    result.accounting = recordProbeResult(result);
    results.push(result);
    console.log(JSON.stringify(result));
    if (result.capped || result.rateLimited || !result.ok) {
      console.error('Stopping: cap/429/failure, no retry after submit.');
      break;
    }
  }
  const subSecond = results.filter((r) => r.ok && (r.ttftMs < 1000 || r.elapsedMs < 1000));
  console.log(JSON.stringify({
    calls: results.length,
    subSecondMeasured: subSecond.map((r) => ({ model: r.model, ttftMs: r.ttftMs, elapsedMs: r.elapsedMs })),
    verdict: subSecond.length ? 'sub-second measured on the rows above' : 'sub-second NOT measured; report exact numbers',
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(String(err?.message || err)); process.exitCode = 1; });
}
