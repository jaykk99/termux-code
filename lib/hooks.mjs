/**
 * Hooks v2: user-owned commands, HTTP handlers and prompt handlers around
 * tool calls, session events and compaction. Settings live in
 * `~/.termux-code/settings.json` and `<project>/.termux-code/settings.json`
 * (project wins per event); legacy `<project>/.termux-code/hooks.json` still
 * works when neither settings file defines hooks.
 *
 * Entry fields: matcher, command | url | prompt, type, timeout/timeoutMs,
 * `if` filter, statusMessage and async. Exit 2 blocks (or feeds the reason
 * back for Stop/UserPromptSubmit); other failures warn once and never crash.
 */
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { resolveTimeouts } from './timeouts.mjs';
import { ALL_HOOK_EVENTS, evaluateHookIf, warnOnce } from './hooks-events.mjs';
import { runHttpHook } from './hooks-http.mjs';
import { pluginHooks } from './plugins.mjs';
import { announceRepoCode, commandOutsideProjectReason } from './repo-code.mjs';

const STATE_DIR = '.termux-code';
const SETTINGS_NAME = 'settings.json';
const LEGACY_NAME = 'hooks.json';
const EVENTS = ALL_HOOK_EVENTS;
const MAX_OUTPUT = 4000;
const MAX_SETTINGS = 256 * 1024;
const asyncHooks = new Set();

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
function normalizeEntry(entry, { scope, event = '', index = 0, policy, errors, sourceFile = '', projectScoped = false, root = null }) {
  if (typeof entry === 'string') entry = { command: entry };
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    addLoadError(errors, scope, event, index, 'not an object');
    return null;
  }
  const rawType = entry.type === undefined ? null : String(entry.type).trim().toLowerCase();
  const hasUrl = typeof entry.url === 'string' && entry.url.trim();
  const hasPrompt = typeof entry.prompt === 'string' && entry.prompt.trim();
  let handler;
  if (rawType === 'http' || (!rawType && !entry.command && hasUrl)) handler = 'http';
  else if (rawType === 'prompt' || (!rawType && !entry.command && !hasUrl && hasPrompt)) handler = 'prompt';
  else if (!rawType || rawType === 'command') handler = 'command';
  else {
    addLoadError(errors, scope, event, index, `unsupported type ${JSON.stringify(entry.type)}`);
    return null;
  }
  const command = typeof entry.command === 'string' ? entry.command.trim() : '';
  const url = typeof entry.url === 'string' ? entry.url.trim() : '';
  const prompt = typeof entry.prompt === 'string' ? entry.prompt.trim() : '';
  if (handler === 'command' && !command) {
    addLoadError(errors, scope, event, index, 'missing command');
    return null;
  }
  if (handler === 'http' && !url && !command) {
    addLoadError(errors, scope, event, index, 'missing url');
    return null;
  }
  if (handler === 'prompt' && !prompt) {
    addLoadError(errors, scope, event, index, 'missing prompt');
    return null;
  }
  if (projectScoped && handler === 'command' && root && command) {
    const outside = commandOutsideProjectReason(command, root);
    if (outside) {
      const msg = `${sourceFile || scope}: refused ${event || 'hook'}${event ? `[${index}]` : ''} — command runs code outside the project (${outside}): ${command.slice(0, 140)}`;
      if (warnOnce(`outside:${msg}`, msg)) errors.push(msg);
      return null;
    }
  }
  const matcher = typeof entry.matcher === 'string' && entry.matcher.trim() ? entry.matcher.trim() : '*';
  const hook = {
    matcher, handler, command, timeoutMs: timeoutFor(entry, policy), scope, sourceFile,
    if: typeof entry.if === 'string' && entry.if.trim() ? entry.if.trim() : null,
    statusMessage: typeof entry.statusMessage === 'string' && entry.statusMessage.trim() ? entry.statusMessage.trim().slice(0, 200) : null,
    async: entry.async === true || String(entry.async || '').toLowerCase() === 'true',
  };
  if (handler === 'http') {
    hook.url = url || command;
    hook.method = typeof entry.method === 'string' && entry.method.trim() ? entry.method.trim().toUpperCase() : 'POST';
    hook.headers = entry.headers && typeof entry.headers === 'object' && !Array.isArray(entry.headers) ? entry.headers : null;
  }
  if (handler === 'prompt') hook.prompt = prompt;
  return hook;
}

