/**
 * Hooks: the user's own shell commands that run around tool calls and at the
 * end of a turn, in the same shape Claude Code uses.
 *
 * Settings live in `~/.termux-code/settings.json` and
 * `<project>/.termux-code/settings.json` (project wins, per event):
 *
 *   {
 *     "hooks": {
 *       "PreToolUse":  [{"matcher": "write_*", "command": "./guard.sh", "timeout": 10}],
 *       "PostToolUse": [{"matcher": "edit_file", "command": "npx prettier --write ."}],
 *       "Stop":        [{"command": "notify-send done"}]
 *     }
 *   }
 *
 * Each command gets one JSON object on stdin:
 *   {"hook_event_name","session_id","cwd","tool_name","tool_input","tool_response"}
 *
 * Exit 0 allows. Exit 2 blocks: for PreToolUse its stderr becomes the tool
 * result before the call runs, for PostToolUse a non-empty stderr replaces
 * the tool result (the tool already ran), and for Stop its stderr is fed back
 * to the model. Any other exit, a spawn error, malformed output or a timeout
 * is a warning and never stops the turn.
 *
 * The legacy `<project>/.termux-code/hooks.json` is still read when neither
 * settings file defines hooks, so existing projects keep working.
 */
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { resolveTimeouts } from './timeouts.mjs';

const STATE_DIR = '.termux-code';
const SETTINGS_NAME = 'settings.json';
const LEGACY_NAME = 'hooks.json';
const EVENTS = ['PreToolUse', 'PostToolUse', 'Stop'];
const MAX_OUTPUT = 4000;
const MAX_SETTINGS = 256 * 1024;

async function readJson(file) {
  try {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size > MAX_SETTINGS) return { value: null, error: `${file}: too large or not a regular file` };
    return { value: JSON.parse(await fs.readFile(file, 'utf8')), error: null };
  } catch (err) {
    if (err?.code === 'ENOENT') return { value: null, error: null };
    return { value: null, error: `${file}: ${err?.message || 'unreadable'}` };
  }
}

function timeoutFor(entry, policy) {
  const raw = Number.isFinite(Number(entry.timeoutMs))
    ? Number(entry.timeoutMs)
    : Number.isFinite(Number(entry.timeout))
      ? Number(entry.timeout) * 1000
      : policy.hookMs;
  return Math.max(100, Math.min(Math.round(raw), policy.hookMaxMs));
}

/** Normalize one settings entry; returns null (and a reason) when unusable. */
function normalizeEntry(entry, { scope, policy, errors }) {
  if (typeof entry === 'string') entry = { command: entry };
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    errors.push(`${scope} hook: not an object`);
    return null;
  }
  if (entry.type && entry.type !== 'command') {
    errors.push(`${scope} hook: unsupported type ${JSON.stringify(entry.type)}`);
    return null;
  }
  const command = typeof entry.command === 'string' ? entry.command.trim() : '';
  if (!command) {
    errors.push(`${scope} hook: missing command`);
    return null;
  }
  const matcher = typeof entry.matcher === 'string' && entry.matcher.trim() ? entry.matcher.trim() : '*';
  return { matcher, command, timeoutMs: timeoutFor(entry, policy), scope };
}

function normalizeEvent(list, opts) {
  if (!Array.isArray(list)) return [];
  return list.map((e) => normalizeEntry(e, opts)).filter(Boolean);
}

/**
 * Load both settings files and merge them per event. Project wins: if the
 * project defines an event at all, the user's list for that event is ignored.
 *
 * @returns {{hooks:object, meta:{userFile:string,projectFile:string,legacy:string|null,
 *   errors:string[], counts:object}}}
 */
