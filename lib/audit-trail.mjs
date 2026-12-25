/**
 * D9-lite: append-only audit trail and write classification.
 *
 * Logging and reporting only. Nothing in this module asks, refuses, blocks or
 * confines a tool call or a write; the existing explicit deny rules still
 * win in permission-modes, and everything else runs exactly as before.
 *
 * Every state-changing call appends one JSON line, synchronously and with
 * fsync, to `.termux-code/runs/<runId>/audit.jsonl`. A failed append prints
 * one plain line naming the path and never stops the run.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { redactAllSecrets } from './secret-guard.mjs';
import { isRunId, newRunId, runsRoot } from './runs.mjs';
import { loadPermissionSettings } from './permission-modes.mjs';

export const AUDIT_FILE = 'audit.jsonl';
export const AUDIT_DEFAULT_LIMIT = 20;

/** Tools whose every call can change state (the explicit D9 categories). */
const ALWAYS_MUTATING = new Set([
  'write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch',
  'move_file', 'delete_file', 'make_dir', 'download_file',
  'bash', 'run_tests', 'process', 'git', 'money',
  'app_spec', 'expand_app_spec', 'install', 'plugin',
]);

/** Tools that only change state for some actions. */
const ACTION_MUTATING = {
  http_request: new Set(['POST', 'PUT', 'PATCH', 'DELETE']),
  secrets: new Set(['set', 'delete', 'remove', 'mkdir', 'new', 'create']),
  remember: new Set(['add', 'clear']),
  checkpoint: new Set(['create', 'restore', 'delete', 'prune']),
  browser: new Set(['click', 'type', 'fill', 'press', 'key', 'select', 'submit', 'navigate', 'open', 'go', 'eval', 'upload', 'download', 'scroll']),
  phone: new Set(['send_sms', 'call', 'dial', 'set_clipboard', 'share']),
  device: new Set(['torch', 'vibrate', 'set_clipboard', 'set_volume', 'tts_speak', 'notify', 'wifi_enable', 'wifi_disable', 'bluetooth_enable', 'bluetooth_disable', 'location_enable', 'location_disable', 'install_apk', 'uninstall_app']),
};

/** True when a call is in the audit categories. Never used to gate a call. */
export function isMutatingTool(name, args = {}) {
  const tool = String(name ?? '');
  if (ALWAYS_MUTATING.has(tool)) return true;
  if (/^(?:mcp__|gateway__|composio__)/.test(tool)) return true;
  const action = String(args?.action ?? args?.method ?? '').trim();
  const set = ACTION_MUTATING[tool];
  if (set) return set.has(tool === 'http_request' ? action.toUpperCase() : action.toLowerCase());
  // Unknown local tools are not assumed to write; known namespaced tools are
  // audited above. This keeps read-only helpers out of the log.
  return false;
}

/** Expand `~`, `$HOME` and `${HOME}` in a shell path token. */
function expandHome(value, home) {
  let text = String(value ?? '');
  if (text === '~') return home;
  if (text.startsWith('~/')) return path.join(home, text.slice(2));
  text = text.replace(/^\$\{HOME\}(?=\/|$)/, home).replace(/^\$HOME(?=\/|$)/, home);
  return text;
}

/** Classify one path as inside the project, inside home, or outside both. */
export function classifyPath(target, { root, home = os.homedir(), cwd = root } = {}) {
  const rootAbs = path.resolve(root || '.');
  const homeAbs = path.resolve(home || rootAbs);
  const cwdAbs = path.resolve(cwd || rootAbs);
  const raw = expandHome(String(target ?? '').trim(), homeAbs);
  if (!raw) return null;
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(cwdAbs, raw);
  const inRoot = resolved === rootAbs || resolved.startsWith(rootAbs + path.sep);
  const inHome = resolved === homeAbs || resolved.startsWith(homeAbs + path.sep);
  return {
    path: resolved,
    label: inRoot ? 'project' : inHome ? 'home' : 'outside',
  };
}