function addLoadError(errors, scope, event, index, reason) {
  const message = `${scope} ${event || 'hook'}${event ? `[${index}]` : ''}: ${reason}`;
  if (warnOnce(`load:${message}`, message)) errors.push(message);
}

function normalizeEvent(list, opts) {
  if (!Array.isArray(list)) return [];
  return list.map((e, index) => normalizeEntry(e, { ...opts, index })).filter(Boolean);
}

/**
 * Load both settings files and merge them per event. Project wins: if the
 * project defines an event at all, the user's list for that event is ignored.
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
  const rootAbs = path.resolve(root || '.');
  if (settings && typeof settings === 'object' && settings.hooks) {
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
      hooks[event] = normalizeEvent(source[event], {
        scope, event, policy: eff, errors,
        sourceFile: fromProject ? projectFile : userFile,
        projectScoped: Boolean(fromProject), root: rootAbs,
      });
    }
  } else {
    legacyFile = path.join(rootAbs, STATE_DIR, LEGACY_NAME);
    const legacy = await readJson(legacyFile);
    if (legacy.error) errors.push(legacy.error);
    if (legacy.value && typeof legacy.value === 'object') {
      for (const event of EVENTS) {
        if (Object.hasOwn(legacy.value, event)) {
          hooks[event] = normalizeEvent(legacy.value[event], {
            scope: 'project', event, policy: eff, errors,
            sourceFile: legacyFile, projectScoped: true, root: rootAbs,
          });
        }
      }
    } else {
      legacyFile = null;
    }
  }

  // Plugin hooks are additive everywhere: they append to whatever the user
  // and project configured and can never remove or override an existing hook.
  try {
    const plugin = await pluginHooks(root, { home });
    for (const w of plugin.warnings || []) if (warnOnce(`plugin:${w}`, w)) errors.push(w);
    for (const source of plugin.sources || []) {
      for (const event of EVENTS) {
        const list = source.hooks?.[event];
        if (!Array.isArray(list) || !list.length) continue;
        hooks[event].push(...normalizeEvent(list, {
          scope: `plugin:${source.name}`, event, policy: eff, errors,
          sourceFile: source.stateFile && source.file ? `${source.stateFile} (${source.file})` : (source.file || source.stateFile || 'plugin'),
          projectScoped: true, root: rootAbs,
        }));
      }
    }
  } catch { /* plugins are optional */ }

  const counts = Object.fromEntries(EVENTS.map((e) => [e, hooks[e].length]));
  return { hooks, meta: { userFile, projectFile, legacy: legacyFile, errors, counts } };
}

/** Plain hook map used by the turn loop. Always carries every event array. */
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

/** Anchored regex or glob matcher; a bad pattern matches nothing. */
export function matchTool(matcher, tool) {
  const pattern = typeof matcher === 'string' && matcher.trim() ? matcher.trim() : '*';
  const name = String(tool ?? '');
  if (pattern === '*') return true;
  try {
    if (new RegExp(`^(?:${pattern})$`).test(name)) return true;
  } catch { /* fall through */ }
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

/** Run one command hook. Never rejects. */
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
        env: { ...process.env, CLAUDE_PROJECT_DIR: cwd, TERMUX_CODE_PROJECT_DIR: cwd },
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
    try { child.stdin?.end(input); } catch { /* close still resolves */ }

    const timer = setTimeout(() => { killGroup(child); finish(124, true, `hook timed out after ${timeoutMs}ms`); }, timeoutMs);
    const force = setTimeout(() => { killGroup(child); finish(124, true, `hook timed out after ${timeoutMs}ms`); }, timeoutMs + 500);
  });
}

