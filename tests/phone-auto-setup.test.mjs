/**
 * Phone auto-setup (2026-12-21): startup and /doctor fix missing
 * phone_control pieces instead of printing a manual. Tests use a fake phone
 * environment (injected shell runner, fake fetch/APK, temp HOME) — no real
 * Shizuku, Termux, package manager or network.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  autoSetupPhone, detectPhoneSetup, resetPhoneAutoSetupState, SHIZUKU_PACKAGE,
  SHIZUKU_RELEASE_API, findRishExportFiles,
} from '../lib/phone-auto-setup.mjs';
import { SHIZUKU_FIX, phoneSetupRows } from '../lib/phone-setup.mjs';

const APK_BYTES = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(2048, 7)]);
const RISH_SCRIPT = '#!/system/bin/sh\n# test rish\nexport RISH_APPLICATION_ID="PKG"\nexec app_process "$@"\n';

async function makeHome(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-phone-auto-'));
  t.after(async () => {
    resetPhoneAutoSetupState(dir);
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function termuxEnv(home) {
  return {
    HOME: home,
    PREFIX: path.join(home, 'usr'),
    TERMUX_VERSION: '0.118.1',
    PATH: process.env.PATH || '/usr/bin:/bin',
  };
}

async function writeExport(home) {
  const dir = path.join(home, 'storage', 'downloads', 'shizuku');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'rish'), RISH_SCRIPT);
  await writeFile(path.join(dir, 'rish_shizuku.dex'), Buffer.from('DEXBYTES'));
  return dir;
}

/** Fake phone shell covering the probes and actions auto-setup uses. */
function fakePhone({ chromium = false, app = false, running = false, rishAlive = false } = {}) {
  const state = {
    calls: [], chromium, app, running, wireless: false,
    permissionShown: false, rishAlive, apkOpened: false,
  };
  const run = async (cmd) => {
    state.calls.push(cmd);
    if (cmd.startsWith('command -v chromium')) return { ok: state.chromium, body: state.chromium ? '/usr/bin/chromium' : '' };
    if (cmd.startsWith('command -v chromium-browser')) return { ok: false, body: '' };
    if (cmd === 'command -v adb') return { ok: false, body: '' };
    if (cmd === 'command -v rish') return { ok: false, body: '' };
    if (cmd === 'command -v termux-open') return { ok: true, body: '/usr/bin/termux-open' };
    if (cmd === 'pkg install -y chromium') {
      if (state.pkgFails) return { ok: false, body: state.pkgFails };
      state.chromium = true;
      return { ok: true, body: 'Installing chromium...' };
    }
    if (cmd.startsWith(`pm path ${SHIZUKU_PACKAGE}`)) {
      return state.app
        ? { ok: true, body: 'package:/data/app/moe.shizuku/base.apk' }
        : { ok: false, body: '' };
    }
    if (cmd.startsWith('termux-open ')) {
      state.app = true;
      state.apkOpened = true;
      return { ok: true, body: '' };
    }
    if (cmd.startsWith('am start -a android.settings.WIRELESS_DEBUGGING_SETTINGS')) {
      state.wireless = true;
      return { ok: true, body: 'Starting: Intent' };
    }
    if (cmd.startsWith('ps -A')) {
      return { ok: true, body: state.running ? 'u0_a100 1234 1 shizuku_server' : '' };
    }
    if (cmd.includes('-c id')) {
      if (!state.wireless && !state.running) return { ok: false, body: 'Shizuku is not running' };
      if (state.wireless && !state.permissionShown) {
        state.permissionShown = true;
        return { ok: false, body: 'Permission denied: grant Shizuku access' };
      }
      state.running = true;
      state.rishAlive = true;
      return { ok: true, body: 'uid=2000(shell) gid=2000(shell)' };
    }
    return { ok: true, body: '' };
  };
  return { state, run };
}

function fakeFetch(state) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === SHIZUKU_RELEASE_API) {
      return {
        ok: true, status: 200,
        json: async () => ({
          assets: [
            { name: 'shizuku-v13.6.0.r1086.2650830c-release.apk', browser_download_url: 'https://example.test/shizuku.apk' },
            { name: 'shizuku-debug.apk', browser_download_url: 'https://example.test/shizuku-debug.apk' },
          ],
        }),
      };
    }
    return {
      ok: true, status: 200,
      arrayBuffer: async () => APK_BYTES.buffer.slice(APK_BYTES.byteOffset, APK_BYTES.byteOffset + APK_BYTES.byteLength),
    };
  };
  return { calls, fetchImpl };
}

