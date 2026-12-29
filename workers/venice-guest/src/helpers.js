// Pure helpers for the Venice guest Worker (no Puppeteer import, so the
// model list, model resolution and reply cleaning can be unit-tested).

export const MODELS = Object.freeze([
  {
    id: "deepseek-v4-1-flash-uncensored",
    label: "DeepSeek V4.1 Flash Uncensored",
    flow: "agent",
    aliases: ["deepseek", "deepseek-v4.1-flash-uncensored"],
  },
  {
    id: "olafangensan-glm-4.7-flash-heretic",
    label: "GLM 4.7 Flash Heretic",
    flow: "classic",
    aliases: ["glm-4.7-flash-heretic", "glm-4-7-flash-heretic", "glm"],
  },
]);

export const DEFAULT_MODEL_ID = "deepseek-v4-1-flash-uncensored";

// Fresh browser per call. Cap triggers a new browser launch with a rotated
// fingerprint instead of parking. No warm-page reuse.
export const WORKER_TIMING = Object.freeze({
  maxPromptChars: 12000,
  bootWaitMs: 10000,
  replyWaitMs: 75000,
  pollMs: 700,
  stablePolls: 2,
  keepAliveMs: 600000,
  sessionIdleMs: 0,
  rateLimitCooldownMs: 60000,
  replyRetries: 1,
  retryDelayMs: 1200,
  // Cap no longer parks. Fresh browser + new fingerprint on next call.
  capParkMs: 0,
});

/** True when a failed Worker result is worth one retry. */
export function isRetryableWorkerResult(result) {
  if (!result || result.ok) return false;
  if (result.capped || result.rateLimited) return false;
  const error = String(result.error || '');
  if (/requires an account|not found \(page layout changed|did not select|unsupported model/i.test(error)) return false;
  if (result.retryable === true) return true;
  return /no reply|slow or empty|unexpected error|timed out|timeout|target closed|session closed|disconnected|protocol error|socket hang up|navigation/i.test(error);
}

/** One clear error line for the caller, naming the model and attempts. */
export function workerFailureText(result, label, attempts = 1) {
  const error = String(result?.error || 'unknown error').replace(/^Venice guest \([^)]*\) failed(?: after \d+ attempts?)?: /, '');
  const suffix = attempts > 1 ? ` after ${attempts} attempts` : '';
  return `Venice guest (${label}) failed${suffix}: ${error}`;
}

/** UTC midnight after `now` — the daily guest cap reset boundary. */
export function nextUtcMidnight(now = Date.now()) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

const normalize = (value) => String(value ?? "")
  .trim()
  .toLowerCase()
  .replace(/[\s_]+/g, "-")
  .replace(/-+/g, "-")
  .replace(/^-|-$/g, "");

export function resolveModelId(raw) {
  if (raw === undefined || raw === null) return DEFAULT_MODEL_ID;
  const key = normalize(raw);
  if (!key) return DEFAULT_MODEL_ID;
  for (const model of MODELS) {
    const names = [model.id, model.label, ...(model.aliases || [])].map(normalize);
    if (names.includes(key)) return model.id;
  }
  return null;
}

export function modelMeta(id) {
  return MODELS.find((m) => m.id === id) || null;
}

export function modelList() {
  return MODELS.map((model) => ({
    id: model.id,
    label: model.label,
    ...(model.id === DEFAULT_MODEL_ID ? { default: true } : {}),
  }));
}

export function cleanReply(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

export function cappedResult() {
  return { ok: false, capped: true, error: "daily limit reached" };
}

export const CAP_RE =
  /daily limit reached|daily (?:guest )?(?:limit|allowance)|out of credits|credits? (?:are )?(?:exhausted|spent|used up)|(?:used|spent) all (?:your |the )?(?:guest )?credits|no credits? (?:remaining|left)|insufficient credits|guest (?:budget|allowance|credits?) (?:is )?(?:spent|exhausted|used)|limit reached[^.]{0,80}(?:tomorrow|upgrade|pro)/i;