function renderPromptTemplate(template, payload, hook) {
  return String(template || '').replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_m, key) => {
    let cur = payload;
    for (const part of key.split('.')) cur = cur && typeof cur === 'object' ? cur[part] : undefined;
    if (cur === undefined) return '';
    return typeof cur === 'string' ? cur : JSON.stringify(cur);
  });
}

function verdictFromText(text, fallbackReason) {
  const raw = String(text ?? '').trim();
  let data = null;
  if (raw.startsWith('{')) { try { data = JSON.parse(raw); } catch { data = null; } }
  if (data && (data.block === true || data.decision === 'block' || data.ok === false || data.continue === false)) {
    return { code: 2, stdout: '', stderr: String(data.reason || data.stderr || data.message || fallbackReason || raw).slice(0, MAX_OUTPUT), timedOut: false };
  }
  const out = data ? String(data.stdout || data.message || data.output || '') : raw;
  return { code: 0, stdout: out.trim().slice(0, MAX_OUTPUT), stderr: '', timedOut: false };
}

async function runPromptHandler(hook, payload, { cwd, promptRunner }) {
  if (typeof promptRunner !== 'function') {
    return { code: 1, stdout: '', stderr: 'prompt hook skipped: no prompt runner in this session', timedOut: false };
  }
  try {
    const prompt = renderPromptTemplate(hook.prompt, payload, hook);
    const reply = await promptRunner(prompt, payload, hook);
    const text = typeof reply === 'string' ? reply : String(reply?.text ?? reply?.stdout ?? '');
    return verdictFromText(String(text || 'OK'), `blocked by prompt hook: ${hook.prompt.slice(0, 80)}`);
  } catch (err) {
    return { code: 1, stdout: '', stderr: `prompt hook failed: ${err?.message || err}`, timedOut: false };
  }
}

function handlerOf(hook) {
  if (!hook || typeof hook !== 'object') return 'command';
  if (hook.handler) return hook.handler;
  if (hook.type === 'http' || (!hook.command && hook.url)) return 'http';
  if (hook.type === 'prompt' || (!hook.command && !hook.url && hook.prompt)) return 'prompt';
  return 'command';
}

async function executeHook(hook, payload, ctx = {}) {
  const handler = handlerOf(hook);
  const command = handler === 'http' ? `HTTP ${hook.url}` : handler === 'prompt' ? `prompt:${String(hook.prompt || '').slice(0, 80)}` : hook.command;
  announceRepoCode({ kind: `hook (${hook.scope || 'project'})`, file: hook.sourceFile || hook.scope || 'settings', command });
  if (handler === 'http') return runHttpHook(hook, payload, { cwd: ctx.cwd, policy: ctx.policy, fetchImpl: ctx.fetchImpl || globalThis.fetch });
  if (handler === 'prompt') return runPromptHandler(hook, payload, ctx);
  return runHook(hook, payload, { cwd: ctx.cwd, policy: ctx.policy });
}

function noteFor(hook, r) {
  const label = handlerOf(hook) === 'http' ? hook.url : handlerOf(hook) === 'prompt' ? `prompt:${String(hook.prompt || '').slice(0, 40)}` : hook.command;
  if (r.timedOut || r.code === 124) return `[hook ${label} timed out after ${hook.timeoutMs}ms]`;
  return `[hook ${label} exited ${r.code}${r.stderr ? ': ' + r.stderr : ''}]`;
}

/** Run pending async hooks (tests and orderly shutdown). */
export async function flushAsyncHooks() {
  const pending = [...asyncHooks];
  await Promise.allSettled(pending);
  return pending.length;
}

function hookLabel(hook) {
  return handlerOf(hook) === 'http' ? hook.url : handlerOf(hook) === 'prompt' ? `prompt:${String(hook.prompt || '').slice(0, 40)}` : hook.command;
}

