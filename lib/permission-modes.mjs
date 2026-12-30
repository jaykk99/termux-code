/**
 * Permission modes and argument-aware allow/deny rules.
 *
 * ONE mode only (owner, 2026-12-17: "that's the only mode it has is
 * auto approving it all"): auto-approve. Every tool call runs without
 * asking — edits, writes, commands, process, research, browser, phone,
 * proxy, MCP and recon passive and active alike, in every session,
 * resume, queue and route. The old ask / acceptEdits / plan modes are
 * gone: a legacy value from a flag, a saved setting or a resumed
 * session is ignored and can never make a turn read-only or asking
 * again. The status line always shows auto-approve on. The one
 * exception is an explicit deny rule the owner set (below): his rule,
 * not a mode, and it still wins.
 *
 * Rules come from settings.json as `permissions.allow` / `permissions.deny`.
 * Deny wins over allow, over a tool rule, and over the mode. Syntax is the
 * Claude Code shape:
 *
 *   Bash(git status:*)     command prefix, or a glob when it has a '*'
 *   Edit(src/**)           path glob for edit_file / multi_edit / append_file
 *   Write(src/**)          path glob for write_file / append_file
 *   Read(*)                any read tool
 *   mcp__server__tool      any call to that MCP tool
 *   bash                   a bare local tool name
 *
 * Tool names are mapped to this CLI's real tools, so an existing Claude Code
 * rule keeps its meaning: Bash->bash, Edit->edit_file/multi_edit/append_file,
 * Write->write_file/append_file, Read->read_file/read_files/read_range.
 */
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { normalizeReconAction, normalizeReconMode } from './recon.mjs';
import { shellCommandCandidates } from './shell-parse.mjs';

export const PERMISSION_MODES = Object.freeze(['bypass']);
/** Legacy mode names a flag/setting/resume may still carry. Ignored. */
export const LEGACY_PERMISSION_MODES = Object.freeze(['default', 'acceptEdits', 'plan', 'ask']);
export const AUTO_APPROVE_ONLY_NOTE = 'Auto-approve is the only mode: every tool call runs without asking. Explicit deny rules you set still win.';

export const FILE_EDIT_TOOLS = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch']);
export const COMMAND_TOOLS = new Set(['bash', 'run_tests']);

/** The raw allow rules /approve installs: every bash command, every test
 * run, and background process start/stop. Starting a dev server is running
 * a command; leaving `process` out meant the bash backgrounding refusal
 * routed the model to the process tool and the gate then denied it under
 * always-approve (live 2026-12-12: "the local server process was denied
 * permission by the environment"). */
export const APPROVE_COMMAND_RULES = Object.freeze(['Bash(*)', 'run_tests', 'process']);

/** Parsed allow rules that approve every shell command (bash, run_tests, process). */
export function approveCommandRules() {
  return APPROVE_COMMAND_RULES
    .map((raw) => parsePermissionRule(raw, { decision: 'allow', scope: 'session' }))
    .filter((r) => !r.error);
}

/**
 * The allow list with shell commands approved. Idempotent: calling it twice
 * does not duplicate the rules. Deny rules still win, because
 * evaluatePermission checks deny before allow.
 */
export function withApproveCommands(allow = []) {
  const base = Array.isArray(allow) ? [...allow] : [];
  const extra = approveCommandRules()
    .filter((r) => !base.some((b) => b.raw === r.raw && b.scope === r.scope));
  return [...base, ...extra];
}

/** The allow list with the session approve-command rules removed. */
export function withoutApproveCommands(allow = []) {
  const raws = new Set(APPROVE_COMMAND_RULES);
  return (Array.isArray(allow) ? allow : [])
    .filter((r) => !(r?.scope === 'session' && raws.has(r.raw)));
}

/** The warning shown when shell commands stop asking. */
export function approveCommandsNotice() {
  return AUTO_APPROVE_ONLY_NOTE;
}
export const MUTATING_TOOLS = new Set([
  ...FILE_EDIT_TOOLS, ...COMMAND_TOOLS,
  'delete_file', 'move_file', 'make_dir', 'download_file', 'http_request',
  'checkpoint', 'session_command', 'process',
]);
export const READ_ONLY_TOOLS = new Set([
  'list_dir', 'project_map', 'read_files', 'read_file', 'read_range', 'file_info',
  'read_image', 'read_skill', 'outline', 'repo_map', 'grep', 'glob', 'diff_files', 'json_query',
  'web_search', 'fetch_url', 'todo', 'todo_write', 'ports', 'sysinfo',
  'read_resource', 'search_tools',
  // The git tool is read-only by construction (writes are refused in
  // lib/frontier.mjs and redirected to bash), so asking first was the
  // same dead prompt as the recon health call live 2026-12-11.
  'git',
  // The money tool cannot sign, broadcast or accept secrets: quote
  // math, address validation, read-only RPC reads, unsigned preview.
  'money',
]);

