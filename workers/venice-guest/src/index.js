import puppeteer from "@cloudflare/puppeteer";
import {
  DEFAULT_MODEL_ID,
  MODELS,
  CAP_RE,
  WORKER_TIMING,
  cappedResult,
  cleanReply,
  modelList,
  modelMeta,
  nextUtcMidnight,
  resolveModelId,
  isRetryableWorkerResult,
  workerFailureText,
} from "./helpers.js";

// Venice guest: Venice's public guest chat as a server-side endpoint.
//
// Every model here was verified live on the real Venice guest page
// (2026-12-21): a guest can pick it and it replies in a real browser.
//   - DeepSeek V4.1 Flash Uncensored (default) runs on the agent page at
//     venice.ai/chat/agent/IsRbU9G (the original flow, unchanged so
//     existing callers keep working).
//   - GLM 4.7 Flash Heretic and Venice Uncensored 1.2 run on the classic
//     chat page (venice.ai/chat/classic), selecting the model through
//     the page's own model picker. The other uncensored/heretic models
//     on the classic page ask for login or Pro; they are not listed.
//
// There is no keyless server-side route: Clerk's anonymous sign-up is
// Turnstile-gated (a bare POST to /v1/client/sign_ups gets 403
// action_blocked), and the inference leg over plain HTTP gets
// Cloudflare's bot page (403). A real browser is the only thing that
// gets through, so this Worker mints the guest in Cloudflare Browser
// Rendering and chats on the page.
//
// Limits, verified live 2026-12-09:
//   - The guest budget is about 8 text prompts/day on the Worker's egress
//     IP, shared by every model listed here. When it is spent the page
//     shows "Daily limit reached" and this endpoint answers
//     { ok: false, capped: true } so the caller can fail over instead of
//     burning a turn. There is no identity rotation here: one egress IP,
//     one budget, and a cap is a cap.
//   - Browser launches are rate-limited (429 if too frequent); space calls
//     at least a minute apart.
//   - One call takes roughly a minute (page boot + reply). This is a
//     last-resort uncensored route, not a fast path.
//   - No Clerk session is needed: inference runs on the attestation plus
//     the __client cookie the page mints itself.
//
// Efficiency (2026-12-21): the Worker now keeps one warm browser/page per
// isolate with keep_alive and reuses its guest cookies across calls; it
// replaces fixed sleeps with short DOM waits, polls faster with one fewer
// stable check, and short-circuits a known capped or rate-limited route
// before launching another browser. Requests in one isolate are serialized
// onto that one warm page. No identity is rotated and one guest cap unit
// still produces one full reply.
//
// Access gate: set the VENICE_GUEST_ACCESS_CODE secret on the Worker and the
// caller must send Authorization: Bearer <code>. With no secret set the
// endpoint is open (dev mode). The CLI sends VENICE_GUEST_ACCESS_CODE when set.

const AGENT_URL = "https://venice.ai/chat/agent/IsRbU9G";
const CLASSIC_URL = "https://venice.ai/chat/classic";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_PROMPT_CHARS = WORKER_TIMING.maxPromptChars;
const BOOT_WAIT_MS = WORKER_TIMING.bootWaitMs;
const REPLY_WAIT_MS = WORKER_TIMING.replyWaitMs;
const POLL_MS = WORKER_TIMING.pollMs;
const STABLE_POLLS = WORKER_TIMING.stablePolls;
const KEEP_ALIVE_MS = WORKER_TIMING.keepAliveMs;
const SESSION_IDLE_MS = WORKER_TIMING.sessionIdleMs;
const RATE_LIMIT_COOLDOWN_MS = WORKER_TIMING.rateLimitCooldownMs;
const REPLY_RETRIES = WORKER_TIMING.replyRetries;
const RETRY_DELAY_MS = WORKER_TIMING.retryDelayMs;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One warm browser + page per isolate. The page carries the guest cookies
// and attestation between calls; navigating the same page to the agent or
// classic URL starts a fresh chat without a new browser launch.
let warm = null;
let warmQueue = Promise.resolve();
let cappedUntil = 0;
let rateLimitedUntil = 0;

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function pageAlive(page) {
  try {
    return Boolean(page) && page.isClosed?.() !== true;
  } catch {
    return false;
  }
}

function browserAlive(browser) {
  try {
    if (!browser) return false;
    if (typeof browser.isConnected === "function") return browser.isConnected();
    if ("connected" in browser) return browser.connected !== false;
    return true;
  } catch {
    return false;
  }
}

