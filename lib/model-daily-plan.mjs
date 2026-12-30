/**
 * Daily fill plan for GLM 5.3 Flash and DeepSeek V4.1 Flash.
 *
 * GLM:
 *   AbliteratedAI GLM (20/day) -> GrexLabs GLM (100/day) -> AI Horde GLM
 *   Steam (`horde-glm-steam`) filler only when both faster GLM sources are
 *   used up or parked and GLM used today is under 200. Horde filler runs up
 *   to 3 jobs at the same time, each with its own Horde job id, anonymous
 *   submit (no fake kudos, no key), exact GLM Steam pin, and the same usable
 *   answer checks as every other route. Only a real usable Horde answer is
 *   counted (recordHordeGlmAnswer -> own `horde-glm-steam` row).
 *
 * DeepSeek:
 *   AbliteratedAI DS + GrexLabs DS + freeseek (the first 150) -> OVH
 *   DeepSeek. OVH calls are paced at least 31s apart (2/min) instead of
 *   bursting into HTTP 429, and respect Retry-After cooldowns.
 *
 * Vireonix auto is never counted toward either model (it is MiniMax M3.1
 * Flash auto-router). No refusal/censorship logic lives here.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from './file-lock.mjs';
import {
  noSignupStateFile,
  reserveNoSignupCall,
  recordNoSignupAnswer,
  markNoSignupCapped,
  markNoSignupCooldown,
  markNoSignupPoolEmpty,
  shouldRestNoSignupOnError,
  isNoSignupTransientRateLimit,
  providerRestReason,
  utcDayForCapacity,
} from './no-signup-routes.mjs';
import { capacitySnapshot, capacitySnapshotSync, DAILY_TARGET } from './model-capacity.mjs';
import { recordGrexReachability } from './grex-reachability.mjs';
import { complete } from './agent.mjs';
import { isUnusableReply } from './failover.mjs';
import { liveTaskActive, liveTaskLockPath } from './live-task-priority.mjs';
import { cancelHordeJob } from './queue-race.mjs';
import { PROVIDERS, directModels, hordeParams, reAdmitHordeWorker } from './models.mjs';
import {
  OVH_DEEPSEEK_MODEL_ID,
  OVH_PACE_DEFAULT_MS,
  ovhPaceMs,
  ovhPaceInfo,
  reserveOvhPaced,
} from './ovh-pacing.mjs';

export const GLM_STEAM_MODEL_ID = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
export const HORDE_GLM_PROVIDER_KEY = 'horde-glm-steam';
export const HORDE_GLM_MAX_CONCURRENCY = 3;
export { OVH_DEEPSEEK_MODEL_ID, OVH_PACE_DEFAULT_MS, ovhPaceMs, ovhPaceInfo, reserveOvhPaced };
export const DEFAULT_FILL_PROMPT = 'Reply with only the word OK.';
// Live 2026-12-29: Horde's GLM Steam queue ETA passed the old 5-minute
// budget and every 3-job slice was abandoned after its 10s grace. 15 minutes
// lets a queued job finish instead of churning fresh jobs into the backlog.
export const HORDE_FILLER_QUEUE_BUDGET_MS = 900_000;

function nowMs(now) {
  return typeof now === 'function' ? Number(now()) : Number(now);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

export function hordeGlmConcurrency(env = process.env) {
  const raw = Number(env?.TERMUX_CODE_HORDE_GLM_CONCURRENCY);
  const n = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : HORDE_GLM_MAX_CONCURRENCY;
  return Math.max(1, Math.min(HORDE_GLM_MAX_CONCURRENCY, n));
}

/** Horde GLM Steam model object pinned to the exact allowlisted worker id. */
export function hordeGlmModel() {
  const cfg = PROVIDERS.horde;
  return {
    id: GLM_STEAM_MODEL_ID,
    provider: 'horde',
    providerLabel: cfg?.label || 'AI Horde',
    source: 'daily-filler',
    free: true,
    auth: 'horde',
    envKey: null,
    url: cfg?.url,
    ctx: 4096,
    tools: false,
    noSignup: false,
    label: 'AI Horde GLM Steam 320B filler',
    params: hordeParams(GLM_STEAM_MODEL_ID),
  };
}

/** Resolve a registered direct model row for a plan step (or Horde filler). */
export function modelForPlanStep(step, env = process.env) {
  if (step?.filler) return hordeGlmModel();
  let models = [];
  try { models = directModels(env); } catch { models = []; }
  const found = models.find((m) => m.provider === step.provider && m.id === step.modelId);
  if (found) return found;
  const cfg = PROVIDERS[step.provider];
  const pm = (cfg?.models || []).find((m) => m.id === step.modelId) || {};
  return {
    id: step.modelId,
    provider: step.provider,
    providerLabel: cfg?.label || step.provider,
    source: 'direct',
    free: pm.free !== false,
    auth: cfg?.auth || 'none',
    envKey: cfg?.envKey || null,
    url: cfg?.url || null,
    ...pm,
  };
}

