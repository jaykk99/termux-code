/**
 * The checks behind /doctor.
 *
 * Everything that can make a real session fail on a phone is checked here in
 * one place, and every failure names the exact fix:
 *
 *   node version · git · home writable · app dir writable · free disk ·
 *   catalogue keys · provider reachability (only when a key exists)
 *
 * A missing key is not an error — free routes work without one — so it is
 * reported as a skip, not a failure. Nothing here needs the network unless a
 * key is present, which keeps /doctor usable offline.
 */

import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { PROVIDERS, fetchHordeLiveModels, hordeAbsentPins, hordePresentExactPassPins, HORDE_PREFERRED_ORDER } from './models.mjs';
import { phoneSetupRows } from './phone-setup.mjs';
import { ProxyRuntime, getProxyRuntime, localProxyStatus, proxyFetch, PROXY_SETUP_LINE } from './proxy.mjs';
import { isUntrackable, UNTRACKABLE_LIMITS } from './untrackable.mjs';
import { sessionChildrenStatusLines } from './session-children.mjs';
import { getTorManager } from './tor.mjs';
import { reconSessionLine } from './recon-service.mjs';
import { readVeniceGuestState, veniceGuestStatusLine, veniceGuestParkRemainingMs, VENICE_WORKER_DEPLOY_COMMAND } from './venice-guest.mjs';
import { getVeniceGuestBuildStatus } from './models.mjs';
import { resolveHomeDir } from './platform-paths.mjs';

const MIN_FREE_BYTES = 100 * 1024 * 1024;

function runShell(command, timeout = 5_000) {
  return new Promise((resolvePromise) => {
    execFile('sh', ['-c', command], { timeout }, (err, stdout, stderr) => {
      const body = [stdout, stderr].filter(Boolean).join('\n').trim();
      if (err && typeof err.code !== 'number') return resolvePromise({ ok: false, body: body || err.message });
      resolvePromise({ ok: !err, code: err ? err.code : 0, body });
    });
  });
}

