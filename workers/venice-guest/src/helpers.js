// Pure helpers for the Venice guest Worker (no Puppeteer import, so the
// model list, model resolution and reply cleaning can be unit-tested).

export const MODELS = Object.freeze([
  {
    id: "deepseek-v4-1-flash-uncensored",
    label: "DeepSeek V4.1 Flash Uncensored",
    // Classic flow: agent composer Send stayed disabled with a filled
    // box live 2027-01-01; classic Send enables on page.type.
    flow: "classic",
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

// Reuse one stable browser identity while the guest session is healthy.
// On a shared guest cap, dispose it and park the Worker; never rotate identities.
export const WORKER_TIMING = Object.freeze({
  maxPromptChars: 12000,
  bootWaitMs: 20000,
  replyWaitMs: 90000,
  // Speed (2026-12-30, J wants sub-second): the scrape poll quantizes
  // TTFT and the stability tail adds straight onto total. 700ms x 3
  // stable polls was up to 700ms TTFT error + 2.1s dead tail after the
  // reply finished. 120ms polls, 5 stable = 600ms stability window.
  // Sub-second TOTAL is still not a guest-scrape property: browser
  // launch + page boot + Venice generation sit in front of this.
  pollMs: 120,
  stablePolls: 5,
  bootPollMs: 100,
  submitPollMs: 120,
  selectPollMs: 150,
  // Observer streaming (2026-12-30 round 2): an in-page
  // MutationObserver pushes body-text deltas the moment Venice
  // paints them, so TTFT is no longer quantized to the 120ms scrape
  // poll and the first SSE delta leaves immediately. Polling stays
  // only as a 1s safety net (missed mutation) and as the fallback
  // when exposeFunction is unavailable. Once the page stops
  // showing a generating/stop control, a 350ms stable window ends
  // the reply instead of the full 600ms tail; while generating (or
  // in poll fallback) the 600ms window still applies, so a mid-
  // generation pause is not truncated on a missing indicator alone
  // beyond that shorter window.
  safetyPollMs: 1000,
  stableDoneMs: 350,
  submitWaitMs: 800,
  submitRetryWaitMs: 2200,
  // Workers Free Browser Run: 10 browser-minutes/day total, 3 concurrent,
  // 1 new browser/20s. A 10-min keep_alive warm browser burns the whole
  // day idle and hogs a concurrent slot across isolates (live 429s
  // 2026-12-30). 60s warm window only.
  keepAliveMs: 60000,
  // Legit speed/reliability (2026-12-31): live probe measured health
  // 2.1s (uncached puppeteer.limits() on every GET) and a POST that
  // sat silent 20.07s then ate a Browser Rendering launch 429
  // (allowedBrowserAcquisitions 1 = 1 new browser/20s account-wide,
  // usedBrowserTimeSeconds only 9.168/600, so daily minutes were NOT
  // the blocker). Fixes: cache limits, emit SSE status immediately
  // (queued/pacing/boot), and retry a launch 429 ONCE after the
  // pacing interval (pre-submit, no guest credit spent). Pacing
  // itself stays 20s: lowering it only eats 429s.
  launchPacingMs: 20000,
  limitsCacheMs: 15000,
  heartbeatMs: 10000,
  sessionIdleMs: 0,
  rateLimitCooldownMs: 60000,
  replyRetries: 1,
  retryDelayMs: 1200,
  // Respect the guest page's shared cap; stop launching browsers for 15 minutes.
  capParkMs: 900000,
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
export function cleanReply(bodyText, prompt = '', { classic = false, modelLabel = null } = {}) {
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
    if (trimmed === modelLabel || (classic && MODEL_LABELS.has(trimmed))) continue;
    if (start === -1 && (promptLines.has(trimmed) || (classic && trimmed && promptLineList.includes(trimmed)))) continue;
    if (/^Worked for .*· \d+ steps?$/.test(trimmed)) continue;
    if (/^Worked for < 1s/.test(trimmed)) continue;
    if (/^(?:Thinking|Working|Generating)[.…]*$/.test(trimmed)) continue;
    if (/^\d+(?:\.\d+)?s$/.test(trimmed)) continue;
    if (/^Thought Process[.…]*$/i.test(trimmed)) continue;
    kept.push(line.replace(/\s+$/, ""));
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function cappedResult() {
  return { ok: false, capped: true, error: "daily limit reached" };
}

export const CAP_RE =
  /daily limit reached|daily (?:guest )?(?:limit|allowance)|out of credits|credits? (?:are )?(?:exhausted|spent|used up)|(?:used|spent) all (?:your |the )?(?:guest )?credits|no credits? (?:remaining|left)|insufficient credits|guest (?:budget|allowance|credits?) (?:is )?(?:spent|exhausted|used)|limit reached[^.]{0,80}(?:tomorrow|upgrade|pro)/i;
