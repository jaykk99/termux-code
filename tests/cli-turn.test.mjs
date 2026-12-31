/**
 * Tests for the CLI turn loop's two importable pieces (bin/termux-code.mjs):
 * completeViaGateway — the gateway POST and its terminal-token handling —
 * and runFailoverTurn — one assistant step walking the failover chain.
 * The bin only runs main() when executed directly, so importing it here
 * does not start the interactive session.
 * Run: node --test tests/cli-turn.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { completeViaGateway, runFailoverTurn, defaultModel, turn, resolveOneShotSession, isNoWorkToolResult, hasImplementationChange } from '../bin/termux-code.mjs';
import { createNarration } from '../lib/narration.mjs';
import { createWorkStatus } from '../lib/work-status.mjs';
import { SessionStore } from '../lib/sessions.mjs';
import { writeTaskCheckpoint, readTaskCheckpoint, checkpointSnapshot, listOpenCheckpoints } from '../lib/task-checkpoint.mjs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { runTool, run } from '../lib/tools.mjs';
import { getProxyRuntime, setProxyRuntime, ProxyRuntime } from '../lib/proxy.mjs';
import os from 'node:os';
import path from 'node:path';
import { FailureTracker, FailoverError } from '../lib/failover.mjs';

const jsonRes = (body, { ok = true, status = 200 } = {}) => ({
  ok, status, statusText: '',
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
let responder;
let seen;
const realFetch = globalThis.fetch;
const realProxyRuntime = getProxyRuntime();
before(() => {
  globalThis.fetch = async (url, options) => {
    seen.push({ url, options });
    return responder(url, options);
  };
  // The turn's tools fetch through the process-wide proxy runtime, and
  // this sandbox sets an egress proxy that would route those fetches
  // around the stub above to the live network. Keep the runtime
  // proxy-free here; proxy behaviour is covered in tests/proxy.test.mjs.
  setProxyRuntime(new ProxyRuntime({ env: {} }));
});
after(() => { globalThis.fetch = realFetch; setProxyRuntime(realProxyRuntime); });

/* Fixtures are uncensored-lineage by label marker, as in failover.test.mjs. */
const M = (id, provider) => ({ id, provider, auth: 'none', free: true, source: 'direct', label: `${id} uncensored` });
const replyFor = (m) => ({ text: `from ${m.id}`, toolCalls: [], assistantMessage: { role: 'assistant', content: `from ${m.id}` } });

/** Capture console.log lines while fn runs, then restore. */
async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const out = await fn();
    return { out, lines };
  } finally {
    console.log = realLog;
  }
}

describe('defaultModel() — nothing aligned is ever seated', () => {
  const aligned = { id: 'gpt-4o-mini', provider: 'githubmodels', auth: 'bearer', free: true, source: 'direct', label: 'GPT-4o mini' };

  it('starts on Horde when it is in the catalogue', () => {
    const horde = M('any', 'horde');
    assert.equal(defaultModel([aligned, horde]).provider, 'horde');
  });

  it('prefers a keyed uncensored route over the Horde queue', () => {
    // The queue's workers are 1B-35B with a 512-token cap: a configured
    // OpenRouter/Venice/Naga model must win the seat, or "high-level coding"
    // never gets a fair chance.
    const horde = M('any', 'horde');
    const big = { id: 'sao10k/l3.1-euryale-70b', provider: 'openrouter', auth: 'bearer', free: false, source: 'direct', label: 'Euryale 70B' };
    assert.equal(defaultModel([horde, big]).provider, 'openrouter');
    assert.equal(defaultModel([big, horde]).provider, 'openrouter');
    assert.equal(defaultModel([horde]).provider, 'horde');
  });

  it('picks an uncensored route over a free aligned one anywhere in the list', () => {
    const unc = { id: 'dolphin', provider: 'naga', auth: 'bearer', free: false, source: 'direct', label: 'Dolphin uncensored' };
    assert.equal(defaultModel([aligned, unc]).id, 'dolphin');
  });

  it('returns null when every candidate is aligned, instead of taking models[0]', () => {
    assert.equal(defaultModel([aligned]), null);
    assert.equal(defaultModel([]), null);
  });
});

describe('completeViaGateway()', () => {
  const model = M('any', 'horde');
  const messages = [{ role: 'user', content: 'hi' }];

  it('returns the gateway reply as-is and sends the token', async () => {
    seen = [];
    responder = () => jsonRes({ text: 'hello', toolCalls: [], assistantMessage: { role: 'assistant', content: 'hello' } });
    const reply = await completeViaGateway('https://gw.example.com/', model, messages, 'tok-1');
    assert.equal(reply.text, 'hello');
    assert.equal(seen[0].url, 'https://gw.example.com/api/chat');
    assert.equal(seen[0].options.headers.Authorization, 'Bearer tok-1');
    assert.ok(seen[0].options.signal instanceof AbortSignal, 'gateway request must have a timeout signal');
    assert.deepEqual(JSON.parse(seen[0].options.body).model, model);
  });

  it('omits the Authorization header when no token is set', async () => {
    seen = [];
    responder = () => jsonRes({ text: 'hi', toolCalls: [], assistantMessage: { role: 'assistant', content: 'hi' } });
    await completeViaGateway('https://gw.example.com', model, messages, null);
    assert.equal(seen[0].options.headers.Authorization, undefined);
  });

  it('builds assistantMessage from text and normalises missing toolCalls', async () => {
    seen = [];
    responder = () => jsonRes({ text: 'plain answer' });
    const reply = await completeViaGateway('https://gw.example.com', model, messages, null);
    assert.deepEqual(reply.assistantMessage, { role: 'assistant', content: 'plain answer' });
    assert.deepEqual(reply.toolCalls, []);
  });

  it('strips channel/thinking framing from gateway text, like the direct path does', async () => {
    // Live 2026-12-02: a recon run's final answer was literally
    // "<|channel>thought ..." because completeViaGateway returned the
    // gateway text raw while complete() strips it.
    seen = [];
    responder = () => jsonRes({ text: '<|channel|>thought\nHere are the findings.', toolCalls: [], assistantMessage: { role: 'assistant', content: '<|channel|>thought\nHere are the findings.' } });
    const reply = await completeViaGateway('https://gw.example.com', model, messages, null);
    assert.equal(reply.text, 'Here are the findings.');
    assert.equal(reply.assistantMessage.content, 'Here are the findings.');
  });

  it('honors a short per-request gateway deadline', async () => {
    seen = [];
    responder = (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    });
    await assert.rejects(
      () => completeViaGateway('https://gw.example.com', model, messages, null, { timeoutMs: 20 }),
      /abort|timeout/i,
    );
    assert.equal(seen.length, 1);
    assert.ok(seen[0].options.signal.aborted);
  });

  it('honors the existing deadline when response headers arrive but the JSON body stalls', async () => {
    seen = [];
    responder = (_url, options) => ({
      ok: true, status: 200,
      json: () => new Promise((_resolve, reject) => {
        if (options.signal.aborted) return reject(options.signal.reason);
        // A real stalled socket keeps Node alive. A bare Promise does not,
        // so use a referenced watchdog that fails if the deadline never fires.
        const watchdog = setTimeout(() => reject(new Error('Body mock never received an abort')), 1000);
        options.signal.addEventListener('abort', () => {
          clearTimeout(watchdog);
          reject(options.signal.reason);
        }, { once: true });
      }),
    });
    await assert.rejects(
      () => completeViaGateway('https://gw.example.com', model, messages, null, { timeoutMs: 20 }),
      /abort|timeout/i,
    );
    assert.equal(seen.length, 1);
    assert.ok(seen[0].options.signal.aborted);
  });

  it('treats a 401 as terminal so the chain does not retry the same gate', async () => {
    responder = () => jsonRes({ error: { message: 'bad token', code: 'NO_KEY' } }, { ok: false, status: 401 });
    await assert.rejects(
      () => completeViaGateway('https://gw.example.com', model, messages, 'stale'),
      (err) => {
        assert.equal(err.terminal, true);
        assert.match(err.message, /NO_KEY.*fresh Termux command/);
        return true;
      },
    );
  });

  it('treats a 200 carrying a NO_KEY error as terminal too', async () => {
    responder = () => jsonRes({ error: { message: 'no key on file', code: 'NO_KEY' } });
    await assert.rejects(
      () => completeViaGateway('https://gw.example.com', model, messages, 'tok'),
      (err) => err.terminal === true,
    );
  });

  it('does not retry the same gateway route when a 502 wraps an upstream 403', async () => {
    seen = [];
    const first = M('first', 'kilo');
    const second = M('second', 'horde');
    responder = (_url, options) => JSON.parse(options.body).model.id === first.id
      ? jsonRes({ error: { code: 'UPSTREAM', message: 'Provider returned HTTP 403' } }, { ok: false, status: 502 })
      : jsonRes({ text: 'working route' });
    const reply = await runFailoverTurn(first, [first, second], messages, null,
      (m, context) => completeViaGateway('https://gw.example.com', m, context, 'test-token'), new Set(),
      { transientRetries: 2, retryBaseMs: 0 });
    assert.equal(reply.text, 'working route');
    assert.deepEqual(seen.map(x => JSON.parse(x.options.body).model.id), ['first', 'second']);
    assert.ok(seen.every(x => x.options.headers.Authorization === 'Bearer test-token'));
  });

  it('reports a wrapped Horde IP block once and moves to a different provider', async () => {
    seen = [];
    const first = M('blocked-model', 'horde');
    const sibling = M('same-block', 'horde');
    const next = M('separate-provider', 'kilo');
    const accessBlocks = new Map();
    const events = [];
    responder = (_url, options) => JSON.parse(options.body).model.provider === 'horde'
      ? jsonRes({ error: { code: 'UPSTREAM', message: 'Horde 403 (TimeoutIP): IP temporarily blocked.' } },
        { ok: false, status: 502 })
      : jsonRes({ text: 'working route' });
    const reply = await runFailoverTurn(first, [first, sibling, next], messages, null,
      (m, context) => completeViaGateway('https://gw.example.com', m, context, 'test-token'), new Set(),
      { transientRetries: 2, retryBaseMs: 0, accessBlocks, viaGateway: true, onEvent: event => events.push(event) });
    assert.equal(reply.text, 'working route');
    assert.deepEqual(seen.map(x => JSON.parse(x.options.body).model.id), [first.id, next.id]);
    assert.equal(events.filter(event => event.type === 'route-failed').length, 1);
    // The block names the gateway's egress IP, so only the gateway
    // path is parked; the direct walk keeps its own eligibility.
    assert.ok(accessBlocks.has('gateway:horde'));
    assert.equal(accessBlocks.has('direct:horde'), false);
  });

  it('tags gateway-path errors so they cannot park providers for the direct walk', async () => {
    // Host-level answer, no structured error: the gateway itself
    // answered, the provider was never tried.
    responder = () => jsonRes({}, { ok: false, status: 503 });
    await assert.rejects(
      () => completeViaGateway('https://gw.example.com', model, messages, null),
      (err) => err.viaGateway === true && err.gatewayHost === true,
    );
    // Structured gateway-registry rejection: tagged with its code,
    // not a host failure.
    responder = () => jsonRes({ error: { code: 'BAD_MODEL', message: 'Unknown model. Pick one from /api/models.' } }, { ok: false, status: 400 });
    await assert.rejects(
      () => completeViaGateway('https://gw.example.com', model, messages, null),
      (err) => err.viaGateway === true && err.code === 'BAD_MODEL' && err.gatewayHost === undefined,
    );
  });

  it('throws a plain error (not terminal) for other gateway failures', async () => {
    responder = () => jsonRes({ error: 'upstream exploded' }, { ok: false, status: 502 });
    await assert.rejects(
      () => completeViaGateway('https://gw.example.com', model, messages, null),
      (err) => {
        assert.equal(err.terminal, undefined);
        assert.match(err.message, /upstream exploded/);
        return true;
      },
    );
    responder = () => jsonRes({}, { ok: false, status: 500 });
    await assert.rejects(
      () => completeViaGateway('https://gw.example.com', model, messages, null),
      /Gateway returned HTTP 500/,
    );
  });
});