describe('phone auto-setup — full missing environment', () => {
  it('auto-installs chromium, Shizuku APK, rish, opens Wireless debugging, waits for taps, and runs phone_control', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const exportDir = await writeExport(home);
    const { state, run } = fakePhone();
    const fetcher = fakeFetch(state);
    const tested = [];
    const lines = [];
    const result = await autoSetupPhone({
      env, home, run, fetchImpl: fetcher.fetchImpl,
      onLine: (line) => lines.push(line),
      testPhoneControl: async () => { tested.push(true); return 'Current app: com.android.launcher3 (Launcher)'; },
      waitInstallMs: 80, waitPairMs: 120, waitAliveMs: 60, pollMs: 2, pkgTimeoutMs: 100,
    });

    assert.equal(result.skipped, false);
    assert.equal(result.ready, true);
    assert.equal(tested.length, 1, 'real read-only phone_control test ran after setup');
    assert.match(result.test, /Current app: com\.android\.launcher3/);
    assert.ok(state.calls.includes('pkg install -y chromium'), 'plain pkg install ran');
    assert.ok(state.calls.some((c) => c.startsWith('termux-open ')), 'downloaded APK opened with termux-open');
    assert.ok(state.calls.some((c) => c.includes('WIRELESS_DEBUGGING_SETTINGS')), 'Wireless debugging screen opened with am start');
    assert.equal(state.apkOpened, true);
    assert.equal(state.wireless, true);

    const text = lines.join('\n');
    assert.match(text, /Installing chromium with pkg install -y chromium/);
    assert.match(text, /Chromium installed/);
    assert.match(text, /downloading the official release APK/);
    assert.match(text, /Tap Install on the Android Shizuku installer prompt/);
    assert.match(text, /Shizuku app installed/);
    assert.match(text, /rish files copied from the Shizuku export folder and wired into PATH/);
    assert.match(text, /enable Wireless debugging, then in Shizuku tap Pairing and enter the 6-digit code/);
    assert.match(text, /Allow all the time on the Shizuku prompt/);
    assert.match(text, /Shizuku is running with shell identity/);
    assert.match(text, /phone_control test: Current app/);
    assert.ok(lines.every((l) => !l.includes('\n') && l.length <= 220), 'one short line per action');
    assert.doesNotMatch(text, /Install the Shizuku app \(Play Store|1\. Install|export rish|rish_shizuku\.dex|step-by-step/);

    // rish files copied from the export dir, patched, and permissions exact
    assert.equal(await findRishExportFiles(home).then((x) => x.dir), exportDir);
    const rish = await readFile(path.join(home, 'rish'), 'utf8');
    assert.match(rish, /com\.termux/);
    assert.doesNotMatch(rish, /\bPKG\b/);
    assert.equal(await readFile(path.join(home, 'rish_shizuku.dex'), 'utf8'), 'DEXBYTES');
    assert.equal((await stat(path.join(home, 'rish'))).mode & 0o777, 0o700);
    assert.equal((await stat(path.join(home, 'rish_shizuku.dex'))).mode & 0o777, 0o400);

    // PATH/env wired without the owner editing shell files
    const wrapper = path.join(env.PREFIX, 'bin', 'rish');
    assert.equal((await stat(wrapper)).mode & 0o777, 0o700);
    assert.match(await readFile(wrapper, 'utf8'), new RegExp(path.join(home, 'rish').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(env.TERMUX_CODE_RISH, path.join(home, 'rish'));
    assert.equal(env.RISH_APPLICATION_ID, 'com.termux');
    assert.ok(env.PATH.startsWith(path.join(env.PREFIX, 'bin') + ':'));
    assert.match(await readFile(path.join(home, '.bashrc'), 'utf8'), /termux-code phone setup \(auto\)/);
    assert.match(await readFile(path.join(home, '.profile'), 'utf8'), /phone-env\.sh/);
  });
});

describe('phone auto-setup — already installed cases', () => {
  it('copies rish from the export dir and tests phone_control without reinstalling anything', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    await writeExport(home);
    const { state, run } = fakePhone({ chromium: true, app: true, running: true, rishAlive: false });
    let fetched = 0;
    const fetchImpl = async () => { fetched++; throw new Error('network must not be used'); };
    const result = await autoSetupPhone({
      env, home, run, fetchImpl,
      testPhoneControl: async () => 'Current app: com.android.settings',
      waitPairMs: 50, waitAliveMs: 20, pollMs: 2,
    });
    assert.equal(fetched, 0, 'no APK download when Shizuku is already installed');
    assert.ok(!state.calls.includes('pkg install -y chromium'));
    assert.ok(!state.calls.some((c) => c.startsWith('termux-open ')));
    assert.ok(!state.calls.some((c) => c.includes('WIRELESS_DEBUGGING_SETTINGS')));
    const text = result.lines.join('\n');
    assert.match(text, /rish files copied from the Shizuku export folder/);
    assert.match(text, /Shizuku is running with shell identity/);
    assert.match(text, /phone_control test: Current app: com\.android\.settings/);
    assert.ok(!/Wireless debugging|Tap Install|Pairing/.test(text), 'no tap line when already running');
  });

  it('chromium offline/repo failure prints one clear line and does not loop on the next call', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    await writeFile(path.join(home, 'rish'), '#!/system/bin/sh\n');
    await chmod(path.join(home, 'rish'), 0o700);
    const { state, run } = fakePhone({ chromium: false, app: true, running: true, rishAlive: true });
    state.pkgFails = 'Could not resolve host: offline repo error';
    const opts = {
      env, home, run, fetchImpl: async () => { throw new Error('no network'); },
      testPhoneControl: async () => 'Current app: com.android.launcher3',
      waitPairMs: 20, waitAliveMs: 20, pollMs: 2, pkgTimeoutMs: 50,
    };
    const first = await autoSetupPhone(opts);
    const pkgCalls = state.calls.filter((c) => c === 'pkg install -y chromium').length;
    assert.equal(pkgCalls, 1);
    assert.match(first.lines.join('\n'), /Chromium install failed \(Could not resolve host: offline repo error\); offline or repo error, not retrying\./);
    assert.equal(first.actions.find((a) => a.key === 'chromium-failed').ok, false);

    const second = await autoSetupPhone(opts);
    assert.equal(state.calls.filter((c) => c === 'pkg install -y chromium').length, 1, 'second call must not loop the install');
    assert.ok(!second.lines.some((l) => /chromium/i.test(l)));
    assert.match(second.lines.join('\n'), /phone_control test: Current app/);
  });

  it('offline Shizuku APK download prints one clear line, no installer call, and does not loop', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone({ chromium: true, app: false });
    let fetchCalls = 0;
    const fetchImpl = async () => { fetchCalls++; throw new Error('getaddrinfo ENOTFOUND'); };
    const opts = {
      env, home, run, fetchImpl,
      testPhoneControl: async () => 'Current app: none',
      waitInstallMs: 20, waitPairMs: 20, pollMs: 2,
    };
    const first = await autoSetupPhone(opts);
    assert.match(first.lines.join('\n'), /Shizuku APK download failed \(getaddrinfo ENOTFOUND\); offline or GitHub error, not retrying\./);
    assert.ok(!state.calls.some((c) => c.startsWith('termux-open ')));
    assert.ok(!state.calls.some((c) => c.includes('WIRELESS_DEBUGGING_SETTINGS')));
    assert.equal(first.ready, false);
    const callsAfterFirst = fetchCalls;
    const second = await autoSetupPhone(opts);
    assert.equal(fetchCalls, callsAfterFirst, 'second call must not loop the APK download');
    assert.ok(!second.lines.some((l) => /download failed/i.test(l)));
  });

  it('skips in silence outside Termux and never shells out', async (t) => {
    const home = await makeHome(t);
    let called = 0;
    const result = await autoSetupPhone({
      env: { HOME: home }, home,
      run: async () => { called++; throw new Error('must not run'); },
      fetchImpl: async () => { throw new Error('must not fetch'); },
    });
    assert.equal(result.skipped, true);
    assert.equal(called, 0);
    assert.deepEqual(result.lines, []);
  });
});