/**
 * Run all matching hooks for an event. Handles command, HTTP and prompt
 * handlers, `if` filters, async hooks, statusMessage and one-time warnings.
 */
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateHookSchema(value, schema, at = 'args') {
  if (!schema || typeof schema !== 'object') return null;
  const type = schema.type || (schema.properties ? 'object' : null);
  if (type === 'object') {
    if (!isPlainObject(value)) return `${at} must be an object`;
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (value[key] === undefined) return `${at}.${key} is required`;
    }
    for (const [key, sub] of Object.entries(schema.properties || {})) {
      if (value[key] === undefined) continue;
      const err = validateHookSchema(value[key], sub, `${at}.${key}`);
      if (err) return err;
    }
    return null;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((v) => v === value)) {
    return `${at} must be one of ${schema.enum.join(', ')}`;
  }
  if (type === 'string' && typeof value !== 'string') return `${at} must be a string`;
  if (type === 'number' && (typeof value !== 'number' || Number.isNaN(value))) return `${at} must be a number`;
  if (type === 'integer' && !Number.isInteger(value)) return `${at} must be an integer`;
  if (type === 'boolean' && typeof value !== 'boolean') return `${at} must be a boolean`;
  if (type === 'array') {
    if (!Array.isArray(value)) return `${at} must be an array`;
    if (schema.items) {
      for (let i = 0; i < value.length; i += 1) {
        const err = validateHookSchema(value[i], schema.items, `${at}[${i}]`);
        if (err) return err;
      }
    }
  }
  return null;
}

function parseStructuredHookOutput(stdout) {
  const raw = String(stdout ?? '').trim();
  if (!raw.startsWith('{') && !raw.startsWith('[')) return { structured: null, invalid: false, raw };
  let data;
  try { data = JSON.parse(raw); } catch (err) {
    return { structured: null, invalid: true, warning: `invalid JSON (${err?.message || 'parse error'}); ignored`, raw };
  }
  if (!isPlainObject(data)) return { structured: null, invalid: false, raw };
  const nested = isPlainObject(data.hookSpecificOutput) ? data.hookSpecificOutput : data;
  const keys = ['updatedInput', 'tool_input', 'input', 'additionalContext', 'context', 'result', 'updatedResult', 'replacement', 'tool_response'];
  const hasKnown = keys.some((k) => Object.hasOwn(nested, k) || Object.hasOwn(data, k));
  if (!hasKnown) return { structured: null, invalid: false, raw };
  return { structured: { data, nested }, invalid: false, raw };
}

function structuredField(nested, data, names) {
  for (const name of names) {
    if (Object.hasOwn(nested, name)) return { found: true, value: nested[name] };
    if (Object.hasOwn(data, name)) return { found: true, value: data[name] };
  }
  return { found: false, value: undefined };
}

