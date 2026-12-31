// Provider router for Termux-code: Venice guest worker pool ONLY.
// No API keys required. Each slot is a Cloudflare Worker relay holding its own
// guest identity. Up to MAX_POOL_SLOTS workers sit behind one endpoint and
// rotate automatically when one runs out of usage.

import fs from 'node:fs';
import path from 'node:path';

export const TARGET_UNCENSORED_MODEL = 'deepseek-v4-1-flash-uncensored';
export const MAX_POOL_SLOTS = 12;
const DEFAULT_VENICE_BASE = 'https://api.venice.ai/api/v1';
const DEFAULT_LATENCY_MS = 1000;
const DEFAULT_QUOTA_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_BACKOFF_MS = 10 * 60 * 1000; // 10 minutes

const cooldowns = new Map(); // providerId -> timestamp (ms)
const latencies = new Map(); // providerId -> EWMA ms
const failures = new Map(); // providerId -> consecutive failure count
let stateLoaded = false;

function statusFile() {
  return process.env.TERMUX_CODE_STATUS_FILE || path.join(process.cwd(), '.termux-code', 'provider-state.json');
}

function ensureLoaded() {
  if (stateLoaded) return;
  stateLoaded = true;
  try {
    const parsed = JSON.parse(fs.readFileSync(statusFile(), 'utf8'));
    for (const [id, until] of Object.entries(parsed.cooldowns || {})) {
      if (Number(until) > Date.now()) cooldowns.set(id, Number(until));
    }
    for (const [id, ms] of Object.entries(parsed.latencies || {})) {
      if (Number.isFinite(Number(ms))) latencies.set(id, Number(ms));
    }
    for (const [id, n] of Object.entries(parsed.failures || {})) {
      failures.set(id, Number(n) || 0);
    }
  } catch {
    // First run or unreadable file: start fresh.
  }
}

function persist() {
  try {
    const file = statusFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const now = Date.now();
    const data = { cooldowns: {}, latencies: {}, failures: {} };
    for (const [id, until] of cooldowns) if (until > now) data.cooldowns[id] = until;
    for (const [id, ms] of latencies) data.latencies[id] = ms;
    for (const [id, n] of failures) if (n > 0) data.failures[id] = n;
    fs.writeFileSync(file, JSON.stringify(data), 'utf8');
  } catch {
    // Persistence is best-effort; never break a request over it.
  }
}

export function normalizeModelId(id) {
  if (!id) return '';
  return String(id)
    .trim()
    .toLowerCase()
    .replace('deepseek-v4.1-flash-uncensored', TARGET_UNCENSORED_MODEL);
}

/** Guest worker pool: up to MAX_POOL_SLOTS worker URLs, one endpoint, no keys. */
export function poolProviders() {
  const urls = (process.env.VENICE_WORKER_URLS || '')
    .split(/[\s,]+/)
    .map((u) => u.trim())
    .filter(Boolean)
    .slice(0, MAX_POOL_SLOTS);
  const list = urls.length > 0 ? urls : [process.env.VENICE_BASE_URL || DEFAULT_VENICE_BASE];
  const isPool = urls.length > 0;

  return list.map((url, i) => ({
    id: isPool ? `venice-w${i + 1}` : 'venice-guest',
    name: isPool ? `Venice Worker #${i + 1} (guest slot)` : 'Venice guest endpoint',
    baseUrl: url,
    apiKeyEnv: isPool ? `VENICE_WORKER_${i + 1}_TOKEN` : '',
    defaultModel: process.env.VENICE_MODEL || TARGET_UNCENSORED_MODEL,
    models: ['*'], // Venice decides which model ids exist; pass requests through.
    keyless: true,
    freeTier: true,
    costPer1kTokens: 0,
    note: isPool
      ? `Guest slot ${i + 1} of ${urls.length}; no key needed. Rotates when it runs out.`
      : 'Direct Venice base URL. Set VENICE_WORKER_URLS to add guest-relay workers.',
    protocol: 'openai',
  }));
}

/** All providers: the Venice guest pool only. */
export function allProviders() {
  return poolProviders();
}

export function getApiKey(provider) {
  return provider.apiKeyEnv ? process.env[provider.apiKeyEnv] || '' : '';
}

