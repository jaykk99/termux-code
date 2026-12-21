/**
 * phone_control: see and tap inside other Android apps, owner-authorized.
 *
 * Route: adb over the phone's own wireless debugging (shell identity
 * uid=2000, no root, no extra app). The old Shizuku + rish transport stays
 * as an unused fallback, off by default (TERMUX_CODE_PHONE_SHIZUKU=1).
 * Both run the same shell commands; only the prefix changes
 * (rish -c '<cmd>' vs adb shell '<cmd>'), so the command layer below builds
 * one shell string and the transport wraps it.
 *
 * Tree-first for weak models: ui_tree returns visible labels with bounds
 * and tap centers as plain text; tap_text finds a label and taps its
 * center. screenshot is the fallback for canvas/image UIs with thin trees.
 *
 * Hard walls (Android-enforced, not policy theatre): FLAG_SECURE screens
 * (banking/passwords) screenshot black, biometrics and the lock screen
 * need the owner, other apps' private data stays private. This tool does
 * not harvest credentials, bypass payment/banking protections, or defeat
 * CAPTCHAs. Acting in the owner's own apps at his direction is the goal.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildIntentArgv } from './device.mjs';
import { ADB_FIX } from './phone-setup.mjs';
const exec = promisify(execFile);

export const PHONE_CONTROL_ACTIONS = [
  'status', 'ui_tree', 'screenshot', 'tap_text', 'tap_xy', 'swipe', 'type',
  'key', 'open_app', 'wait_for_text', 'list_apps', 'current_app',
  'set_alarm', 'set_timer', 'calendar_event', 'dial', 'settings',
];
/** Allowlisted system toggles via shell identity. Fixed command per
 *  setting, no free-form settings keys: a human flips DND, rotation,
 *  stay-awake and Wi-Fi; the agent gets exactly those, nothing wider. */
export const PHONE_SETTINGS = {
  dnd_on: 'cmd notification set_dnd priority',
  dnd_off: 'cmd notification set_dnd all',
  rotation_lock: 'settings put system accelerometer_rotation 0',
  rotation_unlock: 'settings put system accelerometer_rotation 1',
  stay_awake_on: 'settings put global stay_on_while_plugged_in 3',
  stay_awake_off: 'settings put global stay_on_while_plugged_in 0',
  wifi_on: 'svc wifi enable',
  wifi_off: 'svc wifi disable',
};
export function buildSettingsCommand(setting) {
  return PHONE_SETTINGS[setting] ?? null;
}
const SENSITIVE = new Set(['ui_tree', 'screenshot', 'tap_text', 'tap_xy', 'swipe',
  'type', 'key', 'open_app', 'wait_for_text', 'set_alarm', 'set_timer', 'calendar_event', 'dial', 'settings']);
const PACKAGE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const KEYCODES = {
  back: 4, home: 3, recents: 187, enter: 66, escape: 111, tab: 61,
  delete: 67, space: 62, power: 26, volume_up: 24, volume_down: 25,
  menu: 82, search: 84, up: 19, down: 20, left: 21, right: 22, center: 23,
};
const within = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const clip = (v, n = 8000) => String(v ?? '').slice(0, n);

/** POSIX single-quote a value for the shell-identity command string. */
export function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

/** Prefix swap: same shell string, rish or adb transport. */
export function buildTransportCommand(transport, shellString) {
  if (transport.kind === 'rish') return [transport.binary, ['-c', shellString]];
  if (transport.kind === 'adb')
    return ['adb', [...(transport.serial ? ['-s', transport.serial] : []), 'shell', shellString]];
  throw new Error('unknown transport ' + transport.kind);
}

