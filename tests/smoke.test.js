import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  normalizeModelId,
  resolveCandidates,
  markCooldown,
  clearCooldown,
  recordLatency,
  resetProviderStats,
  getProviderStats,
  backoffMsFor,
  TARGET_UNCENSORED_MODEL,
} from '../src/providers.js';

// Keep provider state out of the project folder during tests.
process.env.TERMUX_CODE_STATUS_FILE = path.join(os.tmpdir(), 'termux-code-smoke-state.json');
import { executeTool, formatToolsList, isReadOnlyTool } from '../src/tools.js';
import { buildRepoMap, invalidateRepoMap } from '../src/repomap.js';
import { buildSystemPrompt, runAgentTurn, parseFallbackToolCalls } from '../src/agent.js';
import { parseLooseJson } from '../src/jsonutil.js';
import {
  flattenMessagesForPlainChat,
  completeWithFailover,
  poolProviders,
  probePool,
  formatProbeReport,
} from '../src/providers.js';
import {
  createSession,
  saveSession,
  loadLatestSession,
  forkSession,
  recordUsage,
  formatLedger,
  trimMessages,
} from '../src/session.js';
import { formatComposioStatus } from '../src/composio.js';
import { gitStatus } from '../src/git.js';
import { runDoctor } from '../src/doctor.js';

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termux-code-test-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

test('normalizeModelId unifies dot and hyphen deepseek-v4.1-flash-uncensored ids', () => {
  assert.equal(TARGET_UNCENSORED_MODEL, 'olafangensan-glm-4.7-flash-heretic');
  assert.equal(normalizeModelId('deepseek-v4.1-flash-uncensored'), 'deepseek-v4-1-flash-uncensored');
  assert.equal(normalizeModelId(' DeepSeek-V4-1-Flash-Uncensored '), 'deepseek-v4-1-flash-uncensored');
});

test('resolveCandidates returns keyless Venice slots and respects cooldowns', () => {
  resetProviderStats();
  const candidates = resolveCandidates({ freeOnly: true });
  assert.ok(candidates.length > 0, 'Expected at least one keyless Venice slot');
  assert.ok(candidates.every((c) => c.keyless && c.freeTier), 'Every slot is keyless/free');
  assert.ok(candidates.every((c) => c.id.startsWith('venice-')), 'Only Venice routes are exposed');

  const id = candidates[0].id;
  markCooldown(id, 60_000);
  const after = resolveCandidates({ freeOnly: true });
  assert.ok(!after.some((c) => c.id === id), 'Expected cooled-down slot to be skipped');
  clearCooldown(id);
  resetProviderStats();
});

test('tools: write, read range, edit exact, nearest-line hint, list, search', async () => {
  await withTempDir(async (dir) => {
    await executeTool(dir, 'write_file', {
      path: 'src/hello.js',
      content: 'const a = 1;\nconst b = 2;\nconsole.log(a + b);\n',
    });

    const files = await executeTool(dir, 'list_files', {});
    assert.match(files, /src\/hello\.js/);

    const read = await executeTool(dir, 'read_file', {
      path: 'src/hello.js',
      start_line: 2,
      end_line: 3,
    });
    assert.equal(read, '2: const b = 2;\n3: console.log(a + b);');

    const editRes = await executeTool(dir, 'edit_file', {
      path: 'src/hello.js',
      old_text: 'const b = 2;',
      new_text: 'const b = 42;',
    });
    assert.match(editRes, /Edited src\/hello\.js/);

    await assert.rejects(
      () => executeTool(dir, 'edit_file', { path: 'src/hello.js', old_text: 'const b = 999;', new_text: 'x' }),
      /old_text not found/
    );

    const search = await executeTool(dir, 'search_text', { query: 'b = 42' });
    assert.match(search, /src\/hello\.js:2:/);
  });
});

