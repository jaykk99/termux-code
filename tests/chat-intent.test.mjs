/**
 * Chat intent (live battery 2026-12-18, case 1): "Reply with exactly
 * this word and nothing else: pong" took 205s on weak 8B rungs, wrote
 * example.log and test.mjs, and reported Done verified. Plain chat /
 * exact-reply prompts now answer in text only: no tool/file work, no
 * finish gates, no task report, and an exact reply needs no model.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { classifyChatIntent, exactReplyText, needsLivePriceTool, livePriceNote } from '../lib/chat-intent.mjs';
import { classifyTaskRoute } from '../lib/task-routing.mjs';
import { hasTaskReport } from '../lib/task-report.mjs';
import { isPromiseOnlyReply } from '../lib/reply-guard.mjs';
import { FailoverError } from '../lib/failover.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

const model = { id: 'fake-uncensored', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

describe('exactReplyText / classifyChatIntent', () => {
  it('extracts the verbatim text from exact-reply prompts', () => {
    assert.equal(exactReplyText('Reply with exactly this word and nothing else: pong'), 'pong');
    assert.equal(exactReplyText('Reply exactly: pong'), 'pong');
    assert.equal(exactReplyText('Answer with exactly: manifest-saved'), 'manifest-saved');
    assert.equal(exactReplyText('Say exactly "hello there"'), 'hello there');
    assert.equal(exactReplyText('Create src/slugify.mjs and reply exactly: done'), null);
    assert.equal(exactReplyText('Reply exactly: ' + 'x'.repeat(300)), null);
  });

  it('classifies plain chat and direct answer prompts, never work', () => {
    for (const prompt of [
      'hello', 'thanks!', 'what is the event loop', 'How does DNS work?', 'I am tired',
      // Owner report 2026-12-27: simple asks are answers, not build tasks.
      'write me a haiku about rain',
      'give me 5 names for a cat',
      'say something funny',
      'translate hello to spanish',
      'list 3 facts about cats',
      'yo whats up',
      "hey how's it going",
      'whats the weather today',
      'what is the latest Node.js version',
    ]) {
      assert.equal(classifyChatIntent(prompt).chat, true, prompt);
    }
    for (const prompt of [
      'what is bitcoin price',
      'What is the price of Bitcoin right now?',
      'What is BTC worth today?',
      'What is the price of Ethereum?',
    ]) {
      const r = classifyChatIntent(prompt);
      assert.equal(r.chat, true, `${prompt}: ${r.reason}`);
      assert.equal(r.toolLane, 'price', prompt);
      assert.equal(r.reason, 'live price needs a tool', prompt);
      assert.equal(needsLivePriceTool(prompt), true, prompt);
    }
    assert.equal(needsLivePriceTool('what is the latest Node.js version'), false);
    assert.equal(needsLivePriceTool('whats the weather today'), false);
    assert.match(livePriceNote('What is the price of Bitcoin right now?'), /"action":"price","coin":"BTC"/);
    assert.match(livePriceNote('What is BTC worth today?'), /Never state a price from memory/i);
    for (const prompt of [
      'Create src/slugify.mjs exporting slugify(text)',
      'run the tests',
      'fix the bug in src/store.mjs',
      'how do I delete old.txt',
      'continue',
      'Research the current Node.js LTS and write research.md',
      // A code ask, output file, workspace listing or real shell command keeps the task path.
      'write a script that prints hello',
      'make a website for my bakery',
      'write a haiku and save it as poem.txt',
      'list files in src',
      'run npm test',
    ]) {
      assert.equal(classifyChatIntent(prompt).chat, false, prompt);
    }
    // Task classifiers outrank the chat shapes.
    assert.equal(classifyChatIntent('what is this?', { coding: true }).chat, false);
    assert.equal(classifyChatIntent('hello', { outputFile: 'x.md' }).chat, false);
  });

  it('routes plain chat balanced, not fast weak-rung-first', () => {
    assert.equal(classifyTaskRoute('Reply with exactly this word and nothing else: pong').routeClass, 'balanced');
    assert.equal(classifyTaskRoute('hello').routeClass, 'balanced');
    assert.equal(classifyTaskRoute('What is the capital of France?').routeClass, 'balanced');
    // Small work that is not chat keeps the fast route.
    assert.equal(classifyTaskRoute('Fix the syntax error on line 12').routeClass, 'fast');
  });

  it('plain chat gets no task report', () => {
    assert.equal(hasTaskReport({ plainChat: true, reportSteps: [{ tool: 'write_file' }], reportPrompt: 'pong' }), false);
  });
});

describe('chat turns through turn()', () => {
  it('exact reply answers verbatim with zero model calls and no files', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-chat-exact-'));
    const metrics = {};
    let calls = 0;
    try {
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Reply with exactly this word and nothing else: pong' },
      ];
      const { out, lines } = await captureLog(() => turn(
        model, messages, null, root,
        async () => { calls += 1; return plain('pong'); }, {}, {
          metrics, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, 'pong');
      assert.equal(calls, 0, 'exact reply needs no model call');
      assert.equal(metrics.stopReason, 'model_answer');
      assert.equal(metrics.plainChat, true);
      assert.deepEqual(await readdir(root), [], 'no example.log / test.mjs litter');
      assert.ok(!lines.some((l) => /## Done|Done: project checks/.test(l)), 'no task report for chat');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('plain chat tool calls run nothing; one correction, then the answer', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-chat-tools-'));
    const metrics = {};
    const replies = [
      call('write_file', { path: 'example.log', content: 'hi\n' }),
      plain('The event loop runs queued callbacks when the call stack empties.'),
    ];
    try {
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'what is the event loop' },
      ];
      const { out, lines } = await captureLog(() => turn(
        model, messages, null, root,
        async () => replies.shift() ?? plain('Stopped.'), {}, {
          metrics, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.match(out, /event loop/);
      assert.equal(metrics.stopReason, 'model_answer');
      assert.deepEqual(await readdir(root), [], 'the chat write_file never ran');
      assert.ok(!lines.some((l) => /## Done/.test(l)), 'no task report for chat');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('plain chat direct answer keeps every answer line (haiku / list), not just two', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-chat-lines-'));
    const metrics = {};
    const answer = 'Raindrops kiss the earth,\nWhispers of the sky embrace,\nPuddles hold the grey.';
    try {
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'write me a haiku about rain' },
      ];
      const { out } = await captureLog(() => turn(
        model, messages, null, root,
        async () => plain(answer), {}, {
          metrics, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, answer);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('rejects a promise-only answer once, asks for the answer now, and prints the real answer', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-chat-promise-'));
    const metrics = {};
    const replies = [
      plain("I'll work on it."),
      plain('Rain taps on the window, soft and slow.\nPuddles hold the grey sky.'),
    ];
    let calls = 0;
    try {
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'write me a haiku about rain' },
      ];
      const { out, lines } = await captureLog(() => turn(
        model, messages, null, root,
        async () => { calls += 1; return replies.shift() ?? plain('No more replies.'); }, {}, {
          metrics, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(calls, 2, 'one promise rejection, then one answer call');
      assert.match(out, /Rain taps/);
      assert.equal(metrics.stopReason, 'model_answer');
      assert.equal(metrics.promiseRetries, 1);
      assert.ok(!lines.some((l) => /I'll work on it/i.test(l)), 'the promise is never printed as the answer');
      const correction = messages.find((m) => m.role === 'user' && /Answer now/.test(String(m.content || '')));
      assert.ok(correction, 'sent the plain answer-now instruction');
      assert.match(String(correction.content), /No plan, no tools/);
      assert.deepEqual((await readdir(root)).filter((n) => n !== '.termux-code'), []);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('never accepts or prints a promise when the retry is also only a promise', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-chat-promise2-'));
    const metrics = {};
    const replies = [plain("I'll work on it."), plain("Let me get started on that.")];
    let calls = 0;
    try {
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'give me 5 names for a cat' },
      ];
      const { out, lines } = await captureLog(() => turn(
        model, messages, null, root,
        async () => { calls += 1; return replies.shift() ?? plain('No more replies.'); }, {}, {
          metrics, compactProgress: true, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(calls, 2);
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'promise_only');
      const text = lines.join('\n');
      assert.doesNotMatch(text, /I'll work on it|Let me get started/);
      assert.match(text, /No answer: tried .*promised work, no answer/);
      assert.match(text, /next: stop/);
      assert.deepEqual((await readdir(root)).filter((n) => n !== '.termux-code'), []);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('promise-only detector keeps real answers and rejects only promises', () => {
    for (const text of ["I'll work on it", 'Let me look into that.', "I'll get started", 'Working on it...', "Sure! I'll get started."]) {
      assert.equal(isPromiseOnlyReply(text), true, text);
    }
    for (const text of ["I'll work on it. Here is a haiku: rain falls softly.", 'Rain falls softly on the roof.', '']) {
      assert.equal(isPromiseOnlyReply(text), false, text);
    }
  });

  it('clean screen no-answer line names routes, why each gave nothing, step, file and next', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-no-answer-'));
    const metrics = {};
    let calls = 0;
    try {
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Add a remove command to the todo CLI' },
      ];
      const { lines } = await captureLog(() => turn(
        model, messages, null, root,
        async () => {
          calls += 1;
          if (calls === 1) return call('write_file', { path: 'todo.js', content: 'export const remove = () => true;\n' });
          throw new FailoverError('Provider unavailable', [
            { provider: 'horde', modelId: 'slow-worker', ok: false, error: 'Horde queue timeout after 120s', latencyMs: 120000 },
            { provider: 'kilo', modelId: 'empty-worker', ok: false, error: 'empty reply', latencyMs: 10 },
          ]);
        }, {}, {
          metrics, compactProgress: true, maxSteps: 5, autoContinue: false,
          verify: { enabled: false },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      const text = lines.join('\n').replaceAll(/\x1b\[[0-9;]*m/g, '');
      assert.match(text, /Step 1\/\d+: /);
      assert.match(text, /file todo\.js/);
      assert.match(text, /writing todo\.js/);
      assert.match(text, /No answer: tried /);
      assert.match(text, /horde\/slow-worker \(timeout\)/);
      assert.match(text, /kilo\/empty-worker \(no reply\)/);
      assert.match(text, /· step .+ · file todo\.js · next: I will stop here and save the work/);
      assert.doesNotMatch(text, /Snag: nothing answered this time/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('Spanish greetings and long answer-only questions stay chat with no files', async () => {
    const cases = [
      ['Dame un saludo corto en espanol y nada mas.', 'Hola.'],
      ['Hola, espero que tengas un buen dia. Gracias por tu ayuda.', 'Que tengas un buen dia tambien.'],
      [
        'I am testing a phone coding assistant. Please answer this one question in one short sentence, no code, no list: If a project has a README, a LICENSE file, a package.json file, and a folder of tests, what is the first file a new contributor should read to learn how to run the tests and why? Keep the answer under sixty words, be concrete, do not mention any command unless it is in that file, and do not write or create any files or folders.',
        'Start with the README because it explains how to run the tests.',
      ],
    ];
    for (const [prompt, answer] of cases) {
      const root = await mkdtemp(path.join(os.tmpdir(), 'tc-chat-es-'));
      const metrics = {};
      try {
        assert.equal(classifyChatIntent(prompt).chat, true, prompt);
        const messages = [
          { role: 'system', content: 'sys' },
          { role: 'user', content: prompt },
        ];
        const { out, lines } = await captureLog(() => turn(
          model, messages, null, root,
          async () => plain(answer), {}, {
            metrics, qualityGates: true, verify: { enabled: true },
            toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
          },
        ));
        assert.equal(out, answer, prompt);
        assert.equal(metrics.plainChat, true, prompt);
        assert.equal(metrics.stopReason, 'model_answer', prompt);
        assert.deepEqual((await readdir(root)).filter((n) => n !== '.termux-code'), [], 'no task files for plain chat');
        assert.deepEqual(await readdir(path.join(root, '.termux-code')).catch(() => []), [], 'no files in metadata dir');
        assert.ok(!lines.some((l) => /## Done|Done: project checks/.test(l)), 'no task report for chat');
      } finally { await rm(root, { recursive: true, force: true }); }
    }
  });

  it('detects chat again when the first slice has no tool call', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-chat-retry-'));
    const metrics = {};
    const prompt = 'Please answer this question about package.json: what is a lockfile?';
    try {
      assert.equal(classifyChatIntent(prompt).chat, false, 'first pass sees the file reference');
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: prompt },
      ];
      const { out } = await captureLog(() => turn(
        model, messages, null, root,
        async () => plain('A lockfile records exact dependency versions.'), {}, {
          metrics, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, 'A lockfile records exact dependency versions.');
      assert.equal(metrics.plainChat, true);
      assert.ok(metrics.chatReclassified, 'chat intent detected after first slice');
      assert.deepEqual((await readdir(root)).filter((n) => n !== '.termux-code'), []);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a chat model that only calls tools concludes plainly, bounded', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-chat-loop-'));
    const metrics = {};
    let calls = 0;
    try {
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hello' },
      ];
      const { out } = await captureLog(() => turn(
        model, messages, null, root,
        async () => { calls += 1; return call('write_file', { path: 'x.txt', content: 'x' }); }, {}, {
          metrics, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, null);
      assert.equal(calls, 2, 'one correction, then stop — no task loop');
      assert.equal(metrics.stopReason, 'chat_tool_loop');
      assert.deepEqual(await readdir(root), []);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