export async function loadHooksReport(root, { home = os.homedir(), settings = null, policy = null } = {}) {
  const eff = policy || resolveTimeouts(process.env);
  const userFile = path.join(home, STATE_DIR, SETTINGS_NAME);
  const projectFile = path.join(path.resolve(root || '.'), STATE_DIR, SETTINGS_NAME);
  const errors = [];
  const hooks = Object.fromEntries(EVENTS.map((e) => [e, []]));
  let legacyFile = null;

  let userHooks;
  let projectHooks;
  if (settings && typeof settings === 'object' && settings.hooks) {
    // A pre-merged settings object (tests / callers that already loaded it).
    userHooks = null;
    projectHooks = settings.hooks;
  } else {
    const user = await readJson(userFile);
    const project = await readJson(projectFile);
    if (user.error) errors.push(user.error);
    if (project.error) errors.push(project.error);
    userHooks = user.value?.hooks && typeof user.value.hooks === 'object' ? user.value.hooks : null;
    projectHooks = project.value?.hooks && typeof project.value.hooks === 'object' ? project.value.hooks : null;
  }

  if (userHooks || projectHooks) {
    for (const event of EVENTS) {
      const fromProject = projectHooks && Object.hasOwn(projectHooks, event);
      const source = fromProject ? projectHooks : userHooks;
      if (!source || !Object.hasOwn(source, event)) continue;
      const scope = fromProject ? 'project' : 'user';
      hooks[event] = normalizeEvent(source[event], { scope, policy: eff, errors });
    }
  } else {
    // Compatibility: a project that predates settings.json.
    legacyFile = path.join(path.resolve(root || '.'), STATE_DIR, LEGACY_NAME);
    const legacy = await readJson(legacyFile);
    if (legacy.error) errors.push(legacy.error);
    if (legacy.value && typeof legacy.value === 'object') {
      for (const event of EVENTS) {
        if (Object.hasOwn(legacy.value, event)) {
          hooks[event] = normalizeEvent(legacy.value[event], { scope: 'project', policy: eff, errors });
        }
      }
    } else {
      legacyFile = null;
    }
  }

  const counts = Object.fromEntries(EVENTS.map((e) => [e, hooks[e].length]));
  return { hooks, meta: { userFile, projectFile, legacy: legacyFile, errors, counts } };
}

/** Plain hook map used by the turn loop. Always has all three event arrays. */
export async function loadHooks(root, opts = {}) {
  const report = await loadHooksReport(root, opts);
  return report.hooks;
}

function globToRegExp(pattern) {
  let src = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') src += '.*';
    else if (ch === '?') src += '.';
    else src += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(src + '$');
}

/**
 * Claude Code accepts a regex matcher (anchored). We also accept a glob,
 * because `write_*` is what people actually type: try the anchored regex
 * first, then the glob. A bad pattern matches nothing, never everything.
 */
export function matchTool(matcher, tool) {
  const pattern = typeof matcher === 'string' && matcher.trim() ? matcher.trim() : '*';
  const name = String(tool ?? '');
  if (pattern === '*') return true;
  try {
    if (new RegExp(`^(?:${pattern})$`).test(name)) return true;
  } catch {
    /* fall through to the glob form */
  }
  try {
    return globToRegExp(pattern).test(name);
  } catch {
    return false;
  }
}

/** The one JSON object every hook sees on stdin. */
export function buildHookPayload({ event, sessionId = null, cwd = '', tool = null, args = null, result = null } = {}) {
  return {
    hook_event_name: event || null,
    session_id: sessionId ?? null,
    cwd: cwd || null,
    tool_name: tool ?? null,
    tool_input: args ?? null,
    tool_response: result ?? null,
  };
}

function killGroup(child, signal = 'SIGKILL') {
  try {
    if (child?.pid && process.platform !== 'win32') process.kill(-child.pid, signal);
    else child?.kill?.(signal);
  } catch {
    try { child?.kill?.(signal); } catch { /* already gone */ }
  }
}

/**
 * Run one hook. Never rejects: every failure becomes a result object the
 * caller can turn into a warning.
 *
 * @returns {Promise<{code:number, stdout:string, stderr:string, timedOut:boolean}>}
 */
export function runHook(hook, payload, { cwd = process.cwd(), policy = null } = {}) {
  const eff = policy || resolveTimeouts(process.env);
  const timeoutMs = Math.max(100, Math.min(Number(hook?.timeoutMs) || eff.hookMs, eff.hookMaxMs));
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let settled = false;
    const finish = (code, timedOut = false, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(force);
      resolve({
        code,
        stdout: out.trim().slice(0, MAX_OUTPUT),
        stderr: (err + (extra ? `\n${extra}` : '')).trim().slice(0, MAX_OUTPUT),
        timedOut,
      });
    };
    let child;
    try {
      child = spawn(String(hook?.command || ''), {
        cwd,
        shell: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CLAUDE_PROJECT_DIR: cwd,
          TERMUX_CODE_PROJECT_DIR: cwd,
        },
      });
    } catch (e) {
      return resolve({ code: 127, stdout: '', stderr: e?.message || 'hook could not start', timedOut: false });
    }
    child.stdout?.on('data', (d) => { if (out.length < MAX_OUTPUT * 2) out += d; });
    child.stderr?.on('data', (d) => { if (err.length < MAX_OUTPUT * 2) err += d; });
    child.on('error', (e) => finish(127, false, e?.message || 'hook failed to start'));
    child.on('close', (code) => finish(typeof code === 'number' ? code : 1));
    child.stdin?.on('error', () => { /* a hook that ignores stdin is fine */ });
    let input;
    try { input = JSON.stringify(payload ?? {}); } catch { input = '{}'; }
    try { child.stdin?.end(input); } catch { /* the close handler still resolves */ }

    const timer = setTimeout(() => {
      killGroup(child);
      finish(124, true, `hook timed out after ${timeoutMs}ms`);
    }, timeoutMs);
    // A process group that refuses to die must not hold the turn open.
    const force = setTimeout(() => {
      killGroup(child);
      finish(124, true, `hook timed out after ${timeoutMs}ms`);
    }, timeoutMs + 500);
  });
}