test('tools: blocks path traversal, dangerous shell commands, binary reads, bad JSON', async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(
      () => executeTool(dir, 'read_file', { path: '../outside.txt' }),
      /escapes workspace/
    );

    await assert.rejects(
      () => executeTool(dir, 'run_shell', { command: 'rm -rf /' }),
      /Blocked potentially destructive/
    );

    await assert.rejects(
      () => executeTool(dir, 'read_file', '{not valid json'),
      /Invalid JSON arguments/
    );

    fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
    await assert.rejects(
      () => executeTool(dir, 'read_file', { path: 'bin.dat' }),
      /binary file/
    );

    assert.match(formatToolsList('git'), /git_status/);
  });
});

test('session: save, resume, fork, ledger, trimMessages', async () => {
  await withTempDir(async (dir) => {
    const s = createSession({ rootDir: dir, title: 'main-work', model: 'auto' });
    s.messages.push({ role: 'user', content: 'hi' });
    recordUsage(s, { model: 'test-model', usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }, costUsd: 0 });
    saveSession(dir, s);

    const resumed = loadLatestSession(dir);
    assert.equal(resumed.id, s.id);
    assert.equal(resumed.ledger.totalTokens, 15);
    assert.match(formatLedger(resumed), /Tokens: 15/);

    const forked = forkSession(dir, resumed, 'branch-a');
    assert.notEqual(forked.id, resumed.id);
    assert.equal(forked.title, 'branch-a');
    assert.equal(forked.messages.length, 1);

    const many = Array.from({ length: 20 }, (_, i) => ({ role: 'user', content: `msg-${i}-` + 'x'.repeat(300) }));
    const trimmed = trimMessages(many, 1200);
    assert.ok(trimmed.length < many.length && trimmed.length >= 2);
  });
});

