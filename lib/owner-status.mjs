/**
 * Plain owner status: build, node, workspace writability, checkpoint,
 * configured routes and their health right now, and the last run state.
 * No secrets or account values are printed.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PROVIDERS, directModels, normalizeIdentityPart } from './models.mjs';
import { listOpenCheckpoints } from './task-checkpoint.mjs';
import { resolveHomeDir } from './platform-paths.mjs';
import { wrap } from './tui.mjs';

const execFileP = promisify(execFile);

const clean = (value, max = 160) => String(value ?? '')
  .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
  .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  .replace(/[\x00-\x1f\x7f]/g, ' ')
  .replace(/\b(?:sk|pk|api|key|token)[-_][A-Za-z0-9_-]{6,}\b/gi, '[redacted]')
  .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

async function buildSha(root, injected) {
  if (injected) return clean(injected, 64);
  try {
    const { stdout } = await execFileP('git', ['rev-parse', 'HEAD'], { cwd: root, timeout: 3000 });
    return clean(stdout, 64) || 'unknown';
  } catch {
    return 'unknown';
  }
}

async function workspaceWritable(root) {
  if (!root) return false;
  let probe = null;
  try {
    await fs.access(root, fs.constants.W_OK);
    probe = path.join(root, `.termux-code-status-${process.pid}-${Date.now()}`);
    const handle = await fs.open(probe, 'wx');
    await handle.close();
    await fs.unlink(probe);
    return true;
  } catch {
    if (probe) await fs.unlink(probe).catch(() => {});
    return false;
  }
}

function readConfig(root, home, env) {
  return (async () => {
    const file = path.join(root, '.termux-code', 'config.json');
    const fallback = path.join(home, '.termux-code', 'config.json');
    for (const candidate of [file, fallback]) {
      try {
        const parsed = JSON.parse(await fs.readFile(candidate, 'utf8'));
        if (parsed && typeof parsed === 'object') return parsed;
      } catch { /* try the next config file */ }
    }
    return null;
  })();
}

export function routeHealthEndpoint(providerIn, { env = process.env, config = {} } = {}) {
  const provider = normalizeIdentityPart(providerIn);
  const cfg = PROVIDERS[provider];
  if (provider === 'horde') {
    return env.HORDE_STATUS_URL || 'https://aihorde.net/api/v2/status/models?type=text';
  }
  if (provider === 'inferway') {
    return env.INFERWAY_MODELS_URL || 'https://api.inferway.ai/v1/models';
  }
  if (provider === 'freeai') {
    return env.FREEAI_MODELS_URL || 'https://api.apillmfree.com/v1/models';
  }
  if (provider === 'venice-guest') {
    return env.VENICE_GUEST_ENDPOINT || cfg?.url || '';
  }
  if (provider === 'freeseek') {
    // freeseek has no keyless GET health endpoint: /v1/anon/challenge is POST
    // and /v1/anon/quota needs the per-install PoW bearer token. /status must
    // not enrol or mint a token, so it reports no health endpoint here.
    return '';
  }
  if (provider === 'gateway') {
    const base = typeof config?.gateway === 'string' ? config.gateway
      : config?.gateway?.url || env.TERMUX_CODE_GATEWAY_URL || '';
    return base ? `${String(base).replace(/\/+$/, '')}/api/models` : '';
  }
  const raw = cfg?.url || cfg?.baseUrl || '';
  if (!raw) return '';
  if (/\/chat\/completions\/?$/.test(raw)) return raw.replace(/\/chat\/completions\/?$/, '/models');
  return raw;
}

