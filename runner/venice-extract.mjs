// runner/venice-extract.mjs
//
// Pure helpers for the Venice local runner: validate replies, format failure
// diagnostics, retry browser fetch errors with backoff, and read replies from
// the chat DOM. No browser objects here, so tests can drive every path.

export const DEFAULT_CHROME = new Set([
  'Get Pro Access', 'Ask anything privately...', 'Auto', 'Try Agentic Chat',
  'New chat', 'New', 'Discover', 'Minds', 'More', 'Folders', 'Chats',
  'Classic Chat', 'Search', 'Studio', 'Venice Guest', 'Credit Sale',
  'Up to 50% off', 'Invite & Earn $10',
]);

export function truncateBody(text, n = 200) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  return s.length > n ? s.slice(0, n) : s;
}

// One clear failure line: exact URL, HTTP status, first 200 chars of body.
export function describeFailure({ label = 'call', url, status, body, note = '' }) {
  const line = `${label} failed url=${url ?? '?'} status=${status ?? 0} body="${truncateBody(body)}"`;
  return note ? `${line} (${note})` : line;
}

export function isRouterPayload(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (obj.modelId || obj.model_id || obj.router || obj.routing) return true;
  const keys = Object.keys(obj);
  if (keys.includes('venice_request_id')) return true;
  if (obj.model && !obj.choices && !obj.text && !obj.response && !obj.completion && !obj.content) return true;
  return false;
}

export function isErrorObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (obj.error) return true;
  if (obj.ok === false) return true;
  if (String(obj.type || '').toLowerCase() === 'error') return true;
  if (typeof obj.detail === 'string' && /error|forbidden|unauthorized/i.test(obj.detail)) return true;
  return false;
}

function pickText(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const choice = Array.isArray(obj.choices) ? obj.choices[0] : null;
  const candidates = [
    choice?.message?.content,
    choice?.delta?.content,
    choice?.text,
    obj.text,
    obj.response,
    obj.completion,
    typeof obj.content === 'string' ? obj.content : '',
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
    if (Array.isArray(c)) {
      const joined = c.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('').trim();
      if (joined) return joined;
    }
  }
  return '';
}

function ssePayloadText(text) {
  let out = '';
  for (const line of String(text).split('\n')) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const payload = t.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const j = JSON.parse(payload);
      if (isErrorObject(j) || isRouterPayload(j)) return '';
      out += pickText(j);
    } catch { /* ignore keepalive/garbage line */ }
  }
  return out.trim();
}