test('trimMessages never starts with an orphaned tool message and keeps newest exchange', () => {
  const big = 'x'.repeat(400);
  const messages = [
    { role: 'user', content: 'first ' + big },
    { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 't1', name: 'read_file', content: 'file-a ' + big },
    { role: 'assistant', content: 'answer one ' + big },
    { role: 'user', content: 'second ' + big },
    { role: 'assistant', content: '', tool_calls: [{ id: 't2', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 't2', name: 'read_file', content: 'file-b ' + big },
  ];
  const trimmed = trimMessages(messages, 700);
  assert.ok(trimmed.length >= 2);
  assert.notEqual(trimmed[0].role, 'tool', 'Trimmed window must not begin with an orphan tool message');
  assert.equal(trimmed[trimmed.length - 1].tool_call_id, 't2', 'Newest exchange stays intact');
});

test('repomap: lists source files with symbols, refreshes after edits, prompt includes map + memory', async () => {
  await withTempDir(async (dir) => {
    invalidateRepoMap();
    fs.writeFileSync(
      path.join(dir, 'lib.js'),
      'export function alpha() {\n  return 1;\n}\nexport class Beta {}\n',
      'utf8'
    );
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Always run tests.', 'utf8');

    const map = buildRepoMap(dir);

    assert.match(map, /lib\.js \(\d+ lines\)/);
    assert.match(map, /fn alpha/);
    assert.match(map, /class Beta/);

    await executeTool(dir, 'edit_file', {
      path: 'lib.js',
      old_text: 'export class Beta {}',
      new_text: 'export class Beta {}\nexport function gamma() {}',
    });
    const fresh = buildRepoMap(dir);
    assert.match(fresh, /fn gamma/);

    const prompt = buildSystemPrompt(dir);
    assert.match(prompt, /Workspace map/);
    assert.match(prompt, /Always run tests\./);
  });
});

test('edit_file: whitespace-tolerant fallback and post-edit node --check notes', async () => {
  await withTempDir(async (dir) => {
    fs.writeFileSync(path.join(dir, 'a.js'), 'const x = 1;   \r\nconst y = 2;\r\n', 'utf8');

    const ok = await executeTool(dir, 'edit_file', {
      path: 'a.js',
      old_text: 'const x = 1;\nconst y = 2;',
      new_text: 'const x = 10;\nconst y = 20;',
    });
    assert.match(ok, /matched ignoring trailing whitespace/);
    assert.match(ok, /Syntax check \(node --check\): OK/);

    const bad = await executeTool(dir, 'edit_file', {
      path: 'a.js',
      old_text: 'const y = 20;',
      new_text: 'const y = ;',
    });
    assert.match(bad, /Syntax check \(node --check\) FAILED/);
  });
});

test('providers: latency-aware ordering and stats across Venice slots', () => {
  process.env.VENICE_WORKER_URLS = 'https://slow.example.dev,https://fast.example.dev';
  try {
    resetProviderStats();
    const before = resolveCandidates({}).map((c) => c.id);
    assert.deepEqual(before, ['venice-w1', 'venice-w2'], 'Default order preserved before samples');

    recordLatency('venice-w1', 900);
    recordLatency('venice-w2', 40);
    const after = resolveCandidates({}).map((c) => c.id);
    assert.deepEqual(after, ['venice-w2', 'venice-w1'], 'Faster slot is preferred');

    const stats = getProviderStats();
    assert.equal(stats.find((s) => s.id === 'venice-w2').latencyMs, 40);
    resetProviderStats();
    assert.equal(getProviderStats().find((s) => s.id === 'venice-w2').latencyMs, null);
  } finally {
    delete process.env.VENICE_WORKER_URLS;
    resetProviderStats();
  }
});

test('agent: runs independent read-only tools in parallel and completes', async () => {
  const realFetch = globalThis.fetch;
  await withTempDir(async (dir) => {
    resetProviderStats();
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'hello-world', 'utf8');
    fs.writeFileSync(path.join(dir, 'world.txt'), 'second-file', 'utf8');

    const replies = [
      {
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'hello.txt' }) } },
              { id: 'c2', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'world.txt' }) } },
            ],
          },
        }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      },
      {
        choices: [{ message: { role: 'assistant', content: 'All done.' } }],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      },
    ];
    let calls = 0;
    globalThis.fetch = async () => new Response(JSON.stringify(replies[calls++]), { status: 200 });

    try {
      const session = createSession({ rootDir: dir, title: 'agent-parallel', model: '' });
      const res = await runAgentTurn({ rootDir: dir, session, userPrompt: 'Read both files.' });
      assert.equal(res.text, 'All done.');
      assert.equal(calls, 2);
      const toolMsgs = session.messages.filter((m) => m.role === 'tool');
      assert.equal(toolMsgs.length, 2);
      assert.match(toolMsgs[0].content, /hello-world/);
      assert.match(toolMsgs[1].content, /second-file/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

test('agent: duplicate read-only calls are cached + steered, 3 repeats hard-stop', async () => {
  const realFetch = globalThis.fetch;
  await withTempDir(async (dir) => {
    resetProviderStats();
    fs.writeFileSync(path.join(dir, 'note.txt'), 'cached-note', 'utf8');
    const dupCall = {
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'd1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'note.txt' }) } },
          ],
        },
      }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };

    // First run: call -> duplicate -> final answer.
    let script = [dupCall, dupCall, { choices: [{ message: { role: 'assistant', content: 'Recovered.' } }], usage: {} }];
    let calls = 0;
    globalThis.fetch = async () => new Response(JSON.stringify(script[calls++]), { status: 200 });
    try {
      const session = createSession({ rootDir: dir, model: '' });
      const res = await runAgentTurn({ rootDir: dir, session, userPrompt: 'Look at note.' });
      assert.equal(res.text, 'Recovered.');
      assert.equal(calls, 3);
      const steered = session.messages.filter((m) => m.role === 'tool' && /reused, not re-executed/.test(m.content));
      assert.equal(steered.length, 1, 'Duplicate call is served from cache with a steering note');
    } finally {
      globalThis.fetch = realFetch;
    }

    // Second run: endless identical calls stop after the 3rd repeat.
    script = [dupCall, dupCall, dupCall, dupCall, dupCall];
    calls = 0;
    globalThis.fetch = async () => new Response(JSON.stringify(script[Math.min(calls++, script.length - 1)]), { status: 200 });
    try {
      resetProviderStats();
      const session = createSession({ rootDir: dir, model: '' });
      const res = await runAgentTurn({ rootDir: dir, session, userPrompt: 'Loop test.' });
      assert.equal(res.provider, 'loop-guard');
      assert.equal(calls, 4, 'Stops on repeat #3 without another model round-trip');
    } finally {
      globalThis.fetch = realFetch;
      resetProviderStats();
    }
  });
});