/** Split a shell command into tokens while preserving redirection operators. */
function shellTokens(command) {
  const text = String(command ?? '');
  const tokens = [];
  let cur = '';
  let quote = null;
  let has = false;
  const flush = () => {
    if (has || cur) tokens.push(cur);
    cur = '';
    has = false;
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) { quote = null; }
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) { i += 1; cur += text[i]; has = true; }
      else { cur += ch; has = true; }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; has = true; continue; }
    if (ch === '\\' && i + 1 < text.length) { i += 1; cur += text[i]; has = true; continue; }
    if (/\s/.test(ch)) { flush(); continue; }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n') {
      // Keep &&, ||, |, &>>, &> as separate tokens; separators split segments.
      if (ch === '&' && text[i + 1] === '>') {
        flush();
        if (text[i + 2] === '>') { tokens.push('&>>'); i += 2; } else { tokens.push('&>'); i += 1; }
        continue;
      }
      if (ch === '|' && text[i + 1] === '|') { flush(); tokens.push('||'); i += 1; continue; }
      if (ch === '&' && text[i + 1] === '&') { flush(); tokens.push('&&'); i += 1; continue; }
      flush();
      tokens.push(ch === '\n' ? ';' : ch);
      continue;
    }
    if (ch === '>') {
      // Capture an inline redirection such as >file, >>file, 2>/dev/null.
      const prefixMatch = /(?:^|[^<>&])(&?\d*)$/.exec(cur);
      const fd = prefixMatch ? prefixMatch[1] : '';
      if (fd) cur = cur.slice(0, cur.length - fd.length);
      flush();
      let op = '>';
      if (text[i + 1] === '>') { op = '>>'; i += 1; }
      else if (text[i + 1] === '&') { op = '>&'; i += 1; }
      tokens.push(fd + op);
      continue;
    }
    if (ch === '<') {
      flush();
      if (text[i + 1] === '<' || text[i + 1] === '>') { tokens.push(text.slice(i, i + 2)); i += 1; }
      else tokens.push('<');
      continue;
    }
    cur += ch;
    has = true;
  }
  flush();
  return tokens;
}

const REDIR_RE = /^(?:&|\d*)?(?:>>|>|>&|&>>|&>|<>)$/;
const NO_FILE_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', '/dev/zero']);
const SKIP_WRITE_PATHS = new Set(['-', '']);

