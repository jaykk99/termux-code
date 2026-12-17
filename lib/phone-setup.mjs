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
 * Seeing/tapping other apps needs a third piece: Shizuku + rish (shell
 * identity, no root), or self-ADB wireless debugging as the fallback.
 * Every check here names the exact tap/command that fixes it. Nothing
 * here installs anything or grants a permission by itself.
 */

export const TERMUX_API_PACKAGE_FIX =
  'Next: run `pkg install -y termux-api` in Termux, then retry. That installs the termux-* commands.';
export const TERMUX_API_APP_FIX =
  'Next: install the "Termux:API" app from the SAME place you got Termux (F-Droid Termux needs F-Droid Termux:API; Play Termux needs Play Termux:API), open it once, then in Android Settings > Apps > Termux:API > Permissions grant what the action needs (camera, microphone, SMS, contacts, notifications). First use of a command may prompt and fail once; grant, then retry.';
export const TERMUX_API_MISSING_FIX =
  'Install both halves: (1) the Termux:API app from the same source as Termux (F-Droid or Play, they must match), open it once; (2) in Termux run: pkg install -y termux-api. Then grant permissions in Android Settings > Apps > Termux:API > Permissions.';
export const STORAGE_FIX =
  'Next: run `termux-setup-storage` in Termux and tap Allow. That links ~/storage to shared storage (Downloads, DCIM, etc.).';
export const SHIZUKU_FIX = [
  'Shizuku + rish is not set up yet. One-time setup (no root, no computer):',
  '1. Install the Shizuku app (Play Store or F-Droid) and open it. Allow its notifications.',
  '2. Settings > About phone > tap Build number 7 times (Samsung: Software information > Build number). Enter your PIN if asked.',
  '3. Connect to Wi-Fi. Settings > System > Developer options > turn on Wireless debugging.',
  '4. In Shizuku, under "Start via Wireless debugging", tap Pairing.',
  '5. Developer options > Wireless debugging > Pair device with pairing code. Pull down the notification shade and type the 6-digit code into Shizuku\'s notification.',
  '6. Back in Shizuku, tap Start. The top banner should say Shizuku is running.',
  '7. In Shizuku tap "Use Shizuku in terminal apps" > Export files > save into Download/shizuku.',
  '8. In Termux run: termux-setup-storage (tap Allow), then:',
  '   cp ~/storage/downloads/shizuku/rish ~/storage/downloads/shizuku/rish_shizuku.dex ~/ && sed -i \'s/PKG/com.termux/\' ~/rish && chmod 700 ~/rish && chmod 400 ~/rish_shizuku.dex',
  '9. Test: ~/rish -c id  -> tap "Allow all the time" when Shizuku asks. Output must start with uid=2000(shell).',
  'After a reboot: open Shizuku and tap Start again (pairing is remembered). Wi-Fi must be on to start it.',
].join('\n');
export const ADB_FIX =
  'Fallback without Shizuku: `pkg install -y android-tools`, turn on Developer options > Wireless debugging, pair once with `adb pair <ip>:<pairing-port>` (code shown on the pairing screen), then `adb connect <ip>:<connect-port>`. Ports change on reboot/Wi-Fi change, so reconnect then.';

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

  const rish = (await has('rish')) || (await probe('test -x "$HOME/rish"')).ok;
  const pmShizuku = await probe('pm path moe.shizuku.privileged.api');
  const shizukuApp = pmShizuku.ok && /package:/.test(pmShizuku.body || '');
  if (rish) {
    const alive = await probe('rish -c id 2>/dev/null || "$HOME/rish" -c id');
    const shellUid = /uid=2000/.test(alive.body || '');
    add(shellUid ? 'ok' : 'warn',
      shellUid ? 'rish/Shizuku alive (shell identity, phone_control ready)' : 'rish found but Shizuku is not answering',
      shellUid ? null : 'Next: open the Shizuku app and tap Start (Wi-Fi on). After a reboot this tap is needed again. Then test: ~/rish -c id');
  } else {
    add('warn',
      shizukuApp ? 'Shizuku app installed but rish not exported to Termux' : 'Shizuku/rish not set up (phone_control unavailable)',
      SHIZUKU_FIX);
  }

  const adb = await has('adb');
  add(adb ? 'ok' : 'skip',
    adb ? 'adb installed (self-ADB fallback available)' : 'adb not installed (optional Shizuku fallback)',
    adb ? null : ADB_FIX);

  const chromium = (await has('chromium')) || (await has('chromium-browser'));
  add(chromium ? 'ok' : 'skip',
    chromium ? 'chromium installed (browser tool can drive pages)' : 'chromium not installed (browser tool falls back to text fetch)',
    chromium ? null : 'Next: `pkg install -y chromium` if you want the browser tool to click/type on pages.');
  return rows;
}