async function probeRoute(provider, { env, config, fetchImpl, timeoutMs }) {
  const endpoint = routeHealthEndpoint(provider, { env, config });
  if (!endpoint) return { healthy: false, detail: 'no health endpoint configured' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(endpoint, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    const status = Number(res?.status) || 0;
    const healthy = Boolean(res?.ok ?? (status >= 200 && status < 300));
    const validStatus = status >= 100 && status <= 599;
    return { healthy, detail: validStatus ? `HTTP ${status}` : (healthy ? 'reachable' : 'no answer') };
  } catch (err) {
    // Plain status: raw socket/TLS codes (ERR_SSL_...) are noise here and
    // vary by network; timeout vs unreachable is the owner-level truth.
    const detail = (err?.name === 'AbortError' || err?.name === 'TimeoutError') ? 'timeout' : 'unreachable';
    return { healthy: false, detail };
  } finally {
    clearTimeout(timer);
  }
}

function checkpointLine(records) {
  if (!records.length) return { line: 'Checkpoint: none', record: null };
  const record = records[0];
  const plan = Array.isArray(record.plan) ? record.plan : [];
  const done = plan.filter((step) => step?.done && !step?.blocked).length;
  const open = plan.find((step) => !step?.done || step?.blocked);
  const state = clean(record.completionState || 'partial', 30) || 'partial';
  const step = plan.length ? Math.min(plan.length, done + 1) : 1;
  const total = plan.length ? `/${plan.length}` : '';
  const next = clean(open?.text || record.unverified?.nextStep || record.unverified?.reason || '', 90);
  return {
    line: `Checkpoint: at step ${step}${total} (state ${state})${next ? ` · next: ${next}` : ''}`,
    record,
  };
}

async function lastRunLine(root, hasOpenCheckpoint) {
  if (hasOpenCheckpoint) return 'Last run: partial (checkpoint open; resume with /resume)';
  try {
    const text = await fs.readFile(path.join(root, '.termux-code', 'last-report.md'), 'utf8');
    const m = /Completion state:\s*(verified|partial|blocked|not_started)/i.exec(text)
      || /Task complete:\s*(verified|partial|blocked|not_started)/i.exec(text);
    if (m) return `Last run: ${m[1].toLowerCase()}`;
    return 'Last run: report present, completion state not recorded';
  } catch {
    return 'Last run: none recorded yet';
  }
}

/**
 * Build plain owner status lines and structured data.
 * @returns {Promise<{lines:string[], data:object}>}
 */
export async function ownerStatus({
  root = process.cwd(),
  env = process.env,
  home = resolveHomeDir({ env }),
  commit = null,
  nodeVersion = process.version,
  cols = 80,
  fetchImpl = globalThis.fetch,
  timeoutMs = 2500,
  probeRoutes = null,
  workspaceWritable: writableOverride = undefined,
  config = null,
} = {}) {
  const resolvedRoot = path.resolve(root);
  const cfg = config || await readConfig(resolvedRoot, home, env);
  const sha = await buildSha(resolvedRoot, commit);
  const writable = writableOverride === undefined
    ? await workspaceWritable(resolvedRoot)
    : Boolean(writableOverride);

  const providers = [];
  const addProvider = (name) => {
    if (name && !providers.includes(name)) providers.push(name);
  };
  try {
    for (const model of directModels(env, { includeStock: false })) addProvider(model.provider);
  } catch { /* catalogue failure must not break status */ }
  if (cfg?.gateway) addProvider('gateway');

  const health = new Map();
  if (typeof probeRoutes === 'function') {
    const result = await probeRoutes({ providers, env, config: cfg, endpointFor: (p) => routeHealthEndpoint(p, { env, config: cfg }) });
    for (const provider of providers) {
      const entry = result?.[provider] ?? result?.get?.(provider) ?? { healthy: false, detail: 'not probed' };
      health.set(provider, {
        healthy: entry.healthy === true,
        detail: clean(entry.detail || (entry.healthy ? 'healthy' : 'not healthy'), 60),
      });
    }
  } else if (typeof fetchImpl === 'function') {
    for (const provider of providers) {
      health.set(provider, await probeRoute(provider, { env, config: cfg, fetchImpl, timeoutMs }));
    }
  } else {
    for (const provider of providers) health.set(provider, { healthy: false, detail: 'not probed' });
  }

  const checkpoints = await listOpenCheckpoints(resolvedRoot);
  const check = checkpointLine(checkpoints);
  const last = await lastRunLine(resolvedRoot, Boolean(check.record));
  const healthyRoutes = providers.filter((p) => health.get(p)?.healthy);

  const lines = [
    'termux-code status',
    `Build: ${sha}`,
    `Node: ${clean(nodeVersion, 40)}`,
    `Workspace: ${clean(resolvedRoot, 240)} · ${writable ? 'writable' : 'not writable'}`,
    check.line,
    `Routes configured: ${providers.length ? providers.join(', ') : 'none'}`,
    'Route health now:',
    ...(providers.length
      ? providers.map((provider) => {
        const entry = health.get(provider) || { healthy: false, detail: 'not probed' };
        return `  - ${provider}: ${entry.healthy ? 'healthy' : 'not healthy'} (${clean(entry.detail || 'no answer', 60)})`;
      })
      : ['  - none configured']),
    `Routes healthy now: ${healthyRoutes.length ? healthyRoutes.join(', ') : 'none'}`,
    last,
  ];

  const data = {
    buildSha: sha,
    nodeVersion,
    workspace: resolvedRoot,
    workspaceWritable: writable,
    checkpoint: check.record ? {
      atStep: Number(/at step (\d+)/.exec(check.line)?.[1] || 1),
      state: clean(check.record.completionState || 'partial', 30) || 'partial',
      line: check.line,
    } : { atStep: null, state: 'none', line: check.line },
    routes: providers.map((provider) => ({
      name: provider,
      configured: true,
      healthyNow: Boolean(health.get(provider)?.healthy),
      detail: clean(health.get(provider)?.detail || 'no answer', 60),
    })),
    lastRun: last.replace(/^Last run:\s*/, ''),
  };

  const width = Math.max(20, Math.floor(Number(cols) || 80));
  const wrapped = lines.flatMap((line) => wrap(line, width));
  return { lines: wrapped, rawLines: lines, data };
}

export async function runOwnerStatusCli({
  root = process.cwd(),
  env = process.env,
  stdout = process.stdout,
  args = [],
} = {}) {
  const target = args.find((a) => !String(a).startsWith('-')) || root;
  const cols = Number(stdout?.columns) || 80;
  const result = await ownerStatus({
    root: path.resolve(target),
    env,
    cols,
    timeoutMs: Math.max(100, Number(env.TERMUX_CODE_STATUS_PROBE_TIMEOUT_MS) || 2500),
  });
  stdout.write(result.lines.join('\n') + '\n');
  return 0;
}
