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
