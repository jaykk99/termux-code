/**
 * Phone auto-setup (2026-12-21): startup and /doctor install android-tools,
 * read the phone's wireless debugging port, pair when the owner gives the
 * pairing code, reconnect after a reboot, and never use Shizuku or download
 * an app. Tests use a fake phone shell runner and temp HOME only.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  autoSetupPhone, detectPhoneSetup, resetPhoneAutoSetupState,
  parseAdbMdnsServices, parseLocalLanHost, adbWirelessStateFile,
} from '../lib/phone-auto-setup.mjs';
import { SHIZUKU_FIX, ADB_FIX, phoneSetupRows } from '../lib/phone-setup.mjs';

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

const MDNS = [
  'List of discovered mdns services',
  'adb-abc123._adb-tls-connect._tcp. 192.168.1.5:41234',
  'adb-abc123._adb-tls-pairing._tcp. 192.168.1.5:37891',
].join('\n');

/** Fake phone shell for adb wireless debugging setup. */
function fakePhone({ chromium = false, adb = false, connected = false, wireless = false, paired = false } = {}) {
  const state = { calls: [], chromium, adb, connected, wireless, mdns: '', paired };
  const run = async (cmd) => {
    state.calls.push(cmd);
    if (cmd.startsWith('command -v chromium')) return { ok: state.chromium, body: state.chromium ? '/usr/bin/chromium' : '' };
    if (cmd.startsWith('command -v chromium-browser')) return { ok: false, body: '' };
    if (cmd === 'command -v adb') return { ok: state.adb, body: state.adb ? '/usr/bin/adb' : '' };
    if (cmd === 'command -v termux-open') return { ok: true, body: '/usr/bin/termux-open' };
    if (cmd === 'pkg install -y chromium') {
      if (state.pkgFails) return { ok: false, body: state.pkgFails };
      state.chromium = true;
      return { ok: true, body: 'Installing chromium...' };
    }
    if (cmd === 'pkg install -y android-tools') {
      if (state.adbPkgFails) return { ok: false, body: state.adbPkgFails };
      state.adb = true;
      return { ok: true, body: 'Installing android-tools...' };
    }
    if (cmd.startsWith('settings get global adb_wifi_enabled')) {
      return { ok: true, body: state.wireless ? '1' : '0' };
    }
    if (cmd.startsWith('settings get global adb_wifi_port')) return { ok: true, body: 'null' };
    if (cmd === 'adb mdns services') return { ok: true, body: state.mdns };
    if (cmd.startsWith('am start -a android.settings.WIRELESS_DEBUGGING_SETTINGS')) {
      state.wireless = true;
      return { ok: true, body: 'Starting: Intent' };
    }
    if (cmd.startsWith('adb pair ')) {
      if (state.pairFails) return { ok: false, body: state.pairFails };
      state.paired = cmd;
      return { ok: true, body: 'Successfully paired to 192.168.1.5:37891 [guid=adb-abc123]' };
    }
    if (cmd.startsWith('adb connect ')) {
      if (state.paired && !state.pairFails) state.connected = true;
      return state.connected
        ? { ok: true, body: 'connected to 192.168.1.5:41234' }
        : { ok: false, body: 'failed to connect to 192.168.1.5:41234' };
    }
    if (cmd.startsWith('adb disconnect ')) return { ok: true, body: '' };
    if (cmd === 'adb devices') {
      return {
        ok: true,
        body: state.connected
          ? 'List of devices attached\n192.168.1.5:41234\tdevice\n\n'
          : 'List of devices attached\n\n',
      };
    }
    if (cmd.startsWith('ip -4 route')) return { ok: true, body: '1.1.1.1 via 192.168.1.1 dev wlan0 src 192.168.1.5 uid 0' };
    return { ok: true, body: '' };
  };
  return { state, run };
}

describe('adb wireless helpers', () => {
  it('parses connect and pairing endpoints from adb mdns services', () => {
    assert.deepEqual(parseAdbMdnsServices(MDNS), {
      connect: [{ host: '192.168.1.5', port: 41234 }],
      pairing: [{ host: '192.168.1.5', port: 37891 }],
    });
    assert.deepEqual(parseAdbMdnsServices('List of discovered mdns services\n'), { connect: [], pairing: [] });
  });

  it('parses the local LAN host from ip route/addr', () => {
    assert.equal(parseLocalLanHost('1.1.1.1 via 192.168.1.1 dev wlan0 src 192.168.1.5 uid 0'), '192.168.1.5');
    assert.equal(parseLocalLanHost('inet 10.0.0.7/24 brd 10.0.0.255 scope global wlan0'), '10.0.0.7');
    assert.equal(parseLocalLanHost(''), null);
  });
});

