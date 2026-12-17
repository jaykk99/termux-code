/**
 * Shared rate-limit bookkeeping for every non-provider network path
 * (web search/fetch, http_request, download_file, recon API) plus the
 * poll-cadence maths the Horde queue uses.
 *
 * Provider completions already have their own machinery (FailureTracker
 * parks + ProviderQuotaGuard in lib/failover.mjs / lib/http.mjs). The
 * gaps this closes were the side paths: a 429 from a search backend
 * parked a fixed 10 minutes regardless of the Retry-After it sent, a
 * 429 from fetch_url parked nothing at all so the model could re-hit
 * the same host every step, and http_request/download_file/recon had
 * no memory of a limit either. One tracker, keyed by host (or backend
 * name), session-scoped, in-memory only:
 *
 *   - Retry-After is a floor, never shortened to fit a budget.
 *   - No header: a conservative default park, growing on repeats.
 *   - A parked key answers locally with one plain wait line; no
 *     request leaves the phone until the park expires.
 *   - Parks are capped so one bogus header cannot kill a host for the
 *     whole session; after the cap the next real call rechecks and a
 *     real limit simply re-parks.
 *
 * No identity/session/IP rotation anywhere near this: a park is a
 * wait, not a route around the limit.
 */

export const RATE_PARK_DEFAULT_MS = 60_000;
export const RATE_PARK_MAX_MS = 2 * 60 * 60 * 1000;

/** Milliseconds from a Retry-After header value (seconds or HTTP date). */
export function retryAfterHeaderMs(headers, now = Date.now()) {
  let raw = null;
  try {
    raw = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  } catch { raw = null; }
  if (raw === undefined || raw === null || raw === '') return 0;
  const text = String(raw).trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.max(0, Math.round(Number(text) * 1000));
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

/**
 * Stack Exchange-style JSON backoff: {"backoff": <seconds>} means do
 * not call this API again for that long. Returns ms or 0.
 */
export function jsonBackoffMs(text) {
  const m = /"backoff"\s*:\s*(\d+(?:\.\d+)?)/.exec(String(text ?? ''));
  if (!m) return 0;
  const seconds = Number(m[1]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0;
}

/** Exponential backoff with +/-25% jitter, capped. attempt starts at 1. */
export function jitterBackoffMs(attempt, { baseMs = 1_200, capMs = 15_000, random = Math.random } = {}) {
  const raw = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.max(1, Math.round(raw * (0.75 + random() * 0.5)));
}

/**
 * How long to wait before polling a queued job again. Queue-aware: a
 * job Horde says is ~2 minutes out does not need a status read every
 * 1.2s (that is hammering a queue endpoint for no information), while
 * a job a worker is already processing can finish any second and
 * keeps the tight cadence. Consecutive poll failures back off
 * exponentially instead of re-hitting a down endpoint at full rate.
 */
export function pollDelayMs({ waitSeconds = null, processing = false, failures = 0, random = Math.random } = {}) {
  if (failures > 0) return jitterBackoffMs(failures, { baseMs: 1_200, capMs: 15_000, random });
  if (processing) return 1_200;
  const wait = Number(waitSeconds);
  if (Number.isFinite(wait) && wait > 30) {
    // ~10 polls across the estimated wait, never tighter than 3s,
    // never looser than 15s so a queue that suddenly drains is seen.
    return Math.min(15_000, Math.max(3_000, Math.round((wait * 1000) / 10)));
  }
  return 1_200;
}

export class RateLimiter {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.parks = new Map(); // key -> { until, strikes }
  }

  /** Park a key for ms (capped). Returns the park length applied. */
  park(key, ms) {
    if (!key || !Number.isFinite(ms) || ms <= 0) return 0;
    const applied = Math.min(ms, RATE_PARK_MAX_MS);
    const prev = this.parks.get(key);
    const until = Math.max(prev?.until || 0, this.now() + applied);
    this.parks.set(key, { until, strikes: (prev?.strikes || 0) + 1 });
    return applied;
  }

  /**
   * Record a rate-limit answer (429, or 503/400-throttle the caller
   * classified). The park is the longest of: Retry-After header, a
   * JSON backoff field, the caller's floor, and the growing default
   * for repeat strikes with no hint. Returns park ms applied.
   */
  noteLimited(key, { headers = null, bodyText = '', floorMs = 0 } = {}) {
    const strikes = this.parks.get(key)?.strikes || 0;
    const hinted = Math.max(retryAfterHeaderMs(headers, this.now()), jsonBackoffMs(bodyText));
    const fallback = RATE_PARK_DEFAULT_MS * 2 ** Math.min(strikes, 4);
    return this.park(key, Math.max(hinted, floorMs, hinted > 0 ? 0 : fallback));
  }

  /** Ms left on a key's park (0 = free to call). */
  remainingMs(key) {
    const entry = this.parks.get(key);
    if (!entry) return 0;
    const remaining = entry.until - this.now();
    if (remaining <= 0) {
      // Keep the strike count: a host that limits again right after a
      // park expires earns a longer default park next time.
      this.parks.set(key, { until: 0, strikes: entry.strikes });
      return 0;
    }
    return remaining;
  }

  /** One plain wait line for a parked key, or null when free. */
  waitLine(key, label = key) {
    const remaining = this.remainingMs(key);
    if (remaining <= 0) return null;
    const seconds = Math.max(1, Math.ceil(remaining / 1000));
    return `${label} is rate-limited; parked for about ${seconds}s. Do not retry it until then; continue with other work or another source.`;
  }

  clear() {
    this.parks.clear();
  }
}

/**
 * The session-wide host limiter: fetch_url, http_request and
 * download_file share it, so a limit learned on one tool parks the
 * host on the others too instead of each re-discovering it.
 */
export const hostRateLimiter = new RateLimiter();

/** Limiter key for a URL's host, or null when unparseable/local. */
export function hostKey(url) {
  try {
    const host = new URL(String(url)).hostname.toLowerCase();
    if (!host || host === 'localhost' || host === '::1' || host.endsWith('.local') ||
        /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
        /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) || host === '0.0.0.0') return null;
    return `host:${host}`;
  } catch {
    return null;
  }
}
