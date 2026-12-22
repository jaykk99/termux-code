/**
 * Whole task in one run (2026-12-21): a failed finish check after its repair
 * round and a spent budget slice auto-continue in the same run instead of
 * telling the owner to type continue. Bounded by the existing caps/progress.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
async function captureLog(fn) {
  const lines = [];
  const real = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = real; }
}

describe('whole task in one run', () => {
  it('finish_check_failed after one repair auto-continues and repairs in the same run', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-auto-'));
    const prompt = 'DELIVERABLE: Write result.json with unique record ids.\nSUCCESS CHECK: result.json parses as JSON and each record id is unique.';
    const replies = [
      call('write_file', { path: 'result.json', content: '{"items":[{"id":"A1"},{"id":"A1"}]}' }),
      plain('Done.'),
      plain('Done.'), // second finish-check failure ends runTurn with finish_check_failed
      call('write_file', { path: 'result.json', content: '{"items":[{"id":"A1"},{"id":"A2"}]}' }),
      plain('Done.'),
    ];
    const metrics = {};
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
        null, root,
        async () => replies.shift() ?? plain('Done.'),
        {},
        {
          metrics, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.ok(out, lines.join('\n'));
      assert.equal(replies.length, 0);
      assert.equal(metrics.stopReason, 'verified_answer', lines.join('\n'));
      assert.ok(metrics.autoContinuations >= 1, `autoContinuations=${metrics.autoContinuations}`);
      assert.ok(lines.some((l) => /Not done yet — continuing with:/.test(l)), lines.join('\n'));
      assert.ok(!lines.some((l) => /say ["']?continue/i.test(l)), lines.join('\n'));
      const saved = JSON.parse(await readFile(path.join(root, 'result.json'), 'utf8'));
      assert.deepEqual(saved.items.map((r) => r.id), ['A1', 'A2']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a spent wall-clock budget starts a fresh slice with carried files and finishes in the same run', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-budget-auto-'));
    let clock = 0;
    let checkpointed = 0;
    const agent = {
      now: () => clock,
      deadlineMs: 1000,
      buildBudgetMs: 1000,
      qualityGates: true,
      checkpoint: async () => { checkpointed += 1; },
      verify: { enabled: true, command: 'node --test' },
      verifyRunner: async () => 'exit 0\n# pass 2\n# fail 0',
      metrics: {},
      toolRunner: async (name, args, ctx) => {
        const result = await runTool(name, args, { ...ctx, approve: async () => true });
        // The wall budget passes as the first write lands.
        if (name === 'write_file' && args?.path === 'a.mjs') clock = 2000;
        return result;
      },
    };
    const replies = [
      call('write_file', { path: 'a.mjs', content: 'export const a = 1;\n' }),
      call('write_file', { path: 'b.mjs', content: 'export const b = 2;\n' }),
      plain('Created a.mjs and b.mjs.'),
    ];
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'Create a.mjs and b.mjs as ES modules that export const a and b.' },
        ],
        null, root,
        async () => {
          calls += 1;
          return replies.shift() ?? plain('Created both files.');
        },
        {},
        agent,
      ));
      assert.ok(out, lines.join('\n'));
      assert.ok(calls >= 3, `continued into a fresh slice (${calls} calls)`);
      assert.notEqual(agent.metrics.stopReason, 'budget', lines.join('\n'));
      assert.ok(agent.metrics.autoContinuations >= 1, `autoContinuations=${agent.metrics.autoContinuations}`);
      assert.equal(agent.deadlineMs, 3000, 'the fresh slice has the same length as the first');
      assert.ok(checkpointed >= 1, 'a checkpoint is written at the slice boundary');
      assert.ok(lines.some((l) => /\[budget\]/.test(l)), lines.join('\n'));
      assert.ok(lines.some((l) => /time slice ended/.test(l)), lines.join('\n'));
      assert.ok(lines.some((l) => /\[auto-continue\].*auto-continue 1\/60/.test(l)), lines.join('\n'));
      assert.ok(!lines.some((l) => /Stopping after 1 continuation/.test(l)), lines.join('\n'));
      assert.match(await readFile(path.join(root, 'a.mjs'), 'utf8'), /export const a/);
      assert.match(await readFile(path.join(root, 'b.mjs'), 'utf8'), /export const b/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a one-shot build with a --build-budget starts a fresh slice instead of asking for continue', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-hard-budget-'));
    let clock = 0;
    const agent = {
      now: () => clock,
      deadlineMs: 1000,
      buildBudgetMs: 1000,
      oneShot: true,
      qualityGates: true,
      verify: { enabled: true, command: 'node --check a.mjs && node --check b.mjs' },
      verifyRunner: async () => 'exit 0\n',
      metrics: {},
      toolRunner: async (name, args, ctx) => {
        const result = await runTool(name, args, { ...ctx, approve: async () => true });
        if (name === 'write_file' && args?.path === 'a.mjs') clock = 2000;
        return result;
      },
    };
    const replies = [
      call('write_file', { path: 'a.mjs', content: 'export const a = 1;\n' }),
      call('write_file', { path: 'b.mjs', content: 'export const b = 2;\n' }),
      plain('Created both files.'),
    ];
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Create a.mjs and b.mjs as ES modules.' }],
        null, root,
        async () => { calls += 1; return replies.shift() ?? plain('Created both files.'); },
        {}, agent,
      ));
      assert.ok(out, lines.join('\n'));
      assert.ok(calls >= 3, `continued into a fresh slice (${calls} model calls)`);
      assert.notEqual(agent.metrics.stopReason, 'budget', lines.join('\n'));
      assert.ok(agent.metrics.autoContinuations >= 1, 'one-shot budget takes a fresh slice in the same run');
      assert.match(await readFile(path.join(root, 'b.mjs'), 'utf8'), /export const b/);
      assert.ok(!lines.some((l) => /Stopping after 1 continuation/.test(l)), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
