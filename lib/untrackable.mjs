/**
 * Untrackable mode: nothing identifying leaves the phone directly.
 *
 * Two layers:
 *  - Always on, costs nothing: identifying headers (User-Agent /
 *    Client-Agent naming this app) are genericized on every outbound
 *    route, Referer and forwarding headers (X-Forwarded-For and kin)
 *    are dropped, and known tracking query params are stripped from
 *    outbound URLs. No telemetry exists in this codebase (audited
 *    2026-12-17: no analytics/beacon code at all); the once-a-day
 *    update check is the only background call, it routes through the
 *    proxy, and it is disabled outright in untrackable mode.
 *  - Untrackable mode proper (/untrackable on, config `untrackable`,
 *    TERMUX_CODE_UNTRACKABLE, --untrackable): every covered route
 *    goes through the configured proxy/Tor fail-closed (never a
 *    direct fallback), DNS resolves through socks5h, cookies are
 *    dropped, shell subprocesses get proxy env, app-injected prompt
 *    identifiers (absolute home/workspace paths, hostname, username,
 *    Termux/Android identity lines) are scrubbed, and outbound
 *    headers present one generic random device identity, generated
 *    per session and held steady for the whole session.
 *
 * Identity boundary: the random device identity is for privacy. It
 * is never re-rolled mid-session to evade a provider block, quota or
 * cap; a blocked route fails/walks providers exactly as before.
 *
 * Honest limits live in UNTRACKABLE_LIMITS and are shown in status,
 * doctor and help. Prompt text still reaches the model provider
 * through the tunnel, that is how the models work; what never leaves
 * directly is the phone's IP, device and identity. Without a
 * user-supplied proxy or Tor the network identity is not hidden and
 * the status line says so plainly instead of faking it.
 */

import os from 'node:os';
import { randomInt } from 'node:crypto';

/** Generic browser-shaped UA: names no app, no owner, no repo. */
export const GENERIC_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/**
 * Horde wants a Client-Agent in `name:version` shape. A generic value
 * keeps the API happy without naming this app or its owner.
 */
export const GENERIC_CLIENT_AGENT = 'client:1.0';

const IDENTIFYING = /termux[-_ ]?code|jaykk99|com\.termux/i;

/** Query params that exist only to track clicks across sites. */
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'mc_cid',
  'mc_eid', 'igshid', 'yclid', '_hsenc', '_hsmi', 'vero_id', 'oly_anon_id',
  'oly_enc_id', '__s', 'rb_clickid', 's_cid', 'ref_src', 'ref_url',
]);

/** Strip known tracking params from an outbound URL. Others untouched. */
export function stripTrackingParams(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch {
    return rawUrl;
  }
  let changed = false;
  for (const key of [...u.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_') || TRACKING_PARAMS.has(key.toLowerCase())) {
      u.searchParams.delete(key);
      changed = true;
    }
  }
  return changed ? u.href : rawUrl;
}

/* ---------- random device identity (per session, held steady) ---------- */

/**
 * Plausible generic devices. UA and client hints always agree; no
 * Termux, no Android model fingerprint, nothing naming the owner.
 * Firefox/Safari send no client hints, so none are invented for them.
 */
