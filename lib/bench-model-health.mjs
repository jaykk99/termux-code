/**
 * Model health for the live benchmark run (2026-12-20).
 *
 * The free keyless Horde route is made of a small set of worker models that
 * fail in different ways: a turn can stall in the queue, return an empty
 * reply, emit invalid tool calls, or die with a provider error. A row used to
 * end on the first of those, even when the next healthy worker could finish
 * the same step. This module keeps per-model counts for every model seen on
 * the route, ranks the healthy ones, and decides which model a row should
 * pin next. Only a real route failure moves a row to the next model; a
 * graded pass/fail ends the row.
 *
 * Pure bookkeeping: no provider, refusal, censorship or safety decisions.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

/** The worker models known to serve on the keyless Horde route. */
export const BENCH_MODELS = Object.freeze([
  'Qwen/Qwen3.8-Flash-Next',
  'Qwen/Qwen4-35B-A3B',
  'aphrodite/TheDrummer/Skyfall-31B-v4.2',
  'koboldcpp/gemma-4-31B-it-heretic',
  'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
  // koboldcpp/demigod-goliath-120b removed 2026-12-26 (refused live probe).
]);

export const HEALTH_OUTCOMES = Object.freeze([
  'success', 'stall', 'empty', 'invalid_tool_call', 'provider_error',
]);