test('isReadOnlyTool classifies parallel-safe vs mutating tools', () => {
  assert.equal(isReadOnlyTool('read_file'), true);
  assert.equal(isReadOnlyTool('search_text'), true);
  assert.equal(isReadOnlyTool('git_status'), true);
  assert.equal(isReadOnlyTool('edit_file'), false);
  assert.equal(isReadOnlyTool('run_shell'), false);
  assert.equal(isReadOnlyTool('composio_merge_pr'), false);
});

test('parseLooseJson handles trailing commas and surrounding prose', () => {
  assert.deepEqual(parseLooseJson('{"a":1,}'), { a: 1 });
  const wrapped = parseLooseJson('Sure! ```json\n{"tool":"read_file","arguments":{"path":"x.js"}}\n```');
  assert.equal(wrapped?.tool, 'read_file');
  assert.equal(parseLooseJson('not json at all'), undefined);
});

test('parseFallbackToolCalls accepts fences, arrays, bare JSON, and argument variants', () => {
  const fenced = 'I will read it:\n```json\n{"tool":"read_file","arguments":{"path":"a.js"}}\n```\nOne moment.';
  assert.equal(parseFallbackToolCalls(fenced)[0].function.name, 'read_file');

  const twoInFence = '```json\n[{"tool":"read_file","args":{"path":"a.js"}},{"name":"list_files","arguments":{}}]\n```';
  const calls2 = parseFallbackToolCalls(twoInFence);
  assert.equal(calls2.length, 2);
  assert.equal(calls2[1].function.name, 'list_files');

  const twoFences =
    '```json\n{"tool":"read_file","arguments":{"path":"a.js"}}\n```\n```json\n{"tool":"read_file","arguments":{"path":"b.js"}}\n```';
  assert.equal(parseFallbackToolCalls(twoFences).length, 2);

  const bare = '{"name":"git_status","arguments":{}}';
  assert.equal(parseFallbackToolCalls(bare)[0].function.name, 'git_status');

  const fnShape = '{"tool_call":{"function":{"name":"search_text","arguments":{"query":"foo",}}}}';
  const call = parseFallbackToolCalls(fnShape)[0];
  assert.equal(call.function.name, 'search_text');
  assert.deepEqual(JSON.parse(call.function.arguments), { query: 'foo' });

  assert.deepEqual(parseFallbackToolCalls('Just a normal answer, no tools.'), []);
});

