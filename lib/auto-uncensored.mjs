/**
 * Round 13: the `auto` model that only ever picks between the three
 * uncensored routes:
 *   - abliteratedai/deepseek-v4.1-flash-abliterated
 *   - abliteratedai/glm-5.3-flash-abliterated
 *   - horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3
 *
 * Normal routes (GrexLabs, OVH, freeseek, Vireonix, Venice guest, etc.) are
 * never added to this plan and never reachable through an auto walk. The
 * planner honours real cap/park state and recorded health; when every
 * uncensored route is out, the renderer names each one and its reason.
 */
import {
  AUTO_UNCENSORED_ROUTE_DEFS,
  isAutoUncensoredModel,
  autoVirtualModel,
} from './only-two-models.mjs';
import { capacitySnapshotSync } from './model-capacity.mjs';
import { hordeWorkerBad, normalizeIdentityPart } from './models.mjs';
import { isNoSignupProvider, noSignupFailureReason } from './no-signup-routes.mjs';
import { abliteratedPromptTooLongMessage } from './abliterated-prompt.mjs';
import { providerFailureKind } from './provider-diagnostics.mjs';
import { shortRouteLabel } from './clean-screen.mjs';

export { isAutoUncensoredModel, autoVirtualModel };

function routeKey(provider, id) {
  return `${String(provider ?? '').trim().toLowerCase()}/${String(id ?? '').trim()}`.toLowerCase();
}

function findRouteModel(models, def) {
  const list = Array.isArray(models) ? models : [];
  return list.find((m) => m && !isAutoUncensoredModel(m)
    && normalizeIdentityPart(m.provider) === def.provider
    && String(m.id ?? '').trim() === def.id) || null;
}

function sourceFor(snapshot, def) {
  const family = snapshot?.models?.[def.family];
  const sources = Array.isArray(family?.uncensoredSources) ? family.uncensoredSources : [];
  return sources.find((s) => s.key === def.capKey) || null;
}

function sessionBad(sessionBadModels, key, now) {
  if (!sessionBadModels) return false;
  if (sessionBadModels instanceof Map) {
    const until = Number(sessionBadModels.get(key));
    return Number.isFinite(until) && until > now;
  }
  if (sessionBadModels instanceof Set) return sessionBadModels.has(key);
  return false;
}

export function autoAttemptPlainReason(attempt) {
  if (!attempt || typeof attempt !== 'object') return 'route failed or unavailable';
  const provider = String(attempt.provider ?? '').trim().toLowerCase();
  const reason = typeof attempt.reason === 'string' && attempt.reason.trim() ? attempt.reason.trim() : '';
  const raw = attempt.error;
  const text = String(raw?.message ?? raw ?? '');
  // A long-prompt 403 is a prompt-size gate, not a daily cap. Keep the
  // measured size and advice ahead of every generic cap category.
  if (attempt.promptLengthGate === true || raw?.promptLengthGate === true || raw?.code === 'ABLITERATED_PROMPT_TOO_LONG'
    || /AbliteratedAI trial refuses prompts longer than/i.test(`${text} ${reason}`)) {
    const exact = /AbliteratedAI trial refuses prompts longer than[\s\S]*?Shrink the prompt or use another route\.?/i.exec(`${text} ${reason}`)?.[0];
    if (exact) return exact;
    const chars = attempt.promptChars ?? raw?.promptChars ?? 0;
    return abliteratedPromptTooLongMessage(chars);
  }
  // Cap/trial-verification detail wins over a generic category such as
  // "quota/rate limit", so the all-out block says why the route is out.
  if (attempt.capped === true || raw?.capped === true || raw?.code === 'NO_SIGNUP_DAILY_CAP'
    || /^capped:|daily (?:limit|cap)|trial[_ ]verification|verification required|resets? 00:00 UTC/i.test(`${text} ${reason}`)) {
    if (/trial[_ ]verification|verification required|verify in the playground/i.test(`${text} ${reason}`)
        && provider === 'abliteratedai') {
      return 'trial verification required (HTTP 403); verify in the Playground at https://abliteratedai.io/playground or use a personal key';
    }
    const detail = reason.replace(/^capped:\s*/i, '').trim();
    if (detail && !/^(?:daily cap reached|daily limit reached|quota\/rate limit|capped)(?:;.*)?$/i.test(detail)) return detail;
    return 'daily cap reached; resets 00:00 UTC';
  }
  if (reason) return reason;
  if (/\bguardrail\b/i.test(text)) return 'guardrail fallback reply; not an answer';
  if (isNoSignupProvider(provider)) {
    const mapped = noSignupFailureReason(attempt);
    if (mapped) return mapped;
  }
  const kind = providerFailureKind(raw?.cause ?? raw ?? text);
  const map = {
    'IP access block': 'access blocked from this connection (Horde TimeoutIP)',
    'auth/access': 'access refused (HTTP 401/403)',
    'Cloudflare challenge': 'Cloudflare challenge page (route blocked)',
    'quota/rate limit': 'rate-limited; try again shortly',
    'queue timeout': 'timed out waiting in the queue',
    timeout: 'timed out',
    'no eligible workers': 'no uncensored worker online',
    'empty reply': 'empty or unusable reply',
    network: 'network unreachable',
    'service error': 'provider server error',
    'worker job failed': 'worker job failed in the queue',
    'worker status unavailable': 'worker status unavailable',
    'queue rejected': 'queue rejected the job',
    'degenerate reply': 'degenerate reply',
    'prompt replay': 'worker replayed the prompt',
    'request rejected': 'request rejected by the provider',
    stalled: 'stalled with no progress',
  };
  return map[kind] || 'route failed or unavailable';
}

