/**
 * Phone capability auto-setup: install the missing tools and connect
 * phone_control through the phone's own wireless debugging, with no extra
 * app and no Shizuku.
 *
 * Auto-runs on Termux startup and in /doctor:
 *   1. chromium: `pkg install -y chromium` (plain pkg, no prompt).
 *   2. android-tools: `pkg install -y android-tools` gives adb.
 *   3. Wireless debugging: read the enabled state and the connect/pairing
 *      ports from `adb mdns services` (and the saved link). Pair when the
 *      owner gives the pairing code, then `adb connect` to the phone's
 *      own port. Reconnects by itself after a reboot or Wi-Fi change.
 *   4. Only stop for the one thing Android forces: the owner turns on
 *      Wireless debugging and gives the pairing code. One short line,
 *      then carry on.
 *   5. Re-check and run phone_control(current_app) as a real read-only test.
 *
 * Every failure prints one short line and never retries in a loop. Nothing
 * here is simulated: `run` and `askPairing` are injectable test seams.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isTermuxEnv } from './phone-setup.mjs';
import { parseAdbDevices, runPhoneControl } from './phone-control.mjs';

const stateByHome = new Map();

/** Test seam: forget attempted actions for a home directory. */
export function resetPhoneAutoSetupState(home) {
  if (home) stateByHome.delete(home);
  else stateByHome.clear();
}

function shQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function oneLine(value, max = 220) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileExists(file, modeCheck = false) {
  try {
    if (modeCheck) await fs.access(file, fs.constants.X_OK);
    else await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/** Shell runner for probes. HOME is pinned to the injected home. */
export function runPhoneShell(command, { env = process.env, home = os.homedir(), timeout = 8000 } = {}) {
  return new Promise((resolvePromise) => {
    execFile('sh', ['-c', command], {
      timeout,
      maxBuffer: 2_000_000,
      env: { ...env, HOME: home },
    }, (err, stdout, stderr) => {
      const body = [stdout, stderr].filter(Boolean).join('\n').trim();
      if (err && typeof err.code !== 'number') return resolvePromise({ ok: false, body: body || err.message });
      resolvePromise({ ok: !err, code: err ? err.code : 0, body });
    });
  });
}

export function adbWirelessStateFile(home = os.homedir()) {
  return path.join(home, '.termux-code', 'adb-wireless.json');
}

export function adbPairingCodeFile(home = os.homedir()) {
  return path.join(home, '.termux-code', 'adb-pairing-code');
}

async function readSavedLink(home) {
  try {
    const raw = JSON.parse(await fs.readFile(adbWirelessStateFile(home), 'utf8'));
    if (!raw || typeof raw !== 'object') return {};
    return {
      host: typeof raw.host === 'string' && raw.host.trim() ? raw.host.trim() : null,
      connectPort: Number.isInteger(Number(raw.connectPort)) && Number(raw.connectPort) > 0 ? Number(raw.connectPort) : null,
    };
  } catch {
    return {};
  }
}

async function saveLink(home, host, connectPort) {
  try {
    await fs.mkdir(path.dirname(adbWirelessStateFile(home)), { recursive: true });
    await fs.writeFile(adbWirelessStateFile(home),
      JSON.stringify({ host: host || null, connectPort: connectPort || null, updatedAt: Date.now() }) + '\n');
  } catch { /* best effort */ }
}

/**
 * Parse `adb mdns services` output into connect and pairing endpoints.
 * Lines look like:
 *   adb-1234._adb-tls-connect._tcp.  192.168.1.5:41234
 *   adb-1234._adb-tls-pairing._tcp.  192.168.1.5:37891
 */
export function parseAdbMdnsServices(stdout) {
  const out = { connect: [], pairing: [] };
  for (const line of String(stdout ?? '').split('\n')) {
    const text = line.trim();
    if (!text || !/_adb-tls-(connect|pairing)\._tcp/i.test(text)) continue;
    const m = /(\[[0-9a-fA-F:]+\]|[0-9a-fA-F:.]+):(\d{1,5})\s*$/.exec(text);
    if (!m) continue;
    const host = m[1].replace(/^\[|\]$/g, '');
    const port = Number(m[2]);
    if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
    const kind = /_adb-tls-pairing\._tcp/i.test(text) ? 'pairing' : 'connect';
    if (!out[kind].some((e) => e.host === host && e.port === port)) out[kind].push({ host, port });
  }
  return out;
}

/** Local Wi-Fi LAN address, used when adb mdns has not listed the phone yet. */
export function parseLocalLanHost(stdout) {
  const text = String(stdout ?? '');
  const src = /\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})/.exec(text)?.[1];
  if (src) return src;
  const inet = /\binet\s+(\d{1,3}(?:\.\d{1,3}){3})/.exec(text)?.[1];
  return inet || null;
}