test('flattenMessagesForPlainChat converts tool calls/results into plain roles', () => {
  const flat = flattenMessagesForPlainChat([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: '', tool_calls: [{ id: '1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] },
    { role: 'tool', tool_call_id: '1', name: 'read_file', content: '1: const a = 1;' },
  ]);
  assert.equal(flat.length, 3);
  assert.match(flat[1].content, /Calling tools: read_file/);
  assert.equal(flat[2].role, 'user');
  assert.match(flat[2].content, /Tool result: read_file/);
});

test('tools: delete_file, move_file, regex search, and loose JSON args', async () => {
  await withTempDir(async (dir) => {
    await executeTool(dir, 'write_file', '{ "path": "src/one.js", "content": "const one = 1;", }');
    const moved = await executeTool(dir, 'move_file', { from: 'src/one.js', to: 'src/two.js' });
    assert.match(moved, /Moved src\/one\.js -> src\/two\.js/);
    await assert.rejects(() => executeTool(dir, 'move_file', { from: 'src/missing.js', to: 'src/x.js' }), /File not found/);

    const hit = await executeTool(dir, 'search_text', { query: 'const\\s+one\\s*=\\s*\\d+', regex: true });
    assert.match(hit, /src\/two\.js:1:/);

    await assert.rejects(() => executeTool(dir, 'delete_file', { path: 'src' }), /directory/);
    const deleted = await executeTool(dir, 'delete_file', { path: 'src/two.js' });
    assert.match(deleted, /Deleted src\/two\.js/);
    await assert.rejects(() => executeTool(dir, 'delete_file', { path: 'src/two.js' }), /File not found/);
  });
});

test('providers: silently retries as plain chat when a gateway rejects tools', async () => {
  const realFetch = globalThis.fetch;
  const bodies = [];
  resetProviderStats();
  globalThis.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    if (body.tools) {
      return new Response(JSON.stringify({ error: 'tools are not supported by this model' }), { status: 400 });
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'plain-ok' } }], usage: {} }),
      { status: 200 }
    );
  };
  try {
    const res = await completeWithFailover({
      requestedModel: '',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 't1', name: 'read_file', content: 'data' },
      ],
      tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }],
      freeOnly: true,
    });
    assert.equal(res.message.content, 'plain-ok');
    assert.equal(bodies.length, 2);
    assert.ok(bodies[0].tools, 'First attempt uses native tools');
    assert.equal(bodies[1].tools, undefined, 'Retry drops the tools field');
    assert.ok(bodies[1].messages.every((m) => m.role !== 'tool'), 'Retry flattens tool messages');
  } finally {
    globalThis.fetch = realFetch;
    resetProviderStats();
  }
});

test('agent: plain-text JSON tool calls work end-to-end, verification note fires after edits', async () => {
  const realFetch = globalThis.fetch;
  await withTempDir(async (dir) => {
    resetProviderStats();
    fs.writeFileSync(path.join(dir, 'app.js'), 'const value = 1;\n', 'utf8');

    const replies = [
      // Model without native tool support responds with fenced JSON.
      { choices: [{ message: { role: 'assistant', content: '```json\n{"tool":"edit_file","arguments":{"path":"app.js","old_text":"const value = 1;","new_text":"const value = 2;"}}\n```' } }], usage: {} },
      { choices: [{ message: { role: 'assistant', content: 'Updated app.js.' } }], usage: {} },
    ];
    let calls = 0;
    globalThis.fetch = async () => new Response(JSON.stringify(replies[calls++]), { status: 200 });
    try {
      const session = createSession({ rootDir: dir, model: '' });
      const res = await runAgentTurn({ rootDir: dir, session, userPrompt: 'Change value to 2.' });
      assert.match(res.text, /Updated app\.js\./);
      assert.match(res.text, /No test\/shell command ran after the last edit/);
      assert.equal(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'), 'const value = 2;\n');
      assert.equal(calls, 2);
    } finally {
      globalThis.fetch = realFetch;
      resetProviderStats();
    }
  });
});

test('agent: provider failures return a friendly error instead of throwing', async () => {
  const realFetch = globalThis.fetch;
  await withTempDir(async (dir) => {
    resetProviderStats();
    globalThis.fetch = async () => new Response('{"error":"down"}', { status: 400 });
    try {
      const session = createSession({ rootDir: dir, model: '' });
      const res = await runAgentTurn({ rootDir: dir, session, userPrompt: 'hello' });
      assert.equal(res.provider, 'error');
      assert.match(res.text, /Could not reach any model provider/);
      assert.equal(session.messages[session.messages.length - 1].role, 'assistant');
    } finally {
      globalThis.fetch = realFetch;
      resetProviderStats();
    }
  });
});

test('Venice pool: one direct slot when no workers are configured, no keys needed', () => {
  delete process.env.VENICE_WORKER_URLS;
  delete process.env.VENICE_BASE_URL;
  resetProviderStats();
  const slots = poolProviders();
  assert.equal(slots.length, 1);
  assert.equal(slots[0].id, 'venice-guest');
  assert.equal(slots[0].keyless, true);
  assert.match(slots[0].baseUrl, /api\.venice\.ai/);
  assert.ok(resolveCandidates({}).some((c) => c.id === 'venice-guest'));
  resetProviderStats();
});

test('Venice pool: rotates past used-up slots when a slot is exhausted', async () => {
  const realFetch = globalThis.fetch;
  process.env.VENICE_WORKER_URLS =
    'https://w1.example.dev,https://w2.example.dev,https://w3.example.dev,https://w4.example.dev,https://w5.example.dev';
  try {
    resetProviderStats();
    const slots = poolProviders();
    assert.equal(slots.length, 5);
    assert.deepEqual(slots.map((s) => s.id), ['venice-w1', 'venice-w2', 'venice-w3', 'venice-w4', 'venice-w5']);
    assert.ok(slots.every((s) => s.keyless), 'Guest slots never ask the client for a key');

    // Slot #1 and #2 are "used up" (429); slot #3 answers.
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('w1.') || u.includes('w2.')) {
        return new Response(JSON.stringify({ error: 'guest quota exhausted' }), { status: 429 });
      }
      if (u.includes('w3.')) {
        return new Response(
          JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'from-worker-3' } }], usage: {} }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ error: 'nope' }), { status: 503 });
    };

    const res = await completeWithFailover({
      requestedModel: TARGET_UNCENSORED_MODEL,
      messages: [{ role: 'user', content: 'hi' }],
      freeOnly: false,
    });
    assert.equal(res.providerId, 'venice-w3');
    assert.equal(res.message.content, 'from-worker-3');

    // Exhausted slots are parked for the long quota window, not just 60s.
    const stats = getProviderStats();
    const quotaCooldown = Number(process.env.TERMUX_CODE_QUOTA_COOLDOWN_MS) || 6 * 60 * 60 * 1000;
    const w1 = stats.find((s) => s.id === 'venice-w1');
    assert.ok(w1.cooldownMs > quotaCooldown * 0.9, 'Used-up slot parks for the full quota window');

    // Next turn skips the parked slots entirely.
    const next = resolveCandidates({ requestedModel: TARGET_UNCENSORED_MODEL }).map((c) => c.id);
    assert.ok(!next.includes('venice-w1') && !next.includes('venice-w2'));
    assert.ok(next.includes('venice-w3'));
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.VENICE_WORKER_URLS;
    resetProviderStats();
  }
});

