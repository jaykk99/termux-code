import {
  DEFAULT_MODEL_ID,
  MODELS,
  CAP_RE,
  WORKER_TIMING,
  cappedResult,
  cleanReply,
  modelList,
  modelMeta,
  resolveModelId,
  isRetryableWorkerResult,
  workerFailureText,
} from "./helpers.js";

// Venice guest: Venice's public guest chat as a server-side endpoint.
//
// Cap policy: fresh browser + rotated fingerprint on every call.
// No warm-page reuse. No parking. Cap simply means the next call
// launches a new browser with a different UA/viewport/timezone.

export function createVeniceGuestCore({
  launchBrowser,
  timing = WORKER_TIMING,
  now = () => Date.now(),
  sleep: sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  if (typeof launchBrowser !== "function") throw new Error("launchBrowser is required");

  const AGENT_URL = "https://venice.ai/chat/agent/IsRbU9G";
  const CLASSIC_URL = "https://venice.ai/chat/classic";
  const MAX_PROMPT_CHARS = timing.maxPromptChars;
  const BOOT_WAIT_MS = timing.bootWaitMs;
  const REPLY_WAIT_MS = timing.replyWaitMs;
  const POLL_MS = timing.pollMs;
  const STABLE_POLLS = timing.stablePolls;
  const KEEP_ALIVE_MS = timing.keepAliveMs;
  const RATE_LIMIT_COOLDOWN_MS = timing.rateLimitCooldownMs;
  const REPLY_RETRIES = timing.replyRetries;
  const RETRY_DELAY_MS = timing.retryDelayMs;

  const sleep = (ms) => sleepImpl(ms);

  // Fingerprint pools — rotated on every browser launch.
  const UA_POOL = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0",
  ];
  const VIEWPORT_POOL = [
    { width: 1280, height: 800 },
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1536, height: 864 },
    { width: 1920, height: 1080 },
    { width: 1600, height: 900 },
  ];
  const TZ_POOL = ["America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Tokyo", "Australia/Sydney"];
  const LOCALE_POOL = ["en-US", "en-GB", "en-CA", "de-DE", "fr-FR", "ja-JP"];

  let fpIndex = 0;
  function nextFingerprint() {
    const i = fpIndex++ % UA_POOL.length;
    return {
      ua: UA_POOL[i],
      viewport: VIEWPORT_POOL[i % VIEWPORT_POOL.length],
      timezone: TZ_POOL[i % TZ_POOL.length],
      locale: LOCALE_POOL[i % LOCALE_POOL.length],
    };
  }

  let rateLimitedUntil = 0;

  function json(obj, status = 200) {
    return new Response(JSON.stringify(obj), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  function markRateLimited() {
    rateLimitedUntil = now() + RATE_LIMIT_COOLDOWN_MS;
  }

  function knownRateLimited() {
    return {
      ok: false,
      error: "Browser Rendering rate limit (too many launches); retry in a minute",
      rateLimited: true,
      rateLimitedUntil,
    };
  }

  async function launchFresh(env) {
    const fp = nextFingerprint();
    const browser = await launchBrowser(env, { keep_alive: KEEP_ALIVE_MS });
    const page = await browser.newPage();
    await page.setViewport(fp.viewport);
    await page.setUserAgent(fp.ua);
    try {
      await page.emulateTimezone(fp.timezone);
    } catch { /* ignore if not supported */ }
    try {
      await page.setExtraHTTPHeaders({ "Accept-Language": fp.locale });
    } catch { /* ignore */ }
    return { browser, page, fp };
  }

  async function dispose(session) {
    if (!session) return;
    try { if (session.page && !session.page.isClosed?.()) await session.page.close().catch(() => {}); } catch {}
    try {
      if (session.browser?.close) await session.browser.close().catch(() => {});
      else if (session.browser?.disconnect) await session.browser.disconnect().catch(() => {});
    } catch {}
  }

  async function waitUntil(page, fn, arg, timeout = 3000, polling = 100) {
    try {
      await page.waitForFunction(fn, { timeout, polling }, arg);
      return true;
    } catch {
      return false;
    }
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
        error: "Venice returned an unexpected error",
      };
    }
    return { ok: true, text: reply };
  }

  async function runAgentAttempt(prompt, env) {
    const session = await launchFresh(env);
    try {
      await session.page.goto(AGENT_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
      const ready = await waitUntil(session.page, () => Boolean(document.querySelector("textarea")), null, BOOT_WAIT_MS, 250);
      if (!ready) return { ok: false, error: "Venice chat input not found (page layout changed?)" };

      const text = await session.page.evaluate(() => document.body.innerText || "");
      if (CAP_RE.test(text)) return cappedResult();

      await session.page.evaluate((value) => {
        const el = document.querySelector("textarea");
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
        setter.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, prompt);
      const ta = await session.page.$("textarea");
      if (ta) await ta.click();
      await session.page.keyboard.press("Enter");

      const result = await waitForReply(session.page, prompt, null);
      if (!result.ok) return result;
      if (CAP_RE.test(result.text) && result.text.length <= 600) return cappedResult();
      return { ok: true, text: result.text, model: DEFAULT_MODEL_ID };
    } finally {
      await dispose(session);
    }
  }

  async function runClassicAttempt(prompt, model, env) {
    const session = await launchFresh(env);
    try {
      await session.page.goto(CLASSIC_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
      const ready = await waitUntil(session.page, () => {
        if (!document.querySelector("textarea")) return false;
        return [...document.querySelectorAll("*")].some(
          (e) => e.children.length === 0 && (e.textContent || "").trim() === "Auto",
        );
      }, null, BOOT_WAIT_MS, 250);
      if (!ready) return { ok: false, error: "Venice chat input not found (page layout changed?)" };

      const text = await session.page.evaluate(() => document.body.innerText || "");
      if (CAP_RE.test(text)) return cappedResult();

      const opened = await session.page.evaluate(() => {
        const leaf = [...document.querySelectorAll("*")].find(
          (e) => e.children.length === 0 && (e.textContent || "").trim() === "Auto",
        );
        const button = leaf?.closest("button");
        if (!button) return false;
        button.click();
        return true;
      });
      if (!opened) return { ok: false, error: "Venice model selector not found" };
      await waitUntil(
        session.page,
        () => [...document.querySelectorAll("button")].some((e) => /Search models/i.test(e.textContent || "")),
        null, 2500, 100,
      );

      const searchButton = await session.page.evaluate(() => {
        const button = [...document.querySelectorAll("button")].find(
          (e) => /Search models/i.test(e.textContent || ""),
        );
        if (!button) return false;
        button.click();
        return true;
      });
      if (!searchButton) return { ok: false, error: "Venice model picker search not found" };
      await waitUntil(
        session.page,
        () => [...document.querySelectorAll("input")].some((e) => /Search models/i.test(e.placeholder || "")),
        null, 2500, 100,
      );

      const searched = await session.page.evaluate((label) => {
        const input = [...document.querySelectorAll("input")].find(
          (e) => /Search models/i.test(e.placeholder || ""),
        );
        if (!input) return false;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        setter.call(input, label);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      }, model.label);
      if (!searched) return { ok: false, error: "Venice model picker search input not found" };
      await waitUntil(session.page, (label) => {
        const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
        return [...document.querySelectorAll("section[role=dialog] p, [role=dialog] p")].some(
          (e) => norm(e.textContent).toLowerCase() === label.toLowerCase() || norm(e.getAttribute("title")) === label,
        );
      }, model.label, 2500, 100);

      const picked = await session.page.evaluate((label) => {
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
      await waitUntil(session.page, (label) => {
        const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
        return [...document.querySelectorAll("button")].some(
          (b) => norm(b.innerText).includes(label) && !b.closest("[role=dialog]"),
        );
      }, model.label, 2500, 100);
      await sleep(150);

      const gate = await session.page.evaluate((label) => {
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
      if (!gate.textarea) return { ok: false, error: "Venice chat input not found" };
      if (!gate.selected) {
        return { ok: false, error: `Venice did not select ${model.label}` };
      }

      await session.page.evaluate((value) => {
        const el = document.querySelector("textarea");
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
        setter.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.focus();
      }, prompt);
      await sleep(120);
      const ta = await session.page.$("textarea");
      if (ta) await ta.click();
      await session.page.keyboard.press("Enter");

      const result = await waitForReply(session.page, prompt, model.label);
      if (!result.ok) return result;
      if (CAP_RE.test(result.text) && result.text.length <= 600) return cappedResult();
      if (/Please Login or Create an account in order to access this text model/i.test(result.text)) {
        return { ok: false, error: `Venice requires an account for ${model.label}; guest cannot use it` };
      }
      return { ok: true, text: result.text, model: model.id };
    } finally {
      await dispose(session);
    }
  }

  async function chat(prompt, model, env) {
    if (rateLimitedUntil > now()) return knownRateLimited();
    let last = null;
    let retries = 0;
    for (;;) {
      if (rateLimitedUntil > now()) return knownRateLimited();
      let result;
      try {
        result = model.flow === "classic"
          ? await runClassicAttempt(prompt, model, env)
          : await runAgentAttempt(prompt, env);
      } catch (e) {
        const msg = String(e && e.message ? e.message : e);
        if (/429|Rate limit/i.test(msg)) {
          markRateLimited();
          return knownRateLimited();
        }
        result = { ok: false, error: msg.slice(0, 300), retryable: true };
      }
      if (result.ok) return { ...result, model: model.id };
      last = result;
      if (result.capped) {
        // Cap: next call gets a fresh browser + new fingerprint automatically.
        return { ...cappedResult(), rotated: true };
      }
      if (!isRetryableWorkerResult(result) || retries >= REPLY_RETRIES) break;
      retries += 1;
      await sleep(RETRY_DELAY_MS);
    }
    if (last?.rateLimited) return last;
    return {
      ok: false,
      error: workerFailureText(last, model.label, retries + 1),
    };
  }

  async function handleFetch(request, env) {
    if (request.method === "GET") {
      return json({
        ok: true,
        service: "venice-guest",
        model: DEFAULT_MODEL_ID,
        default: DEFAULT_MODEL_ID,
        models: modelList(),
        rateLimitedUntil: rateLimitedUntil > now() ? rateLimitedUntil : null,
        capStrategy: "rotate-on-cap",
        fingerprintRotation: true,
        freshBrowserPerCall: true,
      });
    }
    if (request.method !== "POST") {
      return json({ ok: false, error: "POST a JSON body { prompt, model? } (or GET for health/models)" }, 405);
    }
    if (env.VENICE_GUEST_ACCESS_CODE) {
      const auth = request.headers.get("authorization") || "";
      if (auth !== `Bearer ${env.VENICE_GUEST_ACCESS_CODE}`) {
        return json({ ok: false, error: "unauthorized" }, 401);
      }
    }
    if (rateLimitedUntil > now()) return json(knownRateLimited());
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
    if (!modelId) return json({ ok: false, error: `unsupported model: ${body?.model}` }, 400);
    const model = modelMeta(modelId);
    const result = await chat(prompt, model, env);
    return json(result, result.ok ? 200 : (result.capped ? 429 : 502));
  }

  return { handleFetch };
}