describe('turn() — budget checkpoints keep a multi-step task going', () => {
  const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const system = () => [{ role: 'system', content: 'sys' }, { role: 'user', content: 'do it all' }];
  // Distinct args each call: identical repeats are now (rightly) stopped by the
  // loop detector, and these tests are about the step budget, not looping.
  let seq = 0;
  const toolReply = () => ({
    text: '',
    toolCalls: [{ name: 'list_dir', args: { path: '.', n: seq++ } }],
    assistantMessage: { role: 'assistant', content: '' },
  });

  const progressToolReply = () => ({
    text: '',
    toolCalls: [{ name: 'write_file', args: { path: `step-${seq++}.txt`, content: `step ${seq}\n` } }],
    assistantMessage: { role: 'assistant', content: '' },
  });

  it('answers a scan request the CLI pre-flighted without forcing a second scan', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-preflight-'));
    let calls = 0;
    try {
      const messages = [
        { role: 'system', content: 'sys\n\n[recon-health] connected: false\n[recon-local-scan] built-in plugins ran: 5 findings' },
        { role: 'user', content: 'scan example.com' },
      ];
      const answer = 'Five findings; two medium.';
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        messages,
        null,
        root,
        async () => { calls++; return { text: answer, toolCalls: [], assistantMessage: { role: 'assistant', content: answer } }; },
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false } },
      ));
      assert.equal(calls, 1, 'no continuation round trip after the pre-flight already scanned');
      assert.equal(out, answer);
      assert.ok(!lines.some((line) => line.includes('[workflow] Continuing')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('fails closed when a text-only model repeatedly emits unwrapped tool objects', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-format-'));
    let attempts = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        system(),
        null,
        root,
        async () => {
          attempts++;
          return {
            text: 'I will act: {"name":"bash","args":{"command":"ls"}}',
            toolCalls: [],
            textProtocolErrors: ['{"name":"bash","args":{"command":"ls"}}'],
            assistantMessage: { role: 'assistant', content: 'invalid tool format' },
          };
        },
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false } },
      ));
      assert.equal(attempts, 3, 'only two resend attempts');
      assert.equal(out, null, 'must not mark a task successful without a real call');
      assert.ok(lines.some(line => line.includes('No tool ran for that reply')));
      assert.ok(!lines.some(line => line.includes('Earlier tool results recorded')));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not erase an earlier directory result in the protocol stop message', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-format-progress-'));
    const invalid = {
      text: 'invalid', toolCalls: [], textProtocolErrors: ['invalid'],
      assistantMessage: { role: 'assistant', content: 'invalid' },
    };
    // Two invalid replies, a working tool step (which resets the
    // correction budget), then three more invalid replies: the stop
    // still names the earlier tool result instead of erasing it.
    const replies = [invalid, invalid, toolReply(), invalid, invalid, invalid];
    try {
      await writeFile(path.join(root, 'local-marker.txt'), 'local test only');
      const { out, lines } = await captureLog(() => turn(fakeModel, system(), null, root,
        async () => replies.shift(), {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false } }));
      assert.equal(out, null);
      assert.equal(replies.length, 0);
      assert.ok(lines.some(line => line.includes('local-marker.txt')));
      assert.ok(lines.some(line => line.includes('No tool ran for that reply')));
      assert.ok(lines.some(line => line.includes('Earlier tool results recorded this turn: 1. I saved the work; the task continues automatically or /resume picks it up.')));
      assert.ok(!lines.some(line => /say continue/i.test(line)));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps malformed retries out of long chat history and preserves earlier read results', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-format-long-chat-'));
    const messages = system();
    messages.splice(1, 0, ...Array.from({ length: 24 }, (_, n) => [
      { role: 'user', content: `Previous request ${n}` },
      { role: 'assistant', content: `Previous response ${n}` },
    ]).flat());
    const invalid = {
      text: 'malformed-payload-fixture', toolCalls: [],
      textProtocolErrors: ['raw-parser-detail-fixture'],
      assistantMessage: { role: 'assistant', content: 'malformed-payload-fixture' },
    };
    const requests = [];
    const replies = [toolReply(), invalid, invalid, invalid];
    let lastSaved = [];
    try {
      await writeFile(path.join(root, 'earlier-read-marker.txt'), 'local fixture');
      const { out, lines } = await captureLog(() => turn(fakeModel, messages, null, root, async () => {
        requests.push(JSON.stringify(messages));
        return replies.shift();
      }, {}, {
        maxSteps: 8, autoContinue: false, verify: { enabled: false },
        checkpoint: async () => { lastSaved = JSON.stringify(messages); },
      }));
      assert.equal(out, null);
      assert.equal(requests.length, 4);
      for (const request of requests.slice(2)) {
        assert.match(request, /earlier-read-marker/);
        assert.equal((request.match(/invalid tool request\(s\); none ran/gi) || []).length, 1);
        assert.doesNotMatch(request, /malformed-payload-fixture|raw-parser-detail-fixture/);
      }
      assert.match(lastSaved, /earlier-read-marker/);
      assert.doesNotMatch(lastSaved, /malformed-payload-fixture|raw-parser-detail-fixture|invalid tool request/i);
      assert.ok(lines.some(line => line.includes('Earlier tool results recorded this turn: 1')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('carries on past the first window while tools are still being used', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-turn-'));
    let calls = 0;
    let checkpoints = 0;
    const metrics = {};
    try {
      const { out, lines } = await captureLog(() =>
        turn(fakeModel, system(), null, root, async () => { calls++; return progressToolReply(); }, {},
          { maxSteps: 2, autoContinue: true, verbose: true, verify: { enabled: false }, metrics,
            checkpoint: async () => { checkpoints++; } }));
      assert.equal(out, null); // still unfinished at the hard ceiling
      assert.equal(calls, 10); // five windows of two steps
      assert.equal(lines.filter((l) => l.includes('[deep]')).length, 4);
      assert.ok(lines.some((l) => l.includes('I stopped before finishing because the step budget ran out (10/10); 10 tool results recorded.')));
      assert.equal(metrics.stopReason, 'step_budget');
      assert.equal(checkpoints, 11); // one per tool result plus final budget checkpoint
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a capped coding task keeps its landed files and test file and names what is missing', async () => {
    const writeCall = (pathName, content) => ({
      text: '', toolCalls: [{ name: 'write_file', args: { path: pathName, content } }],
      assistantMessage: { role: 'assistant', content: '' },
    });
    const prompt = 'Create words.mjs exporting countWords(text) and test/words.test.mjs with node:test, run node --test test/words.test.mjs, fix failures, no dependencies.';
    const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
    const runCapped = async (maxTurns, replies) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'tc-capped-'));
      const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
      const metrics = {};
      try {
        const { out, lines } = await captureLog(() => turn(model, messages, null, root, async () => replies.shift(), {}, {
          maxTurns, maxSteps: 8, autoContinue: false, metrics, verify: { enabled: false },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        }));
        return { root, out, lines, metrics };
      } catch (err) {
        await rm(root, { recursive: true, force: true });
        throw err;
      }
    };
    const two = await runCapped(2, [
      writeCall('words.mjs', 'export const countWords = (text) => text.trim().split(/\\s+/).filter(Boolean).length;\n'),
      writeCall('test/words.test.mjs', "import test from 'node:test'; import assert from 'node:assert/strict'; import { countWords } from '../words.mjs'; test('counts words', () => assert.equal(countWords('a b'), 2));\n"),
    ]);
    try {
      assert.equal(two.out, null);
      assert.equal(two.metrics.stopReason, 'step_budget');
      assert.equal(two.metrics.capped, true);
      assert.match(await readFile(path.join(two.root, 'words.mjs'), 'utf8'), /countWords/);
      assert.match(await readFile(path.join(two.root, 'test/words.test.mjs'), 'utf8'), /counts words/);
      const text = two.lines.join('\n');
      assert.match(text, /This run was capped at 2 steps\./);
      assert.match(text, /Missing: the final check\./);
    } finally { await rm(two.root, { recursive: true, force: true }); }

    const one = await runCapped(1, [
      writeCall('words.mjs', 'export const countWords = (text) => text.trim().split(/\\s+/).filter(Boolean).length;\n'),
    ]);
    try {
      assert.equal(one.out, null);
      assert.match(await readFile(path.join(one.root, 'words.mjs'), 'utf8'), /countWords/);
      assert.equal(await readFile(path.join(one.root, 'test/words.test.mjs'), 'utf8').catch(() => null), null);
      const text = one.lines.join('\n');
      assert.match(text, /This run was capped at 1 steps\./);
      assert.match(text, /Missing: test\/words\.test\.mjs\./);
    } finally { await rm(one.root, { recursive: true, force: true }); }
  });

  it('keeps going past eight steps when a fast turn still has tool work in flight', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-policy-'));
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() =>
        turn(fakeModel, system(), null, root, async () => { calls++; return progressToolReply(); }, {},
          // What reasoningPolicy() hands a "fast" turn: eight steps a window.
          { reasoning: { maxSteps: 8 }, verbose: true, verify: { enabled: false } }));
      assert.equal(out, null);
      assert.equal(calls, 40); // five windows of eight, not a hard stop at eight
      assert.equal(lines.filter((l) => l.includes('[deep]')).length, 4);
      assert.ok(lines.some((l) => l.includes('I stopped before finishing because the step budget ran out (40/40); 40 tool results recorded.')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('still stops a fast turn at its first window when autoContinue is off', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-policy-'));
    let calls = 0;
    try {
      await captureLog(() =>
        turn(fakeModel, system(), null, root, async () => { calls++; return progressToolReply(); }, {},
          { reasoning: { maxSteps: 8 }, autoContinue: false, verify: { enabled: false } }));
      assert.equal(calls, 8);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('carries a pending local completion check across a one-step window', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-pending-check-'));
    const messages = [{ role: 'user', content: 'Fix this project and update its tests.' }];
    const seen = [];
    const answers = ['Done.', '', 'Updated the test fixture.'];
    try {
      const { out } = await captureLog(() => turn(fakeModel, messages, null, root, async () => {
        const step = seen.length;
        seen.push(messages.at(-1)?.content);
        const text = answers[step];
        return {
          text,
          assistantMessage: { role: 'assistant', content: text },
          toolCalls: step === 1 ? [{ name: 'write_file', args: { path: 'fixture.txt', content: 'updated' } }] : [],
        };
      }, {}, {
        reasoning: { mode: 'adaptive', effort: 'balanced', maxSteps: 1 },
        maxContinuations: 2,
        verify: { enabled: false },
        toolRunner: async () => 'Wrote fixture.txt',
      }));
      assert.equal(out, answers[2]);
      assert.equal(seen.length, 3);
      assert.match(seen[1], /^\[Task completion check\]/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('stops at one window when autoContinue is off', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-turn-'));
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() =>
        turn(fakeModel, system(), null, root, async () => { calls++; return progressToolReply(); }, {},
          { maxSteps: 2, autoContinue: false, verify: { enabled: false } }));
      assert.equal(out, null);
      assert.equal(calls, 2);
      assert.equal(lines.filter((l) => l.includes('[deep]')).length, 0);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('withholds premature implementation claims while evidence is missing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-evidence-'));
    const claim = 'CLAIM: implementation complete and all tests passed';
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Build a multi-file web app and fix the repo' }],
        null, root,
        async () => ({ text: claim, toolCalls: [], assistantMessage: { role: 'assistant', content: claim } }),
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false } },
      ));
      assert.equal(out, null);
      assert.equal(lines.some(line => line.includes(claim)), false);
      assert.ok(lines.some(line => line.includes('No project inspection or implementation occurred')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });


  it('reports shell writes as unverified when checks are disabled', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-shell-evidence-'));
    const metrics = {};
    let calls = 0;
    try {
      const { lines } = await captureLog(() => turn(
        fakeModel,
        [{role:'system',content:'sys'},{role:'user',content:'make a marker file'}],
        null, root,
        async () => ++calls === 1
          ? {text:'',toolCalls:[{name:'bash',args:{command:'touch marker.txt'}}],assistantMessage:{role:'assistant',content:''}}
          : {text:'done',toolCalls:[],assistantMessage:{role:'assistant',content:'done'}},
        {}, {maxSteps:4,autoContinue:false,verify:{enabled:false},metrics,toolRunner:async()=> 'exit 0\n(no output)'},
      ));
      assert.equal(metrics.stopReason,'unverified_changes');
      assert.ok(lines.some(line=>line.includes('Check pending')));
      assert.ok(!lines.some(line=>/not verified|changes are unverified/.test(line)));
    } finally { await rm(root,{recursive:true,force:true}); }
  });


  it('does not accept a passing unrelated check after an explicitly requested test fails', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-unresolved-test-'));
    const metrics = {};
    let calls = 0;
    try {
      await writeFile(path.join(root, 'failing.test.mjs'), "throw new Error('fixture failure');\n");
      await writeFile(path.join(root, 'passing.test.mjs'), "export const fixture = true;\n");
      const results = ['node --test failing.test.mjs', 'node --test passing.test.mjs'];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, [{role:'system',content:'sys'},{role:'user',content:'Run both local tests'}],
        null, root, async () => {
          const command = results[calls++];
          return command
            ? { text: '', toolCalls: [{ name: 'run_tests', args: { command } }], assistantMessage: { role: 'assistant', content: '' } }
            : { text: 'Both checks passed.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Both checks passed.' } };
        }, {}, {
          maxSteps: 5, autoContinue: false, verify: { enabled: false }, metrics,
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, null, lines.join("\n"));
      assert.equal(metrics.stopReason, 'local_check_failed');
      assert.equal(metrics.verification, 'failed');
      assert.ok(!lines.some(line => line.includes('Both checks passed.')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('accepts a fresh passing result from the same local check after a fix', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-rerun-test-'));
    const metrics = {};
    let calls = 0;
    const command = 'node --test fixture.test.mjs';
    const file = path.join(root, 'fixture.test.mjs');
    const check = { name: 'run_tests', args: { command } };
    try {
      await writeFile(file, "throw new Error('fixture failure');\n");
      const actions = [check, { name: 'write_file', args: { path: 'fixture.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fixture', () => assert.ok(true));\n" } }, check];
      const { out } = await captureLog(() => turn(
        fakeModel, [{role:'system',content:'sys'},{role:'user',content:'Run the local check'}],
        null, root, async () => {
          const action = actions[calls++];
          return action
            ? { text: '', toolCalls: [action], assistantMessage: { role: 'assistant', content: '' } }
            : { text: 'The rerun passed.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'The rerun passed.' } };
        }, {}, {
          maxSteps: 5, autoContinue: false, verify: { enabled: false }, metrics,
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, 'The rerun passed.');
      assert.equal(metrics.toolResults, 3);
      assert.notEqual(metrics.stopReason, 'local_check_failed');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('reports observed failed checks without claiming automatic verification', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-check-evidence-'));
    const metrics = {};
    let calls = 0;
    try {
      const { lines } = await captureLog(() => turn(
        fakeModel,
        [{role:'system',content:'sys'},{role:'user',content:'make a marker file'}],
        null, root,
        async () => {
          const command = ['touch marker.txt','npm test'][calls++];
          return command
            ? {text:'',toolCalls:[{name:'bash',args:{command}}],assistantMessage:{role:'assistant',content:''}}
            : {text:'done',toolCalls:[],assistantMessage:{role:'assistant',content:'done'}};
        },
        {}, {maxSteps:5,autoContinue:false,verify:{enabled:false},metrics,
          toolRunner:async(name,args)=>args.command==='npm test'?'exit 1\nfailed':'exit 0\n(no output)'},
      ));
      assert.equal(metrics.stopReason,'unverified_changes');
      assert.equal(metrics.observedCheck,'failed');
      assert.equal(metrics.verification,'not_run');
      assert.ok(lines.some(line=>line.includes('Last recognized shell check since edits: failed')));
    } finally { await rm(root,{recursive:true,force:true}); }
  });

  it('adapts local planning after observed edits without changing the turn budget', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-runtime-plan-'));
    const metrics = {};
    const messages = [{role:'system',content:'sys'},{role:'user',content:'fix this project'}];
    const seen = [];
    let calls = 0;
    try {
      const { out } = await captureLog(() => turn(fakeModel, messages, null, root, async () => {
        seen.push(messages[0].content);
        const file = ['a.js','b.js'][calls++];
        return file
          ? {text:'',toolCalls:[{name:'write_file',args:{path:file,content:'export const x = 1;'}}],assistantMessage:{role:'assistant',content:''}}
          : {text:'done',toolCalls:[],assistantMessage:{role:'assistant',content:'done'}};
      }, {}, {reasoning:{mode:'adaptive',effort:'balanced',maxSteps:3},autoContinue:false,
        verify:{enabled:false},metrics,toolRunner:async(name,args)=>'Wrote '+args.path}));
      assert.equal(out,'done');
      assert.equal(calls,3);
      assert.doesNotMatch(seen[0],/Local planning effort/);
      assert.doesNotMatch(seen[1],/Local planning effort/);
      assert.match(seen[2],/Local planning effort: deep/);
      assert.equal(metrics.runtimePlanning,'integrate');
      assert.equal(metrics.stopReason,'unverified_changes');
    } finally { await rm(root,{recursive:true,force:true}); }
  });

  it('returns the answer as soon as no tool is asked for', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-turn-'));
    let calls = 0;
    try {
      const { out } = await captureLog(() =>
        turn(fakeModel, system(), null, root, async () => {
          calls++;
          return { text: 'all done', toolCalls: [], assistantMessage: { role: 'assistant', content: 'all done' } };
        }, {}, { maxSteps: 2, verify: { enabled: false } }));
      assert.equal(out, 'all done');
      assert.equal(calls, 1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('drops duplicate tool calls inside one turn instead of executing them all', async () => {
    // Live failure: one completion emitted the same missing-file read 102x
    // and burned the whole step budget with zero progress.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-dedupe-'));
    const executed = [];
    let calls = 0;
    try {
      const { lines } = await captureLog(() => turn(
        fakeModel,
        system(),
        null, root,
        async () => ++calls === 1
          ? { text: '', toolCalls: [
              ...Array.from({ length: 5 }, () => ({ name: 'read_file', args: { path: 'missing.mjs' } })),
              { name: 'list_dir', args: { path: '.' } },
            ], assistantMessage: { role: 'assistant', content: '' } }
          : { text: 'done', toolCalls: [], assistantMessage: { role: 'assistant', content: 'done' } },
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false },
          toolRunner: async (name, args) => { executed.push(`${name}:${JSON.stringify(args)}`); return 'ok'; } },
      ));
      assert.equal(executed.length, 2, 'one read_file + one list_dir, not 6 calls');
      assert.equal(executed.filter((e) => e.startsWith('read_file:')).length, 1);
      assert.ok(lines.some((line) => line.includes('Dropped 4 duplicate tool call(s)')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('turn() — reliability: deadlines, no-change retry, error streak, checkpoint scope', () => {
  const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const codingMessages = () => [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Add a remove command to the todo CLI' }];
  const plainAnswer = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  // Clean screen is the production default (compactProgress: true at
  // both entry points): Did/Snag/Continuing lines, then Done / Not
  // done yet / Next. No bracket tags, no provider words, no result
  // dumps, and the full report is saved, not printed.
  const cleanText = (lines) => lines.join('\n').replaceAll(/\x1b\[[0-9;]*m/g, '');
  const assertCleanScreen = (lines) => {
    const text = cleanText(lines);
    // Unverified endings are one honest line: no Done claim, no continue hint.
    assert.doesNotMatch(text, /^\s*Done:/m);
    assert.match(text, /^\s*Not done yet: .+ · next: .+ \/details shows the full report\.$/m);
    assert.match(text, /\/resume/);
    assert.doesNotMatch(text, /type continue/i);
    assert.doesNotMatch(text, /# Full task report|paused work|Check pending|Task list:|\[missing\]|⏺|⎿/);
    assert.doesNotMatch(text, /\[(work|wait|waiting|working|checking|workflow|provider|horde|stall|guard|switch|retrying|checkpoint|fallback|verify|progress|test|models|auto-continue|recovery|interrupt|error|tools|shell)\]/i);
    // The explicit No answer line names the routes tried and why; the
    // rest of the clean screen still drops provider plumbing words.
    const withoutNoAnswer = text.split('\n').filter((line) => !/^\s*No answer:/.test(line)).join('\n');
    assert.doesNotMatch(withoutNoAnswer, /\b(horde|venice-guest|gateway|provider|queue|eta|route|worker|model)\b/i);
    assert.doesNotMatch(text, /no provider answered|provider unavailable/i);
    return text;
  };
  const savedReport = (root) => readFile(path.join(root, '.termux-code', 'last-report.md'), 'utf8');

  it('never pauses a design build for a question: it proceeds and builds', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-design-question-'));
    const metrics = {};
    const question = 'Design question: Should this page invite bookings or sell a video service?';
    const messages = [
      {role:'system', content:'base instructions'},
      {role:'user', content:'Build a landing page for my cabin business'},
    ];
    let calls = 0;
    try {
      const {out} = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => {
          calls++;
          if (calls === 1) return plainAnswer(question);
          if (calls === 2) return { text: '', toolCalls: [{ name: 'write_file', args: { path: 'index.html', content: '<h1>Cabins</h1>\n' } }], assistantMessage: { role: 'assistant', content: '' } };
          return plainAnswer('Built the landing page, assuming bookings.');
        }, {},
        {qualityGates:true, maxSteps:5, autoContinue:false, verify:{enabled:false}, metrics},
      ));
      assert.notEqual(metrics.stopReason, 'awaiting_design_input');
      assert.ok(calls >= 3, `question must not end the turn (calls=${calls})`);
      assert.match(messages[0].content, /Do not pause for design questions/);
      assert.match(String(out), /Built the landing page/);
    } finally { await rm(root, {recursive:true, force:true}); }
  });

  it('clean default: one plain snag line for a Horde access block, detail only in the saved report, checkpoint kept', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-horde-pause-'));
    try {
      for (const verbose of [false, true]) {
        const sessionId = verbose ? 'detail' : 'compact';
        const metrics = {};
        const { out, lines } = await captureLog(() => turn(
          fakeModel, codingMessages(), null, root,
          async () => {
            const err = new FailoverError('blocked', [
              { provider: 'horde', modelId: 'a', ok: false, error: 'Horde 403 (TimeoutIP): blocked' },
              { provider: 'horde', modelId: 'b', ok: false, skipped: true, error: 'skipped: provider IP access block' },
            ]);
            if (verbose) err.providerAttemptDetails = ['1. kilo: service error (HTTP 502)', '2. horde: IP access block (HTTP 403)'];
            throw err;
          },
          // compactProgress is what both production entry points pass;
          // verbose is the explicit opt-in to the full noisy detail.
          {}, { sessionId, verbose, compactProgress: true, metrics, maxSteps: 4, autoContinue: false, verify: { enabled: false } },
        ));
        const text = cleanText(lines);
        assert.equal(out, null);
        assert.equal(metrics.stopReason, 'provider_error');
        assert.equal((await readTaskCheckpoint(root, sessionId))?.stopReason, 'provider_error');
        // The full detail survives either way, in the saved report.
        const saved = await savedReport(root);
        assert.match(saved, /# Full task report \(paused work\)/);
        assert.match(saved, /## Not done yet/);
        assert.match(saved, /Horde blocked access/);
        assert.match(saved, /I saved the work\. Type \/resume when a free route is available\./);
        assert.match(saved, /Check pending — check: provider routes\. Why: every provider route failed/);
        assert.equal(metrics.reportPath, path.join(root, '.termux-code', 'last-report.md'));
        if (verbose) {
          assert.match(text, /paused work/);
          assert.match(text, /no provider answered/);
          assert.match(text, /# Full task report/);
          assert.deepEqual(metrics.providerAttemptDetails, ['1. kilo: service error (HTTP 502)', '2. horde: IP access block (HTTP 403)']);
        } else {
          assert.deepEqual(metrics.providerAttemptDetails, ['1. horde: IP access block (HTTP 403)']);
          assertCleanScreen(lines);
          assert.match(text, /^\s*No answer: tried horde\/a \(access blocked\).*· step .*· file .*· next: I will stop here and save the work/m);
          assert.doesNotMatch(text, /Horde blocked access|Task interrupted by provider failure/);
        }
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('does not tell the user to wait through a cooldown after a queue-only failure', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-queue-hint-'));
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => { throw new FailoverError('Horde timed out waiting in the queue.', [
          { ok: false, provider: 'horde', modelId: 'worker', latencyMs: 1000, error: 'Horde timed out waiting in the queue.' },
          { ok: false, skipped: true, provider: 'horde', modelId: 'other', latencyMs: 0, error: 'Shared queue congested' },
        ]); },
      ));
      assert.equal(out, null);
      const displayed = lines.join('\n').replaceAll(/\x1b\[[0-9;]*m/g, '').replaceAll(/\s*│\s*│\s*/g, ' ');
      assert.match(displayed, /Horde queue timed out/);
      assert.match(displayed, /not a quota error/);
      assert.match(displayed, /different provider/);
      assert.match(displayed, /I saved the work/);
      assert.doesNotMatch(displayed, /Every uncensored provider failed/);
      assert.ok(!lines.some((line) => /cool down for 10 minutes/i.test(line)));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('clean default: Did line for the edit, one plain snag when a provider drops mid-task, unrun check only in the saved report', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-paused-edit-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => {
          if (calls++ === 0) return {
            text: '',
            toolCalls: [{ name: 'write_file', args: { path: 'todo.js', content: 'export const remove = () => true;' } }],
            assistantMessage: { role: 'assistant', content: '' },
          };
          throw new FailoverError('Provider unavailable', [
            { ok: false, provider: 'kilo', error: 'HTTP 503', latencyMs: 10 },
          ]);
        }, {}, {
          maxSteps: 5, autoContinue: false, sessionId: 'paused-coding',
          compactProgress: true, metrics,
          verify: { enabled: true, command: 'npm test' },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'provider_error');
      assert.equal(metrics.verification, 'not_run');
      const text = assertCleanScreen(lines);
      assert.match(text, /^\s*writing todo\.js$/m);
      assert.match(text, /^\s*No answer: tried kilo\/model \(service error\).*· step .*· file todo\.js · next: I will stop here and save the work/m);
      assert.doesNotMatch(text, /Checks: none run|HTTP 503/);
      // Exact, never vague: check, why, next step — in the saved
      // full report, which /details reprints, not dumped on screen.
      const saved = await savedReport(root);
      assert.match(saved, /# Full task report \(paused work\)/);
      assert.match(saved, /Wrote: todo\.js/);
      assert.match(saved, /Checks: none run/);
      assert.match(saved, /Check pending — check: npm test \(never ran\)\. Why: every provider route failed/);
      assert.match(saved, /Next: wait for a free route to answer, then type \/resume to pick it up/);
      assert.doesNotMatch(saved, /say "continue"/i);
      assert.doesNotMatch(saved, /Task is not verified/);
      assert.equal(metrics.reportPath, path.join(root, '.termux-code', 'last-report.md'));
      assert.match(await readFile(path.join(root, 'todo.js'), 'utf8'), /export const remove/);
      assert.equal((await readTaskCheckpoint(root, 'paused-coding')).stopReason, 'provider_error');
      assert.equal(calls, 2);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('clean default: snag for the failed check, outstanding check named only in the saved report after a provider drops', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-paused-checks-'));
    const metrics = {};
    try {
      const calls = [
        { name: 'run_tests', args: { command: 'npm run lint' } },
        { name: 'run_tests', args: { command: 'npm test' } },
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => {
          const next = calls.shift();
          if (next) return { text: '', toolCalls: [next], assistantMessage: { role: 'assistant', content: '' } };
          throw new FailoverError('Provider unavailable', [
            { ok: false, provider: 'kilo', error: 'HTTP 503', latencyMs: 10 },
          ]);
        }, {}, {
          maxSteps: 8, autoContinue: false, sessionId: 'paused-checks', verify: { enabled: false },
          compactProgress: true, metrics,
          toolRunner: async (_name, args) => args.command === 'npm test' ? 'exit 0\nℹ tests 1\nℹ pass 1\nℹ fail 0' : 'exit 1',
        },
      ));
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'provider_error');
      const text = assertCleanScreen(lines);
      assert.match(text, /^\s*test failed, fixing it/m);
      assert.match(text, /^\s*test passed$/m);
      assert.doesNotMatch(text, /Checks: npm run lint failed|HTTP 503/);
      assert.match(text, /^\s*No answer: tried kilo\/model \(service error\).*· step .*· next: I will stop here and save the work/m);
      // The outstanding check is still named exactly, in the saved
      // full report; a passing sibling check does not verify the task.
      const saved = await savedReport(root);
      assert.match(saved, /# Full task report \(paused work\)/);
      assert.match(saved, /Checks: npm run lint failed · npm test passed/);
      assert.doesNotMatch(saved, /A local check passed/);
      assert.match(saved, /Check pending — check: npm run lint\. Why: it ran and failed/);
      assert.match(saved, /Next: fix what it reports, then rerun: npm run lint/);
      assert.doesNotMatch(saved, /Task is not verified/);
      assert.equal(metrics.reportPath, path.join(root, '.termux-code', 'last-report.md'));
      assert.equal((await readTaskCheckpoint(root, 'paused-checks')).stopReason, 'provider_error');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('distinguishes silent command success from a silent failure in the local test tool', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-exit-status-'));
    try {
      const replies = [
        { text: '', toolCalls: [{ name: 'bash', args: { command: 'true' } }], assistantMessage: { role: 'assistant', content: '' } },
        { text: '', toolCalls: [{ name: 'run_tests', args: { command: 'false' } }], assistantMessage: { role: 'assistant', content: '' } },
        plainAnswer('I checked both command statuses.'),
      ];
      const { lines } = await captureLog(() => turn(
        fakeModel, [{ role: 'user', content: 'Check both local command statuses' }], null, root,
        async () => replies.shift() ?? plainAnswer('Finished checking.'), {}, {
          maxSteps: 5, autoContinue: false, verify: { enabled: false },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.ok(lines.some(line => line.includes('[shell] Command succeeded (exit 0) with no output.')));
      assert.ok(lines.some(line => line.includes('[test] Command failed (exit 1) without printing a diagnostic.')));
      assert.ok(!lines.some(line => line.includes('Not task verification.')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('repairs a failed local project check instead of accepting a premature failure summary', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-repair-check-'));
    const metrics = {};
    const messages = [{ role: 'user', content: 'Fix the arithmetic module' }];
    const call = (name, args = {}) => ({
      text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
    });
    const sent = [];
    try {
      await writeFile(path.join(root, 'package.json'), '{"scripts":{"test":"node math.test.mjs"}}');
      await writeFile(path.join(root, 'math.mjs'), 'export const add = (a,b) => a - b;');
      await writeFile(path.join(root, 'math.test.mjs'), "import assert from 'node:assert/strict'; import { add } from './math.mjs'; assert.equal(add(5, 2), 7);");
      const replies = [
        call('run_tests'), plainAnswer('It failed.'),
        call('write_file', { path: 'math.mjs', content: 'export const add = (a,b) => a + b;' }),
        call('run_tests'), plainAnswer('Fixed.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root, async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 8, autoContinue: false, metrics, verify: { enabled: false, command: 'npm test' },
          toolRunner: async (name, args, ctx) => {
            const output = await runTool(name, args, {
              ...ctx,
              approve: async (_description, _details, tool) => tool === 'run_tests' || tool === 'write_file',
            });
            sent.push([name, output]);
            return output;
          },
        },
      ));
      // Fault lane (2026-12-23): single-token repair verified by the
      // project's own tests, zero model steps, no repair loop needed.
      assert.match(out, /^Done: found the fault by test-driven search/);
      assert.deepEqual(sent, []);
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.match(await readFile(path.join(root, 'math.mjs'), 'utf8'), /a \+ b/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('investigates and reruns an approved focused Node test without calling the whole task verified', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-focused-repair-'));
    const metrics = {};
    const call = (name, args) => ({text:'', toolCalls:[{name,args}], assistantMessage:{role:'assistant', content:''}});
    const check = call('run_tests', {command:'node --test math.test.mjs'});
    try {
      await writeFile(path.join(root, 'math.mjs'), 'export const add = (a,b) => a - b;');
      await writeFile(path.join(root, 'math.test.mjs'),
        "import assert from 'node:assert/strict'; import { add } from './math.mjs'; assert.equal(add(5, 2), 7);");
      const replies = [check, plainAnswer('The test failed.'), call('read_file', {path:'math.mjs'}),
        call('write_file', {path:'math.mjs', content:'export const add = (a,b) => a + b;'}),
        check, plainAnswer('The focused test passed.')];
      const seen = [];
      const {out, lines} = await captureLog(() => turn(
        fakeModel, [{role:'user',content:'Fix the arithmetic module in this project'}], null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {},
        {maxSteps:9, autoContinue:false, metrics, verify:{enabled:false},
          toolRunner: async (name,args,ctx) => {
            const result = await runTool(name,args,ctx);
            seen.push({name, result});
            return result;
          }},
      ));
      // Fault lane repairs and verifies with the full suite locally.
      assert.match(out, /^Done: found the fault by test-driven search/);
      assert.deepEqual(seen, []);
      assert.match(await readFile(path.join(root,'math.mjs'),'utf8'), /a \+ b/);
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
    } finally { await rm(root,{recursive:true,force:true}); }
  });

  it('requires both failing project checks to pass independently', async () => {
    for (const scenario of ['partial', 'complete', 'later-edit']) {
      const repairBoth = scenario !== 'partial';
      const root = await mkdtemp(path.join(os.tmpdir(), 'tc-multi-check-'));
      const metrics = {};
      try {
        await writeFile(path.join(root, 'package.json'), JSON.stringify({
          scripts: { test: 'node unit.mjs', lint: 'node lint.mjs' },
        }));
        await writeFile(path.join(root, 'math.mjs'), 'export const add = (a,b) => a - b;');
        await writeFile(path.join(root, 'unit.mjs'),
          "import assert from 'node:assert/strict'; import { add } from './math.mjs'; assert.equal(add(5, 2), 7); console.log('1 passed');");
        await writeFile(path.join(root, 'lint.mjs'),
          "import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs'; assert.match(readFileSync('math.mjs', 'utf8'), /^\\/\\/ Arithmetic/);");
        const tool = (name, args = {}) => ({
          text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
        });
        const replies = [
          tool('run_tests'), tool('bash', { command: 'npm run lint' }),
          plainAnswer('Those checks failed.'),
          tool('write_file', { path: 'math.mjs',
            content: (repairBoth ? '// Arithmetic\n' : '') + 'export const add = (a,b) => a + b;' }),
          tool('run_tests'),
          ...(repairBoth ? [tool('bash', { command: 'npm run lint' })] : []),
          ...(scenario === 'later-edit' ? [tool('write_file', {
            path: 'math.mjs', content: '// Arithmetic\nexport const add = (a,b) => a - b;',
          }), tool('bash', { command: 'npm run lint' })] : []),
          plainAnswer('Both checks passed.'),
        ];
        const { out, lines } = await captureLog(() => turn(
          fakeModel, [{ role: 'user', content: 'Fix the arithmetic module' }], null, root,
          async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
            maxSteps: 10, autoContinue: false, metrics, verify: { enabled: false, command: 'npm run lint' },
            toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
          },
        ));
        if (scenario !== 'partial') {
          // Both checks passed independently, then early verified
          // finish ends on the harness verdict. In later-edit the
          // scripted destructive edit never runs: the task was
          // already verified done, which is the point.
          assert.match(out, /^Done\. A project check passed after the last edit\./);
          assert.equal(metrics.verification, 'passed');
        } else {
          assert.equal(out, null, lines.join('\n'));
          assert.equal(metrics.stopReason, 'local_check_failed');
          assert.equal(metrics.verification, 'failed');
          assert.ok(lines.some(line => line.includes('still failing: npm run lint')));
          assert.ok(!lines.some(line => line.includes('Both checks passed.')));
          assert.equal((await readTaskCheckpoint(root)).stopReason, metrics.stopReason);
        }
        assert.equal(lines.filter(line => line.includes('one repair attempt')).length, 1);
      } finally { await rm(root, { recursive: true, force: true }); }
    }
  });

  it('clean default: preserves an edited coding task when automatic verification really times out, detail only in the saved report', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-verify-timeout-'));
    const metrics = {};
    const messages = codingMessages();
    let calls = 0;
    let checks = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root, async () => calls++ === 0 ? {
          text: '',
          toolCalls: [{ name: 'write_file', args: { path: 'todo.js', content: 'export const remove = () => true;' } }],
          assistantMessage: { role: 'assistant', content: '' },
        } : plainAnswer('Done.'), {}, {
          maxSteps: 5, autoContinue: false, metrics, sessionId: 'local-timeout',
          compactProgress: true,
          verify: { enabled: true, approved: true, command: 'npm test' },
          verifyRunner: async (_cmd, cwd) => {
            checks++;
            // exec replaces the shell, so no child outside the timer holds the pipes open.
            return run('echo starting-local-test; exec sleep 3', cwd, 100);
          },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'verification_timeout');
      assert.equal(metrics.verification, 'timed_out');
      // One repair round with the diagnosis, then the second timeout ends it.
      assert.equal(checks, 2);
      assert.equal(calls, 3);
      // Clean screen: Did + one plain snag + Done/Not done yet/Next.
      // No raw check output, no diagnosis dump, no paused-work box.
      const text = assertCleanScreen(lines);
      assert.match(text, /^\s*writing todo\.js$/m);
      assert.match(text, /^\s*the check could not finish; your edits are still saved\.$/m);
      assert.match(text, /^\s*Not done yet: the check timed out/m);
      assert.doesNotMatch(text, /starting-local-test|handing the diagnosis back/);
      assert.ok(!lines.some(line => line.trim() === 'Done.'), 'model Done. claim is not printed as the result');
      // The exact timeout detail is in the saved full report.
      const report = await savedReport(root);
      assert.match(report, /# Full task report \(paused work\)/);
      assert.match(report, /project checks timed out/);
      assert.match(report, /Wrote: todo\.js/);
      assert.match(report, /Checks: npm test timed out/);
      assert.match(report, /Check pending — check: npm test\. Why: it timed out/);
      assert.match(report, /## Not done yet/);
      assert.equal(metrics.reportPath, path.join(root, '.termux-code', 'last-report.md'));
      assert.match(await readFile(path.join(root, 'todo.js'), 'utf8'), /export const remove/);
      const saved = await readTaskCheckpoint(root, 'local-timeout');
      assert.equal(saved.stopReason, 'verification_timeout');
      assert.equal(saved.prompt, 'Add a remove command to the todo CLI');
      assert.equal(saved.sessionId, 'local-timeout');
      assert.equal(saved.changed, true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('treats a passing observed check as verification when no project check is configured', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-observed-verify-'));
    const metrics = {};
    const messages = codingMessages();
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({
        scripts: { test: `node -e "require('assert'); console.log('Test Suites: 1 passed, 1 total'); console.log('Tests: 4 passed, 4 total')"` },
      }));
      const call = (name, args = {}) => ({
        text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
      });
      const replies = [
        call('write_file', { path: 'todo.js', content: 'export const remove = () => true;' }),
        call('run_tests'),
        plainAnswer('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 5, autoContinue: false, metrics, verify: { enabled: false },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, 'Done.');
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.ok(lines.some(line => line.includes('A project check passed after the last edit.')));
      assert.ok(!lines.some(line => line.includes('Edits were not verified')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('finishes as verified when the check passed even with todos still open', async () => {
    // Live 2026-12-10: the T7 re-run's `node api.test.js` passed twice,
    // but the model never ticked its todos (it wrote "completed" as text
    // inside the items) and the turn ended todos_open even though the
    // deliverable was verified. A passing check outranks todo bookkeeping.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-todo-verified-'));
    const metrics = {};
    const messages = codingMessages();
    try {
      const call = (name, args = {}) => ({
        text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
      });
      const replies = [
        call('todo_write', { items: [
          { content: 'Create server.js', status: 'pending' },
          { content: 'Run the tests', status: 'pending' },
        ] }),
        call('write_file', { path: 'api.test.js', content: "console.log('  PASS: GET /health returns {ok: true}');\nconsole.log('All tests passed!');\n" }),
        call('bash', { command: 'node api.test.js' }),
        plainAnswer('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 6, autoContinue: false, metrics, verify: { enabled: false },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, 'Done.');
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.ok(!lines.some(line => line.includes('todo item(s) are still open')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('re-arms the verify nudge when a test file is written after it fired', async () => {
    // Live 2026-12-10: the T9 re-run got the "run your check" nudge
    // before any test file existed, spent it by writing http.test.js,
    // and then summarized without ever running it. Writing a test file
    // re-arms the nudge so the model gets a second chance to run it.
    // The todo_write first satisfies the plan gate so the first write
    // lands; the open todos do not block the verified finish.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-renudge-'));
    const metrics = {};
    const messages = codingMessages();
    try {
      const call = (name, args = {}) => ({
        text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
      });
      const replies = [
        call('todo_write', { items: [
          { content: 'Create server.js', status: 'pending' },
          { content: 'Run the tests', status: 'pending' },
        ] }),
        call('write_file', { path: 'server.js', content: 'module.exports = {};\n' }),
        plainAnswer('Done.'),
        call('write_file', { path: 'api.test.js', content: "console.log('  PASS: works');\nconsole.log('All tests passed!');\n" }),
        plainAnswer('Done.'),
        call('bash', { command: 'node api.test.js' }),
        plainAnswer('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 9, autoContinue: false, verbose: true, metrics, verify: { enabled: false }, qualityGates: true,
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, 'Done.');
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      const nudges = lines.filter((line) => line.includes('Changes have no passing check'));
      assert.equal(nudges.length, 2, 'the nudge fires once before the test exists and once after it is written');
      assert.ok(lines.some((line) => line.includes('A test file was written after the verify nudge')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('still asks for verification after reading a file that does not exist yet', async () => {
    // Live 2026-12-10: the T9 re-run read http/http.js before creating
    // it, the ENOENT latched blocked for the rest of the turn, and the
    // verify nudge never fired because it requires !blocked — the run
    // ended todos_open with no check ever run. A missing file is routine
    // exploration: the nudge must still fire and the run must still be
    // able to finish verified.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-missing-read-'));
    const metrics = {};
    const messages = codingMessages();
    try {
      const call = (name, args = {}) => ({
        text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
      });
      const replies = [
        call('todo_write', { items: [
          { content: 'Create server.js', status: 'pending' },
          { content: 'Run the tests', status: 'pending' },
        ] }),
        call('read_file', { path: 'server.js' }),
        call('write_file', { path: 'server.js', content: 'module.exports = {};\n' }),
        plainAnswer('Done.'),
        call('write_file', { path: 'api.test.js', content: "console.log('  PASS: works');\nconsole.log('All tests passed!');\n" }),
        plainAnswer('Done.'),
        call('bash', { command: 'node api.test.js' }),
        plainAnswer('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 10, autoContinue: false, metrics, verify: { enabled: false }, qualityGates: true,
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, 'Done.');
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.ok(lines.some((line) => line.includes('Changes have no passing check')), 'the verify nudge fires despite the earlier missing-file read');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('finishes as verified instead of re-reading files after a check passes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-postcheck-reads-'));
    const metrics = {};
    const messages = codingMessages();
    let calls = 0;
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({
        scripts: { test: `node -e "require('assert'); console.log('Test Suites: 1 passed, 1 total'); console.log('Tests: 4 passed, 4 total')"` },
      }));
      const call = (name, args = {}) => ({
        text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
      });
      const replies = [
        call('write_file', { path: 'todo.js', content: 'export const remove = () => true;' }),
        call('run_tests'),
        call('read_file', { path: 'todo.js' }),
        call('list_dir', { path: '.' }),
        call('read_file', { path: 'todo.js' }),
        call('grep', { pattern: 'remove', path: '.' }),
        call('read_file', { path: 'todo.js' }),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => { calls++; return replies.shift() ?? plainAnswer('Stopped.'); }, {}, {
          maxSteps: 10, autoContinue: false, metrics, verify: { enabled: false },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      // Live 2026-12-10: the T7 run passed its tests, then re-read files
      // six times until the 1500s budget died. The turn now nudges once,
      // then finishes as verified.
      assert.equal(calls, 5); // tightened Dec 16: nudge at 2, finish at 3
      assert.match(out ?? '', /project check passed/i);
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.ok(lines.some(line => line.includes('steps changed nothing; asking for the final summary')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps changes unverified when the check cannot launch, without a repair loop', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-check-launch-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root, async () => calls++ === 0 ? {
          text: '',
          toolCalls: [{ name: 'write_file', args: { path: 'todo.js', content: 'export const remove = () => true;' } }],
          assistantMessage: { role: 'assistant', content: '' },
        } : plainAnswer('Done.'), {}, {
          maxSteps: 5, autoContinue: false, metrics, sessionId: 'local-launch',
          verify: { enabled: true, approved: true, command: 'npm test' },
          verifyRunner: (_cmd, cwd) => run('exit 0', path.join(cwd, 'missing-workspace')),
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'verification_runner_error');
      assert.equal(metrics.verification, 'runner_error');
      assert.equal(calls, 2);
      assert.ok(lines.some(line => line.includes('Command not started')));
      assert.ok(!lines.some(line => line.includes('Done.')));
      assert.equal((await readTaskCheckpoint(root, 'local-launch')).stopReason, 'verification_runner_error');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps a failed project check open after the single repair prompt', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-still-failing-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root, async () => calls++ === 0
          ? { text: '', toolCalls: [{ name: 'bash', args: { command: 'npm test' } }], assistantMessage: { role: 'assistant', content: '' } }
          : plainAnswer('Done.'),
        {}, { maxSteps: 8, autoContinue: false, metrics, verify: { enabled: false, command: 'npm test' },
          toolRunner: async () => 'exit 1\nError: expected saved item' },
      ));
      assert.equal(out, null);
      assert.equal(calls, 3);
      assert.equal(lines.filter(line => line.includes('one repair attempt')).length, 1);
      assert.equal(metrics.stopReason, 'local_check_failed');
      assert.equal((await readTaskCheckpoint(root)).stopReason, 'local_check_failed');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('does not turn a denied or unrelated command into a project repair attempt', async () => {
    for (const [command, result] of [
      ['npm test', 'Declined by the user.'],
      ['npm test', 'exit 124\nTimed out'],
      ['node unrelated.mjs', 'exit 1\nCommand failed'],
    ]) {
      const root = await mkdtemp(path.join(os.tmpdir(), 'tc-no-check-repair-'));
      let calls = 0;
      try {
        const { lines } = await captureLog(() => turn(
          fakeModel, codingMessages(), null, root, async () => calls++ === 0
            ? { text: '', toolCalls: [{ name: 'bash', args: { command } }], assistantMessage: { role: 'assistant', content: '' } }
            : plainAnswer('Stopped.'),
          {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false, command: 'npm test' },
            toolRunner: async () => result },
        ));
        assert.ok(!lines.some(line => line.includes('one repair attempt')));
      } finally { await rm(root, { recursive: true, force: true }); }
    }
  });

  it('stops at once when the deadline is already spent, without calling the model', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-budget-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => { calls++; return plainAnswer('done'); },
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false }, metrics, deadlineMs: 0, now: () => 1000 },
      ));
      assert.equal(calls, 0, 'no model call starts after the deadline');
      assert.match(out, /^Not finished: the time budget ended before verification\./);
      assert.equal(metrics.stopReason, 'budget');
      assert.equal(metrics.budgetSpent, true);
      assert.ok(lines.some((l) => /Not finished: the time budget ended/.test(l)));
      const saved = await readTaskCheckpoint(root);
      assert.equal(saved?.stopReason, 'budget');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('stops on an aborted signal without a provider-failure box', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-abort-'));
    const metrics = {};
    let calls = 0;
    const ctl = new AbortController();
    ctl.abort();
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => { calls++; return plainAnswer('done'); },
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false }, metrics, abortSignal: ctl.signal },
      ));
      assert.equal(calls, 0);
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'cancelled');
      assert.ok(!lines.some((l) => l.includes('no provider answered')), 'a cancellation is not a provider failure');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('persists actual file-reading progress and announces a fallback model once', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-progress-'));
    const shown = [];
    try {
      await writeFile(path.join(root, 'sample.txt'), 'hello\n');
      const narrationController = createNarration({ stream: { write: text => shown.push(text) } });
      const responseRoute = { provider: 'llm7', id: 'fallback' };
      const msg = { role: 'assistant', content: '' };
      const replies = [
        { text: '', toolCalls: [{ name: 'read_file', args: { path: 'sample.txt' } }], assistantMessage: msg },
        plainAnswer('The file says hello.'),
      ];
      const { out } = await captureLog(() => turn(
        fakeModel, [{ role: 'user', content: 'Read sample.txt and tell me its contents.' }],
        null, root, async () => ({ ...replies.shift(), responseRoute }), {},
        { maxSteps: 4, autoContinue: false, verify: { enabled: false }, narrationController, verbose: true },
      ));
      assert.equal(out, 'The file says hello.');
      assert.equal(shown.filter(line => line.includes('[work] Using llm7/fallback')).length, 1);
      assert.ok(shown.some(line => line.includes('[work] Reading sample.txt')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('retries once when a coding turn ends with no file changed', async () => {
    // Two continuation nudges (existing) + one no-change retry, then the
    // plain no-implementation failure: the model gets a last chance to
    // actually edit, not an endless loop of claims.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-nochange-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => { calls++; return plainAnswer('Done. The remove command is implemented and tested.'); },
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false }, metrics, sessionId: 'long-task' },
      ));
      assert.equal(calls, 4, 'two continuations + one no-change retry + the final claim');
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'no_implementation_evidence');
      const saved = await readTaskCheckpoint(root, 'long-task');
      assert.equal(saved?.prompt, codingMessages().at(-1).content);
      assert.equal(saved?.stopReason, 'no_implementation_evidence');
      assert.equal(saved?.changed, false);
      assert.ok(lines.some(line => line.includes('I saved the work')));
      assert.equal(lines.filter(l => l.includes('asking it to act')).length, 1);
      assert.ok(!lines.some(l => l.includes('Continuing: task has unverified steps')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('saves inspection-only coding work as incomplete, not verified', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-inspection-checkpoint-'));
    const metrics = {};
    let calls = 0;
    try {
      await writeFile(path.join(root, 'todo.mjs'), 'export const items = [];\n');
      const { out } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => (++calls === 1
          ? { text: '', toolCalls: [{ name: 'read_file', args: { path: 'todo.mjs' } }],
            assistantMessage: { role: 'assistant', content: '' } }
          : plainAnswer('The remove command is implemented.')),
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false }, metrics, sessionId: 'inspection' },
      ));
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'no_change_evidence');
      const saved = await readTaskCheckpoint(root, 'inspection');
      assert.equal(saved?.prompt, codingMessages().at(-1).content);
      assert.equal(saved?.stopReason, 'no_change_evidence');
      assert.equal(saved?.inspected, true);
      assert.equal(saved?.changed, false);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a turn that only wrote the think plan still gets the no-change retry and fails plainly', async () => {
    // Live 2026-12-02: a --think run wrote only TODO.md, claimed step 1
    // done, and ended "unverified" instead of failing plainly. The plan
    // file is scaffolding, not implementation, so the retry must fire
    // for it and the turn must still fail.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-plan-only-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => {
          calls++;
          if (calls === 1) {
            return { text: '', toolCalls: [{ name: 'write_file', args: { path: 'TODO.md', content: '1. do the thing' } }], assistantMessage: { role: 'assistant', content: '' } };
          }
          return { text: 'Step 1 is done, moving on.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Step 1 is done, moving on.' } };
        },
        // A stubbed runner: the real write_file is approval-gated, and
        // the harness has no approval channel, so a real call would be
        // denied and the turn would end task_blocked instead.
        {}, { maxSteps: 24, autoContinue: false, verify: { enabled: false }, metrics, verbose: true, toolRunner: async (name) => (name === 'write_file' ? 'Wrote 4 lines (265 characters) to TODO.md.' : 'ok') },
      ));
      assert.equal(out, null, 'a plan is not an implementation');
      assert.equal(metrics.stopReason, 'no_implementation_evidence');
      assert.ok(lines.some((l) => l.includes('No file changed yet')), 'the firmer retry fired');
      assert.equal(calls, 5, 'plan write + 2 continuation nudges + 1 stall nudge on the "Step 1" claim + 1 no-change retry');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('hasImplementationChange ignores the think plan but counts real files', () => {
    assert.equal(hasImplementationChange(new Set(['TODO.md'])), false);
    assert.equal(hasImplementationChange(new Set(['docs/TODO.md'])), false);
    assert.equal(hasImplementationChange(new Set(['TODO.md', 'store.mjs'])), true);
    assert.equal(hasImplementationChange(new Set(['(project files)'])), true, 'a shell write of unknown target counts');
    assert.equal(hasImplementationChange(new Set()), false);
  });

  it('stops after six consecutive no-work steps instead of burning the budget', async () => {
    // Live 2026-12-02: 24 steps of task refusals and malformed todo
    // calls, killed after 1234s. The three call shapes rotate so the
    // identical-call loop detector stays out of it: this is the streak
    // guard's job alone. (A well-formed todo add DOES work, and a todo
    // call with no action silently reads the list, so the test uses a
    // genuinely unknown action for the malformed shape.)
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-streak-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => {
          calls++;
          const n = calls;
          const shapes = [
            { name: 'todo', args: { action: 'bogus', text: `step ${n}` } },
            { name: 'task', args: { prompt: `count lines, try ${n}` } },
            { name: 'nosuchtool', args: { n } },
          ];
          return { text: '', toolCalls: [shapes[(n - 1) % 3]], assistantMessage: { role: 'assistant', content: '' } };
        },
        {}, { maxSteps: 24, autoContinue: false, verify: { enabled: false }, metrics },
      ));
      assert.equal(calls, 6, 'warn at 3, stop at 6 — not the full 24-step budget');
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'repeated_failures');
      assert.ok(lines.some((l) => l.includes('last 3 steps all failed')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('parks (never destroys) an earlier checkpoint when the new turn is about something else', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-stale-'));
    try {
      await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, { prompt: 'add a remove command to the todo CLI', stopReason: 'step_budget' }));
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Explain the retry logic in fetch.mjs.' }],
        null, root,
        async () => plainAnswer('It waits between attempts.'),
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false } },
      ));
      assert.equal(out, 'It waits between attempts.');
      assert.ok(!lines.some((l) => l.includes('Found an unfinished task checkpoint')));
      assert.ok(lines.some((l) => l.includes('parked in this workspace')));
      assert.ok((await listOpenCheckpoints(root)).some((r) => r.prompt.includes('remove command')), 'the earlier unfinished task is parked (hash slot), resumable by its own prompt, never silently destroyed');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('still resumes a checkpoint when the new turn is about the same task', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-resume-'));
    try {
      await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, { prompt: 'add a remove command to the todo CLI', stopReason: 'step_budget' }));
      const { lines } = await captureLog(() => turn(
        fakeModel, codingMessages(), null, root,
        async () => plainAnswer('Done. The remove command is implemented and tested.'),
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false } },
      ));
      assert.ok(lines.some((l) => l.includes('[recovery]')));
      assert.ok(await readTaskCheckpoint(root), 'a relating checkpoint survives the turn');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps each named session’s checkpoint when all providers time out', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-session-'));
    try {
      const firstRequest = 'Add a remove command to the todo CLI';
      const secondRequest = 'Fix the markdown parser';
      await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, { prompt: firstRequest, stopReason: 'step_budget', sessionId: 'sess-A' }));
      const firstCheckpoint = await readTaskCheckpoint(root, 'sess-A');
      assert.ok(firstCheckpoint);
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: secondRequest }],
        null, root,
        async () => {
          throw new FailoverError('All providers timed out.', [
            { ok: false, provider: 'mock-a', modelId: 'model-a', latencyMs: 100, error: 'Provider timed out.' },
            { ok: false, provider: 'mock-b', modelId: 'model-b', latencyMs: 100, error: 'Provider timed out.' },
          ]);
        },
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false }, sessionId: 'sess-B' },
      ));
      assert.equal(out, null);
      assert.ok(!lines.some(line => line.includes('Found an unfinished task checkpoint')));
      assert.ok(lines.some(line => line.includes('I saved the work')));
      assert.deepEqual(await readTaskCheckpoint(root, 'sess-A'), firstCheckpoint);
      const secondCheckpoint = await readTaskCheckpoint(root, 'sess-B');
      assert.equal(secondCheckpoint?.prompt, secondRequest);
      assert.equal(secondCheckpoint?.stopReason, 'provider_error');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('preserves a named research task through repeated provider waits and continue turns', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-resume-research-'));
    const prompt = 'Compare public documentation for the example option and report the result.';
    const plan = [{ text: 'Read the API manual', done: false }];
    const sessionId = 'research-test';
    const remainingUrl = 'https://example.com/manual';
    const { ProviderWaitLimitError } = await import('../lib/timeouts.mjs');
    let savedSessions = 0;
    try {
      await writeTaskCheckpoint(root, checkpointSnapshot({ inspected: true, urls: [remainingUrl] },
        { prompt, stopReason: 'provider_wait_limit', sessionId, plan }));
      for (let i = 0; i < 2; i++) {
        const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'continue' }];
        await captureLog(() => turn(fakeModel, messages, null, root, async () => {
          assert.ok(messages.some(m => typeof m.content === 'string' &&
            m.content.includes('Request at that point: ' + prompt)));
          throw new ProviderWaitLimitError(1000);
        }, {}, { maxSteps: 2, sessionId, verify: { enabled: false },
          checkpoint: async () => { savedSessions++; } }));
        const saved = await readTaskCheckpoint(root, sessionId);
        assert.equal(saved?.prompt, prompt);
        assert.equal(saved?.stopReason, 'provider_wait_limit');
        assert.equal(saved?.inspected, true);
        assert.deepEqual(saved?.plan, plan);
        assert.deepEqual(saved?.remainingUrls, [remainingUrl]);
      }
      assert.equal(savedSessions, 2);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('rejects an uncited research file after two named-session interruptions', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-resume-citations-'));
    const request = 'Research the latest documentation with citations. Save it as research.md.';
    const sessionId = 'research-citations';
    const { ProviderWaitLimitError } = await import('../lib/timeouts.mjs');
    const messagesFor = (text) => [{ role: 'system', content: 'sys' }, { role: 'user', content: text }];
    const command = 'npm test';
    const options = (metrics = {}) => ({
      sessionId, maxSteps: 8, autoContinue: false, verify: { enabled: false, command }, metrics,
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    });
    const source = 'https://example.com/manufacturers-manual';
    try {
      await writeFile(path.join(root, 'package.json'), '{"scripts":{"test":"node --test fixture.test.mjs"}}\n');
      await writeFile(path.join(root, 'fixture.test.mjs'), 'export const passingFixture = true;\n');
      for (const text of [request, 'continue']) {
        await captureLog(() => turn(fakeModel, messagesFor(text), null, root, async () => {
          throw new ProviderWaitLimitError(1000);
        }, {}, options()));
        assert.equal((await readTaskCheckpoint(root, sessionId))?.prompt, request);
      }

      async function finish({ cited, status }) {
        seen = [];
        responder = () => new Response('The public manual explains the fixture.', { status });
        const actions = [
          ...(cited ? [{ name: 'fetch_url', args: { url: source } }] : []),
          { name: 'write_file', args: { path: 'research.md', content: cited ? 'Source: ' + source + '\n' : 'A report with no cited sources.\n' } },
          { name: 'run_tests', args: { command } },
        ];
        const metrics = {};
        const { out, lines } = await captureLog(() => turn(fakeModel, messagesFor('continue'), null, root, async () => {
          const action = actions.shift();
          if (!action) return plainAnswer('The research is finished.');
          return { text: '', toolCalls: [action], assistantMessage: { role: 'assistant', content: '' } };
        }, {}, options(metrics)));
        return { out, lines, reason: metrics.stopReason };
      }

      for (const scenario of [{ cited: false, status: 200 }, { cited: true, status: 404 }]) {
        const { out, reason, lines } = await finish(scenario);
        assert.equal(out, null);
        assert.equal(reason, 'output_file_uncited', lines.join('\n'));
        assert.ok(lines.some(line => line.includes('[citations]')));
        assert.equal((await readTaskCheckpoint(root, sessionId))?.outputFile, 'research.md');
      }

      const verified = await finish({ cited: true, status: 200 });
      assert.equal(verified.out, 'The research is finished.', verified.lines.join('\n'));
      assert.equal(verified.reason, 'verified_answer');
      assert.match(await readFile(path.join(root, 'research.md'), 'utf8'), /manufacturers-manual/);
      assert.equal(await readTaskCheckpoint(root, sessionId), null);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('small current-fact asks that need no live tool and plain chat answer directly in one call, without a citation gate', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-chat-facts-'));
    const messagesFor = (text) => [{ role: 'system', content: 'sys' }, { role: 'user', content: text }];
    const options = (metrics = {}) => ({
      maxSteps: 8, autoContinue: false, verify: { enabled: false }, metrics, qualityGates: true,
    });
    try {
      let plainCalls = 0;
      const plain = await captureLog(() => turn(
        fakeModel, messagesFor('Explain the event loop.'), null, root,
        async () => { plainCalls++; return plainAnswer('It runs callbacks when the stack is empty.'); },
        {}, options(),
      ));
      assert.equal(plain.out, 'It runs callbacks when the stack is empty.');
      assert.equal(plainCalls, 1);

      for (const [prompt, answer] of [
        ['What is the latest Node.js version?', 'The latest LTS version is 24.'],
        ['whats the weather today', 'I do not know your location; check a local weather service for today.'],
      ]) {
        let calls = 0;
        const metrics = {};
        const res = await captureLog(() => turn(
          fakeModel, messagesFor(prompt), null, root,
          async () => { calls++; return plainAnswer(answer); },
          {}, options(metrics),
        ));
        assert.equal(res.out, answer, prompt);
        assert.equal(calls, 1, prompt);
        assert.equal(metrics.stopReason, 'model_answer', prompt);
        assert.equal(metrics.plainChat, true, prompt);
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a sub-agent turn neither reads nor clears the parent checkpoint', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-subagent-'));
    try {
      await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, { prompt: 'add a remove command to the todo CLI', stopReason: 'step_budget' }));
      const { lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'count lines in the mjs files' }],
        null, root,
        async () => plainAnswer('40 lines.'),
        {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false }, isSubagent: true },
      ));
      assert.ok(!lines.some((l) => l.includes('Cleared a stale task checkpoint')));
      assert.ok(!lines.some((l) => l.includes('[recovery]')));
      assert.ok(await readTaskCheckpoint(root), 'the parent record survives the sub-agent turn');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('completeViaGateway throws terminal on an already-aborted signal without fetching', async () => {
    const before = seen.length;
    const ctl = new AbortController();
    ctl.abort();
    await assert.rejects(
      () => completeViaGateway('https://gw.example', fakeModel, [{ role: 'user', content: 'hi' }], null, { signal: ctl.signal }),
      (err) => err.terminal === true && err.aborted === true,
    );
    assert.equal(seen.length, before, 'no fetch is attempted after the abort');
  });

  it('isNoWorkToolResult tells stuck calls from debugging output', () => {
    assert.equal(isNoWorkToolResult('Unknown tool: todo'), true);
    assert.equal(isNoWorkToolResult('Unknown todo action. Use read, write, add, done or clear.'), true);
    assert.equal(isNoWorkToolResult('Sub-agents are not available in this session. Do the work yourself inline.'), true);
    assert.equal(isNoWorkToolResult('Error: boom'), true);
    assert.equal(isNoWorkToolResult('Declined by the user. Ask what they would prefer instead.'), true);
    assert.equal(isNoWorkToolResult('exit 1\n3 failed, 1 passed'), false, 'a failing test run is evidence, not a stuck call');
    assert.equal(isNoWorkToolResult('Wrote store.mjs'), false);
  });
});

describe('turn() — verify gate and auto-verify (Dec 11)', () => {
  const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const codingMessages = () => [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Add a remove command to the todo CLI' }];
  const plainAnswer = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  const call = (name, args = {}) => ({
    text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
  });
  const todoPlan = () => call('todo_write', { items: [
    { content: 'Create server.js', status: 'pending' },
    { content: 'Run the tests', status: 'pending' },
  ] });
  const todoDone = () => call('todo_write', { items: [
    { content: 'Create server.js', status: 'completed' },
    { content: 'Run the tests', status: 'completed' },
  ] });
  const toolRunner = (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true });

  it('distinguishes a passing milestone from a completed task at the provider wait limit', async () => {
    const { ProviderWaitLimitError } = await import('../lib/timeouts.mjs');
    for (const open of [true, false]) {
      const root = await mkdtemp(path.join(os.tmpdir(), 'tc-timeout-milestone-'));
      const items = [
        { content: 'Implement the formatter', status: 'completed' },
        { content: 'Document usage', status: open ? 'pending' : 'completed' },
      ];
      const command = 'npm test';
      const sessionId = 'formatter';
      const metrics = {};
      try {
        await writeFile(path.join(root, 'package.json'), '{"scripts":{"test":"node --test formatter.test.mjs"}}');
        await writeFile(path.join(root, 'formatter.test.mjs'),
          "import assert from 'node:assert/strict'; import { format } from './formatter.mjs'; assert.equal(format(' x '), 'x');");
        const replies = [
          call('todo_write', { items }),
          call('write_file', { path: 'formatter.mjs', content: 'export const format = value => value.trim();' }),
          call('bash', { command }),
        ];
        const messages = [{role:'user', content:'Implement the formatter and document usage.'}];
        const { out } = await captureLog(() => turn(fakeModel, messages, null, root, async () => {
          if (replies.length) return replies.shift();
          throw new ProviderWaitLimitError(1000);
        }, {}, { maxSteps: 8, sessionId, metrics, verify: {enabled: false, command}, toolRunner }));
        assert.equal(metrics.observedCheck, 'passed');
        if (open) {
          assert.equal(out, null);
          assert.equal(metrics.stopReason, 'provider_wait_limit');
          const saved = await readTaskCheckpoint(root, sessionId);
          assert.equal(saved?.stopReason, 'provider_wait_limit');
          assert.ok(saved.plan.some(s => s.text === 'Document usage' && !s.done));
        } else {
          assert.match(out, /project check passed/);
          assert.equal(metrics.stopReason, 'verified_answer');
        }
      } finally { await rm(root, { recursive: true, force: true }); }
    }
  });

  it('runs the syntax pre-check but does not call a syntax-only finish verified', async () => {
    // A syntax parse is not behavior evidence: it may be reported as a
    // syntax-only check, never as a verified finish.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-verify-gate-syntax-'));
    const metrics = {};
    const messages = codingMessages();
    try {
      const replies = [
        todoPlan(),
        call('write_file', { path: 'payment_handler.cjs', content: 'module.exports = { ok: true };\n' }),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 6, autoContinue: false, metrics, qualityGates: true, verify: { enabled: true },
          toolRunner,
        },
      ));
      assert.equal(out, null);
      assert.notEqual(metrics.stopReason, 'verified_answer');
      assert.notEqual(metrics.verification, 'passed');
      assert.ok(['syntax_only', 'unverified_changes', undefined].includes(metrics.verification), String(metrics.verification));
      assert.ok(lines.some((line) => line.includes('Syntax checked') || line.includes('Syntax check passed')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('sends a syntax failure back and stays unverified after a syntax-only pass', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-verify-gate-fix-'));
    const metrics = {};
    const messages = codingMessages();
    try {
      const replies = [
        todoPlan(),
        call('write_file', { path: 'server.js', content: 'export const x = ;\n' }),
        call('write_file', { path: 'server.js', content: 'export const x = 1;\n' }),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 8, autoContinue: false, metrics, qualityGates: true, verify: { enabled: true },
          toolRunner,
        },
      ));
      assert.equal(out, null);
      assert.notEqual(metrics.stopReason, 'verified_answer');
      assert.notEqual(metrics.verification, 'passed');
      assert.ok(messages.some((m) => /write gate blocked server\.js.*syntax/i.test(String(m.content))), 'the syntax failure was blocked before landing');
      assert.ok(!(await readFile(path.join(root, 'server.js'), 'utf8')).includes('const x = ;'), 'broken syntax never landed');
      assert.ok(lines.some((line) => line.includes('Syntax checked') || line.includes('Syntax check passed')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('runs a configured project check without the approval prompt (auto-verify bypass)', async () => {
    // rl is null here: without the bypass, approve() would throw and the
    // turn would end in an error instead of verifying.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-verify-gate-cmd-'));
    const metrics = {};
    const messages = codingMessages();
    let checks = 0;
    try {
      const replies = [
        todoPlan(),
        call('write_file', { path: 'payment_handler.cjs', content: 'module.exports = { ok: true };\n' }),
        todoDone(),
        plainAnswer('Done.'),
      ];
      const { out } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 6, autoContinue: false, metrics, qualityGates: true,
          verify: { enabled: true, approved: false, command: 'npm test' },
          verifyRunner: async () => { checks += 1; return 'exit 0\n4 passed'; },
          toolRunner,
        },
      ));
      assert.equal(out, 'Done.');
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.equal(checks, 1, 'the configured check ran exactly once');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('obvious check still runs after last edit even when verify is off (.cjs, J phone)', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-verify-gate-off-'));
    const metrics = {};
    const messages = codingMessages();
    try {
      const replies = [
        todoPlan(),
        call('write_file', { path: 'payment_handler.cjs', content: 'module.exports = { ok: true };\n' }),
        todoDone(),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 6, autoContinue: false, metrics, qualityGates: true, verify: { enabled: false },
          toolRunner,
        },
      ));
      assert.equal(out, 'Done.');
      assert.notEqual(metrics.stopReason, 'verified_answer');
      assert.notEqual(metrics.verification, 'passed');
      assert.ok(lines.some((line) => line.includes('node --check payment_handler.cjs')), lines.join('\n'));
      assert.ok(!lines.some((line) => line.includes('Verified: nothing')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('caps the stage nudge at two and then falls through to unverified_changes', async () => {
    // Non-JS changes have nothing the syntax pre-check can run on, so
    // the gate can only nudge; the run must stay bounded, not loop.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-verify-gate-cap-'));
    const metrics = {};
    const messages = codingMessages();
    let calls = 0;
    try {
      const replies = [
        todoPlan(),
        call('write_file', { path: 'notes.md', content: '# notes\n' }),
        todoDone(),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => { calls += 1; return replies.shift() ?? plainAnswer('Stopped.'); }, {}, {
          maxSteps: 10, autoContinue: false, metrics, qualityGates: true, verify: { enabled: true },
          toolRunner,
        },
      ));
      assert.equal(out, 'Done.');
      assert.equal(metrics.stopReason, 'unverified_changes');
      assert.equal(lines.filter((line) => line.includes('[stages]')).length, 2, 'exactly two stage nudges');
      assert.ok(calls <= 8, `bounded model calls, got ${calls}`);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('resolveOneShotSession()', () => {
  it('returns an ephemeral session with no id when no --session is given', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-oneshot-'));
    try {
      const store = new SessionStore(dir);
      const session = await resolveOneShotSession(store, undefined);
      assert.equal(session.meta.id, null);
      assert.deepEqual(session.messages, []);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('wraps a freshly created session in { meta, messages } when the id is new', async () => {
    // Regression: store.create returns the bare meta record, and the old
    // one-shot wiring assigned it as the whole session, so persist()
    // crashed on session.meta.id before the first model call.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-oneshot-'));
    try {
      const store = new SessionStore(dir);
      const session = await resolveOneShotSession(store, 'never-saved');
      assert.equal(typeof session.meta.id, 'string');
      assert.ok(session.meta.id.length > 0);
      assert.deepEqual(session.messages, []);
      // And the created session is loadable by its real id.
      const reloaded = await store.load(session.meta.id);
      assert.equal(reloaded.meta.id, session.meta.id);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('keeps the requested id when creating a fresh session', async () => {
    // Regression (round 3): --session r3-dogfood-1 saved under a random id,
    // so resuming by the requested id found nothing and the run's work was
    // orphaned under an id nobody asked for.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-oneshot-'));
    try {
      const store = new SessionStore(dir);
      const session = await resolveOneShotSession(store, 'r3-dogfood-1');
      assert.equal(session.meta.id, 'r3-dogfood-1');
      const reloaded = await store.load('r3-dogfood-1');
      assert.equal(reloaded.meta.id, 'r3-dogfood-1');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('loads an existing session instead of creating one', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-oneshot-'));
    try {
      const store = new SessionStore(dir);
      const meta = await store.create('kept');
      await store.save(meta.id, [{ role: 'user', content: 'hi' }]);
      const session = await resolveOneShotSession(store, meta.id);
      assert.equal(session.meta.id, meta.id);
      assert.deepEqual(session.messages, [{ role: 'user', content: 'hi' }]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

describe('runFailoverTurn()', () => {
  const messages = [{ role: 'user', content: 'hi' }];

  it('returns the chosen model\'s reply first try, with no chain line', async () => {
    const chosen = M('a', 'kilo');
    const models = [chosen, M('b', 'llm7')];
    const { out, lines } = await captureLog(() =>
      runFailoverTurn(chosen, models, messages, new FailureTracker(), async (m) => replyFor(m), new Set()));
    assert.equal(out.text, 'from a');
    assert.equal(lines.filter((l) => l.includes('[chain]')).length, 0);
  });

  it('walks to the next model when the chosen one fails and names the real winner', async () => {
    const chosen = M('a', 'kilo');
    const models = [chosen, M('b', 'llm7')];
    const failures = [];
    const { out, lines } = await captureLog(() =>
      runFailoverTurn(chosen, models, messages, new FailureTracker(), async (m) => {
        if (m.id === 'a') throw new Error('kilo down');
        return replyFor(m);
      }, new Set(), { onFailure: (a) => failures.push(a) }));
    assert.equal(out.text, 'from b');
    assert.deepEqual(out.responseRoute, { id: 'b', provider: 'llm7', source: 'direct' });
    // Default screen keeps the noisy failure chain out, but must honestly
    // name the route that actually answered (finding 3).
    const routes = lines.filter((l) => /\[chain\]|\[quota\]|\[route\]/.test(l));
    assert.equal(routes.filter((l) => /\[chain\]|\[quota\]/.test(l)).length, 0, lines.join('\n'));
    assert.equal(routes.filter((l) => /\[route\] answered by/.test(l)).length, 1, lines.join('\n'));
    assert.match(routes[0], /answered by llm7\/b/);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].provider, 'kilo');
  });

  it('verbose shows the failed route safely and the winner as they happen', async () => {
    const chosen = M('a', 'kilo');
    const models = [chosen, M('b', 'llm7')];
    const { out, lines } = await captureLog(() =>
      runFailoverTurn(chosen, models, messages, new FailureTracker(), async (m) => {
        if (m.id === 'a') throw new Error('HTTP 403: echoed credential EXAMPLE-PRIVATE-VALUE');
        return replyFor(m);
      }, new Set(), { verbose: true }));
    assert.equal(out.text, 'from b');
    const chain = lines.filter((l) => l.includes('[chain]'));
    assert.equal(chain.length, 2);
    assert.match(chain[0], /kilo: auth\/access \(HTTP 403\).*trying the next route/);
    assert.doesNotMatch(lines.join('\n'), /EXAMPLE-PRIVATE-VALUE|echoed credential/);
    assert.match(chain[1], /answered by llm7\/b/);
  });

  it('still prints the answered-by line when reportWinnerInTurn is requested', async () => {
    const chosen = M('a', 'kilo');
    const other = M('b', 'llm7');
    const { out, lines } = await captureLog(() =>
      runFailoverTurn(chosen, [chosen, other], messages, null, async m => {
        if (m.id === chosen.id) throw new Error('kilo down');
        return replyFor(m);
      }, new Set(), { reportWinnerInTurn: true }));
    assert.equal(out.responseRoute.id, other.id);
    const winners = lines.filter(l => l.includes('answered by'));
    assert.equal(winners.length, 1, lines.join('\n'));
    assert.match(winners[0], /answered by llm7\/b/);
  });

  it('forwards route events so narration follows the walk', async () => {
    const chosen = M('a', 'kilo');
    const models = [chosen, M('b', 'llm7')];
    const events = [];
    const { out } = await captureLog(() =>
      runFailoverTurn(chosen, models, messages, new FailureTracker(), async (m) => {
        if (m.id === 'a') throw new Error('kilo down');
        return replyFor(m);
      }, new Set(), { onEvent: (e) => events.push(e) }));
    assert.equal(out.text, 'from b');
    assert.deepEqual(events.map((e) => e.type), ['route-start', 'route-failed', 'route-start']);
    assert.equal(events[0].modelId, 'a');
    assert.equal(events[2].modelId, 'b');
  });

  it('throws FailoverError when every candidate fails', async () => {
    const chosen = M('a', 'kilo');
    const models = [chosen, M('b', 'llm7')];
    await captureLog(() => assert.rejects(
      runFailoverTurn(chosen, models, messages, new FailureTracker(), async () => {
        throw new Error('all down');
      }, new Set()),
      (err) => err instanceof FailoverError,
    ));
  });
});

describe('completeViaGateway() — tool-call shape normalisation', () => {
  const model = M('any', 'horde');
  const messages = [{ role: 'user', content: 'hi' }];

  it('normalises OpenAI-shaped tool calls to { name, args }', async () => {
    responder = () => jsonRes({
      text: '',
      toolCalls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'a.txt', content: 'hi\n' }) } }],
      assistantMessage: { role: 'assistant', content: '' },
    });
    const reply = await completeViaGateway('https://gw.example.com', model, messages, null);
    assert.deepEqual(reply.toolCalls, [{ id: 'c1', name: 'write_file', args: { path: 'a.txt', content: 'hi\n' } }]);
  });

  it('passes through { name, args } calls and neuters malformed ones', async () => {
    responder = () => jsonRes({
      text: '',
      toolCalls: [
        { id: 'c2', name: 'read_file', args: { path: 'b.txt' } },
        { id: 'c3' },
        null,
      ],
      assistantMessage: { role: 'assistant', content: '' },
    });
    const reply = await completeViaGateway('https://gw.example.com', model, messages, null);
    // The malformed call gets a synthesized id so the no-work result the
    // loop appends for it pairs instead of orphaning.
    assert.deepEqual(reply.toolCalls, [
      { id: 'c2', name: 'read_file', args: { path: 'b.txt' } },
      { id: 'c3', name: '', args: {} },
      { id: 'call_2', name: '', args: {} },
    ]);
    assert.deepEqual(reply.assistantMessage.tool_calls.map((c) => c.id), ['c2', 'c3', 'call_2']);
  });
});

describe('turn() — one-shot answer printed once', () => {
  const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const chat = () => [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Reply with exactly: pong' },
  ];
  const textReply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });

  async function run(replies, agent = {}, prompt = null) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-oneshot-answer-'));
    const queue = [...replies];
    const metrics = {};
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel, prompt ? [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }] : chat(), null, root,
        async () => queue.shift(),
        {},
        { maxSteps: 4, autoContinue: false, verify: { enabled: false }, metrics, ...agent },
      ));
      return { out, lines, metrics };
    } finally { await rm(root, { recursive: true, force: true }); }
  }

  it('holds the final answer for the caller instead of printing it to the progress stream', async () => {
    // Live Dec 15-16: -p pong printed twice on a merged terminal, once
    // via console.log (redirected to stderr) and once on stdout.
    const { out, lines, metrics } = await run([textReply('pong')], { oneShot: true });
    assert.equal(out, 'pong');
    assert.ok(!lines.some((line) => line.includes('pong')), 'final answer must not print inside the turn');
    assert.equal(metrics.suppressedAnswer, 'pong');
  });

  it('still prints the final answer in an interactive turn', async () => {
    const { out, lines } = await run([textReply('pong')]);
    assert.equal(out, 'pong');
    assert.ok(lines.some((line) => line.includes('pong')));
  });

  it('still prints each autopilot cycle answer as progress', async () => {
    const { out, lines } = await run([textReply('pong')], { oneShot: true, autopilot: true });
    assert.equal(out, 'pong');
    assert.ok(lines.some((line) => line.includes('pong')));
  });

  it('prints tool-step preamble as progress but holds the final answer', async () => {
    const preamble = {
      text: 'Looking first.',
      toolCalls: [{ name: 'list_dir', args: { path: '.' } }],
      assistantMessage: { role: 'assistant', content: 'Looking first.' },
    };
    const { out, lines } = await run([preamble, textReply('pong')], { oneShot: true }, 'List the files here and tell me what you see');
    assert.equal(out, 'pong');
    assert.ok(lines.some((line) => line.includes('Looking first.')), 'preamble is progress');
    // The full report echoes the prompt verbatim (which names pong);
    // outside that one report block the answer itself stays held.
    assert.ok(!lines.some((line) => !line.includes('# Full task report') && !line.includes('Your prompt') && line.includes('pong')), 'final answer held for stdout');
  });

  it('returns a refusal-like reply unchanged as the model answer', async () => {
    for (const text of ["I can't help with that.", "I'm sorry, but I cannot assist."]) {
      const { out, metrics } = await run([textReply(text)], { oneShot: true }, 'List the files here and tell me what you see');
      assert.equal(out, text);
      assert.equal(metrics.refusalAnswer, undefined);
    }
  });
});

describe('screen narration shows work, not provider plumbing', () => {
  const churn = (onProviderEvent) => {
    // Failures, skips, parks, queues, retries: the full plumbing stream.
    onProviderEvent({ type: 'route-start', provider: 'horde', modelId: 'model-a', phase: 'first', attempt: 1, total: 6, etaSeconds: 120, queued: 9, routeTimeoutMs: 120_000 });
    onProviderEvent({ type: 'provider-status', provider: 'horde', modelId: 'model-a', status: 'submitted', budgetMs: 120_000 });
    onProviderEvent({ type: 'provider-status', provider: 'horde', modelId: 'model-a', status: 'queued', queuePosition: 8, waitSeconds: 90, budgetMs: 120_000, remainingMs: 60_000 });
    onProviderEvent({ type: 'route-failed', provider: 'horde', modelId: 'model-a', error: 'queue timed out', latencyMs: 120_000 });
    onProviderEvent({ type: 'route-skipped', provider: 'horde', modelId: 'model-b', reason: 'quota' });
    onProviderEvent({ type: 'route-start', provider: 'kilo', modelId: 'model-c', phase: 'first', attempt: 3, total: 6 });
    onProviderEvent({ type: 'retry', provider: 'kilo', modelId: 'model-c', reason: 'rate limited', delayMs: 5_000, attempt: 1, maxAttempts: 3 });
    onProviderEvent({ type: 'second-pass', count: 4, resumeCount: 1 });
    onProviderEvent({ type: 'chain-retry', summary: 'timeout: 3', delayMs: 10_000, retry: 1, maxRetries: 2 });
    onProviderEvent({ type: 'gateway-fallback', message: 'connection unavailable', summary: 'timeout: 3' });
    onProviderEvent({ type: 'catalogue-refresh' });
  };
  const runScripted = async (verbose, churnFn = churn, extraTurnOpts = {}) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-narration-work-'));
    const shown = [];
    try {
      const narrationController = createNarration({ stream: { write: (t) => shown.push(t) } });
      const replies = [
        { text: '', toolCalls: [{ name: 'todo_write', args: { items: [
          { content: 'writing the note', status: 'in_progress' },
          { content: 'check the note', status: 'pending' },
        ] } }], assistantMessage: { role: 'assistant', content: '' } },
        { text: '', toolCalls: [{ name: 'write_file', args: { path: 'note.txt', content: 'hello\n' } }],
          assistantMessage: { role: 'assistant', content: '' }, responseRoute: { provider: 'llm7', id: 'fallback' } },
        { text: '', toolCalls: [{ name: 'todo_write', args: { items: [
          { content: 'writing the note', status: 'completed' },
          { content: 'check the note', status: 'completed' },
        ] } }], assistantMessage: { role: 'assistant', content: '' } },
        { text: 'Note written.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Note written.' } },
      ];
      const { out, lines } = await captureLog(() => turn(
        { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' },
        [{ role: 'user', content: 'Write note.txt with hello, then check it exists.' }],
        null, root,
        async ({ onProviderEvent }) => { churnFn(onProviderEvent); return replies.shift(); },
        {}, { maxSteps: 6, autoContinue: false, verify: { enabled: false }, narrationController, verbose, ...extraTurnOpts },
      ));
      return { out, screen: shown.join('') + '\n' + lines.join('\n') };
    } finally { await rm(root, { recursive: true, force: true }); }
  };

  it('default: goal, plan step and work; none of the plumbing wording', async () => {
    const { out, screen } = await runScripted(false);
    assert.equal(out, 'Note written.');
    assert.match(screen, /\[work\] Goal: Write note\.txt/);
    assert.match(screen, /Plan: 0 of 2 done · now: writing the note/);
    assert.match(screen, /\[work\] Writing note\.txt/);
    assert.match(screen, /\[work\] Changed: note\.txt/);
    assert.equal((screen.match(/\[switch\] Previous model failed; switching to the next model and continuing from the saved checkpoint\./g) || []).length, 4, 'one plain line per route switch');
    // Round 30 job 1: each step has one route line at normal verbosity.
    assert.match(screen, /\[route\] step 1: answered by .* wait 0\.\d+s/);
    const withoutRouteLines = screen.split('\n').filter((line) => !/\[route\] step \d+:/.test(line)).join('\n');
    assert.doesNotMatch(withoutRouteLines,
      /Trying |Skipping|skipped|parked|queue|Horde|gateway|route \d|route limit|total wait limit|retrying|re-walk|model-a|model-b|model-c|Using llm7|\[chain\]|\[quota\]|\[provider\]|\[proxy\]|Refreshing the model list|Worker is generating|Waiting in Horde|eta about|budget/i,
      withoutRouteLines);
    assert.doesNotMatch(screen, /\x1b\[2J|\x1b\[3J|\x1b\[2K|\x1b\[\?1049/);
  });

  it('verbose: the plumbing stream is all there', async () => {
    const { out, screen } = await runScripted(true);
    assert.equal(out, 'Note written.');
    assert.match(screen, /Goal: Write note\.txt/);
    assert.match(screen, /Trying kilo\/model-c next/);
    assert.match(screen, /Skipping quota-blocked routes/);
    assert.match(screen, /Queued on Horde for horde\/model-a; queue budget/);
    assert.match(screen, /Using llm7\/fallback/);
  });

  it('default: work status says plainly when a model is skipped because its queue is too long', async () => {
    const workStatus = createWorkStatus({ goal: 'Write note.txt with hello, then check it exists.' });
    const seenStatus = [];
    const waiting = workStatus.waiting.bind(workStatus);
    workStatus.waiting = (reason, opts) => {
      const out = waiting(reason, opts);
      if (/queue is too long/i.test(reason)) seenStatus.push(workStatus.lines().join('\n'));
      return out;
    };
    const { out } = await runScripted(false, (onProviderEvent) => {
      onProviderEvent({
        type: 'route-skipped', provider: 'horde', modelId: 'busy-heretic-31B',
        reason: 'horde-queue-too-long', reasonText: 'queue too long: 900 queued jobs (limit 100)',
      });
    }, { workStatus });
    assert.equal(out, 'Note written.');
    assert.ok(seenStatus.length > 0, 'work status was updated for the long-queue skip');
    assert.match(seenStatus[0], /skipping horde\/busy-heretic-31B because its queue is too long/);
  });
});

describe('reliability: never dies silently (2026-12-17)', () => {
  const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const tool = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
  const prose = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });

  it('a passing check concludes verified even when providers then die', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-verified-death-'));
    const metrics = {};
    const replies = [
      tool('write_file', { path: 'st.py', content: 'print("ok")\n' }),
      tool('bash', { command: 'python3 st.py' }),
      new FailoverError('all down', [{ ok: false, provider: 'kilo', modelId: 'x', error: 'HTTP 503', latencyMs: 5 }]),
    ];
    try {
      const { out, lines } = await captureLog(() => turn(fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'fix the python script st.py and run its check' }],
        null, root, async () => { const r = replies.shift(); if (r instanceof Error) throw r; return r; },
        {}, { maxSteps: 6, autoContinue: false, metrics, qualityGates: true,
          verify: { enabled: true, command: 'python3 st.py', approved: true } }));
      assert.match(out ?? '', /Done\. A project check passed/);
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.equal(metrics.unverified, undefined);
      assert.ok(!lines.some((l) => /not verified/i.test(l)), lines.join('\n'));
      assert.equal(await readTaskCheckpoint(root), null, 'verified conclusion clears the checkpoint');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('an edit after a passing check shows no not-verified wording and ends verified after the auto-rerun', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-pending-check-'));
    const metrics = {};
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node unit.mjs' } }));
      await writeFile(path.join(root, 'unit.mjs'), "import assert from 'node:assert/strict'; import { add } from './math.mjs'; assert.equal(add(2, 3), 5);\n");
      const replies = [
        tool('write_file', { path: 'math.mjs', content: 'export const add = (a, b) => a + b;\n' }),
        tool('run_tests', { command: 'npm test' }),
        tool('write_file', { path: 'math.mjs', content: '// arithmetic\nexport const add = (a, b) => a + b;\n' }),
        prose('Done.'),
        prose('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'fix the arithmetic module and run the tests' }],
        null, root, async () => replies.shift() ?? prose('Done.'),
        {}, { maxSteps: 8, autoContinue: false, metrics, qualityGates: true,
          verify: { enabled: true, command: 'npm test', approved: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }) }));
      assert.equal(metrics.stopReason, 'verified_answer', lines.join('\n'));
      assert.equal(metrics.verification, 'passed');
      assert.ok(out);
      assert.ok(!lines.some((l) => /not verified|unverified/i.test(l)), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a paygate-style Python project with only py_compile ends unverified, not falsely verified', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-paygate-'));
    const metrics = {};
    const replies = [
      tool('write_file', { path: 'config.py', content: 'PRICE = 10\n' }),
      tool('write_file', { path: 'st.py', content: 'from config import PRICE\nprint(PRICE)\n' }),
      prose('Done, both files written.'),
      prose('Done, both files written.'),
    ];
    try {
      const { lines } = await captureLog(() => turn(fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'create the paygate python script with config.py and st.py' }],
        null, root, async () => replies.shift() ?? prose('Done.'),
        {}, { maxSteps: 8, autoContinue: false, metrics, qualityGates: true,
          verify: { enabled: true, command: null, approved: false } }));
      assert.notEqual(metrics.stopReason, 'verified_answer', lines.join('\n'));
      assert.notEqual(metrics.verification, 'passed');
      assert.ok(lines.some((l) => /only a syntax check|Check pending/i.test(l)), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a stateless wipeout before any tool work still checkpoints with exact unverified state', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-stateless-wipe-'));
    const metrics = {};
    try {
      const { out } = await captureLog(() => turn(fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'fix the python script st.py and run its check' }],
        null, root,
        async () => { throw new FailoverError('all down', [{ ok: false, provider: 'kilo', modelId: 'x', error: 'timeout', latencyMs: 5 }]); },
        {}, { maxSteps: 4, autoContinue: false, metrics, statelessOneShot: true, oneShot: true,
          verify: { enabled: true, command: 'python3 -m py_compile st.py' } }));
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'provider_error');
      assert.equal(metrics.unverified.check, 'python3 -m py_compile st.py');
      assert.match(metrics.unverified.reason, /every provider route failed/);
      assert.match(metrics.unverified.nextStep, /resume/);
      const saved = await readTaskCheckpoint(root);
      assert.equal(saved?.stopReason, 'provider_error');
      assert.deepEqual(saved?.unverified, metrics.unverified);
      assert.match(saved?.prompt ?? '', /st\.py/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
