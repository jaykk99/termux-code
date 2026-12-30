/**
 * Named subagent definitions: parsing, scope precedence, the tool allowlist
 * and the description used by the main `task` tool.
 *
 * Files only; nothing here starts a model or a sub-agent turn.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  agentSystemPrompt,
  agentTaskDescription,
  canonicalTool,
  deniedToolMessage,
  findAgent,
  loadAgents,
  parseAgentMarkdown,
  parseFrontMatter,
  parseToolList,
  resolveSpawnAgent,
  toolAllowed,
} from '../lib/agents.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-agents-'));

async function writeAgent(dir, file, text) {
  await mkdir(path.join(dir, '.termux-code', 'agents'), { recursive: true });
  await writeFile(path.join(dir, '.termux-code', 'agents', file), text, 'utf8');
}

test('front matter is optional and quotes are stripped', () => {
  const plain = parseFrontMatter('# Just a body\nno front matter');
  assert.deepEqual(plain.fields, {});
  assert.match(plain.body, /Just a body/);

  const { fields, body } = parseFrontMatter('---\nname: "reviewer"\ndescription: \'Reviews diffs\'\n---\nBody here\n');
  assert.equal(fields.name, 'reviewer');
  assert.equal(fields.description, 'Reviews diffs');
  assert.equal(body.trim(), 'Body here');
});

test('agent front matter parses name, description, tools and model', () => {
  const { agent } = parseAgentMarkdown(
    '---\nname: reviewer\ndescription: Reviews a diff\ntools: [Read, Grep, Bash]\nmodel: dolphin\n---\nYou review carefully.\n',
    { file: '/x/reviewer.md', scope: 'project' },
  );
  assert.equal(agent.name, 'reviewer');
  assert.equal(agent.description, 'Reviews a diff');
  assert.deepEqual(agent.tools, ['read_file', 'grep', 'bash']);
  assert.equal(agent.model, 'dolphin');
  assert.equal(agent.body, 'You review carefully.');
  assert.equal(agent.scope, 'project');
  assert.equal(agent.file, '/x/reviewer.md');
});

test('tools accepts commas, inline arrays, and Claude aliases', () => {
  assert.deepEqual(parseToolList('Read, Write, Edit'), ['read_file', 'write_file', 'edit_file']);
  assert.deepEqual(parseToolList('[Bash, Glob]'), ['bash', 'glob']);
  assert.deepEqual(parseToolList('WebFetch, WebSearch, TodoWrite'), ['fetch_url', 'web_search', 'todo']);
  assert.equal(parseToolList('*'), null);
  assert.equal(parseToolList('[ * ]'), null);
  assert.equal(parseToolList(''), null);
  assert.equal(parseToolList(undefined), null);
});

test('canonicalTool handles Claude permission syntax and exact CLI names', () => {
  assert.equal(canonicalTool('Bash(git status:*)'), 'bash');
  assert.equal(canonicalTool('MultiEdit'), 'multi_edit');
  assert.equal(canonicalTool('read_file'), 'read_file');
  assert.equal(canonicalTool('mcp__server__tool'), 'mcp__server__tool');
  assert.equal(canonicalTool('  `Grep`  '), 'grep');
});

test('a missing name falls back to the filename and a bad name is rejected', () => {
  const fallback = parseAgentMarkdown('---\ndescription: no name\n---\nbody', {
    file: '/a/reviewer.md', fallbackName: 'reviewer', scope: 'user',
  });
  assert.equal(fallback.agent.name, 'reviewer');

  for (const bad of ['Bad Name', '../escape', '', '-leading']) {
    const parsed = parseAgentMarkdown(`---\nname: ${bad}\n---\nbody`, { file: '/a/x.md' });
    assert.ok(parsed.rejected, `expected rejection for ${JSON.stringify(bad)}`);
    assert.match(parsed.rejected.reason, /invalid agent name|missing agent name/);
  }
});

test('no front matter uses the filename and first prose line', () => {
  const { agent } = parseAgentMarkdown('# Heading\nSearch the repo for callers.\n', {
    file: '/a/scout.md', fallbackName: 'scout',
  });
  assert.equal(agent.name, 'scout');
  assert.equal(agent.description, 'Search the repo for callers.');
  assert.match(agent.body, /Search the repo/);
  assert.equal(agent.tools, null);
});

test('CRLF front matter is accepted', () => {
  const { agent } = parseAgentMarkdown('---\r\nname: win\r\ntools: Read\r\n---\r\nbody\r\n', {
    file: '/a/win.md',
  });
  assert.equal(agent.name, 'win');
  assert.deepEqual(agent.tools, ['read_file']);
});

test('loadAgents merges scopes, project wins, and reports bad files', async () => {
  const home = await tmp();
  const root = await tmp();
  try {
    await writeAgent(home, 'reviewer.md', '---\nname: reviewer\ndescription: user reviewer\ntools: Read\n---\nuser body\n');
    await writeAgent(home, 'user-only.md', '---\nname: user-only\ndescription: only here\n---\nbody\n');
    await writeAgent(root, 'reviewer.md', '---\nname: reviewer\ndescription: project reviewer\ntools: Bash\n---\nproject body\n');
    await writeAgent(root, 'broken.md', '---\nname: Bad Name\n---\nbody\n');
    await writeAgent(root, 'notes.txt', 'ignored');

    const { agents, rejected } = await loadAgents(root, { home });
    assert.deepEqual(agents.map((a) => a.name), ['reviewer', 'user-only']);
    const reviewer = findAgent(agents, 'reviewer');
    assert.equal(reviewer.description, 'project reviewer');
    assert.deepEqual(reviewer.tools, ['bash']);
    assert.equal(reviewer.scope, 'project');
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].file.endsWith('broken.md'), true);
    assert.match(rejected[0].reason, /invalid agent name/);
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test('missing agent folders load as empty, never throw', async () => {
  const root = await tmp();
  try {
    const loaded = await loadAgents(root, { home: path.join(root, 'no-home') });
    assert.deepEqual(loaded, { agents: [], rejected: [] });
    assert.equal(findAgent(loaded.agents, 'nope'), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the allowlist permits listed tools (including aliases) and denies others', () => {
  const agent = { name: 'reviewer', tools: ['read_file', 'grep', 'bash'] };
  assert.equal(toolAllowed(agent, 'read_file'), true);
  assert.equal(toolAllowed(agent, 'Read'), true);
  assert.equal(toolAllowed(agent, 'grep'), true);
  assert.equal(toolAllowed(agent, 'write_file'), false);
  assert.equal(toolAllowed(agent, 'Bash'), true);

  const all = { name: 'general', tools: null };
  assert.equal(toolAllowed(all, 'write_file'), true);
  assert.equal(toolAllowed(all, 'anything_custom'), true);
  assert.equal(toolAllowed(all, 'task'), false, 'nesting is always denied');
  assert.equal(toolAllowed(agent, ''), false);
});

test('task is denied even when it is explicitly in the allowlist', () => {
  const agent = { name: 'nest', tools: ['task', 'read_file'] };
  assert.equal(toolAllowed(agent, 'task'), false);
  assert.match(deniedToolMessage(agent, 'task'), /cannot start other subagents/);
});

test('deniedToolMessage names the agent and its allowlist', () => {
  const agent = { name: 'reviewer', tools: ['read_file', 'grep'] };
  const msg = deniedToolMessage(agent, 'bash');
  assert.match(msg, /subagent "reviewer"/);
  assert.match(msg, /read_file, grep/);
  assert.match(msg, /not available/);

  const unlimited = { name: 'scout', tools: null };
  assert.match(deniedToolMessage(unlimited, 'task'), /all tools except task|cannot start other subagents/);
});

test('the task description enumerates every agent, compactly', () => {
  const agents = [
    { name: 'reviewer', description: 'Reviews a diff' },
    { name: 'scout', description: 'Searches the repo' },
  ];
  const text = agentTaskDescription(agents);
  assert.match(text, /reviewer — Reviews a diff/);
  assert.match(text, /scout — Searches the repo/);
  assert.match(text, /Omit agent/);

  assert.match(agentTaskDescription([]), /No named subagents/);

  const many = Array.from({ length: 60 }, (_, i) => ({ name: `a${i}`, description: 'x'.repeat(100) }));
  const capped = agentTaskDescription(many);
  assert.ok(capped.length <= 1500, `description was ${capped.length} chars`);
  assert.match(capped, /more \(see \/agents\)/);
});

// Live 2026-12-10: an LRU run asked task for agent "termux-code", got an
// error, and stalled with zero edits. With no named agents defined at
// all, an unknown name falls back to a general sub-agent instead of
// erroring; with real agents defined, the error still lists them.
test('resolveSpawnAgent falls back to general when no agents exist', () => {
  const agents = [{ name: 'reviewer', description: 'Reviews a diff' }];
  assert.deepEqual(resolveSpawnAgent([], null), { def: null });
  assert.deepEqual(resolveSpawnAgent(agents, 'reviewer'), { def: agents[0] });
  assert.deepEqual(resolveSpawnAgent([], 'termux-code'), { def: null, fellBack: true });
  const wrong = resolveSpawnAgent(agents, 'termux-code');
  assert.match(wrong.error, /No agent named "termux-code"/);
  assert.match(wrong.error, /Available: reviewer/);
});

test('the sub-agent prompt carries its body and the no-questions contract', () => {
  const prompt = agentSystemPrompt({
    name: 'reviewer',
    body: 'Check every changed line.',
    tools: ['read_file'],
  });
  assert.match(prompt, /Check every changed line/);
  assert.match(prompt, /Do exactly this one job/);
  assert.match(prompt, /Do not ask the user questions/);
  assert.match(prompt, /only the tools in your allowlist/);
  assert.match(prompt, /"reviewer" sub-agent/);
});

test('a file over the size cap is reported, not read into the prompt', async () => {
  const root = await tmp();
  try {
    await writeAgent(root, 'huge.md', '---\nname: huge\n---\n' + 'x'.repeat(130 * 1024));
    const { agents, rejected } = await loadAgents(root, { home: path.join(root, 'home') });
    assert.equal(agents.length, 0);
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].reason, /too large/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
