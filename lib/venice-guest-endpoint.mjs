/**
 * Select the local Venice runner when healthy; otherwise use the Worker.
 * The local runner is started automatically when the Termux Code CLI boots.
 */
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDERS } from './models.mjs';

export const LOCAL_VENICE_RUNNER_URL = 'http://127.0.0.1:8787';
export const VENICE_GUEST_WORKER_URL = PROVIDERS['venice-guest'].url;
const RUNNER_PATH = fileURLToPath(new URL('../runner/venice-local.mjs', import.meta.url));
let startPromise = null;

export function isLocalVeniceUrl(url) {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(url || '').trim());
}

export function veniceRunnerHealthVerdict(health) {
  if (!health || typeof health !== 'object' || health.ok !== true) return { usable: false, reason: 'local runner down' };
  if (health.lastSelftest === 'failed' || health.lastSelftestOk === false || health.selftest === 'failed') {
    return { usable: false, reason: 'local runner last selftest failed' };
  }
  if (health.browser !== 'ok') {
    return { usable: false, reason: health.browser === 'unavailable' ? 'local runner browser unavailable' : 'local runner browser state unknown' };
  }
  return { usable: true, reason: health.lastSelftest === 'ok' || health.lastSelftestOk === true || health.selftest === 'ok' ? 'last selftest ok' : 'health ok and browser ok' };
}

export async function fetchVeniceRunnerHealth(url, { fetchImpl = globalThis.fetch, timeoutMs = 1500 } = {}) {
  try {
    const res = await fetchImpl(`${String(url).replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res?.ok) return null;
    const data = await res.json().catch(() => null);
    return data && typeof data === 'object' ? data : null;
  } catch { return null; }
}

/** Start exactly one detached, loopback-only runner and wait for its health route. */
export async function startLocalVeniceRunner({ fetchImpl = globalThis.fetch, url = LOCAL_VENICE_RUNNER_URL, timeoutMs = 25000 } = {}) {
  if (startPromise) return startPromise;
  startPromise = (async () => {
    const existing = veniceRunnerHealthVerdict(await fetchVeniceRunnerHealth(url, { fetchImpl }));
    if (existing.usable) return true;
    try { await access(RUNNER_PATH); } catch { return false; }

    const child = spawn(process.execPath, [RUNNER_PATH], {
      cwd: path.dirname(path.dirname(RUNNER_PATH)),
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(new URL(url).port || 8787),
        // The service is loopback-only; no bearer token is needed by local clients.
      },
    });
    child.unref();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const health = await fetchVeniceRunnerHealth(url, { fetchImpl, timeoutMs: 1200 });
      if (veniceRunnerHealthVerdict(health).usable) return true;
      if (child.exitCode !== null || child.signalCode) return false;
    }
    return false;
  })().finally(() => { startPromise = null; });
  return startPromise;
}

export async function resolveVeniceGuestEndpoint({
  env = process.env, fetchImpl = globalThis.fetch,
  localUrl = LOCAL_VENICE_RUNNER_URL, remoteUrl = VENICE_GUEST_WORKER_URL,
  timeoutMs = 2500, startRunner = startLocalVeniceRunner,
} = {}) {
  const remote = String(remoteUrl || VENICE_GUEST_WORKER_URL).replace(/\/$/, '');
  const local = String(localUrl || LOCAL_VENICE_RUNNER_URL).replace(/\/$/, '');
  const configured = String(env?.VENICE_GUEST_ENDPOINT || '').trim().replace(/\/$/, '');
  if (configured) {
    const kind = isLocalVeniceUrl(configured) ? 'local runner' : 'worker';
    return { kind, url: configured, reason: 'VENICE_GUEST_ENDPOINT set', setLocal: kind === 'local runner', endpointSetByEnv: true };
  }
  let health = await fetchVeniceRunnerHealth(local, { fetchImpl, timeoutMs });
  let verdict = veniceRunnerHealthVerdict(health);
  if ((!health || health.ok !== true) && typeof startRunner === 'function') {
    let started = false;
    try { started = Boolean(await startRunner({ fetchImpl, url: local })); } catch { started = false; }
    if (started) {
      health = await fetchVeniceRunnerHealth(local, { fetchImpl, timeoutMs });
      verdict = veniceRunnerHealthVerdict(health);
    }
  }
  if (verdict.usable) return { kind: 'local runner', url: local, reason: verdict.reason, setLocal: true, endpointSetByEnv: false };
  return { kind: 'worker', url: remote, reason: verdict.reason, setLocal: false, endpointSetByEnv: false };
}

export function formatVeniceGuestEndpointLine(choice) {
  return `venice guest: using ${choice.kind} at ${choice.url} (${choice.reason})`;
}

export async function configureVeniceGuestEndpoint({ env = process.env, ...opts } = {}) {
  const choice = await resolveVeniceGuestEndpoint({ env, ...opts });
  env.VENICE_WORKER_URLS = choice.url;
  if (choice.setLocal) env.VENICE_GUEST_ENDPOINT = choice.url;
  else if (!env.VENICE_GUEST_ENDPOINT) env.VENICE_GUEST_ENDPOINT = choice.url;
  return { ...choice, line: formatVeniceGuestEndpointLine(choice) };
}

// This module is imported by the main CLI before model routing is initialized.
// Do not start a browser for tests, --help, maintenance commands, or other tools.
const invokedAsCli = /(?:^|[/\\])bin[/\\]termux-code\.mjs$/.test(process.argv[1] || '');
const nonSessionCommands = new Set(['bench', 'audit', 'rewind', 'wait', 'stop', 'tasks', 'runs', 'status', 'run-status', '--verify-local', '--help', '-h', '--version', '-v', '--doctor', '--models', '--list-models']);
if (invokedAsCli && !nonSessionCommands.has(process.argv[2])) {
  const configured = await configureVeniceGuestEndpoint();
  process.stderr.write(`  [${configured.kind === 'local runner' ? 'venice' : 'venice'}] ${configured.line}\n`);
}