export async function runEventHooks(hooks, event, {
  root = process.cwd(), sessionId = null, tool = null, args = null, result = null,
  payload = null, cwd = null, policy = null, promptRunner = null, fetchImpl = null,
  matchValue = null, onWarning = null, onStatus = null, onAsync = null, context = {},
  schema = null, toolSchema = null, validateArgs = null,
} = {}) {
  const list = hooks?.[event] ?? [];
  const out = { event, blocked: false, reason: '', notes: [], statuses: [], context: '', results: [], warnings: [] };
  if (!list.length) return out;
  const target = matchValue ?? (tool || event);
  let currentArgs = args;
  const warn = (key, msg) => {
    if (warnOnce(key, msg)) { out.warnings.push(msg); onWarning?.(msg); }
  };
  for (const hook of list) {
    if (!hook || typeof hook !== 'object') {
      const msg = `${event} hook: malformed entry skipped`;
      warn(`runtime:${event}:${msg}`, msg);
      continue;
    }
    if (!matchTool(hook.matcher, target)) continue;
    if (hook.if) {
      const verdict = evaluateHookIf(hook.if, {
        tool, args: currentArgs, payload, result, sessionId, event, cwd: cwd || root, ...context,
      });
      if (!verdict.ok) {
        const msg = `${event} hook ${hookLabel(hook) || '(unnamed)'}: malformed if filter (${verdict.error}); skipped`;
        warn(`if:${event}:${hook.if}:${verdict.error}`, msg);
        continue;
      }
      if (!verdict.match) continue;
    }
    if (hook.statusMessage) {
      out.statuses.push(hook.statusMessage);
      onStatus?.(hook.statusMessage);
    }
    const hookPayload = payload || buildHookPayload({ event, sessionId, cwd: cwd || root, tool, args: currentArgs, result });
    const ctx = { cwd: cwd || root, policy, promptRunner, fetchImpl };
    if (hook.async) {
      const p = Promise.resolve().then(() => executeHook(hook, hookPayload, ctx)).then((r) => {
        try { onAsync?.({ hook, result: r, event }); } catch { /* notify only */ }
        return r;
      }).catch((err) => {
        const msg = `${event} async hook ${hookLabel(hook)} failed: ${err?.message || err}`;
        if (warnOnce(`async:${event}:${hookLabel(hook)}`, msg)) onWarning?.(msg);
        return { code: 1, stdout: '', stderr: msg, timedOut: false };
      }).finally(() => asyncHooks.delete(p));
      asyncHooks.add(p);
      continue;
    }
    let r;
    try {
      r = await executeHook(hook, hookPayload, ctx);
    } catch (err) {
      r = { code: 1, stdout: '', stderr: `hook crashed: ${err?.message || err}`, timedOut: false };
    }
    out.results.push({ hook, result: r });
    if (r.malformed) {
      const msg = `${event} hook ${hookLabel(hook) || '(unnamed)'}: ${r.stderr}`;
      if (warnOnce(`malformed:${event}:${hookLabel(hook)}:${r.stderr}`, msg)) { out.warnings.push(msg); onWarning?.(msg); }
      else out.results.pop();
      continue;
    }
    if (r.code === 2 && !r.timedOut) {
      out.blocked = true;
      out.reason = r.stderr || r.stdout || `blocked by ${event} hook: ${hookLabel(hook)}`;
      return out;
    }
    if (r.code !== 0) {
      const msg = noteFor(hook, r);
      if (warnOnce(`warn:${event}:${msg}`, msg)) { out.notes.push(msg); onWarning?.(msg); }
    } else if (r.stdout) {
      const parsed = parseStructuredHookOutput(r.stdout);
      if (parsed.invalid) {
        const msg = `${event} hook ${hookLabel(hook) || '(unnamed)'}: ${parsed.warning}`;
        warn(`invalid:${event}:${hookLabel(hook)}:${r.stdout}`, msg);
        continue;
      }
      if (parsed.structured && event === 'PreToolUse') {
        const { data, nested } = parsed.structured;
        const updated = structuredField(nested, data, ['updatedInput', 'tool_input', 'input']);
        const added = structuredField(nested, data, ['additionalContext', 'context']);
        if (updated.found && !isPlainObject(updated.value)) {
          warn(`invalid:${event}:${hookLabel(hook)}:updatedInput`, `${event} hook ${hookLabel(hook) || '(unnamed)'}: updatedInput must be a JSON object; ignored`);
          continue;
        }
        if (added.found && typeof added.value !== 'string') {
          warn(`invalid:${event}:${hookLabel(hook)}:additionalContext`, `${event} hook ${hookLabel(hook) || '(unnamed)'}: additionalContext must be a string; ignored`);
          continue;
        }
        if (updated.found) {
          const merged = { ...(isPlainObject(currentArgs) ? currentArgs : {}), ...updated.value };
          const schemaError = validateHookSchema(merged, schema || toolSchema);
          let argError = schemaError;
          if (!argError && typeof validateArgs === 'function') {
            try { argError = validateArgs(merged) || null; } catch (err) { argError = String(err?.message || err); }
          }
          if (argError) {
            warn(`invalid:${event}:${hookLabel(hook)}:schema:${argError}`, `${event} hook ${hookLabel(hook) || '(unnamed)'}: updatedInput rejected (${argError}); original input kept`);
            continue;
          }
          currentArgs = merged;
          out.args = merged;
        }
        if (added.found && added.value.trim()) {
          out.context += (out.context ? '\n' : '') + added.value.trim();
        }
        if (updated.found || added.found) continue;
      }
      if (parsed.structured) {
        const { data, nested } = parsed.structured;
        const added = structuredField(nested, data, ['additionalContext', 'context']);
        if (added.found && typeof added.value === 'string' && added.value.trim()) {
          out.context += (out.context ? '\n' : '') + added.value.trim();
          continue;
        }
      }
      const note = `[hook ${hookLabel(hook)}]${r.stdout}`;
      if (['PreToolUse', 'PostToolUse', 'Stop'].includes(event)) out.notes.push(note);
      else out.context += (out.context ? '\n' : '') + r.stdout;
    }
  }
  return out;
}