export function hordeGlmLedgerFile(env = process.env) {
  if (env?.TERMUX_CODE_HORDE_GLM_LEDGER_FILE) return env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE;
  return path.join(path.dirname(noSignupStateFile(env)), 'horde-glm-filler.json');
}

async function readHordeLedger(file, now) {
  const day = utcDayForCapacity(now);
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    if (raw && typeof raw === 'object' && raw.day === day && raw.jobs && typeof raw.jobs === 'object') {
      return { version: 1, day, jobs: raw.jobs };
    }
  } catch { /* fresh ledger */ }
  return { version: 1, day, jobs: {} };
}

async function writeHordeLedger(file, ledger) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(ledger, null, 2) + '\n', { mode: 0o600 });
  await fs.rename(tmp, file);
}

function estimateTokens(messages, text, usage) {
  const total = Number(usage?.total_tokens ?? usage?.totalTokens);
  const prompt = Number(usage?.prompt_tokens ?? usage?.input_tokens ?? usage?.promptTokens);
  const completion = Number(usage?.completion_tokens ?? usage?.output_tokens ?? usage?.completionTokens);
  let inputTokens = Number.isFinite(prompt) && prompt >= 0 ? Math.round(prompt) : 0;
  let outputTokens = Number.isFinite(completion) && completion >= 0 ? Math.round(completion) : 0;
  if (!inputTokens && !outputTokens) {
    let chars = 0;
    for (const m of Array.isArray(messages) ? messages : []) chars += String(m?.content ?? '').length;
    inputTokens = chars ? Math.ceil(chars / 4) : 0;
    outputTokens = text ? Math.ceil(text.length / 4) : 0;
  }
  const tokens = Number.isFinite(total) && total > 0 ? Math.round(total) : inputTokens + outputTokens;
  return { tokens, inputTokens, outputTokens };
}

/**
 * Count one REAL usable Horde GLM Steam answer in the GLM daily total under
 * its own `horde-glm-steam` row. Idempotent per Horde job id. An empty,
 * placeholder, garbled or truncated reply is never counted.
 */
export async function recordHordeGlmAnswer({
  env = process.env,
  now = Date.now(),
  jobId = null,
  reply = null,
  usage = null,
  latencyMs = null,
  worker = null,
  messages = [],
} = {}) {
  const replyObj = reply && typeof reply === 'object' ? reply : { text: String(reply ?? '') };
  const text = String(replyObj.text ?? '').trim();
  if (!text || replyObj.truncated === true || isUnusableReply(replyObj)) {
    return { counted: false, duplicate: false, reason: replyObj.truncated ? 'truncated generation' : 'unusable or empty reply' };
  }
  const at = nowMs(now);
  const file = hordeGlmLedgerFile(env);
  const key = String(jobId || `local-${at}-${Math.random().toString(36).slice(2)}`).trim();
  const { tokens, inputTokens, outputTokens } = estimateTokens(messages, text, usage);
  return withFileLock(`${file}.lock`, async () => {
    const ledger = await readHordeLedger(file, at);
    if (ledger.jobs[key]?.counted === true) {
      return { counted: false, duplicate: true, jobId: key, reason: 'job already counted today' };
    }
    const counted = await recordNoSignupAnswer(HORDE_GLM_PROVIDER_KEY, {
      modelId: GLM_STEAM_MODEL_ID,
      tokens,
      inputTokens,
      outputTokens,
      env,
      now: at,
    });
    const entry = {
      jobId: key,
      day: ledger.day,
      at: new Date(at).toISOString(),
      counted: true,
      modelId: GLM_STEAM_MODEL_ID,
      worker: worker || replyObj.servedModel || replyObj.hordeWorker || null,
      latencyMs: Number.isFinite(Number(latencyMs)) ? Math.round(Number(latencyMs)) : null,
      tokens,
      answerPreview: text.slice(0, 160),
    };
    ledger.jobs[key] = entry;
    const keep = Object.values(ledger.jobs).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500);
    ledger.jobs = Object.fromEntries(keep.map((e) => [e.jobId, e]));
    await writeHordeLedger(file, ledger);
    return {
      counted: true,
      duplicate: false,
      jobId: key,
      worker: entry.worker,
      tokens,
      inputTokens,
      outputTokens,
      requests: counted?.requests ?? null,
      modelRequests: counted?.modelRequests ?? null,
      answerPreview: entry.answerPreview,
    };
  }, { waitMs: 10_000, staleMs: 5_000, pollMs: 10 });
}

function sourceAvailable(row, now) {
  if (!row || row.counted === false) return false;
  const s = row.state || {};
  if (s.blocked || s.capped || s.poolEmpty || s.coolingDown) return false;
  if (Number.isFinite(row.capacityPerDay) && Number(s.requests) >= row.capacityPerDay) return false;
  return true;
}

function sourceUnavailableReason(row, now) {
  if (!row) return 'missing source';
  if (row.counted === false) return 'uncounted route (never counted toward GLM or DeepSeek)';
  const s = row.state || {};
  if (s.blocked) return 'blocked from this IP';
  if (s.poolEmpty) return 'pool out of credit (parked briefly)';
  if (s.capped) return 'daily cap reached';
  if (s.coolingDown) return 'cooldown';
  if (Number.isFinite(row.capacityPerDay) && Number(s.requests) >= row.capacityPerDay) return 'daily cap reached';
  return 'not available';
}

