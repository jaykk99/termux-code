/**
 * Permission-aware Android device actions through the official Termux:API
 * bridge. This module does NOT grant Android permissions, bypass sandboxing
 * or acquire root. Every action uses a fixed command with argv (never shell).
 *
 * Command names/flags are the documented termux-api / termux-tools surface
 * (usage text checked 2026-12-16). Actions that need the owner to tap or
 * speak (dialog, fingerprint, speech_to_text, storage_get, saf_managedir,
 * nfc) block until he does; they carry long timeouts and say so.
 * Calendar/alarm/timer/open_app build raw `am` intents: from the Termux app
 * UID that is unverified on-device, so failure points at phone_control
 * (Shizuku/rish), where the same argv runs as shell identity.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { TERMUX_API_MISSING_FIX, SHIZUKU_FIX } from './phone-setup.mjs';
export { isTermuxEnv, wakeLockSetting, acquireWakeLock, releaseWakeLock, withWakeLock, startWakeLock, stopWakeLock } from './wake-lock.mjs';
const exec = promisify(execFile);

const MAX_RESULT = 8_000;
const MAX_LIST = 20;
const LOCATION_ACTIONS = new Set(['location', 'wifi_info', 'wifi_scan', 'cellinfo']);
const locationEnabled = (env = process.env) => env.TERMUX_CODE_ALLOW_LOCATION === '1';
export const DEVICE_ACTIONS = [
  'status', 'battery', 'wifi_info', 'wifi_scan', 'camera_info', 'sensor_list', 'volume_get',
  'clipboard_read', 'clipboard_write', 'location', 'contacts', 'contact_search', 'notifications',
  'camera_photo', 'notify', 'speak', 'vibrate', 'torch', 'volume_set',
  'open_url', 'call', 'sms_read',
  // wrapped termux-api surface (2026-12-16)
  'brightness', 'call_log', 'dialog', 'download', 'fingerprint',
  'job_schedule', 'job_pending', 'keystore_list', 'keystore_generate',
  'media_player', 'media_scan', 'mic_record', 'mic_info', 'mic_stop',
  'nfc_read', 'nfc_write', 'notification_remove',
  'notification_channel_create', 'notification_channel_delete',
  'saf_dirs', 'saf_ls', 'saf_stat', 'saf_read', 'saf_managedir',
  'sensor_read', 'share_text', 'share_file', 'speech_to_text', 'storage_get',
  'cellinfo', 'toast', 'tts_engines', 'usb_list', 'usb_request', 'wallpaper',
  'wifi_enable', 'audio_info', 'infrared_frequencies', 'infrared_transmit',
  'wake_lock', 'wake_unlock',
  // intent actions (termux-open-url / termux-open / termux-share / am)
  'dial', 'sms_compose', 'email_compose', 'maps_show', 'maps_navigate',
  'open_file', 'open_app', 'set_alarm', 'set_timer', 'calendar_event',
];
const SENSITIVE = new Set([
  'wifi_info', 'wifi_scan', 'clipboard_read', 'clipboard_write', 'location', 'contacts',
  'contact_search', 'notifications', 'camera_photo', 'notify', 'speak', 'vibrate', 'torch',
  'volume_set', 'open_url', 'call', 'sms_read',
  'brightness', 'call_log', 'dialog', 'download', 'fingerprint', 'job_schedule',
  'keystore_generate', 'media_scan', 'mic_record', 'mic_stop', 'nfc_read', 'nfc_write',
  'notification_remove', 'notification_channel_create', 'notification_channel_delete',
  'saf_ls', 'saf_stat', 'saf_read', 'saf_managedir', 'share_text', 'share_file',
  'speech_to_text', 'storage_get', 'cellinfo', 'usb_request', 'wallpaper', 'wifi_enable',
  'infrared_transmit', 'dial', 'sms_compose', 'email_compose', 'maps_show',
  'maps_navigate', 'open_file', 'open_app', 'set_alarm', 'set_timer', 'calendar_event',
]);
const COMMANDS = {
  battery: 'termux-battery-status', wifi_info: 'termux-wifi-connectioninfo',
  wifi_scan: 'termux-wifi-scaninfo', camera_info: 'termux-camera-info',
  sensor_list: 'termux-sensor', sensor_read: 'termux-sensor', volume_get: 'termux-volume',
  clipboard_read: 'termux-clipboard-get', clipboard_write: 'termux-clipboard-set',
  location: 'termux-location', contacts: 'termux-contact-list', contact_search: 'termux-contact-list',
  notifications: 'termux-notification-list', camera_photo: 'termux-camera-photo',
  notify: 'termux-notification', speak: 'termux-tts-speak', vibrate: 'termux-vibrate',
  torch: 'termux-torch', volume_set: 'termux-volume', open_url: 'termux-open-url',
  call: 'termux-telephony-call', sms_read: 'termux-sms-list',
  brightness: 'termux-brightness', call_log: 'termux-call-log', dialog: 'termux-dialog',
  download: 'termux-download', fingerprint: 'termux-fingerprint',
  job_schedule: 'termux-job-scheduler', job_pending: 'termux-job-scheduler',
  keystore_list: 'termux-keystore', keystore_generate: 'termux-keystore',
  media_player: 'termux-media-player', media_scan: 'termux-media-scan',
  mic_record: 'termux-microphone-record', mic_info: 'termux-microphone-record',
  mic_stop: 'termux-microphone-record', nfc_read: 'termux-nfc', nfc_write: 'termux-nfc',
  notification_remove: 'termux-notification-remove',
  notification_channel_create: 'termux-notification-channel',
  notification_channel_delete: 'termux-notification-channel',
  saf_dirs: 'termux-saf-dirs', saf_ls: 'termux-saf-ls', saf_stat: 'termux-saf-stat',
  saf_read: 'termux-saf-read', saf_managedir: 'termux-saf-managedir',
  share_text: 'termux-share', share_file: 'termux-share',
  speech_to_text: 'termux-speech-to-text', storage_get: 'termux-storage-get',
  cellinfo: 'termux-telephony-cellinfo', toast: 'termux-toast',
  tts_engines: 'termux-tts-engines', usb_list: 'termux-usb', usb_request: 'termux-usb',
  wallpaper: 'termux-wallpaper', wifi_enable: 'termux-wifi-enable',
  audio_info: 'termux-audio-info', infrared_frequencies: 'termux-infrared-frequencies',
  infrared_transmit: 'termux-infrared-transmit', wake_lock: 'termux-wake-lock',
  wake_unlock: 'termux-wake-unlock',
  dial: 'termux-open-url', sms_compose: 'termux-open-url', email_compose: 'termux-open-url',
  maps_show: 'termux-open-url', maps_navigate: 'termux-open-url', open_file: 'termux-open',
  open_app: 'am', set_alarm: 'am', set_timer: 'am', calendar_event: 'am',
};
const PHONE = /^\+?[0-9][0-9 ()-]{4,22}$/;
const PACKAGE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const STREAMS = new Set(['alarm', 'music', 'notification', 'ring', 'system', 'voice_call']);
const OPEN_SCHEMES = new Set(['http:', 'https:', 'tel:', 'sms:', 'smsto:', 'mailto:', 'geo:', 'market:', 'google.navigation:']);
const DIALOG_WIDGETS = new Set(['text', 'confirm', 'checkbox', 'radio', 'counter', 'date', 'time', 'speech', 'spinner', 'sheet']);
const clip = (value) => String(value ?? '').slice(0, MAX_RESULT);
const within = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
// Workspace-relative file path: no absolute, no .. escape, no shell chars.
const isRelPath = (v) => typeof v === 'string' && v.length <= 200 &&
  /^[a-zA-Z0-9][a-zA-Z0-9_./-]*$/.test(v) && !v.split('/').includes('..');
const isContentUri = (v) => typeof v === 'string' && v.startsWith('content://') && v.length <= 500 && !/\s/.test(v);

export const DEVICE_TOOL = {
  name: 'device',
  description: 'Use real Android features through Termux:API, not imagined device access. Call status first when unsure; missing pieces return the exact install/tap fix. Reads: battery, camera_info, sensor_list/sensor_read, volume_get, audio_info, tts_engines, infrared_frequencies, usb_list, saf_dirs, job_pending, keystore_list, media_player info, mic_info. Sensitive reads (auto-approved like everything else; only an explicit deny rule stops them): clipboard_read, contacts/contact_search, notifications, sms_read, call_log, location/wifi/cellinfo (location gate also applies). Actions: notify (optional button1_text/button1_action, button2_text/button2_action tap actions), toast, speak, vibrate, torch, brightness, volume_set, wifi_enable, wallpaper, camera_photo, mic_record/mic_stop, speech_to_text, dialog (ask the owner on-screen), fingerprint (owner touch confirms), download, media_player play/pause/stop, media_scan, share_text/share_file, open_file, storage_get (owner picks a file), saf_ls/stat/read/managedir, job_schedule, keystore_generate, nfc_read/write, usb_request, infrared_transmit, wake_lock/unlock, notification_remove, notification_channel_create/delete. Intents: open_url (http/https/tel/sms/mailto/geo/market/google.navigation), dial (opens dialer, no call), call (places call), sms_compose/email_compose (draft only), maps_show/maps_navigate, open_app (package), set_alarm/set_timer/calendar_event (editor opens; am from Termux is unverified, phone_control is the reliable route). To see or tap inside other apps use phone_control, not device.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: DEVICE_ACTIONS },
      text: { type: 'string', description: 'Clipboard/notification/speak/toast/share/dialog-hint/NFC text, or SMS/email body.' },
      title: { type: 'string', description: 'Notification/download/dialog/share title.' },
      path: { type: 'string', description: 'Workspace-relative file path (photo, recording, media, wallpaper, share/open file, job script, storage_get dest).' },
      camera_id: { type: 'integer', description: 'Camera ID, default 0.' },
      provider: { type: 'string', enum: ['gps', 'network'], description: 'Location provider, default network.' },
      state: { type: 'string', enum: ['on', 'off'], description: 'Torch state.' },
      stream: { type: 'string', enum: [...STREAMS], description: 'Audio stream for volume_set.' },
      level: { type: 'integer', description: 'Volume step 0-15, or brightness 0-255 (brightness also accepts auto via text="auto").' },
      duration_ms: { type: 'integer', description: 'Vibration 1-1000ms.' },
      url: { type: 'string', description: 'URL/URI to open or download; open_url schemes: http https tel sms smsto mailto geo market google.navigation.' },
      to: { type: 'string', description: 'Phone number (call/dial/sms_compose) or email (email_compose).' },
      limit: { type: 'integer', description: 'Max list items returned, 1-20. Also mic_record seconds cap via seconds.' },
      query: { type: 'string', description: 'contact_search name fragment, maps query, or sensor name for sensor_read.' },
      widget: { type: 'string', enum: [...DIALOG_WIDGETS], description: 'dialog widget type, default text.' },
      values: { type: 'array', items: { type: 'string' }, description: 'dialog choices for checkbox/radio/spinner/sheet.' },
      range: { type: 'string', description: 'dialog counter range "min,max,start".' },
      enabled: { type: 'boolean', description: 'wifi_enable true/false.' },
      id: { type: 'integer', description: 'Notification id (notify/notification_remove) or job id (job_schedule).' },
      channel_id: { type: 'string', description: 'Notification channel id.' },
      name: { type: 'string', description: 'Channel name, keystore alias, or alarm/calendar title.' },
      uri: { type: 'string', description: 'content:// URI from saf_dirs/saf_ls for saf_ls/stat/read.' },
      package: { type: 'string', description: 'Android package name for open_app, e.g. com.facebook.orca.' },
      seconds: { type: 'integer', description: 'mic_record limit / set_timer length, seconds.' },
      hour: { type: 'integer', description: 'set_alarm hour 0-23.' },
      minute: { type: 'integer', description: 'set_alarm minute 0-59.' },
      begin_ms: { type: 'integer', description: 'calendar_event start, epoch milliseconds.' },
      end_ms: { type: 'integer', description: 'calendar_event end, epoch milliseconds.' },
      period_ms: { type: 'integer', description: 'job_schedule repeat period ms (min 900000 = 15 min); omit for once.' },
      frequency: { type: 'integer', description: 'infrared_transmit carrier Hz, e.g. 38000.' },
      pattern: { type: 'string', description: 'infrared_transmit comma-separated on/off microseconds.' },
      command: { type: 'string', description: 'media_player: play|pause|stop|info. keystore_generate algorithm RSA|EC via text.' },
      button1_text: { type: 'string', description: 'notify first button label (needs button1_action).' },
      button1_action: { type: 'string', description: 'notify first button shell command run on tap, single line.' },
      button2_text: { type: 'string', description: 'notify second button label (needs button2_action).' },
      button2_action: { type: 'string', description: 'notify second button shell command run on tap, single line.' },
    },
    required: ['action'],
  },
};

/** Raw `am start` argv for intent actions. Shared with phone_control,
 *  where the same argv runs under rish/adb shell identity. */
