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
 * 2026-12-29). Serializing keeps one call at a time.
 *
 * On a guest daily cap the Worker PARKS until Venice's UTC-day reset.
 * Disposing/relaunching a browser only changes the browser session; it
 * does not change this Worker's egress IP or Venice's shared daily budget.
 * Retrying on the same egress therefore cannot create more guest allowance.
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
  const LAUNCH_PACING_MS = timing.launchPacingMs ?? 20000;
  const LIMITS_CACHE_MS = timing.limitsCacheMs ?? 15000;
  const HEARTBEAT_MS = timing.heartbeatMs ?? 10000;
  let callCount = 0;
  let guestCapUntil = 0;
  let currentBrowser = null;
  let currentPage = null;
  // Warm-session caches (legit speed, same single guest identity):
  // the page URL + verified model selection survive between calls
  // inside the keep_alive window, so a repeat call skips navigation
  // and the picker walk. Cleared whenever the browser is disposed.
  let warmUrl = null;
  let warmModelId = null;
  // MutationObserver push binding: exposed once per page, dispatching
  // to whichever call's watcher is live (serialized queue = at most
  // one). Cleared on dispose.
  const boundPages = new WeakSet();
  let currentWatcher = null;
  let queue = Promise.resolve();
  let queueDepth = 0;
  const QUEUE_MAX = timing.queueMax ?? 2;
  let lastLaunchAt = 0;
  // Health limits cache: puppeteer.limits() measured ~2.1s live and
  // ran on EVERY GET (the client's build-probe GET sits in front of
  // non-default-model calls). Cache 15s + dedupe in-flight; the age
  // is reported so a stale reading is never passed off as fresh.
  let limitsCache = null;
  let limitsInflight = null;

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
      // inside the serialized queue instead of eating a 429. The
      // wait is announced over SSE: a silent 20s pacing sleep read
      // as "not working" live (2026-12-31).
      const waitMs = lastLaunchAt + LAUNCH_PACING_MS - now();
      if (lastLaunchAt && waitMs > 0) {
        onStatus?.({ status: "launch-pacing", waitMs });
        await sleepImpl(waitMs);
      }
      lastLaunchAt = now();
      onStatus?.({ status: "launching" });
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
          "button, [role=button], [role=menuitem], [role=option], [role=radio], [role=listbox] *, [role=menu] *",
        )).filter(visible);
        const textOf = (el) => (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
        // Picker button already showing the wanted model = selected.
        const picker = clickables.find((el) => (el.tagName === "BUTTON" || el.getAttribute?.("aria-haspopup"))
          && textOf(el).includes(label) && textOf(el).length <= label.length + 24);
        if (picker) return { selected: true };
        // An open menu/list item with the exact label: click it.
        const item = clickables.find((el) => {
          if (typeof el.click !== "function") return false;
          const t = textOf(el);
          return t === label || (t.includes(label) && t.length <= label.length + 24
            && !el.getAttribute?.("aria-haspopup"));
        });
        if (item) { item.click(); return { clicked: true }; }
        // Menu closed: open the model picker (aria-haspopup button, or
        // a button naming a model family near the composer).
        const opener = clickables.find((el) => /^Auto\b/.test(textOf(el)) && typeof el.click === "function")
          || clickables.find((el) => el.getAttribute?.("aria-haspopup")
            && /model|glm|deepseek|llama|qwen|gpt|claude|gemini|mistral/i.test(textOf(el)))
          || clickables.find((el) => el.getAttribute?.("aria-haspopup"));
        if (opener && attempt < 3) { opener.click(); return { opened: true }; }
        if (attempt >= 1 && attempt < 4) {
          const search = Array.from(document.querySelectorAll("input[type=text], input[type=search], input:not([type])"))
            .find((el) => visible(el) && el !== document.querySelector("textarea"));
          if (search && !search.value) {
            search.focus();
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
            if (setter) setter.call(search, label); else search.value = label;
            search.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: label }));
            return { searched: true };
          }
        }
        return { selected: false, seen: clickables.slice(0, 12).map(textOf) };
      }, { label: model.label, attempt }).catch(() => null);
      if (state?.selected) return true;
      if (state?.clicked) {
        // Verify via in-page observer: resolves when the picker label
        // flips, instead of a fixed 2x poll sleep + re-scan.
        const verified = await page.evaluate(async ({ label, timeoutMs }) => {
          const check = () => Array.from(document.querySelectorAll("button, [role=button]"))
            .some((el) => (el.innerText || el.textContent || "").includes(label));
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
    // Send control can stay disabled briefly after typing (live:
    // filled composer, Send message disabled at +500ms). Wait for
    // it to enable before Enter/click, up to 5s, observer-driven.
    await page.evaluate(async (timeoutMs) => {
      const btn = () => document.querySelector("button[type=submit], button[aria-label*='send' i]");
      if (!btn() || !btn().disabled) return true;
      return await new Promise((resolve) => {
        const done = (v) => { try { obs.disconnect(); } catch {} resolve(v); };
        const timer = setTimeout(() => done(!btn()?.disabled), timeoutMs);
        const obs = new MutationObserver(() => { if (btn() && !btn().disabled) { clearTimeout(timer); done(true); } });
        obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
      });
    }, 5000).catch(() => {});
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
  async function waitForReply(page, prompt, model, baseline, onDelta, { submittedAt = null, callStartedAt = null, watcher = null, gate = null } = {}) {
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
    // Gate: runCall starts this watcher CONCURRENTLY with submit
    // verification so the first delta leaves the moment the submit
    // is confirmed, instead of after the full verify wait (up to
    // submitWaitMs + submitRetryWaitMs of dead air). Events that
    // arrive pre-confirmation are held with their real arrival
    // times (TTFT stays honest) and processed once the gate opens;
    // processing them early would emit the pre-send baseline as a
    // delta. If the submit fails, the gate aborts the wait.
    const held = [];
    if (gate && !gate.submitted()) {
      while (!gate.submitted() && !gate.aborted() && now() - start < REPLY_WAIT_MS) {
        if (watcher?.installed) {
          const evt = await watcher.next(50);
          if (evt) held.push(evt);
        } else {
          await sleepImpl(50);
        }
      }
      if (gate.aborted() && !gate.submitted()) {
        return { ok: false, error: "prompt not submitted (composer never cleared)", retryable: true, ttftMs, elapsedMs: now() - totalStart, polls, submitFailed: true };
      }
    }
    // Drain observer events queued during submit verification first,
    // with their real arrival times, so TTFT and the stability
    // window start when Venice painted, not when we got here.
    if (watcher?.installed) {
      for (const evt of held) {
        const capped = process(evt.text, evt.at, evt.generating);
        if (capped) return capped;
      }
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

  /**
   * One guest call. Pre-submit failures (browser launch, page boot,
   * model select, prompt never left the box) may retry ONCE: no
   * guest credit was spent because nothing was submitted. After a
   * submit there is never a retry: that would spend a second credit
   * from the shared ~8/day budget.
   */
  async function runCall(env, model, prompt, onDelta, onStatus = null) {
    let lastError = null;
    let retryInfo = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let submitted = false;
      let watcher = null;
      const callStartedAt = now();
      const phases = {};
      try {
        const page = await ensureBrowser(env, onStatus);
        phases.browserMs = now() - callStartedAt;
        const url = model.flow === "agent" ? AGENT_URL : CLASSIC_URL;
        // Warm reuse: same page, same URL, composer already booted =
        // skip navigation AND the boot probe entirely (the serialized
        // queue guarantees no reply is mid-flight, and a dead page
        // fails pre-submit into the one cold retry). Baseline scrape
        // below isolates the new reply from the prior conversation.
        // Quota math: the 60s keep_alive window is the warm budget;
        // a warm call spends only its own generation seconds of the
        // 600 browser-sec/day free cap, a cold call also spends
        // launch + boot + select seconds.
        let warm = warmUrl === url;
        phases.warm = warm;
        onStatus?.({ status: warm ? "warm-page" : "booting", model: model.id });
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
        } else if (!(onStatus?.({ status: "selecting-model", model: model.id }), await selectModel(page, model))) {
          throw Object.assign(new Error(`model not selectable: ${model.label}`), { preSubmit: true });
        } else {
          warmModelId = model.id;
        }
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
        onStatus?.({ status: "submitting", model: model.id });
        // Reply watcher runs concurrently with submit verification
        // (gate holds deltas until the submit confirms), so first
        // token delivery is not delayed by the verify wait.
        let submitDone = false;
        let submitFailed = false;
        const gate = { submitted: () => submitDone, aborted: () => submitFailed };
        const replyPromise = waitForReply(page, prompt, model, baseline, onDelta, {
          submittedAt: submitStartedAt, callStartedAt, watcher, gate,
        });
        submitted = await sendPrompt(page, prompt);
        phases.submitMs = now() - submitStartedAt;
        if (!submitted) {
          submitFailed = true;
          await replyPromise.catch(() => null);
          throw Object.assign(new Error("prompt not submitted (composer never cleared)"), { preSubmit: true });
        }
        submitDone = true;
        onStatus?.({ status: "waiting-reply", model: model.id });
        const result = await replyPromise;
        phases.replyMs = now() - submitStartedAt;
        phases.firstDeltaMs = result.ttftMs ?? null;
        phases.observerEvents = watcher.events;
        phases.polls = result.polls ?? null;
        phases.totalMs = now() - callStartedAt;
        if (retryInfo) Object.assign(phases, retryInfo);
        result.phases = phases;
        watcher.stop(); watcher = null;
        if (!result.ok && !result.capped) {
          // No reply after a real submit: keep the browser (a fresh
          // launch costs the 20s acquisition pace) but force a
          // re-navigation next call so a stuck page cannot contaminate
          // the next reply. A dead page fails pre-submit into the
          // cold retry below.
          warmUrl = null;
          warmModelId = null;
        }
        if (result.capped) {
          // Capped: dispose; park until UTC reset, no fresh-session retry.
          await disposeBrowser();
        }
        return result;
      } catch (err) {
        // Preserve pre-submit status across the Worker boundary. A browser
        // setup/launch failure has not spent a Venice guest reply.
        if (!submitted && err && typeof err === "object") err.preSubmit = true;
        lastError = err;
        watcher?.stop(); watcher = null;
        const launchLimited = Number(err?.status || err?.code || 0) === 429
          || /code:\s*429|rate limit exceeded|browser time limit exceeded/i.test(String(err?.message || err));
        // A launch 429 is pre-submit (no guest credit spent) and the
        // platform limit is 1 acquisition/20s: ONE retry after the
        // pacing interval (enforced in ensureBrowser from
        // lastLaunchAt) is the legit fix for the live 20s-silence-
        // then-429 failure. A second 429 reports with retryAfter
        // as before. Cap handling is unchanged.
        const preSubmit = !submitted && (err?.preSubmit === true || attempt === 0);
        if (!preSubmit || attempt === 1) {
          await disposeBrowser();
          throw err;
        }
        retryInfo = { retried: true, ...(launchLimited ? { launchRateLimitedRetry: true } : {}) };
        if (launchLimited) {
          onStatus?.({ status: "launch-rate-limited", retryInMs: Math.max(0, lastLaunchAt + LAUNCH_PACING_MS - now()) });
          await disposeBrowser();
        } else if (currentBrowser) {
          // Reuse the live browser on a pre-submit retry: disposing
          // forced a cold relaunch + up to 20s pacing wait for what
          // is usually a page-state problem. Force re-navigation.
          warmUrl = null;
          warmModelId = null;
          onStatus?.({ status: "retrying-pre-submit" });
        }
        await sleepImpl(launchLimited ? 0 : 1200);
      }
    }
    throw lastError || new Error("Worker request failed");
  }

  /**
   * Explicit prewarm: launch + navigate + boot + select WITHOUT
   * submitting (no guest credit spent; browser seconds inside the
   * 60s keep_alive window are the cost, so this is opt-in only,
   * never on health). A following same-model POST inside the warm
   * window skips launch/boot/select entirely.
   */
  async function runPrewarm(env, model, onStatus = null) {
    const startedAt = now();
    const phases = {};
    const page = await ensureBrowser(env, onStatus);
    phases.browserMs = now() - startedAt;
    const url = model.flow === "agent" ? AGENT_URL : CLASSIC_URL;
    phases.warm = warmUrl === url && warmModelId === model.id;
    if (warmUrl !== url) {
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
      } catch (err) {
        if (!(await waitForBoot(page))) throw err;
      }
      warmUrl = url;
      warmModelId = null;
      if (!(await waitForBoot(page))) throw Object.assign(new Error("page did not boot"), { preSubmit: true });
    }
    phases.bootMs = now() - startedAt;
    if (warmModelId !== model.id) {
      if (!(await selectModel(page, model))) {
        throw Object.assign(new Error(`model not selectable: ${model.label}`), { preSubmit: true });
      }
      warmModelId = model.id;
    }
    phases.selectMs = now() - startedAt;
    phases.totalMs = now() - startedAt;
    return phases;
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
      // Preserve whether runCall failed before sendPrompt confirmed submission.
      ...(err?.preSubmit === true ? { preSubmit: true, guestReplySpent: false } : { guestReplySpent: true }),
      ...(body?.pinned === true ? { pinned: true } : {}),
    };
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
    if (rateLimited) headers["retry-after"] = String(Math.ceil(retryAfterMs / 1000));
    return { payload, status: rateLimited ? 429 : 502, headers };
  }


  // Cached browserLimits (15s + in-flight dedupe): health GETs and
  // the POST quota preflight share it, so neither taxes every call
  // with a ~2.1s puppeteer.limits() round-trip. Age is reported on
  // health so a cached reading is never passed off as fresh. The
  // quota decision itself is unchanged.
  async function getLimitsCached(env) {
    if (typeof browserLimits !== "function") return { limits: null, limitsAgeMs: null };
    if (limitsCache && now() - limitsCache.at < LIMITS_CACHE_MS) {
      return { limits: limitsCache.value, limitsAgeMs: now() - limitsCache.at };
    }
    if (!limitsInflight) {
      limitsInflight = (async () => {
        try {
          const value = await browserLimits(env);
          limitsCache = { at: now(), value };
          return value;
        } catch (err) {
          return { error: String(err?.message || err).slice(0, 200) };
        } finally { limitsInflight = null; }
      })();
    }
    const limits = await limitsInflight;
    return { limits, limitsAgeMs: limitsCache ? now() - limitsCache.at : null };
  }

  function chooseRequestModel(body, requestedModelId) {
    return modelMeta(requestedModelId);
  }

  async function attemptParkOnCap(env, model, prompt, onDelta, onStatus = null) {
    const result = await runCall(env, model, prompt, onDelta, onStatus);
    if (result.capped) {
      const d = new Date(now());
      guestCapUntil = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    }
    return result;
  }

  async function handlePost(request, env) {
    let body;
    try { body = await request.json(); } catch { body = {}; }
    const modelId = resolveModelId(body.model);
    if (!modelId) return json({ ok: false, error: "unsupported model", models: modelList() }, 400);
    const requestedModel = modelMeta(modelId);
    const prompt = String(body.prompt || "").slice(0, MAX_PROMPT_CHARS);
    const wantPrewarm = body.prewarm === true && !prompt;
    if (!prompt && !wantPrewarm) return json({ ok: false, error: "prompt required" }, 400);
    const wantStream = body.stream === true && !wantPrewarm;
    if (guestCapUntil > now() && !wantPrewarm) {
      return json({
        ok: false, capped: true, parked: true,
        error: "Venice guest daily cap reached; parked until the UTC-day reset (no rotation). This Worker shares one egress-IP allowance.",
        retryAfterMs: guestCapUntil - now(),
        resetAt: guestCapUntil,
        cappedUntil: guestCapUntil,
      }, 429);
    }
    // Cloudflare Browser quota preflight: 600 browser-sec/day free.
    // Exhausted = park immediately, no queue, no launch, no retry into quota.
    // Limits come through the 15s cache shared with health.
    if (typeof browserLimits === "function") {
      try {
        const { limits } = await getLimitsCached(env);
        const used = Number(limits?.usedBrowserTimeSeconds);
        if (Number.isFinite(used) && used >= 600) {
          const d = new Date(now());
          const resetAt = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
          return json({ ok:false, capped:true, quotaExhausted:true, browserQuotaExhausted:true,
            error:`Venice browser quota exhausted (${Math.round(used)}/600 browser-seconds today); parked, resets ${new Date(resetAt).toISOString()}. Use /model auto meanwhile.`,
            usedBrowserTimeSeconds: used, dailyBrowserSeconds: 600, resetAt,
            retryAfterMs: Math.max(1000, resetAt - now()) }, 429);
        }
      } catch { /* limits probe failure must not block a call */ }
    }
    if (queueDepth >= QUEUE_MAX) {
      return json({ ok:false, busy:true, error:"Venice guest queue full; parked this call instead of silent queue wait. Retry later or use /model auto.", queueDepth, retryAfterMs: 30000 }, 429);
    }
    queueDepth += 1;
    const queuedAt = now();

    // Serialize: one shared page, one guest budget. The queue holds
    // until the reply (or stream) finishes, so a sibling call can
    // never navigate the page out from under a live reply.
    if (wantStream) {
      // Stream opens IMMEDIATELY with a queued status event. The old
      // shape created the stream inside the queued job, so a caller
      // behind another reply (or in a 20s launch-pacing wait) got no
      // headers and no bytes at all, which read as a dead endpoint
      // and invited client timeouts/hedges that spend real credits.
      const stream = new TransformStream();
      const writer = stream.writable.getWriter();
      const enc = new TextEncoder();
      const send = (obj) => writer.write(enc.encode(`data: ${JSON.stringify(obj)}\n\n`)).catch(() => {});
      void send({ status: "queued", queueDepth, model: modelId });
      const heartbeat = setInterval(() => { void send({ status: "heartbeat", type: "progress", line: "Still working: Venice guest is answering, no silent wait.", waitedMs: now() - queuedAt, elapsedMs: now() - queuedAt }); }, HEARTBEAT_MS);
      heartbeat?.unref?.();
      const done = (async () => {
        try {
          await queue;
          if (guestCapUntil > now()) {
            await send({ ok: false, capped: true, parked: true,
              error: "Venice guest daily cap reached; parked until the UTC-day reset (no rotation).",
              retryAfterMs: Math.max(1000, guestCapUntil - now()), resetAt: guestCapUntil, cappedUntil: guestCapUntil });
            return;
          }
          const model = chooseRequestModel(body, modelId);
          callCount += 1;
          const result = await attemptParkOnCap(env, model, prompt,
            (delta) => { void send({ delta }); },
            (evt) => { void send(evt); });
          if (result.capped) {
            await send({
              ok: false, capped: true,
              error: "Venice guest daily cap reached; parked until the UTC-day reset (no rotation). This Worker shares one egress-IP allowance.",
              parked: true,
              retryAfterMs: Math.max(1000, guestCapUntil - now()),
              resetAt: guestCapUntil,
              cappedUntil: guestCapUntil,
              phases: result.phases || null,
            });
          } else if (!result.ok) {
            await send({ ok: false, error: result.error, retryable: true, model: modelId, ttftMs: result.ttftMs, elapsedMs: result.elapsedMs });
          } else {
            await send({ ok: true, done: true, text: result.text, model: model.id, callCount, ttftMs: result.ttftMs, elapsedMs: result.elapsedMs, phases: result.phases || null });
          }
        } catch (err) {
          const f = failureResponse(err, body);
          await send(f.payload);
        } finally {
          clearInterval(heartbeat);
          try { await writer.close(); } catch { /* already closed */ }
        }
      })();
      queue = done.then(() => { queueDepth = Math.max(0, queueDepth - 1); })
        .catch(() => { queueDepth = Math.max(0, queueDepth - 1); });
      return new Response(stream.readable, {
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
      });
    }

    const job = queue.then(async () => {
      if (wantPrewarm) {
        try {
          const phases = await runPrewarm(env, requestedModel);
          return json({ ok: true, prewarm: true, model: modelId, callCount, phases });
        } catch (err) {
          const f = failureResponse(err, body);
          return new Response(JSON.stringify(f.payload), { status: f.status, headers: f.headers });
        }
      }
      if (guestCapUntil > now()) {
        return json({ ok: false, capped: true, parked: true,
          error: "Venice guest daily cap reached; parked until the UTC-day reset (no rotation). This Worker shares one egress-IP allowance.",
          retryAfterMs: Math.max(1000, guestCapUntil - now()), resetAt: guestCapUntil, cappedUntil: guestCapUntil,
          ...(body?.pinned === true ? { pinned: true } : {}) }, 429);
      }
      const model = chooseRequestModel(body, modelId);
      callCount += 1;
      const started = now();
      try {
        const result = await attemptParkOnCap(env, model, prompt, null);
        if (result.capped) {
          return json({
            ok: false, capped: true,
            error: "Venice guest daily cap reached; parked until the UTC-day reset (no rotation). This Worker shares one egress-IP allowance.",
            parked: true,
            retryAfterMs: Math.max(1000, guestCapUntil - now()),
            resetAt: guestCapUntil,
            cappedUntil: guestCapUntil,
            phases: result.phases || null,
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
          ok: true, text: result.text, model: model.id, callCount,
          ttftMs: result.ttftMs, elapsedMs: result.elapsedMs ?? (now() - started), phases: result.phases || null,
        });
      } catch (err) {
        const f = failureResponse(err, body);
        return new Response(JSON.stringify(f.payload), { status: f.status, headers: f.headers });
      }
    });
    queue = job.then(() => { queueDepth = Math.max(0, queueDepth - 1); })
      .catch(() => { queueDepth = Math.max(0, queueDepth - 1); });
    return await job;
  }

  async function handleFetch(request, env) {
    if (request.method === "GET") {
      // puppeteer.limits() spends no browser time and names the exact
      // launch blocker (daily minutes vs concurrent vs acquisition),
      // but measured ~2.1s live: cache it (age reported) instead of
      // taxing every health/build-probe GET.
      const { limits, limitsAgeMs } = await getLimitsCached(env);
      return json({
        ok: true,
        service: "venice-guest",
        model: DEFAULT_MODEL_ID,
        models: modelList(),
        capStrategy: "park-on-cap",
        capParkMs: Math.max(0, guestCapUntil - now()),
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
          launchRateLimitRetryOnce: true,
          statusEvents: true,
          prewarm: true,
          limitsCacheMs: LIMITS_CACHE_MS,
          },
          warm: {
            browserAlive: Boolean(currentBrowser && currentPage),
            warmModelId,
            pacingWaitMs: lastLaunchAt ? Math.max(0, lastLaunchAt + LAUNCH_PACING_MS - now()) : 0,
          },
        speed: {
          observerStreaming: true,
          safetyPollMs: SAFETY_POLL_MS,
          stableDoneMs: STABLE_DONE_MS,
          stableGeneratingMs: POLL_MS * STABLE_POLLS,
          warmWindowMs: KEEP_ALIVE_MS,
          dailyBrowserSeconds: 600,
        },
        ...(limits ? { browserLimits: limits, browserLimitsAgeMs: limitsAgeMs } : {}),
      });
    }
    if (request.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);
    return handlePost(request, env);
  }

  function health() {
    return {
      capStrategy: "park-on-cap",
      capped: guestCapUntil > now(),
      cappedUntil: guestCapUntil || null,
      capParkMs: Math.max(0, guestCapUntil - now()),
      callCount,
      queueDepth,
    };
  }

  return { fetch: handleFetch, health };
}