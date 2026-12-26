/**
 * Flagship planner/reviewer role gates (Claude-level loop).
 *
 * The 100B+ flagship (GLM-Steam-320B) is a planner/reviewer, never
 * the step driver: ~131s a generation is fine once for a plan or a
 * verify-fail diagnosis, ruinous per tool call. Workhorse tier-3
 * rungs drive. These gates are strict on purpose, no queue suicide:
 * eta must be known and <=15s (workers>=2 does not bypass), Venice
 * guest is never selected (picker/last resort, cap), demigod is
 * excluded by isBigFlagship, manual pins skip role calls entirely.
 * Any gate miss = harness plan / plain failure message, no call.
 */
import { isBigFlagship, modelParams, modelTier } from './task-routing.mjs';
import { ETA_FLAGSHIP_IDLE_SECONDS, ETA_IDLE_SECONDS, etaOf } from './eta-policy.mjs';
import { isGuestModel } from './models.mjs';

export const FLAGSHIP_IDLE_ETA_SECONDS = ETA_FLAGSHIP_IDLE_SECONDS;
export const FLAGSHIP_PLAN_BUDGET_MS = 150_000;
export const FLAGSHIP_REVIEW_BUDGET_MS = 120_000;
export const WORKHORSE_REVIEW_BUDGET_MS = 60_000;

// etaOf from eta-policy: negative/boolean eta is unknown, never idle.

export function isIdleFlagship(model, { manualPin = false } = {}) {
  if (!model || manualPin) return false;
  if (isGuestModel(model)) return false; // audit 476: internal role calls never spend guest, alias included
  if (!isBigFlagship(model)) return false;
  const eta = etaOf(model);
  if (eta === null || eta > FLAGSHIP_IDLE_ETA_SECONDS) return false;
  if ((model.workers ?? 1) < 1) return false;
  if (model.disabled) return false;
  return true;
}

export function selectIdleFlagship(models = [], opts = {}) {
  return (Array.isArray(models) ? models : []).find((m) => isIdleFlagship(m, opts)) ?? null;
}

/** Tier-3 20-40B workhorse reviewer when flagship is busy. */
export function selectWorkhorseReviewer(models = [], { manualPin = false } = {}) {
  if (manualPin) return null;
  return (Array.isArray(models) ? models : []).find((m) => {
    if (!m || isGuestModel(m) || m.disabled) return false;
    if (isBigFlagship(m)) return false;
    const params = modelParams(m);
    if (!(params >= 20 && params <= 40) || modelTier(m) < 3) return false;
    const eta = etaOf(m);
    return eta !== null && eta <= ETA_IDLE_SECONDS && (m.workers ?? 1) >= 1;
  }) ?? null;
}

/**
 * Planner gate: only heavy, multi-file/architecture class work.
 * Ordinary coding steps never pay a flagship generation.
 */
export function shouldPlanWithFlagship({ prompt = '', routeClass = null, manualPin = false, hasPlan = false } = {}) {
  if (manualPin || hasPlan || routeClass !== 'heavy') return false;
  const p = String(prompt);
  if (p.length < 80) return false;
  return /\b(?:refactor|migrat\w*|architect\w*|redesign|multi[- ]?file|across (?:the )?(?:repo|codebase|files)|split .+ into|extract .+ (?:from|into)|restructure|overhaul)\b/i.test(p)
    || (p.match(/[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go)\b/g) || []).length >= 3;
}

export const REVIEW_SCHEMA_HINT =
  'Reply with ONLY JSON {"cause":"<one line>","fix":"<one line>","files":["<path>"]}. No prose, no tool calls.';

/** Parse reviewer output; files must be in the changed set. */
export function parseReview(text, changedFiles = []) {
  const s = String(text ?? '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(s.slice(start, end + 1));
    const cause = String(obj?.cause ?? '').trim().slice(0, 240);
    const fix = String(obj?.fix ?? '').trim().slice(0, 240);
    if (!cause || !fix) return null;
    const changed = new Set(changedFiles);
    const files = (Array.isArray(obj?.files) ? obj.files.map(String) : [])
      .filter((f) => changed.has(f)).slice(0, 8);
    return { cause, fix, files };
  } catch { return null; }
}

export function reviewNote(review) {
  if (!review) return '';
  const files = review.files?.length ? ` Files: ${review.files.join(', ')}.` : '';
  return `\n[Reviewer diagnosis] Likely cause: ${review.cause} Fix: ${review.fix}.${files}`;
}
