/**
 * SSRF guard for fetch_url / http_request / download_file.
 *
 * Owner decision: localhost and LAN targets stay usable on the phone (local
 * servers are a real workflow). Cloud metadata and link-local addresses are
 * blocked always: 169.254.169.254, 169.254.0.0/16, fe80::/10 and
 * fd00:ec2::254. Redirects are followed manually and every hop is checked; a
 * public URL that redirects into a loopback/private/LAN range is refused with
 * one plain line.
 */
import net from 'node:net';

const METADATA_V4 = new Set(['169.254.169.254', '169.254.170.2']);
const METADATA_V6 = new Set(['fd00:ec2::254']);
const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata.google', 'instance-data', 'instance-data.ec2.internal']);

/**
 * A URL the model sent without a scheme ("example.com/page",
 * "localhost:8000/health") gets the obvious one instead of an error:
 * https for a public host, http for localhost and private addresses.
 * Anything that already has a scheme, or does not look like a host,
 * comes back unchanged for the caller to reject with its own message.
 */
export function normalizeHttpUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return text;
  if (/^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?([/?#]|$)/.test(text)) {
    return `http://${text}`;
  }
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(text)) return `https://${text}`;
  return text;
}

function stripBrackets(hostname) {
  return String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/** Expand an IPv6 literal into 8 16-bit words; null when invalid. */
function ipv6Words(address) {
  let s = stripBrackets(address);
  const zoneAt = s.indexOf('%');
  if (zoneAt >= 0) s = s.slice(0, zoneAt);
  if (!net.isIPv6(s)) return null;
  // IPv4 tail ::ffff:127.0.0.1 -> convert to two hex words.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const octets = v4[1].split('.').map(Number);
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    s = s.slice(0, -v4[1].length) + `${hi}:${lo}`;
  }
  const dbl = s.split('::');
  if (dbl.length > 2) return null;
  const left = dbl[0] ? dbl[0].split(':').filter(Boolean) : [];
  const right = dbl[1] !== undefined && dbl[1] !== '' ? dbl[1].split(':').filter(Boolean) : [];
  const fill = dbl.length === 2 ? 8 - left.length - right.length : 0;
  if (fill < 0) return null;
  const words = [...left, ...Array(fill).fill('0'), ...right].map((w) => parseInt(w, 16));
  if (words.length !== 8 || words.some((n) => !Number.isFinite(n) || n < 0 || n > 0xffff)) return null;
  return words;
}

function canonicalV6(address) {
  const words = ipv6Words(address);
  if (!words) return '';
  const hex = words.map((w) => w.toString(16));
  // Expand any IPv4-mapped/compatible prefix with an IPv4 tail for checks.
  return hex.join(':');
}

