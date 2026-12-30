/**
 * Round 21 honest finish regression tests.
 * - complete answer is terminal (no phantom verification loop)
 * - requested check runs once and ends done; repeats are not re-issued
 * - zero-model-step build is refused plainly, nothing written
 * - swarm measured on fake transports; losers stop after a winner
 * - auto failure line states per-route truth from real attempt data
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { taskRequestsCheck, claimRequestedCheck } from '../lib/terminal-finish.mjs';
import { measureSwarmMatrix, measureSwarmCase } from '../lib/swarm-bench.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { autoFailureTruthLine, autoRouteTruthStatus, autoUncensoredAllOutLines } from '../lib/auto-uncensored.mjs';

const BIN = fileURLToPath(new URL('../bin/termux-code.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const fakeModel = { id: 'fake-uncensored', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

async function runTurn(root, prompt, replies, metrics, extraAgent = {}) {
  let calls = 0;
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
  const { out, lines } = await captureLog(() => turn(
    fakeModel, messages, null, root,
    async () => { calls += 1; return replies.shift() ?? plain('Done.'); },
    {},
    {
      metrics, qualityGates: true, autoContinue: false, compactProgress: true,
      verify: { enabled: false },
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      ...extraAgent,
    },
  ));
  return { out, lines, calls };
}

describe('round 21 item 1: terminal finish after a complete answer', () => {
  it('a complete answer with no pending check ends done immediately, no re-verification step', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'r21-terminal-'));
    const metrics = {};
    const prompt = 'Check the local service status through the tool and report what it returns. Do not guess any value: call the status tool, then print exactly what the status tool returned, including every field and any source line it includes.';
    const answer = 'The status tool returned. I ran getStatus() and readStatus() and printed the results.';
    const replies = [
      call('search_tools', { query: 'balance' }),
      plain(answer),
      plain(answer),
    ];
    try {
      const { out, calls } = await runTurn(root, prompt, replies, metrics, {
        toolRunner: async (name) => (name === 'search_tools'
          ? 'No MCP tool matched "balance".'
          : runTool(name, {}, { approve: async () => true })),
      });
      assert.equal(calls, 2, 'complete answer ends the turn at once');
      assert.equal(metrics.stopReason, 'model_answer');
      assert.equal(metrics.completeAnswerNoCheck, true);
      assert.equal(completionState(metrics).state, 'verified');
      assert.match(out, /getStatus\(\)/);
      assert.equal(metrics.completeAnswerNoCheck, true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a task that explicitly asks for a test run runs it once and ends done', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'r21-check-once-'));
    const metrics = {};
    let verifyRuns = 0;
    const prompt = 'Create calc.mjs exporting add, then run the tests.';
    const replies = [
      call('write_file', { path: 'calc.mjs', content: 'export const add = (a, b) => a + b;\n' }),
      plain('Done. calc.mjs exports add.'),
    ];
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
      const { out, calls } = await runTurn(root, prompt, replies, metrics, {
        verifyRunner: async (command) => {
          verifyRuns += 1;
          assert.equal(command, 'npm test');
          return 'exit 0\nTests: 1 passed, 1 total\n';
        },
      });
      assert.equal(calls, 2, 'no model step is spent re-asking for the check');
      assert.equal(verifyRuns, 1, 'requested check runs exactly once');
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.equal(completionState(metrics).state, 'verified');
      assert.match(out, /Done\. calc\.mjs exports add\./);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a repeated identical verification request is not re-issued', async () => {
    const unitMetrics = {};
    assert.equal(taskRequestsCheck('Create x.mjs and run the tests.'), true);
    assert.equal(taskRequestsCheck('Real read-only money check. Use the money tool.'), false);
    assert.equal(claimRequestedCheck(unitMetrics, 'npm test'), true);
    assert.equal(claimRequestedCheck(unitMetrics, '  NPM   test  '), false);
    assert.equal(unitMetrics.requestedCheckRuns.length, 1);
    const metrics = {};
    const root = await mkdtemp(path.join(os.tmpdir(), 'r21-repeat-check-'));
    let verifyRuns = 0;
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
      const agent = {
        verifyRunner: async () => { verifyRuns += 1; return 'exit 0\nTests: 1 passed, 1 total\n'; },
      };
      const first = await runTurn(root, 'Create calc.mjs and run the tests.',
        [call('write_file', { path: 'calc.mjs', content: 'export const add = (a, b) => a + b;\n' }), plain('Done.')], metrics, agent);
      assert.equal(first.calls, 2);
      assert.equal(verifyRuns, 1);
      const second = await runTurn(root, 'Create calc.mjs and run the tests.', [plain('Done again.')], metrics, agent);
      assert.equal(second.calls, 1);
      assert.equal(verifyRuns, 1, 'already-passed check was not re-issued');
      assert.equal(metrics.stopReason, 'model_answer');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('round 21 item 2: no zero-model-step fake build', () => {
  it('one-shot build prompt with zero model steps says no model answer, writes no project, claims no build', async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), 'r21-nomodel-build-'));
    const home = path.join(temp, 'home');
    const root = path.join(temp, 'project');
    await fs.promises.mkdir(home, { recursive: true });
    await fs.promises.mkdir(root, { recursive: true });
    const prompt = 'Build a complete spreadsheet formula engine in Node ESM with tests, at least 1500 lines total. Files: src/lexer.mjs (tokenizer), src/parser.mjs (AST), src/evaluator.mjs (evaluate), src/sheet.mjs (cells), src/functions.mjs (library), src/cli.mjs (terminal), README.md. No external dependencies. Run the tests.';
    try {
      const out = spawnSync(process.execPath,
        [BIN, '--no-update-check', '-C', root, '-p', prompt],
        {
          encoding: 'utf8', timeout: 30_000,
          env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1', VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' },
        });
      const text = `${out.stdout || ''}\n${out.stderr || ''}`;
      assert.equal(out.status, 1, text);
      assert.match(text, /Could not get a model answer/i);
      assert.match(text, /zero model steps/i);
      assert.match(text, /no project files were written/i);
      assert.doesNotMatch(text, /^\s*Done:/m);
      const files = await readdir(root);
      assert.ok(!files.includes('src'), `project source was written: ${files.join(', ')}`);
      assert.ok(!files.includes('package.json'), `package.json was written: ${files.join(', ')}`);
      assert.ok(!files.includes('README.md'), `README.md was written: ${files.join(', ')}`);
    } finally { await rm(temp, { recursive: true, force: true }); }
  });
});

describe('round 21 item 3: measured swarm proof on local fake transports', () => {
  it('sequential vs swarm timings for 1 eligible, 2 of 3 capped, slow leader, all-fail', async () => {
    const rows = await measureSwarmMatrix();
    const by = Object.fromEntries(rows.map((r) => [r.kind, r]));
    for (const kind of ['one-eligible', 'two-of-three-capped', 'slow-leader', 'all-fail']) {
      assert.ok(by[kind], `missing scenario ${kind}`);
      assert.ok(by[kind].sequentialMs > 0);
      assert.ok(by[kind].swarmMs > 0);
    }
    assert.equal(by['one-eligible'].sequential.ok, true);
    assert.equal(by['one-eligible'].swarm.ok, true);
    assert.equal(by['one-eligible'].swarm.winner, 'kilo/a');
    assert.equal(by['two-of-three-capped'].swarm.ok, true);
    assert.equal(by['two-of-three-capped'].swarm.winner, 'kilo/recursive/flint-v1.1:free');
    assert.equal(by['slow-leader'].swarm.winner, 'llm7/fast-follower');
    assert.ok(by['slow-leader'].swarmMs < by['slow-leader'].sequentialMs - 80,
      `swarm ${by['slow-leader'].swarmMs}ms should beat sequential ${by['slow-leader'].sequentialMs}ms`);
    assert.equal(by['all-fail'].sequential.ok, false);
    assert.equal(by['all-fail'].swarm.ok, false);
    assert.ok(by['all-fail'].swarmMs <= by['all-fail'].sequentialMs + 40,
      `swarm all-fail ${by['all-fail'].swarmMs}ms vs sequential ${by['all-fail'].sequentialMs}ms`);
  });

  it('no loser route keeps running after a winner', async () => {
    const M = (id, provider) => ({ id, provider, auth: 'none', free: true, source: 'direct', label: `${id} uncensored`, params: 31, ctx: 32768 });
    const routes = [M('slow-a', 'kilo'), M('fast-b', 'llm7'), M('slow-c', 'groq')];
    let winnerReturnedAt = 0;
    const loserTicksAfterWin = new Set();
    const timers = [];
    const env = { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r21-losers-')), 'caps.json') };
    const out = await completeWithFailover(routes, [{ role: 'user', content: 'do the task' }], (model, _m, extra) => {
      if (model.id === 'fast-b') {
        return new Promise((resolve) => setTimeout(() => {
          winnerReturnedAt = performance.now();
          resolve({ text: 'fast wins', toolCalls: [], assistantMessage: { role: 'assistant', content: 'fast wins' } });
        }, 30));
      }
      return new Promise((resolve) => {
        const timer = setInterval(() => {
          if (winnerReturnedAt && performance.now() > winnerReturnedAt + 10) loserTicksAfterWin.add(model.id);
        }, 5);
        timers.push(timer);
        extra?.signal?.addEventListener('abort', () => { clearInterval(timer); resolve; }, { once: true });
        setTimeout(() => { clearInterval(timer); resolve({ text: `${model.id} late`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'late' } }); }, 400);
      });
    }, new FailureTracker(), { swarm: { maxConcurrent: 3 }, noSignupEnv: env });
    await new Promise((resolve) => setTimeout(resolve, 120));
    for (const timer of timers) clearInterval(timer);
    assert.equal(out.model.provider, 'llm7');
    assert.equal(out.reply.text, 'fast wins');
    assert.equal(loserTicksAfterWin.size, 0, 'loser transports stopped when the winner returned');
  });
});

describe('round 21 item 4: per-route auto route truth line', () => {
  const DS = 'deepseek-v4.1-flash-abliterated';
  const GLM = 'glm-5.3-flash-abliterated';
  const HORDE = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
  it('maps real failures to capped, queued, timed out, refused without inventing reasons', () => {
    assert.equal(autoRouteTruthStatus({ capped: true, reason: 'daily cap reached; resets 00:00 UTC' }), 'capped');
    assert.equal(autoRouteTruthStatus({ error: new Error('Horde job queued: eta 120s') }), 'queued');
    assert.equal(autoRouteTruthStatus({ error: new Error('Route wait limit reached: timed out after 55s') }), 'timed out');
    assert.equal(autoRouteTruthStatus({ error: new Error('HTTP 403 forbidden') }), 'refused');
    assert.equal(autoRouteTruthStatus({ error: new Error('network fetch failed') }), 'network error');
  });

  it('auto failure line states per route what happened in one short line', () => {
    const attempts = [
      { provider: 'abliteratedai', modelId: DS, capped: true, reason: 'daily cap reached; resets 00:00 UTC', error: new Error('capped: daily cap reached') },
      { provider: 'abliteratedai', modelId: GLM, error: new Error('Route wait limit reached: timed out') },
      { provider: 'horde', modelId: HORDE, error: new Error('Horde job queued, waiting for a worker, eta 180s') },
    ];
    const line = autoFailureTruthLine({ attempts });
    assert.ok(!line.includes('\n'), 'truth line is one line');
    assert.match(line, /Auto route truth:/);
    assert.match(line, /DeepSeek Flash=capped/);
    assert.match(line, /GLM Flash=timed out/);
    assert.match(line, /GLM Steam=queued/);
    assert.doesNotMatch(line, /daily cap.*queued/);
    const allOut = autoUncensoredAllOutLines({ attempts }).join('\n');
    assert.match(allOut, /Auto route truth:/);
    assert.match(allOut, /GLM Steam=queued/);
  });
});