describe('phone auto-setup — full missing environment', () => {
  it('installs chromium and android-tools, asks only for the pairing code, pairs, connects and tests phone_control', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone();
    const lines = [];
    let prompts = 0;
    const result = await autoSetupPhone({
      env, home, run,
      onLine: (line) => lines.push(line),
      askPairing: async () => {
        prompts += 1;
        state.mdns = MDNS;
        return '654321';
      },
      testPhoneControl: async () => 'Current app: com.android.launcher3 (Launcher)',
      waitPairMs: 120, pollMs: 2, pkgTimeoutMs: 100,
    });

    assert.equal(result.skipped, false);
    assert.equal(result.ready, true);
    assert.equal(prompts, 1, 'asked once for the pairing code');
    assert.match(result.test, /Current app: com\.android\.launcher3/);
    assert.ok(state.calls.includes('pkg install -y chromium'));
    assert.ok(state.calls.includes('pkg install -y android-tools'));
    assert.ok(state.calls.some((c) => c.startsWith('adb pair ') && c.includes('192.168.1.5:37891') && c.includes('654321')));
    assert.ok(state.calls.some((c) => c.startsWith('adb connect ') && c.includes('192.168.1.5:41234')));

    const text = lines.join('\n');
    assert.match(text, /Installing chromium with pkg install -y chromium/);
    assert.match(text, /Chromium installed/);
    assert.match(text, /Installing android-tools with pkg install -y android-tools/);
    assert.match(text, /android-tools installed; adb is ready/);
    assert.match(text, /turn on Wireless debugging, then give the pairing code/);
    assert.match(text, /Paired with this phone over wireless debugging/);
    assert.match(text, /phone_control connected over adb at 192\.168\.1\.5:41234/);
    assert.match(text, /phone_control test: Current app/);
    assert.ok(lines.every((l) => !l.includes('\n') && l.length <= 220), 'one short line per action');
    assert.doesNotMatch(text, /Shizuku|rish|APK|termux-open|download/i);
    assert.ok(!state.calls.some((c) => c.startsWith('termux-open ')), 'no app download/install');
    const saved = JSON.parse(await readFile(adbWirelessStateFile(home), 'utf8'));
    assert.equal(saved.host, '192.168.1.5');
    assert.equal(saved.connectPort, 41234);
  });

  it('uses a pairing code and address from ~/.termux-code/adb-pairing-code', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone({ chromium: true, adb: true, wireless: true });
    await mkdir(path.join(home, '.termux-code'), { recursive: true });
    await writeFile(path.join(home, '.termux-code', 'adb-pairing-code'), '111222 192.168.1.5:37891\n');
    state.mdns = MDNS;
    const result = await autoSetupPhone({
      env, home, run, allowPrompt: false,
      testPhoneControl: async () => 'Current app: com.android.settings',
      waitPairMs: 40, pollMs: 2,
    });
    assert.equal(result.ready, true);
    assert.ok(state.calls.some((c) => c.startsWith('adb pair ') && c.includes('111222')));
    assert.doesNotMatch(result.lines.join('\n'), /turn on Wireless debugging/);
  });

  it('reconnects by itself after a reboot from the saved link, without pairing or prompting', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone({ chromium: true, adb: true, connected: false, paired: true });
    await mkdir(path.join(home, '.termux-code'), { recursive: true });
    await writeFile(adbWirelessStateFile(home), JSON.stringify({ host: '192.168.1.5', connectPort: 41234 }));
    let prompts = 0;
    const result = await autoSetupPhone({
      env, home, run,
      askPairing: async () => { prompts += 1; return '999999'; },
      testPhoneControl: async () => 'Current app: com.android.launcher3',
      waitPairMs: 40, pollMs: 2,
    });
    assert.equal(result.ready, true);
    assert.equal(prompts, 0, 'no pairing prompt when a saved link reconnects');
    assert.ok(!state.calls.some((c) => c.startsWith('adb pair ')));
    assert.ok(state.calls.some((c) => c.startsWith('adb connect ') && c.includes('192.168.1.5:41234')));
    assert.match(result.lines.join('\n'), /phone_control connected over adb at 192\.168\.1\.5:41234/);
  });
});