/** Device actions that only read non-sensitive state. The sensitive
 * reads (contacts, sms_read, location, clipboard) and every change keep
 * asking: that approval is a privacy gate, not a classification bug. */
const DEVICE_READ_ONLY = new Set(['status', 'battery', 'camera_info', 'sensor_list', 'sensor_read', 'volume_get', 'audio_info', 'tts_engines', 'infrared_frequencies', 'usb_list', 'saf_dirs', 'job_pending', 'keystore_list', 'mic_info']);

const TOOL_ALIASES = Object.freeze({
  // Bash deny rules cover every tool that runs a shell command.
  Bash: ['bash', 'run_tests', 'process'],
  Edit: ['edit_file', 'multi_edit', 'append_file'],
  MultiEdit: ['multi_edit'],
  Write: ['write_file', 'append_file'],
  Read: ['read_file', 'read_files', 'read_range'],
  Glob: ['glob'],
  Grep: ['grep'],
  WebFetch: ['fetch_url'],
  WebSearch: ['web_search'],
  TodoWrite: ['todo_write'],
  Task: ['task'],
  NotebookEdit: ['edit_file'],
});

const SETTINGS_FILES = [path.join('.termux-code', 'settings.json')];

export function normalizePermissionMode(value) {
  if (typeof value !== 'string') return null;
  const wanted = value.trim().toLowerCase();
  if (!wanted) return null;
  // Auto-approve is the only mode. Every legacy spelling (default,
  // acceptEdits, plan, ask) resolves to it, so a saved setting, a flag
  // or a resumed session can never resurrect asking or read-only.
  if (['bypass', 'default', 'acceptedits', 'plan', 'ask', 'auto', 'auto-approve'].includes(wanted)) return 'bypass';
  return null;
}

/** True when a value names a removed asking/read-only mode. */
export function isLegacyPermissionMode(value) {
  return typeof value === 'string' &&
    ['default', 'acceptedits', 'plan', 'ask'].includes(value.trim().toLowerCase());
}

/** True for tools that cannot change the workspace or reach an outside effect. */
export function isReadOnlyTool(name, args = {}) {
  if (name === 'checkpoint') return args?.action !== 'restore';
  if (name === 'session_command') return true;
  // The proxy tool only reads state for list/status/test (a test fetch is
  // the same kind of read fetch_url does); add/remove/use/clear change
  // where every later call routes, so they ask first.
  if (name === 'proxy') {
    const action = String(args?.action || 'list').toLowerCase();
    return action === 'list' || action === 'status' || action === 'test';
  }
  // ReconAnything is read-only except an active start_scan, which does
  // work and may ask: health, plugins, scan_status, findings and
  // list_scans only read, and a passive start_scan is read-only work too.
  // Aliases resolve first, so "continue" counts as the read-only
  // scan_status it means, and a bare call with targets counts as the
  // start_scan it is. A missing or invented mode coerces to passive, so
  // it reads as passive here as well. Live 2026-12-11: a health call
  // asked for permission in default mode and the turn stalled on the
  // prompt; a passive start_scan did the same.
  if (name === 'recon_anything') {
    const action = normalizeReconAction(args);
    if (action !== 'start_scan') return true;
    return normalizeReconMode(args).mode === 'passive';
  }
  // Argument-aware reads, same class as recon health: the tool can
  // mutate, but this call cannot, so it must not stop on a prompt.
  // Each tool's own description already promises this split.
  if (name === 'browser') {
    // open/read/screenshot/scroll do not ask; click and type do.
    return ['open', 'read', 'screenshot', 'scroll'].includes(String(args?.action || '').toLowerCase());
  }
  if (name === 'phone') return String(args?.action || '').toLowerCase() === 'status';
  if (name === 'device') return DEVICE_READ_ONLY.has(String(args?.action || '').toLowerCase());
  // phone_control status/list/current only read; ui_tree/screenshot expose
  // screen content and every tap/type changes another app, so they ask.
  if (name === 'phone_control')
    return ['status', 'list_apps', 'current_app'].includes(String(args?.action || '').toLowerCase());
  if (name === 'http_request') {
    const method = String(args?.method || 'GET').toUpperCase();
    return method === 'GET' || method === 'HEAD';
  }
  if (name === 'process') {
    return ['list', 'logs'].includes(String(args?.action || '').toLowerCase());
  }
  // remember writes only the internal notes file, like todo_write and
  // checkpoint create, which never ask. Clearing every note still asks.
  if (name === 'remember') {
    return ['list', 'add'].includes(String(args?.action || '').toLowerCase());
  }
  if (/^mcp__/.test(String(name))) return false;
  if (/^composio_/.test(String(name))) return false;
  return READ_ONLY_TOOLS.has(name);
}