export function hordeFillerEligibleFromSnapshot(snap, now = Date.now()) {
  const at = nowMs(now);
  const glm = snap?.models?.glm;
  if (!glm) return { eligible: false, reason: 'no GLM summary' };
  if (glm.used >= DAILY_TARGET) return { eligible: false, reason: `GLM already at ${glm.used}/${DAILY_TARGET}` };
  const faster = glm.sources.filter((s) => s.counted !== false && !s.filler && s.confirmed && Number.isFinite(s.capacityPerDay));
  const available = faster.filter((s) => sourceAvailable(s, at));
  if (available.length) {
    return { eligible: false, reason: `faster GLM source${available.length > 1 ? 's' : ''} still available: ${available.map((s) => s.label).join(', ')}` };
  }
  const horde = glm.sources.find((s) => s.filler);
  if (!horde) return { eligible: false, reason: 'AI Horde GLM Steam source missing' };
  if (!sourceAvailable(horde, at)) return { eligible: false, reason: `AI Horde GLM Steam unavailable: ${sourceUnavailableReason(horde, at)}` };
  return {
    eligible: true,
    reason: `faster GLM sources used up or parked and GLM used ${glm.used}/${DAILY_TARGET}`,
    used: glm.used,
    remaining: Math.max(0, DAILY_TARGET - glm.used),
    horde,
  };
}

export async function hordeFillerEligible({ env = process.env, now = Date.now, snapshot = null } = {}) {
  const at = nowMs(now);
  const snap = snapshot || await capacitySnapshot({ env, now: at });
  return hordeFillerEligibleFromSnapshot(snap, at);
}

function buildPlanFromSnapshot(family, snap, now) {
  const at = nowMs(now);
  const target = snap?.models?.[family];
  if (!target) throw new Error(`unknown model family: ${family}`);
  const rank = { abliteratedai: 0, grexlabs: 1, freeseek: 2, ovh: 3 };
  // Uncensored rows fill the 200 target. Normal rows (GrexLabs, freeseek, OVH)
  // stay listed as failover-only steps, clearly labelled normal and never
  // counted; they are not selectable for the uncensored 200 fill.
  const directRows = target.sources
    .filter((s) => !s.filler && s.key !== 'vireonix')
    .sort((a, b) => {
      const au = a.counted === false ? 1 : 0;
      const bu = b.counted === false ? 1 : 0;
      if (au !== bu) return au - bu;
      return (rank[a.key] ?? 9) - (rank[b.key] ?? 9);
    });
  const otherDirectAvailable = family === 'deepseek'
    ? directRows.some((r) => r.key !== 'ovh' && sourceAvailable(r, at))
    : false;
  const steps = directRows.map((row) => {
    const uncensored = row.counted !== false;
    const baseAvailable = uncensored && sourceAvailable(row, at);
    // DeepSeek: let AbliteratedAI + GrexLabs + freeseek cover the first 150
    // before the OVH paced bonus is used; when they are capped/parked/blocked
    // (or 150 is reached), OVH becomes the available paced step.
    const ovhHeld = row.key === 'ovh' && baseAvailable && otherDirectAvailable && target.used < 150;
    const available = baseAvailable && !ovhHeld;
    const role = row.key === 'ovh' ? 'paced-bonus' : 'direct';
    return {
      key: row.key,
      provider: row.provider,
      modelId: row.familyModelIds?.[family]?.[0] || row.allocatedModelIds?.[0] || row.modelIds?.[0] || null,
      label: row.label,
      family,
      role: uncensored ? role : 'normal-fallback',
      uncensored,
      countedToward200: uncensored,
      filler: false,
      cap: row.capacityPerDay,
      usedToday: row.usedToday,
      shared: row.shared === true,
      paceMs: row.key === 'ovh' ? (Number.isFinite(Number(row.paceMs)) ? Number(row.paceMs) : OVH_PACE_DEFAULT_MS) : null,
      preferredAfterFirst150: row.key === 'ovh',
      available,
      reason: !uncensored
        ? 'normal fallback only (not uncensored); failover route, never counted toward the uncensored 200 target'
        : available ? 'ready' : ovhHeld ? 'other DeepSeek sources cover the first 150 first' : sourceUnavailableReason(row, at),
    };
  });
  if (family === 'glm') {
    const hordeElig = hordeFillerEligibleFromSnapshot(snap, at);
    for (const row of target.sources.filter((s) => s.filler)) {
      steps.push({
        key: row.key,
        provider: HORDE_GLM_PROVIDER_KEY,
        modelId: GLM_STEAM_MODEL_ID,
        label: row.label,
        family,
        role: 'filler',
        uncensored: true,
        countedToward200: true,
        filler: true,
        cap: null,
        usedToday: row.usedToday,
        maxParallel: hordeGlmConcurrency(),
        available: hordeElig.eligible,
        reason: hordeElig.eligible ? hordeElig.reason : hordeElig.reason,
      });
    }
  }
  return {
    family,
    label: target.label,
    target: DAILY_TARGET,
    used: target.used,
    leftToTarget: target.leftToTarget,
    confirmedCaps: target.dailyTotal,
    shortfall: target.shortfall,
    steps,
  };
}

