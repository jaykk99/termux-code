/**
 * Named subagents: Markdown files that describe one focused worker.
 *
 *   <project>/.termux-code/agents/reviewer.md   (this project)
 *   ~/.termux-code/agents/reviewer.md           (every project)
 *
 *   ---
 *   name: reviewer
 *   description: Reviews a diff for bugs and missing tests
 *   tools: Read, Grep, Bash
 *   model: dolphin
 *   ---
 *   You are a careful reviewer. Read the diff, then the tests...
 *
 * The body is the sub-agent's system prompt. `tools` is an allowlist: only
 * those tools may run in that sub-agent's turn, enforced by the CLI, not by
 * asking the model nicely. `model` is a free-form id/label substring the CLI
 * resolves against its catalogue; absent means "use the parent's model".
 *
 * A project file shadows a user file with the same name. A malformed or
 * invalid file is reported in `rejected` and never breaks loading: agents are
 * optional configuration the owner wrote, not a trusted code path.
 *
 * Claude Code writes tool names as Read/Write/Edit/Bash/Grep/etc. Those map
 * to this CLI's snake_case tools, and exact CLI names are accepted too.
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeSubagentFields, disallowsTool } from './subagent-config.mjs';

const STATE_DIR = '.termux-code';
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MAX_FILE = 128 * 1024;
const MAX_DESCRIPTION = 160;
const MAX_TASK_DESCRIPTION = 1500;

/** Claude Code tool name -> this CLI's tool name. */
const TOOL_ALIASES = Object.freeze({
  read: 'read_file',
  write: 'write_file',
  append: 'append_file',
  edit: 'edit_file',
  multiedit: 'multi_edit',
  bash: 'bash',
  grep: 'grep',
  glob: 'glob',
  ls: 'list_dir',
  listdir: 'list_dir',
  webfetch: 'fetch_url',
  websearch: 'web_search',
  todowrite: 'todo',
  task: 'task',
});

/**
 * Canonical tool name. Handles Claude's `Bash(git:*)` syntax by taking the
 * part before the parenthesis, aliases case-insensitively, and otherwise
 * preserves a valid CLI tool name.
 */