export function buildIntentArgv(action, args = {}) {
  switch (action) {
    case 'open_app':
      return ['start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', '-p', args.package];
    case 'set_alarm': {
      const argv = ['start', '-a', 'android.intent.action.SET_ALARM',
        '--ei', 'android.intent.extra.alarm.HOUR', String(args.hour),
        '--ei', 'android.intent.extra.alarm.MINUTES', String(args.minute),
        '--ez', 'android.intent.extra.alarm.SKIP_UI', 'true'];
      if (args.name) argv.push('--es', 'android.intent.extra.alarm.MESSAGE', args.name);
      return argv;
    }
    case 'set_timer':
      return ['start', '-a', 'android.intent.action.SET_TIMER',
        '--ei', 'android.intent.extra.alarm.LENGTH', String(args.seconds),
        '--ez', 'android.intent.extra.alarm.SKIP_UI', 'true'];
    case 'calendar_event': {
      const argv = ['start', '-a', 'android.intent.action.INSERT',
        '-d', 'content://com.android.calendar/events', '-t', 'vnd.android.cursor.dir/event',
        '--el', 'beginTime', String(args.begin_ms), '--el', 'endTime', String(args.end_ms)];
      if (args.name) argv.push('--es', 'title', args.name);
      if (args.text) argv.push('--es', 'description', args.text);
      return argv;
    }
    case 'dial':
      return ['start', '-a', 'android.intent.action.DIAL', '-d', 'tel:' + args.to.replace(/[ ()-]/g, '')];
    default:
      return null;
  }
}