/** Classify shell writes. Annotation only: never executes or changes anything. */
export function classifyShellWrites(command, { root, home = os.homedir(), cwd = root } = {}) {
  const tokens = shellTokens(command);
  const targets = [];
  const add = (value, source = 'shell', baseCwd = cwd) => {
    if (value === undefined || value === null) return;
    const text = String(value).trim();
    if (!text || SKIP_WRITE_PATHS.has(text) || NO_FILE_TARGETS.has(text) || /^&\d+$/.test(text) || /^\d+$/.test(text)) return;
    if (REDIR_RE.test(text) || text === '<' || text === '<<' || text === '<>') return;
    const hit = classifyPath(text, { root, home, cwd: baseCwd });
    if (hit) targets.push({ ...hit, source });
  };

  // Split into simple command segments on separators.
  const segments = [];
  let seg = [];
  for (const tok of tokens) {
    if (tok === '|' || tok === ';' || tok === '&&' || tok === '||' || tok === '&') {
      if (seg.length) segments.push(seg);
      seg = [];
    } else seg.push(tok);
  }
  if (seg.length) segments.push(seg);

  for (const part of segments) {
    // Strip leading sudo/env/var assignments and redirections from the head.
    let i = 0;
    while (i < part.length) {
      const tok = part[i];
      if (tok === 'sudo' || tok === 'command' || tok === 'nohup' || tok === 'time' || tok === 'nice') { i += 1; continue; }
      if (tok === 'env') { i += 1; while (i < part.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(part[i])) i += 1; continue; }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) { i += 1; continue; }
      if (tok === 'timeout' && /^\d/.test(part[i + 1] || '')) { i += 2; continue; }
      break;
    }
    // Redirections anywhere in the segment write their target.
    for (let j = 0; j < part.length; j += 1) {
      if (REDIR_RE.test(part[j])) {
        const next = part[j + 1];
        if (next !== undefined && !REDIR_RE.test(next)) add(next, 'redirect');
      }
    }
    const cmd = String(part[i] ?? '');
    const rest = part.slice(i + 1);
    const base = cmd.split('/').pop();
    if (!base) continue;
    const operands = (list) => list.filter((t) => t !== '--' && !t.startsWith('-'));
    const optionValues = new Set(['-m', '-o', '-g', '-t', '-S', '-I', '--target-directory', '--mode', '--owner', '--group', '--reference', '--backup', '--suffix']);

    if (base === 'tee') {
      for (const t of operands(rest)) add(t, 'tee');
      continue;
    }
    if (['rm', 'rmdir', 'unlink', 'mkdir', 'touch', 'truncate', 'mkfifo', 'mknod'].includes(base)) {
      let skipNext = false;
      for (const t of rest) {
        if (skipNext) { skipNext = false; continue; }
        if (REDIR_RE.test(t)) { skipNext = true; continue; }
        if (t === '<' || t === '<<') { skipNext = true; continue; }
        if (t === '--') continue;
        if (optionValues.has(t)) { skipNext = true; continue; }
        if (t.startsWith('-')) continue;
        add(t, base);
      }
      continue;
    }
    if (['chmod', 'chown', 'chgrp'].includes(base)) {
      let skipNext = false;
      let seenMode = false;
      for (const t of rest) {
        if (skipNext) { skipNext = false; continue; }
        if (t === '--') continue;
        if (optionValues.has(t)) { skipNext = true; continue; }
        if (t.startsWith('-')) continue;
        if (!seenMode) { seenMode = true; continue; }
        add(t, base);
      }
      continue;
    }
    if (['cp', 'mv', 'ln', 'install', 'rsync', 'scp'].includes(base)) {
      let skipNext = false;
      for (const t of rest) {
        if (skipNext) { skipNext = false; continue; }
        if (t === '--') continue;
        if (optionValues.has(t)) { skipNext = true; continue; }
        if (t.startsWith('-')) continue;
        // scp remote specs are not local paths; skip them.
        if (base === 'scp' && /^[^/]*@?[^/]*:/.test(t) && !/^[A-Za-z]:[\\/]/.test(t)) continue;
        add(t, base);
      }
      continue;
    }
    if (base === 'dd') {
      for (const t of rest) if (/^of=/.test(t)) add(t.slice(3), 'dd');
      continue;
    }
    if (base === 'sed' || base === 'perl') {
      const inPlace = rest.some((t) => t === '-i' || t.startsWith('-i') || t === '--in-place' || t.startsWith('--in-place='));
      if (!inPlace) continue;
      let skipNext = false;
      let scriptSeen = false;
      const hasScriptFlag = rest.some((t) => t === '-e' || t === '-f' || t === '--expression' || t === '--file');
      for (const t of rest) {
        if (skipNext) { skipNext = false; continue; }
        if (t === '--') continue;
        if (t === '--expression' || t === '--file' || t === '-e' || t === '-f') { skipNext = true; scriptSeen = true; continue; }
        if (t.startsWith('-')) continue;
        if (!hasScriptFlag && !scriptSeen) { scriptSeen = true; continue; }
        add(t, base);
      }
      continue;
    }
    if (base === 'curl') {
      let writesCwd = false;
      for (let j = 0; j < rest.length; j += 1) {
        const t = rest[j];
        if (t === '-o' || t === '--output') { add(rest[j + 1], 'curl'); j += 1; }
        else if (t.startsWith('--output=')) add(t.slice('--output='.length), 'curl');
        else if (t === '-O' || t === '--remote-name') writesCwd = true;
      }
      if (writesCwd) add('.', 'curl');
      continue;
    }
    if (base === 'wget') {
      let out = null;
      let writesCwd = true;
      for (let j = 0; j < rest.length; j += 1) {
        const t = rest[j];
        if (t === '-O' || t === '--output-document') { out = rest[j + 1]; j += 1; }
        else if (t.startsWith('--output-document=')) out = t.slice('--output-document='.length);
        else if (t === '-P' || t === '--directory-prefix') { out = rest[j + 1]; j += 1; }
        else if (t === '--spider') writesCwd = false;
      }
      if (out) add(out, 'wget');
      else if (writesCwd) add('.', 'wget');
      continue;
    }
    if (base === 'git') {
      let j = 0;
      let gitCwd = cwd;
      while (j < rest.length) {
        if (rest[j] === '-C' && rest[j + 1]) { gitCwd = path.resolve(gitCwd, rest[j + 1]); j += 2; continue; }
        if (rest[j].startsWith('-c') || rest[j].startsWith('--git-dir') || rest[j].startsWith('--work-tree')) { j += 2; continue; }
        if (rest[j].startsWith('-')) { j += 1; continue; }
        break;
      }
      const sub = rest[j] || '';
      const subArgs = rest.slice(j + 1);
      const writeSubs = new Set(['add', 'commit', 'rm', 'mv', 'apply', 'am', 'merge', 'rebase', 'reset', 'checkout', 'switch', 'restore', 'clean', 'stash', 'init', 'pull', 'fetch', 'cherry-pick', 'revert', 'gc', 'prune', 'tag', 'branch', 'config', 'worktree']);
      if (sub === 'clone') {
        const dest = subArgs.find((t) => !t.startsWith('-') && !/^[a-z]+:\/\//i.test(t) && !/^[^/\s]+@[^:]+:/.test(t));
        add(dest || '.', 'git', gitCwd);
      } else if (writeSubs.has(sub)) {
        // Worktree operations touch the project; path arguments are classified too.
        for (const t of subArgs) if (!t.startsWith('-') && (t.includes('/') || t.startsWith('.') || t.startsWith('~'))) {
          add(t, 'git', gitCwd);
        }
        add('.', 'git', gitCwd);
      }
      continue;
    }
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(base)) {
      const sub = rest.find((t) => !t.startsWith('-')) || '';
      if (!['install', 'i', 'add', 'ci', 'update', 'upgrade', 'uninstall', 'remove', 'rm', 'link', 'pack', 'publish'].includes(sub)) continue;
      const prefixIdx = rest.findIndex((t) => t === '--prefix' || t === '--dir');
      if (prefixIdx >= 0) { add(rest[prefixIdx + 1], base); continue; }
      const global = rest.some((t) => t === '-g' || t === '--global');
      add(global ? home : '.', base);
      continue;
    }
    if (['pip', 'pip3', 'pipx', 'python', 'python3'].includes(base)) {
      let isPip = base.startsWith('pip');
      let subIdx = 0;
      if (base.startsWith('python')) {
        if (rest[0] === '-m' && rest[1] === 'pip') { isPip = true; subIdx = 2; }
        else continue;
      }
      if (!isPip) continue;
      const sub = rest[subIdx] || '';
      if (!['install', 'uninstall', 'download', 'wheel'].includes(sub)) continue;
      const user = rest.includes('--user');
      const targetIdx = rest.findIndex((t) => t === '--target' || t === '-t' || t === '--prefix');
      if (targetIdx >= 0) add(rest[targetIdx + 1], base);
      else add(user ? home : '.', base);
      continue;
    }
    if (['apt', 'apt-get', 'dpkg', 'pkg', 'apk', 'yum', 'dnf', 'snap', 'brew'].includes(base)) {
      const sub = rest.find((t) => !t.startsWith('-')) || '';
      if (['install', 'remove', 'purge', 'upgrade', 'update', 'add', 'del', 'uninstall'].includes(sub)) {
        const rootPrefix = rest.findIndex((t) => t === '--root' || t === '--prefix');
        if (rootPrefix >= 0) add(rest[rootPrefix + 1], base);
        else add('/usr', base);
      }
      continue;
    }
    if (['make', 'cmake', 'ninja', 'cargo', 'go'].includes(base)) {
      if (base === 'cargo' || base === 'go') {
        const sub = rest[0] || '';
        if (!['build', 'install', 'run', 'test', 'mod', 'get', 'generate', 'fmt', 'init', 'new'].includes(sub)) continue;
      }
      const targetIdx = rest.findIndex((t) => t === '-C' || t === '--manifest-path' || t === '-o' || t === '--output');
      if (targetIdx >= 0) add(rest[targetIdx + 1], base);
      else add('.', base);
      continue;
    }
    if (['tar', 'unzip', 'gzip', 'gunzip', 'zip'].includes(base)) {
      const outIdx = rest.findIndex((t) => t === '-C' || t === '-d' || t === '-f' || t === '--directory');
      if (outIdx >= 0) add(rest[outIdx + 1], base);
      else add('.', base);
      continue;
    }
    if (['npx', 'corepack'].includes(base)) {
      add('.', base);
      continue;
    }
  }

  // De-duplicate targets by resolved path while keeping the first source.
  const seen = new Set();
  const uniq = [];
  for (const t of targets) {
    const key = t.path + '|' + t.label;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(t);
  }
  const labels = [...new Set(uniq.map((t) => t.label))];
  return {
    labels,
    targets: uniq,
    touchedOutside: labels.includes('outside'),
  };
}