test('Venice pool: accepts more than eight slots, caps at twelve, all keyless', () => {
  const urls = Array.from({ length: 16 }, (_, i) => `https://w${i + 1}.example.dev`).join(',');
  process.env.VENICE_WORKER_URLS = urls;
  try {
    resetProviderStats();
    const slots = poolProviders();
    assert.equal(slots.length, 12, 'Pool caps at twelve slots');
    assert.ok(slots.length > 8, 'More than eight slots are available');
    assert.equal(new Set(slots.map((s) => s.id)).size, 12, 'Every slot has its own id');
    assert.equal(slots[0].id, 'venice-w1');
    assert.equal(slots[11].id, 'venice-w12');
    assert.ok(slots.every((s) => s.keyless && s.baseUrl.startsWith('https://')), 'No API key required for any slot');
    assert.ok(resolveCandidates({}).length > 8, 'More than eight usable candidates');
  } finally {
    delete process.env.VENICE_WORKER_URLS;
    resetProviderStats();
  }
});

test('Venice pool: quota cooldown and failure stats survive a restart', () => {
  const stateFile = process.env.TERMUX_CODE_STATUS_FILE;
  process.env.VENICE_WORKER_URLS = 'https://w1.example.dev,https://w2.example.dev';
  try {
    resetProviderStats();
    markCooldown('venice-w1', 60 * 60 * 1000);

    // Simulate a fresh process: keep the state file, drop memory only.
    resetProviderStats({ clearDisk: false });
    const remaining = resolveCandidates({}).map((c) => c.id);
    assert.deepEqual(remaining, ['venice-w2'], 'Parked slot stays parked after restart');

    const stats = getProviderStats();
    assert.ok(stats.find((s) => s.id === 'venice-w1').cooldownMs > 0, 'Cooldown loaded from disk');
  } finally {
    delete process.env.VENICE_WORKER_URLS;
    resetProviderStats();
    if (stateFile === undefined) delete process.env.TERMUX_CODE_STATUS_FILE;
  }
});