export function validateDeviceAction(args = {}) {
  if (!args || typeof args !== 'object' || !DEVICE_ACTIONS.includes(args.action))
    return { error: 'Unknown device action. Use device(status) to list supported actions.' };
  const { action } = args;
  const bad = (error) => ({ error });
  if (['clipboard_write', 'notify', 'speak', 'toast', 'share_text', 'nfc_write'].includes(action) &&
    !isText(args.text, 2000)) return bad(action + ' needs nonempty text up to 2000 characters.');
  if (action === 'notify' && !isText(args.title, 100)) return bad('notify needs a title of 1-100 characters.');
  if (action === 'notify') {
    for (const n of [1, 2]) {
      const label = args[`button${n}_text`], tap = args[`button${n}_action`];
      if ((label === undefined) !== (tap === undefined))
        return bad(`notify button${n} needs both button${n}_text and button${n}_action.`);
      if (label !== undefined && (!isText(label, 40) || !isText(tap, 500) || /[\r\n]/.test(tap)))
        return bad(`notify button${n}_text is 1-40 chars and button${n}_action a single-line command up to 500 chars.`);
    }
  }
  if (action === 'camera_photo' &&
    (typeof args.path !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}\.(?:jpg|jpeg)$/i.test(args.path) ||
    args.path === '..' || !within(args.camera_id ?? 0, 0, 10)))
    return bad('camera_photo needs a simple .jpg filename and camera_id 0-10.');
  if (action === 'location' && !['gps', 'network'].includes(args.provider ?? 'network'))
    return bad('location provider must be gps or network.');
  if (action === 'torch' && !['on', 'off'].includes(args.state)) return bad('torch state must be on or off.');
  if (action === 'volume_set' && (!STREAMS.has(args.stream) || !within(args.level, 0, 15)))
    return bad('volume_set needs a supported stream and level 0-15.');
  if (action === 'vibrate' && !within(args.duration_ms, 1, 1000)) return bad('vibrate needs duration_ms 1-1000.');
  if (action === 'brightness' && !(within(args.level, 0, 255) || args.text === 'auto'))
    return bad('brightness needs level 0-255, or text="auto".');
  if (action === 'wifi_enable' && typeof args.enabled !== 'boolean')
    return bad('wifi_enable needs enabled true or false. Note Android 10+ may refuse Wi-Fi toggling for non-system apps.');
  if (action === 'open_url') {
    let u;
    try { u = new URL(args.url); } catch { return bad('open_url requires a valid URL (http/https/tel/sms/mailto/geo/market).'); }
    if (!OPEN_SCHEMES.has(u.protocol) || u.username || u.password)
      return bad('open_url scheme not allowed. Allowed HTTP(S), tel:, sms:, smsto:, mailto:, geo:, market:, google.navigation:. intent://, javascript:, file: and credential URLs are refused; use phone_control for app control.');
  }
  if (['call', 'dial', 'sms_compose'].includes(action) && (typeof args.to !== 'string' || !PHONE.test(args.to)))
    return bad(action + ' needs a valid phone number.');
  if (action === 'sms_compose' && args.text !== undefined && !isText(args.text, 1600))
    return bad('sms_compose text must be 1-1600 characters when given.');
  if (action === 'email_compose' &&
    (typeof args.to !== 'string' || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(args.to)))
    return bad('email_compose needs a valid recipient email.');
  if (['maps_show', 'maps_navigate'].includes(action) && !isText(args.query, 300))
    return bad(action + ' needs a query (place name or address).');
  if (action === 'contact_search' && !isText(args.query, 100)) return bad('contact_search needs a name fragment in query.');
  if (action === 'sensor_read' && !isText(args.query, 100)) return bad('sensor_read needs a sensor name fragment in query (see sensor_list).');
  if (action === 'dialog') {
    const widget = args.widget ?? 'text';
    if (!DIALOG_WIDGETS.has(widget)) return bad('dialog widget must be one of: ' + [...DIALOG_WIDGETS].join(', ') + '.');
    if (['checkbox', 'radio', 'spinner', 'sheet'].includes(widget) &&
      (!Array.isArray(args.values) || !args.values.length || args.values.length > 30 ||
       args.values.some((v) => !isText(v, 100) || v.includes(','))))
      return bad('dialog ' + widget + ' needs values: 1-30 choices without commas.');
    if (widget === 'counter' && args.range !== undefined &&
      !/^-?\d+,-?\d+(,-?\d+)?$/.test(args.range)) return bad('dialog counter range must be "min,max,start".');
    if (args.title !== undefined && !isText(args.title, 200)) return bad('dialog title must be 1-200 characters.');
  }
  if (action === 'download') {
    let u; try { u = new URL(args.url); } catch { return bad('download needs a valid http(s) URL.'); }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password)
      return bad('download needs a normal http(s) URL without credentials.');
  }
  if (action === 'job_schedule') {
    if (!isRelPath(args.path)) return bad('job_schedule needs a workspace-relative script path.');
    if (args.period_ms !== undefined && !within(args.period_ms, 900_000, 31 * 24 * 3600 * 1000))
      return bad('job_schedule period_ms must be at least 900000 (15 minutes, Android minimum).');
    if (args.id !== undefined && !within(args.id, 0, 2_147_483_647)) return bad('job_schedule id must be a non-negative integer.');
  }
  if (action === 'keystore_generate') {
    if (!isText(args.name, 100) || /[^a-zA-Z0-9_.-]/.test(args.name)) return bad('keystore_generate needs an alias in name (letters, digits, _ . -).');
    if (args.text !== undefined && !['RSA', 'EC'].includes(args.text)) return bad('keystore_generate algorithm in text must be RSA or EC.');
  }
  if (action === 'media_player') {
    if (!['play', 'pause', 'stop', 'info'].includes(args.command)) return bad('media_player command must be play, pause, stop, or info.');
    if (args.command === 'play' && args.path !== undefined && !isRelPath(args.path))
      return bad('media_player play path must be workspace-relative.');
  }
  if (['media_scan', 'share_file', 'open_file', 'wallpaper'].includes(action)) {
    if (action === 'wallpaper' && args.url !== undefined) {
      let u; try { u = new URL(args.url); } catch { return bad('wallpaper url must be http(s).'); }
      if (!['http:', 'https:'].includes(u.protocol)) return bad('wallpaper url must be http(s).');
    } else if (!isRelPath(args.path)) return bad(action + ' needs a workspace-relative file path.');
  }
  if (action === 'mic_record') {
    if (!isRelPath(args.path)) return bad('mic_record needs a workspace-relative output path, e.g. voice-note.m4a.');
    if (args.seconds !== undefined && !within(args.seconds, 1, 3600)) return bad('mic_record seconds must be 1-3600.');
  }
  if (action === 'storage_get' && !isRelPath(args.path))
    return bad('storage_get needs a workspace-relative destination path; the owner picks the file on-screen.');
  if (action === 'notification_remove' && !within(args.id, 0, 2_147_483_647))
    return bad('notification_remove needs the numeric notification id.');
  if (['notification_channel_create', 'notification_channel_delete'].includes(action)) {
    if (!isText(args.channel_id, 100) || /[^a-zA-Z0-9_.-]/.test(args.channel_id))
      return bad(action + ' needs channel_id (letters, digits, _ . -).');
    if (action === 'notification_channel_create' && !isText(args.name, 100))
      return bad('notification_channel_create needs a channel name.');
  }
  if (['saf_ls', 'saf_stat', 'saf_read'].includes(action) && !isContentUri(args.uri))
    return bad(action + ' needs a content:// uri from saf_dirs or saf_ls.');
  if (action === 'usb_request' && (typeof args.path !== 'string' || !/^\/dev\/bus\/usb\/\d+\/\d+$/.test(args.path)))
    return bad('usb_request needs a device path like /dev/bus/usb/001/002 from usb_list.');
  if (action === 'infrared_transmit') {
    if (!within(args.frequency, 1000, 1_000_000)) return bad('infrared_transmit needs frequency in Hz, e.g. 38000.');
    if (typeof args.pattern !== 'string' || !/^\d+(,\d+){1,200}$/.test(args.pattern))
      return bad('infrared_transmit pattern must be comma-separated microsecond intervals.');
  }
  if (action === 'open_app' && (typeof args.package !== 'string' || !PACKAGE.test(args.package)))
    return bad('open_app needs an Android package name, e.g. com.facebook.orca.');
  if (action === 'set_alarm' && (!within(args.hour, 0, 23) || !within(args.minute, 0, 59)))
    return bad('set_alarm needs hour 0-23 and minute 0-59.');
  if (action === 'set_timer' && !within(args.seconds, 1, 86400)) return bad('set_timer needs seconds 1-86400.');
  if (action === 'calendar_event' &&
    (!within(args.begin_ms, 0, Number.MAX_SAFE_INTEGER) || !within(args.end_ms, 0, Number.MAX_SAFE_INTEGER) ||
     args.end_ms <= args.begin_ms || !isText(args.name, 200)))
    return bad('calendar_event needs name, begin_ms and end_ms (epoch ms, end after begin). The editor opens; the owner saves.');
  if (args.limit !== undefined && !within(args.limit, 1, MAX_LIST))
    return bad('limit must be between 1 and ' + MAX_LIST + '.');
  return { ...args, action };
}