describe('phone auto-setup — already installed and failure cases', () => {
  it('already connected: no install, no screen open, no prompt, real read-only test', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone({ chromium: true, adb: true, connected: true, wireless: true });
    state.mdns = MDNS;
    let prompts = 0;
    const result = await autoSetupPhone({
      env, home, run,
      askPairing: async () => { prompts += 1; return '123456'; },
      testPhoneControl: async () => 'Current app: com.android.settings',
      waitPairMs: 20, pollMs: 2,
    });
    assert.equal(result.ready, true);
    assert.equal(prompts, 0);
    assert.ok(!state.calls.includes('pkg install -y chromium'));
    assert.ok(!state.calls.includes('pkg install -y android-tools'));
    assert.ok(!state.calls.some((c) => c.includes('WIRELESS_DEBUGGING_SETTINGS')));
    assert.match(result.lines.join('\n'), /phone_control test: Current app: com\.android\.settings/);
  });

  it('chromium offline/repo failure prints one clear line and does not loop on the next call', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone({ chromium: false, adb: true, connected: true, wireless: true });
    state.pkgFails = 'Could not resolve host: offline repo error';
    const opts = {
      env, home, run, allowPrompt: false,
      testPhoneControl: async () => 'Current app: com.android.launcher3',
      waitPairMs: 20, pollMs: 2, pkgTimeoutMs: 50,
    };
    const first = await autoSetupPhone(opts);
    assert.equal(state.calls.filter((c) => c === 'pkg install -y chromium').length, 1);
    assert.match(first.lines.join('\n'), /Chromium install failed \(Could not resolve host: offline repo error\); offline or repo error, not retrying\./);
    assert.equal(first.actions.find((a) => a.key === 'chromium-failed').ok, false);

    const second = await autoSetupPhone(opts);
    assert.equal(state.calls.filter((c) => c === 'pkg install -y chromium').length, 1, 'second call must not loop the install');
    assert.ok(!second.lines.some((l) => /chromium/i.test(l)));
    assert.match(second.lines.join('\n'), /phone_control test: Current app/);
  });

  it('android-tools failure prints one clear line and does not loop', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone({ chromium: true, adb: false });
    state.adbPkgFails = 'Could not resolve host: offline repo error';
    const opts = { env, home, run, allowPrompt: false, waitPairMs: 10, pollMs: 2, pkgTimeoutMs: 50 };
    const first = await autoSetupPhone(opts);
    assert.equal(state.calls.filter((c) => c === 'pkg install -y android-tools').length, 1);
    assert.match(first.lines.join('\n'), /android-tools install failed \(Could not resolve host: offline repo error\); offline or repo error, not retrying\./);
    const second = await autoSetupPhone(opts);
    assert.equal(state.calls.filter((c) => c === 'pkg install -y android-tools').length, 1);
    assert.equal(first.ready, false);
    assert.equal(second.ready, false);
  });

  it('bad pairing code prints one clear line and carries on', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone({ chromium: true, adb: true, wireless: true });
    state.mdns = MDNS;
    state.pairFails = 'Failed: Wrong password or pairing code';
    const result = await autoSetupPhone({
      env, home, run, pairingCode: '000000', allowPrompt: false,
      testPhoneControl: async () => 'phone_control is not set up: no transport answered',
      waitPairMs: 10, pollMs: 2,
    });
    assert.equal(result.ready, false);
    assert.match(result.lines.join('\n'), /adb pair failed \(Failed: Wrong password or pairing code\)/);
    assert.ok(!result.lines.some((l) => /Shizuku|rish/i.test(l)));
  });

  it('wireless off with no code opens the screen once, prints one short line, and carries on', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone({ chromium: true, adb: true, wireless: false });
    const result = await autoSetupPhone({
      env, home, run, allowPrompt: false,
      testPhoneControl: async () => 'phone_control is not set up: no transport answered',
      waitPairMs: 10, pollMs: 2,
    });
    assert.equal(result.ready, false);
    assert.equal(state.calls.filter((c) => c.includes('WIRELESS_DEBUGGING_SETTINGS')).length, 1);
    assert.match(result.lines.join('\n'), /turn on Wireless debugging, then give the pairing code/);
    const second = await autoSetupPhone({ env, home, run, allowPrompt: false, waitPairMs: 10, pollMs: 2,
      testPhoneControl: async () => 'phone_control is not set up: no transport answered' });
    assert.equal(state.calls.filter((c) => c.includes('WIRELESS_DEBUGGING_SETTINGS')).length, 1, 'screen not reopened in a loop');
    assert.ok(result.lines.concat(second.lines).every((l) => !l.includes('\n') && l.length <= 220));
  });

  it('skips in silence outside Termux and never shells out', async (t) => {
    const home = await makeHome(t);
    let called = 0;
    const result = await autoSetupPhone({
      env: { HOME: home }, home,
      run: async () => { called++; throw new Error('must not run'); },
    });
    assert.equal(result.skipped, true);
    assert.equal(called, 0);
    assert.deepEqual(result.lines, []);
  });
});