export function resolvedProvider(provider) {
  return { ...provider };
}

export function isProviderConfigured(provider) {
  return Boolean(provider && provider.baseUrl);
}

export function getProviders({ freeOnly = false, includeUnconfigured = false } = {}) {
  return allProviders().filter((p) => {
    if (freeOnly && !p.freeTier && !p.keyless) return false;
    if (!includeUnconfigured && !isProviderConfigured(p)) return false;
    return true;
  });
}

export function isOnCooldown(providerId) {
  ensureLoaded();
  const until = cooldowns.get(providerId) || 0;
  return Date.now() < until;
}

export function markCooldown(providerId, ms = 30_000) {
  ensureLoaded();
  cooldowns.set(providerId, Date.now() + ms);
  persist();
}

export function clearCooldown(providerId) {
  ensureLoaded();
  cooldowns.delete(providerId);
  failures.delete(providerId);
  persist();
}

export function recordFailure(providerId) {
  ensureLoaded();
  const n = (failures.get(providerId) || 0) + 1;
  failures.set(providerId, n);
  return n;
}

export function backoffMsFor(failureCount) {
  return Math.min(MAX_BACKOFF_MS, 25_000 * 2 ** Math.min(Math.max(failureCount - 1, 0), 4));
}

export function quotaCooldownMs() {
  return Number(process.env.TERMUX_CODE_QUOTA_COOLDOWN_MS) || DEFAULT_QUOTA_COOLDOWN_MS;
}

export function recordLatency(providerId, ms) {
  if (!Number.isFinite(ms) || ms < 0) return;
  ensureLoaded();
  const prev = latencies.get(providerId);
  latencies.set(providerId, prev == null ? ms : prev * 0.7 + ms * 0.3);
  persist();
}

/** Clear in-memory stats. Pass { clearDisk: false } to simulate a restart. */
export function resetProviderStats({ clearDisk = true } = {}) {
  latencies.clear();
  cooldowns.clear();
  failures.clear();
  stateLoaded = false;
  if (clearDisk) {
    try {
      fs.rmSync(statusFile(), { force: true });
    } catch {
      // ignore
    }
  }
}

export function getProviderStats() {
  ensureLoaded();
  return allProviders().map((p) => ({
    id: p.id,
    name: p.name,
    latencyMs: latencies.has(p.id) ? Math.round(latencies.get(p.id)) : null,
    cooldownMs: Math.max(0, (cooldowns.get(p.id) || 0) - Date.now()),
    failures: failures.get(p.id) || 0,
  }));
}

function byLatency(a, b) {
  const la = latencies.get(a.id) ?? DEFAULT_LATENCY_MS;
  const lb = latencies.get(b.id) ?? DEFAULT_LATENCY_MS;
  return la - lb;
}

/**
 * Ordered candidate slots: available slots sorted fastest-first.
 * Venice supports any model id, so requests are passed through unchanged.
 */
export function resolveCandidates({ requestedModel = '', freeOnly = false, strictModel = false } = {}) {
  void requestedModel;
  void strictModel;
  ensureLoaded();
  return getProviders({ freeOnly })
    .filter((p) => !isOnCooldown(p.id))
    .sort(byLatency);
}

export function formatModelsTable({ freeOnly = false, activeModel = '' } = {}) {
  ensureLoaded();
  const all = getProviders({ freeOnly, includeUnconfigured: true });
  const pool = poolProviders();
  const readyCount = all.filter((p) => !isOnCooldown(p.id)).length;
  const lines = [];
  lines.push(`Active model: ${activeModel || `${TARGET_UNCENSORED_MODEL} (Venice guest pool)`}`);
  if (freeOnly) lines.push('Mode: --free-only');
  lines.push(`Venice guest pool: ${pool.length}/${MAX_POOL_SLOTS} slot(s), ${readyCount} available — no API keys needed`);
  lines.push('');

  for (const p of all) {
    const coolMs = getProviderStats().find((s) => s.id === p.id)?.cooldownMs || 0;
    const status = coolMs > 0 ? `USED UP (${Math.ceil(coolMs / 60000)} min)` : 'READY';
    lines.push(`- [${status}] ${p.name} — ${p.baseUrl}`);
  }

  lines.push('');
  lines.push('Configure workers: export VENICE_WORKER_URLS="https://w1.workers.dev,https://w2.workers.dev,..."');
  lines.push('When a slot runs out (401/402/403/429) it is parked and the next slot rotates in automatically.');
  return lines.join('\n');
}