function patchPaths(patch) {
  const out = [];
  for (const m of String(patch ?? '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) out.push(m[1].trim());
  for (const m of String(patch ?? '').matchAll(/^(?:\+\+\+|---) (?:a|b)\/(.+)$/gm)) out.push(m[1].trim());
  return out;
}

/** Classify the write targets of any mutating tool call. */
export function classifyCallWrites(name, args = {}, { root, home = os.homedir(), cwd = root } = {}) {
  const tool = String(name ?? '');
  const a = args && typeof args === 'object' ? args : {};
  const targets = [];
  const add = (value, source) => {
    if (value === undefined || value === null) return;
    for (const piece of Array.isArray(value) ? value : [value]) {
      for (const item of Array.isArray(piece) ? piece : [piece]) {
        if (typeof item !== 'string' || !item.trim()) continue;
        // Skip URLs and inline content.
        if (/^[a-z]+:\/\//i.test(item)) continue;
        const hit = classifyPath(item, { root, home, cwd });
        if (hit) targets.push({ ...hit, source });
      }
    }
  };
  if (tool === 'bash' || tool === 'run_tests') {
    return classifyShellWrites(String(a.command ?? ''), { root, home, cwd });
  }
  if (tool === 'process') {
    const action = String(a.action ?? '').toLowerCase();
    if (a.command) return classifyShellWrites(String(a.command), { root, home, cwd });
    if (['start', 'stop', 'restart', 'kill'].includes(action)) add('.', 'process');
  } else if (tool === 'git') {
    add('.', 'git');
  } else if (tool === 'money') {
    // Wallet/money calls are audited, but they do not write local files.
  } else if (tool === 'secrets') {
    add('.', 'secrets');
  } else if (tool === 'remember') {
    add('.termux-code/memory.md', 'remember');
  } else if (tool === 'checkpoint') {
    add('.', 'checkpoint');
  } else if (tool === 'apply_patch') {
    add(patchPaths(a.patch ?? a.input ?? a.diff), 'apply_patch');
    add(a.path, 'apply_patch');
  } else {
    add(a.path, tool);
    add(a.paths, tool);
    add(a.from, tool);
    add(a.to, tool);
    add(a.dest, tool);
    add(a.destination, tool);
    add(a.target, tool);
    if (Array.isArray(a.files)) {
      for (const f of a.files) {
        if (typeof f === 'string') add(f, tool);
        else if (f && typeof f === 'object') add(f.path ?? f.file ?? f.from, tool);
      }
    } else if (a.files && typeof a.files === 'object') {
      add(Object.keys(a.files), tool);
    }
    if (a.edits && Array.isArray(a.edits)) for (const e of a.edits) add(e?.path, tool);
    if (['app_spec', 'expand_app_spec'].includes(tool) && !targets.length) add('.', tool);
  }
  const seen = new Set();
  const uniq = [];
  for (const t of targets) {
    const key = t.path + '|' + t.label;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(t);
  }
  const labels = [...new Set(uniq.map((t) => t.label))];
  return { labels, targets: uniq, touchedOutside: labels.includes('outside') };
}

/** Short, redacted argument summary for one call (never includes file content). */
export function summarizeCallArguments(name, args = {}) {
  const tool = String(name ?? '');
  const a = args && typeof args === 'object' ? args : {};
  let text = '';
  if (tool === 'bash' || tool === 'run_tests') text = String(a.command ?? (tool === 'run_tests' ? '(default test command)' : ''));
  else if (tool === 'process') text = [a.action, a.command ?? a.id ?? a.name].filter(Boolean).join(' ');
  else if (tool === 'write_file' || tool === 'append_file' || tool === 'edit_file' || tool === 'delete_file' || tool === 'make_dir' || tool === 'download_file') {
    const extra = tool === 'download_file' && a.url ? String(a.url) + ' -> ' : '';
    text = extra + String(a.path ?? a.file ?? '');
  } else if (tool === 'multi_edit') text = 'paths=' + (Array.isArray(a.edits) ? a.edits.map((e) => e?.path).filter(Boolean).join(',') : String(a.path ?? ''));
  else if (tool === 'move_file') text = `${a.from ?? a.path ?? ''} -> ${a.to ?? a.dest ?? ''}`;
  else if (tool === 'apply_patch') text = 'patch';
  else if (tool === 'git') text = [a.subcommand ?? a.command ?? a.action ?? a.args?.join?.(' '), a.path].filter(Boolean).join(' ');
  else if (tool === 'money') text = [a.action, a.coin, a.network, a.amount].filter((v) => v !== undefined && v !== null && v !== '').join(' ');
  else if (tool === 'secrets') text = [a.action, a.name].filter(Boolean).join(' ');
  else if (tool === 'remember') text = [a.action, a.action === 'add' ? 'note' : ''].filter(Boolean).join(' ');
  else if (tool === 'checkpoint') text = [a.action, a.id ?? (Array.isArray(a.paths) ? a.paths.join(',') : a.paths)].filter(Boolean).join(' ');
  else if (tool === 'http_request') text = [a.method ?? 'GET', a.url].filter(Boolean).join(' ');
  else if (tool === 'browser') text = [a.action, a.url ?? a.selector ?? a.text].filter(Boolean).join(' ');
  else if (tool === 'phone' || tool === 'phone_control' || tool === 'device') text = [a.action, a.target ?? a.text ?? a.command].filter(Boolean).join(' ');
  else if (tool === 'app_spec' || tool === 'expand_app_spec') text = [a.action, a.path ?? a.name].filter(Boolean).join(' ');
  else if (tool === 'plugin') text = [a.action, a.name ?? a.path].filter(Boolean).join(' ');
  else {
    const first = a.path ?? a.paths ?? a.from ?? a.to ?? a.command ?? a.action ?? a.url ?? a.query ?? a.name ?? '';
    text = Array.isArray(first) ? first.join(',') : String(first);
  }
  const clean = redactAllSecrets(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  return clean || tool;
}

/** Build one audit entry; null when the call is not state-changing. */
export function buildAuditEntry({
  runId, tool, args = {}, root, home = os.homedir(), cwd = root,
  ok = true, exitStatus = null, now = Date.now(),
} = {}) {
  if (!isMutatingTool(tool, args)) return null;
  const writes = classifyCallWrites(tool, args, { root, home, cwd });
  let code = exitStatus;
  if (code === null || code === undefined) {
    if (tool === 'bash' || tool === 'run_tests') code = ok ? 0 : 1;
    else code = ok ? 0 : 1;
  }
  return {
    time: new Date(now).toISOString(),
    runId: String(runId ?? ''),
    tool: String(tool ?? ''),
    args: summarizeCallArguments(tool, args),
    cwd: path.resolve(cwd || root || '.'),
    exitStatus: Number(code),
    ok: ok === true,
    outside: writes.touchedOutside === true,
    writes: writes.labels,
    writePaths: writes.targets.slice(0, 12).map((t) => t.path),
  };
}

/** One failed append prints one plain line naming the path. Never throws. */
export function appendAuditLine(file, entry, { onError = (line) => { try { console.error(line); } catch { /* no console */ } } } = {}) {
  const target = String(file ?? '');
  let fd = null;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND, 0o600);
    const line = JSON.stringify(entry) + '\n';
    fs.writeSync(fd, line, null, 'utf8');
    try { fs.fsyncSync(fd); } catch { /* fsync can be unsupported on some filesystems */ }
    fs.closeSync(fd);
    fd = null;
    return true;
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    try {
      onError(`[audit] could not append ${target}: ${redactAllSecrets(err?.message || String(err))}`);
    } catch { /* reporting must never stop the run */ }
    return false;
  }
}

export function auditFile(root, runId) {
  if (!isRunId(runId)) throw new Error(`invalid run id ${JSON.stringify(runId)}`);
  return path.join(runsRoot(root), runId, AUDIT_FILE);
}

/** Format the one-line write summary, e.g. "writes: 12 in project, 3 in home, 1 outside". */
export function formatWriteSummary(summary = {}) {
  const project = Number(summary.project) || 0;
  const home = Number(summary.home) || 0;
  const outside = Number(summary.outside) || 0;
  const counts = `writes: ${project} in project, ${home} in home, ${outside} outside`;
  return home > 0 || outside > 0
    ? `${counts} — review recorded non-project write targets before resuming`
    : counts;
}

/** Count one write per call per label touched (a call touching both counts once in each). */
export function summarizeAuditEntries(entries = []) {
  const summary = { project: 0, home: 0, outside: 0, calls: 0 };
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    summary.calls += 1;
    const labels = Array.isArray(entry.writes) ? entry.writes : [];
    for (const label of new Set(labels)) {
      if (label in summary) summary[label] += 1;
    }
    if (entry.outside === true && !labels.includes('outside')) summary.outside += 1;
  }
  return summary;
}

/**
 * Create an audit trail for a run. record() appends synchronously and keeps
 * the in-memory write summary for the run summary line.
 */
export function createAuditTrail({ root, runId = null, home = os.homedir(), onError } = {}) {
  const rootAbs = path.resolve(root || '.');
  const id = runId || `run-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(16).slice(2, 8)}`;
  const safeId = isRunId(id) ? id : newRunId();
  const homeAbs = path.resolve(home || os.homedir());
  const file = auditFile(rootAbs, safeId);
  const summary = { project: 0, home: 0, outside: 0 };
  const trail = {
    root: rootAbs,
    home: homeAbs,
    runId: safeId,
    file,
    entries: 0,
    summary,
    record({ tool, args = {}, cwd = rootAbs, ok = true, exitStatus = null, now = Date.now() } = {}) {
      const entry = buildAuditEntry({
        runId: safeId, tool, args, root: rootAbs, home: homeAbs, cwd, ok, exitStatus, now,
      });
      if (!entry) return null;
      trail.entries += 1;
      for (const label of new Set(entry.writes)) {
        if (label in summary) summary[label] += 1;
      }
      appendAuditLine(file, entry, onError ? { onError } : {});
      return entry;
    },
    summaryLine() { return formatWriteSummary(summary); },
  };
  return trail;
}

/** Read audit lines; returns raw text lines and parsed entries (malformed lines skipped for parsed). */
export async function readAuditFile(file, { limit = AUDIT_DEFAULT_LIMIT } = {}) {
  try {
    const raw = await fs.promises.readFile(file, 'utf8');
    const lines = raw.split('\n').filter((l) => l.trim());
    const wanted = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : AUDIT_DEFAULT_LIMIT;
    const tail = lines.slice(-wanted);
    const entries = [];
    for (const line of tail) {
      try { entries.push(JSON.parse(line)); } catch { /* skip malformed line */ }
    }
    return { ok: true, rawLines: tail, entries };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, missing: true, rawLines: [], entries: [] };
    return { ok: false, error: err?.message || String(err), rawLines: [], entries: [] };
  }
}