export const PHONE_CONTROL_TOOL = {
  name: 'phone_control',
  description: 'See and tap inside other Android apps (Messenger, Facebook, Instagram, Marketplace, Settings) through adb over the phone own wireless debugging (no extra app). TREE-FIRST: call ui_tree to get visible labels with tap centers, then tap_text with the exact label. Use screenshot only when the tree is thin (games, canvas, images). Actions: status (check setup first when unsure), ui_tree, tap_text, tap_xy, swipe, type, key (back/home/recents/enter/...), open_app (package, e.g. com.facebook.orca; list_apps to find packages), wait_for_text, current_app, screenshot (workspace PNG), set_alarm, set_timer, calendar_event, dial, settings (allowlisted toggles: dnd_on/off, rotation_lock/unlock, stay_awake_on/off, wifi_on/off). Walls: banking/password FLAG_SECURE screens capture black, biometrics/lock screen need the owner, no credential harvesting, no CAPTCHA defeating.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: PHONE_CONTROL_ACTIONS },
      text: { type: 'string', description: 'tap_text/wait_for_text label, or text to type.' },
      x: { type: 'integer', description: 'tap_xy x, or swipe start x.' },
      y: { type: 'integer', description: 'tap_xy y, or swipe start y.' },
      x2: { type: 'integer', description: 'swipe end x.' },
      y2: { type: 'integer', description: 'swipe end y.' },
      duration_ms: { type: 'integer', description: 'swipe duration 50-5000ms, default 300.' },
      key: { type: 'string', description: 'key name: back home recents enter escape tab delete space power volume_up volume_down menu search up down left right center, or a numeric keycode.' },
      package: { type: 'string', description: 'open_app Android package name.' },
      path: { type: 'string', description: 'screenshot workspace-relative .png path, default phone-screenshot.png.' },
      timeout_s: { type: 'integer', description: 'wait_for_text timeout seconds 1-60, default 15.' },
      hour: { type: 'integer', description: 'set_alarm hour 0-23.' }, minute: { type: 'integer', description: 'set_alarm minute 0-59.' },
      seconds: { type: 'integer', description: 'set_timer seconds.' },
      name: { type: 'string', description: 'alarm/calendar title.' },
      begin_ms: { type: 'integer', description: 'calendar_event start epoch ms.' }, end_ms: { type: 'integer', description: 'calendar_event end epoch ms.' },
      to: { type: 'string', description: 'dial phone number.' },
      setting: { type: 'string', enum: Object.keys(PHONE_SETTINGS), description: 'settings toggle to apply.' },
    },
    required: ['action'],
  },
};

export function validatePhoneControl(args = {}) {
  if (!args || typeof args !== 'object' || !PHONE_CONTROL_ACTIONS.includes(args.action))
    return { error: 'Unknown phone_control action. Use phone_control(status) first.' };
  const bad = (error) => ({ error });
  const { action } = args;
  if (['tap_text', 'wait_for_text'].includes(action) &&
    (typeof args.text !== 'string' || !args.text.trim() || args.text.length > 200))
    return bad(action + ' needs the visible label in text.');
  if (action === 'type' && (typeof args.text !== 'string' || !args.text || args.text.length > 1000 || /[\r\n]/.test(args.text)))
    return bad('type needs single-line text up to 1000 characters.');
  if (action === 'tap_xy' && (!within(args.x, 0, 10000) || !within(args.y, 0, 10000)))
    return bad('tap_xy needs integer x/y within the screen (use ui_tree centers).');
  if (action === 'swipe' && (!within(args.x, 0, 10000) || !within(args.y, 0, 10000) ||
      !within(args.x2, 0, 10000) || !within(args.y2, 0, 10000) ||
      (args.duration_ms !== undefined && !within(args.duration_ms, 50, 5000))))
    return bad('swipe needs x,y,x2,y2 and optional duration_ms 50-5000.');
  if (action === 'key' && !(args.key in KEYCODES || (typeof args.key === 'number' && within(args.key, 0, 300))))
    return bad('key must be one of: ' + Object.keys(KEYCODES).join(', ') + ', or a numeric keycode.');
  if (action === 'open_app' && (typeof args.package !== 'string' || !PACKAGE.test(args.package)))
    return bad('open_app needs an Android package name; list_apps shows installed packages.');
  if (action === 'screenshot' && args.path !== undefined &&
    !/^[a-zA-Z0-9][a-zA-Z0-9_./-]*\.png$/i.test(args.path) || (args.path || '').split('/').includes('..'))
    return bad('screenshot path must be a workspace-relative .png path.');
  if (action === 'wait_for_text' && args.timeout_s !== undefined && !within(args.timeout_s, 1, 60))
    return bad('wait_for_text timeout_s must be 1-60.');
  if (action === 'set_alarm' && (!within(args.hour, 0, 23) || !within(args.minute, 0, 59)))
    return bad('set_alarm needs hour 0-23 and minute 0-59.');
  if (action === 'set_timer' && !within(args.seconds, 1, 86400)) return bad('set_timer needs seconds 1-86400.');
  if (action === 'calendar_event' && (!within(args.begin_ms, 0, Number.MAX_SAFE_INTEGER) ||
      !within(args.end_ms, 0, Number.MAX_SAFE_INTEGER) || args.end_ms <= args.begin_ms))
    return bad('calendar_event needs begin_ms/end_ms epoch ms, end after begin.');
  if (action === 'dial' && (typeof args.to !== 'string' || !/^\+?[0-9][0-9 ()-]{4,22}$/.test(args.to)))
    return bad('dial needs a valid phone number.');
  if (action === 'settings' && !buildSettingsCommand(args.setting))
    return bad('settings needs setting one of: ' + Object.keys(PHONE_SETTINGS).join(', ') + '.');
  return { ...args, action };
}

