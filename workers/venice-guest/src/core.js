import {
  DEFAULT_MODEL_ID,
  MODELS,
  CAP_RE,
  WORKER_TIMING,
  cappedResult,
  cleanReply,
  modelList,
  modelMeta,
  nextModelId,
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
// Endless (2026-12-25, owner order): keep one warm browser/page per isolate
// for the fast path, but never park the whole endpoint until UTC midnight.
// When a page shows a cap notice, drop that browser (fresh guest session),
// try the next listed model on the fresh browser, and keep serving. The
// response lists every swap in `switches`.
//
// Access gate: set the VENICE_GUEST_ACCESS_CODE secret on the Worker and the
// caller must send Authorization: Bearer <code>. With no secret set the
// endpoint is open (dev mode). The CLI sends VENICE_GUEST_ACCESS_CODE when set.

export function createVeniceGuestCore({
  launchBrowser,
  timing = WORKER_TIMING,
  now = () => Date.now(),
  sleep: sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
if (typeof launchBrowser !== "function") throw new Error("launchBrowser is required");

const AGENT_URL = "https://venice.ai/chat/agent/IsRbU9G";
const CLASSIC_URL = "https://venice.ai/chat/classic";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_PROMPT_CHARS = timing.maxPromptChars;
const BOOT_WAIT_MS = timing.bootWaitMs;
const REPLY_WAIT_MS = timing.replyWaitMs;
const POLL_MS = timing.pollMs;
const STABLE_POLLS = timing.stablePolls;
const KEEP_ALIVE_MS = timing.keepAliveMs;
const SESSION_IDLE_MS = timing.sessionIdleMs;
const RATE_LIMIT_COOLDOWN_MS = timing.rateLimitCooldownMs;
const REPLY_RETRIES = timing.replyRetries;
const RETRY_DELAY_MS = timing.retryDelayMs;
const CAP_SWITCHES = Math.max(0, Number(timing.capSwitches ?? 2));
const PINNED_CAP_RETRIES = Math.max(0, Number(timing.pinnedCapRetries ?? 2));

const sleep = (ms) => sleepImpl(ms);

// One warm browser + page per isolate. Reused until idle/dead or a cap; on
// a cap the browser is disposed so the next attempt gets fresh guest cookies
// and a new chat/page. No UTC-midnight park.
let warm = null;
let warmQueue = Promise.resolve();
let rateLimitedUntil = 0;
let sessionResets = 0;
let lastCapAt = 0;
let preferredModelId = null;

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

async function getWarmPage(env, { fresh = false } = {}) {
  if (fresh) await disposeWarm();
  if (warm && (now() - warm.lastUsed > SESSION_IDLE_MS || !pageAlive(warm.page) || !browserAlive(warm.browser))) {
    await disposeWarm();
  }
  if (!warm) {
    const browser = await launchBrowser(env, { keep_alive: KEEP_ALIVE_MS });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    // Classic guest chat only works with a normal desktop Chrome UA; the
    // HeadlessChrome UA gets MODEL_ROUTER_ERROR instead of a reply. A
    // steady generic UA names no app and rotates nothing.
    await page.setUserAgent(UA);
    warm = { browser, page, lastUsed: now() };
  }
  warm.lastUsed = now();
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

function markRateLimited() {
  rateLimitedUntil = now() + RATE_LIMIT_COOLDOWN_MS;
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
  const started = now();
  await sleep(Math.min(450, POLL_MS));
  while (now() - started < REPLY_WAIT_MS) {
    const after = await page.evaluate(() => document.body.innerText || "");
    const candidate = cleanReply(after, prompt, { classic: true, modelLabel });
    if (CAP_RE.test(candidate) && candidate.length <= 600) return cappedResult();
    if (candidate && candidate === reply) {
      stable += 1;
      if (stable >= STABLE_POLLS) break;
    } else {
      reply = candidate;
      stable = 0;
    }
    if (now() - started >= REPLY_WAIT_MS) break;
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
      if (warm) warm.lastUsed = now();
      const result = workerError(e);
      if (!result.rateLimited) result.retryable = true;
      return result;
    });
  }
  if (warm) warm.lastUsed = now();
  return Promise.resolve(workerError(e));
}

async function runAgentAttempt(prompt, env) {
  const page = await getWarmPage(env);
  await page.goto(AGENT_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
  const ready = await waitUntil(page, () => Boolean(document.querySelector("textarea")), null, BOOT_WAIT_MS, 250);
  if (!ready) return { ok: false, error: "Venice chat input not found (page layout changed?)" };
  await sleep(120);

  const text = await page.evaluate(() => document.body.innerText || "");
  if (CAP_RE.test(text)) return cappedResult();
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
  warm.lastUsed = now();
  if (!result.ok) return result;
  if (CAP_RE.test(result.text) && result.text.length <= 600) return cappedResult();
  return { ok: true, text: result.text, model: DEFAULT_MODEL_ID };
}

// One serialized guest turn: reuse the warm page while it works, but on a
// cap drop that browser (fresh guest session) and try the next listed model.
// In pinned mode the requested model stays fixed: a cap drops the browser and
// retries that same model on a fresh session up to PINNED_CAP_RETRIES, then
// reports capped. Slow/empty replies still get one retry on the same warm
// page. A final capped result never sets a midnight park; the next request
// starts fresh.
async function chatWithSwitch(prompt, model, env, { fresh = false, pinned = false } = {}) {
  return withWarmLock(async () => {
    if (fresh) await disposeWarm();
    if (rateLimitedUntil > now()) return knownRateLimited();
    // After a capped session rotates to the next listed model, keep serving
    // from that model so load spreads across the whole list instead of
    // snapping back to the default on every request. An explicit non-default
    // model request is still honored; pinned mode never uses this preference.
    let current = pinned
      ? model
      : ((preferredModelId && model.id === DEFAULT_MODEL_ID)
        ? modelMeta(preferredModelId)
        : model);
    const maxSwitches = pinned ? PINNED_CAP_RETRIES : CAP_SWITCHES;
    const switches = [];
    let last = null;
    let normalRetries = 0;
    let capSwitches = 0;
    for (;;) {
      if (rateLimitedUntil > now()) return knownRateLimited();
      let result;
      try {
        result = current.flow === "classic"
          ? await runClassicAttempt(prompt, current, env)
          : await runAgentAttempt(prompt, env);
      } catch (e) {
        result = await catchWorkerError(e);
      }
      if (result.ok) {
        if (!pinned) preferredModelId = current.id;
        return {
          ...result,
          model: current.id,
          ...(switches.length ? { switches, switched: true } : {}),
          ...(pinned ? { pinned: true } : {}),
          sessionResets: capSwitches,
        };
      }
      last = result;
      if (result.capped) {
        // Drop the capped browser/page so a fresh browser session and new
        // chat can serve. This is the fast-path exception only; normal calls
        // still reuse the warm page.
        await disposeWarm();
        sessionResets += 1;
        lastCapAt = now();
        if (capSwitches >= maxSwitches) {
          return {
            ...cappedResult(),
            error: pinned
              ? `Cap reached on this browser session; pinned to ${current.label}: tried ${capSwitches + 1} fresh browser sessions and all were capped.`
              : `Cap reached on this browser session; tried ${capSwitches + 1} sessions across the listed models and all were capped.`,
            ...(switches.length ? { switches, switched: true } : {}),
            ...(pinned ? { pinned: true } : {}),
            sessionResets: capSwitches,
          };
        }
        capSwitches += 1;
        if (pinned) {
          switches.push({
            from: current.id,
            to: current.id,
            reason: "capped",
            retry: capSwitches,
            total: PINNED_CAP_RETRIES,
            pinned: true,
          });
        } else {
          const nextId = nextModelId(current.id);
          const nextModel = modelMeta(nextId);
          switches.push({ from: current.id, to: nextModel.id, reason: "capped" });
          current = nextModel;
        }
        normalRetries = 0;
        continue;
      }
      if (!isRetryableWorkerResult(result) || normalRetries >= REPLY_RETRIES) break;
      normalRetries += 1;
      await sleep(RETRY_DELAY_MS);
    }
    if (last?.rateLimited) return last;
    return {
      ok: false,
      error: workerFailureText(last, current.label, normalRetries + 1),
      ...(switches.length ? { switches, switched: true } : {}),
      ...(pinned ? { pinned: true } : {}),
      sessionResets: capSwitches,
    };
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
      if (CAP_RE.test(text)) return cappedResult();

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
  warm.lastUsed = now();
  if (!result.ok) return result;
  if (CAP_RE.test(result.text) && result.text.length <= 600) return cappedResult();
  if (/Please Login or Create an account in order to access this text model/i.test(result.text)) {
    return { ok: false, error: `Venice requires an account for ${model.label}; guest cannot use it` };
  }
  return { ok: true, text: result.text, model: model.id };
}

function workerError(e) {
  const msg = String(e && e.message ? e.message : e);
  if (/429|Rate limit/i.test(msg)) {
    markRateLimited();
    return knownRateLimited();
  }
  return { ok: false, error: msg.slice(0, 300) };
}

async function handleFetch(request, env) {
    if (request.method === "GET") {
      return json({
        ok: true,
        service: "venice-guest",
        model: DEFAULT_MODEL_ID,
        default: DEFAULT_MODEL_ID,
        models: modelList(),
        capped: false,
        cappedUntil: null,
        capStrategy: "fresh-browser-session",
        pinnedCapRetries: PINNED_CAP_RETRIES,
        sessionResets,
        lastCapAt: lastCapAt || null,
        warm: Boolean(warm && pageAlive(warm.page) && browserAlive(warm.browser)),
      });
    }
    if (request.method !== "POST") {
      return json({ ok: false, error: "POST a JSON body { prompt, model? } (or GET for health/models)" }, 405);
    }
    // A browser-launch cooldown is short; everything else is parsed and
    // served. A cap from an earlier request never parks the endpoint.
    if (rateLimitedUntil > now()) return json(knownRateLimited());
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
      return json({ ok: false, error: "body must be JSON { prompt, model?, fresh?, pinned? }" }, 400);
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
    const pinned = body?.pinned === true || body?.pin === true || body?.pinModel === true;
    return json(await chatWithSwitch(prompt, model, env, { fresh: body?.fresh === true, pinned }));
  }

  return {
    fetch: handleFetch,
    health: () => ({
      capped: false,
      cappedUntil: null,
      capStrategy: "fresh-browser-session",
      pinnedCapRetries: PINNED_CAP_RETRIES,
      sessionResets,
      warm: Boolean(warm && pageAlive(warm.page) && browserAlive(warm.browser)),
    }),
    dispose: disposeWarm,
  };
}