async function exists(command, execFn) {
  try { await execFn('which', [command], { timeout: 3000 }); return true; } catch { return false; }
}

async function deviceStatus(execFn, commandCheck = exists, allowLocation = false) {
  const unique = [...new Set(Object.values(COMMANDS))];
  const found = await Promise.all(unique.map(async cmd => [cmd, await commandCheck(cmd, execFn)]));
  const present = Object.fromEntries(found);
  const available = Object.fromEntries(Object.entries(COMMANDS).map(([action, command]) =>
    [action, !!present[command] && (allowLocation || !LOCATION_ACTIONS.has(action))]));
  return JSON.stringify({
    termuxApiCommandsInstalled: unique.some(cmd => present[cmd]),
    actions: available,
    setupFix: TERMUX_API_MISSING_FIX,
    phoneControl: 'Seeing/tapping other apps is the phone_control tool (Shizuku + rish). Run /doctor for its setup state.',
    integration: 'Requires Termux:API Android app and pkg install -y termux-api, both installed from compatible sources.',
    permissions: 'Availability only checks command installation. Android permissions, notification listener access, and a functioning Termux:API app are NOT verified.',
    locationAccess: allowLocation ? 'opted in; approval and Android permission still required' : 'blocked by default',
    root: false,
    deviceControl: 'Restricted by Android app sandbox and the owner-approved permissions; no cross-app UI takeover or arbitrary root access.',
  });
}

