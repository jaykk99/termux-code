/**
 * Phone capability auto-setup: install the missing pieces and run the one
 * read-only phone_control check, instead of printing a manual.
 *
 * Auto-runs on Termux startup and in /doctor:
 *   1. chromium: `pkg install -y chromium` (plain pkg, no prompt).
 *   2. Shizuku APK: download the official RikkaApps release when the app is
 *      missing, open the installer, and wait for the one Android Install tap.
 *   3. rish: copy `rish` + `rish_shizuku.dex` from Shizuku's export folder
 *      (or extract them from the installed Shizuku APK), patch PKG to
 *      com.termux, put them in ~, and wire PATH/env.
 *   4. Wireless debugging / pairing / Shizuku permission: open the Android
 *      Wireless debugging screen with `am start`; only the taps Android
 *      requires are printed, one short line each, then waited on.
 *   5. Re-check and run phone_control(current_app) as a real read-only test.
 *
 * Every failure prints one short line and never retries in a loop. Nothing
 * here is simulated: `run`, `fetchImpl`, and the phone filesystem are plain
 * injectable seams for tests with a fake phone environment.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { isTermuxEnv } from './phone-setup.mjs';
import { runPhoneControl } from './phone-control.mjs';

export const SHIZUKU_PACKAGE = 'moe.shizuku.privileged.api';
export const SHIZUKU_RELEASE_API = 'https://api.github.com/repos/RikkaApps/Shizuku/releases/latest';
export const SHIZUKU_APK_FALLBACK_URL =
  'https://github.com/RikkaApps/Shizuku/releases/download/v13.6.0/shizuku-v13.6.0.r1086.2650830c-release.apk';

const stateByHome = new Map();

/** Test seam: forget attempted actions for a home directory. */
export function resetPhoneAutoSetupState(home) {
  if (home) stateByHome.delete(home);
  else stateByHome.clear();
}

function shQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function oneLine(value, max = 160) {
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

export function shizukuExportDirs(home = os.homedir()) {
  return [...new Set([
    path.join(home, 'storage', 'downloads', 'shizuku'),
    path.join(home, 'storage', 'shared', 'Download', 'shizuku'),
    path.join(home, 'storage', 'shared', 'shizuku'),
    path.join(home, 'storage', 'shared', 'Download'),
    '/sdcard/Download/shizuku',
    '/storage/emulated/0/Download/shizuku',
    '/sdcard/shizuku',
    path.join(home, 'downloads', 'shizuku'),
  ])];
}

/** Find Shizuku's exported rish + dex pair. */
export async function findRishExportFiles(home = os.homedir()) {
  for (const dir of shizukuExportDirs(home)) {
    const rish = path.join(dir, 'rish');
    const dex = path.join(dir, 'rish_shizuku.dex');
    if (await fileExists(rish) && await fileExists(dex)) return { dir, rish, dex };
  }
  return null;
}

/** Read one entry out of a ZIP/APK buffer (stored or deflated). */
function zipEntry(buf, wanted) {
  try {
    let eocd = -1;
    const stop = Math.max(0, buf.length - 22 - 65535);
    for (let i = buf.length - 22; i >= stop; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;
    const count = buf.readUInt16LE(eocd + 10);
    let off = buf.readUInt32LE(eocd + 16);
    for (let n = 0; n < count; n++) {
      if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) return null;
      const method = buf.readUInt16LE(off + 10);
      const csize = buf.readUInt32LE(off + 20);
      const nameLen = buf.readUInt16LE(off + 28);
      const extraLen = buf.readUInt16LE(off + 30);
      const commentLen = buf.readUInt16LE(off + 32);
      const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
      if (name === wanted) {
        const local = buf.readUInt32LE(off + 42);
        if (buf.readUInt32LE(local) !== 0x04034b50) return null;
        const lName = buf.readUInt16LE(local + 26);
        const lExtra = buf.readUInt16LE(local + 28);
        const start = local + 30 + lName + lExtra;
        const raw = buf.subarray(start, start + csize);
        if (method === 0) return Buffer.from(raw);
        if (method === 8) return inflateRawSync(raw);
        return null;
      }
      off += 46 + nameLen + extraLen + commentLen;
    }
  } catch { /* malformed/partial APK */ }
  return null;
}

async function extractRishFromApk(apkPaths) {
  for (const apk of apkPaths.filter(Boolean)) {
    try {
      if (!await fileExists(apk)) continue;
      const buf = await fs.readFile(apk);
      const rish = zipEntry(buf, 'assets/rish');
      const dex = zipEntry(buf, 'assets/rish_shizuku.dex');
      if (rish && dex) return { kind: 'apk', apk, rish: rish.toString('utf8'), dex };
    } catch { /* try the next APK source */ }
  }
  return null;
}

async function findRishSource(home, apkPaths = []) {
  const exported = await findRishExportFiles(home);
  if (exported) {
    try {
      const rish = await fs.readFile(exported.rish, 'utf8');
      const dex = await fs.readFile(exported.dex);
      if (rish && dex) return { kind: 'export', dir: exported.dir, rish, dex };
    } catch { /* fall through to APK extraction */ }
  }
  return extractRishFromApk(apkPaths);
}

async function wireRcFile(home, envFile) {
  const marker = '# termux-code phone setup (auto)';
  const block = `\n${marker}\n[ -f ${shQuote(envFile)} ] && . ${shQuote(envFile)}\n`;
  for (const name of ['.bashrc', '.profile']) {
    const file = path.join(home, name);
    let current = '';
    try { current = await fs.readFile(file, 'utf8'); } catch { /* missing is fine */ }
    if (current.includes(marker)) continue;
    try { await fs.appendFile(file, block, { mode: 0o600 }); } catch { /* best effort */ }
  }
}

/**
 * Put rish + dex in ~ (never on shared storage: Android 14+ rejects a
 * writable dex), patch PKG to com.termux, wire a PATH wrapper and env file,
 * and set the current process env so phone_control finds it immediately.
 */
export async function installRishFiles({ home, env = process.env, source, prefix } = {}) {
  const rishPath = path.join(home, 'rish');
  const dexPath = path.join(home, 'rish_shizuku.dex');
  const script = String(source.rish).replace(/\bPKG\b/g, 'com.termux');
  await fs.writeFile(rishPath, script, { mode: 0o700 });
  await fs.chmod(rishPath, 0o700);
  // Dex must not be writable on Android 14+ (app_process refuses it).
  await fs.writeFile(dexPath, source.dex, { mode: 0o600 });
  await fs.chmod(dexPath, 0o400);

  const appDir = path.join(home, '.termux-code');
  await fs.mkdir(appDir, { recursive: true });
  const envFile = path.join(appDir, 'phone-env.sh');
  await fs.writeFile(envFile,
    `export TERMUX_CODE_RISH=${shQuote(rishPath)}\n` +
    `export RISH_APPLICATION_ID="com.termux"\n`, { mode: 0o600 });
  await wireRcFile(home, envFile);

  // Termux PATH already includes $PREFIX/bin. A tiny wrapper there makes
  // `rish` work in a terminal while the real files stay in ~ so Android 14+
  // can read the adjacent dex and strip its write bit.
  let wrapper = null;
  const prefixDir = prefix || env.PREFIX || path.join(home, '.termux-code', 'usr');
  const binDir = path.join(prefixDir, 'bin');
  try {
    await fs.mkdir(binDir, { recursive: true });
    wrapper = path.join(binDir, 'rish');
    await fs.writeFile(wrapper, `#!/system/bin/sh\nexec ${shQuote(rishPath)} "$@"\n`, { mode: 0o700 });
    await fs.chmod(wrapper, 0o700);
  } catch { wrapper = null; }

  env.TERMUX_CODE_RISH = rishPath;
  env.RISH_APPLICATION_ID = 'com.termux';
  if (env.PATH && !String(env.PATH).split(':').includes(binDir)) env.PATH = binDir + ':' + env.PATH;
  return { rishPath, dexPath, envFile, wrapper };
}

async function probe(path, env, home, run, timeout = 8000) {
  try { return await run(path, timeout); }
  catch (err) { return { ok: false, body: err?.message || String(err) }; }
}

async function detect({ env, home, run, prefix }) {
  const has = async (cmd) => (await probe(`command -v ${cmd}`, env, home, run, 4000)).ok;
  const pm = await probe(`pm path ${SHIZUKU_PACKAGE}`, env, home, run, 6000);
  const shizukuApp = Boolean(pm.ok && /package:/.test(pm.body || ''));
  const apkPath = (/package:(\S+)/.exec(pm.body || '') || [])[1] || null;
  const ps = await probe('ps -A 2>/dev/null', env, home, run, 6000);
  let shizukuRunning = /(^|\s)shizuku_server(\s|$)/m.test(ps.body || '');

  const rishExport = await findRishExportFiles(home);
  const homeRish = path.join(home, 'rish');
  const envRish = env.TERMUX_CODE_RISH || null;
  const rishPresent = Boolean(
    (envRish && await fileExists(envRish, true)) ||
    await fileExists(homeRish, true) ||
    await has('rish')
  );
  let rishAlive = false;
  let rishProbe = null;
  if (rishPresent) {
    const candidates = [];
    for (const candidate of [envRish, homeRish]) {
      if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
    }
    if (!candidates.length) candidates.push('rish');
    const notes = [];
    for (const bin of candidates) {
      const res = await probe(`${shQuote(bin)} -c id 2>&1`, env, home, run, 6000);
      const body = String(res.body || '');
      if (res.ok && /uid=2000\b/.test(body)) {
        rishAlive = true;
        rishProbe = body;
        break;
      }
      notes.push(body || res.error || 'no answer');
    }
    if (!rishAlive) rishProbe = notes.join(' | ');
  }
  if (rishAlive) shizukuRunning = true;
  const adb = await has('adb');

  const chromium = (await has('chromium')) || (await has('chromium-browser'));
  const termuxOpen = await has('termux-open');
  return {
    termux: isTermuxEnv(env, home) || env.TERMUX_CODE_PHONE_CHECKS === '1',
    chromium,
    shizukuApp,
    shizukuRunning,
    apkPath,
    rishExport,
    rishPresent,
    rishAlive,
    rishProbe,
    adb,
    termuxOpen,
    prefix,
  };
}

/**
 * Detect phone_control pieces (chromium, Shizuku app/running, rish, adb).
 * Safe on non-Termux hosts: returns {termux:false} without running probes.
 */
export async function detectPhoneSetup({ env = process.env, home = os.homedir(), run, prefix } = {}) {
  const termux = isTermuxEnv(env, home) || env.TERMUX_CODE_PHONE_CHECKS === '1';
  if (!termux) {
    return {
      termux: false, chromium: false, shizukuApp: false, shizukuRunning: false,
      apkPath: null, rishExport: null, rishPresent: false, rishAlive: false,
      rishProbe: null, adb: false, termuxOpen: false, prefix: prefix ?? env.PREFIX ?? '',
    };
  }
  const runner = run ?? ((command, timeout = 8000) => runPhoneShell(command, { env, home, timeout }));
  return detect({ env, home, run: runner, prefix: prefix ?? env.PREFIX ?? '' });
}

async function resolveShizukuApk(fetchImpl, timeoutMs) {
  try {
    const res = await fetchImpl(SHIZUKU_RELEASE_API, {
      headers: { 'User-Agent': 'termux-code', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout?.(timeoutMs) ?? undefined,
    });
    if (res && res.ok !== false) {
      const data = await res.json();
      const assets = Array.isArray(data?.assets) ? data.assets : [];
      const apks = assets.filter((a) => /\.apk$/i.test(a.name || '') && a.browser_download_url);
      const pick = apks.find((a) => /release/i.test(a.name)) || apks.find((a) => !/debug/i.test(a.name)) || apks[0];
      if (pick) return { url: pick.browser_download_url, name: pick.name };
    }
  } catch { /* fall through to the pinned official release URL */ }
  return { url: SHIZUKU_APK_FALLBACK_URL, name: 'shizuku-release.apk' };
}

async function downloadApk(fetchImpl, url, timeoutMs) {
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': 'termux-code' },
    signal: AbortSignal.timeout?.(timeoutMs) ?? undefined,
  });
  if (!res || res.ok === false) throw new Error('download answered HTTP ' + (res?.status ?? 'error'));
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('downloaded file is not an APK');
  return buf;
}