export function dailyPlanSync({ family, env = process.env, now = Date.now } = {}) {
  const at = nowMs(now);
  return buildPlanFromSnapshot(family, capacitySnapshotSync({ env, now: at }), at);
}

export async function dailyPlan({ family, env = process.env, now = Date.now, snapshot = null } = {}) {
  const at = nowMs(now);
  const snap = snapshot || await capacitySnapshot({ env, now: at });
  return buildPlanFromSnapshot(family, snap, at);
}

function retryWaitMs(err) {
  // Respect the provider's full Retry-After (up to 7 days); OVH can report a
  // yearly cap (x-ratelimit-remaining-year: 0) with a multi-day retry-after.
  // Never shrink a long provider rest into a short retry burst.
  const max = 7 * 24 * 60 * 60 * 1000;
  const direct = Number(err?.retryAfterMs);
  if (Number.isFinite(direct) && direct > 0) return Math.max(1000, Math.min(max, Math.round(direct)));
  const sec = Number(err?.retryAfterSeconds ?? err?.retryAfter);
  if (Number.isFinite(sec) && sec > 0) return Math.max(1000, Math.min(max, Math.round(sec * 1000)));
  const m = /retry[- ]after[:= ]+(\d+)/i.exec(String(err?.message || ''));
  if (m) return Math.max(1000, Math.min(max, Number(m[1]) * 1000));
  return 60_000;
}

async function parkDirectError(provider, err, env, now) {
  const at = nowMs(now);
  if (provider === 'grexlabs' && (
    err?.cloudflareChallenge || err?.routeFailure === 'cloudflare-challenge'
    || err?.code === 'CLOUDFLARE_CHALLENGE' || /cloudflare|just a moment/i.test(String(err?.message || ''))
  )) {
    try {
      await recordGrexReachability({
        reachable: false,
        status: Number(err?.status) || 403,
        reason: 'blocked (Cloudflare challenge; use the phone IP or retry later)',
        env,
        now: at,
      });
    } catch { /* best-effort cache */ }
    return;
  }
  if (provider === 'freeseek' && (
    err?.poolEmpty || err?.code === 'NO_SIGNUP_POOL_EMPTY'
    || /free_tier_exhausted|pool out of credit|run out of credit|free tier has run out of credit/i.test(String(err?.message || ''))
  )) {
    try { await markNoSignupPoolEmpty('freeseek', { reason: 'pool out of credit (free tier exhausted); parked briefly', env, now: at }); } catch { /* local park only */ }
    return;
  }
  if (shouldRestNoSignupOnError(provider, err)) {
    try { await markNoSignupCapped(provider, { reason: providerRestReason(provider, err), env, now: at }); } catch { /* local rest only */ }
    return;
  }
  if (isNoSignupTransientRateLimit(provider, err)) {
    const waitMs = retryWaitMs(err);
    const seconds = Math.round(waitMs / 1000);
    const reason = waitMs > 300_000
      ? `rate-limited (HTTP ${Number(err?.status ?? err?.statusCode) || 429}; Retry-After ${seconds}s; long provider rest; provider cap respected, never bypassed)`
      : providerRestReason(provider, err);
    try {
      await markNoSignupCooldown(provider, {
        reason,
        ms: waitMs,
        env,
        now: at,
      });
    } catch { /* local rest only */ }
  }
}