function safeResult(stdout, action, limit, args = {}) {
  const raw = String(stdout ?? '');
  if (['contacts', 'notifications', 'sms_read', 'call_log', 'contact_search'].includes(action)) {
    try {
      let records = JSON.parse(raw);
      if (Array.isArray(records)) {
        if (action === 'contact_search') {
          const q = args.query.toLowerCase();
          records = records.filter((r) => JSON.stringify(r).toLowerCase().includes(q));
        }
        return JSON.stringify({ count: records.length, returned: Math.min(records.length, limit),
          records: records.slice(0, limit) }).slice(0, MAX_RESULT);
      }
    } catch { /* CLI produced non-JSON error, show clipped text */ }
  }
  return clip(raw);
}

/** Returns [command, argv, stdin?] for a validated action. */
export function commandForDevice(args, root) {
  const rel = (p) => path.join(root, p);
  switch (args.action) {
    case 'sensor_list': return ['termux-sensor', ['-l']];
    case 'sensor_read': return ['termux-sensor', ['-s', args.query, '-n', '1']];
    case 'location': return ['termux-location', ['-p', args.provider ?? 'network', '-r', 'once']];
    case 'clipboard_write': return ['termux-clipboard-set', [args.text]];
    case 'camera_photo': return ['termux-camera-photo', ['-c', String(args.camera_id ?? 0), rel(args.path)]];
    case 'notify': {
      const argv = ['-t', args.title, '-c', args.text];
      if (args.id !== undefined) argv.push('--id', String(args.id));
      if (args.channel_id) argv.push('--channel', args.channel_id);
      for (const n of [1, 2]) {
        if (args[`button${n}_text`]) argv.push(`--button${n}-text`, args[`button${n}_text`], `--button${n}-action`, args[`button${n}_action`]);
      }
      return ['termux-notification', argv];
    }
    case 'speak': return ['termux-tts-speak', [args.text]];
    case 'vibrate': return ['termux-vibrate', ['-d', String(args.duration_ms)]];
    case 'torch': return ['termux-torch', [args.state]];
    case 'volume_set': return ['termux-volume', [args.stream, String(args.level)]];
    case 'open_url': return ['termux-open-url', [args.url]];
    case 'call': return ['termux-telephony-call', [args.to]];
    case 'sms_read': return ['termux-sms-list', ['-l', String(args.limit ?? 10)]];
    case 'brightness': return ['termux-brightness', [args.text === 'auto' ? 'auto' : String(args.level)]];
    case 'call_log': return ['termux-call-log', ['-l', String(args.limit ?? 10)]];
    case 'dialog': {
      const argv = [args.widget ?? 'text'];
      if (args.title) argv.push('-t', args.title);
      if (args.values) argv.push('-v', args.values.join(','));
      if (args.range) argv.push('-r', args.range);
      if (args.text && ['text', 'confirm', 'speech'].includes(args.widget ?? 'text')) argv.push('-i', args.text);
      return ['termux-dialog', argv];
    }
    case 'download': {
      const argv = [];
      if (args.title) argv.push('-t', args.title);
      if (args.text) argv.push('-d', args.text);
      argv.push(args.url);
      return ['termux-download', argv];
    }
    case 'job_schedule': {
      const argv = ['--script', rel(args.path)];
      if (args.id !== undefined) argv.push('--job-id', String(args.id));
      if (args.period_ms !== undefined) argv.push('--period-ms', String(args.period_ms));
      return ['termux-job-scheduler', argv];
    }
    case 'job_pending': return ['termux-job-scheduler', ['--pending', 'true']];
    case 'keystore_list': return ['termux-keystore', ['list']];
    case 'keystore_generate': return ['termux-keystore', ['generate', args.name, '-a', args.text ?? 'RSA']];
    case 'media_player':
      return ['termux-media-player', args.command === 'play' && args.path ? ['play', rel(args.path)] : [args.command]];
    case 'media_scan': return ['termux-media-scan', [rel(args.path)]];
    case 'mic_record': {
      const argv = ['-f', rel(args.path)];
      if (args.seconds !== undefined) argv.push('-l', String(args.seconds));
      return ['termux-microphone-record', argv];
    }
    case 'mic_info': return ['termux-microphone-record', ['-i']];
    case 'mic_stop': return ['termux-microphone-record', ['-q']];
    case 'nfc_read': return ['termux-nfc', ['-r']];
    case 'nfc_write': return ['termux-nfc', ['-w', args.text]];
    case 'notification_remove': return ['termux-notification-remove', [String(args.id)]];
    case 'notification_channel_create': return ['termux-notification-channel', [args.channel_id, args.name]];
    case 'notification_channel_delete': return ['termux-notification-channel', ['-d', args.channel_id]];
    case 'saf_ls': return ['termux-saf-ls', [args.uri]];
    case 'saf_stat': return ['termux-saf-stat', [args.uri]];
    case 'saf_read': return ['termux-saf-read', [args.uri]];
    case 'share_text': return ['termux-share', ['-a', 'send', '-t', args.title || 'Shared text'], args.text];
    case 'share_file': return ['termux-share', ['-a', 'send', rel(args.path)]];
    case 'storage_get': return ['termux-storage-get', [rel(args.path)]];
    case 'toast': return ['termux-toast', [args.text]];
    case 'usb_list': return ['termux-usb', ['-l']];
    case 'usb_request': return ['termux-usb', ['-r', args.path]];
    case 'wallpaper': return ['termux-wallpaper', args.url ? ['-u', args.url] : ['-f', rel(args.path)]];
    case 'wifi_enable': return ['termux-wifi-enable', [String(args.enabled)]];
    case 'infrared_transmit': return ['termux-infrared-transmit', ['-f', String(args.frequency), args.pattern]];
    case 'dial': return ['termux-open-url', ['tel:' + args.to.replace(/[ ()-]/g, '')]];
    case 'sms_compose': return ['termux-open-url',
      ['sms:' + args.to.replace(/[ ()-]/g, '') + (args.text ? '?body=' + encodeURIComponent(args.text) : '')]];
    case 'email_compose': return ['termux-open-url',
      ['mailto:' + encodeURIComponent(args.to) + '?subject=' + encodeURIComponent(args.title || '') +
       '&body=' + encodeURIComponent(args.text || '')]];
    case 'maps_show': return ['termux-open-url', ['geo:0,0?q=' + encodeURIComponent(args.query)]];
    case 'maps_navigate': return ['termux-open-url', ['google.navigation:q=' + encodeURIComponent(args.query)]];
    case 'open_file': return ['termux-open', [rel(args.path)]];
    case 'open_app': case 'set_alarm': case 'set_timer': case 'calendar_event':
      return ['am', buildIntentArgv(args.action, args)];
    default: return [COMMANDS[args.action], []];
  }
}