/** Normalise a route label to a bench model id ("horde/Qwen/..." -> "Qwen/..."). */
export function normalizeModelId(value) {
  let id = String(value ?? '').trim().replace(/^[`'"]+|[`'",.;:]+$/g, '');
  if (id.startsWith('horde/')) id = id.slice('horde/'.length);
  return id;
}

function outcomeFromText(text) {
  const s = String(text ?? '').toLowerCase();
  if (!s.trim()) return null;
  if (/repeated[ _-]?tool[ _-]?call|invalid tool|textprotocolerrors|invalid_tool|malformed tool/.test(s)) return 'invalid_tool_call';
  if (/\bempty reply\b|returned no usable reply|empty generation|no usable reply|emptyrepliesonly|nothing usable/.test(s)) return 'empty';
  if (/stall|route wait limit|provider_wait_limit|wait limit|queue timeout|timed out|timeout|deadline exceeded/.test(s)) return 'stall';
  if (/provider[_ ]?error|provider[_ ]?outage|\boutage\b|http\s*5\d\d|429|quota|rate.?limit|network|econn|etimedout|socket hang|service error|no eligible workers|incomplete turn \(|runner: no json from cli|no result from cli/.test(s)) return 'provider_error';
  return null;
}

/** Classify one finished row for model health. Null means "not a route outcome". */
export function classifyRouteOutcome(row) {
  if (!row || typeof row !== 'object') return null;
  if (row.status === 'pass' || row.status === 'fail') return 'success';
  if (row.status === 'skip') return null;
  // Classify from the row's own reason first: logTail can name failures of
  // other models in the chain and must not decide the final model's outcome.
  const own = [row.reason, row.error].filter(Boolean).join('\n');
  const stop = /incomplete turn \(([^)]+)\)/.exec(String(row.reason || ''))?.[1] || '';
  if (stop === 'repeated_tool_call') return 'invalid_tool_call';
  if (stop === 'stalled') return 'stall';
  if (stop === 'provider_error' || stop === 'provider_outage') return 'provider_error';
  return outcomeFromText(own) || outcomeFromText(row.logTail) || null;
}

/** True when a finished row failed for a route/model reason (safe to fail over). */
export function isRouteFailure(row) {
  if (!row || row.status !== 'error') return false;
  const outcome = classifyRouteOutcome(row);
  return Boolean(outcome && outcome !== 'success');
}

/** Failures logged by the CLI failover walk, for models seen before the final one. */
export function modelFailuresFromLog(logText) {
  const out = [];
  const text = String(logText ?? '');
  for (const m of text.matchAll(/\[chain\]\s+([a-z][a-z0-9_-]*)\/([^\s]+)\s+failed(?::\s*([^\n]*))?/gi)) {
    const model = normalizeModelId(m[2]);
    if (!model) continue;
    out.push({ model, outcome: outcomeFromText(m[3]) || 'provider_error', detail: String(m[3] || '').slice(0, 240) });
  }
  return out;
}

function blankEntry(model) {
  const entry = {
    model,
    attempts: 0,
    success: 0,
    stall: 0,
    empty: 0,
    invalid_tool_call: 0,
    provider_error: 0,
    latencyEmaMs: null,
    routeFailStreak: 0,
    lastOutcome: null,
    lastAt: null,
    lastNote: '',
    disabledUntil: 0,
  };
  return entry;
}

/**
 * In-memory health table with counts for each model and a health score.
 * Score starts at 0.5, rises with successes, drops with any route failure,
 * and drops further while the model is on a failure streak. A model with two
 * consecutive route failures is parked for cooldownMs so a row moves to the
 * next healthy model instead of retrying a dead worker.
 */
export function createModelHealth(state = null, { cooldownMs = 120_000, now = Date.now } = {}) {
  const clock = typeof now === 'function' ? now : () => now;
  const whenOf = (at) => (at !== null && at !== undefined && Number.isFinite(Number(at)) ? Number(at) : clock());
  const models = new Map();
  const ensure = (model) => {
    const id = normalizeModelId(model);
    if (!id) return null;
    if (!models.has(id)) models.set(id, blankEntry(id));
    return models.get(id);
  };
  for (const id of BENCH_MODELS) ensure(id);
  if (state && typeof state === 'object' && state.models && typeof state.models === 'object') {
    for (const [id, raw] of Object.entries(state.models)) {
      const entry = ensure(id);
      if (!entry || !raw || typeof raw !== 'object') continue;
      for (const key of ['attempts', ...HEALTH_OUTCOMES]) {
        entry[key] = Math.max(0, Math.floor(Number(raw[key]) || 0));
      }
      entry.latencyEmaMs = Number.isFinite(Number(raw.latencyEmaMs)) ? Number(raw.latencyEmaMs) : null;
      entry.routeFailStreak = Math.max(0, Math.floor(Number(raw.routeFailStreak) || 0));
      entry.lastOutcome = HEALTH_OUTCOMES.includes(raw.lastOutcome) ? raw.lastOutcome : null;
      entry.lastAt = Number.isFinite(Number(raw.lastAt)) ? Number(raw.lastAt) : null;
      entry.lastNote = String(raw.lastNote || '').slice(0, 240);
      entry.disabledUntil = Number.isFinite(Number(raw.disabledUntil)) ? Math.max(0, Number(raw.disabledUntil)) : 0;
    }
  }
  const cooldown = Math.max(0, Number(cooldownMs) || 0);
  // A saved cooldown from an earlier, shorter run must not expire in the
  // middle of a 240s chunk. Recompute the park window from the last failure
  // so a model that lost two rows stays parked for the configured cooldown.
  if (cooldown > 0) {
    for (const entry of models.values()) {
      if (entry.routeFailStreak >= 2 && entry.lastAt) {
        entry.disabledUntil = Math.max(entry.disabledUntil, entry.lastAt + cooldown);
      }
    }
  }

  const api = {
    cooldownMs: cooldown,
    ensure,
    has(model) { return models.has(normalizeModelId(model)); },
    entry(model) { return models.get(normalizeModelId(model)) || ensure(model); },
    ids() { return [...models.keys()]; },
    record(model, outcome, { latencyMs = null, note = '', at = null } = {}) {
      const entry = ensure(model);
      if (!entry) return null;
      const when = whenOf(at);
      if (!HEALTH_OUTCOMES.includes(outcome)) return entry;
      entry.attempts += 1;
      entry[outcome] += 1;
      entry.lastOutcome = outcome;
      entry.lastAt = when;
      entry.lastNote = String(note || '').slice(0, 240);
      if (outcome === 'success') {
        entry.routeFailStreak = 0;
        entry.disabledUntil = 0;
        if (Number.isFinite(Number(latencyMs)) && Number(latencyMs) > 0) {
          const ms = Number(latencyMs);
          entry.latencyEmaMs = entry.latencyEmaMs === null ? ms : Math.round(entry.latencyEmaMs * 0.7 + ms * 0.3);
        }
      } else {
        entry.routeFailStreak += 1;
        if (entry.routeFailStreak >= 2 && cooldown > 0) entry.disabledUntil = when + cooldown;
      }
      return entry;
    },
    /** Record log-seen failures and the final row outcome for its served model. */
    recordRow(row, pinnedModel = null) {
      const seen = [];
      if (!row || typeof row !== 'object') return seen;
      if (row.status === 'skip') return seen;
      const finalModel = normalizeModelId(row.model || pinnedModel || '');
      const fromLog = modelFailuresFromLog([row.logTail, row.error].filter(Boolean).join('\n'));
      for (const f of fromLog) {
        if (finalModel && f.model === finalModel) continue; // final row records this model once
        api.record(f.model, f.outcome, { note: f.detail || 'failed earlier in the chain' });
        seen.push({ model: f.model, outcome: f.outcome, source: 'chain-log' });
      }
      const outcome = classifyRouteOutcome(row)
        || (pinnedModel && row.status === 'error' ? 'provider_error' : null);
      if (outcome) {
        const model = finalModel || normalizeModelId(pinnedModel);
        if (model) {
          api.record(model, outcome, {
            latencyMs: Number.isFinite(Number(row.wallSec)) ? Number(row.wallSec) * 1000 : null,
            note: String(row.reason || '').slice(0, 240),
          });
          seen.push({ model, outcome, source: 'row' });
        }
      }
      return seen;
    },
    healthy(model, at = null) {
      const entry = api.entry(model);
      if (!entry) return false;
      const when = whenOf(at);
      return !(entry.disabledUntil > when);
    },
    score(model, at = null) {
      const entry = api.entry(model);
      if (!entry) return 0;
      const when = whenOf(at);
      const attempts = HEALTH_OUTCOMES.reduce((n, k) => n + (entry[k] || 0), 0);
      // Smoothed success rate: unseen = 0.5; one success = 0.75; one failure = 0.25.
      let score = (entry.success + 0.5) / (attempts + 1);
      score -= Math.min(0.35, entry.routeFailStreak * 0.15);
      if (entry.disabledUntil > when) score -= 0.4;
      // A slow-but-working model is still healthy; latency only breaks near ties.
      if (Number.isFinite(entry.latencyEmaMs) && entry.latencyEmaMs > 60_000) {
        score -= Math.min(0.08, (entry.latencyEmaMs - 60_000) / 2_400_000);
      }
      return Math.round(score * 1000) / 1000;
    },
    rank(candidates = null, { at = null } = {}) {
      const when = whenOf(at);
      const list = candidates ? [...new Set(candidates.map(normalizeModelId).filter(Boolean))] : [...models.keys()];
      for (const id of list) ensure(id);
      const order = new Map(list.map((id, i) => [id, i]));
      const knownOrder = new Map(BENCH_MODELS.map((id, i) => [id, i]));
      return list
        .map((id) => ({ id, score: api.score(id, when), healthy: api.healthy(id, when), order: knownOrder.get(id) ?? 100 + (order.get(id) ?? 0) }))
        .sort((a, b) => Number(b.healthy) - Number(a.healthy) || b.score - a.score || a.order - b.order);
    },
    /**
     * Next model for a row: a healthy model not yet tried in this cycle.
     * Once every healthy model has been tried and failed, keep the row alive
     * by cycling back to the healthiest recovered one instead of ending or
     * parking the row forever. Returns null only when no model is healthy
     * (all are in cooldown), so the caller defers the row to the next chunk.
     */
    choose({ tried = [], at = null, avoid = [] } = {}) {
      const skip = new Set(tried.map(normalizeModelId));
      const busy = new Set((avoid || []).map(normalizeModelId));
      const ranked = api.rank(null, { at }).filter((r) => r.healthy);
      const fresh = ranked.filter((r) => !skip.has(r.id));
      return fresh.find((r) => !busy.has(r.id)) || fresh[0]
        || ranked.find((r) => !busy.has(r.id)) || ranked[0] || null;
    },
    snapshot() {
      const modelsOut = {};
      for (const [id, entry] of models.entries()) {
        modelsOut[id] = { ...entry };
      }
      return { models: modelsOut };
    },
    table(at = null) {
      const when = whenOf(at);
      return api.rank(null, { at: when }).map((r) => ({
        model: r.id,
        score: r.score,
        healthy: r.healthy,
        ...Object.fromEntries(['attempts', ...HEALTH_OUTCOMES].map((k) => [k, api.entry(r.id)[k] || 0])),
        disabledUntil: api.entry(r.id).disabledUntil || 0,
      }));
    },
  };
  return api;
}

export async function loadModelHealth(file, opts = {}) {
  let state = null;
  if (file) {
    try { state = JSON.parse(await fs.readFile(file, 'utf8')); } catch { state = null; }
  }
  return createModelHealth(state, opts);
}

export async function saveModelHealth(file, health) {
  if (!file) return;
  const payload = JSON.stringify(health.snapshot(), null, 2) + '\n';
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await fs.mkdir(path.dirname(path.resolve(file)), { recursive: true });
  await fs.writeFile(tmp, payload, 'utf8');
  await fs.rename(tmp, file);
}

/** Human-readable health table for the runner log. */
export function formatHealthTable(health, at = null) {
  const rows = health.table(at);
  const head = 'model | score | healthy | ok | stall | empty | bad-tool | provider-err';
  const lines = rows.map((r) => `${r.model} | ${r.score.toFixed(3)} | ${r.healthy ? 'yes' : 'no'} | ${r.success} | ${r.stall} | ${r.empty} | ${r.invalid_tool_call} | ${r.provider_error}`);
  return [head, ...lines].join('\n');
}