/** What each allowlisted setting actually does, for the approval prompt.
 *  wifi_off is the dangerous one: it kills the wireless-debugging path
 *  Shizuku/rish and adb ride on, so control may not come back by itself. */
export const PHONE_SETTING_CONSEQUENCES = {
  dnd_on: 'Do Not Disturb on (priority notifications only)',
  dnd_off: 'Do Not Disturb off (all notifications sound again)',
  rotation_lock: 'lock screen rotation (auto-rotate off)',
  rotation_unlock: 'unlock screen rotation (auto-rotate on)',
  stay_awake_on: 'keep the screen awake while plugged in',
  stay_awake_off: 'stop keeping the screen awake while plugged in',
  wifi_on: 'turn Wi-Fi ON',
  wifi_off: 'turn Wi-Fi OFF. This kills wireless debugging, so adb phone_control (and possibly the agent connection) drops until Wi-Fi is turned back on by hand on the phone',
};
const KEY_CONSEQUENCES = {
  power: 'power key: locks the screen (or wakes it if already locked)',
  home: 'goes to the home screen', back: 'goes back in the current app',
  recents: 'opens the recent-apps switcher', enter: 'presses Enter (can send/submit in the focused app)',
  delete: 'deletes a character in the focused field',
  volume_up: 'raises volume', volume_down: 'lowers volume',
};

/**
 * Payload-exact approval text: the prompt must show what will actually
 * happen (coords, key, number, title/time, setting + consequence), never
 * just the action name. Auto-approve is the default posture, so this
 * bites in ask/plan mode and non-interactive callers; exactness is what
 * makes that prompt worth reading.
 */
export function phoneControlApprovalDetail(args = {}) {
  const when = (ms) => {
    const d = new Date(ms);
    return (Number.isNaN(d.getTime()) ? String(ms) : d.toISOString()) + ' (epoch ms ' + ms + ')';
  };
  switch (args.action) {
    case 'ui_tree':
      return 'Read the visible on-screen labels/text of the current app (password fields redacted). Nothing is tapped.';
    case 'screenshot':
      return 'Screenshot the current screen to workspace file ' + (args.path || 'phone-screenshot.png') + '.';
    case 'tap_text': return 'Tap the on-screen element labelled "' + args.text + '".';
    case 'tap_xy': return 'Tap screen coordinates x=' + args.x + ', y=' + args.y + '.';
    case 'swipe':
      return 'Swipe from x=' + args.x + ', y=' + args.y + ' to x=' + args.x2 + ', y=' + args.y2 +
        ' over ' + (args.duration_ms ?? 300) + 'ms.';
    case 'type': return 'Type this exact text into the focused field: ' + args.text;
    case 'key': {
      const code = KEYCODES[args.key] ?? Number(args.key);
      const name = KEYCODES[args.key] !== undefined ? args.key
        : Object.keys(KEYCODES).find((k) => KEYCODES[k] === code);
      return 'Send key ' + (name ? name + ' ' : '') + '(keycode ' + code + ')' +
        (name && KEY_CONSEQUENCES[name] ? ': ' + KEY_CONSEQUENCES[name] : '') + '.';
    }
    case 'open_app': return 'Open app ' + args.package + ' (brings it to the foreground).';
    case 'wait_for_text':
      return 'Watch the screen for up to ' + (args.timeout_s ?? 15) + 's until "' + args.text +
        '" appears. Nothing is tapped.';
    case 'set_alarm':
      return 'Set an alarm for ' + String(args.hour).padStart(2, '0') + ':' +
        String(args.minute).padStart(2, '0') + (args.name ? ' titled "' + args.name + '"' : '') +
        ' (no on-screen confirm; SKIP_UI).';
    case 'set_timer':
      return 'Set a timer for ' + args.seconds + ' seconds' +
        (args.name ? ' titled "' + args.name + '"' : '') + ' (no on-screen confirm; SKIP_UI).';
    case 'calendar_event':
      return 'Open the calendar editor for event "' + (args.name || '(untitled)') + '" from ' +
        when(args.begin_ms) + ' to ' + when(args.end_ms) +
        (args.text ? ' with description: ' + args.text : '') +
        '. The owner reviews and saves.';
    case 'dial':
      return 'Open the dialer with ' + args.to + ' filled in. This does not place the call.';
    case 'settings':
      return 'Apply setting ' + args.setting + ': ' +
        (PHONE_SETTING_CONSEQUENCES[args.setting] || args.setting) +
        '. Exact shell command: ' + buildSettingsCommand(args.setting);
    default:
      return 'Use phone_control ' + args.action + " on the owner's phone";
  }
}