async function disposeWarm() {
  const cur = warm;
  warm = null;
  if (!cur) return;
  try { if (pageAlive(cur.page)) await cur.page.close().catch(() => {}); } catch { /* ignore */ }
  try {
    if (cur.browser?.close) await cur.browser.close().catch(() => {});
    else if (cur.browser?.disconnect) await cur.browser.disconnect().catch(() => {});
  } catch { /* ignore */ }
}

async function getWarmPage(env) {
  if (warm && (Date.now() - warm.lastUsed > SESSION_IDLE_MS || !pageAlive(warm.page) || !browserAlive(warm.browser))) {
    await disposeWarm();
  }
  if (!warm) {
    const browser = await puppeteer.launch(env.BROWSER, { keep_alive: KEEP_ALIVE_MS });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    // Classic guest chat only works with a normal desktop Chrome UA; the
    // HeadlessChrome UA gets MODEL_ROUTER_ERROR instead of a reply. A
    // steady generic UA names no app and rotates nothing.
    await page.setUserAgent(UA);
    warm = { browser, page, lastUsed: Date.now() };
  }
  warm.lastUsed = Date.now();
  return warm.page;
}

function withWarmLock(fn) {
  const run = warmQueue.then(fn, fn);
  warmQueue = run.then(() => undefined, () => undefined);
  return run;
}

async function waitUntil(page, fn, arg, timeout = 3000, polling = 100) {
  try {
    await page.waitForFunction(fn, { timeout, polling }, arg);
    return true;
  } catch {
    return false;
  }
}

function markCapped() {
  cappedUntil = nextUtcMidnight();
  return cappedResult();
}

function markRateLimited() {
  rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
}

function knownRateLimited() {
  return {
    ok: false,
    error: "Browser Rendering rate limit (too many launches); retry in a minute",
    rateLimited: true,
  };
}

async function waitForReply(page, prompt, modelLabel) {
  let reply = "";
  let stable = 0;
  const started = Date.now();
  await sleep(Math.min(450, POLL_MS));
  while (Date.now() - started < REPLY_WAIT_MS) {
    const after = await page.evaluate(() => document.body.innerText || "");
    const candidate = cleanReply(after, prompt, { classic: true, modelLabel });
    if (CAP_RE.test(candidate) && candidate.length <= 600) return markCapped();
    if (candidate && candidate === reply) {
      stable += 1;
      if (stable >= STABLE_POLLS) break;
    } else {
      reply = candidate;
      stable = 0;
    }
    if (Date.now() - started >= REPLY_WAIT_MS) break;
    await sleep(POLL_MS);
  }
  if (!reply) {
    return {
      ok: false, retryable: true,
      error: "Venice returned no reply text before the wait ended (slow or empty answer)",
    };
  }
  if (reply.startsWith("An unexpected error occurred")) {
    return {
      ok: false, retryable: true,
      error: "Venice returned an unexpected error; retried on the same warm page before giving up",
    };
  }
  return { ok: true, text: reply };
}

function catchWorkerError(e) {
  if (!browserAlive(warm?.browser) || !pageAlive(warm?.page)) {
    // Warm page died; the next attempt (or next caller) launches a fresh
    // one, so this failure is worth one retry.
    return disposeWarm().then(() => {
      if (warm) warm.lastUsed = Date.now();
      const result = workerError(e);
      if (!result.rateLimited) result.retryable = true;
      return result;
    });
  }
  if (warm) warm.lastUsed = Date.now();
  return Promise.resolve(workerError(e));
}