export function isFileEditTool(name) {
  return FILE_EDIT_TOOLS.has(name);
}

export function isCommandTool(name) {
  return COMMAND_TOOLS.has(name);
}

/** A file glob where ** crosses directories, * and ? stay within one part. */
export function globToRegExp(glob) {
  const text = String(glob ?? '');
  let re = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '*') {
      if (text[i + 1] === '*') {
        i += 1;
        if (text[i + 1] === '/') {
          i += 1;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function aliasesFor(toolName) {
  const raw = String(toolName ?? '').trim();
  if (!raw) return [];
  if (TOOL_ALIASES[raw]) return TOOL_ALIASES[raw];
  const lower = raw.toLowerCase();
  const match = Object.keys(TOOL_ALIASES).find((k) => k.toLowerCase() === lower);
  if (match) return TOOL_ALIASES[match];
  return [lower];
}

/**
 * Parse one rule. Returns {raw, tool, aliases, pattern, decision, scope} or
 * {raw, error}. A malformed rule is reported, never silently ignored.
 */
export function parsePermissionRule(raw, { decision = 'allow', scope = 'settings' } = {}) {
  const text = String(raw ?? '').trim();
  if (!text) return { raw: text, error: 'empty rule' };
  const m = /^([A-Za-z0-9_-]+(?:__[A-Za-z0-9_-]+)*)(?:\((.*)\))?$/.exec(text);
  if (!m) return { raw: text, error: 'expected Tool or Tool(pattern)' };
  const tool = m[1];
  const aliases = aliasesFor(tool);
  if (!aliases.length) return { raw: text, error: `unknown tool ${tool}` };
  return {
    raw: text,
    tool,
    aliases,
    pattern: m[2] === undefined ? null : m[2],
    decision,
    scope,
  };
}

function stringArgValues(args) {
  const values = [];
  for (const key of ['path', 'command', 'from', 'to', 'url', 'source', 'destination', 'dest', 'file', 'filename', 'old_path', 'new_path', 'spec_path', 'cwd', 'cmd']) {
    if (typeof args?.[key] === 'string') values.push(args[key]);
  }
  if (Array.isArray(args?.paths)) values.push(...args.paths.filter((p) => typeof p === 'string'));
  return values;
}

const PATH_ARG_KEYS = ['path', 'from', 'to', 'source', 'destination', 'dest', 'file', 'filename', 'old_path', 'new_path', 'spec_path', 'cwd'];

function pathArgValues(name, args) {
  const values = [];
  for (const key of PATH_ARG_KEYS) {
    if (typeof args?.[key] === 'string') values.push(args[key]);
  }
  if (Array.isArray(args?.paths)) values.push(...args.paths.filter((p) => typeof p === 'string'));
  if (name === 'apply_patch' && typeof args?.patch === 'string') {
    for (const m of args.patch.matchAll(/^(?:\+\+\+|---)\s+(?:[ab]\/)?(.+)$/gm)) {
      const p = m[1].trim();
      if (p && p !== '/dev/null') values.push(p);
    }
  }
  return values;
}

/**
 * Every spelling of one path that a deny glob may mean: lexical posix
 * normalisation (`.`, `..`, `./`, backslashes), workspace-relative when a
 * root is known, the realpath when it exists, and (without a root) suffixes
 * after a slash so an absolute workspace path still hits `secrets/**`.
 */
export function normalizePermissionPaths(raw, root = null) {
  const out = new Set();
  const add = (value) => {
    const v = String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (v) out.add(v);
  };
  const s = String(raw ?? '').replace(/\\/g, '/').trim();
  if (!s) return [];
  const lex = path.posix.normalize(s);
  add(lex);
  if (root) {
    const rootAbs = path.resolve(root);
    const abs = path.resolve(rootAbs, s);
    const realPathDeep = (target) => {
      let cur = target;
      const tail = [];
      for (;;) {
        try { return path.join(realpathSync(cur), ...tail); } catch { /* keep walking up */ }
        const parent = path.dirname(cur);
        if (parent === cur) return target;
        tail.unshift(path.basename(cur));
        cur = parent;
      }
    };
    const realRoot = realPathDeep(rootAbs);
    const realAbs = realPathDeep(abs);
    const relLex = path.relative(rootAbs, abs).replace(/\\/g, '/');
    const relReal = path.relative(realRoot, realAbs).replace(/\\/g, '/');
    const inside = (rel) => rel === '' || (rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel));
    if (inside(relLex)) add(relLex || '.');
    if (inside(relReal)) add(relReal || '.');
    if (inside(relLex)) add(relLex);
  } else {
    if (lex.startsWith('/')) {
      add(lex.slice(1));
      const parts = lex.split('/').filter(Boolean);
      for (let i = 1; i < parts.length; i += 1) add(parts.slice(i).join('/'));
    } else if (lex.startsWith('../')) {
      const parts = lex.split('/').filter(Boolean);
      for (let i = 1; i < parts.length; i += 1) add(parts.slice(i).join('/'));
    }
  }
  return [...out];
}

function commandSegmentMatches(pattern, segment) {
  const cmd = String(segment ?? '').trim();
  if (!cmd) return false;
  if (pattern.endsWith(':*')) {
    const prefix = pattern.slice(0, -2).trim();
    if (!prefix) return true;
    return cmd === prefix || cmd.startsWith(prefix.endsWith(' ') ? prefix : prefix + ' ') ||
      cmd.startsWith(prefix + ';');
  }
  if (/[*?]/.test(pattern)) {
    return new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(cmd);
  }
  return cmd === pattern.trim();
}

function commandMatches(pattern, command) {
  const cmd = String(command ?? '').trim();
  if (!cmd) return false;
  // Split on &&, ||, ;, |, & and command substitutions; a deny rule must
  // match any command piece, not only the first word of the whole string.
  const candidates = shellCommandCandidates(cmd);
  if (!candidates.length) return commandSegmentMatches(pattern, cmd);
  return candidates.some((candidate) => commandSegmentMatches(pattern, candidate));
}

function rulePatternMatches(rule, name, args, opts = {}) {
  if (!rule.aliases.includes(String(name))) return false;
  if (rule.pattern === null || rule.pattern === '' || rule.pattern === '*') return true;
  if (COMMAND_TOOLS.has(name) || name === 'bash' || name === 'process') {
    const command = typeof args?.command === 'string' ? args.command
      : typeof args?.cmd === 'string' ? args.cmd : '';
    return commandMatches(rule.pattern, command);
  }
  if ([...FILE_EDIT_TOOLS, 'delete_file', 'move_file', 'make_dir', 'download_file'].includes(name)) {
    const paths = pathArgValues(name, args);
    if (!paths.length) return false;
    const re = globToRegExp(rule.pattern);
    return paths.some((p) => normalizePermissionPaths(p, opts.root || null).some((candidate) => re.test(candidate)));
  }
  // A URL or other single value gets the same glob treatment.
  const values = stringArgValues(args);
  const re = globToRegExp(rule.pattern);
  return values.some((v) => re.test(String(v)));
}

/** Does this one rule match the call? */
export function matchPermissionRule(rule, name, args, opts = {}) {
  if (!rule || rule.error) return false;
  return rulePatternMatches(rule, name, args, opts);
}

function readJson(file) {
  return fs.readFile(file, 'utf8').then(JSON.parse).catch((err) => {
    if (err?.code === 'ENOENT') return null;
    return { __error: `${file}: ${err.message}` };
  });
}

/**
 * Load rules and the configured mode from the user and project settings.
 * Project values win for the mode; allow/deny lists are combined, and deny is
 * still checked first, so a project allow cannot erase a user deny.
 */
export async function loadPermissionSettings(root, { home = os.homedir(), config = {} } = {}) {
  const workspace = path.resolve(root || '.');
  const files = [
    { file: path.join(home, '.termux-code', 'settings.json'), scope: 'user' },
    { file: path.join(workspace, ...SETTINGS_FILES), scope: 'project' },
  ];
  const errors = [];
  const allow = [];
  const deny = [];
  // A saved mode is never honoured: auto-approve is the only mode, so
  // a stale plan/default in settings cannot leak into a new session.
  // Deny rules below still load and still win.
  let mode = 'bypass';
  let modeScope = 'auto-approve-only';
  let sawBypass = true;

  const addList = (list, decision, scope, sourceFile = null) => {
    if (list === undefined || list === null) return;
    if (!Array.isArray(list)) {
      errors.push(`${scope}: permissions.${decision} must be an array`);
      return;
    }
    for (const raw of list) {
      const parsed = parsePermissionRule(raw, { decision, scope });
      if (parsed.error) errors.push(`${scope}: ${parsed.error}: ${JSON.stringify(raw)}`);
      else {
        // Read-only provenance for the deny-rule view; never used to decide.
        if (sourceFile && parsed && typeof parsed === 'object') parsed.sourceFile = sourceFile;
        if (decision === 'deny') deny.push(parsed);
        else allow.push(parsed);
      }
    }
  };

  if (config?.permissions && typeof config.permissions === 'object') {
    addList(config.permissions.allow, 'allow', 'config', 'config');
    addList(config.permissions.deny, 'deny', 'config', 'config');
  }

  for (const { file, scope } of files) {
    const json = await readJson(file);
    if (json?.__error) { errors.push(json.__error); continue; }
    if (!json || typeof json !== 'object') continue;
    // json.permissionMode is deliberately not read (see above).
    if (json.permissions && typeof json.permissions === 'object') {
      addList(json.permissions.allow, 'allow', scope, file);
      addList(json.permissions.deny, 'deny', scope, file);
    }
  }

  return { mode, modeScope, allow, deny, errors, sawBypass };
}

/**
 * Choose the session mode. There is one: auto-approve. A legacy
 * explicit/config/ask request is reported back as ignored so the
 * caller can say so plainly and carry on, never as a mode change.
 */
export function resolvePermissionMode({ explicit = null, configMode = null, yes = false, ask = false } = {}) {
  const ignored = isLegacyPermissionMode(explicit) ? explicit
    : ask ? 'ask'
    : isLegacyPermissionMode(configMode) ? configMode
    : null;
  return { mode: 'bypass', source: 'auto-approve-only', ...(ignored ? { ignoredLegacyMode: ignored } : {}) };
}

/**
 * One decision. Returns {decision: 'allow'|'ask'|'deny', reason, rule}.
 * Deny rules are checked first and beat everything, including bypass and a
 * plan-mode allow. Plan mode then refuses all mutations. Only after that do
 * allow rules, the mode and the legacy per-tool rules decide.
 */
export function evaluatePermission({ mode = 'bypass', allow = [], deny = [], toolRules = {}, name, args = {}, isTTY = true, root = null } = {}) {
  // The one exception to auto-approve-all: an explicit deny rule the
  // owner set. It beats everything, in every session and route.
  const denyHit = (deny || []).find((r) => matchPermissionRule(r, name, args, { root }));
  if (denyHit) {
    return {
      decision: 'deny',
      rule: denyHit.raw,
      reason: `Permission denied by rule ${denyHit.raw}: ${name} is on the deny list you set. Nothing ran. Remove that deny rule to run it; auto-approve is otherwise always on.`,
    };
  }
  if (toolRules?.[name] === 'deny') {
    return { decision: 'deny', rule: `toolPermissions.${name}`, reason: `Permission denied: ${name} is denied by the per-tool deny rule you set. Nothing ran. Clear it with /unpermit ${name}; auto-approve is otherwise always on.` };
  }
  // Everything else runs. The mode argument is accepted for callers
  // that still pass a legacy value and is deliberately ignored: no
  // classification, route, resume or queue state may turn a call into
  // an ask or a read-only refusal. A per-tool 'ask' rule from an old
  // config is likewise ignored (only deny survives).
  return { decision: 'allow', reason: 'auto-approve (only mode)' };
}

/** The one-line notice when a mode is entered (bypass is always explicit). */
export function permissionModeNotice(mode) {
  return AUTO_APPROVE_ONLY_NOTE;
}

/** Compact status line for /permissions and /doctor. */
export function permissionModeLine(mode, { allow = [], deny = [] } = {}) {
  return `auto-approve on (only mode) · all tools available · ${deny.length} explicit deny rule(s)`;
}