/**
 * Build the strict auto-uncensored plan from the current catalogue.
 * Returns { eligible: [{def, model, score, ...}], attempts: [pre-failures], all }.
 * Only the three canonical uncensored routes can appear in `eligible`.
 */
export function autoUncensoredPlan(models, {
  env = process.env,
  now = Date.now(),
  snapshot = null,
  tracker = null,
  routeHealth = null,
  sessionBadModels = null,
} = {}) {
  const snap = snapshot || capacitySnapshotSync({ env, now });
  const all = [];
  for (let order = 0; order < AUTO_UNCENSORED_ROUTE_DEFS.length; order += 1) {
    const def = AUTO_UNCENSORED_ROUTE_DEFS[order];
    const model = findRouteModel(models, def);
    const source = sourceFor(snap, def);
    const state = source?.state || {};
    const base = {
      def,
      key: def.key,
      order,
      model,
      provider: def.provider,
      modelId: def.id,
      label: def.label,
      remainingDaily: null,
      latencyMs: null,
      queueSeconds: 0,
      score: 0,
    };
    const out = (reason) => ({ ...base, out: true, reason });
    if (!model) {
      all.push(out('not listed in the current catalogue (worker offline or catalogue unavailable)'));
      continue;
    }
    if (model.disabled === true) {
      all.push(out('disabled in the current catalogue'));
      continue;
    }
    if (def.provider === 'horde' && hordeWorkerBad(def.id)) {
      all.push(out('no usable worker right now (worker marked bad this session)'));
      continue;
    }
    if (sessionBad(sessionBadModels, def.key, now) || tracker?.isBadModel?.(def.provider, def.id)) {
      all.push(out('rejected as an unknown model this session'));
      continue;
    }
    let parked = false;
    let parkedReason = '';
    if (tracker?.modelParked?.(def.provider, def.id)) {
      // Round-17: a short park is a demotion, not a removal. Keep the route
      // eligible at the end of the auto order so a late step can still use it;
      // truly down routes (blocked/capped/cooling) stay out below.
      parked = true;
      parkedReason = tracker?.modelParkReason?.(def.provider, def.id) || 'parked after a timed-out attempt';
    }
    if (state.blocked) {
      all.push(out(autoAttemptPlainReason({ provider: def.provider, modelId: def.id, reason: state.reason || 'blocked from this IP' })));
      continue;
    }
    if (state.poolEmpty) {
      all.push(out(autoAttemptPlainReason({ provider: def.provider, modelId: def.id, reason: state.reason || 'pool out of credit; parked briefly' })));
      continue;
    }
    if (tracker?.isQuotaBlocked?.(def.provider)) {
      all.push(out(parkedReason || 'parked or rate-limited after a provider quota answer'));
      continue;
    }
    if (tracker?.isCoolingDown?.(def.provider)) {
      all.push(out(parkedReason || 'cooling down after repeated failures'));
      continue;
    }
    if (state.capped) {
      all.push(out(autoAttemptPlainReason({ provider: def.provider, modelId: def.id, reason: state.reason || 'daily cap reached; resets 00:00 UTC' })));
      continue;
    }
    if (state.coolingDown) {
      all.push(out(autoAttemptPlainReason({ provider: def.provider, modelId: def.id, reason: state.reason || 'cooling down after a rate limit; try again shortly' })));
      continue;
    }
    let remaining = null;
    if (def.finiteDailyCap) {
      const cap = Number(source?.capacityPerDay ?? (def.capKey === 'abliteratedai' ? 20 : 0));
      const used = Number(source?.sharedPoolUsed ?? source?.usedToday ?? 0) || 0;
      remaining = Number.isFinite(cap) && cap > 0 ? Math.max(0, cap - used) : null;
      if (remaining === 0) {
        all.push(out('daily cap reached; resets 00:00 UTC'));
        continue;
      }
    }
    const latency = Number(routeHealth?.latencyP50Ms?.(def.key));
    const latencyMs = Number.isFinite(latency) && latency > 0 ? latency : null;
    const eta = Number(model.eta);
    const queued = Number(model.queued) || 0;
    const queueSeconds = (Number.isFinite(eta) && eta > 0 ? eta : 0) + (queued > 0 ? queued / 50 : 0);
    const load = (latencyMs ? latencyMs / 1000 : 0) + queueSeconds;
    const remainingBonus = remaining == null ? 0 : Math.min(remaining, 20) * 0.75;
    const score = load - remainingBonus;
    all.push({
      ...base,
      out: false,
      ...(parked ? { parked: true, parkedReason, reason: parkedReason } : {}),
      remainingDaily: remaining,
      latencyMs,
      queueSeconds,
      score,
    });
  }
  const eligible = all
    .filter((row) => !row.out)
    .sort((a, b) => ((a.parked ? 1 : 0) - (b.parked ? 1 : 0)) || (a.score - b.score) || (a.order - b.order));
  const attempts = all
    .filter((row) => row.out)
    .map((row) => ({
      provider: row.provider,
      modelId: row.modelId,
      model: row.modelId,
      key: row.key,
      label: row.label,
      ok: false,
      skipped: true,
      reason: row.reason,
      error: `skipped: ${row.reason}`,
      capped: /cap|verification/i.test(row.reason),
    }));
  return { eligible, attempts, all };
}