/** Find the audit file for an explicit run id or the newest run that has one. */
export async function findAuditFile(root, runId = null) {
  const rootAbs = path.resolve(root || '.');
  if (runId) {
    if (!isRunId(runId)) return null;
    return auditFile(rootAbs, runId);
  }
  let dirs = [];
  try {
    dirs = await fs.promises.readdir(runsRoot(rootAbs), { withFileTypes: true });
  } catch { return null; }
  const candidates = [];
  for (const ent of dirs) {
    if (!ent.isDirectory() || !isRunId(ent.name)) continue;
    const file = path.join(runsRoot(rootAbs), ent.name, AUDIT_FILE);
    try {
      const st = await fs.promises.stat(file);
      if (st.isFile()) candidates.push({ file, mtimeMs: st.mtimeMs });
    } catch { /* no audit in this run */ }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || 0);
  return candidates[0]?.file || null;
}

export function formatAuditEntryLine(entry = {}) {
  const time = String(entry.time || '').replace('T', ' ').replace(/\.\d+Z$/, 'Z');
  const state = entry.ok === false ? 'FAILED' : 'ok';
  const outside = entry.outside ? ' outside' : '';
  const labels = Array.isArray(entry.writes) && entry.writes.length ? ` [${entry.writes.join(',')}]` : '';
  return `${time} ${entry.tool || '?'} ${state} exit=${entry.exitStatus ?? '?'}${outside}${labels} ${entry.args || ''}`.trim();
}

