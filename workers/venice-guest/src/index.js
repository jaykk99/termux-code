import puppeteer from "@cloudflare/puppeteer";

// Venice guest: Venice's public guest chat as a server-side endpoint.
//
// The agent at venice.ai/chat/agent/IsRbU9G serves DeepSeek V4.1 Flash
// Uncensored to guests with no account. There is no keyless server-side
// route to it: Clerk's anonymous sign-up is Turnstile-gated (a bare POST
// to /v1/client/sign_ups gets 403 action_blocked), and the inference leg
// over plain HTTP gets Cloudflare's bot page (403). A real browser is the
// only thing that gets through, so this Worker mints the guest in
// Cloudflare Browser Rendering and chats on the page.
//
// Limits, verified live 2026-12-09:
//   - The guest budget is about 8 text prompts/day on the Worker's egress
//     IP. When it is spent the page shows "Daily limit reached" and this
//     endpoint answers { ok: false, capped: true } so the caller can fail
//     over instead of burning a turn. There is no identity rotation here:
//     one egress IP, one budget, and a cap is a cap.
//   - Browser launches are rate-limited (429 if too frequent); space calls
//     at least a minute apart.
//   - One call takes roughly a minute (page boot + reply). This is a
//     last-resort uncensored route, not a fast path.
//   - No Clerk session is needed: inference runs on the attestation plus
//     the __client cookie the page mints itself.
//
// Access gate: set the VENICE_GUEST_ACCESS_CODE secret on the Worker and the
// caller must send Authorization: Bearer <code>. With no secret set the
// endpoint is open (dev mode). The CLI sends VENICE_GUEST_ACCESS_CODE when set.

const AGENT_URL = "https://venice.ai/chat/agent/IsRbU9G";
const MODEL_ID = "deepseek-v4-1-flash-uncensored";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_PROMPT_CHARS = 12000;
const BOOT_WAIT_MS = 25000;
const REPLY_WAIT_MS = 120000;
const POLL_MS = 2000;
// Reply is done when the extracted text stops changing for this many
// consecutive polls. Breaking on the first page growth (the old rule)
// fired on the user prompt landing in the chat, before any reply, and
// returned empty/partial text after the credit was spent.
const STABLE_POLLS = 3;

const CHROME_LINES = new Set([
  "Get Pro Access", "Ask anything privately...", "Sub-agent",
  "Use Classic Chat", "Credit Sale", "Up to 50% off", "Invite & Earn $10",
  "Venice Guest", "Search", "Agentic Chat", "Studio", "New", "Discover",
  "Minds", "More", "Folders", "Chats",
]);

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const CAP_RE =
  /daily limit reached|daily (?:guest )?(?:limit|allowance)|out of credits|credits? (?:are )?(?:exhausted|spent|used up)|(?:used|spent) all (?:your |the )?(?:guest )?credits|no credits? (?:remaining|left)|insufficient credits/i;

function cappedResult() {
  return { ok: false, capped: true, error: "Daily limit reached: the Venice guest budget on this egress IP is spent. Come back tomorrow or use another backend." };
}

function cleanReply(bodyText, prompt) {
  // Preserve the reply's own lines exactly (indentation is code, and a
  // <tool_call> write_file body trimmed line-by-line is broken Python).
  // Only page chrome and the prompt itself are dropped.
  const lines = String(bodyText || "").split("\n");
  const promptLines = new Set(
    String(prompt).split("\n").map((l) => l.trim()).filter((l) => l.length >= 20),
  );
  const lastPromptLine = String(prompt).split("\n").map((l) => l.trim()).filter(Boolean).pop();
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
    if (start === -1 && promptLines.has(trimmed)) continue; // anchor missed: at least drop the prompt itself
    if (/^Worked for .*· \d+ steps?$/.test(trimmed)) continue;
    if (/^Worked for < 1s/.test(trimmed)) continue;
    if (/^(?:Thinking|Working|Generating)[.…]*$/.test(trimmed)) continue;
    kept.push(line.replace(/\s+$/, ""));
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function chat(prompt, env) {
  let browser;
  try {
    browser = await puppeteer.launch(env.BROWSER);
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.setUserAgent(UA);
    await page.goto(AGENT_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await new Promise((r) => setTimeout(r, BOOT_WAIT_MS));

    let text = await page.evaluate(() => document.body.innerText || "");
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

    // Wait for a finished reply, not the first page change: sending
    // grows the page instantly (the prompt itself), then the reply
    // streams. Poll the extracted reply until it is non-empty and
    // unchanged for STABLE_POLLS polls. The cap is checked on every
    // poll too — the prompt that spends the last credit shows the cap
    // notice instead of a reply, and that must not come back as text.
    let reply = "";
    let stable = 0;
    const started = Date.now();
    while (Date.now() - started < REPLY_WAIT_MS) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const after = await page.evaluate(() => document.body.innerText || "");
      const candidate = cleanReply(after, prompt);
      if (CAP_RE.test(candidate) && candidate.length <= 600) return cappedResult();
      if (candidate && candidate === reply) {
        stable += 1;
        if (stable >= STABLE_POLLS) break;
      } else {
        reply = candidate;
        stable = 0;
      }
    }
    if (!reply) return { ok: false, error: "Venice returned no reply text" };
    if (reply.startsWith("An unexpected error occurred")) {
      return { ok: false, error: "Venice returned an unexpected error; retry or use another backend" };
    }
    return { ok: true, text: reply, model: MODEL_ID };
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    if (/429|Rate limit/i.test(msg)) {
      return { ok: false, error: "Browser Rendering rate limit (too many launches); retry in a minute", rateLimited: true };
    }
    return { ok: false, error: msg.slice(0, 300) };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "GET") {
      return json({ ok: true, service: "venice-guest", model: MODEL_ID });
    }
    if (request.method !== "POST") {
      return json({ ok: false, error: "POST a JSON body { prompt } (or GET for health)" }, 405);
    }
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
      return json({ ok: false, error: "body must be JSON { prompt }" }, 400);
    }
    const prompt = String(body?.prompt ?? "").trim();
    if (!prompt) return json({ ok: false, error: "prompt is required" }, 400);
    if (prompt.length > MAX_PROMPT_CHARS) {
      return json({ ok: false, error: `prompt is too long (${prompt.length} chars, max ${MAX_PROMPT_CHARS})` }, 400);
    }
    return json(await chat(prompt, env));
  },
};