/** Execute one direct (OpenAI-shaped) or paced-OVH step from the plan. */
export async function executeDirectPlanStep({
  step,
  family = step?.family || null,
  env = process.env,
  prompt = DEFAULT_FILL_PROMPT,
  now = Date.now,
  sleep = defaultSleep,
  completeImpl = complete,
  paceMs = null,
  maxOvhWaitMs = 180_000,
} = {}) {
  if (!step || step.filler) return { ok: false, family, skipped: true, error: 'not a direct plan step' };
  const nowFn = () => nowMs(now);
  const provider = step.provider;
  const modelId = step.modelId;
  let model;
  try { model = modelForPlanStep(step, env); } catch (err) {
    return { ok: false, family, provider, modelId, sourceKey: step.key, error: err?.message || 'model lookup failed' };
  }
  const startedAt = Date.now();
  const paced = step.role === 'paced-bonus' || provider === 'ovh';
  const reserve = paced
    ? await reserveOvhPaced({ env, now, sleep, maxWaitMs: maxOvhWaitMs, paceMs })
    : await reserveNoSignupCall(provider, { env, now: nowFn(), modelId });
  if (!reserve.ok) {
    return {
      ok: false, family, provider, modelId, sourceKey: step.key,
      skipped: true, capped: reserve.capped === true, blocked: reserve.blocked === true,
      rateLimited: reserve.rateLimited === true, poolEmpty: reserve.poolEmpty === true,
      error: reserve.reason || 'not reserved', latencyMs: Date.now() - startedAt,
    };
  }
  const messages = [{ role: 'user', content: prompt }];
  try {
    const reply = await completeImpl(model, messages, env, [], {
      stream: false,
      baseTools: false,
      maxTokens: 128,
      noSignupCapReserved: true,
    });
    const latencyMs = Date.now() - startedAt;
    if (reply?.truncated === true || isUnusableReply(reply)) {
      return { ok: false, family, provider, modelId, sourceKey: step.key, error: reply?.truncated ? 'truncated generation' : 'unusable reply', latencyMs, waitedMs: reserve.waitedMs || 0 };
    }
    return {
      ok: true,
      family,
      provider,
      modelId,
      sourceKey: step.key,
      answer: String(reply?.text ?? '').trim(),
      servedModel: reply?.servedModel || reply?.model || null,
      latencyMs,
      waitedMs: reserve.waitedMs || 0,
      paced,
      usage: reply?.usage || null,
    };
  } catch (err) {
    await parkDirectError(provider, err, env, nowFn);
    const retryAfterSeconds = Number(err?.retryAfterSeconds);
    return {
      ok: false, family, provider, modelId, sourceKey: step.key,
      error: err?.message || String(err),
      status: Number(err?.status ?? err?.statusCode) || null,
      ...(Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? { retryAfterSeconds } : {}),
      latencyMs: Date.now() - startedAt,
      waitedMs: reserve.waitedMs || 0,
    };
  }
}

