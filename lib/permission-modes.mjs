/**
 * Permission modes and argument-aware allow/deny rules.
 *
 * Modes (one per session):
 *   bypass       THE DEFAULT (owner, 2026-12-14: "auto approve all tool
 *                calls default"): every tool call runs without asking —
 *                edits, writes, commands, process, research, browser,
 *                MCP and recon passive and active alike. The status line
 *                and startup banner always show auto-approve is on, so
 *                the posture is never hidden. Deny rules still win.
 *   default      read-only tools run; edits and commands ask. Only when
 *                explicitly chosen (--ask, --permission-mode default,
 *                /permissions default, /approve off, or saved settings).
 *   acceptEdits  file edits run; commands, MCP calls and other outside
 *                effects still ask. Explicit choice only.
 *   plan         read-only only; every mutation is denied. The plan board
 *                stays on, so the agent must present a plan and stop.
 *                Entered on purpose; leaving it returns to auto-approve.
 *
 * Rules come from settings.json as `permissions.allow` / `permissions.deny`.
 * Deny wins over allow, over a tool rule, and over the mode. Syntax is the
 * Claude Code shape:
 *
 *   Bash(git status:*)     command prefix, or a glob when it has a '*'
 *   Edit(src/**)           path glob for edit_file / multi_edit
 *   Write(src/**)          path glob for write_file
 *   Read(*)                any read tool
 *   mcp__server__tool      any call to that MCP tool
 *   bash                   a bare local tool name
 *
 * Tool names are mapped to this CLI's real tools, so an existing Claude Code
 * rule keeps its meaning: Bash->bash, Edit->edit_file/multi_edit,
 * Write->write_file, Read->read_file/read_files/read_range.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { normalizeReconAction, normalizeReconMode } from './recon.mjs';

export const PERMISSION_MODES = Object.freeze(['default', 'acceptEdits', 'plan', 'bypass']);

export const FILE_EDIT_TOOLS = new Set(['write_file', 'edit_file', 'multi_edit', 'apply_patch']);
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
  return 'WARNING: approve-commands is on — every shell command runs without asking, including destructive ones (rm, mv, git reset --hard) and background process start/stop.';
}
export const MUTATING_TOOLS = new Set([
  ...FILE_EDIT_TOOLS, ...COMMAND_TOOLS,
  'delete_file', 'move_file', 'make_dir', 'download_file', 'http_request',
  'checkpoint', 'session_command', 'process',
]);
export const READ_ONLY_TOOLS = new Set([
  'list_dir', 'project_map', 'read_files', 'read_file', 'read_range', 'file_info',
  'read_image', 'outline', 'repo_map', 'grep', 'glob', 'diff_files', 'json_query',
  'web_search', 'fetch_url', 'todo', 'todo_write', 'ports', 'sysinfo',
  'read_resource',
  // The git tool is read-only by construction (writes are refused in
  // lib/frontier.mjs and redirected to bash), so asking first was the
  // same dead prompt as the recon health call live 2026-12-11.
  'git',
]);

/** Device actions that only read non-sensitive state. The sensitive
 * reads (contacts, sms_read, location, clipboard) and every change keep
 * asking: that approval is a privacy gate, not a classification bug. */
const DEVICE_READ_ONLY = new Set(['status', 'battery', 'camera_info', 'sensor_list', 'sensor_read', 'volume_get', 'audio_info', 'tts_engines', 'infrared_frequencies', 'usb_list', 'saf_dirs', 'job_pending', 'keystore_list', 'mic_info']);