export function canonicalTool(raw) {
  const text = String(raw ?? '').trim().replace(/^[\s"'`]+|[\s"'`]+$/g, '');
  if (!text) return '';
  const head = text.split('(')[0].trim();
  const key = head.toLowerCase().replace(/[\s_-]/g, '');
  if (TOOL_ALIASES[key]) return TOOL_ALIASES[key];
  return head;
}

/** Split a `tools:` value: `*`, `[a, b]`, `a, b`, or whitespace-separated. */
export function parseToolList(value) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (raw === '*' || /^\[?\s*\*\s*\]?$/.test(raw)) return null;
  const inside = raw.replace(/^\[/, '').replace(/\]$/, '');
  const parts = inside.includes(',') ? inside.split(',') : inside.split(/\s+/);
  const tools = [];
  for (const part of parts) {
    const tool = canonicalTool(part);
    if (tool && !tools.includes(tool)) tools.push(tool);
  }
  return tools.length ? tools : null;
}

/** Parse the `---` front matter without a YAML dependency. */
export function parseFrontMatter(text) {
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

function firstProseLine(body) {
  return String(body ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#') && !l.startsWith('<!--')) || '';
}

/**
 * Parse one Markdown agent. Never throws; an invalid name is a rejection.
 * @returns {{agent?:object, rejected?:{name:string,file:string,reason:string}}}
 */
export function parseAgentMarkdown(text, { file = '', scope = 'project', fallbackName = '' } = {}) {
  const { fields, body } = parseFrontMatter(text);
  const rawName = String(fields.name || fallbackName || '').trim();
  if (!NAME_RE.test(rawName)) {
    return {
      rejected: {
        name: rawName || path.basename(file, '.md') || '(unnamed)',
        file,
        reason: rawName
          ? `invalid agent name "${rawName}" (use letters, digits, - and _)`
          : 'missing agent name',
      },
    };
  }
  const description = String(fields.description || firstProseLine(body)).trim().slice(0, MAX_DESCRIPTION);
  const v2 = normalizeSubagentFields(fields, { canonicalTool });
  return {
    agent: {
      name: rawName,
      description,
      tools: parseToolList(fields.tools),
      model: String(fields.model || '').trim() || null,
      disallowedTools: v2.disallowedTools,
      maxTurns: v2.maxTurns,
      skills: v2.skills,
      mcpServers: v2.mcpServers,
      hooks: v2.hooks,
      memory: v2.memory,
      effort: v2.effort,
      background: v2.background,
      body: String(body ?? '').trim(),
      file,
      scope,
    },
  };
}

async function readAgentsDir(dir, scope) {
  const agents = [];
  const rejected = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return { agents, rejected };
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    let text;
    try {
      const stat = await fs.stat(file);
      if (stat.size > MAX_FILE) {
        rejected.push({ name: path.basename(entry.name, '.md'), file, reason: 'file is too large (max 128 KB)' });
        continue;
      }
      text = await fs.readFile(file, 'utf8');
    } catch (err) {
      rejected.push({ name: path.basename(entry.name, '.md'), file, reason: `unreadable: ${err.message}` });
      continue;
    }
    const parsed = parseAgentMarkdown(text, {
      file,
      scope,
      fallbackName: path.basename(entry.name, '.md'),
    });
    if (parsed.agent) agents.push(parsed.agent);
    else rejected.push(parsed.rejected);
  }
  return { agents, rejected };
}

/**
 * Load project + user agents, project wins on the same name.
 * @returns {{agents:object[], rejected:{name:string,file:string,reason:string}[]}}
 */
export async function loadAgents(root, { home = os.homedir() } = {}) {
  const user = await readAgentsDir(path.join(home, STATE_DIR, 'agents'), 'user');
  const project = await readAgentsDir(path.join(root, STATE_DIR, 'agents'), 'project');
  const byName = new Map();
  for (const agent of user.agents) byName.set(agent.name, agent);
  for (const agent of project.agents) byName.set(agent.name, agent); // project wins
  return {
    agents: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    rejected: [...user.rejected, ...project.rejected],
  };
}

export function findAgent(agents, name) {
  const wanted = String(name ?? '').trim();
  if (!wanted) return null;
  return (agents || []).find((a) => a.name === wanted) || null;
}

/**
 * Resolve a `task` call's agent name. Returns {def} for a named agent,
 * {def: null} for a general sub-agent, or {error} when the name is wrong
 * and real agents exist to choose from. When no named agents are defined
 * at all, an unknown name falls back to a general sub-agent instead of
 * erroring: the model asked for delegation, and there is nothing to
 * choose from (live 2026-12-10: an LRU run asked for agent
 * "termux-code", got the error, and stalled with zero edits).
 */
export function resolveSpawnAgent(agents, name) {
  const wanted = String(name ?? '').trim();
  if (!wanted) return { def: null };
  const def = findAgent(agents, wanted);
  if (def) return { def };
  if (!(agents || []).length) return { def: null, fellBack: true };
  return { error: `No agent named "${wanted}". Available: ${agents.map((a) => a.name).join(', ') || 'none'}. Omit agent for a general sub-agent, or use /agents to list them.` };
}

/**
 * True when the agent may call this tool. `task` is always denied: a
 * sub-agent may not start another one, or a single delegation could nest
 * until the step budget is the only limit.
 */
export function toolAllowed(agent, tool) {
  const name = String(tool ?? '').trim();
  if (!name) return false;
  if (name === 'task') return false;
  if (disallowsTool(agent, name) || disallowsTool(agent, canonicalTool(name))) return false;
  if (!agent || agent.tools == null) return true;
  const canonical = canonicalTool(name);
  return agent.tools.includes(name) || agent.tools.includes(canonical);
}

/** A refusal the model can act on, naming the agent and its allowlist. */
export function deniedToolMessage(agent, tool) {
  const name = agent?.name || 'this sub-agent';
  const toolName = String(tool || '(unknown)');
  if (toolName === 'task') {
    return `Tool "task" is not available to subagent "${name}": subagents cannot start other subagents. Do this job directly, or report back so the main agent can delegate.`;
  }
  if (disallowsTool(agent, toolName) || disallowsTool(agent, canonicalTool(toolName))) {
    return `Tool "${toolName}" is disallowed for subagent "${name}". Continue with the other tools, or report what you need to the main agent.`;
  }
  const allowed = agent?.tools == null
    ? 'all tools except task'
    : agent.tools.length ? agent.tools.join(', ') : 'no tools';
  return `Tool "${toolName}" is not available to subagent "${name}". Its allowlist is: ${allowed}. Use a listed tool, or report what you need to the main agent.`;
}

/**
 * Compact enumeration for the main `task` tool description, so the model can
 * choose a named agent by itself instead of guessing a role name.
 */
export function agentTaskDescription(agents) {
  const list = Array.isArray(agents) ? agents : [];
  if (!list.length) {
    return 'Run one focused job in a fresh context. No named subagents are defined; omit agent for a general-purpose sub-agent.';
  }
  const head = 'Run one focused job in a fresh context. Named subagents (pass agent):';
  const footer = '\nOmit agent for a general-purpose sub-agent.';
  const moreFor = (n) => (n > 0 ? `\n- …and ${n} more (see /agents)` : '');
  const lines = [];
  let used = head.length + 1;
  for (const agent of list) {
    const line = `- ${agent.name}${agent.description ? ` — ${agent.description}` : ''}`;
    const remainingAfter = list.length - lines.length - 1;
    // Reserve room for the "and N more" tail and the closing instruction, so
    // the final string is always inside the cap rather than close to it.
    if (used + line.length + 1 + moreFor(remainingAfter).length + footer.length > MAX_TASK_DESCRIPTION) break;
    lines.push(line);
    used += line.length + 1;
  }
  const more = moreFor(list.length - lines.length);
  return `${head}\n${lines.join('\n')}${more}${footer}`;
}

/** The sub-agent's system prompt: its body plus the contract it must follow. */
export function agentSystemPrompt(agent) {
  const body = String(agent?.body || '').trim();
  const who = agent?.name ? ` You are the "${agent.name}" sub-agent.` : '';
  return `${body ? body + '\n\n' : ''}## Sub-agent contract${who}
Do exactly this one job and nothing else. Do not ask the user questions; make reasonable assumptions and say what you assumed. When you are done, finish with a short report: what you did, what you found, and anything left undone. You cannot start other subagents, and only the tools in your allowlist may run — if one is refused, continue with what you have.`;
}