async function runAgentAttempt(prompt, env) {
  const page = await getWarmPage(env);
  await page.goto(AGENT_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
  const ready = await waitUntil(page, () => Boolean(document.querySelector("textarea")), null, BOOT_WAIT_MS, 250);
  if (!ready) return { ok: false, error: "Venice chat input not found (page layout changed?)" };
  await sleep(120);

  const text = await page.evaluate(() => document.body.innerText || "");
  if (CAP_RE.test(text)) return markCapped();
  const ta = await page.$("textarea");
  if (!ta) return { ok: false, error: "Venice chat input not found (page layout changed?)" };

  // Set the prompt in one go (typing char-by-char costs ~15ms each).
  await page.evaluate((value) => {
    const el = document.querySelector("textarea");
    if (!el) return;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, prompt);
  await ta.click();
  await page.keyboard.press("Enter");

  const result = await waitForReply(page, prompt, null);
  warm.lastUsed = Date.now();
  if (!result.ok) return result;
  if (CAP_RE.test(result.text) && result.text.length <= 600) return markCapped();
  return { ok: true, text: result.text, model: DEFAULT_MODEL_ID };
}

async function chatAgent(prompt, env) {
  return withWarmLock(async () => {
    if (cappedUntil > Date.now()) return cappedResult();
    if (rateLimitedUntil > Date.now()) return knownRateLimited();
    let last = null;
    let attempts = 0;
    for (let attempt = 0; attempt <= REPLY_RETRIES; attempt += 1) {
      attempts = attempt + 1;
      if (cappedUntil > Date.now()) return cappedResult();
      if (rateLimitedUntil > Date.now()) return knownRateLimited();
      let result;
      try {
        result = await runAgentAttempt(prompt, env);
      } catch (e) {
        result = await catchWorkerError(e);
      }
      if (result.ok) return result;
      last = result;
      if (!isRetryableWorkerResult(result) || attempt >= REPLY_RETRIES) break;
      await sleep(RETRY_DELAY_MS);
    }
    if (last?.capped || last?.rateLimited) return last;
    return { ok: false, error: workerFailureText(last, modelMeta(DEFAULT_MODEL_ID).label, attempts) };
  });
}

async function runClassicAttempt(prompt, model, env) {
  const page = await getWarmPage(env);
  await page.goto(CLASSIC_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
      const ready = await waitUntil(page, () => {
        if (!document.querySelector("textarea")) return false;
        return [...document.querySelectorAll("*")].some(
          (e) => e.children.length === 0 && (e.textContent || "").trim() === "Auto",
        );
      }, null, BOOT_WAIT_MS, 250);
      if (!ready) return { ok: false, error: "Venice chat input not found (page layout changed?)" };
      await sleep(150);

      const text = await page.evaluate(() => document.body.innerText || "");
      if (CAP_RE.test(text)) return markCapped();

      // Open the page's own model picker (the selector starts on Auto),
      // switch the picker's search box to a real input, search for the
      // model's friendly label, and choose its radio row.
      const opened = await page.evaluate(() => {
        const leaf = [...document.querySelectorAll("*")].find(
          (e) => e.children.length === 0 && (e.textContent || "").trim() === "Auto",
        );
        const button = leaf?.closest("button");
        if (!button) return false;
        button.click();
        return true;
      });
      if (!opened) return { ok: false, error: "Venice model selector not found (page layout changed?)" };
      await waitUntil(
        page,
        () => [...document.querySelectorAll("button")].some((e) => /Search models/i.test(e.textContent || "")),
        null, 2500, 100,
      );

      const searchButton = await page.evaluate(() => {
        const button = [...document.querySelectorAll("button")].find(
          (e) => /Search models/i.test(e.textContent || ""),
        );
        if (!button) return false;
        button.click();
        return true;
      });
      if (!searchButton) return { ok: false, error: "Venice model picker search not found (page layout changed?)" };
      await waitUntil(
        page,
        () => [...document.querySelectorAll("input")].some((e) => /Search models/i.test(e.placeholder || "")),
        null, 2500, 100,
      );

      const searched = await page.evaluate((label) => {
        const input = [...document.querySelectorAll("input")].find(
          (e) => /Search models/i.test(e.placeholder || ""),
        );
        if (!input) return false;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        setter.call(input, label);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      }, model.label);
      if (!searched) return { ok: false, error: "Venice model picker search input not found (page layout changed?)" };
      await waitUntil(page, (label) => {
        const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
        return [...document.querySelectorAll("section[role=dialog] p, [role=dialog] p")].some(
          (e) => norm(e.textContent).toLowerCase() === label.toLowerCase() || norm(e.getAttribute("title")) === label,
        );
      }, model.label, 2500, 100);

      const picked = await page.evaluate((label) => {
        const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
        const paragraphs = [...document.querySelectorAll("section[role=dialog] p, [role=dialog] p")];
        const paragraph = paragraphs.find(
          (e) => norm(e.textContent) === label || e.getAttribute("title") === label,
        ) || paragraphs.find(
          (e) => norm(e.textContent).toLowerCase() === label.toLowerCase(),
        );
        const row = paragraph?.closest("[role=radio],button");
        if (!row) return false;
        row.click();
        return true;
      }, model.label);
      if (!picked) return { ok: false, error: `Venice model picker did not list ${model.label}` };
      await waitUntil(page, (label) => {
        const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
        return [...document.querySelectorAll("button")].some(
          (b) => norm(b.innerText).includes(label) && !b.closest("[role=dialog]"),
        );
      }, model.label, 2500, 100);
      await sleep(150);

      const gate = await page.evaluate((label) => {
        const body = document.body.innerText || "";
        const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
        return {
          login: /Please Login or Create an account in order to access this text model/i.test(body),
          textarea: Boolean(document.querySelector("textarea")),
          selected: [...document.querySelectorAll("button")].some(
            (b) => norm(b.innerText).includes(label) && !b.closest("[role=dialog]"),
          ),
        };
      }, model.label);
      if (gate.login) {
        return { ok: false, error: `Venice requires an account for ${model.label}; guest cannot use it` };
      }
      if (!gate.textarea) return { ok: false, error: "Venice chat input not found (page layout changed?)" };
      if (!gate.selected) {
        return { ok: false, error: `Venice did not select ${model.label} in the model picker` };
      }

      await page.evaluate((value) => {
        const el = document.querySelector("textarea");
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
        setter.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.focus();
      }, prompt);
      await sleep(120);
      const ta = await page.$("textarea");
      if (ta) await ta.click();
      await page.keyboard.press("Enter");

  const result = await waitForReply(page, prompt, model.label);
  warm.lastUsed = Date.now();
  if (!result.ok) return result;
  if (CAP_RE.test(result.text) && result.text.length <= 600) return markCapped();
  if (/Please Login or Create an account in order to access this text model/i.test(result.text)) {
    return { ok: false, error: `Venice requires an account for ${model.label}; guest cannot use it` };
  }
  return { ok: true, text: result.text, model: model.id };
}

async function chatClassic(prompt, model, env) {
  return withWarmLock(async () => {
    if (cappedUntil > Date.now()) return cappedResult();
    if (rateLimitedUntil > Date.now()) return knownRateLimited();
    let last = null;
    let attempts = 0;
    for (let attempt = 0; attempt <= REPLY_RETRIES; attempt += 1) {
      attempts = attempt + 1;
      if (cappedUntil > Date.now()) return cappedResult();
      if (rateLimitedUntil > Date.now()) return knownRateLimited();
      let result;
      try {
        result = await runClassicAttempt(prompt, model, env);
      } catch (e) {
        result = await catchWorkerError(e);
      }
      if (result.ok) return result;
      last = result;
      if (!isRetryableWorkerResult(result) || attempt >= REPLY_RETRIES) break;
      await sleep(RETRY_DELAY_MS);
    }
    if (last?.capped || last?.rateLimited) return last;
    return { ok: false, error: workerFailureText(last, model.label, attempts) };
  });
}

function workerError(e) {
  const msg = String(e && e.message ? e.message : e);
  if (/429|Rate limit/i.test(msg)) {
    markRateLimited();
    return knownRateLimited();
  }
  return { ok: false, error: msg.slice(0, 300) };
}

export default {
  async fetch(request, env) {
    if (request.method === "GET") {
      return json({
        ok: true,
        service: "venice-guest",
        model: DEFAULT_MODEL_ID,
        default: DEFAULT_MODEL_ID,
        models: modelList(),
        capped: cappedUntil > Date.now(),
        cappedUntil: cappedUntil > Date.now() ? cappedUntil : null,
        warm: Boolean(warm && pageAlive(warm.page) && browserAlive(warm.browser)),
      });
    }
    if (request.method !== "POST") {
      return json({ ok: false, error: "POST a JSON body { prompt, model? } (or GET for health/models)" }, 405);
    }
    // No wasted work when the daily cap or browser-launch cooldown is
    // already known: answer before parsing or touching the browser.
    if (cappedUntil > Date.now()) return json(cappedResult());
    if (rateLimitedUntil > Date.now()) return json(knownRateLimited());
    if (env.VENICE_GUEST_ACCESS_CODE) {
      const auth = request.headers.get("authorization") || "";
      if (auth !== `Bearer ${env.VENICE_GUEST_ACCESS_CODE}`) {
        return json({ ok: false, error: "unauthorized" }, 401);
      }
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "body must be JSON { prompt, model? }" }, 400);
    }
    const prompt = String(body?.prompt ?? "").trim();
    if (!prompt) return json({ ok: false, error: "prompt is required" }, 400);
    if (prompt.length > MAX_PROMPT_CHARS) {
      return json({ ok: false, error: `prompt is too long (${prompt.length} chars, max ${MAX_PROMPT_CHARS})` }, 400);
    }
    const modelId = resolveModelId(body?.model);
    if (!modelId) {
      return json({
        ok: false,
        error: `unsupported model: ${String(body?.model ?? "").slice(0, 80)}; supported: ${MODELS.map((m) => m.id).join(", ")}`,
      }, 400);
    }
    const model = modelMeta(modelId);
    return json(await (model.flow === "classic" ? chatClassic(prompt, model, env) : chatAgent(prompt, env)));
  },
};
