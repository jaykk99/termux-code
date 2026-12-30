/**
 * MCP through the turn loop: the real schema gates namespaced calls, project
 * hooks and sub-agent allowlists apply to them, and read_resource reaches the
 * owning server. No child process is needed; the server object is a stub.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { turn } from '../bin/termux-code.mjs';

const SERVER = {
  name: 'stub',
  ready: true,
  disabled: false,
  error: null,
  tools: [{
    name: 'echo',
    description: 'Echo text back.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  }],
  resources: [{ uri: 'stub://note', name: 'note' }],
  prompts: [],
  call: async (_tool, args) => 'echo:' + args.text,
  readResource: async (uri) => `body of ${uri}`,
};

function reply(id, name, args) {
  return {
    text: '',
    toolCalls: [{ id, name, args }],
    assistantMessage: {
      role: 'assistant', content: null,
      tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    },
  };
}
const done = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });

async function run({ replies, agent = {}, root }) {
  const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'use the stub server' }];
  let i = 0;
  const log = console.log;
  console.log = () => {};
  try {
    await turn({ id: 'm', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
      async () => replies[i++] ?? done('done'), {}, {
        verify: { enabled: false }, mcpServers: [SERVER],
        mcpRunner: async (servers, name, args) => servers[0].call(name, args),
        ...agent,
      });
  } finally {
    console.log = log;
  }
  return messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
}

test('the namespaced MCP tool schema is enforced before the server is called', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-mcp-turn-'));
  try {
    const tools = await run({
      root,
      replies: [
        reply('a', 'mcp__stub__echo', { text: { nested: true } }),
        reply('b', 'mcp__stub__echo', { text: 'hi' }),
        done('ok'),
      ],
    });
    assert.match(tools[0], /text must be a string/);
    assert.match(tools[0], /Nothing ran/);
    assert.equal(tools[1], 'echo:hi');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a PreToolUse hook blocks an MCP call the same way it blocks a built-in', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-mcp-turn-'));
  try {
    let called = 0;
    const tools = await run({
      root,
      agent: {
        hooks: { PreToolUse: [{ matcher: 'mcp__stub__echo', command: 'printf blocked-by-policy >&2; exit 2' }] },
        mcpRunner: async () => { called += 1; return 'SHOULD NOT RUN'; },
      },
      replies: [reply('a', 'mcp__stub__echo', { text: 'hi' }), done('blocked')],
    });
    assert.equal(called, 0);
    assert.match(tools[0], /Blocked by a project hook: blocked-by-policy/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a sub-agent allowlist excludes MCP tools it was not granted', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-mcp-turn-'));
  try {
    let called = 0;
    const tools = await run({
      root,
      agent: {
        agentName: 'scout',
        allowedTools: ['read_file'],
        mcpRunner: async () => { called += 1; return 'SHOULD NOT RUN'; },
      },
      replies: [reply('a', 'mcp__stub__echo', { text: 'hi' }), done('done')],
    });
    assert.equal(called, 0);
    assert.match(tools[0], /not available/i);
    assert.match(tools[0], /read_file/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('read_resource is a normal built-in tool backed by the MCP server', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-mcp-turn-'));
  try {
    const tools = await run({
      root,
      replies: [reply('a', 'read_resource', { server: 'stub', uri: 'stub://note' }), done('read')],
    });
    assert.equal(tools[0], 'body of stub://note');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
