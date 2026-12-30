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
  let callCount = 0;
  let currentBrowser = null;
  let currentPage = null;
  let parkUntil = 0;

  async function disposeBrowser() {
    if (currentBrowser) {
      try { await currentBrowser.close(); } catch { /* ignore */ }
      currentBrowser = null;
      currentPage = null;
    }
  }

  async function ensureBrowser(env) {
    if (!currentBrowser) {
      currentBrowser = await launchBrowser(env, { keep_alive: KEEP_ALIVE_MS });
      currentPage = await currentBrowser.newPage();
      await currentPage.setViewport({ width: 1366, height: 768 });
      await currentPage.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
      try { await currentPage.emulateTimezone("America/Winnipeg"); } catch { /* best effort */ }
      try { await currentPage.setExtraHTTPHeaders({ "Accept-Language": "en-CA,en;q=0.9" }); } catch { /* best effort */ }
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
        capStrategy: "park-on-cap",
        capParkMs: Math.max(0, Number(timing.capParkMs) || 0),
        parked: parkUntil > now(),
        retryAfterMs: Math.max(0, parkUntil - now()),
        cappedUntil: parkUntil || null,
        callCount,
      }), { headers: { "content-type": "application/json" } });
    }
    if (request.method !== "POST") {
      return new Response(JSON.stringify({ ok: false, error: "method not allowed" }), { status: 405, headers: { "content-type": "application/json" } });
    }
    let body;
    try { body = await request.json(); } catch { body = {}; }
    if (parkUntil > now()) {
      return new Response(JSON.stringify({
        ok: false, capped: true, parked: true,
        error: "daily limit reached; parked 15 min (no rotation)",
        retryAfterMs: Math.max(0, parkUntil - now()),
        cappedUntil: parkUntil || null,
        ...(body?.pinned === true ? { pinned: true } : {}),
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (parkUntil) parkUntil = 0;
    const modelId = resolveModelId(body.model);
    if (!modelId) {
      return new Response(JSON.stringify({ ok: false, error: "unsupported model", models: modelList() }), { status: 400, headers: { "content-type": "application/json" } });
    }
    const model = modelMeta(modelId);
    const prompt = String(body.prompt || "").slice(0, MAX_PROMPT_CHARS);
    if (!prompt) {
      return new Response(JSON.stringify({ ok: false, error: "prompt required" }), { status: 400, headers: { "content-type": "application/json" } });
    }

    callCount += 1;
    try {
      // Browser acquisition can throw before a page exists (Cloudflare 1101).
      // Keep it inside this boundary so callers receive a structured response.
      const page = await ensureBrowser(env);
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
      if (!result.capped && !String(result.text ?? '').trim()) {
        await disposeBrowser();
        return new Response(JSON.stringify({
          ok: false,
          error: 'no reply: Venice page produced an empty response',
          retryable: true,
          model: modelId,
          ...(body?.pinned === true ? { pinned: true } : {}),
        }), { status: 502, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
      }
      if (result.capped) {
        parkUntil = now() + Math.max(0, Number(timing.capParkMs) || 0);
        await disposeBrowser();
        return new Response(JSON.stringify({
          ok: false, capped: true, parked: parkUntil > now(),
          error: `${result.error}; parked 15 min (no rotation)`,
          retryAfterMs: Math.max(0, parkUntil - now()),
          cappedUntil: parkUntil || null,
          ...(body?.pinned === true ? { pinned: true } : {}),
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ ok: true, text: result.text, model: modelId, callCount }), { headers: { "content-type": "application/json" } });
    } catch (err) {
      await disposeBrowser();
      const message = String(err?.message || err || "Worker request failed").slice(0, 400);
      const code = Number(err?.status || err?.code || 0);
      const rateLimited = code === 429 || /code:\s*429|rate limit exceeded|browser time limit exceeded/i.test(message);
      const retryAfterMs = rateLimited
        ? Math.max(1000, Number(err?.retryAfterMs) || 20_000)
        : 0;
      const headers = {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      };
      if (rateLimited) headers["retry-after"] = String(Math.ceil(retryAfterMs / 1000));
      return new Response(JSON.stringify({
        ok: false,
        error: rateLimited ? "Browser Rendering rate-limited; retry after cooldown" : message,
        ...(rateLimited ? { rateLimited: true, retryAfterMs, rateLimitedUntil: now() + retryAfterMs } : {}),
        ...(err?.browserLimits ? { browserLimits: err.browserLimits } : {}),
        ...(body?.pinned === true ? { pinned: true } : {}),
      }), { status: rateLimited ? 429 : 502, headers });
    }
  }

  function health() {
    return {
      capped: parkUntil > now(),
      capStrategy: "park-on-cap",
      cappedUntil: parkUntil || null,
      callCount,
    };
  }

  return { fetch: handleFetch, health };
}