function mappedV4(address) {
  const words = ipv6Words(address);
  if (!words) return null;
  const firstFiveZero = words.slice(0, 5).every((w) => w === 0);
  const mapped = firstFiveZero && (words[5] === 0xffff || words[5] === 0);
  if (!mapped) return null;
  const hi = words[6];
  const lo = words[7];
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

function ipv4Parts(address) {
  if (!net.isIPv4(address)) return null;
  return address.split('.').map(Number);
}

/** Link-local (169.254/16, fe80::/10) or cloud metadata, in any spelling. */
export function alwaysBlockedReason(hostname) {
  const host = stripBrackets(hostname);
  if (!host) return null;
  if (METADATA_HOSTS.has(host)) return `cloud metadata host ${host} is blocked always`;
  const v4 = ipv4Parts(host);
  if (v4) {
    const text = v4.join('.');
    if (METADATA_V4.has(text)) return `cloud metadata address ${text} is blocked always`;
    if (v4[0] === 169 && v4[1] === 254) return `link-local address ${text} (169.254.0.0/16) is blocked always`;
    return null;
  }
  if (host.includes(':')) {
    const canon = canonicalV6(host);
    if (canon && (METADATA_V6.has(canon) || canon === canonicalV6('fd00:ec2::254'))) return `cloud metadata address ${host} is blocked always`;
    const mapped = mappedV4(host);
    if (mapped) {
      const inner = alwaysBlockedReason(mapped);
      if (inner) return `${inner} (IPv4-mapped as ${host})`;
    }
    const words = ipv6Words(host);
    if (words && (words[0] & 0xffc0) === 0xfe80) return `link-local address ${host} (fe80::/10) is blocked always`;
  }
  return null;
}

/** Loopback, private/LAN or link-local host: a local server, not a public page. */
export function isLocalAddress(hostname) {
  const host = stripBrackets(hostname);
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.local') || host === '0.0.0.0') return true;
  const v4 = ipv4Parts(host);
  if (v4) {
    return v4[0] === 127 || v4[0] === 10 || v4[0] === 0 ||
      (v4[0] === 192 && v4[1] === 168) ||
      (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) ||
      (v4[0] === 169 && v4[1] === 254);
  }
  if (host.includes(':')) {
    const mapped = mappedV4(host);
    if (mapped) return isLocalAddress(mapped);
    const words = ipv6Words(host);
    if (!words) return false;
    if (words.every((w) => w === 0) || (words.slice(0, 7).every((w) => w === 0) && words[7] === 1)) return true;
    if ((words[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((words[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    return false;
  }
  return false;
}

/** Classification of a URL's host for redirect policy. */
export function classifyHost(hostname) {
  const host = stripBrackets(hostname);
  const blocked = alwaysBlockedReason(host);
  return {
    host,
    blocked,
    local: !blocked && isLocalAddress(host),
    public: !blocked && !isLocalAddress(host),
  };
}

/** A clear one-line refusal for direct blocked URLs or bad redirects. */
export class SsrfBlockedError extends Error {
  constructor(message, { code = 'SSRF_BLOCKED' } = {}) {
    super(message);
    this.name = 'SsrfBlockedError';
    this.code = code;
    this.ssrfBlocked = true;
  }
}

function blockedLine(detail) {
  return `Blocked for safety: ${detail}. Nothing was fetched.`;
}

/** Throw when a direct URL is metadata/link-local. Returns the URL object. */
export function assertUrlAllowed(url, { initial = true, initialWasPublic = false, from = null } = {}) {
  let u;
  try { u = url instanceof URL ? url : new URL(String(url)); } catch { throw new SsrfBlockedError('invalid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SsrfBlockedError('Only http and https URLs are supported.');
  const info = classifyHost(u.hostname);
  if (info.blocked) {
    throw new SsrfBlockedError(blockedLine(info.blocked));
  }
  if (!initial && initialWasPublic && info.local) {
    const target = u.origin + (u.pathname !== '/' ? u.pathname : '');
    throw new SsrfBlockedError(blockedLine(`a public URL redirected into a private or local range (${target}); redirects from public links cannot reach local or private networks`));
  }
  return u;
}

/**
 * Fetch with manual redirects. Re-checks every hop: metadata/link-local always
 * refused; a public initial URL cannot redirect into a private/LAN target.
 * Returns { response, finalUrl }; throws SsrfBlockedError for a refusal.
 */
export async function fetchWithNetGuard(url, init = {}, { fetchImpl = globalThis.fetch, maxRedirects = 5 } = {}) {
  let current = assertUrlAllowed(url, { initial: true });
  const first = classifyHost(current.hostname);
  const initialWasPublic = first.public;
  let currentInit = { ...init, redirect: 'manual' };
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetchImpl(current.href, currentInit);
    const status = Number(response?.status ?? 0);
    const location = response?.headers?.get?.('location') || response?.headers?.get?.('Location') || null;
    const isRedirect = [301, 302, 303, 307, 308].includes(status) && location;
    if (!isRedirect) return { response, finalUrl: current.href };
    if (hop === maxRedirects) {
      throw new SsrfBlockedError(blockedLine(`too many redirects (more than ${maxRedirects})`));
    }
    try { await response.body?.cancel?.(); } catch { /* already consumed */ }
    let next;
    try {
      next = new URL(String(location), current.href);
    } catch {
      throw new SsrfBlockedError(blockedLine(`redirect to invalid location ${String(location).slice(0, 120)}`));
    }
    assertUrlAllowed(next, { initial: false, initialWasPublic, from: current.href });
    const method = String(currentInit.method || 'GET').toUpperCase();
    if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
      const headers = { ...(currentInit.headers || {}) };
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'content-type' || key.toLowerCase() === 'content-length') delete headers[key];
      }
      currentInit = { ...currentInit, method: 'GET', body: undefined, headers };
    }
    current = next;
  }
  throw new SsrfBlockedError(blockedLine('too many redirects'));
}