function noteFor(hook, r) {
  if (r.timedOut || r.code === 124) return `[hook ${hook.command} timed out after ${hook.timeoutMs}ms]`;
  return `[hook ${hook.command} exited ${r.code}${r.stderr ? ': ' + r.stderr : ''}]`;
}

/** Run matching PreToolUse hooks. Exit 2 blocks; everything else is a note. */
export async function runPreHooks(hooks, { root, tool, args, sessionId = null, policy = null } = {}) {
  const notes = [];
  for (const hook of hooks?.PreToolUse ?? []) {
    if (!matchTool(hook.matcher, tool)) continue;
    const payload = buildHookPayload({ event: 'PreToolUse', sessionId, cwd: root, tool, args });
    const r = await runHook(hook, payload, { cwd: root, policy });
    if (r.code === 2 && !r.timedOut) {
      return { blocked: true, reason: r.stderr || r.stdout || `blocked by hook: ${hook.command}`, notes };
    }
    if (r.code !== 0) notes.push(noteFor(hook, r));
  }
  return { blocked: false, reason: '', notes };
}

/**
 * Run matching PostToolUse hooks. Exit 2 with non-empty stderr replaces the
 * tool result with that stderr; exit 0 stdout and other non-zero exits append
 * a hook note. Returns the effective result and whether it was replaced.
 */
export async function runPostHooksResult(hooks, { root, tool, args, result, sessionId = null, policy = null } = {}) {
  let current = String(result ?? '');
  let replaced = false;
  const notes = [];
  for (const hook of hooks?.PostToolUse ?? []) {
    if (!matchTool(hook.matcher, tool)) continue;
    const payload = buildHookPayload({
      event: 'PostToolUse', sessionId, cwd: root, tool, args,
      result: current.slice(0, 4000),
    });
    const r = await runHook(hook, payload, { cwd: root, policy });
    const text = [r.stdout, r.stderr].filter(Boolean).join('\n');
    if (r.code === 2 && !r.timedOut) {
      if (r.stderr.trim()) {
        current = r.stderr;
        replaced = true;
      } else {
        notes.push(`[hook ${hook.command} blocked: ${text || 'no reason given'}]`);
      }
    } else if (r.code !== 0 || text) {
      notes.push(`[hook ${hook.command}${r.code ? ` exited ${r.code}` : ''}]${text ? '\n' + text : ''}`);
    }
  }
  const suffix = notes.length ? '\n' + notes.join('\n') : '';
  return { result: current + suffix, replaced, text: suffix };
}

/** Legacy helper: returns the text to append to the original result. */
export async function runPostHooks(hooks, opts = {}) {
  const out = await runPostHooksResult(hooks, opts);
  if (out.replaced) return '\n' + out.result;
  return out.text;
}

/**
 * Run Stop hooks when the turn is about to end. Exit 2 vetoes stopping and
 * gives the model the stderr reason (Claude Code's behaviour).
 */
export async function runStopHooks(hooks, { root, sessionId = null, policy = null, lastMessage = '' } = {}) {
  const notes = [];
  for (const hook of hooks?.Stop ?? []) {
    if (!matchTool(hook.matcher, 'Stop')) continue;
    const payload = buildHookPayload({
      event: 'Stop', sessionId, cwd: root,
      result: String(lastMessage ?? '').slice(0, 4000),
    });
    const r = await runHook(hook, payload, { cwd: root, policy });
    if (r.code === 2 && !r.timedOut) {
      return { blocked: true, reason: r.stderr || r.stdout || `stopped by hook: ${hook.command}`, notes };
    }
    if (r.code !== 0) notes.push(noteFor(hook, r));
  }
  return { blocked: false, reason: '', notes };
}

/** Short lines for /hooks and /doctor. */
export function summarizeHooks(hooks) {
  const lines = [];
  for (const event of EVENTS) {
    for (const hook of hooks?.[event] ?? []) {
      const secs = Math.max(0.1, hook.timeoutMs / 1000);
      lines.push(`${event}: ${hook.matcher} → ${hook.command} (${hook.scope || 'project'}, ${secs}s)`);
    }
  }
  return lines;
}

export { EVENTS as HOOK_EVENTS };
