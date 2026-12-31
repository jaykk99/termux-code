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
  const SAFETY_POLL_MS = timing.safetyPollMs ?? 1000;
  const STABLE_DONE_MS = timing.stableDoneMs ?? 350;
  const SUBMIT_WAIT_MS = timing.submitWaitMs ?? 800;
  const SUBMIT_RETRY_WAIT_MS = timing.submitRetryWaitMs ?? 2200;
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
  // MutationObserver push binding: exposed once per page, dispatching
  // to whichever call's watcher is live (serialized queue = at most
  // one). Same single guest identity, no rotation of any kind.
  const boundPages = new WeakSet();
  let currentWatcher = null;
  let queue = Promise.resolve();
  let queueDepth = 0;
  let lastLaunchAt = 0;
  let limitsCache = null;
  let limitsCacheAt = 0;
  const LAUNCH_PACING_MS = timing.launchPacingMs ?? 20000;
  const LIMITS_CACHE_MS = timing.limitsCacheMs ?? 15000;
  const HEARTBEAT_MS = timing.heartbeatMs ?? 10000;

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

  async function ensureBrowser(env, onStatus = null) {
    if (currentBrowser && currentPage) {
      let closed = false;
      try { closed = typeof currentPage.isClosed === "function" && currentPage.isClosed(); } catch { closed = true; }
      if (!closed) return currentPage;
      currentPage = null;
    }
    if (!currentBrowser) {
      // Workers Free allows 1 new browser per 20s; pace launches
      // inside the serialized queue instead of eating a 429.
      const waitMs = lastLaunchAt + LAUNCH_PACING_MS - now();
      if (lastLaunchAt && waitMs > 0) { onStatus?.('launch-pacing'); await sleepImpl(waitMs); }
      onStatus?.('launching');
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
    // In-page MutationObserver wait: resolves the frame the composer
    // mounts instead of up to BOOT_POLL_MS later, and costs one CDP
    // round-trip instead of one per poll. Poll fallback below keeps
    // fake/old pages working.
    try {
      const ok = await page.evaluate(async (timeoutMs) => {
        const ready = () => !!document.querySelector("textarea, [contenteditable], input[type=text]");
        if (ready()) return true;
        return await new Promise((resolve) => {
          const done = (v) => { try { obs.disconnect(); } catch { /* gone */ } resolve(v); };
          const timer = setTimeout(() => done(ready()), timeoutMs);
          const obs = new MutationObserver(() => {
            if (ready()) { clearTimeout(timer); done(true); }
          });
          obs.observe(document.documentElement, { childList: true, subtree: true });
        });
      }, BOOT_WAIT_MS);
      if (typeof ok === "boolean") return ok;
    } catch { /* fall through to polling */ }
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
      if (state?.clicked) {
        // Verify via in-page observer: resolves when the picker label
        // flips, instead of a fixed 2x poll sleep + re-scan.
        const verified = await page.evaluate(async ({ label, timeoutMs }) => {
          const check = () => Array.from(document.querySelectorAll("button, [role=button]"))
            .some((el) => el.getAttribute?.("aria-haspopup")
              && (el.innerText || el.textContent || "").includes(label));
          if (check()) return { selected: true };
          return await new Promise((resolve) => {
            const done = (v) => { try { obs.disconnect(); } catch { /* gone */ } resolve({ selected: v }); };
            const timer = setTimeout(() => done(check()), timeoutMs);
            const obs = new MutationObserver(() => {
              if (check()) { clearTimeout(timer); done(true); }
            });
            obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
          });
        }, { label: model.label, timeoutMs: SELECT_POLL_MS * 4 }).catch(() => null);
        if (verified?.selected) return true;
        continue;
      }
      await sleepImpl(SELECT_POLL_MS);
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
    // Real CDP insertText first: native value setter + synthetic
    // InputEvent can leave React state empty on the agent composer
    // (live 2026-12-31: filled DOM, Enter submitted nothing,
    // composer never cleared, twice). insertText drives the same
    // input pipeline as typing, so controlled state actually lands.
    let filled = null;
    if (typeof page.type === "function" || typeof page.keyboard?.type === "function" || typeof page.keyboard?.insertText === "function") {
      const focused = await page.evaluate(() => {
        const el = document.querySelector("textarea, [contenteditable], input[type=text]");
        if (!el) return false;
        el.focus();
        if ("value" in el) el.value = ""; else el.textContent = "";
        return true;
      }).catch(() => false);
      if (focused) {
        // page.type works on Cloudflare puppeteer; insertText
        // silently leaves the composer empty there (live debugFill).
        try { await page.type("textarea, [contenteditable], input[type=text]", prompt); }
        catch { try { await page.keyboard.type(prompt); } catch { await page.keyboard.insertText(prompt).catch(() => {}); } }
        filled = await page.evaluate((text) => {
          const el = document.querySelector("textarea, [contenteditable], input[type=text]");
          const value = el ? ("value" in el ? el.value : (el.innerText || el.textContent || "")) : "";
          return { ok: value.includes(text.slice(0, 40)), length: value.length };
        }, prompt).catch(() => null);
      }
    }
    if (!filled?.ok) {
      filled = await page.evaluate((text) => {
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
    }
    if (!filled?.ok) return false;
    // One frame for React state to land, not a fixed 60ms.
    await sleepImpl(16);
    const head = prompt.slice(0, 40);
    const bodyHadHead = await page.evaluate((h) => (document.body?.innerText || "").includes(h), head).catch(() => false);
    await page.keyboard.press("Enter");
    // Submitted = composer cleared, observed in-page the moment it
    // happens (was: 120ms polls, up to 25 CDP round-trips). If Enter
    // did not take, click the send control once and observe again.
    // Never Enter twice blind: a second submit could spend a second
    // guest credit.
    const submitted = (state) => Boolean(state
      && (state.cleared || state.capped || (!bodyHadHead && state.rendered)));
    if (submitted(await waitSubmitted(page, head, SUBMIT_WAIT_MS, bodyHadHead))) return true;
    await page.evaluate(() => {
      let btn = document.querySelector(
        "button[type=submit], button[aria-label*='send' i], button[title*='send' i], [role=button][aria-label*='send' i]",
      );
      if (!btn) {
        // Icon-only send control near the composer: enabled button
        // with an svg, closest to the composer, rightmost wins.
        const el = document.querySelector("textarea, [contenteditable], input[type=text]");
        const box = el?.getBoundingClientRect();
        const cands = Array.from(document.querySelectorAll("button, [role=button]"))
          .filter((b) => !b.disabled && b.querySelector?.("svg"))
          .map((b) => ({ b, r: b.getBoundingClientRect() }))
          .filter(({ r }) => r.width > 0 && r.height > 0 && (!box || Math.abs(r.top - box.top) < 160))
          .sort((a, b2) => (b2.r.left - a.r.left) || (b2.r.top - a.r.top));
        btn = cands[0]?.b || null;
      }
      if (btn && !btn.disabled) btn.click();
    }).catch(() => {});
    return submitted(await waitSubmitted(page, head, SUBMIT_RETRY_WAIT_MS, bodyHadHead));
  }

  async function waitSubmitted(page, head, timeoutMs, bodyHadHead = true) {
    try {
      const state = await page.evaluate(async ({ head, timeoutMs, bodyHadHead }) => {
        const check = () => {
          const el = document.querySelector("textarea, [contenteditable], input[type=text]");
          const value = el ? ("value" in el ? el.value : (el.innerText || el.textContent || "")) : "";
          const body = document.body?.innerText || "";
          return {
            cleared: !value.includes(head),
            rendered: body.includes(head),
            capped: /daily limit|out of credits|insufficient credits/i.test(body),
            hasBox: !!el,
          };
        };
        const first = check();
        if (first.cleared || first.capped || (!bodyHadHead && first.rendered)) return first;
        return await new Promise((resolve) => {
          const done = (v) => { try { obs.disconnect(); } catch { /* gone */ } resolve(v); };
          const timer = setTimeout(() => done(check()), timeoutMs);
          const obs = new MutationObserver(() => {
            const v = check();
            if (v.cleared || v.capped || (!bodyHadHead && v.rendered)) { clearTimeout(timer); done(v); }
          });
          obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
        });
      }, { head, timeoutMs, bodyHadHead });
      if (state && typeof state === "object") return state;
    } catch { /* poll fallback below */ }
    const start = now();
    while (now() - start < timeoutMs) {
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
      }, head).catch(() => null);
      if (state?.cleared || state?.capped || (!bodyHadHead && state?.rendered)) return state;
    }
    return null;
  }

  async function pageText(page) {
    return page.evaluate(() => (document.body?.innerText || "")).catch(() => "");
  }

  const generatingFromText = (raw) => /^(?:Thinking|Working|Generating)[.…]*$/m.test(String(raw || ""));

  /**
   * In-page MutationObserver reply watcher. Installed BEFORE submit
   * so the first painted token is captured with its real arrival
   * time, then pushed through the exposed binding immediately
   * (coalesced per task, deduped in-page). This replaces 120ms
   * scrape polling on the hot path: TTFT quantization and up to
   * 120ms of first-delta delay are gone, and each event also says
   * whether a generating/stop control is still up, which shortens
   * the stability tail. Fallback is the old poll loop when
   * exposeFunction is unavailable (fake pages, old builds).
   */
  function createReplyWatcher(page) {
    const queued = [];
    const waiters = [];
    let stopped = false;
    let events = 0;
    const watcher = {
      installed: false,
      get events() { return events; },
      push(payload) {
        if (stopped) return;
        events += 1;
        const evt = {
          text: String(payload?.text ?? payload ?? ""),
          generating: payload?.generating === true,
          at: now(),
        };
        if (waiters.length) waiters.shift()(evt);
        else queued.push(evt);
      },
      async install() {
        if (typeof page.exposeFunction !== "function") return false;
        try {
          if (!boundPages.has(page)) {
            await page.exposeFunction("__tcVenicePush", (payload) => currentWatcher?.push(payload));
            boundPages.add(page);
          }
        } catch { return false; }
        currentWatcher = watcher;
        try {
          await page.evaluate(() => {
            try { window.__tcVeniceObserver?.disconnect(); } catch { /* fresh page */ }
            let last = "";
            let scheduled = false;
            const send = () => {
              scheduled = false;
              const text = document.body?.innerText || "";
              const stop = document.querySelector(
                "button[aria-label*='stop' i], [role=button][aria-label*='stop' i]",
              );
              const generating = Boolean(stop)
                || /^(?:Thinking|Working|Generating)[.…]*$/m.test(text);
              const key = `${generating ? 1 : 0}:${text}`;
              if (key === last) return;
              last = key;
              try { window.__tcVenicePush({ text, generating }); } catch { /* binding gone */ }
            };
            const obs = new MutationObserver(() => {
              if (scheduled) return;
              scheduled = true;
              setTimeout(send, 0);
            });
            window.__tcVeniceObserver = obs;
            obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
            send();
          });
        } catch {
          if (currentWatcher === watcher) currentWatcher = null;
          return false;
        }
        watcher.installed = true;
        return true;
      },
      next(timeoutMs) {
        if (queued.length) return Promise.resolve(queued.shift());
        if (stopped) return Promise.resolve(null);
        return new Promise((resolve) => {
          const waiter = (evt) => { clearTimeout(timer); resolve(evt); };
          const timer = setTimeout(() => {
            const i = waiters.indexOf(waiter);
            if (i >= 0) waiters.splice(i, 1);
            resolve(null);
          }, Math.max(0, timeoutMs));
          waiters.push(waiter);
        });
      },
      stop() {
        stopped = true;
        if (currentWatcher === watcher) currentWatcher = null;
        while (waiters.length) waiters.shift()(null);
        // Fire-and-forget: disconnecting must not add latency to the
        // finished reply. A stale observer on a warm page is replaced
        // by the next install() and pushes nowhere (currentWatcher
        // is null between calls).
        try {
          page.evaluate(() => {
            try { window.__tcVeniceObserver?.disconnect(); } catch { /* gone */ }
            window.__tcVeniceObserver = null;
          }).catch(() => {});
        } catch { /* page gone */ }
      },
    };
    return watcher;
  }

  /**
   * Scrape the reply from the full page text. The old code took the
   * LAST [class*=message] node, which is routinely a sidebar/title
   * node or nothing at all, then fed that fragment to a cleaner
   * written for full body text: empty reply, full 75s wait.
   * Candidate must differ from the pre-send baseline, then hold
   * stable. Empty at timeout is a failure, never ok:true.
   *
   * Observer mode: deltas arrive on mutation, a 1s safety poll
   * covers a missed mutation, and the reply ends after
   * STABLE_DONE_MS once no generating control is up (full
   * POLL_MS*STABLE_POLLS window while generating). Poll fallback
   * keeps the exact old cadence and tail.
   */
  async function waitForReply(page, prompt, model, baseline, onDelta, { submittedAt = null, callStartedAt = null, watcher = null } = {}) {
    const start = submittedAt ?? now();
    const totalStart = callStartedAt ?? start;
    const stableMs = POLL_MS * STABLE_POLLS;
    let reply = "";
    let ttftMs = null;
    let lastChangeAt = null;
    let generating = true;
    let polls = 0;
    const process = (raw, at, isGenerating) => {
      if (typeof isGenerating === "boolean") generating = isGenerating;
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
      if (candidate && candidate !== reply) {
        if (ttftMs === null) ttftMs = Math.max(0, at - start);
        if (onDelta) {
          const delta = candidate.startsWith(reply) ? candidate.slice(reply.length) : candidate;
          if (delta) { try { onDelta(delta, candidate); } catch { /* stream gone */ } }
        }
        reply = candidate;
        lastChangeAt = at;
      }
      return null;
    };
    const stableWindow = () => (watcher?.installed && !generating ? STABLE_DONE_MS : stableMs);
    const finished = () => Boolean(reply && lastChangeAt !== null
      && now() - lastChangeAt >= stableWindow());
    // Drain observer events queued during submit verification first,
    // with their real arrival times, so TTFT and the stability
    // window start when Venice painted, not when we got here.
    if (watcher?.installed) {
      for (let i = 0; i < 100; i += 1) {
        const evt = await watcher.next(0);
        if (!evt) break;
        const capped = process(evt.text, evt.at, evt.generating);
        if (capped) return capped;
      }
      if (finished()) {
        return { ok: true, text: reply, ttftMs, elapsedMs: now() - totalStart, polls };
      }
    }
    // Immediate first read (old poll loop read before sleeping):
    // covers a reply already painted during submit verification.
    polls += 1;
    const firstRaw = await pageText(page);
    const cappedFirst = process(firstRaw, now(), generatingFromText(firstRaw));
    if (cappedFirst) return cappedFirst;
    while (now() - start < REPLY_WAIT_MS) {
      if (finished()) break;
      let waitMs = watcher?.installed ? SAFETY_POLL_MS : POLL_MS;
      if (reply && lastChangeAt !== null) {
        waitMs = Math.min(waitMs, Math.max(0, lastChangeAt + stableWindow() - now()));
      }
      waitMs = Math.min(waitMs, Math.max(0, start + REPLY_WAIT_MS - now()));
      if (watcher?.installed) {
        const evt = await watcher.next(waitMs);
        if (evt) {
          const capped = process(evt.text, evt.at, evt.generating);
          if (capped) return capped;
          continue;
        }
        if (finished()) break;
        if (now() - start >= REPLY_WAIT_MS) break;
        // Safety poll: only reached after SAFETY_POLL_MS with no
        // mutation event, or exactly at the stability deadline
        // (finished() above already handled that case).
        polls += 1;
        const raw = await pageText(page);
        const capped = process(raw, now(), generatingFromText(raw));
        if (capped) return capped;
      } else {
        await sleepImpl(waitMs);
        polls += 1;
        const raw = await pageText(page);
        const capped = process(raw, now(), generatingFromText(raw));
        if (capped) return capped;
      }
    }
    const elapsedMs = now() - totalStart;
    if (!reply.trim()) {
      return { ok: false, error: "no reply (slow or empty)", retryable: true, ttftMs, elapsedMs, polls };
    }
    return { ok: true, text: reply, ttftMs, elapsedMs, polls };
  }

  async function preparePage(env, model, onStatus = null) {
    const page = await ensureBrowser(env, onStatus);
    const url = model.flow === "agent" ? AGENT_URL : CLASSIC_URL;
    let warm = warmUrl === url;
    if (!warm) {
      onStatus?.('booting');
      try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }); }
      catch (err) { if (!(await waitForBoot(page))) throw err; }
      warmUrl = url; warmModelId = null;
      if (!(await waitForBoot(page))) throw Object.assign(new Error("page did not boot"), { preSubmit: true });
    }
    let selectCached = false;
    if (warm && warmModelId === model.id) selectCached = true;
    else {
      onStatus?.('selecting-model');
      if (!(await selectModel(page, model))) throw Object.assign(new Error(`model not selectable: ${model.label}`), { preSubmit: true });
      warmModelId = model.id;
    }
    return { page, warm, selectCached };
  }

  /**
   * One guest call. Pre-submit failures (browser launch, page boot,
   * model select, prompt never left the box) may retry ONCE: no
   * guest credit was spent because nothing was submitted. After a
   * submit there is never a retry: that would spend a second credit
   * from the shared ~8/day budget.
   */
  async function runCall(env, model, prompt, onDelta, onStatus = null) {
    let lastError = null;
    let launchRateLimitedRetry = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let submitted = false;
      let watcher = null;
      const callStartedAt = now();
      const phases = {};
      try {
        const { page, warm, selectCached } = await preparePage(env, model, onStatus);
        phases.browserMs = now() - callStartedAt;
        phases.warm = warm;
        phases.bootMs = now() - callStartedAt;
        if (selectCached) phases.selectCached = true;
        phases.selectMs = now() - callStartedAt;
        // Baseline scrape and observer install in parallel: the
        // watcher must be live before submit so the first painted
        // token is timestamped, and neither waits on the other.
        watcher = createReplyWatcher(page);
        const [baselineRaw] = await Promise.all([pageText(page), watcher.install()]);
        phases.observer = watcher.installed;
        const baseline = cleanReply(baselineRaw, prompt, {
          classic: model.flow === "classic", modelLabel: model.label,
        });
        const submitStartedAt = now();
        onStatus?.('submitting');
        submitted = await sendPrompt(page, prompt);
        if (!submitted) throw Object.assign(new Error("prompt not submitted (composer never cleared)"), { preSubmit: true });
        phases.submitMs = now() - submitStartedAt;
        let firstDeltaSeen = false;
        const result = await waitForReply(page, prompt, model, baseline, onDelta ? (d) => { if (!firstDeltaSeen) { firstDeltaSeen = true; onStatus?.('streaming'); } onDelta(d); } : null, {
          submittedAt: submitStartedAt, callStartedAt, watcher,
        });
        phases.replyMs = now() - submitStartedAt;
        phases.firstDeltaMs = result.ttftMs ?? null;
        phases.observerEvents = watcher.events;
        phases.polls = result.polls ?? null;
        if (launchRateLimitedRetry) phases.launchRateLimitedRetry = true;
        phases.totalMs = now() - callStartedAt;
        result.phases = phases;
        watcher.stop(); watcher = null;
        if (!result.ok && !result.capped) { let closed=false; try{closed=currentPage?.isClosed?.();}catch{closed=true;} if (closed) await disposeBrowser(); else { warmUrl=null; warmModelId=null; } }
        if (result.capped) {
          parkUntil = now() + Math.max(0, Number(timing.capParkMs) || 0);
          await disposeBrowser();
        }
        return result;
      } catch (err) {
        lastError = err;
        watcher?.stop(); watcher = null;
        const launchLimited = Number(err?.status || err?.code || 0) === 429
          || /code:\s*429|rate limit exceeded|browser time limit exceeded/i.test(String(err?.message || err));
        if (!submitted && launchLimited && attempt === 0) {
          // Pre-submit launch 429: no guest credit spent. Wait the
          // full pacing window once, announce it, retry once only.
          launchRateLimitedRetry = true;
          onStatus?.('launch-rate-limited');
          currentBrowser = null; currentPage = null; warmUrl = null; warmModelId = null;
          await sleepImpl(Math.max(0, lastLaunchAt + LAUNCH_PACING_MS - now()) || LAUNCH_PACING_MS);
          continue;
        }
        // Reuse a live browser on pre-submit failure; dispose only
        // when the page is actually dead. Cap path disposes above.
        let closed = false; try { closed = currentPage?.isClosed?.(); } catch { closed = true; }
        if (closed || !currentPage) await disposeBrowser(); else { warmUrl = null; warmModelId = null; }
        const preSubmit = !submitted && (err?.preSubmit === true || attempt === 0);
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

  // One capped shape everywhere (pre-queue, in-queue recheck, stream
  // and non-stream): parked, exact retry window, phases when the cap
  // was hit mid-call. Park only; never a fresh-session retry.
  function cappedPayload(body, result = null) {
    return {
      ok: false, capped: true, parked: parkUntil > now(),
      error: result?.error
        ? `${result.error}; parked 15 min (no rotation)`
        : "daily limit reached; parked 15 min (no rotation)",
      retryAfterMs: Math.max(0, parkUntil - now()),
      cappedUntil: parkUntil || null,
      ...(result ? {
        ttftMs: result.ttftMs ?? null,
        elapsedMs: result.elapsedMs ?? null,
        phases: result.phases || null,
      } : {}),
      ...(body?.pinned === true ? { pinned: true } : {}),
    };
  }

  async function cachedLimits(env) {
    if (typeof browserLimits !== "function") return null;
    if (limitsCache && now() - limitsCacheAt < LIMITS_CACHE_MS) return limitsCache;
    try { limitsCache = await browserLimits(env); }
    catch (err) { limitsCache = { error: String(err?.message || err).slice(0, 200) }; }
    limitsCacheAt = now();
    return limitsCache;
  }
  function quotaUsedSeconds(limits) {
    const v = limits?.usedBrowserTimeSeconds ?? limits?.usedBrowserSeconds ?? limits?.browserSecondsUsed ?? limits?.usedSeconds ?? limits?.used;
    const n = Number(v); return Number.isFinite(n) ? n : null;
  }

  async function handlePost(request, env) {
    let body;
    try { body = await request.json(); } catch { body = {}; }
    if (parkUntil > now()) return json(cappedPayload(body));
    if (parkUntil) parkUntil = 0;
    const modelId = resolveModelId(body.model);
    if (!modelId) return json({ ok: false, error: "unsupported model", models: modelList() }, 400);
    const model = modelMeta(modelId);
    const prewarm = body.prewarm === true || body.debug === true || body.debugFill === true;
    const prompt = String(body.prompt || "").slice(0, MAX_PROMPT_CHARS);
    if (!prewarm && !prompt) return json({ ok: false, error: "prompt required" }, 400);
    const wantStream = body.stream === true && !prewarm;
    if (queueDepth >= (timing.queueMax ?? 2)) {
      return json({ ok: false, error: "venice-guest queue full; retry shortly", retryable: true, queueDepth }, 429);
    }
    // Quota preflight (cached limits): at/over daily browser seconds
    // park immediately, no launch, no guest credit spent.
    const limits = await cachedLimits(env);
    const used = quotaUsedSeconds(limits);
    if (used !== null && used >= (timing.dailyBrowserSeconds ?? 600)) {
      parkUntil = now() + Math.max(0, Number(timing.capParkMs) || 0);
      return json({ ...cappedPayload(body), quotaExhausted: true, browserLimits: limits }, 429);
    }

    // Immediate SSE stream: first byte is queued status, heartbeat
    // every HEARTBEAT_MS, phase statuses, then deltas/done. No
    // silent 20s launch-pacing wait ever again.
    let stream = null, writer = null, send = null, heartbeat = null;
    if (wantStream) {
      stream = new TransformStream();
      writer = stream.writable.getWriter();
      const enc = new TextEncoder();
      send = (obj) => writer.write(enc.encode(`data: ${JSON.stringify(obj)}\n\n`)).catch(() => {});
      void send({ status: 'queued', model: modelId, queueDepth });
      heartbeat = setInterval(() => { void send({ status: 'heartbeat', queueDepth }); }, HEARTBEAT_MS);
    }
    const onStatus = send ? (status) => { void send({ status, model: modelId }); } : null;

    queueDepth += 1;
    const job = queue.then(async () => {
      try {
        if (parkUntil > now()) {
          if (send) { await send(cappedPayload(body)); return null; }
          return json(cappedPayload(body));
        }
        if (parkUntil) parkUntil = 0;
        const started = now();
        if (prewarm) {
          try {
            const { page, warm, selectCached } = await preparePage(env, model, onStatus);
            let debug = null;
            if (body.debugFill === true) {
              await page.evaluate(() => { const el=document.querySelector("textarea, [contenteditable], input[type=text]"); if(el){el.focus(); if("value" in el) el.value="";} }).catch(()=>{});
              try { await page.type("textarea, [contenteditable], input[type=text]", "Reply with only the single word PONG."); }
              catch { try { await page.keyboard?.type?.("Reply with only the single word PONG."); } catch { await page.keyboard?.insertText?.("Reply with only the single word PONG.").catch(()=>{}); } }
              await sleepImpl(500);
            }
            if (body.debug === true || body.debugFill === true) {
              debug = await page.evaluate(() => {
                const el = document.querySelector("textarea, [contenteditable], input[type=text]");
                const btns = Array.from(document.querySelectorAll("button, [role=button]")).slice(0, 30).map((b) => ({
                  text: (b.innerText || b.textContent || "").trim().slice(0, 60),
                  label: b.getAttribute?.("aria-label") || b.getAttribute?.("title") || null,
                  type: b.getAttribute?.("type") || null,
                  disabled: !!b.disabled,
                  svg: !!b.querySelector?.("svg"),
                }));
                return {
                  url: location.href, title: document.title,
                  composer: el ? { tag: el.tagName, placeholder: el.getAttribute?.("placeholder") || el.getAttribute?.("aria-label") || null, contentEditable: !!el.isContentEditable, value: ("value" in el ? el.value : el.innerText || "").slice(0,80), focused: document.activeElement === el } : null,
                  bodyHead: (document.body?.innerText || "").split("\n").filter(Boolean).slice(0, 25),
                  buttons: btns,
                };
              }).catch((e) => ({ error: String(e?.message || e) }));
            }
            return json({ ok: true, prewarm: true, model: modelId, warm, selectCached, callCount, elapsedMs: now() - started, ...(debug ? { debug } : {}) });
          } catch (err) {
            const f = failureResponse(err, body);
            return new Response(JSON.stringify(f.payload), { status: f.status, headers: f.headers });
          }
        }
        callCount += 1;
        try {
          const result = await runCall(env, model, prompt, send ? (delta) => { void send({ delta }); } : null, onStatus);
          if (result.capped) {
            if (send) { await send(cappedPayload(body, result)); return null; }
            return json(cappedPayload(body, result));
          }
          if (!result.ok) {
            const payload = { ok: false, error: result.error, retryable: true, model: modelId, ttftMs: result.ttftMs, elapsedMs: result.elapsedMs, phases: result.phases || null, ...(body?.pinned === true ? { pinned: true } : {}) };
            if (send) { await send(payload); return null; }
            return json(payload, 502);
          }
          const payload = { ok: true, done: true, text: result.text, model: modelId, callCount, ttftMs: result.ttftMs, elapsedMs: result.elapsedMs ?? (now() - started), phases: result.phases || null };
          if (send) { await send(payload); return null; }
          return json(payload);
        } catch (err) {
          const f = failureResponse(err, body);
          if (send) { await send(f.payload); return null; }
          return new Response(JSON.stringify(f.payload), { status: f.status, headers: f.headers });
        }
      } catch (err) {
        const f = failureResponse(err, body);
        if (send) { await send(f.payload); return null; }
        return new Response(JSON.stringify(f.payload), { status: f.status, headers: f.headers });
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        if (writer) { try { await writer.close(); } catch { /* gone */ } }
      }
    });
    queue = job.then(() => { queueDepth = Math.max(0, queueDepth - 1); })
      .catch(() => { queueDepth = Math.max(0, queueDepth - 1); });
    if (wantStream) {
      return new Response(stream.readable, {
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
      });
    }
    return await job;
  }

  async function handleFetch(request, env) {
    if (request.method === "GET") {
      // puppeteer.limits() spends no browser time and names the exact
      // launch blocker (daily minutes vs concurrent vs acquisition).
      const wantLimits = new URL(request.url).searchParams.get('limits') === '1';
      const limits = wantLimits ? await cachedLimits(env) : limitsCache;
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
        queueDepth,
        serialized: true,
        streaming: true,
        reliability: {
          serializedQueue: true,
          parkRecheckInQueue: true,
          observerStreaming: true,
          warmReuse: true,
          verifiedSubmit: true,
          verifiedModelSelect: true,
          emptyReplyIsError: true,
          launchPacingMs: LAUNCH_PACING_MS,
          statusEvents: true,
          launchRateLimitRetryOnce: true,
          prewarm: true,
          limitsCacheMs: LIMITS_CACHE_MS,
          heartbeatMs: HEARTBEAT_MS,
          queueMax: timing.queueMax ?? 2,
        },
        speed: {
          observerStreaming: true,
          safetyPollMs: SAFETY_POLL_MS,
          stableDoneMs: STABLE_DONE_MS,
          stableGeneratingMs: POLL_MS * STABLE_POLLS,
          warmWindowMs: KEEP_ALIVE_MS,
          dailyBrowserSeconds: 600,
        },
        warm: { browserAlive: !!currentBrowser, pageAlive: !!currentPage, url: warmUrl, modelId: warmModelId },
        ...(limits ? { browserLimits: limits, browserLimitsAgeMs: Math.max(0, now() - limitsCacheAt) } : {}),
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
      retryAfterMs: Math.max(0, parkUntil - now()),
      callCount,
      queueDepth,
    };
  }

  return { fetch: handleFetch, health };
}
