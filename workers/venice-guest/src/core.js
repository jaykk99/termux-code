import {
  DEFAULT_MODEL_ID,
  CAP_RE,
  WORKER_TIMING,
  cappedResult,
  cleanReply,
  modelList,
  modelMeta,
  resolveModelId,
} from "./helpers.js";

/**
 * Venice guest Worker core.
 *
 * One warm browser/page is shared by every caller, so POSTs are
 * SERIALIZED through a queue. The old core let a second POST reuse
 * the same page mid-reply: venice-two hedged after 8s (the guest
 * route never emitted a token), the sibling navigated the shared
 * page to the other flow, DeepSeek scraped an empty page for the
 * full reply wait and GLM died with a worker I/O 502 (live
 * 2026-12-29). Serializing is also the cap-honest shape: one guest
 * budget, one call at a time, park on cap, no rotation of any kind.
 */
export function createVeniceGuestCore({
  launchBrowser,
  browserLimits = null,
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
  const BOOT_POLL_MS = timing.bootPollMs ?? 100;
  const SUBMIT_POLL_MS = timing.submitPollMs ?? 120;
  const SELECT_POLL_MS = timing.selectPollMs ?? 150;
  const KEEP_ALIVE_MS = timing.keepAliveMs;
  let callCount = 0;
  let currentBrowser = null;
  let currentPage = null;
  let parkUntil = 0;
  // Warm-session caches (legit speed, same single guest identity):
  // the page URL + verified model selection survive between calls
  // inside the keep_alive window, so a repeat call skips navigation
  // and the picker walk. Cleared whenever the browser is disposed.
  let warmUrl = null;
  let warmModelId = null;
  let queue = Promise.resolve();
  let lastLaunchAt = 0;

  const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

  async function disposeBrowser() {
    if (currentBrowser) {
      try { await currentBrowser.close(); } catch { /* ignore */ }
    }
    currentBrowser = null;
    currentPage = null;
    warmUrl = null;
    warmModelId = null;
  }

  async function ensureBrowser(env) {
    if (currentBrowser && currentPage) {
      let closed = false;
      try { closed = typeof currentPage.isClosed === "function" && currentPage.isClosed(); } catch { closed = true; }
      if (!closed) return currentPage;
      currentPage = null;
    }
    if (!currentBrowser) {
      // Workers Free allows 1 new browser per 20s; pace launches
      // inside the serialized queue instead of eating a 429.
      const waitMs = lastLaunchAt + 20000 - now();
      if (lastLaunchAt && waitMs > 0) await sleepImpl(waitMs);
      lastLaunchAt = now();
      currentBrowser = await launchBrowser(env, { keep_alive: KEEP_ALIVE_MS });
    }
    currentPage = await currentBrowser.newPage();
    warmUrl = null;
    warmModelId = null;
    // Page setup in parallel: four sequential CDP round-trips were
    // pure cold-start overhead.
    await Promise.allSettled([
      async () => currentPage.setViewport({ width: 1366, height: 768 }),
      async () => currentPage.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
      async () => currentPage.emulateTimezone("America/Winnipeg"),
      async () => currentPage.setExtraHTTPHeaders({ "Accept-Language": "en-CA,en;q=0.9" }),
    ].map((fn) => fn()));
    return currentPage;
  }

  async function waitForBoot(page) {
    const start = now();
    while (now() - start < BOOT_WAIT_MS) {
      const ready = await page.evaluate(() => !!document.querySelector("textarea, [contenteditable], input[type=text]")).catch(() => false);
      if (ready) return true;
      await sleepImpl(BOOT_POLL_MS);
    }
    return false;
  }

  /**
   * Classic flow: actually select AND verify the model. The old code
   * clicked a button containing the label if one happened to be
   * visible and reported success either way, so GLM could silently
   * run (or fail) on whatever model the page defaulted to.
   */
  async function selectModel(page, model) {
    if (model.flow === "agent") return true;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const state = await page.evaluate(({ label, attempt }) => {
        const visible = (el) => {
          try {
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
          } catch { return true; }
        };
        const clickables = Array.from(document.querySelectorAll(
          "button, [role=button], [role=menuitem], [role=option], [role=listbox] *, [role=menu] *",
        )).filter(visible);
        const textOf = (el) => (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
        // Picker button already showing the wanted model = selected.
        const picker = clickables.find((el) => el.getAttribute?.("aria-haspopup")
          && textOf(el).includes(label));
        if (picker) return { selected: true };
        // An open menu/list item with the exact label: click it.
        const item = clickables.find((el) => {
          const t = textOf(el);
          return t === label || (t.includes(label) && t.length <= label.length + 24
            && !el.getAttribute?.("aria-haspopup"));
        });
        if (item) { item.click(); return { clicked: true }; }
        // Menu closed: open the model picker (aria-haspopup button, or
        // a button naming a model family near the composer).
        const opener = clickables.find((el) => el.getAttribute?.("aria-haspopup")
          && /model|glm|deepseek|llama|qwen|gpt|claude|gemini|mistral/i.test(textOf(el)))
          || clickables.find((el) => el.getAttribute?.("aria-haspopup"));
        if (opener && attempt < 3) { opener.click(); return { opened: true }; }
        return { selected: false, seen: clickables.slice(0, 12).map(textOf) };
      }, { label: model.label, attempt }).catch(() => null);
      if (state?.selected) return true;
      await sleepImpl(state?.clicked ? SELECT_POLL_MS * 2 : SELECT_POLL_MS);
      // After a click, one more pass verifies the picker label; if the
      // menu item vanished and no picker shows it, keep polling a bit
      // (page may still be switching) before giving up.
    }
    return false;
  }

  /**
   * Put the prompt in the composer the React way. Setting el.value
   * directly is invisible to a controlled component: the old code
   * dispatched a bare "input" Event, React state stayed empty, and
   * Enter submitted nothing (empty reply after the full wait).
   * Native setter + InputEvent, verified, with keyboard.insertText
   * as the fallback. Returns true only when the prompt left the box
   * (submitted) or a send control was clicked with text present.
   */
  async function sendPrompt(page, prompt) {
    const filled = await page.evaluate((text) => {
      const el = document.querySelector("textarea, [contenteditable], input[type=text]");
      if (!el) return { ok: false, error: "prompt box not found" };
      el.focus();
      if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
        const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(el, text); else el.value = text;
        el.dispatchEvent(typeof InputEvent === "function"
          ? new InputEvent("input", { bubbles: true, inputType: "insertText", data: text })
          : new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: el.value === text, length: el.value.length };
      }
      const sel = getSelection();
      sel.selectAllChildren(el);
      let ok = false;
      try { ok = document.execCommand("insertText", false, text); } catch { ok = false; }
      if (!ok) {
        el.textContent = text;
        el.dispatchEvent(typeof InputEvent === "function"
          ? new InputEvent("input", { bubbles: true, inputType: "insertText", data: text })
          : new Event("input", { bubbles: true }));
      }
      return { ok: (el.innerText || el.textContent || "").includes(text.slice(0, 40)), length: (el.innerText || "").length };
    }, prompt).catch((err) => ({ ok: false, error: String(err?.message || err) }));

    if (!filled?.ok) {
      // Real keystrokes via CDP insertText (no per-char delay).
      if (typeof page.keyboard?.insertText === "function") {
        await page.evaluate(() => {
          const el = document.querySelector("textarea, [contenteditable], input[type=text]");
          if (el) { el.focus(); if ("value" in el) el.value = ""; else el.textContent = ""; }
        }).catch(() => {});
        await page.keyboard.insertText(prompt);
      } else {
        return false;
      }
    }
    await sleepImpl(60);
    const head = prompt.slice(0, 40);
    const bodyHadHead = await page.evaluate((h) => (document.body?.innerText || "").includes(h), head).catch(() => false);
    await page.keyboard.press("Enter");
    // Submitted = composer cleared. If the text is still sitting
    // there, click the send control once. Never Enter twice blind:
    // a second submit could spend a second guest credit.
    for (let i = 0; i < 25; i += 1) {
      await sleepImpl(SUBMIT_POLL_MS);
      const state = await page.evaluate((head) => {
        const el = document.querySelector("textarea, [contenteditable], input[type=text]");
        const value = el ? ("value" in el ? el.value : (el.innerText || el.textContent || "")) : "";
        return {
          cleared: !value.includes(head),
          rendered: (document.body?.innerText || "").includes(head),
          capped: /daily limit|out of credits|insufficient credits/i.test(document.body?.innerText || ""),
          hasBox: !!el,
        };
      }, head).catch(() => ({ cleared: false, rendered: false, hasBox: false }));
      if (state.cleared || state.capped || (!bodyHadHead && state.rendered)) return true;
      if (i === 8) {
        await page.evaluate(() => {
          const btn = document.querySelector(
            "button[type=submit], button[aria-label*='send' i], button[title*='send' i], [role=button][aria-label*='send' i]",
          );
          if (btn && !btn.disabled) btn.click();
        }).catch(() => {});
      }
    }
    return false;
  }

  async function pageText(page) {
    return page.evaluate(() => (document.body?.innerText || "")).catch(() => "");
  }

  /**
   * Scrape the reply from the full page text. The old code took the
   * LAST [class*=message] node, which is routinely a sidebar/title
   * node or nothing at all, then fed that fragment to a cleaner
   * written for full body text: empty reply, full 75s wait.
   * Candidate must differ from the pre-send baseline, then hold
   * stable. Empty at timeout is a failure, never ok:true.
   */
  async function waitForReply(page, prompt, model, baseline, onDelta, { submittedAt = null, callStartedAt = null } = {}) {
    const start = submittedAt ?? now();
    const totalStart = callStartedAt ?? start;
    let reply = "";
    let stable = 0;
    let ttftMs = null;
    while (now() - start < REPLY_WAIT_MS) {
      const raw = await pageText(page);
      let candidate = cleanReply(raw, prompt, { classic: model.flow === "classic", modelLabel: model.label });
      if (candidate && candidate.length <= 600 && CAP_RE.test(candidate)) {
        return { ...cappedResult(), ttftMs, elapsedMs: now() - totalStart };
      }
      // Baseline subtraction only when the candidate GREW past the
      // pre-send reply. An identical repeat reply on a warm page
      // equals the baseline textually but is positionally new
      // (cleanReply anchors after the last rendered prompt), and
      // blanking it hung the call to the full reply wait.
      if (baseline && candidate.length > baseline.length && candidate.startsWith(baseline)) {
        candidate = candidate.slice(baseline.length).trim();
      }
      // A lone echo of the prompt is not a reply.
      if (candidate && prompt.trim() && candidate.trim() === prompt.trim()) candidate = "";
      if (candidate) {
        if (ttftMs === null) ttftMs = now() - start;
        if (candidate !== reply) {
          if (onDelta) {
            const delta = candidate.startsWith(reply) ? candidate.slice(reply.length) : candidate;
            if (delta) { try { onDelta(delta, candidate); } catch { /* stream gone */ } }
          }
          reply = candidate;
          stable = 0;
        } else {
          stable += 1;
          if (stable >= STABLE_POLLS) break;
        }
      }
      await sleepImpl(POLL_MS);
    }
    const elapsedMs = now() - totalStart;
    if (!reply.trim()) {
      return { ok: false, error: "no reply (slow or empty)", retryable: true, ttftMs, elapsedMs };
    }
    return { ok: true, text: reply, ttftMs, elapsedMs };
  }

  /**
   * One guest call. Pre-submit failures (browser launch, page boot,
   * model select, prompt never left the box) may retry ONCE: no
   * guest credit was spent because nothing was submitted. After a
   * submit there is never a retry: that would spend a second credit
   * from the shared ~8/day budget.
   */
  async function runCall(env, model, prompt, onDelta) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let submitted = false;
      const callStartedAt = now();
      const phases = {};
      try {
        const page = await ensureBrowser(env);
        phases.browserMs = now() - callStartedAt;
        const url = model.flow === "agent" ? AGENT_URL : CLASSIC_URL;
        // Warm reuse: same page, same URL, composer already booted =
        // skip navigation entirely (the serialized queue guarantees
        // no reply is mid-flight). Baseline scrape below isolates
        // the new reply from the prior conversation on the page.
        let warm = warmUrl === url && await waitForBoot(page);
        phases.warm = warm;
        if (!warm) {
          try {
            await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
          } catch (err) {
            if (!(await waitForBoot(page))) throw err;
          }
          warmUrl = url;
          warmModelId = null;
          if (!(await waitForBoot(page))) throw Object.assign(new Error("page did not boot"), { preSubmit: true });
        }
        phases.bootMs = now() - callStartedAt;
        if (warm && warmModelId === model.id) {
          phases.selectCached = true;
        } else if (!(await selectModel(page, model))) {
          throw Object.assign(new Error(`model not selectable: ${model.label}`), { preSubmit: true });
        } else {
          warmModelId = model.id;
        }
        phases.selectMs = now() - callStartedAt;
        const baseline = cleanReply(await pageText(page), prompt, {
          classic: model.flow === "classic", modelLabel: model.label,
        });
        const submitStartedAt = now();
        submitted = await sendPrompt(page, prompt);
        if (!submitted) throw Object.assign(new Error("prompt not submitted (composer never cleared)"), { preSubmit: true });
        phases.submitMs = now() - submitStartedAt;
        const result = await waitForReply(page, prompt, model, baseline, onDelta, {
          submittedAt: submitStartedAt, callStartedAt,
        });
        result.phases = phases;
        if (!result.ok && !result.capped) await disposeBrowser();
        if (result.capped) {
          parkUntil = now() + Math.max(0, Number(timing.capParkMs) || 0);
          await disposeBrowser();
        }
        return result;
      } catch (err) {
        lastError = err;
        await disposeBrowser();
        // A Browser Rendering 429 must NOT retry: an immediate second
        // launch only deepens the launch rate limit. Park and report.
        const launchLimited = Number(err?.status || err?.code || 0) === 429
          || /code:\s*429|rate limit exceeded|browser time limit exceeded/i.test(String(err?.message || err));
        const preSubmit = !submitted && !launchLimited && (err?.preSubmit === true || attempt === 0);
        if (!preSubmit || attempt === 1) throw err;
        await sleepImpl(1200);
      }
    }
    throw lastError || new Error("Worker request failed");
  }

  function failureResponse(err, body) {
    const message = String(err?.message || err || "Worker request failed").slice(0, 400);
    const code = Number(err?.status || err?.code || 0);
    const rateLimited = code === 429 || /code:\s*429|rate limit exceeded|browser time limit exceeded/i.test(message);
    const retryAfterMs = rateLimited ? Math.max(1000, Number(err?.retryAfterMs) || 20_000) : 0;
    const payload = {
      ok: false,
      error: rateLimited ? `Browser Rendering rate-limited; retry after cooldown (${message})` : message,
      ...(rateLimited ? { rateLimited: true, retryAfterMs, rateLimitedUntil: now() + retryAfterMs } : { retryable: true }),
      ...(err?.browserLimits ? { browserLimits: err.browserLimits } : {}),
      ...(body?.pinned === true ? { pinned: true } : {}),
    };
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
    if (rateLimited) headers["retry-after"] = String(Math.ceil(retryAfterMs / 1000));
    return { payload, status: rateLimited ? 429 : 502, headers };
  }

  async function handlePost(request, env) {
    let body;
    try { body = await request.json(); } catch { body = {}; }
    if (parkUntil > now()) {
      return json({
        ok: false, capped: true, parked: true,
        error: "daily limit reached; parked 15 min (no rotation)",
        retryAfterMs: Math.max(0, parkUntil - now()),
        cappedUntil: parkUntil || null,
        ...(body?.pinned === true ? { pinned: true } : {}),
      });
    }
    if (parkUntil) parkUntil = 0;
    const modelId = resolveModelId(body.model);
    if (!modelId) return json({ ok: false, error: "unsupported model", models: modelList() }, 400);
    const model = modelMeta(modelId);
    const prompt = String(body.prompt || "").slice(0, MAX_PROMPT_CHARS);
    if (!prompt) return json({ ok: false, error: "prompt required" }, 400);
    const wantStream = body.stream === true;

    // Serialize: one shared page, one guest budget. The queue holds
    // until the reply (or stream) finishes, so a sibling call can
    // never navigate the page out from under a live reply.
    const job = queue.then(async () => {
      callCount += 1;
      const started = now();
      if (!wantStream) {
        try {
          const result = await runCall(env, model, prompt, null);
          if (result.capped) {
            return json({
              ok: false, capped: true, parked: parkUntil > now(),
              error: `${result.error}; parked 15 min (no rotation)`,
              retryAfterMs: Math.max(0, parkUntil - now()),
              cappedUntil: parkUntil || null,
              ...(body?.pinned === true ? { pinned: true } : {}),
            });
          }
          if (!result.ok) {
            return json({
              ok: false, error: result.error, retryable: true, model: modelId,
              ttftMs: result.ttftMs, elapsedMs: result.elapsedMs,
              ...(body?.pinned === true ? { pinned: true } : {}),
            }, 502);
          }
          return json({
            ok: true, text: result.text, model: modelId, callCount,
            ttftMs: result.ttftMs, elapsedMs: result.elapsedMs ?? (now() - started), phases: result.phases || null,
          });
        } catch (err) {
          const f = failureResponse(err, body);
          return new Response(JSON.stringify(f.payload), { status: f.status, headers: f.headers });
        }
      }
      // SSE: delta events as the scraped reply grows, then done/error.
      const stream = new TransformStream();
      const writer = stream.writable.getWriter();
      const enc = new TextEncoder();
      const send = (obj) => writer.write(enc.encode(`data: ${JSON.stringify(obj)}\n\n`)).catch(() => {});
      const done = (async () => {
        try {
          const result = await runCall(env, model, prompt, (delta) => { void send({ delta }); });
          if (result.capped) {
            await send({
              ok: false, capped: true, parked: parkUntil > now(),
              error: `${result.error}; parked 15 min (no rotation)`,
              retryAfterMs: Math.max(0, parkUntil - now()), cappedUntil: parkUntil || null,
            });
          } else if (!result.ok) {
            await send({ ok: false, error: result.error, retryable: true, model: modelId, ttftMs: result.ttftMs, elapsedMs: result.elapsedMs });
          } else {
            await send({ ok: true, done: true, text: result.text, model: modelId, callCount, ttftMs: result.ttftMs, elapsedMs: result.elapsedMs, phases: result.phases || null });
          }
        } catch (err) {
          const f = failureResponse(err, body);
          await send(f.payload);
        } finally {
          try { await writer.close(); } catch { /* already closed */ }
        }
      })();
      return {
        response: new Response(stream.readable, {
          headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
        }),
        done,
      };
    });
    // Queue waits for the whole job, stream included.
    queue = job.then(async (out) => { if (out && typeof out === "object" && out.done) await out.done; }).catch(() => {});
    const out = await job;
    return out && typeof out === "object" && out.response ? out.response : out;
  }

  async function handleFetch(request, env) {
    if (request.method === "GET") {
      // puppeteer.limits() spends no browser time and names the exact
      // launch blocker (daily minutes vs concurrent vs acquisition).
      let limits = null;
      if (typeof browserLimits === "function") {
        try { limits = await browserLimits(env); } catch (err) { limits = { error: String(err?.message || err).slice(0, 200) }; }
      }
      return json({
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
        serialized: true,
        streaming: true,
        ...(limits ? { browserLimits: limits } : {}),
      });
    }
    if (request.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);
    return handlePost(request, env);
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