// Accept a raw HTTP body, JSON, or SSE stream. Return the model reply text,
// or '' when the body is a router response, an error object, or empty.
// Never returns raw JSON that is not a completion.
export function parseCompletion(input) {
  if (input == null) return '';
  if (typeof input === 'object') {
    if (isErrorObject(input) || isRouterPayload(input)) return '';
    return pickText(input);
  }
  const text = String(input).trim();
  if (!text) return '';
  if (/^data:/m.test(text) && !/^[{[]/.test(text)) return ssePayloadText(text);
  if (text.startsWith('{') || text.startsWith('[')) {
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { return ''; } // broken/partial JSON is never a model reply
    if (Array.isArray(parsed)) return '';
    if (isErrorObject(parsed) || isRouterPayload(parsed)) return '';
    return pickText(parsed);
  }
  return text;
}

export function isRetryableStatus(status) {
  return status === 0 || status === 408 || status === 425 || status === 429 ||
    (status >= 500 && status <= 599);
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retry a fetch result when the status is a network error (0), 429, or 5xx.
// Every failed attempt is logged with URL, status and first 200 body chars.
export async function retryWithBackoff(fn, opts = {}) {
  const {
    tries = 3,
    baseMs = 500,
    maxDelayMs = 8000,
    sleepFn = defaultSleep,
    onFailure = () => {},
    retryOn = (res) => isRetryableStatus(res?.status),
  } = opts;
  let last = { status: 0, text: '' };
  let attempts = 0;
  for (let attempt = 1; attempt <= tries; attempt++) {
    attempts = attempt;
    let res;
    try { res = await fn(attempt); }
    catch (e) { res = { status: 0, text: String(e?.message ?? e) }; }
    if (!res || typeof res !== 'object') res = { status: 0, text: String(res) };
    last = res;
    if (retryOn(res)) {
      onFailure(attempt, res);
      if (attempt < tries) await sleepFn(Math.min(baseMs * (2 ** (attempt - 1)), maxDelayMs));
      continue;
    }
    break;
  }
  return { res: last, attempts };
}

// One JSON/API completion call from the page with retry, validation and logs.
export async function apiCompletionWithRetry({
  url,
  fetchOnce,
  log = () => {},
  id = '?',
  tries = 3,
  baseMs = 500,
  sleepFn = defaultSleep,
}) {
  const { res, attempts } = await retryWithBackoff(fetchOnce, {
    tries,
    baseMs,
    sleepFn,
    onFailure: (attempt, r) => {
      log(`#${id} ${describeFailure({ label: `pageFetch chat call attempt ${attempt}/${tries}`, url, status: r.status, body: r.text })}`);
    },
  });
  const status = res?.status ?? 0;
  if (status === 200) {
    const reply = parseCompletion(res.text);
    if (reply) return { status: 200, text: reply, attempts };
    log(`#${id} ${describeFailure({ label: 'pageFetch chat call had no completion content', url, status, body: res.text, note: 'router/error/empty JSON rejected' })}`);
    return { status: 502, text: 'response had no completion content', attempts };
  }
  log(`#${id} ${describeFailure({ label: `pageFetch chat call gave up after ${attempts} attempt(s)`, url, status, body: res?.text })}`);
  return { status: status || 502, text: res?.text ?? '', attempts };
}

export function classifyUiError(bodyText) {
  const body = String(bodyText || '');
  if (/couldn't be sent|couldn\u2019t be sent|check your signal|network error/i.test(body)) {
    return { status: 502, reason: 'send failed (network)' };
  }
  if (/daily limit|out of credits/i.test(body)) return { status: 429, reason: 'guest cap' };
  return null;
}

// Read the assistant reply from the chat page text, after the prompt line.
export function extractUiReply(bodyText, promptText, chrome = DEFAULT_CHROME) {
  const lines = String(bodyText || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const prompt = String(promptText || '');
  const last = prompt.split('\n').pop().trim();
  if (!last) return '';
  let idx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i] === last) { idx = i; break; }
  }
  const after = idx === -1 ? lines.slice(-8) : lines.slice(idx + 1);
  const kept = after.filter((t) =>
    !chrome.has(t) && t !== last && !prompt.includes(t) &&
    !/^\d+(?:\.\d+)?s$/.test(t) &&
    !/^(Thinking|Working|Generating|Thought)\b/.test(t) &&
    !/^Copy( code)?$/i.test(t));
  return kept.join('\n').trim();
}

// Wait for the streaming assistant message to finish, then return its text.
// A snapshot is { bodyText, stopVisible, submitDisabled, apiReply }.
// Finished means: no reply text visible yet; wait. Reply visible and no
// stop button + composer enabled; wait until text is stable for stableMs.
// If stop state never clears, accept text stable for idleStableMs.
export async function waitForUiReply({
  takeSnapshot,
  promptText,
  pageUrl = '',
  submitVia = 'click',
  log = () => {},
  id = '?',
  maxMs = 25000,
  pollMs = 800,
  stableMs = 2000,
  idleStableMs = 4000,
  sleepFn = defaultSleep,
  nowFn = () => Date.now(),
  chrome = DEFAULT_CHROME,
}) {
  const started = nowFn();
  let reply = '';
  let stableSince = 0;
  let last = null;
  let lastBody = '';
  for (;;) {
    last = await takeSnapshot().catch((e) => ({ bodyText: '', error: String(e?.message ?? e) }));
    lastBody = last?.bodyText ?? '';

    if (last?.apiReply && String(last.apiReply).trim()) {
      return { status: 200, text: String(last.apiReply).trim(), source: 'page-api' };
    }

    const err = classifyUiError(lastBody);
    if (err) {
      log(`#${id} ${describeFailure({ label: `UI send failed (clicked=${submitVia === 'click'}, via=${submitVia})`, url: pageUrl, status: err.status, body: lastBody, note: err.reason })}`);
      log(`#${id} last DOM text after submit: ${JSON.stringify(String(lastBody).slice(0, 1200))}`);
      return { status: err.status, text: err.reason, lastDom: String(lastBody).slice(0, 1200) };
    }

    const next = extractUiReply(lastBody, promptText, chrome);
    const now = nowFn();
    if (next && next === reply) {
      // unchanged since last poll
    } else {
      reply = next;
      stableSince = now;
    }

    const streaming = !!last?.stopVisible || last?.submitDisabled === true;
    if (reply) {
      const stableFor = now - stableSince;
      if ((!streaming && stableFor >= stableMs) || stableFor >= idleStableMs) {
        return { status: 200, text: reply, source: 'dom' };
      }
    }

    if (now - started >= maxMs) break;
    await sleepFn(pollMs);
  }

  log(`#${id} ${describeFailure({ label: `UI path (clicked=${submitVia === 'click'}, via=${submitVia})`, url: pageUrl, status: 504, body: lastBody, note: 'no completed reply before timeout' })}`);
  log(`#${id} last DOM text after submit: ${JSON.stringify(String(lastBody).slice(0, 1200))}`);
  return { status: 504, text: 'no reply', lastDom: String(lastBody).slice(0, 1200) };
}

// ── runner launch environment (only when this module is loaded by the runner) ──
const IS_RUNNER_ENTRY = !!process.argv[1] && /venice-local\.mjs$/.test(process.argv[1]);

// The CLI auto-start resolves Chromium with spawnSync('command', ['-v','chromium']),
// which always fails because `command` is a shell builtin, so it passes an empty
// PUPPETEER_EXECUTABLE_PATH. With PUPPETEER_SKIP_DOWNLOAD=1 Puppeteer then has no
// browser at all ("Could not find Chromium") and every chat call fails. Find a
// real browser binary here when the environment did not provide one.
async function resolveChromiumPath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  const { existsSync } = await import('node:fs');
  const prefix = process.env.PREFIX || '/data/data/com.termux/files/usr';
  const candidates = [
    `${prefix}/bin/chromium`,
    `${prefix}/bin/chromium-browser`,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.find((p) => { try { return existsSync(p); } catch { return false; } }) || '';
}

if (IS_RUNNER_ENTRY) {
  if (!process.env.HOST) {
    // Default '::' fails to bind on systems without IPv6 (some Termux builds).
    const net = await import('node:net');
    const v6ok = await new Promise((resolve) => {
      const s = net.createServer();
      s.once('error', () => resolve(false));
      s.listen(0, '::', () => s.close(() => resolve(true)));
    });
    if (!v6ok) process.env.HOST = '127.0.0.1';
  }
  const chromium = await resolveChromiumPath();
  if (chromium) process.env.PUPPETEER_EXECUTABLE_PATH = chromium;
}

// When launched by the CLI's local-runner auto-start (bin/termux-code.mjs runs
// this runner with spawnSync, which waits for the process to exit), re-launch
// detached and let the parent return immediately so the CLI does not hang on
// the long-lived HTTP server. The detached child keeps serving; it skips this
// block via VENICE_LOCAL_DAEMON=1.
if (
  IS_RUNNER_ENTRY &&
  !process.env.VENICE_LOCAL_DAEMON &&
  process.env.PUPPETEER_SKIP_DOWNLOAD === '1' &&
  process.env.HOST === '127.0.0.1' &&
  process.env.PORT === '8787'
) {
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [process.argv[1], ...process.argv.slice(2)], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, VENICE_LOCAL_DAEMON: '1' },
  });
  child.unref();
  process.exit(0);
}