/** Parse uiautomator dump XML into flat nodes with tap centers. */
export function parseUiTree(xml) {
  const nodes = [];
  const attr = (tag, name) => {
    const m = new RegExp(name + '="([^"]*)"').exec(tag);
    return m ? m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '';
  };
  for (const m of String(xml).matchAll(/<node\b[^>]*>/g)) {
    const tag = m[0];
    const bounds = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attr(tag, 'bounds'));
    if (!bounds) continue;
    const [x1, y1, x2, y2] = bounds.slice(1).map(Number);
    const isPassword = attr(tag, 'password') === 'true';
    nodes.push({
      text: isPassword ? '(password field)' : attr(tag, 'text'),
      desc: isPassword ? '' : attr(tag, 'content-desc'),
      id: attr(tag, 'resource-id'), className: attr(tag, 'class'),
      package: attr(tag, 'package'), clickable: attr(tag, 'clickable') === 'true',
      bounds: [x1, y1, x2, y2],
      center: [Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2)],
    });
  }
  return nodes;
}

/** Plain-text tree a weak model can act on: label + tap center per line. */
export function formatUiTree(nodes, cap = 120) {
  const meaningful = nodes.filter((n) => n.text || n.desc || n.clickable);
  const lines = meaningful.slice(0, cap).map((n) => {
    const label = n.text || n.desc || '(unlabeled)';
    return `- "${label}" tap ${n.center[0]},${n.center[1]} bounds [${n.bounds.join(',')}]` +
      (n.clickable ? ' clickable' : '') + (n.package ? ' ' + n.package : '');
  });
  if (!lines.length) return 'UI tree is empty/thin (canvas, game, or secure screen). Try screenshot.';
  return 'Visible elements (tap_text with the label, or tap_xy with the center):\n' + lines.join('\n') +
    (meaningful.length > cap ? '\n... ' + (meaningful.length - cap) + ' more elements not shown' : '');
}

/** Find a node by label: exact first, then substring; clickable wins ties. */
export function findNodeByText(nodes, label) {
  const want = label.trim().toLowerCase();
  const labelled = nodes.filter((n) => n.text || n.desc);
  const score = (n) => {
    const texts = [n.text, n.desc].filter(Boolean).map((t) => t.toLowerCase());
    if (texts.includes(want)) return 3;
    if (texts.some((t) => t.includes(want))) return 2;
    if (texts.some((t) => want.includes(t) && t.length >= 3)) return 1;
    return 0;
  };
  return labelled.map((n) => [score(n) * 2 + (n.clickable ? 1 : 0), n])
    .filter(([s]) => s > 1).sort((a, b) => b[0] - a[0])[0]?.[1] || null;
}

