/**
 * Phone capabilities (2026-12-16): every new Termux:API wrapper maps to the
 * documented command/argv, intent construction is exact, doctor detects
 * setup state with fix lines, ui_tree parsing + tap_text centers are right,
 * and a stubbed device layer (fake termux and rish binaries on PATH, real
 * execFile) completes battery + photo + clipboard + notification + tap in
 * one run. Stubbed: nothing here proves on-phone behaviour.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runDevice, validateDeviceAction, buildIntentArgv, commandForDevice } from '../lib/device.mjs';
import { doctorChecks } from '../lib/doctor.mjs';
import { phoneSetupRows } from '../lib/phone-setup.mjs';
import {
  runPhoneControl, parseUiTree, formatUiTree, findNodeByText,
  buildTransportCommand, shellQuote,
} from '../lib/phone-control.mjs';
import { TOOL_SCHEMA, runTool } from '../lib/tools.mjs';

const approve = async () => true;
async function deviceCall(args, root = '/tmp/ws') {
  const calls = [];
  const out = await runDevice(args, { root, approve }, {
    env: { TERMUX_CODE_ALLOW_LOCATION: '1' },
    commandCheck: async () => true,
    execFn: async (cmd, argv, opts) => { calls.push([cmd, argv, opts?.input]); return { stdout: '{"ok":true}' }; },
  });
  return { out, calls };
}

describe('new device wrappers map to documented termux-api commands', () => {
  const cases = [
    [{ action: 'brightness', level: 128 }, 'termux-brightness', ['128']],
    [{ action: 'brightness', text: 'auto' }, 'termux-brightness', ['auto']],
    [{ action: 'call_log', limit: 5 }, 'termux-call-log', ['-l', '5']],
    [{ action: 'dialog', widget: 'radio', title: 'Pick', values: ['A', 'B'] }, 'termux-dialog', ['radio', '-t', 'Pick', '-v', 'A,B']],
    [{ action: 'dialog', widget: 'counter', range: '0,10,5' }, 'termux-dialog', ['counter', '-r', '0,10,5']],
    [{ action: 'download', url: 'https://example.com/f.zip', title: 'F' }, 'termux-download', ['-t', 'F', 'https://example.com/f.zip']],
    [{ action: 'fingerprint' }, 'termux-fingerprint', []],
    [{ action: 'job_schedule', path: 'job.sh', id: 7, period_ms: 900000 }, 'termux-job-scheduler', ['--script', '/tmp/ws/job.sh', '--job-id', '7', '--period-ms', '900000']],
    [{ action: 'job_pending' }, 'termux-job-scheduler', ['--pending', 'true']],
    [{ action: 'keystore_list' }, 'termux-keystore', ['list']],
    [{ action: 'keystore_generate', name: 'mykey', text: 'EC' }, 'termux-keystore', ['generate', 'mykey', '-a', 'EC']],
    [{ action: 'media_player', command: 'play', path: 'song.mp3' }, 'termux-media-player', ['play', '/tmp/ws/song.mp3']],
    [{ action: 'media_player', command: 'pause' }, 'termux-media-player', ['pause']],
    [{ action: 'media_scan', path: 'photo.jpg' }, 'termux-media-scan', ['/tmp/ws/photo.jpg']],
    [{ action: 'mic_record', path: 'note.m4a', seconds: 30 }, 'termux-microphone-record', ['-f', '/tmp/ws/note.m4a', '-l', '30']],
    [{ action: 'mic_info' }, 'termux-microphone-record', ['-i']],
    [{ action: 'mic_stop' }, 'termux-microphone-record', ['-q']],
    [{ action: 'nfc_read' }, 'termux-nfc', ['-r']],
    [{ action: 'nfc_write', text: 'hello' }, 'termux-nfc', ['-w', 'hello']],
    [{ action: 'notification_remove', id: 42 }, 'termux-notification-remove', ['42']],
    [{ action: 'notification_channel_create', channel_id: 'alerts', name: 'Alerts' }, 'termux-notification-channel', ['alerts', 'Alerts']],
    [{ action: 'notification_channel_delete', channel_id: 'alerts' }, 'termux-notification-channel', ['-d', 'alerts']],
    [{ action: 'saf_dirs' }, 'termux-saf-dirs', []],
    [{ action: 'saf_ls', uri: 'content://com.android.externalstorage.documents/tree/primary%3ADownload' }, 'termux-saf-ls', ['content://com.android.externalstorage.documents/tree/primary%3ADownload']],
    [{ action: 'saf_managedir' }, 'termux-saf-managedir', []],
    [{ action: 'sensor_read', query: 'light' }, 'termux-sensor', ['-s', 'light', '-n', '1']],
    [{ action: 'share_file', path: 'photo.jpg' }, 'termux-share', ['-a', 'send', '/tmp/ws/photo.jpg']],
    [{ action: 'speech_to_text' }, 'termux-speech-to-text', []],
    [{ action: 'storage_get', path: 'picked.pdf' }, 'termux-storage-get', ['/tmp/ws/picked.pdf']],
    [{ action: 'cellinfo' }, 'termux-telephony-cellinfo', []],
    [{ action: 'toast', text: 'hi' }, 'termux-toast', ['hi']],
    [{ action: 'tts_engines' }, 'termux-tts-engines', []],
    [{ action: 'usb_list' }, 'termux-usb', ['-l']],
    [{ action: 'usb_request', path: '/dev/bus/usb/001/002' }, 'termux-usb', ['-r', '/dev/bus/usb/001/002']],
    [{ action: 'wallpaper', path: 'bg.jpg' }, 'termux-wallpaper', ['-f', '/tmp/ws/bg.jpg']],
    [{ action: 'wallpaper', url: 'https://example.com/bg.jpg' }, 'termux-wallpaper', ['-u', 'https://example.com/bg.jpg']],
    [{ action: 'wifi_enable', enabled: true }, 'termux-wifi-enable', ['true']],
    [{ action: 'audio_info' }, 'termux-audio-info', []],
    [{ action: 'infrared_frequencies' }, 'termux-infrared-frequencies', []],
    [{ action: 'infrared_transmit', frequency: 38000, pattern: '9000,4500,560' }, 'termux-infrared-transmit', ['-f', '38000', '9000,4500,560']],
    [{ action: 'wake_lock' }, 'termux-wake-lock', []],
    [{ action: 'open_file', path: 'doc.pdf' }, 'termux-open', ['/tmp/ws/doc.pdf']],
  ];
  for (const [args, cmd, argv] of cases) {
    it(args.action + ' -> ' + cmd, async () => {
      const { calls } = await deviceCall(args);
      assert.deepEqual(calls[0].slice(0, 2), [cmd, argv]);
    });
  }
  it('share_text passes text on stdin', async () => {
    const { calls } = await deviceCall({ action: 'share_text', text: 'hello world' });
    assert.equal(calls[0][0], 'termux-share');
    assert.equal(calls[0][2], 'hello world');
  });
  it('missing binary gives the exact install fix, not a cryptic error', async () => {
    const out = await runDevice({ action: 'brightness', level: 10 }, { approve },
      { commandCheck: async () => false, execFn: async () => { throw Error('no'); } });
    assert.match(out, /termux-brightness is not installed/);
    assert.match(out, /pkg install termux-api/);
    assert.match(out, /Termux:API app from the same source/);
  });
  it('validation rejects bad new-action inputs', () => {
    for (const args of [
      { action: 'brightness', level: 999 }, { action: 'wifi_enable', enabled: 'yes' },
      { action: 'job_schedule', path: 'j.sh', period_ms: 1000 },
      { action: 'media_player', command: 'rewind' }, { action: 'open_app', package: 'not a package' },
      { action: 'saf_ls', uri: 'file:///etc/passwd' }, { action: 'set_alarm', hour: 25, minute: 0 },
      { action: 'dialog', widget: 'radio', values: ['a,b'] },
      { action: 'share_file', path: '../secret' }, { action: 'usb_request', path: '/dev/sda' },
    ]) assert.ok(validateDeviceAction(args).error, JSON.stringify(args));
  });
});

describe('intent construction', () => {
  it('open_url widened schemes allowed, dangerous refused', () => {
    for (const url of ['tel:+12045551234', 'sms:+12045551234', 'mailto:a@b.ca', 'geo:0,0?q=Winnipeg', 'market://details?id=com.termux', 'google.navigation:q=Winnipeg', 'https://example.com'])
      assert.ok(!validateDeviceAction({ action: 'open_url', url }).error, url);
    for (const url of ['intent://scan#Intent;scheme=zxing;end', 'javascript:alert(1)', 'file:///etc/passwd', 'content://x/y', 'https://user:pass@example.com'])
      assert.ok(validateDeviceAction({ action: 'open_url', url }).error, url);
  });
  it('dial/sms/maps/email compose build open-url URIs', async () => {
    assert.deepEqual(commandForDevice({ action: 'dial', to: '+1 204-555-1234' }, '/tmp'),
      ['termux-open-url', ['tel:+12045551234']]);
    assert.match(commandForDevice({ action: 'sms_compose', to: '+12045551234', text: 'hi there' }, '/tmp')[1][0],
      /^sms:\+12045551234\?body=hi%20there$/);
    assert.equal(commandForDevice({ action: 'maps_navigate', query: 'Winnipeg MB' }, '/tmp')[1][0],
      'google.navigation:q=Winnipeg%20MB');
    assert.match(commandForDevice({ action: 'email_compose', to: 'a@b.ca', title: 'Hi', text: 'Body' }, '/tmp')[1][0],
      /^mailto:a%40b\.ca\?subject=Hi&body=Body$/);
  });
  it('am intent argv for alarm/timer/calendar/open_app is exact', () => {
    assert.deepEqual(buildIntentArgv('set_alarm', { hour: 7, minute: 30, name: 'Work' }),
      ['start', '-a', 'android.intent.action.SET_ALARM', '--ei', 'android.intent.extra.alarm.HOUR', '7',
       '--ei', 'android.intent.extra.alarm.MINUTES', '30', '--ez', 'android.intent.extra.alarm.SKIP_UI', 'true',
       '--es', 'android.intent.extra.alarm.MESSAGE', 'Work']);
    assert.deepEqual(buildIntentArgv('set_timer', { seconds: 600 }).slice(0, 3),
      ['start', '-a', 'android.intent.action.SET_TIMER']);
    const cal = buildIntentArgv('calendar_event', { name: 'Visit', begin_ms: 1000, end_ms: 2000 });
    assert.ok(cal.includes('content://com.android.calendar/events') && cal.includes('1000'));
    assert.deepEqual(buildIntentArgv('open_app', { package: 'com.facebook.orca' }),
      ['start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', '-p', 'com.facebook.orca']);
  });
});

describe('doctor phone setup detection', () => {
  const termuxEnv = { PREFIX: '/data/data/com.termux/files/usr' };
  it('skips phone checks outside Termux', async () => {
    const rows = await phoneSetupRows({ run: async () => ({ ok: false, body: '' }), env: {}, home: '/home/x' });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].level, 'skip');
  });
  it('missing everything: every row carries its exact fix', async () => {
    const rows = await phoneSetupRows({ run: async () => ({ ok: false, body: '' }), env: termuxEnv, home: '/data/data/com.termux/files/home' });
    const text = rows.map((r) => r.label + ' ' + (r.hint || '')).join('\n');
    assert.match(text, /pkg install termux-api/);
    assert.match(text, /Termux:API.*SAME place/);
    assert.match(text, /termux-setup-storage/);
    assert.match(text, /Shizuku/);
    assert.match(text, /Pair device with pairing code/);
    assert.match(text, /rish_shizuku\.dex/);
    assert.ok(rows.every((r) => r.level !== 'fail'), 'phone rows never fail doctor');
  });
  it('all present: ok rows, rish alive as shell', async () => {
    const run = async (cmd) => {
      if (cmd.includes('pm path')) return { ok: true, body: 'package:/data/app/x/base.apk' };
      if (cmd.includes('rish') && cmd.includes('id')) return { ok: true, body: 'uid=2000(shell) gid=2000(shell)' };
      return { ok: true, body: '/usr/bin/x' };
    };
    const rows = await phoneSetupRows({ run, env: termuxEnv, home: '/data/data/com.termux/files/home' });
    assert.ok(rows.some((r) => r.level === 'ok' && /termux-api package installed/.test(r.label)));
    assert.ok(rows.some((r) => r.level === 'ok' && /rish\/Shizuku alive/.test(r.label)));
  });
  it('doctorChecks includes phone rows in Termux env', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-doctor-phone-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const report = await doctorChecks({
      root: dir, home: dir, env: termuxEnv, keys: [],
      run: async () => ({ ok: false, body: 'not found' }),
    });
    assert.ok(report.rows.some((r) => /termux-api package not installed/.test(r.label)));
    assert.ok(report.rows.some((r) => /Shizuku/.test(r.label + (r.hint || ''))));
  });
});

const UI_XML = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
<node index="0" text="" class="android.widget.FrameLayout" package="com.facebook.orca" bounds="[0,0][1080,2400]" clickable="false" content-desc="" resource-id=""/>
<node index="1" text="Chats" class="android.widget.TextView" package="com.facebook.orca" bounds="[40,100][300,180]" clickable="false" content-desc="" resource-id=""/>
<node index="2" text="Send" class="android.widget.Button" package="com.facebook.orca" bounds="[800,2100][1040,2220]" clickable="true" content-desc="Send message" resource-id="com.facebook.orca:id/send"/>
<node index="3" text="" class="android.widget.ImageButton" package="com.facebook.orca" bounds="[900,100][1040,220]" clickable="true" content-desc="Search" resource-id=""/>
</hierarchy>`;

describe('phone_control ui_tree + tap_text', () => {
  it('parses nodes with centers', () => {
    const nodes = parseUiTree(UI_XML);
    assert.equal(nodes.length, 4);
    const send = nodes.find((n) => n.text === 'Send');
    assert.deepEqual(send.center, [920, 2160]);
    assert.equal(send.clickable, true);
  });
  it('formats labels with tap centers for weak models', () => {
    const text = formatUiTree(parseUiTree(UI_XML));
    assert.match(text, /"Send" tap 920,2160/);
    assert.match(text, /"Search" tap 970,160/);
  });
  it('findNodeByText exact/substring, clickable preferred', () => {
    const nodes = parseUiTree(UI_XML);
    assert.equal(findNodeByText(nodes, 'send').text, 'Send');
    assert.equal(findNodeByText(nodes, 'Sea').desc, 'Search');
    assert.equal(findNodeByText(nodes, 'Nope'), null);
  });
  it('transport prefix swaps rish vs adb, quoting is safe', () => {
    assert.deepEqual(buildTransportCommand({ kind: 'rish', binary: '/home/u/rish' }, 'input tap 1 2'),
      ['/home/u/rish', ['-c', 'input tap 1 2']]);
    assert.deepEqual(buildTransportCommand({ kind: 'adb' }, 'input tap 1 2'),
      ['adb', ['shell', 'input tap 1 2']]);
    assert.equal(shellQuote("a'b"), "'a'\\''b'");
  });
  it('tap_text dumps tree then taps the label center (rish)', async () => {
    const shells = [];
    const out = await runPhoneControl({ action: 'tap_text', text: 'Send' }, { approve }, {
      transport: { kind: 'rish', binary: 'rish' },
      execFn: async (cmd, argv) => {
        shells.push([cmd, argv]);
        if (argv[1].startsWith('cat ')) return { stdout: UI_XML };
        return { stdout: '' };
      },
    });
    assert.match(out, /Tapped "Send" at 920,2160/);
    assert.deepEqual(shells.at(-1), ['rish', ['-c', 'input tap 920 2160']]);
  });
  it('tap_text miss taps nothing and lists visible labels', async () => {
    const shells = [];
    const out = await runPhoneControl({ action: 'tap_text', text: 'Settings' }, { approve }, {
      transport: { kind: 'adb' },
      execFn: async (cmd, argv) => {
        shells.push(argv[1]);
        return { stdout: argv[1].startsWith('cat ') ? UI_XML : '' };
      },
    });
    assert.match(out, /Nothing was tapped/);
    assert.match(out, /Chats/);
    assert.ok(!shells.some((s) => s.startsWith('input tap')));
  });
  it('no transport: honest setup steps, no fake success', async () => {
    const out = await runPhoneControl({ action: 'ui_tree' }, { approve }, {
      env: {}, home: '/nonexistent-home-xyz',
      commandCheck: async () => false, fileCheck: async () => false,
      execFn: async () => { throw Error('must not run'); },
    });
    assert.match(out, /not set up/);
    assert.match(out, /Pair device with pairing code/);
    assert.match(out, /uid=2000\(shell\)/);
  });
  it('status probes id and reports shell identity', async () => {
    const out = JSON.parse(await runPhoneControl({ action: 'status' }, {}, {
      transport: { kind: 'rish', binary: 'rish' },
      execFn: async () => ({ stdout: 'uid=2000(shell) gid=2000(shell)\n' }),
    }));
    assert.equal(out.ready, true);
    assert.equal(out.transport, 'rish');
  });
  it('registered in tool schema', () => {
    assert.ok(TOOL_SCHEMA.some((t) => t.name === 'phone_control'));
  });
});

describe('stubbed device layer end-to-end (fake binaries on PATH)', () => {
  it('battery + photo + clipboard + notification + rish tap in one run', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-phone-stub-'));
    const bin = path.join(dir, 'bin');
    const ws = path.join(dir, 'ws');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(bin); await mkdir(ws);
    const fake = async (name, body) => {
      const file = path.join(bin, name);
      await writeFile(file, '#!/bin/sh\n' + body + '\n');
      await chmod(file, 0o755);
    };
    await fake('termux-battery-status', 'echo \'{"percentage":85,"status":"DISCHARGING"}\'');
    await fake('termux-camera-photo', 'for last; do :; done; printf jpg > "$last"');
    await fake('termux-clipboard-get', 'echo stubbed-clipboard');
    await fake('termux-notification', 'echo "notified:$@" >> "' + dir + '/log"');
    await writeFile(path.join(dir, 'ui.xml'), UI_XML);
    await fake('rish', [
      'case "$2" in',
      '  id) echo "uid=2000(shell) gid=2000(shell)";;',
      '  uiautomator*) echo "UI hierchary dumped to: /sdcard/termux-code-ui.xml";;',
      '  cat*) cat "' + dir + '/ui.xml";;',
      '  "input tap"*) echo "tapped:$2" >> "' + dir + '/log";;',
      '  *) echo "unknown:$2" >&2; exit 1;;',
      'esac',
    ].join('\n'));
    const oldPath = process.env.PATH;
    process.env.PATH = bin + ':' + oldPath;
    t.after(async () => { process.env.PATH = oldPath; await rm(dir, { recursive: true, force: true }); });

    const ctx = { root: ws, approve };
    // Labelled stubbed: fake termux and rish binaries, real execFile + PATH.
    const battery = await runTool('device', { action: 'battery' }, ctx);
    assert.match(battery, /"percentage":85/);
    const photo = await runTool('device', { action: 'camera_photo', path: 'shot.jpg' }, ctx);
    assert.match(photo, /photo saved/);
    assert.equal(await readFile(path.join(ws, 'shot.jpg'), 'utf8'), 'jpg');
    const clip = await runTool('device', { action: 'clipboard_read' }, ctx);
    assert.match(clip, /stubbed-clipboard/);
    const notify = await runTool('device', { action: 'notify', title: 'Hi', text: 'Done' }, ctx);
    assert.match(notify, /submitted/);
    const status = JSON.parse(await runTool('phone_control', { action: 'status' }, ctx));
    assert.equal(status.ready, true);
    const tap = await runTool('phone_control', { action: 'tap_text', text: 'Send' }, ctx);
    assert.match(tap, /Tapped "Send" at 920,2160/);
    const log = await readFile(path.join(dir, 'log'), 'utf8');
    assert.match(log, /notified:-t Hi -c Done/);
    assert.match(log, /tapped:input tap 920 2160/);
  });
});

import { buildSettingsCommand, validatePhoneControl, PHONE_SETTINGS } from '../lib/phone-control.mjs';
describe('notify buttons and settings toggles', () => {
  it('notify buttons map to termux-notification argv, pairs enforced', () => {
    const cmd = commandForDevice({ action: 'notify', title: 'Job', text: 'Done?', button1_text: 'Yes', button1_action: 'termux-toast ok' }, '/tmp/ws');
    assert.deepEqual(cmd, ['termux-notification', ['-t', 'Job', '-c', 'Done?', '--button1-text', 'Yes', '--button1-action', 'termux-toast ok']]);
    assert.match(validateDeviceAction({ action: 'notify', title: 'Job', text: 'x', button1_text: 'Yes' }).error, /both/);
    assert.match(validateDeviceAction({ action: 'notify', title: 'Job', text: 'x', button1_text: 'Yes', button1_action: 'a\nb' }).error, /single-line/);
  });
  it('settings toggles are a fixed allowlist', () => {
    assert.equal(buildSettingsCommand('dnd_on'), 'cmd notification set_dnd priority');
    assert.equal(buildSettingsCommand('wifi_off'), 'svc wifi disable');
    assert.equal(buildSettingsCommand('airplane_mode_on'), null);
    assert.equal(Object.keys(PHONE_SETTINGS).length, 8);
    assert.match(validatePhoneControl({ action: 'settings', setting: 'rm_rf' }).error, /one of/);
    assert.equal(validatePhoneControl({ action: 'settings', setting: 'rotation_lock' }).action, 'settings');
  });
});

describe('phone privacy + ambiguity (2026-12-16 audit)', () => {
  it('password field text is redacted in parseUiTree', async () => {
    const { parseUiTree } = await import('../lib/phone-control.mjs');
    const xml = '<node text="hunter2" content-desc="pw" password="true" bounds="[0,0][100,50]" clickable="true"/>';
    const nodes = parseUiTree(xml);
    assert.equal(nodes[0].text, '(password field)');
    assert.equal(JSON.stringify(nodes).includes('hunter2'), false);
  });
  it('duplicate labels are ambiguous, single is not', async () => {
    const { ambiguousNodesByText } = await import('../lib/phone-control.mjs');
    const mk = (x) => ({ text: 'Send', desc: '', clickable: true, center: [x, 10] });
    assert.equal(ambiguousNodesByText([mk(10), mk(200)], 'Send').length, 2);
    assert.equal(ambiguousNodesByText([mk(10)], 'Send').length, 0);
  });
  it('key validation rejects coerced junk', async () => {
    const { validatePhoneControl } = await import('../lib/phone-control.mjs');
    assert.ok(validatePhoneControl({ action: 'key', key: true }).error);
    assert.ok(validatePhoneControl({ action: 'key', key: '' }).error);
    assert.equal(validatePhoneControl({ action: 'key', key: 'back' }).error, undefined);
  });
});
