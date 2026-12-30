/**
 * Subagent v2 frontmatter.
 *
 * Extends the original name/description/tools/model fields with the Claude
 * Code parity fields: disallowedTools, maxTurns, skills, mcpServers, hooks,
 * memory, effort and background. Parsing is tolerant: unknown shapes become
 * null or defaults and never throw.
 */
import path from 'node:path';
import { ALL_HOOK_EVENTS } from './hooks-events.mjs';

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MAX_FILE = 128 * 1024;
const MAX_DESCRIPTION = 160;

export function parseSubagentFrontMatter(text) {
  const src = String(text ?? '');
  const match = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { fields: {}, body: src };
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fields[m[1].toLowerCase()] = value;
  }
  return { fields, body: src.slice(match[0].length) };
}

function splitList(value) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw || raw === '*' || /^\[\s*\*\s*\]$/.test(raw)) return null;
  const inside = raw.replace(/^\[/, '').replace(/\]$/, '');
  const parts = inside.includes(',') ? inside.split(',') : inside.split(/\s+/);
  return [...new Set(parts.map((p) => p.trim().replace(/^["']|["']$/g, '')).filter(Boolean))];
}

function boolValue(value) {
  if (typeof value === 'boolean') return value;
  const text = String(value ?? '').trim().toLowerCase();
  if (['1', 'true', 'yes', 'on', 'enabled'].includes(text)) return true;
  if (['0', 'false', 'no', 'off', 'disabled'].includes(text)) return false;
  return null;
}

/** Normalize raw frontmatter fields into the v2 subagent fields. */
export function normalizeSubagentFields(fields = {}, { canonicalTool = null } = {}) {
  const f = fields || {};
  const mapTools = (list) => {
    if (!list) return null;
    const out = [];
    for (const item of list) {
      const name = typeof canonicalTool === 'function' ? canonicalTool(item) : item;
      if (name && !out.includes(name)) out.push(name);
    }
    return out;
  };
  const maxTurnsRaw = Number.parseInt(String(f.maxturns ?? ''), 10);
  const maxTurns = Number.isFinite(maxTurnsRaw) && maxTurnsRaw > 0
    ? Math.min(maxTurnsRaw, 100)
    : null;
  const effortRaw = String(f.effort ?? '').trim().toLowerCase();
  const effort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(effortRaw) ? effortRaw : null;
  const memoryRaw = f.memory;
  let memory = null;
  if (memoryRaw !== undefined && memoryRaw !== null && String(memoryRaw).trim() !== '') {
    const b = boolValue(memoryRaw);
    if (b === false) memory = 'off';
    else if (b === true) memory = 'on';
    else memory = String(memoryRaw).trim();
  }
  let hooks = null;
  if (f.hooks !== undefined && f.hooks !== null && String(f.hooks).trim() !== '') {
    const b = boolValue(f.hooks);
    hooks = b === null ? String(f.hooks).trim() : b;
  }
  return {
    disallowedTools: mapTools(splitList(f.disallowedtools)),
    maxTurns,
    skills: splitList(f.skills) || [],
    mcpServers: splitList(f.mcpservers) || [],
    hooks,
    memory,
    effort,
    background: boolValue(f.background) === true,
    raw: f,
  };
}

/** Parse one full Markdown subagent file. Never throws. */
export function parseSubagentConfig(text, { file = '', scope = 'project', fallbackName = '', canonicalTool = null } = {}) {
  const { fields, body } = parseSubagentFrontMatter(text);
  const rawName = String(fields.name || fallbackName || '').trim();
  if (!NAME_RE.test(rawName)) {
    return {
      rejected: {
        name: rawName || path.basename(file, '.md') || '(unnamed)',
        file,
        reason: rawName ? `invalid agent name "${rawName}" (use letters, digits, - and _)` : 'missing agent name',
      },
    };
  }
  const v2 = normalizeSubagentFields(fields, { canonicalTool });
  const description = String(fields.description || '').trim().slice(0, MAX_DESCRIPTION);
  return {
    agent: {
      name: rawName,
      description,
      model: String(fields.model || '').trim() || null,
      tools: fields.tools !== undefined ? splitList(fields.tools) : null,
      ...v2,
      body: String(body ?? '').trim(),
      file,
      scope,
    },
  };
}

/**
 * Turn a subagent `hooks:` frontmatter value into a hook map the agent loop
 * can run. Supports false (disable all), true (inherit/default), a JSON
 * event map, or `Event:command[,Event2:command2]`. Returns {hooks, error}.
 */
export function parseAgentHooks(value) {
  const emptyMap = () => Object.fromEntries(ALL_HOOK_EVENTS.map((e) => [e, []]));
  if (value === false || String(value).trim().toLowerCase() === 'false') return { hooks: emptyMap(), error: null };
  if (value === undefined || value === null || value === true || String(value).trim().toLowerCase() === 'true') return { hooks: null, error: null };
  if (typeof value === 'object' && !Array.isArray(value)) {
    const map = emptyMap();
    for (const [event, list] of Object.entries(value)) {
      if (!ALL_HOOK_EVENTS.includes(event)) return { hooks: null, error: `unknown hook event "${event}"` };
      if (!Array.isArray(list)) return { hooks: null, error: `hooks for ${event} must be a list` };
      map[event] = list;
    }
    return { hooks: map, error: null };
  }
  if (typeof value !== 'string') return { hooks: null, error: 'hooks must be true, false, an event map or Event:command' };
  const text = value.trim();
  if (text.startsWith('{')) {
    try { return parseAgentHooks(JSON.parse(text)); } catch { return { hooks: null, error: 'hooks JSON is invalid' }; }
  }
  const hooks = emptyMap();
  let count = 0;
  for (const part of text.split(',').map((p) => p.trim()).filter(Boolean)) {
    const at = part.indexOf(':');
    if (at <= 0) return { hooks: null, error: `invalid hooks entry "${part.slice(0, 80)}" (use Event:command)` };
    const event = part.slice(0, at).trim();
    const command = part.slice(at + 1).trim();
    if (!ALL_HOOK_EVENTS.includes(event)) return { hooks: null, error: `unknown hook event "${event}"` };
    if (!command) return { hooks: null, error: `hook command for ${event} is empty` };
    hooks[event].push({ matcher: '*', command, handler: 'command', timeoutMs: 30_000 });
    count += 1;
  }
  return count ? { hooks, error: null } : { hooks: null, error: 'hooks is empty' };
}

export function disallowsTool(agent, tool) {
  const denied = Array.isArray(agent?.disallowedTools) ? agent.disallowedTools : [];
  return denied.includes(String(tool ?? ''));
}

export { MAX_FILE, NAME_RE };