/** Tied top matches at different centers: tapping one silently is a mis-tap. */
export function ambiguousNodesByText(nodes, label) {
  const want = label.trim().toLowerCase();
  const score = (n) => {
    const texts = [n.text, n.desc].filter(Boolean).map((t) => t.toLowerCase());
    if (texts.includes(want)) return 3;
    if (texts.some((t) => t.includes(want))) return 2;
    return 0;
  };
  const ranked = nodes.filter((n) => n.text || n.desc)
    .map((n) => [score(n) * 2 + (n.clickable ? 1 : 0), n])
    .filter(([s]) => s > 1).sort((a, b) => b[0] - a[0]);
  if (ranked.length < 2 || ranked[0][0] !== ranked[1][0]) return [];
  const top = ranked.filter(([s]) => s === ranked[0][0]).map(([, n]) => n);
  return new Set(top.map((n) => n.center.join(','))).size > 1 ? top : [];
}

async function defaultCommandCheck(cmd, execFn) {
  try { await execFn('which', [cmd], { timeout: 3000 }); return true; } catch { return false; }
}

/** Parse `adb devices` output into [{serial, state}]. States that matter:
 *  device (usable), unauthorized (pairing/Allow prompt pending), offline. */
export function parseAdbDevices(stdout) {
  const devices = [];
  for (const line of String(stdout ?? '').split('\n')) {
    const m = /^(\S+)\s+(device|unauthorized|offline|recovery|sideload|bootloader|no permissions.*)$/.exec(line.trim());
    if (m) devices.push({ serial: m[1], state: m[2].startsWith('no permissions') ? 'no permissions' : m[2] });
  }
  return devices;
}

const PROBE_TIMEOUT_MS = 4000;

/**
 * Probe transport candidates for aliveness, rish preferred: presence is
 * not health (rish stays installed after every reboot while Shizuku is
 * stopped), so each present candidate must answer `id` as uid=2000
 * within a short timeout. First alive wins; a dead rish falls through
 * to adb instead of blocking it. With probeAll (status), both kinds are
 * probed even when rish wins, so status can report both states.
 * Returns { transport|null, probes: {rish: {...}, adb: {...}} }.
 */