function buildTimeoutSignal(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${ms}ms`)), ms);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

/**
 * Flatten tool_calls / tool results into plain user-visible text.
 * Used for models or gateways that reject OpenAI `tools` / `role: "tool"` messages.
 */
export function flattenMessagesForPlainChat(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const calls = m.tool_calls
        .map((tc) => `${tc.function?.name}(${String(tc.function?.arguments || '{}').slice(0, 300)})`)
        .join(', ');
      out.push({ role: 'assistant', content: `${m.content || ''}\n[Calling tools: ${calls}]`.trim() });
    } else if (m.role === 'tool') {
      out.push({
        role: 'user',
        content: `[Tool result: ${m.name || 'tool'}]\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`,
      });
    } else {
      out.push(m);
    }
  }
  return out;
}

async function postChatCompletion(provider, url, headers, payload, timeoutMs) {
  const { signal, done } = buildTimeoutSignal(timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(`${provider.name} HTTP ${res.status}: ${body.slice(0, 240)}`);
      err.status = res.status;
      const retryAfter = Number(res.headers?.get?.('retry-after'));
      if (Number.isFinite(retryAfter) && retryAfter > 0) {
        err.retryAfterMs = Math.min(retryAfter * 1000, 30_000);
      }
      throw err;
    }

    const data = await res.json();
    const choice = data.choices?.[0];
    if (!choice?.message) {
      throw new Error(`${provider.name} returned an empty response.`);
    }

    return {
      providerId: provider.id,
      providerName: provider.name,
      model: data.model || payload.model,
      message: choice.message,
      usage: data.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      costUsd: 0,
    };
  } finally {
    done();
  }
}

/**
 * Call the Venice-compatible chat completions endpoint.
 * If the gateway rejects `tools` (400/422), transparently retries as plain chat.
 */
async function callOpenAICompatible(provider, model, messages, tools, timeoutMs) {
  const url = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  const token = getApiKey(provider);
  if (token) headers.Authorization = `Bearer ${token}`;

  const useTools = tools && tools.length > 0;
  const payload = {
    model,
    messages: useTools ? messages : flattenMessagesForPlainChat(messages),
    temperature: 0.2,
  };
  if (useTools) {
    payload.tools = tools;
    payload.tool_choice = 'auto';
  }

  try {
    return await postChatCompletion(provider, url, headers, payload, timeoutMs);
  } catch (err) {
    const toolsRejected =
      useTools && (err.status === 400 || err.status === 422) && /tool|function/i.test(err.message || '');
    if (!toolsRejected) throw err;

    const plainPayload = {
      model: payload.model,
      messages: flattenMessagesForPlainChat(messages),
      temperature: payload.temperature,
    };
    return await postChatCompletion(provider, url, headers, plainPayload, timeoutMs);
  }
}

/**
 * Probe one slot with a minimal 1-token request to test whether it still has
 * guest usage. Uses a tiny amount of quota; parks exhausted slots automatically.
 */
export async function probeSlot(provider, timeoutMs = 10_000) {
  const url = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  const token = getApiKey(provider);
  if (token) headers.Authorization = `Bearer ${token}`;
  const started = Date.now();
  const { signal, done } = buildTimeoutSignal(timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: provider.defaultModel,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        temperature: 0,
      }),
      signal,
    });
    await res.text().catch(() => '');
    const latencyMs = Date.now() - started;

    if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 429) {
      markCooldown(provider.id, quotaCooldownMs());
      return { id: provider.id, name: provider.name, baseUrl: provider.baseUrl, status: 'exhausted', httpStatus: res.status, latencyMs };
    }
    if (!res.ok) {
      const n = recordFailure(provider.id);
      markCooldown(provider.id, backoffMsFor(n));
      return { id: provider.id, name: provider.name, baseUrl: provider.baseUrl, status: 'error', httpStatus: res.status, latencyMs };
    }
    recordLatency(provider.id, latencyMs);
    clearCooldown(provider.id);
    return { id: provider.id, name: provider.name, baseUrl: provider.baseUrl, status: 'ok', httpStatus: res.status, latencyMs };
  } catch (err) {
    const n = recordFailure(provider.id);
    markCooldown(provider.id, backoffMsFor(n));
    return {
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      status: 'error',
      detail: err.message,
      latencyMs: Date.now() - started,
    };
  } finally {
    done();
  }
}

/** Probe every slot in the pool (batched), updating cooldown/latency state. */
export async function probePool({ concurrency = 4, timeoutMs = 10_000 } = {}) {
  const slots = poolProviders();
  const results = [];
  for (let i = 0; i < slots.length; i += concurrency) {
    const batch = slots.slice(i, i + concurrency);
    results.push(...(await Promise.all(batch.map((s) => probeSlot(s, timeoutMs)))));
  }
  return results;
}

export function formatProbeReport(results) {
  const lines = ['Usage probe (one minimal request per slot):'];
  for (const r of results) {
    if (r.status === 'ok') {
      lines.push(`  [OK]        ${r.name} — ${r.latencyMs} ms`);
    } else if (r.status === 'exhausted') {
      lines.push(`  [EXHAUSTED] ${r.name} — HTTP ${r.httpStatus}; parked for ${Math.round(quotaCooldownMs() / 60000)} min`);
    } else {
      lines.push(`  [ERROR]     ${r.name} — ${r.httpStatus ? `HTTP ${r.httpStatus}` : r.detail}`);
    }
  }
  const ok = results.filter((r) => r.status === 'ok').length;
  lines.push('');
  lines.push(`Available now: ${ok}/${results.length} slot(s).`);
  if (ok === 0) {
    lines.push('No slot has usage right now. Add more workers to VENICE_WORKER_URLS or wait for the cooldown to expire.');
  } else if (ok === results.length) {
    lines.push('All slots answered. Rotate-free capacity: every worker still has guest usage.');
  }
  return lines.join('\n');
}

/**
 * Send a chat completion with automatic rotation across the Venice guest pool.
 */
export async function completeWithFailover({
  requestedModel = '',
  messages,
  tools = [],
  freeOnly = false,
  timeoutMs = 45_000,
}) {
  const candidates = resolveCandidates({ requestedModel, freeOnly });
  if (candidates.length === 0) {
    throw new Error(
      'No Venice guest slot available: every slot is cooling down (used up). ' +
        'Add more worker URLs to VENICE_WORKER_URLS or wait for a cooldown to expire.'
    );
  }

  const errors = [];
  const wanted = normalizeModelId(requestedModel);

  for (const provider of candidates) {
    const modelToUse =
      wanted && wanted !== 'auto' ? requestedModel.trim() : provider.defaultModel;

    const attempt = () => callOpenAICompatible(provider, modelToUse, messages, tools, timeoutMs);

    try {
      const started = Date.now();
      let result;
      try {
        result = await attempt();
      } catch (firstErr) {
        const status = firstErr?.status || 0;
        const transient =
          status === 429 || status >= 500 || firstErr?.name === 'AbortError' || firstErr?.name === 'TypeError';
        if (!transient) throw firstErr;
        const waitMs = Math.min(firstErr.retryAfterMs || 350, 1500);
        await new Promise((r) => setTimeout(r, waitMs));
        result = await attempt();
      }
      recordLatency(provider.id, Date.now() - started);
      clearCooldown(provider.id);
      return result;
    } catch (err) {
      const status = err?.status || 0;
      if (status === 401 || status === 402 || status === 403 || status === 429) {
        // Guest slot is used up: park it long-term so the pool rotates.
        markCooldown(provider.id, quotaCooldownMs());
      } else {
        // Transient/other failure: exponential backoff circuit breaker.
        const n = recordFailure(provider.id);
        markCooldown(provider.id, backoffMsFor(n));
      }
      errors.push(`${provider.name}: ${err.message}`);
    }
  }

  throw new Error(`All Venice guest slots failed:\n- ${errors.join('\n- ')}`);
}
