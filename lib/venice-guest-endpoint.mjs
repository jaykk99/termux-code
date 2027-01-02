/**
 * Pick one Venice guest endpoint per session: the local runner when it is
 * healthy AND can drive a browser, otherwise the remote Worker URL from
 * lib/models.mjs. Never switch endpoints after a failed call: that would be
 * a second egress IP (cap bypass).
 */
import { PROVIDERS } from './models.mjs';

export const LOCAL_VENICE_RUNNER_URL = 'http://127.0.0.1:8787';
export const VENICE_GUEST_WORKER_URL = PROVIDERS['venice-guest'].url;

export function isLocalVeniceUrl(url) {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(url || '').trim());
}

/** Health body is usable only when ok:true, browser is ok, and no failed selftest is recorded. */
export function veniceRunnerHealthVerdict(health) {
  if (!health || typeof health !== 'object' || health.ok !== true) {
    return { usable: false, reason: 'local runner down' };
  }
  if (health.lastSelftest === 'failed' || health.lastSelftestOk === false || health.selftest === 'failed') {
    return { usable: false, reason: 'local runner last selftest failed' };
  }
  if (health.browser !== 'ok') {
    return {
      usable: false,
      reason: health.browser === 'unavailable'
        ? 'local runner browser unavailable'
        : 'local runner browser state unknown',
    };
  }
  if (health.lastSelftest === 'ok' || health.lastSelftestOk === true || health.selftest === 'ok') {
    return { usable: true, reason: 'last selftest ok' };
  }
  return { usable: true, reason: 'health ok and browser ok' };
}

export async function fetchVeniceRunnerHealth(url, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  try {
    const res = await fetchImpl(`${String(url).replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res?.ok) return null;
    const data = await res.json().catch(() => null);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export async function resolveVeniceGuestEndpoint({
  env = process.env,
  fetchImpl = globalThis.fetch,
  localUrl = LOCAL_VENICE_RUNNER_URL,
  remoteUrl = VENICE_GUEST_WORKER_URL,
  timeoutMs = 5000,
  startRunner = null,
} = {}) {
  const remote = String(remoteUrl || VENICE_GUEST_WORKER_URL).replace(/\/$/, '');
  const local = String(localUrl || LOCAL_VENICE_RUNNER_URL).replace(/\/$/, '');
  const configured = String(env?.VENICE_GUEST_ENDPOINT || '').trim().replace(/\/$/, '');
  if (configured) {
    const kind = configured === local ? 'local runner' : 'worker';
    return { kind, url: configured, reason: 'VENICE_GUEST_ENDPOINT set', setLocal: kind === 'local runner', endpointSetByEnv: true };
  }
  let health = await fetchVeniceRunnerHealth(local, { fetchImpl, timeoutMs });
  let verdict = veniceRunnerHealthVerdict(health);
  if ((!health || health.ok !== true) && typeof startRunner === 'function') {
    let started = false;
    try { started = Boolean(await startRunner()); } catch { started = false; }
    if (started) {
      health = await fetchVeniceRunnerHealth(local, { fetchImpl, timeoutMs });
      verdict = veniceRunnerHealthVerdict(health);
    }
  }
  if (verdict.usable) {
    return { kind: 'local runner', url: local, reason: verdict.reason, setLocal: true, endpointSetByEnv: false };
  }
  return { kind: 'worker', url: remote, reason: verdict.reason, setLocal: false, endpointSetByEnv: false };
}

export function formatVeniceGuestEndpointLine(choice) {
  return `venice guest: using ${choice.kind} at ${choice.url} (${choice.reason})`;
}

/**
 * Resolve the endpoint and write it to env for this session only.
 * One endpoint for both the CLI guest call path and the provider pool.
 * Existing explicit env values are kept as the choice, never flipped later.
 */
export async function configureVeniceGuestEndpoint({ env = process.env, ...opts } = {}) {
  const choice = await resolveVeniceGuestEndpoint({ env, ...opts });
  if (choice.setLocal) {
    env.VENICE_WORKER_URLS = choice.url;
    env.VENICE_GUEST_ENDPOINT = choice.url;
  } else {
    env.VENICE_WORKER_URLS = choice.url;
    if (!env.VENICE_GUEST_ENDPOINT) env.VENICE_GUEST_ENDPOINT = choice.url;
  }
  return { ...choice, line: formatVeniceGuestEndpointLine(choice) };
}