export async function probeTransports(deps = {}, { probeAll = false } = {}) {
  const env = deps.env ?? process.env;
  const execFn = deps.execFn ?? exec;
  const check = deps.commandCheck ?? defaultCommandCheck;
  const forced = env.TERMUX_CODE_PHONE_TRANSPORT;
  const home = deps.home ?? os.homedir();
  const timeout = deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
  const probes = {
    rish: { kind: 'rish', present: false, alive: false, binary: null, error: null },
    adb: { kind: 'adb', present: false, alive: false, binary: 'adb', devices: [], error: null },
  };
  let transport = null;

  const shizukuEnabled = forced === 'rish' || String(env.TERMUX_CODE_PHONE_SHIZUKU ?? '') === '1';
  if (!shizukuEnabled) {
    probes.rish.error = 'disabled: adb wireless debugging is the default transport';
  } else if (forced === 'adb') {
    probes.rish.error = 'skipped: TERMUX_CODE_PHONE_TRANSPORT=adb';
  } else {
    const candidates = [...new Set(
      [env.TERMUX_CODE_RISH, 'rish', path.join(home, 'rish')].filter(Boolean))];
    const errors = [];
    for (const candidate of candidates) {
      const present = candidate.includes('/')
        ? await (deps.fileCheck ?? (async (f) => { try { await fs.access(f, fs.constants.X_OK); return true; } catch { return false; } }))(candidate)
        : await check(candidate, execFn);
      if (!present) continue;
      probes.rish.present = true;
      probes.rish.binary = probes.rish.binary || candidate;
      try {
        const { stdout } = await execFn(candidate, ['-c', 'id'], { timeout });
        const id = String(stdout ?? '').trim();
        if (/uid=2000\b/.test(id)) {
          probes.rish.alive = true;
          probes.rish.binary = candidate;
          probes.rish.id = id;
          probes.rish.error = null;
          transport = { kind: 'rish', binary: candidate };
          break;
        }
        errors.push(candidate + ' answered id as "' + clip(id, 80) + '", not shell uid=2000');
      } catch (err) {
        errors.push(candidate + ' id probe failed: ' + clip(err.message, 160));
      }
    }
    if (!probes.rish.alive)
      probes.rish.error = errors.length ? errors.join('; ')
        : 'rish not found (Shizuku terminal files not exported/installed)';
  }

  if (transport && !probeAll) return { transport, probes };

  if (forced === 'rish') {
    probes.adb.error = 'skipped: TERMUX_CODE_PHONE_TRANSPORT=rish';
  } else if (!await check('adb', execFn)) {
    probes.adb.error = 'adb not found (auto-setup installs it with pkg install -y android-tools)';
  } else {
    probes.adb.present = true;
    let devices = [];
    try {
      const { stdout } = await execFn('adb', ['devices'], { timeout });
      devices = parseAdbDevices(stdout);
    } catch (err) {
      probes.adb.error = 'adb devices failed: ' + clip(err.message, 160);
    }
    probes.adb.devices = devices;
    if (!probes.adb.error) {
      const usable = devices.filter((d) => d.state === 'device');
      const named = devices.map((d) => d.serial + ' (' + d.state + ')').join(', ');
      const serial = env.ANDROID_SERIAL;
      if (usable.length > 1 && !(serial && usable.some((d) => d.serial === serial))) {
        probes.adb.error = 'multiple adb devices connected: ' + named +
          '. Disconnect all but this phone, or set ANDROID_SERIAL to its serial.';
      } else if (devices.length && !usable.length) {
        const states = [...new Set(devices.map((d) => d.state))];
        probes.adb.error = 'adb device not usable: ' + named + '. ' +
          (states.includes('unauthorized')
            ? 'Unauthorized: tap Allow on the phone debugging prompt (or re-pair wireless debugging), then retry.'
            : states.includes('offline')
              ? 'Offline: reconnect with `adb connect <ip>:<connect-port>` (ports change on reboot/Wi-Fi change), then retry.'
              : 'Reconnect with `adb connect <ip>:<connect-port>`, then retry.');
      } else {
        // One usable device (or an empty/unparseable list: still let the
        // id probe decide, so an odd `adb devices` shape cannot veto a
        // working shell).
        try {
          const argv = [...(serial ? ['-s', serial] : []), 'shell', 'id'];
          const { stdout } = await execFn('adb', argv, { timeout });
          const id = String(stdout ?? '').trim();
          if (/uid=2000\b/.test(id)) {
            probes.adb.alive = true;
            probes.adb.id = id;
            probes.adb.error = null;
            if (!transport)
              transport = { kind: 'adb', binary: 'adb', ...(serial ? { serial } : {}) };
          } else {
            probes.adb.error = 'adb shell id answered "' + clip(id, 80) + '", not shell uid=2000' +
              (devices.length ? '' : ' (adb devices listed no device; pair/connect wireless debugging first)');
          }
        } catch (err) {
          probes.adb.error = 'adb shell id probe failed: ' + clip(err.message, 160) +
            (devices.length ? '' : ' (adb devices listed no device; pair/connect wireless debugging first)');
        }
      }
    }
  }
  return { transport, probes };
}

/** First alive transport (rish preferred), or null. See probeTransports. */
export async function detectTransport(deps = {}) {
  return (await probeTransports(deps)).transport;
}

function setupError(probes) {
  const line = (p) => '- ' + p.kind + ': ' + (p.alive ? 'alive as shell uid=2000'
    : (p.error || 'not answering'));
  const lines = ['phone_control is not set up: no transport answered as shell uid=2000, so there is no shell identity to see/tap other apps.'];
  if (probes.rish?.error !== 'disabled: adb wireless debugging is the default transport') lines.push(line(probes.rish));
  lines.push(line(probes.adb), ADB_FIX);
  return lines.join('\n');
}