/**
 * Plain block naming all three uncensored routes and why each is out.
 * Never mentions or calls a normal route as an option.
 */
/** One plain state per route from the attempt's real fields: capped,
 *  queued, timed out, refused, or a safe fallback. Never invents a reason. */
export function autoRouteTruthStatus(attempt = {}) {
  if (!attempt || typeof attempt !== 'object') return 'failed';
  if (attempt.promptLengthGate === true || /prompt too long|refuses prompts longer/i.test(`${attempt.reason || ''} ${attempt.error?.message || attempt.error || ''}`)) {
    return 'refused';
  }
  const text = `${attempt.reason || ''} ${attempt.kind || ''} ${attempt.error?.message || attempt.error || ''}`.toLowerCase();
  if (attempt.capped === true || attempt.error?.capped === true || attempt.error?.code === 'NO_SIGNUP_DAILY_CAP'
    || /cap reached|daily cap|daily limit|trial[_ ]verification|verification required|quota|rate.?limit|http 429|\b429\b|resets? 00:00 utc/.test(text)) {
    return 'capped';
  }
  if (/timeout|timed out|time-out|stalled|deadline/.test(text)) return 'timed out';
  if (/queue|queued|horde job|job[_ ]?id|\beta\b/.test(text)) return 'queued';
  if (/guardrail|auth|access|forbidden|unauthorized|http 40[13]|\b40[13]\b|refus|reject|blocked/.test(text)) return 'refused';
  if (/empty|no usable reply|no reply|no answer|nothing usable/.test(text)) return 'no reply';
  if (/network|dns|connect|socket|fetch failed/.test(text)) return 'network error';
  if (/service|http 5\d\d|\b5\d\d\b|upstream/.test(text)) return 'service error';
  return attempt.skipped ? 'skipped' : 'failed';
}