describe('phone auto-setup — detection and doctor wording', () => {
  it('reports chromium, adb, wireless state and connected devices', async (t) => {
    const home = await makeHome(t);
    const env = termuxEnv(home);
    const { state, run } = fakePhone();
    const missing = await detectPhoneSetup({ env, home, run });
    assert.equal(missing.termux, true);
    assert.equal(missing.chromium, false);
    assert.equal(missing.adb, false);
    assert.equal(missing.adbReady, false);

    state.chromium = true;
    state.adb = true;
    state.wireless = true;
    state.connected = true;
    state.mdns = MDNS;
    const found = await detectPhoneSetup({ env, home, run });
    assert.equal(found.chromium, true);
    assert.equal(found.adb, true);
    assert.equal(found.wirelessEnabled, true);
    assert.equal(found.connectPort, 41234);
    assert.equal(found.pairingPort, 37891);
    assert.equal(found.adbReady, true);

    const outside = await detectPhoneSetup({ env: { HOME: home }, home, run: async () => { throw new Error('must not probe'); } });
    assert.equal(outside.termux, false);
    assert.equal(outside.chromium, false);
  });

  it('fix lines are one plain line and never mention Shizuku or an app install', () => {
    for (const line of [ADB_FIX, SHIZUKU_FIX]) {
      assert.ok(!line.includes('\n'));
      assert.match(line, /auto-runs on startup and \/doctor/);
      assert.doesNotMatch(line, /Shizuku|rish|install.*app/i);
      assert.doesNotMatch(line, /^1\./m);
    }
  });

  it('phoneSetupRows points missing pieces at auto-setup and shows adb ready when connected', async () => {
    const rows = await phoneSetupRows({
      run: async () => ({ ok: false, body: '' }),
      env: { PREFIX: '/data/data/com.termux/files/usr' },
      home: '/data/data/com.termux/files/home',
    });
    const text = rows.map((r) => `${r.label} ${r.hint || ''}`).join('\n');
    assert.match(text, /auto-runs on startup and \/doctor/);
    assert.match(text, /chromium auto-installs/);
    assert.match(text, /adb not installed/);
    assert.match(text, /pkg install -y android-tools/);
    assert.doesNotMatch(text, /Shizuku|rish/i);

    const okRows = await phoneSetupRows({
      run: async (cmd) => {
        if (cmd === 'command -v adb') return { ok: true, body: '/usr/bin/adb' };
        if (cmd === 'settings get global adb_wifi_enabled') return { ok: true, body: '1' };
        if (cmd === 'adb devices') return { ok: true, body: 'List of devices attached\n192.168.1.5:41234\tdevice\n' };
        return { ok: true, body: '/usr/bin/x' };
      },
      env: { PREFIX: '/data/data/com.termux/files/usr' },
      home: '/data/data/com.termux/files/home',
    });
    assert.ok(okRows.some((r) => r.level === 'ok' && /adb installed/.test(r.label)));
    assert.ok(okRows.some((r) => r.level === 'ok' && /Wireless debugging is on/.test(r.label)));
    assert.ok(okRows.some((r) => r.level === 'ok' && /phone_control ready via adb \(192\.168\.1\.5:41234\)/.test(r.label)));
    assert.ok(okRows.every((r) => !/Shizuku|rish/i.test(r.label + (r.hint || ''))));
  });
});
