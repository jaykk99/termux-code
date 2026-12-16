/**
 * phone_control: see and tap inside other Android apps, owner-authorized.
 *
 * Route: Shizuku + rish (shell identity uid=2000, no root). Fallback:
 * self-ADB wireless debugging. Both run the same shell commands; only the
 * prefix changes (rish -c '<cmd>' vs adb shell '<cmd>'), so the command
 * layer below builds one shell string and the transport wraps it.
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
import { SHIZUKU_FIX, ADB_FIX } from './phone-setup.mjs';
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
  if (transport.kind === 'adb') return ['adb', ['shell', shellString]];
  throw new Error('unknown transport ' + transport.kind);
}

export const PHONE_CONTROL_TOOL = {
  name: 'phone_control',
  description: 'See and tap inside other Android apps (Messenger, Facebook, Instagram, Marketplace, Settings) via Shizuku/rish shell identity, self-ADB fallback. TREE-FIRST: call ui_tree to get visible labels with tap centers, then tap_text with the exact label. Use screenshot only when the tree is thin (games, canvas, images). Actions: status (check setup first when unsure; returns exact Shizuku pairing steps when missing), ui_tree, tap_text, tap_xy, swipe, type, key (back/home/recents/enter/...), open_app (package, e.g. com.facebook.orca; list_apps to find packages), wait_for_text, current_app, screenshot (workspace PNG), set_alarm, set_timer, calendar_event, dial, settings (allowlisted toggles: dnd_on/off, rotation_lock/unlock, stay_awake_on/off, wifi_on/off). Walls: banking/password FLAG_SECURE screens capture black, biometrics/lock screen need the owner, no credential harvesting, no CAPTCHA defeating.',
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

export async function detectTransport(deps = {}) {
  const env = deps.env ?? process.env;
  const execFn = deps.execFn ?? exec;
  const check = deps.commandCheck ?? defaultCommandCheck;
  const forced = env.TERMUX_CODE_PHONE_TRANSPORT;
  const home = deps.home ?? os.homedir();
  const rishCandidates = [env.TERMUX_CODE_RISH, 'rish', path.join(home, 'rish')].filter(Boolean);
  if (forced !== 'adb') {
    for (const candidate of rishCandidates) {
      const present = candidate.includes('/')
        ? await (deps.fileCheck ?? (async (f) => { try { await fs.access(f, fs.constants.X_OK); return true; } catch { return false; } }))(candidate)
        : await check(candidate, execFn);
      if (present) return { kind: 'rish', binary: candidate };
    }
    if (forced === 'rish') return null;
  }
  if (forced !== 'rish' && await check('adb', execFn)) return { kind: 'adb', binary: 'adb' };
  return null;
}

const SETUP_ERROR =
  'phone_control is not set up: no rish (Shizuku) and no adb found, so there is no shell identity to see/tap other apps.\n' +
  SHIZUKU_FIX + '\n' + ADB_FIX;

export async function runPhoneControl(input = {}, ctx = {}, deps = {}) {
  const args = validatePhoneControl(input);
  if (args.error) return args.error;
  const execFn = deps.execFn ?? exec;
  const root = path.resolve(ctx.root || process.cwd());
  const transport = deps.transport ?? await detectTransport(deps);
  if (!transport) return SETUP_ERROR;

  const shell = async (shellString, opts = {}) => {
    const [cmd, argv] = buildTransportCommand(transport, shellString);
    const { stdout } = await execFn(cmd, argv,
      { timeout: opts.timeout ?? 20_000, maxBuffer: opts.maxBuffer ?? 2_000_000 });
    return String(stdout ?? '');
  };

  if (args.action === 'status') {
    try {
      const id = (await shell('id')).trim();
      return JSON.stringify({
        transport: transport.kind, binary: transport.binary, id,
        shellIdentity: /uid=2000/.test(id),
        ready: /uid=2000/.test(id),
        note: /uid=2000/.test(id)
          ? 'phone_control ready. Tree-first: ui_tree, then tap_text.'
          : 'Transport answered but not as shell uid=2000. Open Shizuku, tap Start, authorize Termux (Allow all the time), retry.',
      });
    } catch (err) {
      return 'phone_control transport (' + transport.kind + ') found but not answering: ' +
        clip(err.message, 200) + '. Next: open Shizuku and tap Start (Wi-Fi on; needed again after reboot), or reconnect adb. Then phone_control(status) again.';
    }
  }

  if (SENSITIVE.has(args.action)) {
    if (typeof ctx.approve !== 'function')
      return 'Declined: on-device approval required, and this session cannot ask. Continue without phone_control, or ask the user to run it interactively.';
    if (!await ctx.approve('Phone control: ' + args.action,
      args.action === 'tap_text' ? 'Tap "' + args.text + '" on screen'
        : args.action === 'type' ? 'Type: ' + args.text.slice(0, 140)
        : args.action === 'open_app' ? 'Open app ' + args.package
        : 'Use phone_control ' + args.action + ' on the owner\'s phone'))
      return 'Declined by the user; phone_control action was not executed.';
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
          return 'Screenshot came back empty/not a PNG. FLAG_SECURE screens (banking, passwords) capture black or fail; that wall needs the owner. Otherwise check Shizuku is started.';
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
      '. Next: open Shizuku and tap Start (Wi-Fi on; again after reboot), confirm Termux is authorized (Allow all the time), then phone_control(status). For adb: reconnect with `adb connect <ip>:<connect-port>`.';
  }
}