async function probe(path, env, home, run, timeout = 8000) {
  try { return await run(path, timeout); }
  catch (err) { return { ok: false, body: err?.message || String(err) }; }
}

function parsePort(text) {
  const raw = String(text ?? '').trim();
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : null;
}

/** Read the phone's wireless debugging state, ports and saved link. */
async function wirelessInfo({ env, home, run }) {
  const wireless = await probe('settings get global adb_wifi_enabled', env, home, run, 5000);
  const wlText = String(wireless.body || '').trim();
  const enabled = wlText === '1' ? true : wlText === '0' ? false : null;
  const mdns = await probe('adb mdns services', env, home, run, 6000);
  const parsed = parseAdbMdnsServices(mdns.body || '');
  const saved = await readSavedLink(home);
  let host = parsed.connect[0]?.host || parsed.pairing[0]?.host || saved.host || null;
  const savedPort = Number(env.TERMUX_CODE_ADB_CONNECT_PORT) > 0 ? Number(env.TERMUX_CODE_ADB_CONNECT_PORT) : saved.connectPort;
  let connectPort = parsed.connect[0]?.port || null;
  if (!connectPort) {
    const portProbe = await probe('settings get global adb_wifi_port', env, home, run, 5000);
    connectPort = parsePort(portProbe.body);
  }
  if (!connectPort && savedPort && saved.host) connectPort = savedPort;
  if (!host) {
    const local = await probe('ip -4 route get 1.1.1.1 2>/dev/null | head -1; ip -4 addr show wlan0 2>/dev/null | grep -m1 inet', env, home, run, 5000);
    host = parseLocalLanHost(local.body);
  }
  const pairingHost = parsed.pairing[0]?.host || host;
  const pairingPort = parsed.pairing[0]?.port || null;
  return {
    enabled,
    host,
    connectPort,
    pairingHost,
    pairingPort,
    mdns: parsed,
    saved,
  };
}

async function readPairingInput({ env, home, pairingCode, pairingAddress }) {
  let code = pairingCode || env.TERMUX_CODE_ADB_PAIRING_CODE || '';
  let addr = pairingAddress || env.TERMUX_CODE_ADB_PAIRING_ADDR || '';
  if (!code) {
    try {
      const raw = (await fs.readFile(adbPairingCodeFile(home), 'utf8')).trim();
      if (raw) {
        const parts = raw.split(/\s+/);
        code = parts[0];
        if (parts[1] && !addr) addr = parts[1];
      }
    } catch { /* no saved code */ }
  }
  return { code: String(code || '').trim(), address: String(addr || '').trim() };
}

async function detect({ env, home, run }) {
  const has = async (cmd) => (await probe(`command -v ${cmd}`, env, home, run, 4000)).ok;
  const adb = await has('adb');
  let devices = [];
  let wireless = { enabled: null, host: null, connectPort: null, pairingHost: null, pairingPort: null };
  if (adb) {
    const listed = await probe('adb devices', env, home, run, 5000);
    devices = parseAdbDevices(listed.body || '');
    wireless = await wirelessInfo({ env, home, run });
  }
  const chromium = (await has('chromium')) || (await has('chromium-browser'));
  const termuxOpen = await has('termux-open');
  return {
    termux: isTermuxEnv(env, home) || env.TERMUX_CODE_PHONE_CHECKS === '1',
    chromium,
    adb,
    devices,
    adbReady: devices.some((d) => d.state === 'device'),
    wirelessEnabled: wireless.enabled,
    wirelessHost: wireless.host,
    connectPort: wireless.connectPort,
    pairingHost: wireless.pairingHost,
    pairingPort: wireless.pairingPort,
    savedLink: wireless.saved,
    termuxOpen,
  };
}

