/**
 * D8 MCP v2: deferred tool index, local search_tools, MCP prompts as slash
 * commands, bounded wait for slow-connecting servers, and per-project
 * enable/disable persistence. Pure local stubs; no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  applyMcpToolIndex, collectMcpPromptCommands, formatMcpToolIndex, mcpToolIndexLines,
  resolveMcpPromptCommand, runMcpTool, searchMcpTools, formatMcpToolSearch,
} from '../lib/mcp.mjs';
import {
  applyMcpProjectState, readMcpProjectState, setMcpServerEnabled,
} from '../lib/mcp-manager.mjs';
import { runTool } from '../lib/tools.mjs';
import { turn } from '../bin/termux-code.mjs';

function schema(props = {}) {
  return { type: 'object', properties: props, required: Object.keys(props).slice(0, 1) };
}

function makeServer(name, tools, extra = {}) {
  return {
    name,
    ready: true,
    disabled: false,
    error: null,
    tools,
    resources: [],
    prompts: [],
    call: async (tool, args) => `${name}:${tool}:${JSON.stringify(args)}`,
    getPrompt: async (prompt, args) => `user: ${prompt} ${JSON.stringify(args)}`,
    ...extra,
  };
}

const MAIL = makeServer('mail', [
  { name: 'send_email', description: 'Send an email to a recipient. Uses the configured SMTP server.', inputSchema: schema({ to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } }) },
  { name: 'list_inbox', description: 'List recent inbox messages.', inputSchema: schema({ limit: { type: 'number' } }) },
  { name: 'search_inbox', description: 'Search mail messages by sender or subject.', inputSchema: schema({ query: { type: 'string' } }) },
  { name: 'move_message', description: 'Move a message to another folder.', inputSchema: schema({ id: { type: 'string' }, folder: { type: 'string' } }) },
  { name: 'delete_message', description: 'Delete a message by id.', inputSchema: schema({ id: { type: 'string' } }) },
  { name: 'draft_reply', description: 'Create a reply draft without sending it.', inputSchema: schema({ id: { type: 'string' }, body: { type: 'string' } }) },
  { name: 'list_folders', description: 'List mail folders.', inputSchema: schema({}) },
]);

const CALENDAR = makeServer('calendar', [
  { name: 'list_events', description: 'List calendar events in a date range.', inputSchema: schema({ from: { type: 'string' }, to: { type: 'string' } }) },
  { name: 'create_event', description: 'Create a calendar event with attendees.', inputSchema: schema({ title: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' } }) },
  { name: 'update_event', description: 'Update an existing calendar event.', inputSchema: schema({ id: { type: 'string' }, title: { type: 'string' } }) },
  { name: 'delete_event', description: 'Delete a calendar event.', inputSchema: schema({ id: { type: 'string' } }) },
  { name: 'find_free_slot', description: 'Find a free meeting slot for several people.', inputSchema: schema({ people: { type: 'array' }, duration: { type: 'number' } }) },
  { name: 'list_calendars', description: 'List available calendars.', inputSchema: schema({}) },
  { name: 'respond_invite', description: 'Accept or decline a meeting invite.', inputSchema: schema({ id: { type: 'string' }, response: { type: 'string' } }) },
]);

const ISSUES = makeServer('issues', [
  { name: 'search_issues', description: 'Search issue tracker entries by keyword.', inputSchema: schema({ query: { type: 'string' } }) },
  { name: 'create_issue', description: 'Create a new issue with title and labels.', inputSchema: schema({ title: { type: 'string' }, labels: { type: 'array' } }) },
  { name: 'update_issue', description: 'Update issue fields such as assignee or status.', inputSchema: schema({ id: { type: 'string' }, status: { type: 'string' } }) },
  { name: 'list_issues', description: 'List issues in a repository or project.', inputSchema: schema({ project: { type: 'string' } }) },
  { name: 'add_comment', description: 'Add a comment to an issue.', inputSchema: schema({ id: { type: 'string' }, body: { type: 'string' } }) },
  { name: 'close_issue', description: 'Close an issue as completed.', inputSchema: schema({ id: { type: 'string' } }) },
], {
  prompts: [
    {
      name: 'review',
      description: 'Review a pull request with a repo and PR number.',
      arguments: [{ name: 'repo', required: true }, { name: 'pr', required: true }],
    },
    { name: 'help', description: 'Prompt whose name clashes with built-in /help.' },
  ],
  getPrompt: async (prompt, args) => {
    if (prompt === 'review') return `user: Review pull request {{repo}} #{{pr}}`;
    return 'user: help prompt';
  },
});

const SERVERS = [MAIL, CALENDAR, ISSUES];

test('20 fake MCP tools across 3 servers keep the prompt index short and full schemas deferred', async () => {
  assert.equal(MAIL.tools.length + CALENDAR.tools.length + ISSUES.tools.length, 20);
  const index = applyMcpToolIndex('BASE PROMPT', SERVERS);
  assert.match(index, /^BASE PROMPT\n\n## MCP tools \(deferred\)/);
  assert.match(index, /Tool index \(3 servers, 20 tools\):/);
  assert.equal(mcpToolIndexLines(SERVERS).length, 20);
  // Short: one compact line per tool, no full JSON schemas in the prompt.
  for (const tool of [...MAIL.tools, ...CALENDAR.tools, ...ISSUES.tools]) {
    assert.ok(index.includes(` · ${tool.name} — `), `missing index line for ${tool.name}`);
  }
  assert.ok(!index.includes('"properties"'), 'full JSON schema leaked into prompt index');
  assert.ok(!index.includes('"type":"object"'), 'full JSON schema leaked into prompt index');
  assert.ok(!index.includes('schema:'), 'search schema line leaked into prompt index');
  assert.ok(index.split('\n').length <= 26, `index too long: ${index.split('\n').length} lines`);
  assert.ok(index.length < 5000, `index too long: ${index.length} chars`);

  // Loading is idempotent and does not append the index twice.
  const again = applyMcpToolIndex(index, SERVERS);
  assert.equal(again.match(/## MCP tools \(deferred\)/g).length, 1);

  // search_tools returns the matching schema and marks just that tool loaded.
  const loaded = new Set();
  const out = await runTool('search_tools', { query: 'send email' }, { mcpServers: SERVERS, mcpLoaded: loaded });
  assert.match(out, /mcp__mail__send_email/);
  assert.match(out, /"properties":\{"to":\{"type":"string"\}/);
  assert.ok(loaded.has('mcp__mail__send_email'));
  assert.ok(!loaded.has('mcp__issues__create_issue'));

  // Search matches descriptions, not only names.
  const found = searchMcpTools(SERVERS, 'meeting invite');
  assert.equal(found.matches[0].qualified, 'mcp__calendar__respond_invite');
  assert.match(formatMcpToolSearch(found), /schema:/);

  // Through the real turn loop: the system prompt carries only the index,
  // and the full schema arrives only after search_tools is called.
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-mcpv3-turn-'));
  const seenSystems = [];
  try {
    const mcpLoaded = new Set();
    const messages = [{ role: 'system', content: 'BASE' }, { role: 'user', content: 'find the email tool' }];
    let step = 0;
    const replies = [
      {
        text: '', toolCalls: [{ id: 's1', name: 'search_tools', args: { query: 'send email' } }],
        assistantMessage: {
          role: 'assistant', content: null,
          tool_calls: [{ id: 's1', type: 'function', function: { name: 'search_tools', arguments: JSON.stringify({ query: 'send email' }) } }],
        },
      },
      { text: 'found it', toolCalls: [], assistantMessage: { role: 'assistant', content: 'found it' } },
    ];
    const log = console.log;
    console.log = () => {};
    try {
      await turn({ id: 'm', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
        async () => {
          const sys = String(messages.find((m) => m.role === 'system')?.content ?? '');
          seenSystems.push(sys);
          return replies[step++];
        }, {}, { verify: { enabled: false }, mcpServers: SERVERS, mcpLoaded });
    } finally {
      console.log = log;
    }
    assert.match(seenSystems[0], /Tool index \(3 servers, 20 tools\):/);
    assert.ok(!seenSystems[0].includes('"properties"'), 'turn system prompt must not carry full schemas');
    const toolMessages = messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
    const searchResult = toolMessages.find((m) => /Matched 1 MCP tool/.test(m)) || toolMessages.join('\n');
    assert.match(searchResult, /mcp__mail__send_email/);
    assert.match(searchResult, /schema: .*"to":\{"type":"string"\}/);
    assert.ok(mcpLoaded.has('mcp__mail__send_email'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('MCP prompt expands with arguments and is sent as the user turn', async () => {
  const resolved = await resolveMcpPromptCommand('/issues:review repo=acme/app pr=42', SERVERS, { builtinNames: ['help', 'model'] });
  assert.equal(resolved.matched, true);
  assert.equal(resolved.ok, true, resolved.error || resolved.note);
  assert.deepEqual(resolved.args, { repo: 'acme/app', pr: '42' });
  assert.match(resolved.text, /Review pull request acme\/app #42/);
  assert.ok(!resolved.text.includes('{{'));

  // Positional single-argument expansion (spaces kept) for a one-arg prompt.
  const simple = makeServer('docs', [], {
    prompts: [{ name: 'summarize', arguments: [{ name: 'topic' }] }],
    getPrompt: async (prompt, args) => `user: ${prompt} ${args.topic}`,
  });
  const r2 = await resolveMcpPromptCommand('/docs:summarize release notes for widgets', [simple], { builtinNames: [] });
  assert.equal(r2.ok, true, r2.error);
  assert.deepEqual(r2.args, { topic: 'release notes for widgets' });
  assert.match(r2.text, /summarize release notes for widgets/);
});

test('MCP prompt name clashing with a built-in command is rejected and built-in wins', async () => {
  const reg = collectMcpPromptCommands(SERVERS, ['help', 'model']);
  assert.ok(reg.commands.some((c) => c.command === 'issues:review'));
  assert.ok(reg.rejected.some((r) => r.server === 'issues' && r.prompt === 'help'));
  assert.match(reg.rejected[0].note, /built-in command \/help wins/);
  assert.ok(!reg.commands.some((c) => c.prompt === 'help'));

  const clash = await resolveMcpPromptCommand('/issues:help', SERVERS, { builtinNames: ['help'] });
  assert.equal(clash.matched, true);
  assert.equal(clash.clash, true);
  assert.match(clash.note, /Built-in command \/help wins/);
});

test('a tool call waits a bounded time for a slow-connecting server, then succeeds or gives one clear line', async () => {
  const slow = {
    name: 'slow', ready: false, disabled: false, error: null, timeoutMs: 1_500,
    tools: [{ name: 'ping', description: 'Ping.', inputSchema: schema({}) }],
    resources: [], prompts: [],
    call: async () => 'pong',
  };
  slow.connecting = new Promise((resolve) => {
    setTimeout(() => { slow.ready = true; resolve(slow); }, 80);
  });
  const ok = await runMcpTool([slow], 'mcp__slow__ping', {}, async () => true, { waitMs: 1_000 });
  assert.equal(ok, 'pong');

  const stuck = {
    name: 'stuck', ready: false, disabled: false, error: null, timeoutMs: 80,
    tools: [{ name: 'ping', description: 'Ping.', inputSchema: schema({}) }],
    resources: [], prompts: [],
    connecting: new Promise(() => {}),
    call: async () => 'never',
  };
  const failed = await runMcpTool([stuck], 'mcp__stuck__ping', {}, async () => true, { waitMs: 60 });
  assert.match(failed, /^MCP server "stuck" is not connected yet: still connecting after 60ms/);
  assert.equal(failed.split('\n').length, 1);
});

test('a disabled server reports clearly, loads no tools or prompts, and stays disabled per project', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-mcpv3-project-'));
  try {
    const saved = await setMcpServerEnabled(root, 'issues', false);
    assert.equal(saved.servers.issues.enabled, false);
    const relayed = await readMcpProjectState(root);
    assert.equal(relayed.servers.issues.enabled, false);
    const config = applyMcpProjectState({ issues: { command: 'node' }, mail: { command: 'node' } }, relayed);
    assert.equal(config.issues.disabled, true);
    assert.notEqual(config.mail.disabled, true);

    const disabled = { ...ISSUES, ready: false, disabled: true, error: 'disabled' };
    assert.equal(formatMcpToolIndex([disabled]), '');
    assert.equal(mcpToolIndexLines([disabled]).length, 0);
    assert.equal(searchMcpTools([disabled], 'search issues').matches.length, 0);
    const cmds = collectMcpPromptCommands([disabled], ['help']);
    assert.equal(cmds.commands.length, 0);
    assert.equal(cmds.rejected.length, 0);

    const toolResult = await runMcpTool([disabled], 'mcp__issues__search_issues', {}, async () => true);
    assert.match(toolResult, /MCP server "issues" is disabled/);
    const promptResult = await resolveMcpPromptCommand('/issues:review repo=x pr=1', [disabled], { builtinNames: ['help'] });
    assert.equal(promptResult.matched, true);
    assert.equal(promptResult.ok, false);
    assert.match(promptResult.error, /disabled for this project/);
    assert.match(promptResult.error, /\/mcp enable issues/);

    // The search tool also sees nothing from a disabled server.
    const searched = await runTool('search_tools', { query: 'issues' }, { mcpServers: [disabled], mcpLoaded: new Set() });
    assert.match(searched, /No MCP tool matched/);

    // Re-enabling clears the override.
    const on = await setMcpServerEnabled(root, 'issues', true);
    assert.equal(on.servers.issues.enabled, true);
    const back = applyMcpProjectState({ issues: { command: 'node' } }, on);
    assert.notEqual(back.issues.disabled, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