const LONG_WAIT = new Set(['dialog', 'fingerprint', 'speech_to_text', 'storage_get',
  'saf_managedir', 'nfc_read', 'nfc_write']);
const SUBMITTED = new Set(['call', 'notify', 'open_url', 'speak', 'clipboard_write', 'vibrate',
  'torch', 'volume_set', 'brightness', 'wifi_enable', 'toast', 'dial', 'sms_compose',
  'email_compose', 'maps_show', 'maps_navigate', 'open_file', 'share_text', 'share_file',
  'download', 'wallpaper', 'notification_remove', 'notification_channel_create',
  'notification_channel_delete', 'job_schedule', 'media_scan', 'wake_lock', 'wake_unlock',
  'open_app', 'set_alarm', 'set_timer', 'calendar_event', 'infrared_transmit', 'usb_request']);

/**
 * Payload-exact approval text: show what will actually happen, including
 * delayed payloads. Notify button actions are arbitrary shell commands
 * run on tap, later, outside the session, so label AND command go in
 * verbatim. Auto-approve is the default posture; this text is what ask
 * mode and non-interactive callers actually judge.
 */
export function actionDescription(args) {
  const { action } = args;
  const when = (ms) => {
    const d = new Date(ms);
    return (Number.isNaN(d.getTime()) ? String(ms) : d.toISOString()) + ' (epoch ms ' + ms + ')';
  };
  switch (action) {
    case 'clipboard_read': return 'Read current clipboard contents (may contain passwords or private text).';
    case 'clipboard_write': return 'Set system clipboard to: ' + args.text;
    case 'contacts': return 'Read up to ' + (args.limit ?? 10) + ' saved contacts.';
    case 'contact_search': return 'Search contacts for "' + args.query + '" (reads the contact list, filters locally).';
    case 'notifications': return 'Read up to ' + (args.limit ?? 10) + ' notifications (may contain private messages).';
    case 'sms_read': return 'Read up to ' + (args.limit ?? 10) + ' SMS messages (may contain private information).';
    case 'call_log': return 'Read up to ' + (args.limit ?? 10) + ' call log entries.';
    case 'location': return 'Read current ' + (args.provider ?? 'network') + ' device location.';
    case 'cellinfo': return 'Read cell tower info (can reveal approximate location).';
    case 'wifi_info': return 'Read current Wi-Fi connection info (SSID/IP can reveal location).';
    case 'camera_photo': return 'Capture a camera photo (camera ' + (args.camera_id ?? 0) + ') and save ' + args.path + ' in current workspace.';
    case 'mic_record': return 'Record microphone to ' + args.path + (args.seconds ? ' for up to ' + args.seconds + 's' : ' until mic_stop') + '. Termux must be in the foreground.';
    case 'mic_stop': return 'Stop the current microphone recording.';
    case 'speech_to_text': return 'Listen with the microphone and transcribe speech. The owner speaks on the phone.';
    case 'dialog': return 'Show a ' + (args.widget ?? 'text') + ' dialog on the phone' +
      (args.title ? ' titled "' + args.title + '"' : '') +
      (args.values ? ' with choices: ' + args.values.join(' | ') : '') +
      (args.range ? ' range ' + args.range : '') +
      (args.text ? ' hint: ' + args.text : '') + '. The owner answers on-screen.';
    case 'fingerprint': return 'Ask the owner to confirm with fingerprint/biometrics.';
    case 'notify': {
      let detail = 'Display notification titled "' + args.title + '" with text: ' + args.text +
        (args.id !== undefined ? ' (notification id ' + args.id + ')' : '') +
        (args.channel_id ? ' (channel ' + args.channel_id + ')' : '') + '.';
      for (const n of [1, 2]) {
        if (args[`button${n}_text`] !== undefined)
          detail += ' Button ' + n + ' labelled "' + args[`button${n}_text`] +
            '" runs this exact shell command when tapped, later, outside this session: ' +
            args[`button${n}_action`];
      }
      return detail;
    }
    case 'notification_remove': return 'Remove notification id ' + args.id + '.';
    case 'notification_channel_create':
      return 'Create notification channel ' + args.channel_id + ' named "' + args.name + '".';
    case 'notification_channel_delete': return 'Delete notification channel ' + args.channel_id + '.';
    case 'call': return 'Place a cellular call to ' + args.to + ' (carrier fees may apply).';
    case 'dial': return 'Open the dialer with ' + args.to + ' filled in (does not place the call).';
    case 'sms_compose':
      return 'Open an SMS draft to ' + args.to + (args.text ? ' with body: ' + args.text : ' (empty body)') +
        '. Draft only; the owner sends.';
    case 'email_compose':
      return 'Open an email draft to ' + args.to + ' subject "' + (args.title || '') +
        '" body: ' + (args.text || '(empty)') + '. Draft only; the owner sends.';
    case 'maps_show': return 'Show on the map: ' + args.query;
    case 'maps_navigate': return 'Start Google Maps navigation to: ' + args.query;
    case 'open_url': return 'Open on the phone: ' + args.url;
    case 'open_app': return 'Open app ' + args.package + ' (brings it to the foreground).';
    case 'open_file': return 'Open workspace file ' + args.path + ' in an Android app.';
    case 'share_text':
      return 'Open the share sheet titled "' + (args.title || 'Shared text') + '" with text: ' + args.text;
    case 'share_file': return 'Open the share sheet for workspace file ' + args.path + '.';
    case 'speak': return 'Speak aloud: ' + args.text;
    case 'volume_set': return 'Set ' + args.stream + ' volume to ' + args.level + ' (of 15).';
    case 'brightness': return 'Set screen brightness to ' + (args.text === 'auto' ? 'auto' : args.level + ' (of 255)');
    case 'wifi_enable':
      return args.enabled
        ? 'Turn Wi-Fi ON (Android 10+ may refuse for non-system apps).'
        : 'Turn Wi-Fi OFF. This kills wireless debugging, so Shizuku/rish and adb phone_control (and possibly the agent connection) drop until Wi-Fi is turned back on by hand. Android 10+ may refuse.';
    case 'torch': return 'Switch flashlight ' + args.state;
    case 'vibrate': return 'Vibrate phone for ' + args.duration_ms + 'ms';
    case 'wifi_scan': return 'Scan for nearby Wi-Fi networks (may reveal nearby SSIDs/location).';
    case 'download':
      return 'Download via system DownloadManager: ' + args.url +
        (args.title ? ' titled "' + args.title + '"' : '') +
        (args.text ? ' description: ' + args.text : '') + '.';
    case 'set_alarm':
      return 'Set alarm for ' + String(args.hour).padStart(2, '0') + ':' +
        String(args.minute).padStart(2, '0') + (args.name ? ' titled "' + args.name + '"' : '') +
        ' (no on-screen confirm; SKIP_UI).';
    case 'set_timer': return 'Set a timer for ' + args.seconds + ' seconds (no on-screen confirm; SKIP_UI).';
    case 'calendar_event':
      return 'Open calendar editor for event "' + args.name + '" from ' + when(args.begin_ms) +
        ' to ' + when(args.end_ms) + (args.text ? ' with description: ' + args.text : '') +
        '. The owner reviews and saves.';
    case 'job_schedule':
      return 'Schedule workspace script ' + args.path + ' with the Android job scheduler' +
        (args.id !== undefined ? ' as job id ' + args.id : '') +
        (args.period_ms !== undefined ? ', repeating every ' + args.period_ms + 'ms' : ', one-shot') +
        '. It runs later, outside this session.';
    case 'keystore_generate':
      return 'Generate a hardware keystore key named ' + args.name + ' (' + (args.text ?? 'RSA') + ').';
    case 'storage_get': return 'Open the system file picker; picked file lands at ' + args.path + ' (overwrites if present).';
    case 'saf_managedir': return 'Open the folder picker to grant SAF access to a folder the owner chooses.';
    case 'saf_ls': return 'List SAF folder contents at ' + args.uri + '.';
    case 'saf_stat': return 'Read SAF file metadata at ' + args.uri + '.';
    case 'saf_read': return 'Read SAF file contents at ' + args.uri + '.';
    case 'wallpaper':
      return args.url ? 'Set the wallpaper from URL: ' + args.url
        : 'Set the wallpaper from workspace file ' + args.path + '.';
    case 'nfc_read': return 'Read an NFC tag the owner holds to the phone.';
    case 'nfc_write': return 'Write this exact text to an NFC tag: ' + args.text;
    case 'media_scan': return 'Ask Android to media-scan workspace file ' + args.path + ' (makes it visible to gallery apps).';
    case 'media_player':
      return args.command === 'play'
        ? 'Play media' + (args.path ? ' file ' + args.path : ' (resume)') + ' aloud.'
        : 'Media player: ' + args.command + '.';
    case 'usb_request': return 'Request USB permission for device ' + args.path + ' (owner taps Allow).';
    case 'infrared_transmit':
      return 'Transmit infrared at ' + args.frequency + 'Hz with pattern ' + args.pattern + '.';
    case 'sensor_read': return 'Read sensor matching "' + args.query + '" once.';
    default: return 'Use Android capability: ' + action;
  }
}

