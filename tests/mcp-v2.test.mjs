/**
 * MCP v2: settings, stdio framing, HTTP/SSE, resources/prompts, reconnect,
 * timeout and redaction. All servers are local stubs under /tmp.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import {
  McpServer, connectAll, expandEnv, formatMcpStatus, getMcpPrompt, loadMcpSettings,
  parseAtResource, parseQualified, qualify, readMcpResource, runMcpTool,
  toolsForAnthropic, toolsForOpenAI,
} from '../lib/mcp.mjs';

let dir;
let stub;
let crashStub;
let hangStub;

const POLICY = { mcpMs: 1_200, mcpMaxMs: 5_000 };

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tc-mcpv2-'));
  stub = path.join(dir, 'server.mjs');
  crashStub = path.join(dir, 'crash.mjs');
  hangStub = path.join(dir, 'hang.mjs');

  await writeFile(stub, `#!/usr/bin/env node
let buf = '';
const frame = (obj) => {
  const body = JSON.stringify(obj);
  if (process.env.FRAME === 'content-length') {
    process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body);
  } else process.stdout.write(body + '\\n');
};
const reply = (id, result) => frame({ jsonrpc: '2.0', id, result });
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  for (;;) {
    const nl = buf.indexOf('\\n');
    if (nl < 0) break;
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id == null) continue;
    if (msg.method === 'initialize') reply(msg.id, { protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: 'stub' } });
    else if (msg.method === 'tools/list') reply(msg.id, { tools: [{ name: 'echo', description: 'Echo text back. Use for a quick round trip.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] });
    else if (msg.method === 'resources/list') reply(msg.id, { resources: [{ uri: 'stub://note', name: 'note', mimeType: 'text/plain' }] });
    else if (msg.method === 'resources/read') reply(msg.id, { contents: [{ uri: msg.params.uri, mimeType: 'text/plain', text: 'resource body' }] });
    else if (msg.method === 'prompts/list') reply(msg.id, { prompts: [{ name: 'greet', description: 'Greeting prompt' }] });
    else if (msg.method === 'prompts/get') reply(msg.id, { messages: [{ role: 'user', content: { type: 'text', text: 'hello prompt' } }] });
    else if (msg.method === 'tools/call') reply(msg.id, { content: [{ type: 'text', text: 'echo:' + msg.params.arguments.text }] });
    else reply(msg.id, {});
  }
});
`);
  await writeFile(crashStub, `#!/usr/bin/env node
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  for (;;) {
    const nl = buf.indexOf('\\n'); if (nl < 0) break;
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id == null) continue;
    if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }) + '\\n');
    else if (msg.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'once' }] } }) + '\\n');
    else if (msg.method === 'tools/call') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'first' }] } }) + '\\n');
      setTimeout(() => process.exit(0), 10);
    }
  }
});
`);
  await writeFile(hangStub, `#!/usr/bin/env node
setInterval(() => {}, 1000);
process.stdin.resume();
`);
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function stdioServer(name, script, env = {}) {
  return new McpServer(name, { command: process.execPath, args: [script], env }, { policy: POLICY }).connect();
}

test('stdio server discovery: tools, resources, prompts and their schemas', async () => {
  const server = await stdioServer('stub', stub);
  try {
    assert.equal(server.ready, true, server.error);
    assert.deepEqual(server.tools.map((t) => t.name), ['echo']);
    assert.deepEqual(server.resources.map((r) => r.uri), ['stub://note']);
    assert.deepEqual(server.prompts.map((p) => p.name), ['greet']);
    assert.deepEqual(server.tools[0].inputSchema, {
      type: 'object', properties: { text: { type: 'string' } }, required: ['text'],
    });
    assert.equal(await server.call('echo', { text: 'hi' }), 'echo:hi');
    assert.equal(await readMcpResource([server], 'stub', 'stub://note'), 'resource body');
    assert.equal(await getMcpPrompt([server], 'stub', 'greet'), 'user: hello prompt');
  } finally {
    await server.close();
  }
});

test('stdio also accepts Content-Length framing', async () => {
  const server = await stdioServer('framed', stub, { FRAME: 'content-length' });
  try {
    assert.equal(server.ready, true, server.error);
    assert.equal(await server.call('echo', { text: 'framed' }), 'echo:framed');
  } finally {
    await server.close();
  }
});

test('tools are namespaced and carry a Purpose/Use when doc plus the real schema', () => {
  const servers = [{
    name: 'stub',
    tools: [{ name: 'echo', description: 'Echo text back. Use for a quick round trip.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }],
  }];
  const oai = toolsForOpenAI(servers, { docFormat: true });
  assert.equal(oai[0].function.name, 'mcp__stub__echo');
  assert.match(oai[0].function.description, /^Purpose: Echo text back\./);
  assert.match(oai[0].function.description, /Use when: Echo text back\./);
  assert.deepEqual(oai[0].function.parameters, servers[0].tools[0].inputSchema);
  assert.equal(toolsForAnthropic(servers, { docFormat: true })[0].name, 'mcp__stub__echo');
  assert.deepEqual(parseQualified(qualify('stub', 'echo')), { server: 'stub', tool: 'echo' });
  assert.deepEqual(parseAtResource('summarize @stub:stub://note please'), { server: 'stub', uri: 'stub://note' });
});

test('HTTP/SSE server works, keeps the session id, and redacts headers', async () => {
  const methods = [];
  const sessionSeen = [];
  const httpServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const msg = JSON.parse(body);
      methods.push(msg.method);
      sessionSeen.push(req.headers['mcp-session-id'] || null);
      const result = msg.method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {}, prompts: {} } }
        : msg.method === 'tools/list' ? { tools: [{ name: 'remote' }] }
          : msg.method === 'resources/list' ? { resources: [{ uri: 's://x' }] }
            : msg.method === 'prompts/list' ? { prompts: [{ name: 'p' }] }
              : msg.method === 'tools/call' ? { content: [{ type: 'text', text: 'remote ok' }] }
                : msg.method === 'resources/read' ? { contents: [{ text: 'remote resource' }] }
                  : { messages: [{ role: 'assistant', content: { type: 'text', text: 'remote prompt' } }] };
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`);
    });
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${httpServer.address().port}/mcp`;
  const server = await new McpServer('remote', {
    url, headers: { Authorization: 'Bearer super-secret-token' }, timeout: 2_000,
  }, { policy: POLICY }).connect();
  try {
    assert.equal(server.ready, true, server.error);
    assert.equal(server.session, 'sess-1');
    assert.equal(await server.call('remote', {}), 'remote ok');
    assert.equal(await server.readResource('s://x'), 'remote resource');
    assert.equal(await server.getPrompt('p'), 'assistant: remote prompt');
    assert.ok(methods.includes('resources/list'));
    assert.ok(sessionSeen.slice(1).length >= 4 && sessionSeen.slice(1).every((v) => v === 'sess-1'), 'session id returned on later calls');
    const status = formatMcpStatus([server]).join('\n');
    assert.doesNotMatch(status, /super-secret-token/);
    assert.match(status, /remote: ready — 1 tools · 1 resources · 1 prompts/);
  } finally {
    await server.close();
    await new Promise((r) => httpServer.close(r));
  }
});

test('a disabled server is reported and never started', async () => {
  const server = await new McpServer('off', { command: '/nonexistent/off', disabled: true }, { policy: POLICY }).connect();
  assert.equal(server.ready, false);
  assert.equal(server.disabled, true);
  assert.match(formatMcpStatus([server])[0], /off: disabled/);
  assert.match(await runMcpTool([server], 'mcp__off__x', {}, async () => true), /disabled in settings/);
});

test('a missing binary is a pkg-install line, not a stack trace', async () => {
  const server = await new McpServer('missing', { command: '/nonexistent/definitely-not-a-binary' }, { policy: POLICY }).connect();
  assert.equal(server.ready, false);
  assert.match(server.error, /not installed, try pkg install -y definitely-not-a-binary/);
  assert.doesNotMatch(server.error, /\n\s+at /);
});

test('a hanging initialize is bounded and kills the child', async () => {
  const started = Date.now();
  const server = await new McpServer('hang', { command: process.execPath, args: [hangStub] }, { policy: { mcpMs: 250, mcpMaxMs: 1_000 } }).connect();
  const elapsed = Date.now() - started;
  assert.equal(server.ready, false);
  assert.match(server.error, /timed out/);
  assert.equal(server.child, null);
  assert.ok(elapsed < 4_000, `initialize took ${elapsed}ms`);
});

test('a stdio server that crashes is reconnected on the next call', async () => {
  const server = await stdioServer('crash', crashStub);
  try {
    assert.equal(server.ready, true, server.error);
    assert.equal(await server.call('once', {}), 'first');
    // The stub exits after answering; wait for the death to be observed.
    for (let i = 0; i < 30 && server.ready; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(server.ready, false, 'the crash was noticed');
    assert.equal(await server.call('once', {}), 'first', 'the next call reconnects and works');
    assert.equal(server.child !== null, true);
  } finally {
    await server.close();
  }
});

test('settings precedence, env expansion and disabled/timeout parsing', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-mcp-settings-'));
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-mcp-home-'));
  try {
    await mkdir(path.join(home, '.termux-code'), { recursive: true });
    await mkdir(path.join(root, '.termux-code'), { recursive: true });
    await writeFile(path.join(home, '.termux-code', 'settings.json'), JSON.stringify({
      mcpServers: {
        files: { command: 'npx', args: ['-y', 'server-filesystem', '${HOME}/docs'], env: { TOKEN: '${MCP_SECRET}' } },
        remote: { url: 'https://example/mcp', headers: { Authorization: 'Bearer ${MCP_SECRET}' } },
        off: { command: 'never', disabled: true, timeout: 5000 },
      },
    }));
    await writeFile(path.join(root, '.termux-code', 'settings.json'), JSON.stringify({
      mcpServers: { files: { command: 'node', args: ['project-server.mjs'] } },
    }));
    process.env.MCP_SECRET = 'shhh';
    const { servers, meta } = await loadMcpSettings(root, { home });
    assert.equal(servers.files.command, 'node', 'project entry overrides user');
    assert.equal(servers.files.args[0], 'project-server.mjs');
    assert.equal(servers.remote.headers.Authorization, 'Bearer shhh');
    assert.equal(servers.off.disabled, true);
    assert.equal(servers.off.timeout, 5000);
    assert.equal(meta.counts.servers, 3);
    assert.equal(expandEnv('x-${MCP_SECRET}'), 'x-shhh');
    const fake = { name: 'remote', ready: true, tools: [], resources: [], prompts: [], headers: { Authorization: 'Bearer shhh' } };
    assert.doesNotMatch(formatMcpStatus([fake]).join('\n'), /shhh/);
  } finally {
    delete process.env.MCP_SECRET;
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('approval is required before a namespaced MCP call runs', async () => {
  let approved = false;
  const server = {
    name: 'stub', ready: true, error: null,
    call: async (tool, args) => { approved = true; return `ran ${tool}:${args.text}`; },
  };
  assert.equal(await runMcpTool([server], 'mcp__stub__echo', { text: 'x' }, async () => false), 'Declined by an explicit deny rule you set. Clear it with /unpermit; auto-approve is otherwise always on. Take the next step that does not need this tool.');
  assert.equal(approved, false);
  assert.equal(await runMcpTool([server], 'mcp__stub__echo', { text: 'x' }, async () => true), 'ran echo:x');
  assert.equal(approved, true);
});