describe('phone auto-setup — detection', () => {
  it('reports missing chromium, Shizuku app/running and rish from a fake phone', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone({ chromium: false, app: false, running: false, rishAlive: false });
    const missing = await detectPhoneSetup({ env, home, run });
    assert.equal(missing.termux, true);
    assert.equal(missing.chromium, false);
    assert.equal(missing.shizukuApp, false);
    assert.equal(missing.shizukuRunning, false);
    assert.equal(missing.rishPresent, false);
    assert.equal(missing.rishAlive, false);

    const exportDir = await writeExport(home);
    state.chromium = true;
    state.app = true;
    state.running = true;
    state.wireless = true;
    state.rishAlive = true;
    const found = await detectPhoneSetup({ env, home, run });
    assert.equal(found.chromium, true);
    assert.equal(found.shizukuApp, true);
    assert.equal(found.shizukuRunning, true);
    assert.equal(found.rishExport.dir, exportDir);

    const outside = await detectPhoneSetup({ env: { HOME: home }, home, run: async () => { throw new Error('must not probe'); } });
    assert.equal(outside.termux, false);
    assert.equal(outside.chromium, false);
  });
});

describe('phone auto-setup — rish extraction fallback', () => {
  it('extracts rish + dex from the Shizuku APK when no export folder exists', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { deflateRawSync } = await import('node:zlib');
    const mkZip = (entries) => {
      const locals = [];
      const centrals = [];
      let offset = 0;
      for (const [name, content] of Object.entries(entries)) {
        const data = Buffer.from(content);
        const comp = deflateRawSync(data);
        const nameBuf = Buffer.from(name);
        const local = Buffer.alloc(30 + nameBuf.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(comp.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(local, 30);
        const central = Buffer.alloc(46 + nameBuf.length);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(comp.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        nameBuf.copy(central, 46);
        locals.push(local, comp);
        centrals.push(central);
        offset += local.length + comp.length;
      }
      const centralBuf = Buffer.concat(centrals);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(centrals.length, 8);
      eocd.writeUInt16LE(centrals.length, 10);
      eocd.writeUInt32LE(centralBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...locals, centralBuf, eocd]);
    };
    const apkPath = path.join(home, 'shizuku.apk');
    await writeFile(apkPath, mkZip({ 'assets/rish': RISH_SCRIPT, 'assets/rish_shizuku.dex': 'APKDEX' }));
    const { state, run } = fakePhone({ chromium: true, app: true, running: true });
    state.running = true;
    state.wireless = true;
    state.permissionShown = true;
    state.rishAlive = false;
    const origRun = run;
    const wrappedRun = async (cmd) => {
      if (cmd.startsWith(`pm path ${SHIZUKU_PACKAGE}`)) return { ok: true, body: `package:${apkPath}` };
      return origRun(cmd);
    };
    const result = await autoSetupPhone({
      env, home, run: wrappedRun,
      testPhoneControl: async () => 'Current app: com.android.launcher3',
      waitPairMs: 30, waitAliveMs: 30, pollMs: 2,
    });
    assert.equal(result.ready, true);
    assert.match(result.lines.join('\n'), /rish files extracted from the Shizuku app and wired into PATH/);
    assert.match(await readFile(path.join(home, 'rish'), 'utf8'), /com\.termux/);
    assert.equal(await readFile(path.join(home, 'rish_shizuku.dex'), 'utf8'), 'APKDEX');
    assert.ok(!state.calls.some((c) => c.includes('WIRELESS_DEBUGGING_SETTINGS')), 'already running: no pairing screen');
  });
});

describe('phone setup wording stays short', () => {
  it('SHIZUKU_FIX is one plain line, not the whole manual', () => {
    assert.ok(!SHIZUKU_FIX.includes('\n'));
    assert.match(SHIZUKU_FIX, /auto-runs on startup and \/doctor/);
    assert.doesNotMatch(SHIZUKU_FIX, /^1\./m);
  });

  it('phoneSetupRows points missing pieces at auto-setup, not a manual list', async () => {
    const rows = await phoneSetupRows({
      run: async () => ({ ok: false, body: '' }),
      env: { PREFIX: '/data/data/com.termux/files/usr' },
      home: '/data/data/com.termux/files/home',
    });
    const text = rows.map((r) => `${r.label} ${r.hint || ''}`).join('\n');
    assert.match(text, /auto-runs on startup and \/doctor/);
    assert.match(text, /chromium auto-installs/);
    assert.doesNotMatch(text, /Pair device with pairing code|import|Export files|1\. Install/);
  });
});