const DEVICE_POOL = [
  { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    hints: { 'sec-ch-ua': '"Chromium";v="126", "Google Chrome";v="126", "Not-A.Brand";v="99"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Windows"' } },
  { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    hints: { 'sec-ch-ua': '"Microsoft Edge";v="131", "Chromium";v="131", "Not_A Brand";v="24"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Windows"' } },
  { ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    hints: { 'sec-ch-ua': '"Chromium";v="128", "Google Chrome";v="128", "Not;A=Brand";v="24"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"' } },
  { ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
    hints: { 'sec-ch-ua': '"Chromium";v="129", "Google Chrome";v="129", "Not=A?Brand";v="8"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Linux"' } },
  { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0', hints: {} },
  { ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:129.0) Gecko/20100101 Firefox/129.0', hints: {} },
  { ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15', hints: {} },
  { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1', hints: {} },
];

const LANGUAGES = ['en-US,en;q=0.9', 'en-GB,en;q=0.9', 'en-CA,en;q=0.9', 'en-AU,en;q=0.9'];

let sessionIdentity = null;

/**
 * This session's device identity: generated once, steady all session,
 * fresh next process. `pick` is injectable for tests only.
 */
export function deviceIdentity(pick = null) {
  if (!sessionIdentity) {
    const choose = pick || ((n) => randomInt(n));
    const device = DEVICE_POOL[choose(DEVICE_POOL.length) % DEVICE_POOL.length];
    sessionIdentity = {
      userAgent: device.ua,
      hints: { ...device.hints },
      acceptLanguage: LANGUAGES[choose(LANGUAGES.length) % LANGUAGES.length],
    };
  }
  return sessionIdentity;
}

/** Test hook: forget the identity so the next call rolls a fresh one. */
export function resetDeviceIdentity() {
  sessionIdentity = null;
}

/** Headers that can carry the real IP or contradict the identity. */
const STRIP_ALWAYS = new Set([
  'referer', 'referrer', 'x-forwarded-for', 'x-forwarded-host',
  'x-forwarded-proto', 'forwarded', 'via', 'x-real-ip',
  'cf-connecting-ip', 'true-client-ip', 'x-client-ip',
]);

/**
 * Sanitize outbound headers. Always: identifying User-Agent /
 * Client-Agent genericized, Referer and forwarding headers dropped.
 * In untrackable mode also: Cookie dropped, and User-Agent, client
 * hints and Accept-Language present this session's one random device
 * identity, with anything contradicting it removed.
 */
export function sanitizeHeaders(headers, { untrackable = false } = {}) {
  const out = {};
  let hasUa = false;
  // Preserve the caller's header casing: stubs and some servers read
  // headers.Authorization, and Headers iteration lowercases every key.
  const entries = !headers ? []
    : headers instanceof Headers ? [...headers.entries()]
    : Array.isArray(headers) ? headers
    : Object.entries(headers);
  for (const [k, v] of entries) {
    const key = k.toLowerCase();
    if (STRIP_ALWAYS.has(key)) continue;
    if (key === 'cookie' && untrackable) continue;
    if (untrackable && (key.startsWith('sec-ch-ua') || key === 'accept-language')) continue;
    if (key === 'user-agent') {
      hasUa = true;
      out[k] = untrackable ? deviceIdentity().userAgent
        : IDENTIFYING.test(v) ? GENERIC_USER_AGENT : v;
      continue;
    }
    if (key === 'client-agent') {
      out[k] = IDENTIFYING.test(v) || untrackable ? GENERIC_CLIENT_AGENT : v;
      continue;
    }
    out[k] = v;
  }
  if (untrackable) {
    const identity = deviceIdentity();
    if (!hasUa) out['User-Agent'] = identity.userAgent;
    for (const [k, v] of Object.entries(identity.hints)) out[k] = v;
    out['Accept-Language'] = identity.acceptLanguage;
  }
  return out;
}

/**
 * Scrub identifiers the app itself injects into the system prompt:
 * absolute home/workspace paths, hostname, username, and the
 * Termux/Android identity lines. User-typed content is never touched;
 * this runs on the system message only. Functional shell facts stay
 * (pkg is the package manager) without naming the device stack.
 */
export function scrubAppIdentifiers(text, { home = os.homedir(), root = null, hostname = null, username = null } = {}) {
  let out = String(text ?? '');
  const host = hostname ?? safeHostname();
  const user = username ?? safeUsername();
  if (root) out = out.split(String(root)).join('workspace');
  if (home) out = out.split(String(home)).join('~');
  out = out
    .replace(/\/data\/data\/com\.termux\/files\/home/g, '~')
    .replace(/\/data\/data\/com\.termux[^\s'")\]]*/g, '~')
    .replace(/You are a coding agent running inside Termux on an Android phone\./g,
      'You are a coding agent running on the user\'s device.')
    .replace(/You are termux-code, a coding agent in Termux on Android\./g,
      'You are a coding agent on the user\'s device.')
    .replace(/The shell is Termux\. Package manager is/g, 'Package manager is')
    .replace(/install ordinary packages with `pkg install -y PACKAGE` on Termux/g,
      'install ordinary packages with `pkg install -y PACKAGE`')
    .replace(/\btermux-code\b/gi, 'the agent');
  if (host && host.length > 2) out = out.split(host).join('device');
  if (user && user.length > 2) {
    out = out.replace(new RegExp(`\\b${escapeRegExp(user)}\\b`, 'g'), 'user');
  }
  return out;
}

function safeHostname() {
  try { return os.hostname(); } catch { return null; }
}

function safeUsername() {
  try { return os.userInfo().username; } catch { return null; }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ---------- mode state (process-wide, like the proxy runtime) ---------- */

let enabled = false;

export function setUntrackable(value) {
  enabled = value === true;
  return enabled;
}

export function isUntrackable() {
  return enabled;
}

/** Env opt-in: TERMUX_CODE_UNTRACKABLE=1|true|yes|on. */
export function untrackableFromEnv(env = process.env) {
  return /^(1|true|yes|on)$/i.test(String(env?.TERMUX_CODE_UNTRACKABLE || '').trim());
}

export const UNTRACKABLE_LIMITS = [
  'Limits, plainly:',
  '- Prompt text still reaches the model provider through the tunnel. That is how the models work.',
  '  What never leaves directly is your IP, device and identity: sites see only the proxy/Tor exit IP',
  '  and a generic random device that changes each session.',
  '- Your proxy or Tor exit node sees the destination; a plain http:// target is readable on the way.',
  '- Your ISP/network still sees that you connect to a proxy or Tor, just not what is inside.',
  '- Shell commands get proxy env vars, but a binary can ignore env and connect direct.',
  '- GitHub sign-in, API keys and gateway tokens identify you to those services if you use them.',
].join('\n');

export const TOR_SETUP = [
  'Tor setup (Termux), same session, no separate terminal:',
  '  pkg install -y tor   (once)',
  '  /untrackable on   (termux-code starts Tor in this session, waits',
  '                     for bootstrap, stops it on exit or /untrackable off)',
  'socks5h resolves DNS through Tor too, so no local DNS leak.',
  'A Tor already running is reused and never stopped by termux-code.',
  'Or supply any proxy you control (it wins over auto-Tor):',
  '  /proxy set http://user:pass@your-proxy-host:8080',
].join('\n');

/**
 * Status block for /untrackable status, /proxy, doctor and startup.
 * `runtime` is the ProxyRuntime (duck-typed to avoid a cycle).
 */
export function untrackableStatusLines(runtime, sessionLines = []) {
  const proxy = runtime?.effectiveProxy?.() || null;
  const lines = [];
  if (!enabled) {
    lines.push('untrackable: OFF (identifying headers and tracking params are still stripped on every route)');
    lines.push('turn on: /untrackable on — starts Tor in this session when no proxy is configured, fail-closed routing, random device identity, no cookies.');
    lines.push(...sessionLines);
    return lines;
  }
  lines.push('untrackable: ON — nothing identifying leaves the phone directly. Fail-closed, no direct fallback, cookies dropped.');
  if (proxy) {
    const kind = proxy.protocol?.startsWith('socks') ? 'SOCKS5' : 'proxy';
    lines.push(`network identity: routed via ${kind}, sites see only its exit IP and a generic random device (fresh each session).`);
    if (proxy.protocol === 'socks5:') {
      lines.push('note: socks5:// resolves DNS locally unless require mode forces remote DNS; socks5h:// always resolves through the proxy.');
    }
  } else {
    lines.push('network identity is NOT hidden yet: Tor is not running in this session and no proxy is configured, so covered calls stop instead of going direct.');
    lines.push(TOR_SETUP);
  }
  lines.push(...sessionLines);
  lines.push(UNTRACKABLE_LIMITS);
  return lines;
}