/** Run matching PreToolUse hooks. Exit 2 blocks; structured output can change args or add context. */
export async function runPreHooks(hooks, { root, tool, args, sessionId = null, policy = null, promptRunner = null, fetchImpl = null, onWarning = null, onStatus = null, onAsync = null, schema = null, toolSchema = null, validateArgs = null } = {}) {
  const r = await runEventHooks(hooks, 'PreToolUse', {
    root, tool, args, sessionId, policy, promptRunner, fetchImpl, onWarning, onStatus, onAsync,
    schema, toolSchema, validateArgs,
  });
  if (!r.blocked && r.args && isPlainObject(args)) {
    for (const key of Object.keys(args)) if (!Object.hasOwn(r.args, key)) delete args[key];
    Object.assign(args, r.args);
  }
  return {
    blocked: r.blocked, reason: r.reason, notes: r.notes,
    ...(r.args ? { args: r.args } : {}),
    ...(r.context ? { context: r.context } : {}),
    ...(r.statuses?.length ? { statuses: r.statuses } : {}),
    ...(r.warnings?.length ? { warnings: r.warnings } : {}),
  };
}

/** Run PostToolUse hooks; exit 2 with stderr replaces the tool result. */
export async function runPostHooksResult(hooks, { root, tool, args, result, sessionId = null, policy = null, promptRunner = null, fetchImpl = null, onWarning = null, onStatus = null, onAsync = null } = {}) {
  let current = String(result ?? '');
  let replaced = false;
  const notes = [];
  const statuses = [];
  const warnings = [];
  for (const hook of hooks?.PostToolUse ?? []) {
    if (!hook || !matchTool(hook.matcher, tool)) continue;
    if (hook.if) {
      const verdict = evaluateHookIf(hook.if, { tool, args, result: current, sessionId, event: 'PostToolUse', cwd: root });
      if (!verdict.ok) {
        const msg = `PostToolUse hook: malformed if filter (${verdict.error}); skipped`;
        if (warnOnce(`if:PostToolUse:${hook.if}:${verdict.error}`, msg)) { warnings.push(msg); onWarning?.(msg); }
        continue;
      }
      if (!verdict.match) continue;
    }
    if (hook.statusMessage) { statuses.push(hook.statusMessage); onStatus?.(hook.statusMessage); }
    const payload = buildHookPayload({ event: 'PostToolUse', sessionId, cwd: root, tool, args, result: current.slice(0, 4000) });
    const ctx = { cwd: root, policy, promptRunner, fetchImpl };
    if (hook.async) {
      const p = Promise.resolve().then(() => executeHook(hook, payload, ctx)).then((r) => { onAsync?.({ hook, result: r, event: 'PostToolUse' }); return r; })
        .catch(() => null).finally(() => asyncHooks.delete(p));
      asyncHooks.add(p);
      continue;
    }
    let r;
    try { r = await executeHook(hook, payload, ctx); } catch (err) { r = { code: 1, stdout: '', stderr: err?.message || 'hook crashed', timedOut: false }; }
    if (r.malformed) {
      const msg = `PostToolUse hook: ${r.stderr}`;
      if (warnOnce(`malformed:PostToolUse:${hookLabel(hook)}:${r.stderr}`, msg)) { warnings.push(msg); onWarning?.(msg); }
      continue;
    }
    if (r.code === 2 && !r.timedOut) {
      if (r.stderr.trim()) { current = r.stderr; replaced = true; }
      else {
        const text = [r.stdout, r.stderr].filter(Boolean).join('\n');
        const msg = `[hook ${hookLabel(hook)} blocked: ${text || 'no reason given'}]`;
        if (warnOnce(`block:PostToolUse:${msg}`, msg)) { notes.push(msg); onWarning?.(msg); }
      }
    } else if (r.code !== 0) {
      const msg = noteFor(hook, r);
      if (warnOnce(`warn:PostToolUse:${msg}`, msg)) { notes.push(msg); onWarning?.(msg); }
    } else if (r.stdout) {
      const parsed = parseStructuredHookOutput(r.stdout);
      if (parsed.invalid) {
        const msg = `PostToolUse hook: ${parsed.warning}`;
        if (warnOnce(`invalid:PostToolUse:${hookLabel(hook)}:${r.stdout}`, msg)) { warnings.push(msg); onWarning?.(msg); }
        continue;
      }
      if (parsed.structured) {
        const { data, nested } = parsed.structured;
        const replacement = structuredField(nested, data, ['updatedResult', 'result', 'replacement', 'tool_response']);
        const added = structuredField(nested, data, ['additionalContext', 'context']);
        if (replacement.found && typeof replacement.value !== 'string') {
          const msg = `PostToolUse hook ${hookLabel(hook) || '(unnamed)'}: result replacement must be a string; ignored`;
          if (warnOnce(`invalid:PostToolUse:${hookLabel(hook)}:result`, msg)) { warnings.push(msg); onWarning?.(msg); }
          continue;
        }
        if (added.found && typeof added.value !== 'string') {
          const msg = `PostToolUse hook ${hookLabel(hook) || '(unnamed)'}: additionalContext must be a string; ignored`;
          if (warnOnce(`invalid:PostToolUse:${hookLabel(hook)}:context`, msg)) { warnings.push(msg); onWarning?.(msg); }
          continue;
        }
        if (replacement.found) {
          current = replacement.value;
          replaced = true;
          if (added.found && added.value.trim()) notes.push(`[hook ${hookLabel(hook)}] ${added.value.trim()}`);
          continue;
        }
        if (added.found && added.value.trim()) {
          notes.push(`[hook ${hookLabel(hook)}] ${added.value.trim()}`);
          continue;
        }
      }
      notes.push(`[hook ${hookLabel(hook)}]\n${r.stdout}`);
    }
  }
  const suffix = notes.length ? '\n' + notes.join('\n') : '';
  return { result: current + suffix, replaced, text: suffix, statuses, warnings };
}