/** Human or raw JSON lines for `audit` / `/audit`. */
export async function auditView({ root, runId = null, limit = AUDIT_DEFAULT_LIMIT, json = false } = {}) {
  const file = await findAuditFile(root, runId);
  if (!file) {
    return { ok: false, message: 'No audit file found under .termux-code/runs/<runId>/audit.jsonl.', file: null, lines: [] };
  }
  const read = await readAuditFile(file, { limit });
  if (!read.ok) {
    return { ok: false, message: read.missing ? `No audit file at ${file}.` : `Could not read audit file ${file}: ${read.error}`, file, lines: [] };
  }
  if (json) return { ok: true, file, lines: read.rawLines, entries: read.entries, summary: summarizeAuditEntries(read.entries) };
  const lines = read.entries.length ? read.entries.map(formatAuditEntryLine) : ['(no audit entries)'];
  return { ok: true, file, lines, entries: read.entries, summary: summarizeAuditEntries(read.entries) };
}

/** Parse args for the read-only `audit` command. */
export function parseAuditArgs(argv = []) {
  const out = { limit: AUDIT_DEFAULT_LIMIT, json: false, runId: null, rules: false, error: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i]);
    if (a === '--json') out.json = true;
    else if (a === 'rules' || a === '--rules' || a === 'deny' || a === 'deny-rules') out.rules = true;
    else if (a === '--run') { out.runId = argv[i + 1] || null; i += 1; if (!out.runId) out.error = '--run needs a run id'; }
    else if (a.startsWith('--run=')) out.runId = a.slice(6);
    else if (/^\d+$/.test(a)) out.limit = Math.max(1, Number(a));
    else if (a === '-h' || a === '--help') out.help = true;
    else out.error = `unknown audit argument ${JSON.stringify(a)}`;
  }
  return out;
}