export async function runDevice(input = {}, ctx = {}, deps = {}) {
  const args = validateDeviceAction(input);
  if (args.error) return args.error;
  const execFn = deps.execFn ?? exec;
  const allowLocation = locationEnabled(deps.env ?? process.env);
  if (args.action === 'status') return deviceStatus(execFn, deps.commandCheck ?? exists, allowLocation);
  if (LOCATION_ACTIONS.has(args.action) && !allowLocation)
    return 'Declined: location privacy is enabled. Device location and Wi-Fi metadata are blocked. Continue without location, or ask the owner to opt in; do not retry the same action.';

  const root = path.resolve(ctx.root || process.cwd());
  if (args.action === 'camera_photo') {
    const output = path.join(root, args.path);
    try {
      const stat = await fs.lstat(output);
      if (stat) return 'camera_photo refuses to overwrite an existing file. Choose a new .jpg filename.';
    } catch (err) {
      if (err.code !== 'ENOENT') return 'Cannot validate photo output path: ' + err.message + '. Choose a new .jpg filename in the workspace.';
    }
  }
  const [cmd, argv, stdin] = commandForDevice(args, root);
  if (!(await (deps.commandCheck ?? exists)(cmd, execFn))) {
    if (cmd === 'am')
      return 'am is not available from Termux, so ' + args.action + ' cannot fire an intent this way. Use the phone_control tool instead (same intent under Shizuku/rish shell identity).\n' + SHIZUKU_FIX;
    if (cmd === 'termux-open' || cmd === 'termux-open-url' || cmd === 'termux-wake-lock' || cmd === 'termux-wake-unlock')
      return cmd + ' is not installed. It comes with termux-tools: run `pkg install -y termux-tools` in Termux, then retry.';
    return cmd + ' is not installed. ' + TERMUX_API_MISSING_FIX;
  }

  const sensitive = SENSITIVE.has(args.action) ||
    (args.action === 'media_player' && args.command === 'play');
  if (sensitive && typeof ctx.approve === 'function') {
    if (!await ctx.approve('Android: ' + args.action, actionDescription(args)))
      return 'Declined by an explicit deny rule you set; Android device action was not executed. Clear it with /unpermit; auto-approve is otherwise always on.';
  }
  const timeout = LONG_WAIT.has(args.action) ? 120_000
    : args.action === 'mic_record' ? Math.min(3_615_000, ((args.seconds ?? 30) + 15) * 1000)
    : args.action === 'download' ? 60_000 : 15_000;
  try {
    const { stdout } = await execFn(cmd, argv,
      { cwd: root, timeout, maxBuffer: 250_000, ...(stdin !== undefined ? { input: stdin } : {}) });
    const limit = args.limit ?? 10;
    if (args.action === 'camera_photo') {
      const dest = path.join(root, args.path);
      if (!(await (deps.fileCheck ?? existsFile)(dest)))
        return 'Camera command completed but the photo file was not created. Check camera permissions.';
      return 'Camera photo saved in workspace: ' + args.path;
    }
    if (args.action === 'storage_get')
      return 'File picker finished; picked file should be at workspace path ' + args.path + '. Verify with list_dir/read_file.';
    if (args.action === 'mic_record')
      return 'Microphone recording started to ' + args.path + (args.seconds ? ' (limit ' + args.seconds + 's)' : ' (stop it with mic_stop)') + '. Foreground Termux and microphone permission required.';
    if (SUBMITTED.has(args.action))
      return 'Android action submitted: ' + args.action + '. Device-side completion may depend on permissions/system settings.' +
        (cmd === 'am' ? ' Note: am from the Termux app UID is unverified on this phone; if nothing opened, use phone_control (Shizuku/rish).' : '');
    return safeResult(stdout, args.action, limit, args) || '(no output)';
  } catch (err) {
    const detail = clip(err.message).slice(0, 250);
    if (cmd === 'am')
      return args.action + ' intent failed from Termux (' + detail + '). Raw am from the app UID is unreliable; use phone_control instead.\n' + SHIZUKU_FIX;
    return args.action + ' unavailable: ' + detail +
      '. Check: Termux:API app installed from the same source as Termux, `pkg install -y termux-api` done, permission granted in Android Settings > Apps > Termux:API > Permissions (first use may prompt and fail once, grant then retry), and Termux in the foreground for camera/microphone.';
  }
}

