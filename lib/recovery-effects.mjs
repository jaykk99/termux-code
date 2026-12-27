/**
 * Observed outside effects for checkpoints and rewind warnings.
 *
 * A checkpoint/rewind restores workspace files and task state. It cannot
 * stop a server the agent started, unsend a network request, or undo a file
 * written outside the launch folder. This module names those effects in
 * plain words so the resume line and /rewind never imply more than they do.
 */
import path from 'node:path';
import { redactAllSecrets } from './secret-guard.mjs';

function oneLine(value, max = 140) {
  return redactAllSecrets(String(value ?? ''))
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function safeHost(value) {
  try {
    const u = new URL(String(value));
    return `${u.protocol}//${u.host}${u.pathname}`.slice(0, 120);
  } catch {
    return oneLine(String(value).replace(/[?#].*$/, ''), 100);
  }
}

function shellTargets(command) {
  const text = String(command ?? '');
  const out = [];
  for (const m of text.matchAll(/(?:^|[^>])>{1,2}\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|()]+))/g)) {
    out.push(m[1] || m[2] || m[3]);
  }
  const words = text.split(/\s+/);
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i].replace(/^["']|["']$/g, '');
    const base = path.basename(w);
    if (['tee', 'rm', 'mv', 'cp', 'install', 'touch', 'mkdir', 'truncate', 'sed'].includes(base)) {
      for (let j = i + 1; j < words.length && j < i + 8; j += 1) {
        const arg = words[j].replace(/^["']|["']$/g, '');
        if (!arg || arg.startsWith('-') || /[;&|]/.test(arg)) continue;
        if (base === 'sed' && /^s[/|]/.test(arg)) continue;
        out.push(arg);
      }
    }
  }
  return out.filter((p) => typeof p === 'string' && p && !/^[a-z]+:\/\//i.test(p) && !p.startsWith('-'));
}

function escapesRoot(target, root) {
  const raw = String(target ?? '');
  if (!raw) return false;
  if (/^~(?:\/|$)|^\$HOME(?:\/|$)|\$\{HOME\}/.test(raw)) return true;
  if (!path.isAbsolute(raw)) return false;
  const base = path.resolve(root || process.cwd());
  const resolved = path.resolve(raw);
  return resolved !== base && !resolved.startsWith(base + path.sep);
}


// Audit 500 outbound verb class: git push / npm publish /
// docker push / ./deploy.sh / make deploy / node send.mjs
// recorded NO external effect, so a checkpoint/rewind implied
// they could be undone. An outbound verb (push/publish/
// deploy/release/send/upload) in shell position — command,
// subcommand, make target, package script, or script-file
// stem — is an external effect. Local work stays clean:
// git status, npm test, echo/grep/cat mentioning the verb.
const OUTBOUND_VERBS500 = new Set(['push', 'publish', 'deploy',
  'release', 'send', 'upload']);
const stemVerb500 = (token) => {
  const base = path.basename(String(token || '').replace(/^['"]|['"]$/g, ''))
    .toLowerCase().replace(/\.[a-z0-9]+$/, '');
  const first = base.split(/[-_.]/)[0];
  return OUTBOUND_VERBS500.has(base) || OUTBOUND_VERBS500.has(first);
};
function shellSegments500(command) {
  const out = []; let cur = ''; let quote = null;
  const text = String(command ?? '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === ';' || ch === '\n' || ch === '|'
      || (ch === '&' && text[i + 1] === '&')) {
      if (ch === '&') i += 1;
      if (cur.trim()) out.push(cur.trim());
      cur = ''; continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function outboundShell500(command) {
  for (const segment of shellSegments500(command)) {
    const words = segment.split(/\s+/).filter(Boolean)
      .map((w) => w.replace(/^['"]|['"]$/g, ''));
    let i = 0;
    while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])
      || ['sudo', 'env', 'command', 'time', 'nice'].includes(words[i]))) i += 1;
    if (i >= words.length) continue;
    const cmd = path.basename(words[i]).toLowerCase();
    const rest = [];
    const flagWithValue = new Set(['-C', '-c', '--git-dir', '--work-tree',
      '--context', '--prefix', '--registry', '--namespace', '-n', '--repo']);
    for (let j = i + 1; j < words.length; j += 1) {
      if (flagWithValue.has(words[j])) { j += 1; continue; }
      if (words[j].startsWith('-')) continue;
      rest.push(words[j]);
    }
    const sub = (rest[0] || '').toLowerCase();
    if (['git', 'docker', 'podman', 'npm', 'yarn', 'pnpm', 'bun',
      'helm', 'kubectl', 'gh'].includes(cmd)
      && OUTBOUND_VERBS500.has(sub)) return segment;
    if (['npm', 'yarn', 'pnpm', 'bun'].includes(cmd)
      && sub === 'run' && stemVerb500(rest[1])) return segment;
    if (['yarn', 'pnpm', 'bun'].includes(cmd) && stemVerb500(sub)) return segment;
    if (cmd === 'make' && rest.some((w) => stemVerb500(w))) return segment;
    if (['node', 'bun', 'deno', 'python', 'python3', 'bash', 'sh',
      'zsh', 'ruby', 'perl'].includes(cmd)
      && rest[0] && stemVerb500(rest[0])) return segment;
    // Direct script/command in shell position: ./deploy.sh,
    // deploy.sh, send-email, upload-to-s3.
    if (stemVerb500(words[i])) return segment;
  }
  return null;
}

/** Effects observed for one tool call. Returns [{kind, text}], deduped by text. */
export function detectExternalEffects(name, args = {}, { root = '' } = {}) {
  const effects = [];
  const add = (kind, text) => {
    const clean = oneLine(text, 180);
    if (clean && !effects.some((e) => e.text === clean)) effects.push({ kind, text: clean });
  };
  const tool = String(name || '');
  if (tool === 'process' && ['start', 'restart'].includes(String(args?.action || ''))) {
    add('server', `started server/background process: ${oneLine(args?.command || args?.name || 'process', 120)}`);
  }
  if (['http_request', 'fetch_url', 'download_file', 'web_search', 'browser'].includes(tool)) {
    const target = args?.url ? safeHost(args.url)
      : args?.query ? `search "${oneLine(args.query, 70)}"`
        : args?.action ? `${tool} ${oneLine(args.action, 40)}` : tool;
    add('request', `sent request: ${target}`);
  }
  if (tool === 'bash' || tool === 'run_tests') {
    const cmd = String(args?.command ?? '');
    if (/\b(?:curl|wget|nc|ncat|ssh|scp|rsync)\b|\bhttps?:\/\//i.test(cmd)) {
      const url = /\bhttps?:\/\/[^\s'"|;]+/i.exec(cmd)?.[0];
      add('request', `sent request via shell: ${url ? safeHost(url) : oneLine(cmd, 90)}`);
    }
    const outbound = outboundShell500(cmd);
    if (outbound) add('external', `sent/published externally: ${oneLine(outbound, 120)}`);
    const outside = shellTargets(cmd).filter((p) => escapesRoot(p, root));
    for (const target of outside.slice(0, 4)) add('outside-write', `wrote outside the launch folder: ${oneLine(target, 120)}`);
  }
  return effects;
}

export function normalizeExternalEffects(value, limit = 12) {
  const list = Array.isArray(value) ? value : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const text = typeof raw === 'string' ? oneLine(raw, 220)
      : oneLine(raw?.text || raw?.summary || '', 220);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

export function mergeExternalEffects(a = [], b = []) {
  return normalizeExternalEffects([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]);
}

/** Plain sentence for a resume line or rewind box. */
export function formatExternalEffectsNotice(effects = []) {
  const list = normalizeExternalEffects(effects);
  if (!list.length) {
    return 'Checkpoint does not undo outside effects (started servers, sent requests, or files written outside the launch folder); none were recorded before the stop.';
  }
  return `Checkpoint does not undo outside effects: ${list.join('; ')}.`;
}
