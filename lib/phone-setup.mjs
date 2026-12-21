/**
 * Phone setup detection + plain-words fix lines.
 *
 * Two separate installs make Android features work, and confusing them is
 * the number one "device tool does nothing" cause:
 *   1. the Termux:API Android app (holds Android permissions), and
 *   2. the termux-api package inside Termux (`pkg install -y termux-api`,
 *      provides the termux-* commands).
 * They must come from the same source as Termux itself (F-Droid Termux
 * needs F-Droid Termux:API; Play Termux needs Play Termux:API).
 *
 * Seeing/tapping other apps uses adb over the phone's own wireless
 * debugging from inside Termux (shell identity, no root, no extra app).
 * Auto-setup installs android-tools, pairs when the owner gives the
 * pairing code, and reconnects after a reboot. Every check here names
 * the exact tap/command that fixes it. Nothing here installs anything or
 * grants a permission by itself.
 */

export const TERMUX_API_PACKAGE_FIX =
  'Next: run `pkg install -y termux-api` in Termux, then retry. That installs the termux-* commands.';
export const TERMUX_API_APP_FIX =
  'Next: install the "Termux:API" app from the SAME place you got Termux (F-Droid Termux needs F-Droid Termux:API; Play Termux needs Play Termux:API), open it once, then in Android Settings > Apps > Termux:API > Permissions grant what the action needs (camera, microphone, SMS, contacts, notifications). First use of a command may prompt and fail once; grant, then retry.';
export const TERMUX_API_MISSING_FIX =
  'Install both halves: (1) the Termux:API app from the same source as Termux (F-Droid or Play, they must match), open it once; (2) in Termux run: pkg install -y termux-api. Then grant permissions in Android Settings > Apps > Termux:API > Permissions.';
export const STORAGE_FIX =
  'Next: run `termux-setup-storage` in Termux and tap Allow. That links ~/storage to shared storage (Downloads, DCIM, etc.).';
export const ADB_FIX =
  'Next: setup auto-runs on startup and /doctor, installs android-tools, and connects adb wireless debugging; turn on Wireless debugging and give the pairing code when asked.';
// Legacy export kept for old callers; phone_control no longer uses Shizuku.
export const SHIZUKU_FIX = ADB_FIX;

function parseAdbDeviceLines(stdout) {
  const devices = [];
  for (const line of String(stdout || '').split('\n')) {
    const m = /^(\S+)\s+(device|unauthorized|offline|recovery|sideload|bootloader|no permissions.*)$/.exec(line.trim());
    if (m) devices.push({ serial: m[1], state: m[2].startsWith('no permissions') ? 'no permissions' : m[2] });
  }
  return devices;
}

export function isTermuxEnv(env = process.env, home = '') {
  return Boolean(
    (env.PREFIX && env.PREFIX.includes('com.termux')) ||
    env.TERMUX_VERSION ||
    (home && home.includes('com.termux')),
  );
}

/**
 * Phone rows for /doctor. `run(command)` is doctor's shell runner:
 * resolves {ok, body}. Kept injectable so tests stub every probe.
 */
export async function phoneSetupRows({ run, env = process.env, home = '' } = {}) {
  const rows = [];
  const add = (level, label, hint) => rows.push({ level, label, hint: hint || null });
  if (!isTermuxEnv(env, home) && env.TERMUX_CODE_PHONE_CHECKS !== '1') {
    add('skip', 'phone checks skipped (not running inside Termux on Android)');
    return rows;
  }
  const probe = async (command) => {
    try { return await run(command); } catch (err) { return { ok: false, body: err.message }; }
  };
  const has = async (cmd) => (await probe(`command -v ${cmd}`)).ok;

  const apiPkg = await has('termux-battery-status');
  add(apiPkg ? 'ok' : 'warn',
    apiPkg ? 'termux-api package installed (termux-* commands found)' : 'termux-api package not installed',
    apiPkg ? null : TERMUX_API_PACKAGE_FIX);

  // App presence: `pm path` is the only probe an unprivileged Termux UID
  // can attempt; on some phones pm is absent or refuses, so a negative
  // here is "could not confirm", never a hard claim the app is missing.
  const pmApi = await probe('pm path com.termux.api');
  const apiApp = pmApi.ok && /package:/.test(pmApi.body || '');
  add(apiApp ? 'ok' : 'warn',
    apiApp ? 'Termux:API app installed' : 'Termux:API app not confirmed',
    apiApp ? null : TERMUX_API_APP_FIX);

  const storage = await probe('test -d "$HOME/storage"');
  add(storage.ok ? 'ok' : 'warn',
    storage.ok ? 'shared storage linked (~/storage)' : 'shared storage not linked',
    storage.ok ? null : STORAGE_FIX);

  const adb = await has('adb');
  add(adb ? 'ok' : 'warn',
    adb ? 'adb installed (wireless debugging phone control)' : 'adb not installed yet',
    adb ? null : 'Next: pkg install -y android-tools; setup auto-runs on startup and /doctor and installs it.');
  if (adb) {
    const wireless = await probe('settings get global adb_wifi_enabled');
    const wirelessOn = /^1\b/.test(String(wireless.body || '').trim());
    add(wirelessOn ? 'ok' : 'warn',
      wirelessOn ? 'Wireless debugging is on' : 'Wireless debugging is off or unreadable',
      wirelessOn ? null : 'Next: turn on Wireless debugging on the phone and give the pairing code when asked; setup carries on automatically.');
    const devices = await probe('adb devices');
    const rows = parseAdbDeviceLines(devices.body || '');
    const ready = rows.find((d) => d.state === 'device');
    if (ready) {
      add('ok', `phone_control ready via adb (${ready.serial})`);
    } else {
      const bad = rows.find((d) => d.state === 'unauthorized' || d.state === 'offline');
      add('warn',
        bad ? `adb device not usable (${bad.serial} ${bad.state})` : 'phone_control not connected over adb yet',
        bad?.state === 'unauthorized'
          ? 'Next: tap Allow on the phone debugging prompt, or pair again with the code from Wireless debugging; setup auto-runs on startup and /doctor.'
          : ADB_FIX);
    }
  }

  const chromium = (await has('chromium')) || (await has('chromium-browser'));
  add(chromium ? 'ok' : 'skip',
    chromium ? 'chromium installed (browser tool can drive pages)' : 'chromium not installed (browser tool falls back to text fetch)',
    chromium ? null : 'Next: chromium auto-installs with pkg install -y chromium on startup and /doctor.');
  return rows;
}
