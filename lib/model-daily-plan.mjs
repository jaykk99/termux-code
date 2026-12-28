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
 *   DeepSeek. OVH calls are paced at least 30s apart (2/min) instead of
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
import { PROVIDERS, directModels, hordeParams } from './models.mjs';

export const GLM_STEAM_MODEL_ID = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
export const HORDE_GLM_PROVIDER_KEY = 'horde-glm-steam';
export const OVH_DEEPSEEK_MODEL_ID = 'DeepSeek-V4.1-Flash-1017';
export const HORDE_GLM_MAX_CONCURRENCY = 3;
export const OVH_PACE_DEFAULT_MS = 30_000;
export const DEFAULT_FILL_PROMPT = 'Reply with only the word OK.';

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

export function ovhPaceMs(env = process.env) {
  const raw = Number(env?.TERMUX_CODE_OVH_PACE_MS);
  return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : OVH_PACE_DEFAULT_MS;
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
  const directRows = target.sources
    .filter((s) => s.counted !== false && !s.filler)
    .sort((a, b) => (rank[a.key] ?? 9) - (rank[b.key] ?? 9));
  const otherDirectAvailable = family === 'deepseek'
    ? directRows.some((r) => r.key !== 'ovh' && sourceAvailable(r, at))
    : false;
  const steps = directRows.map((row) => {
    const baseAvailable = sourceAvailable(row, at);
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
      role,
      filler: false,
      cap: row.capacityPerDay,
      usedToday: row.usedToday,
      shared: row.shared === true,
      paceMs: row.key === 'ovh' ? (Number.isFinite(Number(row.paceMs)) ? Number(row.paceMs) : OVH_PACE_DEFAULT_MS) : null,
      preferredAfterFirst150: row.key === 'ovh',
      available,
      reason: available ? 'ready' : ovhHeld ? 'other DeepSeek sources cover the first 150 first' : sourceUnavailableReason(row, at),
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

/** Time to wait before the next paced OVH DeepSeek call (2/min => 30s gap). */
export function ovhPaceInfo({ env = process.env, now = Date.now, paceMs = null, snapshot = null } = {}) {
  const at = nowMs(now);
  const snap = snapshot || capacitySnapshotSync({ env, now: at });
  const row = snap?.models?.deepseek?.sources?.find((s) => s.key === 'ovh') || null;
  const state = row?.state || {};
  const pace = paceMs != null && Number.isFinite(Number(paceMs)) ? Math.max(0, Math.round(Number(paceMs))) : ovhPaceMs(env);
  const lastAtMatch = state.models?.[OVH_DEEPSEEK_MODEL_ID]?.lastAt;
  const lastAt = Date.parse(lastAtMatch || '');
  const cooldownUntil = Date.parse(state.cooldownUntil || '');
  let waitMs = 0;
  const reasons = [];
  if (Number.isFinite(lastAt) && pace > 0) {
    const w = lastAt + pace - at;
    if (w > waitMs) { waitMs = w; reasons.push(`pace ${pace}ms after last OVH call`); }
  }
  if (Number.isFinite(cooldownUntil) && cooldownUntil > at) {
    const w = cooldownUntil - at;
    if (w > waitMs) { waitMs = w; reasons.push('OVH cooldown/Retry-After'); }
  }
  return {
    waitMs: Math.max(0, Math.ceil(waitMs)),
    nextAt: new Date(at + Math.max(0, waitMs)).toISOString(),
    lastAt: Number.isFinite(lastAt) ? new Date(lastAt).toISOString() : null,
    cooldownUntil: Number.isFinite(cooldownUntil) ? new Date(cooldownUntil).toISOString() : null,
    paceMs: pace,
    reason: reasons.join('; '),
    available: sourceAvailable(row, at),
  };
}

/**
 * Reserve one OVH DeepSeek request only when its paced slot and cooldown are
 * open, waiting in between (2/min, not a burst). Never bypasses 2/min; a
 * burst attempt is waited out instead of burning a 429.
 */
export async function reserveOvhPaced({
  env = process.env,
  now = Date.now,
  sleep = defaultSleep,
  maxWaitMs = 180_000,
  paceMs = null,
} = {}) {
  const nowFn = () => nowMs(now);
  let waited = 0;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const t = nowFn();
    const info = ovhPaceInfo({ env, now: t, paceMs });
    if (info.waitMs > 0) {
      if (waited + info.waitMs > maxWaitMs) {
        return {
          ok: false, provider: 'ovh', capped: false, rateLimited: true, paced: true,
          reason: `OVH pacing wait ${Math.ceil(info.waitMs / 1000)}s exceeds the ${Math.ceil(maxWaitMs / 1000)}s wait limit (${info.reason})`,
          waitMs: info.waitMs, waitedMs: waited,
        };
      }
      await sleep(info.waitMs);
      waited += info.waitMs;
      continue;
    }
    const cap = await reserveNoSignupCall('ovh', { env, now: nowFn(), modelId: OVH_DEEPSEEK_MODEL_ID });
    if (cap.ok) return { ...cap, waitedMs: waited, paced: true };
    if (cap.rateLimited && attempt < 5) {
      const w = Math.max(100, Number(cap.retryAfterMs) || ovhPaceMs(env) || OVH_PACE_DEFAULT_MS);
      if (waited + w > maxWaitMs) return { ...cap, waitedMs: waited, paced: true };
      await sleep(w);
      waited += w;
      continue;
    }
    return { ...cap, waitedMs: waited, paced: true };
  }
  return { ok: false, provider: 'ovh', rateLimited: true, capped: false, paced: true, reason: 'OVH pacing retries exhausted', waitedMs: waited };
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
  hordeQueueBudgetMs = 300_000,
  hordeModelFactory = hordeGlmModel,
  onProviderStatus = null,
} = {}) {
  const startedAt = Date.now();
  const jobIds = [];
  let firstJobAt = null;
  let model;
  try { model = hordeModelFactory(env); } catch (err) {
    return { ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID, error: err?.message || 'Horde model error', jobIds, latencyMs: 0 };
  }
  const messages = [{ role: 'user', content: prompt }];
  const opts = {
    stream: false,
    baseTools: false,
    maxTokens: 128,
    pinStrict: true,
    manualModel: true,
    hordeQueueBudgetMs,
    onJobId: (id) => {
      if (id && !jobIds.includes(String(id))) {
        jobIds.push(String(id));
        if (firstJobAt === null) firstJobAt = Date.now();
      }
    },
    ...(onProviderStatus ? { onProviderStatus } : {}),
  };
  try {
    const reply = await completeImpl(model, messages, env, [], opts);
    const latencyMs = Date.now() - startedAt;
    if (reply?.truncated === true || isUnusableReply(reply)) {
      return {
        ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID,
        error: reply?.truncated ? 'truncated generation' : 'unusable reply',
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
    return {
      ok: false, family: 'glm', provider: HORDE_GLM_PROVIDER_KEY, modelId: GLM_STEAM_MODEL_ID,
      error: err?.message || String(err),
      jobIds,
      hordeJobId: err?.hordeJobId || null,
      queueTimeout: err?.queueTimeout === true,
      status: Number(err?.status) || null,
      latencyMs: Date.now() - startedAt,
    };
  }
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
  hordeQueueBudgetMs = 300_000,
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
    usedBefore: before.models.glm.used,
    usedAfter: after.models.glm.used,
    leftAfter: after.models.glm.leftToTarget,
    results,
  };
}

/**
 * Execute the daily plan for a family. GLM tries faster sources first, then
 * runs the Horde filler batch once those are used up/parked. DeepSeek tries
 * the other DeepSeek sources first (first 150) and then paces OVH 2/min.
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
  hordeQueueBudgetMs = 300_000,
  maxOvhWaitMs = 180_000,
  paceMs = null,
  maxAttempts = null,
  onResult = null,
  onProviderStatus = null,
} = {}) {
  const nowFn = () => nowMs(now);
  const requested = Math.max(1, Math.floor(Number(count) || 1));
  const before = await capacitySnapshot({ env, now: nowFn() });
  const results = [];
  let successes = 0;
  const limit = maxAttempts != null && Number.isFinite(Number(maxAttempts)) ? Math.max(1, Math.floor(Number(maxAttempts))) : requested * 4 + 20;
  let attempts = 0;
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
      const batch = await runHordeGlmFillerBatch({
        count: need, env, prompt, concurrency, completeImpl, now, hordeQueueBudgetMs, onResult, onProviderStatus,
      });
      for (const r of batch.results) {
        results.push(r);
        if (r.ok && r.counted) successes += 1;
      }
      if (!batch.results.length) results.push({ ok: false, family, skipped: true, error: batch.reason || 'Horde filler skipped' });
      // One filler batch handles the remaining concurrent Horde calls; do
      // not spin on failed jobs and resubmit blindly.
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
    usedBefore: before.models[family].used,
    usedAfter: after.models[family].used,
    leftAfter: after.models[family].leftToTarget,
    results,
  };
}

export { defaultSleep };