/** One short line naming every auto route and what really happened to it. */
export function autoFailureTruthLine(input = {}) {
  const attempts = Array.isArray(input) ? input : (Array.isArray(input.attempts) ? input.attempts : []);
  const preFailures = Array.isArray(input?.preFailures) ? input.preFailures : [];
  const statuses = new Map();
  const capProviders = new Set();
  for (const attempt of [...preFailures, ...attempts]) {
    if (!attempt || typeof attempt !== 'object') continue;
    const key = attempt.key
      ? String(attempt.key).toLowerCase()
      : routeKey(attempt.provider, attempt.modelId ?? attempt.id ?? attempt.model);
    if (key && !statuses.has(key)) statuses.set(key, autoRouteTruthStatus(attempt));
    if (autoRouteTruthStatus(attempt) === 'capped') {
      const provider = String(attempt.provider ?? '').trim().toLowerCase();
      if (provider) capProviders.add(provider);
    }
  }
  const rows = AUTO_UNCENSORED_ROUTE_DEFS.map((def) => {
    let status = statuses.get(def.key.toLowerCase());
    const byRoute = [...preFailures, ...attempts].find((a) => a
      && routeKey(a.provider, a.modelId ?? a.id ?? a.model) === def.key.toLowerCase());
    if (!status && byRoute) status = autoRouteTruthStatus(byRoute);
    if (!status && capProviders.has(def.provider)) status = 'capped';
    return `${shortRouteLabel(def.key, 28)}=${status || 'not tried'}`;
  });
  return `Auto route truth: ${rows.join(', ')}`;
}

export function autoUncensoredAllOutLines(input = {}) {
  const attempts = Array.isArray(input) ? input : (Array.isArray(input.attempts) ? input.attempts : []);
  const preFailures = Array.isArray(input?.preFailures) ? input.preFailures : [];
  const reasons = new Map();
  const remember = (attempt) => {
    if (!attempt || typeof attempt !== 'object') return;
    const key = attempt.key
      ? String(attempt.key).toLowerCase()
      : routeKey(attempt.provider, attempt.modelId ?? attempt.id ?? attempt.model);
    if (!key || reasons.has(key)) return;
    reasons.set(key, autoAttemptPlainReason(attempt));
  };
  for (const attempt of preFailures) remember(attempt);
  for (const attempt of attempts) {
    if (attempt && attempt.ok) continue;
    remember(attempt);
  }
  // A shared provider cap (AbliteratedAI) can stop the sibling route from
  // being tried at all. Say that plainly instead of "no answer".
  const capProviders = new Set();
  for (const attempt of [...preFailures, ...attempts]) {
    if (!attempt || typeof attempt !== 'object') continue;
    const provider = String(attempt.provider ?? '').trim().toLowerCase();
    if (provider && /cap|verification|rate limit/i.test(autoAttemptPlainReason(attempt))) capProviders.add(provider);
  }
  const routeLines = AUTO_UNCENSORED_ROUTE_DEFS.map((def) => {
    let reason = reasons.get(def.key.toLowerCase());
    if (!reason && capProviders.has(def.provider)) {
      reason = `same ${def.provider === 'abliteratedai' ? 'AbliteratedAI' : def.provider} daily cap reached; not tried`;
    }
    return `${def.label} (${def.key}) — ${reason || 'no answer this turn'}`;
  });
  const allReasons = routeLines.join(' ');
  const advice = [];
  if (/refuses prompts longer than|prompt too long/i.test(allReasons)) {
    advice.push('Shrink the prompt for AbliteratedAI, or use a route that accepts the full prompt.');
  }
  if (/daily cap|cap reached|00:00 UTC|rate.?limit|verification required/i.test(allReasons)) {
    advice.push('Wait for the daily caps to reset at 00:00 UTC, or retry shortly.');
  }
  if (!advice.length) advice.push('Retry shortly.');
  return [
    'All uncensored routes are out right now. Auto (uncensored only) did not use any normal route.',
    ...routeLines,
    autoFailureTruthLine({ attempts, preFailures }),
    ...advice,
  ];
}

export function autoUncensoredAllOutText(input = {}) {
  return autoUncensoredAllOutLines(input).join(' ');
}