/** Detect phone_control pieces (chromium, adb, wireless debugging state). */
export async function detectPhoneSetup({ env = process.env, home = os.homedir(), run } = {}) {
  const termux = isTermuxEnv(env, home) || env.TERMUX_CODE_PHONE_CHECKS === '1';
  if (!termux) {
    return {
      termux: false, chromium: false, adb: false, devices: [], adbReady: false,
      wirelessEnabled: null, wirelessHost: null, connectPort: null,
      pairingHost: null, pairingPort: null, savedLink: {}, termuxOpen: false,
    };
  }
  const runner = run ?? ((command, timeout = 8000) => runPhoneShell(command, { env, home, timeout }));
  return detect({ env, home, run: runner });
}

async function waitFor(check, { waitMs, pollMs }) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(Math.max(1, pollMs));
  }
}

async function askPairingCodeDefault() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return '';
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question('Pairing code (blank to skip): ');
    return String(answer || '').trim();
  } finally {
    rl.close();
  }
}

/**
 * Detect and auto-fix phone_control pieces, pair/connect adb wireless when
 * possible, and run a real read-only phone_control(current_app) test.
 */
export async function autoSetupPhone(opts = {}) {
  const env = opts.env ?? process.env;
  const home = opts.home ?? os.homedir();
  const run = opts.run ?? ((command, timeout = 8000) => runPhoneShell(command, { env, home, timeout }));
  const onLine = opts.onLine ?? (() => {});
  const waitPairMs = opts.waitPairMs ?? 20_000;
  const pollMs = opts.pollMs ?? 1500;
  const pkgTimeoutMs = opts.pkgTimeoutMs ?? 180_000;
  const prefix = opts.prefix ?? env.PREFIX ?? '';

  const inTermux = isTermuxEnv(env, home) || env.TERMUX_CODE_PHONE_CHECKS === '1';
  if (!inTermux || env.TERMUX_CODE_PHONE_AUTO === '0') {
    return { skipped: true, actions: [], lines: [], ready: false, test: null, detection: null };
  }

  const stateKey = home || '(home)';
  let state = stateByHome.get(stateKey);
  if (!state || opts.force) {
    state = {
      chromiumTried: false,
      adbTried: false,
      wirelessOpened: false,
      pairingPrompted: false,
      pairingTried: false,
      connectTried: false,
      readyNoted: false,
      chromiumFailed: false,
      adbFailed: false,
      pairFailed: false,
    };
    stateByHome.set(stateKey, state);
  }
  const actions = [];
  const say = (key, line, ok = true) => {
    const text = oneLine(line, 220);
    actions.push({ key, line: text, ok });
    onLine(text, { key, ok });
  };
  const probeCmd = (command, timeout = 8000) => probe(command, env, home, run, timeout);

  let det = await detect({ env, home, run, prefix });

  // 1. chromium: plain pkg install, one attempt, one clear failure line.
  if (!det.chromium && !state.chromiumTried) {
    state.chromiumTried = true;
    say('chromium-install', 'Installing chromium with pkg install -y chromium');
    const res = await probeCmd('pkg install -y chromium', pkgTimeoutMs);
    const chromiumNow = (await probeCmd('command -v chromium', 4000)).ok ||
      (await probeCmd('command -v chromium-browser', 4000)).ok;
    if (res.ok && chromiumNow) {
      say('chromium-installed', 'Chromium installed; the browser tool can click and type.');
    } else {
      state.chromiumFailed = true;
      const why = oneLine(res.body || 'pkg failed', 120);
      say('chromium-failed', `Chromium install failed (${why}); offline or repo error, not retrying.`, false);
    }
    det = await detect({ env, home, run, prefix });
  }

  // 2. android-tools: installs adb; no app download.
  if (!det.adb && !state.adbTried) {
    state.adbTried = true;
    say('adb-install', 'Installing android-tools with pkg install -y android-tools');
    const res = await probeCmd('pkg install -y android-tools', pkgTimeoutMs);
    det = await detect({ env, home, run, prefix });
    if (res.ok && det.adb) {
      say('adb-installed', 'android-tools installed; adb is ready.');
    } else {
      state.adbFailed = true;
      const why = oneLine(res.body || (det.adb ? 'adb not found after install' : 'pkg failed'), 120);
      say('adb-failed', `android-tools install failed (${why}); offline or repo error, not retrying.`, false);
    }
  }

  det = await detect({ env, home, run, prefix });

  // 3. Wireless debugging reconnect / pairing, only when adb is present.
  if (det.adb && !det.adbReady) {
    const connectOnce = async (candidate, { reportFailure = false } = {}) => {
      const host = candidate.wirelessHost || candidate.savedLink?.host || null;
      const port = candidate.connectPort ||
        (host && candidate.savedLink?.host ? candidate.savedLink.connectPort : null);
      if (!host || !port) return { ok: false, det: candidate, attempted: false };
      state.connectTried = true;
      const stale = candidate.devices
        .filter((d) => d.state === 'offline' || d.state === 'unauthorized')
        .map((d) => d.serial);
      if (stale.length) await probeCmd(`adb disconnect ${shQuote(stale[0])}`, 8000);
      const res = await probeCmd(`adb connect ${shQuote(`${host}:${port}`)}`, 15_000);
      const next = await detect({ env, home, run, prefix });
      if (next.adbReady) {
        await saveLink(home, host, port);
        say('adb-connected', `phone_control connected over adb at ${host}:${port}.`);
        return { ok: true, det: next, attempted: true };
      }
      if (reportFailure && !/connected to|already connected/i.test(String(res.body || ''))) {
        const why = oneLine(res.body || 'no device yet', 120);
        say('adb-connect-wait', `adb connect not ready yet (${why}); setup retries by itself on the next start and in /doctor.`, false);
      }
      return { ok: false, det: next, attempted: true };
    };

    const openWirelessOnce = async () => {
      if (state.wirelessOpened) return;
      state.wirelessOpened = true;
      await probeCmd('am start -a android.settings.WIRELESS_DEBUGGING_SETTINGS', 10_000);
      say('adb-wireless-tap', 'On phone turn on Wireless debugging, then give the pairing code; setup carries on automatically.');
    };

    // Reconnect first without asking anything: mDNS current port or the
    // saved link after a reboot. That makes a known phone reconnect by itself.
    det = (await connectOnce(det)).det;

    if (!det.adbReady) {
      let pairInput = await readPairingInput({
        env, home, pairingCode: opts.pairingCode, pairingAddress: opts.pairingAddress,
      });
      const remember = (code, addr) => {
        if (code) pairInput = { code, address: addr || pairInput.address };
      };

      // Android forces the owner to turn on Wireless debugging and give the
      // pairing code. One short line, then carry on.
      if (det.wirelessEnabled !== true) await openWirelessOnce();

      if (!pairInput.code && !state.pairingPrompted) {
        state.pairingPrompted = true;
        const ask = opts.askPairing ?? (opts.allowPrompt === false ? null : askPairingCodeDefault);
        if (typeof ask === 'function') {
          const answer = String(await ask() || '').trim();
          if (answer) remember(answer.split(/\s+/)[0], answer.split(/\s+/)[1] || '');
        }
      }

      // Pair when the owner gave a code. Retry only after a fresh code arrives.
      let pairedNow = false;
      if (pairInput.code && !state.pairingTried) {
        state.pairingTried = true;
        det = await detect({ env, home, run, prefix });
        const explicit = /^([^:\s]+):(\d+)$/.exec(pairInput.address);
        const pairHost = explicit?.[1] || det.pairingHost || det.wirelessHost || null;
        const pairPort = explicit?.[2] ? Number(explicit[2]) : det.pairingPort;
        if (!pairHost || !pairPort) {
          state.pairFailed = true;
          say('adb-pair-wait', 'Pairing port not visible yet; keep the Wireless debugging pairing dialog open, then rerun /doctor.', false);
        } else {
          const pairRes = await probeCmd(`adb pair ${shQuote(`${pairHost}:${pairPort}`)} ${shQuote(pairInput.code.replace(/\s+/g, ''))}`, 25_000);
          if (pairRes.ok && /successfully paired|paired/i.test(String(pairRes.body || ''))) {
            say('adb-paired', 'Paired with this phone over wireless debugging.');
            await saveLink(home, pairHost, det.connectPort || null);
            try { await fs.unlink(adbPairingCodeFile(home)); } catch { /* optional */ }
            pairedNow = true;
          } else {
            state.pairFailed = true;
            const why = oneLine(pairRes.body || 'adb pair failed', 120);
            say('adb-pair-failed', `adb pair failed (${why}); check the pairing code and keep the Wireless debugging dialog open.`, false);
          }
        }
      }

      // After a successful pair, connect to the phone's mDNS connect port.
      if (pairedNow) {
        det = await detect({ env, home, run, prefix });
        const res = await connectOnce(det, { reportFailure: true });
        det = res.det;
      }

      if (!det.adbReady && det.wirelessEnabled !== false && !state.wirelessOpened) await openWirelessOnce();

      // Wait briefly for the owner's one Android action or for mDNS to show
      // the phone; if a new pairing code arrives meanwhile, pair and connect.
      if (!det.adbReady && det.wirelessEnabled !== false) {
        await waitFor(async () => {
          det = await detect({ env, home, run, prefix });
          if (det.adbReady) return true;
          const latest = await readPairingInput({
            env, home, pairingCode: opts.pairingCode, pairingAddress: opts.pairingAddress,
          });
          if (latest.code && !state.pairingTried) {
            state.pairingTried = true;
            const explicit = /^([^:\s]+):(\d+)$/.exec(latest.address);
            const ph = explicit?.[1] || det.pairingHost || det.wirelessHost || null;
            const pp = explicit?.[2] ? Number(explicit[2]) : det.pairingPort;
            if (ph && pp) {
              const res = await probeCmd(`adb pair ${shQuote(`${ph}:${pp}`)} ${shQuote(latest.code.replace(/\s+/g, ''))}`, 25_000);
              if (res.ok && /successfully paired|paired/i.test(String(res.body || ''))) {
                say('adb-paired', 'Paired with this phone over wireless debugging.');
                await saveLink(home, ph, det.connectPort || null);
                try { await fs.unlink(adbPairingCodeFile(home)); } catch { /* optional */ }
                det = (await connectOnce(await detect({ env, home, run, prefix }), { reportFailure: true })).det;
                return det.adbReady;
              }
            }
          } else if (!latest.code && det.connectPort && !state.connectTried && (det.wirelessHost || det.savedLink?.host)) {
            const res = await connectOnce(det);
            det = res.det;
            if (res.ok) return true;
          }
          return false;
        }, { waitMs: waitPairMs, pollMs });
        det = await detect({ env, home, run, prefix });
        if (!det.adbReady && !state.pairFailed) {
          say('adb-wait', 'adb wireless is not connected yet; turn on Wireless debugging and give the pairing code when ready.');
        }
      }
    }
  }

  det = await detect({ env, home, run, prefix });

  // 4. Real read-only phone_control test: list the front app.
  let testResult = null;
  if (det.adb) {
    const testFn = opts.testPhoneControl ?? (() => runPhoneControl({ action: 'current_app' }, {}, { env, home }));
    try {
      testResult = await testFn({ env, home, detection: det });
    } catch (err) {
      testResult = 'phone_control test failed: ' + oneLine(err?.message || err, 160);
    }
    const text = String(testResult ?? '');
    const failed = !det.adbReady || !text.trim() ||
      /phone_control is not set up|phone_control .* failed|No transport answered|not set up/i.test(text);
    if (failed) say('phone-test', 'phone_control test failed: ' + oneLine(text || 'no answer', 140), false);
    else say('phone-test', 'phone_control test: ' + oneLine(text, 140));
  }

  return {
    skipped: false,
    actions,
    lines: actions.map((a) => a.line),
    ready: Boolean(det.adbReady),
    test: testResult,
    detection: det,
  };
}
