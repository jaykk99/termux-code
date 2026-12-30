/**
 * Automatic Android wake lock for long turns on Termux.
 *
 * Termux's `termux-wake-lock` comes from termux-tools and needs no popup.
 * The switch defaults on inside Termux and off elsewhere; set `wakeLock: false`
 * in the project/user config, or TERMUX_CODE_WAKE_LOCK=off, to turn it off.
 * Every call is best effort: a missing command never breaks a turn.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
let holdCount = 0;

export function isTermuxEnv(env = process.env) {
  const prefix = String(env?.PREFIX || '');
  const home = String(env?.HOME || '');
  if (/com\.termux/i.test(prefix) || /com\.termux/i.test(home)) return true;
  return Boolean(String(env?.TERMUX_VERSION || '').trim() || String(env?.TERMUX_API_VERSION || '').trim());
}

function parseBool(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (['1', 'on', 'true', 'yes', 'enabled'].includes(raw)) return true;
  if (['0', 'off', 'false', 'no', 'disabled'].includes(raw)) return false;
  return null;
}

/** Resolve the effective wake-lock switch for this process/config. */
export function wakeLockSetting(config = {}, env = process.env) {
  const termux = isTermuxEnv(env);
  const envOverride = parseBool(env?.TERMUX_CODE_WAKE_LOCK);
  if (envOverride === false) return { enabled: false, termux, reason: 'TERMUX_CODE_WAKE_LOCK off' };
  if (envOverride === true) return { enabled: true, termux, reason: 'TERMUX_CODE_WAKE_LOCK on' };
  const raw = config?.wakeLock ?? config?.wake_lock;
  const configOverride = parseBool(raw);
  if (configOverride === false) return { enabled: false, termux, reason: 'wakeLock off in config' };
  if (configOverride === true) return { enabled: true, termux, reason: 'wakeLock on in config' };
  return { enabled: termux, termux, reason: termux ? 'Termux default on' : 'not Termux' };
}

async function runWakeCommand(command, execFn) {
  const runner = execFn || ((cmd, args) => execFileAsync(cmd, args, { timeout: 8000, maxBuffer: 8192 }));
  try {
    await runner(command, []);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err).slice(0, 200) };
  }
}

/** Acquire the Termux wake lock when the switch is on. Never throws. */
export async function acquireWakeLock({ config = {}, env = process.env, execFn = null, root = null } = {}) {
  const setting = wakeLockSetting(config, env);
  if (!setting.enabled) return { enabled: false, acquired: false, reason: setting.reason, root };
  if (holdCount > 0) {
    holdCount += 1;
    return { enabled: true, acquired: true, nested: true, reason: 'already held', root };
  }
  const res = await runWakeCommand('termux-wake-lock', execFn);
  if (!res.ok) {
    return { enabled: true, acquired: false, reason: `termux-wake-lock unavailable: ${res.error}`, root };
  }
  holdCount = 1;
  return { enabled: true, acquired: true, nested: false, reason: 'acquired', root };
}

/** Release the wake lock acquired by acquireWakeLock(). Never throws. */
export async function releaseWakeLock(lock, { execFn = null } = {}) {
  if (!lock?.acquired) return { ok: true, released: false };
  if (holdCount > 1) {
    holdCount -= 1;
    return { ok: true, released: false, nested: true };
  }
  holdCount = 0;
  if (lock.nested) return { ok: true, released: false, nested: true };
  const res = await runWakeCommand('termux-wake-unlock', execFn);
  return { ok: res.ok, released: res.ok, ...(res.ok ? {} : { error: res.error }) };
}

/** Hold a wake lock around one long turn (or any async job). Never breaks it. */
export async function withWakeLock(fn, opts = {}) {
  const lock = await acquireWakeLock(opts).catch((err) => ({
    enabled: false, acquired: false, reason: String(err?.message || err), root: opts.root || null,
  }));
  try {
    return await fn(lock);
  } finally {
    await releaseWakeLock(lock, { execFn: opts.execFn }).catch(() => {});
  }
}

export const startWakeLock = acquireWakeLock;
export const stopWakeLock = releaseWakeLock;