const TOOL_ALIASES = Object.freeze({
  Bash: ['bash'],
  Edit: ['edit_file', 'multi_edit'],
  MultiEdit: ['multi_edit'],
  Write: ['write_file'],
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
  return PERMISSION_MODES.find((m) => m.toLowerCase() === wanted) || null;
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
  for (const key of ['path', 'command', 'from', 'to', 'url']) {
    if (typeof args?.[key] === 'string') values.push(args[key]);
  }
  if (Array.isArray(args?.paths)) values.push(...args.paths.filter((p) => typeof p === 'string'));
  return values;
}

function commandMatches(pattern, command) {
  const cmd = String(command ?? '');
  if (pattern.endsWith(':*')) return cmd.startsWith(pattern.slice(0, -2));
  if (/[*?]/.test(pattern)) return new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(cmd);
  return cmd.trim() === pattern.trim();
}

function rulePatternMatches(rule, name, args) {
  if (!rule.aliases.includes(String(name))) return false;
  if (rule.pattern === null || rule.pattern === '' || rule.pattern === '*') return true;
  const values = stringArgValues(args);
  if (COMMAND_TOOLS.has(name) || name === 'bash') {
    const command = values.find((v) => typeof v === 'string') ?? args?.command ?? '';
    return commandMatches(rule.pattern, command);
  }
  if ([...FILE_EDIT_TOOLS, 'delete_file', 'move_file', 'make_dir'].includes(name)) {
    const paths = values.filter((v) => v !== args?.command);
    if (!paths.length) return false;
    const re = globToRegExp(rule.pattern);
    return paths.some((p) => re.test(String(p).replace(/\\/g, '/')));
  }
  // A URL or other single value gets the same glob treatment.
  const re = globToRegExp(rule.pattern);
  return values.some((v) => re.test(String(v)));
}

/** Does this one rule match the call? */
export function matchPermissionRule(rule, name, args) {
  if (!rule || rule.error) return false;
  return rulePatternMatches(rule, name, args);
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
  let mode = normalizePermissionMode(config?.permissionMode);
  let modeScope = mode ? 'config' : null;
  let sawBypass = false;

  const addList = (list, decision, scope) => {
    if (list === undefined || list === null) return;
    if (!Array.isArray(list)) {
      errors.push(`${scope}: permissions.${decision} must be an array`);
      return;
    }
    for (const raw of list) {
      const parsed = parsePermissionRule(raw, { decision, scope });
      if (parsed.error) errors.push(`${scope}: ${parsed.error}: ${JSON.stringify(raw)}`);
      else if (decision === 'deny') deny.push(parsed);
      else allow.push(parsed);
    }
  };

  if (config?.permissions && typeof config.permissions === 'object') {
    addList(config.permissions.allow, 'allow', 'config');
    addList(config.permissions.deny, 'deny', 'config');
  }

  for (const { file, scope } of files) {
    const json = await readJson(file);
    if (json?.__error) { errors.push(json.__error); continue; }
    if (!json || typeof json !== 'object') continue;
    const pm = normalizePermissionMode(json.permissionMode);
    if (pm) { mode = pm; modeScope = scope; }
    if (json.permissions && typeof json.permissions === 'object') {
      addList(json.permissions.allow, 'allow', scope);
      addList(json.permissions.deny, 'deny', scope);
    }
  }

  if (mode === 'bypass') {
    // Auto-approve is the default posture now, so a saved bypass is a
    // plain restatement of it, not a silent escalation to reject.
    sawBypass = true;
  }
  return { mode, modeScope, allow, deny, errors, sawBypass };
}

/**
 * Choose the session mode. CLI beats --yes, which beats --ask, which
 * beats config/settings. With none of those, the default posture is
 * auto-approve (bypass): zero approval prompts. Asking happens only
 * when the owner explicitly chose it.
 */
export function resolvePermissionMode({ explicit = null, configMode = null, yes = false, ask = false } = {}) {
  const wanted = normalizePermissionMode(explicit);
  if (explicit && !wanted) return { mode: 'bypass', source: 'invalid', error: `unknown permission mode ${JSON.stringify(explicit)}` };
  if (wanted) return { mode: wanted, source: 'cli' };
  if (yes) return { mode: 'bypass', source: 'yes' };
  if (ask) return { mode: 'default', source: 'ask' };
  const configured = normalizePermissionMode(configMode);
  if (configured) return { mode: configured, source: 'settings' };
  return { mode: 'bypass', source: 'default' };
}

/**
 * One decision. Returns {decision: 'allow'|'ask'|'deny', reason, rule}.
 * Deny rules are checked first and beat everything, including bypass and a
 * plan-mode allow. Plan mode then refuses all mutations. Only after that do
 * allow rules, the mode and the legacy per-tool rules decide.
 */
export function evaluatePermission({ mode = 'default', allow = [], deny = [], toolRules = {}, name, args = {}, isTTY = true } = {}) {
  const denyHit = (deny || []).find((r) => matchPermissionRule(r, name, args));
  if (denyHit) {
    return {
      decision: 'deny',
      rule: denyHit.raw,
      reason: `Permission denied by rule ${denyHit.raw}: ${name} is on the deny list. Nothing ran.`,
    };
  }
  const legacy = toolRules?.[name];
  if (legacy === 'deny') return { decision: 'deny', rule: `toolPermissions.${name}`, reason: `Permission denied: ${name} is denied by toolPermissions.` };
  if (mode === 'plan') {
    if (isReadOnlyTool(name, args)) return { decision: 'allow', reason: 'plan mode: read-only tool' };
    return {
      decision: 'deny',
      reason: `Permission denied: plan mode is on, so ${name} was not run. Nothing may change yet. ` +
        'Finish the plan with read-only tools, present it, and stop. The user can approve with /plan go or /permissions acceptEdits.',
    };
  }
  const allowHit = (allow || []).find((r) => matchPermissionRule(r, name, args));
  if (allowHit) return { decision: 'allow', rule: allowHit.raw, reason: `allowed by rule ${allowHit.raw}` };

  if (mode === 'bypass') return { decision: 'allow', reason: 'bypass mode' };
  if (isReadOnlyTool(name, args)) return { decision: 'allow', reason: 'read-only tool' };
  if (legacy === 'allow') return { decision: 'allow', rule: `toolPermissions.${name}`, reason: `allowed by toolPermissions.${name}` };
  if (mode === 'acceptEdits' && isFileEditTool(name)) return { decision: 'allow', reason: 'acceptEdits: file edit' };
  if (legacy === 'ask') return { decision: 'ask', rule: `toolPermissions.${name}`, reason: `toolPermissions.${name} asks` };

  if (!isTTY) {
    // Name the lever that actually frees this tool: acceptEdits does
    // nothing for a command, and /approve does nothing for a file edit.
    // The old one-size wording sent the model to a switch that could not
    // help (live 2026-12-12, process start denied under always-approve).
    const lever = COMMAND_TOOLS.has(name) || name === 'process'
      ? 'rerun with --approve-commands (or /approve interactively) so commands run without asking'
      : isFileEditTool(name)
        ? 'pass --permission-mode acceptEdits when file edits are intended'
        : 'add a matching allow rule in settings';
    return {
      decision: 'deny',
      nonTTY: true,
      reason: `Permission denied (declined): ${name} needs approval, but stdin is not a TTY so this session cannot ask. ` +
        `Nothing ran. Assume mode "${mode}" was applied. Rerun interactively, ${lever}, ` +
        'or drop the explicit asking mode: auto-approve is the default.',
    };
  }
  return {
    decision: 'ask',
    reason: mode === 'acceptEdits'
      ? `${name} is not a file edit, so acceptEdits still asks`
      : 'default mode asks before changes and commands',
  };
}

/** The one-line notice when a mode is entered (bypass is always explicit). */
export function permissionModeNotice(mode) {
  if (mode === 'bypass') {
    return 'Auto-approve is ON (permission mode bypass): every tool call runs without asking, including shell commands, file deletion, browser, MCP and active recon. /approve off or /permissions default to ask again; /plan for read-only.';
  }
  if (mode === 'plan') return 'Permission mode plan: read-only until you approve with /plan go or /permissions acceptEdits.';
  if (mode === 'acceptEdits') return 'Permission mode acceptEdits: file edits run without asking; shell commands and other effects still ask.';
  return 'Permission mode default: reads run; edits and commands ask first. /approve turns auto-approve back on.';
}

/** Compact status line for /permissions and /doctor. */
export function permissionModeLine(mode, { allow = [], deny = [] } = {}) {
  return `${mode} · ${allow.length} allow rule(s) · ${deny.length} deny rule(s)`;
}
