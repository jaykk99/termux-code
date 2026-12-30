/**
 * Round 22 live-proof regression tests.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { completionState } from '../lib/completion-state.mjs';

const fakeModel = { id: 'fake-normal', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake normal' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

describe('round 22: complete non-coding answer stops in headless stateless one-shot', () => {
  it('a stateless one-shot complete answer ends done at the answer, no extra model step', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'r22-stateless-answer-'));
    const metrics = {};
    const prompt = 'Real read-only money check. Use the money tool (do not guess) and print exactly what the money tool returned. Say it is read-only.';
    const answer = 'The money tool returned status success and balance 153.279046. All reads were read-only. Done.';
    const replies = [
      call('search_tools', { query: 'money' }),
      plain(answer),
      plain('Extra loop reply.'),
    ];
    try {
      let calls = 0;
      const { out } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
        null,
        root,
        async () => { calls += 1; return replies.shift() ?? plain('Extra fallback.'); },
        {},
        {
          metrics, qualityGates: true, autoContinue: false, compactProgress: true,
          statelessOneShot: true, oneShot: true,
          verify: { enabled: false },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(calls, 2, 'complete answer ends the turn at once');
      assert.equal(metrics.stopReason, 'model_answer');
      assert.equal(metrics.answerComplete, true);
      assert.equal(completionState(metrics).state, 'verified');
      assert.match(out, /153\.279046/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