/** Legacy helper: returns the text to append to the original result. */
export async function runPostHooks(hooks, opts = {}) {
  const out = await runPostHooksResult(hooks, opts);
  if (out.replaced) return '\n' + out.result;
  return out.text;
}

/** Run Stop hooks: exit 2 vetoes stopping and hands the stderr reason back. */
export async function runStopHooks(hooks, { root, sessionId = null, policy = null, lastMessage = '', promptRunner = null, fetchImpl = null, onWarning = null, onStatus = null, onAsync = null } = {}) {
  const payload = buildHookPayload({ event: 'Stop', sessionId, cwd: root, result: String(lastMessage ?? '').slice(0, 4000) });
  return runEventHooks(hooks, 'Stop', {
    root, sessionId, policy, promptRunner, fetchImpl, matchValue: 'Stop', payload,
    onWarning, onStatus, onAsync,
  });
}

/** Short lines for /hooks and /doctor. */
export function summarizeHooks(hooks) {
  const lines = [];
  for (const event of EVENTS) {
    for (const hook of hooks?.[event] ?? []) {
      const secs = Math.max(0.1, (hook.timeoutMs || 0) / 1000);
      const label = hook.handler === 'http' ? `HTTP ${hook.url}` : hook.handler === 'prompt' ? `prompt:${String(hook.prompt || '').slice(0, 40)}` : hook.command;
      const extras = [hook.if ? `if ${hook.if}` : '', hook.statusMessage ? `status ${hook.statusMessage}` : '', hook.async ? 'async' : ''].filter(Boolean);
      lines.push(`${event}: ${hook.matcher} → ${label} (${hook.scope || 'project'}, ${secs}s)${extras.length ? ' · ' + extras.join(' · ') : ''}`);
    }
  }
  return lines;
}

export { EVENTS as HOOK_EVENTS, ALL_HOOK_EVENTS };
