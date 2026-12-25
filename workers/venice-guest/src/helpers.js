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
    aliases: ["glm-4.7-flash-heretic", "glm-4-7-flash-heretic"],
  },
  {
    id: "venice-uncensored-1-2",
    label: "Venice Uncensored 1.2",
    flow: "classic",
    aliases: ["venice-uncensored", "venice-uncensored-1.2"],
  },
]);

export const DEFAULT_MODEL_ID = "deepseek-v4-1-flash-uncensored";

// One warm browser/page is reused across calls; these are the Worker's
// tighter waits. The old 25s fixed boot sleep, 2s poll and 120s reply wait
// made one guest credit slow and wasted cap when a reply was already done.
export const WORKER_TIMING = Object.freeze({
  maxPromptChars: 12000,
  bootWaitMs: 10000,
  replyWaitMs: 75000,
  pollMs: 700,
  stablePolls: 2,
  keepAliveMs: 600000,
  sessionIdleMs: 600000,
  rateLimitCooldownMs: 60000,
  // One real retry on the same warm page when the first send comes back
  // slow/empty (or the page dropped mid-reply). A capped or rate-limited
  // result is never retried: that would waste the daily guest budget.
  replyRetries: 1,
  retryDelayMs: 1200,
  // On a cap notice, drop the warm browser (fresh guest session) and try the
  // next model. Two switches try all three listed models in one request;
  // the next request starts fresh again, with no UTC-midnight park.
  capSwitches: 2,
  // Pinned mode: keep the requested model only. On a cap drop the browser
  // and retry the same model on a fresh session up to this many retries
  // (initial session + 2 retries = 3 fresh sessions), then report capped.
  pinnedCapRetries: 2,
});

/** True when a failed Worker result is worth one retry on the warm page. */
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

/**
 * Resolve a POSTed model (id, friendly label or alias) to a supported id.
 * Omitted/empty means the default DeepSeek model, so old callers keep
 * working. Returns null for anything this Worker does not hold.
 */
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
  return MODELS.find((model) => model.id === id) || MODELS[0];
}

export function modelList() {
  return MODELS.map((model) => ({
    id: model.id,
    label: model.label,
    ...(model.id === DEFAULT_MODEL_ID ? { default: true } : {}),
  }));
}

export const CAP_RE =
  /daily limit reached|daily (?:guest )?(?:limit|allowance)|out of credits|credits? (?:are )?(?:exhausted|spent|used up)|(?:used|spent) all (?:your |the )?(?:guest )?credits|no credits? (?:remaining|left)|insufficient credits/i;

export function cappedResult() {
  return {
    ok: false,
    capped: true,
    error: "Daily limit reached: the Venice guest budget on this egress IP is spent. Come back tomorrow or use another backend.",
  };
}

/** Next listed model after `modelId`, wrapping around the list. */
export function nextModelId(modelId) {
  const index = MODELS.findIndex((model) => model.id === modelId);
  if (index === -1) return DEFAULT_MODEL_ID;
  return MODELS[(index + 1) % MODELS.length].id;
}

const CHROME_LINES = new Set([
  "Get Pro Access", "Ask anything privately...", "Sub-agent",
  "Use Classic Chat", "Credit Sale", "Up to 50% off", "Invite & Earn $10",
  "Venice Guest", "Search", "Agentic Chat", "Studio", "New", "Discover",
  "Minds", "More", "Folders", "Chats",
  "Classic Chat", "Try Agentic Chat", "New chat", "Copy", "Share", "Retry",
]);

const MODEL_LABELS = new Set(MODELS.map((model) => model.label));

/**
 * Extract the reply text from the rendered page body.
 *
 * Preserve the reply's own lines exactly (indentation is code, and a
 * <tool_call> write_file body trimmed line-by-line is broken Python).
 * Only page chrome, the prompt itself and classic-page model/time
 * labels are dropped. `classic: true` also strips the classic chat's
 * "<model label> / 1.35s / Thought Process" header and trailing model
 * button label.
 */
export function cleanReply(bodyText, prompt, { classic = false, modelLabel = null } = {}) {
  const lines = String(bodyText || "").split("\n");
  const promptLineList = String(prompt).split("\n").map((l) => l.trim()).filter(Boolean);
  const promptLines = new Set(promptLineList.filter((l) => l.length >= 20));
  const lastPromptLine = promptLineList[promptLineList.length - 1];
  // The reply follows the rendered user message. Anchor on the last
  // prompt line when it rendered whole; fall back to the last long
  // prompt line that appears (the page may collapse the message).
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() === lastPromptLine) { start = i; break; }
  }
  if (start === -1) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (promptLines.has(lines[i].trim())) { start = i; break; }
    }
  }
  const after = start === -1 ? lines : lines.slice(start + 1);
  const kept = [];
  for (const line of after) {
    const trimmed = line.trim();
    if (CHROME_LINES.has(trimmed)) continue;
    if (classic && (trimmed === modelLabel || MODEL_LABELS.has(trimmed))) continue;
    if (start === -1 && (promptLines.has(trimmed) || (classic && trimmed && promptLineList.includes(trimmed)))) continue;
    if (/^Worked for .*· \d+ steps?$/.test(trimmed)) continue;
    if (/^Worked for < 1s/.test(trimmed)) continue;
    if (/^(?:Thinking|Working|Generating)[.…]*$/.test(trimmed)) continue;
    if (classic && /^\d+(?:\.\d+)?s$/.test(trimmed)) continue;
    if (classic && /^Thought Process[.…]*$/i.test(trimmed)) continue;
    kept.push(line.replace(/\s+$/, ""));
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
