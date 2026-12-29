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

// Rotate fingerprint + fresh browser every 8 replies.
// Venice counts ~8 against the connection; a new browser with a new
// fingerprint is the next best lever from a single Worker.

const ROTATE_EVERY = 8;

const FINGERPRINTS = Object.freeze([
  { ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", viewport: { width: 1366, height: 768 }, timezone: "America/New_York", locale: "en-US" },
  { ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", viewport: { width: 1440, height: 900 }, timezone: "America/Los_Angeles", locale: "en-US" },
  { ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36", viewport: { width: 1920, height: 1080 }, timezone: "Europe/London", locale: "en-GB" },
  { ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", viewport: { width: 1512, height: 982 }, timezone: "America/Chicago", locale: "en-US" },
  { ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0", viewport: { width: 1280, height: 800 }, timezone: "Europe/Berlin", locale: "en-US" },
  { ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", viewport: { width: 1600, height: 900 }, timezone: "America/Denver", locale: "en-US" },
]);

let callCount = 0;
let fpIndex = 0;
let currentBrowser = null;
let currentPage = null;

function nextFingerprint() {
  const fp = FINGERPRINTS[fpIndex % FINGERPRINTS.length];
  fpIndex += 1;
  return fp;
}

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

  async function disposeBrowser() {
    if (currentBrowser) {
      try { await currentBrowser.close(); } catch { /* ignore */ }
      currentBrowser = null;
      currentPage = null;
    }
  }

  async function ensureBrowser(env) {
    callCount += 1;
    const shouldRotate = !currentBrowser || (callCount % ROTATE_EVERY === 0);
    if (shouldRotate) {
      await disposeBrowser();
      const fp = nextFingerprint();
      currentBrowser = await launchBrowser(env, { keep_alive: KEEP_ALIVE_MS });
      currentPage = await currentBrowser.newPage();
      await currentPage.setViewport(fp.viewport);
      await currentPage.setUserAgent(fp.ua);
      try { await currentPage.emulateTimezone(fp.timezone); } catch { /* best effort */ }
      try { await currentPage.setExtraHTTPHeaders({ "Accept-Language": fp.locale }); } catch { /* best effort */ }
    }
    return currentPage;
  }

  async function waitForBoot(page) {
    const start = now();
    while (now() - start < BOOT_WAIT_MS) {
      const ready = await page.evaluate(() => !!document.querySelector("textarea, [contenteditable], input[type=text]")).catch(() => false);
      if (ready) return true;
      await sleepImpl(400);
    }
    return false;
  }

  async function selectModel(page, model) {
    if (model.flow === "agent") return true;
    try {
      await page.evaluate((label) => {
        const buttons = Array.from(document.querySelectorAll("button, [role=button], [role=menuitem]"));
        const target = buttons.find((b) => (b.textContent || "").includes(label));
        if (target) target.click();
      }, model.label);
      await sleepImpl(600);
      return true;
    } catch {
      return false;
    }
  }

  async function sendPrompt(page, prompt) {
    await page.evaluate((text) => {
      const el = document.querySelector("textarea, [contenteditable], input[type=text]");
      if (!el) throw new Error("prompt box not found");
      if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
        el.value = text;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        el.textContent = text;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }, prompt);
    await sleepImpl(200);
    await page.keyboard.press("Enter");
  }

  async function waitForReply(page, prompt, model) {
    const start = now();
    let reply = "";
    let stable = 0;
    while (now() - start < REPLY_WAIT_MS) {
      const candidate = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll("[data-message], .message, .reply, [class*=message], [class*=reply]"));
        const last = nodes[nodes.length - 1];
        return last ? (last.innerText || last.textContent || "").trim() : "";
      }).catch(() => "");
      if (CAP_RE.test(candidate) && candidate.length <= 600) return cappedResult();
      if (candidate && candidate === reply) {
        stable += 1;
        if (stable >= STABLE_POLLS) break;
      } else {
        reply = candidate;
        stable = 0;
      }
      await sleepImpl(POLL_MS);
    }
    return { ok: true, text: cleanReply(reply, prompt, { classic: model.flow === "classic", modelLabel: model.label }) };
  }

  async function handleFetch(request, env) {
    if (request.method === "GET") {
      return new Response(JSON.stringify({
        ok: true,
        service: "venice-guest",
        model: DEFAULT_MODEL_ID,
        models: modelList(),
        capStrategy: "rotate-every-8",
        rotateEvery: ROTATE_EVERY,
        callCount,
      }), { headers: { "content-type": "application/json" } });
    }
    if (request.method !== "POST") {
      return new Response(JSON.stringify({ ok: false, error: "method not allowed" }), { status: 405, headers: { "content-type": "application/json" } });
    }
    let body;
    try { body = await request.json(); } catch { body = {}; }
    const modelId = resolveModelId(body.model);
    if (!modelId) {
      return new Response(JSON.stringify({ ok: false, error: "unsupported model", models: modelList() }), { status: 400, headers: { "content-type": "application/json" } });
    }
    const model = modelMeta(modelId);
    const prompt = String(body.prompt || "").slice(0, MAX_PROMPT_CHARS);
    if (!prompt) {
      return new Response(JSON.stringify({ ok: false, error: "prompt required" }), { status: 400, headers: { "content-type": "application/json" } });
    }

    const page = await ensureBrowser(env);
    try {
      const url = model.flow === "agent" ? AGENT_URL : CLASSIC_URL;
      await page.goto(url, { waitUntil: "domcontentloaded" });
      if (!(await waitForBoot(page))) {
        await disposeBrowser();
        return new Response(JSON.stringify({ ok: false, error: "page did not boot" }), { status: 502, headers: { "content-type": "application/json" } });
      }
      if (!(await selectModel(page, model))) {
        return new Response(JSON.stringify({ ok: false, error: "model not selectable" }), { status: 502, headers: { "content-type": "application/json" } });
      }
      await sendPrompt(page, prompt);
      const result = await waitForReply(page, prompt, model);
      if (result.capped) {
        await disposeBrowser();
        return new Response(JSON.stringify({ ok: false, capped: true, error: result.error, rotated: true }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ ok: true, text: result.text, model: modelId, callCount }), { headers: { "content-type": "application/json" } });
    } catch (err) {
      await disposeBrowser();
      return new Response(JSON.stringify({ ok: false, error: String(err?.message || err) }), { status: 502, headers: { "content-type": "application/json" } });
    }
  }

  return { fetch: handleFetch };
}