function bytes(n) {
  if (!Number.isFinite(n) || n < 0) return '?';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/**
 * @param {{root?:string, env?:object, keys?:string[], home?:string,
 *          fetchImpl?:Function, run?:Function, now?:Function}} opts
 * @returns {Promise<{rows:Array<{level:'ok'|'warn'|'fail'|'skip',
 *            label:string, hint?:string}>, ok:boolean}>}
 */
export async function doctorChecks(opts = {}) {
  const env = opts.env || process.env;
  const home = opts.home || resolveHomeDir({ env });
  const root = opts.root || process.cwd();
  const run = opts.run || runShell;
  const fetchImpl = opts.fetchImpl || proxyFetch;
  const rows = [];
  const add = (level, label, hint) => rows.push({ level, label, hint });

  /* node */
  const major = Number(process.versions.node.split('.')[0]);
  add(major >= 18 ? 'ok' : 'fail',
    `node ${process.versions.node}`,
    major >= 18 ? null : 'Node 18 or newer is required. Next: pkg install -y nodejs, then reopen the terminal.');

  /* git */
  const git = await run('git --version').catch((err) => ({ ok: false, body: err.message }));
  const gitLine = git.body.split('\n')[0].trim();
  add(git.ok ? 'ok' : 'warn',
    git.ok ? gitLine : 'git not found',
    git.ok ? null : 'Next: pkg install -y git (only needed for git commands, not for editing files).');

  /* Optional companion tools: one readable line each, never a hard failure. */
  const companion = async (name, command, hint) => {
    const res = await run(command).catch((err) => ({ ok: false, body: err.message }));
    const line = String(res.body || '').split('\n')[0].trim();
    const detail = line.replace(new RegExp(`^${name}\\s+`, 'i'), '');
    if (res.ok) add('ok', `${name} ${detail}`.trim());
    else add('warn', `${name} not found`, hint);
  };
  await companion('gh', 'gh --version', 'Next: pkg install -y gh (only needed for /pr).');
  await companion('python3', 'python3 --version', 'Next: pkg install -y python (optional helper scripts).');
  await companion('ffmpeg', 'ffmpeg -version', 'Next: pkg install -y ffmpeg (only for media tasks).');
  const shell = await run('sh -c \'printf "shell ok\\n"\'').catch((err) => ({ ok: false, body: err.message }));
  add(shell.ok ? 'ok' : 'warn',
    shell.ok ? `sh ${String(shell.body || '').split('\n')[0].trim() || 'available'}` : 'sh not found',
    shell.ok ? null : 'Next: install a POSIX shell (Termux includes sh).');

  /* phone setup: Termux:API app+package, storage, adb wireless debugging, chromium.
     Warn/skip only: a missing phone piece never makes /doctor fail, but the
     row always carries the exact install/tap fix. */
  for (const row of await phoneSetupRows({ run, env, home })) add(row.level, row.label, row.hint);

  /* home writable */
  try {
    await fs.access(home, constants.W_OK);
    add('ok', `home is writable (${home})`);
  } catch (err) {
    add('fail', `home is not writable (${home})`, `Next: check \`ls -ld ${home}\` and fix the owner with \`chmod u+rwx ${home}\`.`);
  }

  /* app dir writable */
  const appDir = path.join(home, '.termux-code');
  try {
    await fs.mkdir(appDir, { recursive: true });
    await fs.access(appDir, constants.W_OK);
    add('ok', `app folder is writable (${appDir})`);
  } catch (err) {
    add('fail', `app folder is not writable (${appDir})`, `Next: \`mkdir -p ${appDir} && chmod u+rwx ${appDir}\`. Sessions and checkpoints live there.`);
  }

  /* workspace */
  try {
    await fs.access(root, constants.W_OK);
    add('ok', `workspace is writable (${root})`);
  } catch {
    add('warn', `workspace is read-only (${root})`, 'Next: cd into a folder under $HOME before editing files.');
  }

  /* disk */
  try {
    const st = await fs.statfs(home);
    const free = Number(st.bavail) * Number(st.bsize);
    if (!Number.isFinite(free)) throw new Error('statfs unavailable');
    add(free >= MIN_FREE_BYTES ? 'ok' : 'warn',
      `${bytes(free)} free on ${home}`,
      free >= MIN_FREE_BYTES ? null : 'Next: free space with `rm -rf .termux-code/checkpoints/*` and `pkg clean`, then retry.');
  } catch {
    add('skip', 'free disk space unavailable on this system');
  }

  /* keys */
  const keys = [...new Set((opts.keys || []).filter(Boolean))];
  if (!keys.length) add('skip', 'no provider keys in the catalogue');
  for (const key of keys) {
    add(env[key] ? 'ok' : 'skip',
      env[key] ? `${key} set` : `${key} not set (free routes still work)`,
      env[key] ? null : 'Only needed for that paid route; set it in the shell and reopen.');
  }

  /* provider reachability — only where a key exists */
  if (typeof fetchImpl === 'function') {
    const checked = new Set();
    for (const [id, cfg] of Object.entries(PROVIDERS || {})) {
      const key = cfg?.envKey ? env[cfg.envKey] : null;
      if (!key || !cfg?.url || checked.has(id) || id === 'venice-guest') continue; // cap: never probe
      checked.add(id);
      let label = `${id} API reachable`;
      let level = 'ok';
      let hint = null;
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 5_000);
        let status = 0;
        try {
          const res = await fetchImpl(cfg.url, { method: 'GET', signal: ctl.signal, headers: { Authorization: `Bearer ${key}` } });
          status = res.status;
          void res.body?.cancel?.().catch?.(() => {});
        } finally {
          clearTimeout(timer);
        }
        if (status >= 500) {
          level = 'warn';
          label = `${id} API answered HTTP ${status}`;
          hint = 'Next: the provider is having trouble; /model to switch, or retry in a minute.';
        }
      } catch (err) {
        level = 'warn';
        label = `${id} API not reachable`;
        hint = `Next: check the connection (\`ping -c 1 ${(() => { try { return new URL(cfg.url).hostname; } catch { return 'the host'; } })()}\`), then retry.`;
      }
      add(level, label, hint);
    }
    if (!checked.size) {
      // Be precise: keyed-provider probes were skipped, not all routes.
      // Keyless routes (AI Horde, free direct providers, Venice guest) are
      // listed below and were never gated on a key.
      add('skip', 'keyed provider reachability skipped (no paid provider key configured); keyless routes still work and are checked below');
    }
  }

  /* provider pool: the keyless routes J actually runs on */
  try {
    const live = opts.hordeModels ? await opts.hordeModels() : await fetchHordeLiveModels(env);
    if (live?.length) {
      const workers = live.reduce((n, m) => n + (m.workers || 0), 0);
      add('ok', `AI Horde alive: ${live.length} uncensored models, ${workers} workers online`);
      // Audit 473: warn when top preferred pins are absent from the
      // live catalogue; they demote below present exact-pass rungs
      // (pin kept, restores when present) instead of seating first
      // from a stale snapshot and sitting unanswered.
      const liveIds = live.map((m) => m.id);
      const topAbsent = hordeAbsentPins(liveIds)
        .filter((id) => HORDE_PREFERRED_ORDER.indexOf(id) < 4);
      if (topAbsent.length) {
        const bestPresent = hordePresentExactPassPins(liveIds, live)[0] || null;
        add('warn', `AI Horde top pin(s) absent from live catalogue: ${topAbsent.join(', ')} (demoted below present exact-pass rungs, pin kept)`,
          bestPresent
            ? `Next: nothing to fix; ${bestPresent} is the best present exact-pass rung and seats ahead until the absent pin(s) return.`
            : 'Next: no present exact-pass Horde rung; Inferway front carries with its hedge until a pin returns.');
      }
    } else {
      add('warn', 'AI Horde: no uncensored workers online right now',
        'Next: wait a few minutes and retry; venice-guest is the last-resort backup.');
    }
  } catch {
    add('warn', 'AI Horde not reachable',
      'Next: check the connection, then retry. Tasks wait honestly instead of dying while routes recover.');
  }
  // Venice guest state comes from the last real attempt on disk, never
  // a probe. The daily budget is shared across models; cap and errors warn.
  const veniceState = opts.veniceGuestState !== undefined
    ? opts.veniceGuestState
    : readVeniceGuestState({ env, home });
  const veniceNow = typeof opts.now === 'function' ? opts.now() : Date.now();
  const veniceToday = new Date(veniceNow).toISOString().slice(0, 10);
  const veniceCapped = veniceState?.state === 'capped'
    || veniceState?.capped === true
    || (veniceState?.date === veniceToday && Number(veniceState?.count) >= 8);
  const veniceBroken = veniceState?.state === 'broken' || Boolean(veniceState?.reason);
  const veniceReady = veniceState?.state === 'ready'
    || (veniceState?.date === veniceToday && Number(veniceState?.count) > 0 && !veniceCapped && !veniceBroken);
  add(
    veniceGuestParkRemainingMs(veniceState, veniceNow) > 0 || veniceCapped ? 'warn'
      : veniceBroken ? 'warn'
      : veniceReady ? 'ok' : 'skip',
    veniceGuestStatusLine(veniceState, veniceNow),
    veniceBroken
      ? 'Next: check VENICE_GUEST_ENDPOINT / VENICE_GUEST_ACCESS_CODE; Horde routes carry on meanwhile.'
      : null,
  );
  const vgBuild = opts.veniceGuestBuild !== undefined ? opts.veniceGuestBuild : getVeniceGuestBuildStatus();
  if (vgBuild?.oldBuild) {
    add('warn', 'Venice guest Worker is the old build (no model list, both new models not served)',
      `Next: the owner must deploy it once with: ${VENICE_WORKER_DEPLOY_COMMAND}`);
  }

  /* proxy: always-on when configured, plain setup line when not */
  try {
    let saved = opts.proxy || null;
    if (!saved) {
      const cfg = JSON.parse(await fs.readFile(path.join(home, '.termux-code', 'config.json'), 'utf8').catch(() => '{}'));
      saved = cfg.proxy || null;
    }
    const runtime = ProxyRuntime.fromJSON(saved, { env, home });
    const first = runtime.describe().split('\n')[0];
    if (!runtime.configured()) add('skip', first, `Next: ${PROXY_SETUP_LINE} then it stays on every startup.`);
    else if (!runtime.enabled) add('warn', first, 'Next: /proxy on to re-enable it at every startup.');
    else {
      const local = runtime.local ? await localProxyStatus({ home }).catch(() => ({ running: false })) : null;
      add('ok', first + (local ? (local.running ? `; local proxy running on 127.0.0.1:${local.port}` : '; local proxy auto-starts on launch') : ''));
    }
  } catch {
    add('warn', 'proxy status could not be read', `Next: /proxy status, or set one: ${PROXY_SETUP_LINE}`);
  }

  /* untrackable mode */
  if (isUntrackable()) {
    let hasProxy = false;
    try {
      const cfg = JSON.parse(await fs.readFile(path.join(home, '.termux-code', 'config.json'), 'utf8').catch(() => '{}'));
      hasProxy = Boolean(getProxyRuntime().effectiveProxy() || ProxyRuntime.fromJSON(cfg.proxy, { env, home }).effectiveProxy());
    } catch { /* reported below as no proxy */ }
    if (hasProxy) add('ok', 'untrackable ON: fail-closed via proxy/Tor, random device identity, no cookies', UNTRACKABLE_LIMITS);
    else add('warn', 'untrackable ON but network identity is NOT hidden: Tor not running in this session and no proxy configured, covered calls stop instead of going direct', 'Next: pkg install -y tor once, then /untrackable on starts Tor in this session');
  } else {
    add('skip', 'untrackable OFF (identifying headers/tracking params still stripped; /untrackable on for fail-closed proxy/Tor + random device identity)');
  }

  /* in-session processes: Tor, ReconAnything backend, local proxy */
  try {
    const tor = getTorManager();
    const lines = sessionChildrenStatusLines({
      tor: tor.statusLine(),
      recon: reconSessionLine(home),
    });
    const torOk = ['running', 'reused'].includes(tor.state);
    add(isUntrackable() && !torOk ? 'warn' : 'ok', lines[0], lines.slice(1).join('\n'));
  } catch {
    add('skip', 'in-session processes could not be read');
  }

  const ok = !rows.some((r) => r.level === 'fail');
  return { rows, ok };
}

/** One-line rendering for callers that are not the /doctor box. */
export function doctorSummary(rows) {
  const count = (level) => rows.filter((r) => r.level === level).length;
  return `${count('ok')} ok · ${count('warn')} warning · ${count('fail')} failed · ${count('skip')} skipped`;
}