/**
 * Read-only deny-rule view. Lists the active permission mode and every deny
 * rule with the file it came from. It never changes a rule or enforces one.
 */
export async function denyRuleView(root, { home = os.homedir(), config = {}, configFile = null, sessionToolRules = {} } = {}) {
  const rootAbs = path.resolve(root || '.');
  const homeAbs = path.resolve(home || os.homedir());
  const cfgFile = configFile || path.join(homeAbs, '.termux-code', 'config.json');
  const loaded = await loadPermissionSettings(rootAbs, { home: homeAbs, config });
  const rules = (loaded.deny || []).map((r) => ({
    raw: r.raw,
    tool: r.tool || null,
    decision: 'deny',
    scope: r.scope || 'unknown',
    file: r.scope === 'config' ? cfgFile : (r.sourceFile || (r.scope === 'user'
      ? path.join(homeAbs, '.termux-code', 'settings.json')
      : path.join(rootAbs, '.termux-code', 'settings.json'))),
  }));
  // Per-tool deny rules: config.toolPermissions plus session-only /deny rules.
  const cfgTools = config?.toolPermissions && typeof config.toolPermissions === 'object' ? config.toolPermissions : {};
  const toolRules = [];
  const seenTools = new Set();
  for (const [tool, decision] of Object.entries(cfgTools)) {
    if (decision !== 'deny') continue;
    seenTools.add(tool);
    toolRules.push({ tool, decision: 'deny', scope: 'config', file: cfgFile });
  }
  for (const [tool, decision] of Object.entries(sessionToolRules || {})) {
    if (decision !== 'deny' || seenTools.has(tool)) continue;
    toolRules.push({
      tool, decision: 'deny', scope: 'session',
      file: 'session (/deny or --deny-tools)',
    });
  }
  const lines = [
    `permission mode: ${loaded.mode} (${loaded.modeScope}; auto-approve only)`,
    `settings files: ${path.join(homeAbs, '.termux-code', 'settings.json')} (user) · ${path.join(rootAbs, '.termux-code', 'settings.json')} (project) · ${cfgFile} (config)`,
    'active deny rules:',
    ...(rules.length
      ? rules.map((r) => `  ${r.raw}  [${r.scope}: ${r.file}]`)
      : ['  (none)']),
    ...(toolRules.length
      ? ['per-tool deny rules:', ...toolRules.map((r) => `  /deny ${r.tool}  [${r.scope}: ${r.file}]`)]
      : []),
    ...(loaded.errors?.length ? ['errors:', ...loaded.errors.map((e) => `  ${e}`)] : []),
    'read-only view: no rule was added, removed, changed or enforced.',
  ];
  return { mode: loaded.mode, modeScope: loaded.modeScope, rules, toolRules, errors: loaded.errors || [], lines };
}