test('Venice pool: exponential backoff circuit breaker grows and caps', () => {
  assert.equal(backoffMsFor(1), 25_000);
  assert.equal(backoffMsFor(2), 50_000);
  assert.equal(backoffMsFor(3), 100_000);
  assert.equal(backoffMsFor(10), 400_000);
  assert.ok(backoffMsFor(99) <= 10 * 60 * 1000, 'Backoff is capped at ten minutes');
});

test('Venice pool: transient 500 gets one retry, then succeeds without parking the slot', async () => {
  const realFetch = globalThis.fetch;
  process.env.VENICE_WORKER_URLS = 'https://flaky.example.dev';
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    if (attempts === 1) return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
    return new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'recovered' } }], usage: {} }),
      { status: 200 }
    );
  };
  try {
    resetProviderStats();
    const res = await completeWithFailover({
      requestedModel: TARGET_UNCENSORED_MODEL,
      messages: [{ role: 'user', content: 'hi' }],
      freeOnly: true,
    });
    assert.equal(res.message.content, 'recovered');
    assert.equal(attempts, 2, 'One transient retry on the same slot');
    assert.equal(getProviderStats().find((s) => s.id === 'venice-w1').failures, 0, 'Success resets failures');
    assert.equal(getProviderStats().find((s) => s.id === 'venice-w1').cooldownMs, 0, 'Healthy slot not parked');
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.VENICE_WORKER_URLS;
    resetProviderStats();
  }
});

test('Venice pool: when every slot is parked, failover throws a clear message', async () => {
  process.env.VENICE_WORKER_URLS = 'https://w1.example.dev';
  try {
    resetProviderStats();
    markCooldown('venice-w1', 60_000);
    await assert.rejects(
      () => completeWithFailover({ requestedModel: '', messages: [{ role: 'user', content: 'hi' }] }),
      /No Venice guest slot available/
    );
  } finally {
    delete process.env.VENICE_WORKER_URLS;
    resetProviderStats();
  }
});

test('Venice pool: /usage probe reports ok/exhausted slots and parks exhausted ones', async () => {
  const realFetch = globalThis.fetch;
  process.env.VENICE_WORKER_URLS = 'https://w1.example.dev,https://w2.example.dev';
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('w2.')) return new Response(JSON.stringify({ error: 'out of quota' }), { status: 429 });
    return new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'p' } }], usage: {} }),
      { status: 200 }
    );
  };
  try {
    resetProviderStats();
    const results = await probePool();
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    assert.equal(results.length, 2);
    assert.equal(byId['venice-w1'].status, 'ok');
    assert.equal(byId['venice-w2'].status, 'exhausted');

    const stats = getProviderStats();
    assert.equal(stats.find((s) => s.id === 'venice-w1').cooldownMs, 0);
    assert.ok(stats.find((s) => s.id === 'venice-w2').cooldownMs > 0, 'Exhausted slot parked after probe');

    const report = formatProbeReport(results);
    assert.match(report, /\[OK\].*Venice Worker #1/);
    assert.match(report, /\[EXHAUSTED\].*Venice Worker #2/);
    assert.match(report, /Available now: 1\/2 slot\(s\)/);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.VENICE_WORKER_URLS;
    resetProviderStats();
  }
});

test('composio, git, and doctor gracefully report unconfigured state', async () => {
  await withTempDir(async (dir) => {
    const saved = process.env.COMPOSIO_API_KEY;
    delete process.env.COMPOSIO_API_KEY;
    try {
      assert.match(formatComposioStatus(), /NOT CONFIGURED/);
      assert.match(gitStatus(dir), /Not a git repository/);
      const doc = runDoctor(dir);
      assert.match(doc, /Termux-code Doctor/);
      assert.match(doc, /Composio configured: NO/);
    } finally {
      if (saved !== undefined) process.env.COMPOSIO_API_KEY = saved;
    }
  });
});
