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
import { classifyChatIntent, exactReplyText } from '../lib/chat-intent.mjs';
import { classifyTaskRoute } from '../lib/task-routing.mjs';
import { hasTaskReport } from '../lib/task-report.mjs';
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

  it('classifies plain chat, never work', () => {
    for (const prompt of ['hello', 'thanks!', 'what is the event loop', 'How does DNS work?', 'I am tired']) {
      assert.equal(classifyChatIntent(prompt).chat, true, prompt);
    }
    for (const prompt of [
      'Create src/slugify.mjs exporting slugify(text)',
      'run the tests',
      'fix the bug in src/store.mjs',
      'what is the latest Node.js version',
      'how do I delete old.txt',
      'continue',
      'Research the current Node.js LTS and write research.md',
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