/** One Horde GLM Steam filler call: exact pin, anonymous, real-answer-only count. */
export async function runHordeGlmFillerCall({
  env = process.env,
  prompt = DEFAULT_FILL_PROMPT,
  completeImpl = complete,
  now = Date.now,
  hordeQueueBudgetMs = HORDE_FILLER_QUEUE_BUDGET_MS,
  hordeModelFactory = hordeGlmModel,
  onProviderStatus = null,
  cancelJobImpl = cancelHordeJob,
} = {}) {
  const startedAt = Date.now();
  const jobIds = [];
  let firstJobAt = null;
  let model;
  try { model = hordeModelFactory(env); } catch (err) {
    return { ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID, error: err?.message || 'Horde model error', jobIds, latencyMs: 0 };
  }
  const messages = [{ role: 'user', content: prompt }];
  const active = liveTaskActive({ env });
  if (active) {
    return {
      ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID,
      skipped: true, yielded: true, transient: true, counted: false,
      error: 'yielded to active live task run', jobIds, latencyMs: 0,
    };
  }
  const ctl = new AbortController();
  let yielded = false;
  const yieldToLiveTask = () => {
    if (yielded) return;
    yielded = true;
    for (const jid of jobIds) {
      try { cancelJobImpl({ jobId: jid, apiKey: env?.AIHORDE_API_KEY || '0000000000' }).catch(() => {}); } catch { /* best effort */ }
    }
    try { ctl.abort(new Error('live task active')); } catch { /* already aborted */ }
  };
  // Ref'd on purpose: this poller is the only thing that can abort the
  // awaited completeImpl below when a live task starts. Unref'd, a
  // completeImpl with no other ref'd handles (never-answering route,
  // test fake) lets the event loop resolve first and the filler never
  // yields (CI: cancelledByParent, promise still pending). Cleared in
  // the finally below, so it never outlives the call.
  const yieldTimer = setInterval(() => {
    if (liveTaskActive({ env, lockPath: liveTaskLockPath(env) })) yieldToLiveTask();
  }, 500);
  const opts = {
    stream: false,
    baseTools: false,
    maxTokens: 128,
    pinStrict: true,
    manualModel: true,
    hordeQueueBudgetMs,
    signal: ctl.signal,
    onJobId: (id) => {
      if (id && !jobIds.includes(String(id))) {
        jobIds.push(String(id));
        if (firstJobAt === null) firstJobAt = Date.now();
      }
      if (yielded && id) {
        try { cancelJobImpl({ jobId: String(id), apiKey: env?.AIHORDE_API_KEY || '0000000000' }).catch(() => {}); } catch { /* best effort */ }
      }
    },
    ...(onProviderStatus ? { onProviderStatus } : {}),
  };
  try {
    const reply = await completeImpl(model, messages, env, [], opts);
    if (yielded) {
      return {
        ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID,
        skipped: true, yielded: true, transient: true, counted: false,
        error: 'yielded to active live task run', jobIds, latencyMs: Date.now() - startedAt,
      };
    }
    const latencyMs = Date.now() - startedAt;
    if (reply?.truncated === true || isUnusableReply(reply)) {
      // A transient empty/truncated reply must not hide the only GLM Steam
      // worker from the next filler slice; re-admit it after this attempt.
      try { reAdmitHordeWorker(GLM_STEAM_MODEL_ID); } catch { /* best-effort */ }
      return {
        ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID,
        error: reply?.truncated ? 'truncated generation' : 'unusable reply',
        transient: true,
        jobIds, latencyMs, answer: String(reply?.text ?? '').trim() || null,
      };
    }
    const lastJobId = jobIds[jobIds.length - 1] || null;
    const rec = await recordHordeGlmAnswer({
      env,
      now: nowMs(now),
      jobId: lastJobId,
      reply,
      usage: reply?.usage || null,
      latencyMs,
      worker: reply?.hordeWorker || reply?.servedModel || reply?.model || null,
      messages,
    });
    if (!rec.counted) {
      return {
        ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID,
        error: rec.reason || 'answer was not counted', duplicate: rec.duplicate === true,
        jobIds, jobId: rec.jobId || lastJobId, latencyMs,
      };
    }
    return {
      ok: true,
      family: 'glm',
      provider: HORDE_GLM_PROVIDER_KEY,
      modelId: GLM_STEAM_MODEL_ID,
      sourceKey: HORDE_GLM_PROVIDER_KEY,
      jobId: rec.jobId,
      jobIds,
      answer: String(reply.text).trim(),
      servedModel: reply?.servedModel || reply?.hordeWorker || reply?.model || null,
      worker: rec.worker || null,
      latencyMs,
      counted: true,
      duplicate: false,
      tokens: rec.tokens,
      usage: reply?.usage || null,
    };
  } catch (err) {
    if (yielded) {
      return {
        ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID,
        skipped: true, yielded: true, transient: true, counted: false,
        error: 'yielded to active live task run', jobIds, latencyMs: Date.now() - startedAt,
      };
    }
    const message = err?.message || String(err);
    const status = Number(err?.status) || null;
    const terminal = status === 401 || status === 403
      || /invalidapikey|invalid api key|forbidden|timeoutip|prohibited/i.test(message);
    // A provider_error / faulted job is transient: re-admit the worker for
    // the next filler slice instead of keeping it marked bad for 6 hours.
    if (!terminal) {
      try { reAdmitHordeWorker(GLM_STEAM_MODEL_ID); } catch { /* best-effort */ }
    }
    return {
      ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID,
      error: message,
      jobIds,
      hordeJobId: err?.hordeJobId || null,
      queueTimeout: err?.queueTimeout === true,
      transient: !terminal,
      status,
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    clearInterval(yieldTimer);
  }
}

/** True when a filler failure means the Horde queue itself refused service. */
export function hordeFillerQueueRefused(result) {
  if (!result || result.ok) return false;
  if (result.transient === true) return false;
  const status = Number(result.status) || null;
  if (status === 401 || status === 403) return true;
  const error = String(result.error || result.reason || '');
  if (/invalidapikey|invalid api key|forbidden|timeoutip|prohibited|payment required|"rc"\s*:\s*"(?:NoEligibleWorker|InvalidAPIKey|KudosUpfront|TimeoutIP)"|no uncensored workers online|worker status unavailable|queue rejected the job|PromptExceedsContext/i.test(error)) {
    return true;
  }
  return false;
}

/**
 * Run up to a small number of Horde GLM filler calls at the same time
 * (default 3, hard max 3), each with a separate Horde job id. Only starts
 * when faster GLM sources are used up/parked and GLM used < 200, and stops
 * if that changes or the 200 target is reached.
 */
export async function runHordeGlmFillerBatch({
  count = 1,
  env = process.env,
  prompt = DEFAULT_FILL_PROMPT,
  concurrency = null,
  completeImpl = complete,
  now = Date.now,
  hordeQueueBudgetMs = HORDE_FILLER_QUEUE_BUDGET_MS,
  onResult = null,
  onProviderStatus = null,
  hordeModelFactory = hordeGlmModel,
} = {}) {
  const nowFn = () => nowMs(now);
  const before = await capacitySnapshot({ env, now: nowFn() });
  const elig = hordeFillerEligibleFromSnapshot(before, nowFn());
  if (!elig.eligible) {
    return {
      ok: false, family: 'glm', countRequested: count, completed: 0, skipped: true,
      reason: elig.reason, results: [], usedBefore: before.models.glm.used, usedAfter: before.models.glm.used,
      leftAfter: before.models.glm.leftToTarget,
    };
  }
  const remaining = Math.max(0, DAILY_TARGET - before.models.glm.used);
  const requested = Math.max(1, Math.floor(Number(count) || 1));
  const totalTasks = Math.min(requested, remaining);
  const configConcurrency = hordeGlmConcurrency(env);
  const userConcurrency = Number.isFinite(Number(concurrency)) && Number(concurrency) >= 1 ? Math.floor(Number(concurrency)) : configConcurrency;
  const limit = Math.max(1, Math.min(configConcurrency, HORDE_GLM_MAX_CONCURRENCY, userConcurrency, totalTasks));
  const results = [];
  let nextIndex = 0;
  async function worker() {
    for (;;) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= totalTasks) return;
      const snapNow = await capacitySnapshot({ env, now: nowFn() });
      const eligNow = hordeFillerEligibleFromSnapshot(snapNow, nowFn());
      if (!eligNow.eligible) {
        const item = { ok: false, index: idx, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID, skipped: true, error: eligNow.reason, counted: false };
        results.push(item);
        try { onResult?.(item); } catch { /* display only */ }
        continue;
      }
      const r = await runHordeGlmFillerCall({
        env, prompt, completeImpl, now, hordeQueueBudgetMs, hordeModelFactory, onProviderStatus,
      });
      const item = { ...r, index: idx };
      results.push(item);
      try { onResult?.(item); } catch { /* display only */ }
      if (r.yielded) return;
    }
  }
  await Promise.all(Array.from({ length: limit }, () => worker()));
  results.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const after = await capacitySnapshot({ env, now: nowFn() });
  const completed = results.filter((r) => r.ok && r.counted).length;
  return {
    ok: completed > 0,
    family: 'glm',
    countRequested: requested,
    tasksSubmitted: totalTasks,
    completed,
    concurrency: limit,
    skipped: false,
    yielded: results.some((r) => r.yielded === true),
    usedBefore: before.models.glm.used,
    usedAfter: after.models.glm.used,
    leftAfter: after.models.glm.leftToTarget,
    results,
  };
}