async function waitFor(check, { waitMs, pollMs, onTick }) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= deadline) return false;
    if (onTick) await onTick();
    await sleep(Math.max(1, pollMs));
  }
}

/**
 * Detect and auto-fix all missing phone_control pieces, then run a real
 * read-only phone_control(current_app) check when a transport is ready.
 *
 * @returns {Promise<{skipped:boolean, actions:Array<{key:string,line:string,ok:boolean}>,
 *   lines:string[], ready:boolean, test:string|null, detection:object|null}>}
 */
export async function autoSetupPhone(opts = {}) {
  const env = opts.env ?? process.env;
  const home = opts.home ?? os.homedir();
  const run = opts.run ?? ((command, timeout = 8000) => runPhoneShell(command, { env, home, timeout }));
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const onLine = opts.onLine ?? (() => {});
  const waitInstallMs = opts.waitInstallMs ?? 120_000;
  const waitPairMs = opts.waitPairMs ?? 180_000;
  const pollMs = opts.pollMs ?? 1500;
  const pkgTimeoutMs = opts.pkgTimeoutMs ?? 180_000;
  const downloadTimeoutMs = opts.downloadTimeoutMs ?? 30_000;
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
      apkTried: false,
      rishInstallTried: false,
      wirelessOpened: false,
      pairingPrompted: false,
      permissionPrompted: false,
      readyNoted: false,
      downloadFailed: false,
      chromiumFailed: false,
      installFailed: false,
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

  // 2. Shizuku app: download official release APK and open the installer.
  const freshShizuku = !det.shizukuApp;
  const needsPairing = freshShizuku || !det.rishPresent;
  let downloadedApk = null;
  if (freshShizuku && !state.apkTried) {
    state.apkTried = true;
    say('shizuku-download', 'Shizuku app missing; downloading the official release APK');
    try {
      if (typeof fetchImpl !== 'function') throw new Error('no network fetch available');
      const apk = await resolveShizukuApk(fetchImpl, downloadTimeoutMs);
      const bytes = await downloadApk(fetchImpl, apk.url, downloadTimeoutMs);
      const downloadDir = path.join(home, '.termux-code', 'downloads');
      await fs.mkdir(downloadDir, { recursive: true });
      const apkFile = path.join(downloadDir, apk.name || 'shizuku-release.apk');
      await fs.writeFile(apkFile, bytes);
      downloadedApk = apkFile;
      if (det.termuxOpen) {
        const opened = await probeCmd(`termux-open ${shQuote(apkFile)}`, 15_000);
        if (!opened.ok) await probeCmd(`am start -a android.intent.action.VIEW -d ${shQuote('file://' + apkFile)} -t application/vnd.android.package-archive -f 0x10000000`, 15_000);
      } else {
        await probeCmd(`am start -a android.intent.action.VIEW -d ${shQuote('file://' + apkFile)} -t application/vnd.android.package-archive -f 0x10000000`, 15_000);
      }
      say('shizuku-install-tap', 'Tap Install on the Android Shizuku installer prompt.');
      const installed = await waitFor(
        async () => (await probeCmd(`pm path ${SHIZUKU_PACKAGE}`, 5000)).ok &&
          /package:/.test((await probeCmd(`pm path ${SHIZUKU_PACKAGE}`, 5000)).body || ''),
        { waitMs: waitInstallMs, pollMs },
      );
      if (installed) say('shizuku-installed', 'Shizuku app installed.');
      else {
        state.installFailed = true;
        say('shizuku-install-wait', 'Shizuku install not confirmed yet; tap Install on the prompt, then run /doctor.');
      }
      det = await detect({ env, home, run, prefix });
    } catch (err) {
      state.downloadFailed = true;
      say('shizuku-download-failed',
        `Shizuku APK download failed (${oneLine(err?.message || err, 120)}); offline or GitHub error, not retrying.`, false);
    }
  }

  det = await detect({ env, home, run, prefix });

  // 3. rish files: copy from Shizuku's export dir (or extract from APK),
  // patch PKG, place in ~ and wire PATH/env.
  const apkSources = [det.apkPath, downloadedApk].filter(Boolean);
  const tryInstallRish = async () => {
    if (det.rishAlive) return false;
    const source = await findRishSource(home, apkSources);
    if (!source) return false;
    const info = await installRishFiles({ home, env, source, prefix });
    state.rishInstallTried = true;
    if (source.kind === 'export') {
      say('rish-installed', 'rish files copied from the Shizuku export folder and wired into PATH.');
    } else {
      say('rish-installed', 'rish files extracted from the Shizuku app and wired into PATH.');
    }
    det = await detect({ env, home, run, prefix });
    det.rishFiles = info;
    return true;
  };

  if (det.shizukuApp && !det.rishAlive && !state.rishInstallTried) await tryInstallRish();
  if (det.shizukuApp && !det.rishAlive) {
    const promptPermission = () => {
      if (state.permissionPrompted) return;
      if (!/permission|denied|grant|authorize|allow|not allowed/i.test(String(det.rishProbe || ''))) return;
      state.permissionPrompted = true;
      say('shizuku-permission-tap', 'On phone tap: Allow all the time on the Shizuku prompt.');
    };

    if (!det.shizukuRunning && !state.wirelessOpened) {
      state.wirelessOpened = true;
      // Open the Android Wireless debugging screen so pairing is one tap.
      await probeCmd('am start -a android.settings.WIRELESS_DEBUGGING_SETTINGS', 10_000);
      // One short line: exactly the Android tap needed now.
      if (needsPairing) {
        state.pairingPrompted = true;
        say('shizuku-pair-tap', 'On phone tap: enable Wireless debugging, then in Shizuku tap Pairing and enter the 6-digit code.');
      } else {
        say('shizuku-start-tap', 'On phone tap: open Shizuku and tap Start (Wi-Fi on).');
      }
    }
    promptPermission();

    if (!state.readyNoted) {
      if (state.wirelessOpened && !det.shizukuRunning) {
        // Wait for the owner's one tap, then carry on automatically. Polls
        // also pick up an export/saved rish pair that appears meanwhile.
        const waited = await waitFor(
          async () => {
            det = await detect({ env, home, run, prefix });
            if (det.rishAlive) return true;
            promptPermission();
            if (!state.rishInstallTried) await tryInstallRish();
            return false;
          },
          { waitMs: waitPairMs, pollMs },
        );
        det = await detect({ env, home, run, prefix });
        if (!waited && !det.rishAlive) {
          say('shizuku-wait', 'Shizuku is not answering yet; finish the on-phone tap, then run /doctor.');
        } else if (det.rishAlive) {
          state.readyNoted = true;
          say('shizuku-ready', 'Shizuku is running with shell identity.');
        }
      } else {
        // Shizuku is already running: one real probe may show the permission
        // prompt; give it one short wait, then report ready.
        const waited = await waitFor(
          async () => {
            det = await detect({ env, home, run, prefix });
            if (det.rishAlive) return true;
            promptPermission();
            if (!state.rishInstallTried) await tryInstallRish();
            return false;
          },
          { waitMs: Math.min(waitPairMs, opts.waitAliveMs ?? 30_000), pollMs },
        );
        det = await detect({ env, home, run, prefix });
        if (det.rishAlive) {
          state.readyNoted = true;
          say('shizuku-ready', 'Shizuku is running with shell identity.');
        } else if (!waited && !state.permissionPrompted) {
          say('shizuku-wait', 'Shizuku is running but rish is not ready; finish the on-phone tap, then run /doctor.');
        }
      }
    }
  } else if (det.rishAlive && !state.readyNoted) {
    state.readyNoted = true;
    say('shizuku-ready', 'Shizuku is running with shell identity.');
  }

  det = await detect({ env, home, run, prefix });

  // 4. Real read-only phone_control test: list the front app.
  let testResult = null;
  if (det.rishAlive || det.adb) {
    const testFn = opts.testPhoneControl ?? (() => runPhoneControl({ action: 'current_app' }, {}, { env, home }));
    try {
      testResult = await testFn({ env, home, detection: det });
    } catch (err) {
      testResult = 'phone_control test failed: ' + oneLine(err?.message || err, 160);
    }
    const text = String(testResult ?? '');
    const failed = !text.trim() ||
      /phone_control is not set up|phone_control .* failed|No transport answered|not set up/i.test(text);
    if (failed) say('phone-test', 'phone_control test failed: ' + oneLine(text || 'no answer', 140), false);
    else say('phone-test', 'phone_control test: ' + oneLine(text, 140));
  }

  return {
    skipped: false,
    actions,
    lines: actions.map((a) => a.line),
    ready: Boolean(det.rishAlive || det.adb),
    test: testResult,
    detection: det,
  };
}