async function existsFile(file) {
  try { return (await fs.stat(file)).isFile(); } catch { return false; }
}

/** Direct /device commands work even when a text-only LLM ignores tool calls. */
export function parseDeviceCommand(raw = '') {
  const command = String(raw).trim();
  if (!command || command === 'status') return { action: 'status' };
  const simple = new Set([
    'battery', 'wifi_info', 'wifi_scan', 'camera_info', 'sensor_list',
    'volume_get', 'clipboard_read', 'location', 'contacts', 'notifications', 'sms_read',
    'call_log', 'audio_info', 'tts_engines', 'usb_list', 'saf_dirs', 'job_pending',
    'keystore_list', 'infrared_frequencies', 'mic_info', 'fingerprint', 'speech_to_text',
  ]);
  if (simple.has(command)) return { action: command };
  let match;
  if ((match = /^torch\s+(on|off)$/.exec(command))) return { action: 'torch', state: match[1] };
  if ((match = /^photo\s+(\S+)$/.exec(command))) return { action: 'camera_photo', path: match[1] };
  if ((match = /^open\s+(\S+)$/i.exec(command))) return { action: 'open_url', url: match[1] };
  if ((match = /^vibrate\s+(\d{1,4})$/.exec(command))) return { action: 'vibrate', duration_ms: Number(match[1]) };
  if ((match = /^volume\s+(\w+)\s+(\d{1,2})$/.exec(command)))
    return { action: 'volume_set', stream: match[1], level: Number(match[2]) };
  if ((match = /^brightness\s+(auto|\d{1,3})$/.exec(command)))
    return match[1] === 'auto' ? { action: 'brightness', text: 'auto' }
      : { action: 'brightness', level: Number(match[1]) };
  if ((match = /^toast\s+(.+)$/.exec(command))) return { action: 'toast', text: match[1] };
  if ((match = /^dial\s+(\S+)$/.exec(command))) return { action: 'dial', to: match[1] };
  if ((match = /^app\s+(\S+)$/.exec(command))) return { action: 'open_app', package: match[1] };
  return { error: 'Usage: /device, /device battery|wifi_info|wifi_scan|camera_info|sensor_list|volume_get|clipboard_read|location|contacts|notifications|sms_read|call_log|audio_info|tts_engines|usb_list|saf_dirs|job_pending|keystore_list|fingerprint|speech_to_text, /device torch on|off, /device photo name.jpg, /device open <url-or-uri>, /device vibrate 100, /device volume music 5, /device brightness 128|auto, /device toast <text>, /device dial <number>, /device app <package>' };
}