/**
 * Run the Horde GLM filler in bounded slices until the GLM day count reaches
 * the target (200), the requested slice budget is met, faster GLM sources
 * become available again, or the Horde queue refuses service. A transient
 * provider_error/faulted/empty reply is waited out and retried on a later
 * slice; a real queue refusal stops at once.
 */
export async function runHordeGlmFillerLoop({
  env = process.env,
  prompt = DEFAULT_FILL_PROMPT,
  concurrency = null,
  completeImpl = complete,
  now = Date.now,
  sleep = defaultSleep,
  hordeQueueBudgetMs = HORDE_FILLER_QUEUE_BUDGET_MS,
  sliceSize = null,
  sliceDelayMs = 5_000,
  maxSlices = 60,
  maxZeroSlices = 6,
  onResult = null,
  onSlice = null,
  onProviderStatus = null,
  hordeModelFactory = hordeGlmModel,
} = {}) {
  const nowFn = () => nowMs(now);
  const results = [];
  let completed = 0;
  let slices = 0;
  let zeroSlices = 0;
  let stoppedReason = null;
  let queueRefused = false;
  const configConcurrency = hordeGlmConcurrency(env);
  const sliceCap = Number.isFinite(Number(sliceSize)) && Number(sliceSize) >= 1
    ? Math.min(HORDE_GLM_MAX_CONCURRENCY, configConcurrency, Math.floor(Number(sliceSize)))
    : Math.min(HORDE_GLM_MAX_CONCURRENCY, configConcurrency);
  const limitSlices = Math.max(1, Math.floor(Number(maxSlices) || 60));
  const zeroLimit = Math.max(1, Math.floor(Number(maxZeroSlices) || 6));
  for (;;) {
    const snap = await capacitySnapshot({ env, now: nowFn() });
    const used = snap.models.glm.used;
    const left = snap.models.glm.leftToTarget;
    if (used >= DAILY_TARGET) {
      stoppedReason = `GLM reached ${used}/${DAILY_TARGET}`;
      break;
    }
    const elig = hordeFillerEligibleFromSnapshot(snap, nowFn());
    if (!elig.eligible) {
      stoppedReason = elig.reason;
      break;
    }
    if (liveTaskActive({ env, lockPath: liveTaskLockPath(env) })) {
      await sleep(Math.min(Math.max(250, Number(sliceDelayMs) || 1000), 1000));
      continue;
    }
    if (slices >= limitSlices) {
      stoppedReason = `slice limit reached (${slices}/${limitSlices}) with GLM used ${used}/${DAILY_TARGET}`;
      break;
    }
    slices += 1;
    const need = Math.min(left, sliceCap);
    const batch = await runHordeGlmFillerBatch({
      count: need, env, prompt, concurrency, completeImpl, now, hordeQueueBudgetMs,
      onResult, onProviderStatus, hordeModelFactory,
    });
    if (batch.yielded || (batch.results || []).some((r) => r.yielded === true)) {
      slices -= 1;
      await sleep(Math.min(Math.max(250, Number(sliceDelayMs) || 1000), 1000));
      continue;
    }
    for (const r of batch.results || []) results.push({ ...r, slice: slices });
    const got = batch.completed || 0;
    completed += got;
    const after = await capacitySnapshot({ env, now: nowFn() });
    try {
      onSlice?.({
        slice: slices,
        completed: got,
        used: after.models.glm.used,
        leftTo200: after.models.glm.leftToTarget,
        fillerUsed: after.models.glm.fillerUsed,
        reason: stoppedReason,
      });
    } catch { /* display only */ }
    if (got > 0) {
      zeroSlices = 0;
      continue;
    }
    if (!batch.results?.length) {
      stoppedReason = batch.reason || 'Horde filler skipped';
      break;
    }
    const refusal = batch.results.find((r) => hordeFillerQueueRefused(r));
    if (refusal) {
      queueRefused = true;
      stoppedReason = `Horde queue refused: ${String(refusal.error || refusal.reason || 'refused').slice(0, 200)}`;
      break;
    }
    zeroSlices += 1;
    if (zeroSlices >= zeroLimit) {
      stoppedReason = `Horde filler made no progress for ${zeroSlices} slice(s): ${String(batch.results[0]?.error || 'failed').slice(0, 200)}`;
      break;
    }
    if (sliceDelayMs > 0) await sleep(sliceDelayMs);
  }
  const after = await capacitySnapshot({ env, now: nowFn() });
  return {
    ok: completed > 0,
    family: 'glm',
    completed,
    slices,
    queueRefused,
    stoppedReason,
    results,
    usedBefore: null,
    usedAfter: after.models.glm.used,
    leftAfter: after.models.glm.leftToTarget,
    fillerUsedAfter: after.models.glm.fillerUsed,
  };
}