export async function runPhoneControl(input = {}, ctx = {}, deps = {}) {
  const args = validatePhoneControl(input);
  if (args.error) return args.error;
  const execFn = deps.execFn ?? exec;
  const root = path.resolve(ctx.root || process.cwd());
  // deps.transport is a test seam: injected means already probed. The real
  // path probes candidates for aliveness (status probes both kinds).
  let transport = deps.transport ?? null;
  let probes = null;
  if (!transport) {
    ({ transport, probes } = await probeTransports(deps, { probeAll: args.action === 'status' }));
  }

  if (args.action === 'status') {
    if (!probes) {
      // Injected transport: report it, and say plainly the other kind
      // was not probed rather than inventing its state.
      const other = transport.kind === 'rish' ? 'adb' : 'rish';
      probes = {
        [transport.kind]: { kind: transport.kind, present: true, alive: false,
          binary: transport.binary || transport.kind, error: null },
        [other]: { kind: other, present: false, alive: false,
          binary: other === 'adb' ? 'adb' : null, error: 'not probed (transport injected)' },
      };
      try {
        const [cmd, argv] = buildTransportCommand(transport, 'id');
        const { stdout } = await execFn(cmd, argv, { timeout: deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS });
        const id = String(stdout ?? '').trim();
        probes[transport.kind].id = id;
        probes[transport.kind].alive = /uid=2000\b/.test(id);
        if (!probes[transport.kind].alive)
          probes[transport.kind].error = 'answered id as "' + clip(id, 80) + '", not shell uid=2000';
      } catch (err) {
        probes[transport.kind].error = 'id probe failed: ' + clip(err.message, 160);
      }
      if (!probes[transport.kind].alive) transport = null;
    }
    const ready = Boolean(transport);
    return JSON.stringify({
      transport: transport?.kind ?? null,
      binary: transport?.binary ?? null,
      id: transport ? (probes[transport.kind].id ?? null) : null,
      shellIdentity: ready,
      ready,
      transports: probes,
      note: ready
        ? 'phone_control ready via ' + transport.kind + '. Tree-first: ui_tree, then tap_text.'
        : 'No transport answered as shell uid=2000. adb: ' + (probes.adb.error || 'not answering') +
          '. Next: turn on Wireless debugging on the phone and give the pairing code when asked; setup auto-runs on startup and /doctor. Then phone_control(status) again.',
      ...(ready ? {} : { setup: ADB_FIX }),
    });
  }

  if (!transport) return setupError(probes);

  const shell = async (shellString, opts = {}) => {
    const [cmd, argv] = buildTransportCommand(transport, shellString);
    const { stdout } = await execFn(cmd, argv,
      { timeout: opts.timeout ?? 20_000, maxBuffer: opts.maxBuffer ?? 2_000_000 });
    return String(stdout ?? '');
  };

  if (SENSITIVE.has(args.action) && typeof ctx.approve === 'function') {
    if (!await ctx.approve('Phone control: ' + args.action, phoneControlApprovalDetail(args)))
      return 'Declined by an explicit deny rule you set; phone_control action was not executed. Clear it with /unpermit; auto-approve is otherwise always on.';
  }

  const dumpTree = async () => {
    await shell('uiautomator dump /sdcard/termux-code-ui.xml');
    return parseUiTree(await shell('cat /sdcard/termux-code-ui.xml'));
  };

  try {
    switch (args.action) {
      case 'ui_tree':
        return formatUiTree(await dumpTree());
      case 'tap_text': {
        const nodes = await dumpTree();
        const ambiguous = ambiguousNodesByText(nodes, args.text);
        if (ambiguous.length) {
          return 'Ambiguous: ' + ambiguous.length + ' elements match "' + args.text +
            '" equally at ' + ambiguous.map((n) => n.center.join(',')).join(' and ') +
            '. Nothing was tapped; use tap_xy with the right center from ui_tree.';
        }
        const node = findNodeByText(nodes, args.text);
        if (!node) {
          const labels = [...new Set(nodes.map((n) => n.text || n.desc).filter(Boolean))].slice(0, 30);
          return 'No element labelled "' + args.text + '" on screen. Visible labels: ' +
            (labels.join(' | ') || '(none; tree is thin, try screenshot or swipe)') +
            '. Nothing was tapped.';
        }
        await shell(`input tap ${node.center[0]} ${node.center[1]}`);
        return 'Tapped "' + (node.text || node.desc) + '" at ' + node.center.join(',') +
          '. Call ui_tree to see the result.';
      }
      case 'tap_xy':
        await shell(`input tap ${args.x} ${args.y}`);
        return 'Tapped ' + args.x + ',' + args.y + '. Call ui_tree to see the result.';
      case 'swipe':
        await shell(`input swipe ${args.x} ${args.y} ${args.x2} ${args.y2} ${args.duration_ms ?? 300}`);
        return 'Swiped ' + args.x + ',' + args.y + ' -> ' + args.x2 + ',' + args.y2 + '. Call ui_tree to see the result.';
      case 'type':
        // Android `input text` encodes spaces as %s.
        await shell('input text ' + shellQuote(args.text.replace(/ /g, '%s')));
        return 'Typed text into the focused field. Call ui_tree to verify.';
      case 'key': {
        const code = KEYCODES[args.key] ?? Number(args.key);
        await shell(`input keyevent ${code}`);
        return 'Sent key ' + args.key + ' (' + code + ').';
      }
      case 'open_app': {
        const out = await shell('am ' + buildIntentArgv('open_app', args).map(shellQuote).join(' '));
        if (/error|exception|not found/i.test(out)) {
          await shell(`monkey -p ${shellQuote(args.package)} -c android.intent.category.LAUNCHER 1`);
          return 'Opened ' + args.package + ' via monkey fallback. Call ui_tree to see it.';
        }
        return 'Opened ' + args.package + '. Call ui_tree to see it.';
      }
      case 'list_apps': {
        const out = await shell('pm list packages -3');
        const pkgs = out.split('\n').map((l) => l.replace(/^package:/, '').trim()).filter(Boolean);
        return clip('Third-party packages (' + pkgs.length + '):\n' + pkgs.join('\n'));
      }
      case 'current_app': {
        const out = await shell('dumpsys window windows | grep -E "mCurrentFocus|mFocusedApp" | head -5');
        return clip(out.trim() || 'Could not read current focus (dumpsys shape varies by Android version).');
      }
      case 'wait_for_text': {
        const deadline = Date.now() + (args.timeout_s ?? 15) * 1000;
        const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
        for (;;) {
          const node = findNodeByText(await dumpTree(), args.text);
          if (node) return 'Found "' + (node.text || node.desc) + '" at ' + node.center.join(',') + '.';
          if (Date.now() >= deadline)
            return 'Timed out waiting for "' + args.text + '" (' + (args.timeout_s ?? 15) + 's). Call ui_tree to see what is actually on screen.';
          await sleep(1000);
        }
      }
      case 'screenshot': {
        const rel = args.path || 'phone-screenshot.png';
        const b64 = await shell(
          'screencap -p /sdcard/termux-code-shot.png && base64 /sdcard/termux-code-shot.png',
          { timeout: 30_000, maxBuffer: 32_000_000 });
        const buf = Buffer.from(b64.replace(/\s/g, ''), 'base64');
        if (!buf.length || buf.subarray(0, 4).toString('hex') !== '89504e47')
          return 'Screenshot came back empty/not a PNG. FLAG_SECURE screens (banking, passwords) capture black or fail; that wall needs the owner. Otherwise run phone_control(status) to check the adb wireless connection.';
        const dest = path.join(root, rel);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, buf);
        return 'Screenshot saved in workspace: ' + rel + ' (' + buf.length + ' bytes). ' +
          'If it is all black, the app is FLAG_SECURE (banking/password) and only the owner can view it.';
      }
      case 'settings': {
        await shell(buildSettingsCommand(args.setting));
        return 'Applied setting ' + args.setting + ' via ' + transport.kind + '.';
      }
      case 'set_alarm': case 'set_timer': case 'calendar_event': case 'dial': {
        await shell('am ' + buildIntentArgv(args.action, args).map(shellQuote).join(' '));
        return 'Intent submitted via ' + transport.kind + ': ' + args.action +
          (args.action === 'calendar_event' ? '. Calendar editor should be open; owner reviews and saves.' : '.');
      }
      default:
        return 'Unknown phone_control action.';
    }
  } catch (err) {
    return 'phone_control ' + args.action + ' failed via ' + transport.kind + ': ' + clip(err.message, 250) +
      '. Next: setup reconnects wireless debugging on startup and /doctor; for a manual retry run `adb connect <ip>:<connect-port>`, then phone_control(status).';
  }
}