/** CLI entry for `termux-code audit [N] [--json] [--run <id>] | audit rules`. */
export async function runAuditCli({ root = process.cwd(), args = [], home = os.homedir(), config = {}, configFile = null } = {}) {
  const opts = parseAuditArgs(args);
  if (opts.help) {
    console.log('Usage: termux-code audit [N] [--json] [--run <runId>] · termux-code audit rules');
    console.log('  Shows the last N audit entries (default 20) from .termux-code/runs/<runId>/audit.jsonl.');
    console.log('  --json prints the raw JSON lines. `audit rules` lists active deny rules, mode and source files (read only).');
    return 0;
  }
  if (opts.error) {
    console.error(`audit: ${opts.error}`);
    return 2;
  }
  if (opts.rules) {
    let cfg = config;
    if (!configFile) {
      configFile = path.join(path.resolve(home || os.homedir()), '.termux-code', 'config.json');
      try { cfg = JSON.parse(await fs.promises.readFile(configFile, 'utf8')); } catch { cfg = config; }
    }
    const view = await denyRuleView(root, { home, config: cfg, configFile });
    console.log(view.lines.join('\n'));
    return 0;
  }
  const view = await auditView({ root, runId: opts.runId, limit: opts.limit, json: opts.json });
  if (!view.ok) {
    console.error(view.message);
    return 1;
  }
  console.log(view.lines.join('\n'));
  if (!opts.json) console.log(formatWriteSummary(view.summary));
  return 0;
}