/**
 * Execute the daily plan for a family. GLM tries faster sources first, then
 * runs the Horde filler in background slices until the requested count or
 * GLM day target (untilTarget) is reached or the queue refuses. DeepSeek
 * tries the other DeepSeek sources first (first 150) and then paces OVH
 * 2/min, 31s apart.
 */
export async function runDailyFillBatch({
  family = 'glm',
  count = 1,
  env = process.env,
  prompt = DEFAULT_FILL_PROMPT,
  concurrency = null,
  completeImpl = complete,
  now = Date.now,
  sleep = defaultSleep,
  hordeQueueBudgetMs = HORDE_FILLER_QUEUE_BUDGET_MS,
  maxOvhWaitMs = 180_000,
  paceMs = null,
  maxAttempts = null,
  untilTarget = false,
  sliceSize = null,
  sliceDelayMs = 5_000,
  maxSlices = 60,
  maxZeroSlices = 6,
  onResult = null,
  onSlice = null,
  onProviderStatus = null,
  hordeModelFactory = hordeGlmModel,
} = {}) {
  const nowFn = () => nowMs(now);
  const before = await capacitySnapshot({ env, now: nowFn() });
  const requested = untilTarget
    ? Math.max(1, DAILY_TARGET - before.models[family].used)
    : Math.max(1, Math.floor(Number(count) || 1));
  const results = [];
  let successes = 0;
  const limit = maxAttempts != null && Number.isFinite(Number(maxAttempts)) ? Math.max(1, Math.floor(Number(maxAttempts))) : requested * 4 + 20;
  let attempts = 0;
  let fillerStoppedReason = null;
  let fillerQueueRefused = false;
  let fillerSlices = 0;
  while (successes < requested && attempts < limit) {
    attempts += 1;
    const snap = await capacitySnapshot({ env, now: nowFn() });
    const plan = buildPlanFromSnapshot(family, snap, nowFn());
    const step = plan.steps.find((s) => s.available);
    if (!step) {
      results.push({ ok: false, family, skipped: true, error: 'no available source in daily plan', steps: plan.steps.map((s) => ({ key: s.key, available: s.available, reason: s.reason })) });
      break;
    }
    if (step.filler) {
      const need = requested - successes;
      const loop = await runHordeGlmFillerLoop({
        env, prompt, concurrency, completeImpl, now, sleep, hordeQueueBudgetMs,
        sliceSize: sliceSize ?? concurrency ?? hordeGlmConcurrency(env),
        sliceDelayMs, maxSlices, maxZeroSlices,
        onResult, onSlice, onProviderStatus, hordeModelFactory,
      });
      for (const r of loop.results) results.push(r);
      successes += loop.completed;
      fillerSlices += loop.slices;
      fillerStoppedReason = loop.stoppedReason;
      fillerQueueRefused = loop.queueRefused;
      if (loop.completed === 0) {
        results.push({ ok: false, family, skipped: true, queueRefused: loop.queueRefused, error: loop.stoppedReason || 'Horde filler stopped' });
      }
      // A faster GLM route's short cooldown can expire mid-filler. Do not end
      // the whole batch: let the outer loop try that source, and if it is
      // still blocked/capped the next iteration returns to the filler.
      if (/^faster GLM source/.test(String(loop.stoppedReason || ''))) continue;
      // Loop ended at target, slice limit, or queue refusal; do not spin.
      break;
    }
    const result = await executeDirectPlanStep({
      step, family, env, prompt, now, sleep, completeImpl, paceMs, maxOvhWaitMs,
    });
    const item = { ...result, index: results.length };
    results.push(item);
    if (result.ok) successes += 1;
    try { onResult?.(item); } catch { /* display only */ }
  }
  const after = await capacitySnapshot({ env, now: nowFn() });
  return {
    ok: successes > 0,
    family,
    countRequested: requested,
    completed: successes,
    attempts,
    untilTarget,
    fillerSlices,
    fillerStoppedReason,
    fillerQueueRefused,
    usedBefore: before.models[family].used,
    usedAfter: after.models[family].used,
    leftAfter: after.models[family].leftToTarget,
    results,
  };
}

export { defaultSleep };
