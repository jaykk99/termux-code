/**
 * Silent stop before the real transaction test (owner report 2026-12-23).
 * A passed simulation never counts as the real transaction. Regression
 * tests: silent exit after simulation is impossible, simulation pass never
 * marks real tx done, real tx prints before/after with hash or error, and
 * the final report line shows both separate states. No real funds: local
 * temp scripts only.
 * Run: node --test tests/silent-stop-real-tx.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import {
  requestsRealTransactionTest, isSimulationCommand, isRealTxCommand,
  classifyRealTxResult, deriveRealTxState, realTxFinishIssue, realTxReportLine,
} from '../lib/real-tx.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { buildDoneNotDone, autoContinueDecision, buildSelfReview } from '../lib/not-done.mjs';
import { taskReportText } from '../lib/task-report.mjs';
import { shouldRunMoneyLane } from '../lib/money-lane.mjs';
import { verifyPhase } from '../lib/phase-checkpoint.mjs';
import { assessSimulationFlow } from '../lib/evidence.mjs';

const HASH_A = '0x' + 'a'.repeat(64);
const TO = '0x1111111111111111111111111111111111111111';
const PROMPT = 'Build wallet.mjs. Run a simulation test, then run a real transaction test against a local chain stub. No real funds.';
const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });

async function runWithLog(root, request, replies, metrics, extra = {}) {
  const lines = [];
  const real = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: request },
  ];
  const queue = [...replies];
  try {
    const out = await turn(fakeModel, messages, null, root,
      async () => queue.shift() ?? plain('Done.'),
      {},
      {
        qualityGates: true, maxSteps: 14, autoContinue: false,
        verify: { enabled: false }, metrics,
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        ...extra,
      });
    return { out, messages, lines };
  } finally {
    console.log = real;
  }
}

describe('real transaction state is separate from simulation', () => {
  it('detects the simulation-then-real-transaction ask and commands', () => {
    assert.equal(requestsRealTransactionTest(PROMPT), true);
    assert.equal(requestsRealTransactionTest('Build a DB rollback test for a transaction log'), false);
    assert.equal(isSimulationCommand('node test/sim.test.mjs'), true);
    assert.equal(isRealTxCommand('node test/sim.test.mjs'), false);
    assert.equal(isRealTxCommand('node scripts/real-tx-test.mjs --to 0x1111111111111111111111111111111111111111'), true);
    assert.equal(shouldRunMoneyLane(PROMPT), false);
  });

  it('a passed simulation never marks the real transaction done', () => {
    const state = deriveRealTxState({
      prompt: PROMPT,
      metrics: {
        stopReason: 'verified_answer', verification: 'passed',
        finishCheck: { ok: true, deliverables: ['wallet.mjs'] },
        summaryFiles: [{ path: 'wallet.mjs', action: 'created', lines: 2 }],
        summaryChecks: [{ command: 'node --test test/sim.test.mjs', status: 'passed' }],
      },
    });
    assert.equal(state.simulation, 'verified');
    assert.equal(state.realTx, 'not_run');
    const issue = realTxFinishIssue(state);
    assert.equal(issue.code, 'real_transaction_not_run');
    assert.match(realTxReportLine(state), /simulation verified.*real transaction not run/i);

    const metrics = {
      reportPrompt: PROMPT,
      stopReason: 'verified_answer', verification: 'passed',
      finishCheck: { ok: true, deliverables: ['wallet.mjs'] },
      summaryFiles: [{ path: 'wallet.mjs', action: 'created', lines: 2 }],
      summaryChecks: [{ command: 'node --test test/sim.test.mjs', status: 'passed' }],
      realTx: { ...state },
    };
    const cs = completionState(metrics);
    assert.equal(cs.state, 'partial');
    assert.ok(cs.unmet.some((u) => /real transaction/i.test(u)), cs.unmet.join('; '));
    const dn = buildDoneNotDone(metrics, { originalPrompt: PROMPT });
    assert.ok(dn.notDone.some((e) => /real transaction/i.test(e.item)), JSON.stringify(dn.notDone));
    const decision = autoContinueDecision(metrics, { originalPrompt: PROMPT });
    assert.equal(decision.action, 'continue');
    const review = buildSelfReview(metrics, { originalPrompt: PROMPT });
    assert.match(review.verdict, /Not done/i);
    const report = taskReportText(metrics);
    assert.match(report, /Real transaction: simulation verified — real transaction not run/);
    assert.doesNotMatch(report, /Done: all items verified/);
  });

  it('the phase gate never passes a real-transaction phase from simulation alone', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-realtx-phase-'));
    try {
      const phase = { id: 'RTX', title: 'Real transaction test', kind: 'real-tx', deliverables: [] };
      const simOnly = await verifyPhase(root, phase, {
        commands: [{ command: 'node test/sim.test.mjs', exitCode: 0 }],
      });
      assert.equal(simOnly.ok, false);
      const noHash = await verifyPhase(root, phase, {
        commands: [{ command: 'node scripts/real-tx-test.mjs', exitCode: 0, kind: 'real-tx' }],
      });
      assert.equal(noHash.ok, false);
      const done = await verifyPhase(root, phase, {
        commands: [{ command: 'node scripts/real-tx-test.mjs', exitCode: 0, kind: 'real-tx', txHash: HASH_A }],
      });
      assert.equal(done.ok, true, done.reason);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('classifies sent, confirmed, failed and no-hash results with real errors', () => {
    const sent = classifyRealTxResult({ result: `exit 0\ntx hash ${HASH_A}\n`, ok: true });
    assert.equal(sent.state, 'sent');
    assert.equal(sent.txHash, HASH_A);
    const confirmed = classifyRealTxResult({ result: `exit 0\nreceipt status 1 confirmed ${HASH_A}\n`, ok: true });
    assert.equal(confirmed.state, 'sent', 'EVM text alone never confirms without a chain receipt');
    const failed = classifyRealTxResult({ result: 'exit 1\nError: nonce too low\n', ok: true });
    assert.equal(failed.state, 'failed');
    assert.match(failed.error, /nonce too low/i);
    const noHash = classifyRealTxResult({ result: 'exit 0\nlooks fine\n', ok: true });
    assert.equal(noHash.state, 'failed');
    assert.match(noHash.error, /no transaction hash/i);
  });

  it('the simulation flow gate accepts recorded real-tx success but not simulation alone', () => {
    const checks = [{ command: 'node test/sim.test.mjs', status: 'passed' }];
    const notRun = assessSimulationFlow({
      requested: true, texts: ['SIMULATION ok'], checks,
      realTxRequired: true, realTxState: { simulation: 'verified', realTx: 'not_run' },
    });
    assert.equal(notRun.ok, false);
    assert.ok(notRun.issues.some((i) => /real transaction test has not run/i.test(i)), notRun.issues.join('; '));
    const done = assessSimulationFlow({
      requested: true, texts: ['SIMULATION ok'], checks,
      realTxRequired: true, realTxState: { simulation: 'verified', realTx: 'confirmed', txHash: HASH_A },
    });
    assert.equal(done.ok, true, done.issues.join('; '));
  });
});

describe('turn() — real transaction after simulation', () => {
  it('cannot end silently after a passed simulation: says the real transaction did NOT run', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-realtx-silent-'));
    const metrics = {};
    try {
      await mkdir(path.join(root, 'test'), { recursive: true });
      await writeFile(path.join(root, 'test', 'run.test.mjs'),
        "import test from 'node:test'; import assert from 'node:assert/strict';\n" +
        "test('simulation', () => { console.log('SIMULATION wallet dry run ok'); assert.equal(1, 1); });\n");
      const { out, lines } = await runWithLog(root, PROMPT, [
        call('write_file', { path: 'wallet.mjs', content: 'export const version = 1;\n' }),
        call('bash', { command: 'node --test test/run.test.mjs' }),
        plain('Done. SIMULATION passed. Real test: node --test test/run.test.mjs passed.'),
        plain('Done.'),
        plain('Done.'),
        plain('Done.'),
      ], metrics);
      assert.equal(out, null, 'must not return a successful final answer');
      assert.equal(metrics.stopReason, 'real_transaction_not_run');
      assert.notEqual(metrics.verification, 'passed');
      assert.equal(metrics.realTx?.simulation, 'verified');
      assert.equal(metrics.realTx?.realTx, 'not_run');
      const text = lines.join('\n');
      assert.match(text, /Real transaction test required after the simulation/);
      assert.match(text, /\[progress\].*Next:/);
      assert.match(text, /did NOT run the real transaction/i);
      const report = taskReportText(metrics);
      assert.match(report, /Real transaction: simulation verified — real transaction not run/);
      assert.match(report, /did NOT run/i);
      assert.doesNotMatch(report, /Done: all items verified/);
      assert.doesNotMatch(report, /Completion state: verified/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('prints what it will send and where before, then the tx hash after success', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-realtx-ok-'));
    const metrics = {};
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        let rpc = {};
        try { rpc = JSON.parse(body || '{}'); } catch { /* empty */ }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? 1, result: rpc.method === 'eth_getTransactionReceipt' ? { transactionHash: HASH_A, status: '0x1', blockNumber: '0x10' } : null }));
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const rpcUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      await mkdir(path.join(root, 'test'), { recursive: true });
      await mkdir(path.join(root, 'scripts'), { recursive: true });
      await writeFile(path.join(root, 'test', 'sim.test.mjs'),
        "import test from 'node:test'; import assert from 'node:assert/strict';\n" +
        "test('simulation', () => { console.log('SIMULATION ok'); assert.equal(1, 1); });\n");
      await writeFile(path.join(root, 'scripts', 'real-tx-test.mjs'),
        `const hash = '${HASH_A}';\n` +
        "console.log(JSON.stringify({ txHash: hash, status: 'confirmed', receipt: true }));\n" +
        "console.log('Transaction confirmed', hash);\n");
      const realCmd = `node scripts/real-tx-test.mjs --to ${TO} --value 0.01 --rpc ${rpcUrl}`;
      const { lines } = await runWithLog(root, PROMPT, [
        call('write_file', { path: 'wallet.mjs', content: 'export const version = 1;\n' }),
        call('run_tests', { command: 'node test/sim.test.mjs' }),
        call('run_tests', { command: realCmd }),
        plain(`Done. SIMULATION passed. Real test: real transaction confirmed with tx hash ${HASH_A}.`),
        plain('Done.'),
      ], metrics, { verify: { enabled: false, command: 'node test/sim.test.mjs' } });
      const text = lines.join('\n');
      assert.match(text, new RegExp(`\\[real-tx\\] Real transaction test: about to send 0\\.01 ETH \\(test funds\\) to 0x1111111111111111111111111111111111111111 via ${rpcUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.match(text, /\[real-tx\] Real transaction confirmed: tx hash 0xaaaaaaaa/);
      assert.equal(metrics.realTx?.simulation, 'verified');
      assert.equal(metrics.realTx?.realTx, 'confirmed');
      assert.equal(metrics.realTx?.txHash, HASH_A);
      const report = taskReportText(metrics);
      assert.match(report, /Real transaction: simulation verified — real transaction confirmed \(tx hash 0xaaaaaaaa/);
      assert.doesNotMatch(report, /real transaction not run/i);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    }
  });

  it('prints before and the real error after a failed real transaction, and never verifies it', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-realtx-fail-'));
    const metrics = {};
    try {
      await mkdir(path.join(root, 'test'), { recursive: true });
      await mkdir(path.join(root, 'scripts'), { recursive: true });
      await writeFile(path.join(root, 'test', 'sim.test.mjs'),
        "import test from 'node:test'; import assert from 'node:assert/strict';\n" +
        "test('simulation', () => { console.log('SIMULATION ok'); assert.equal(1, 1); });\n");
      await writeFile(path.join(root, 'scripts', 'real-tx-fail.mjs'),
        "console.error('Error: nonce too low'); process.exit(1);\n");
      const realCmd = `node scripts/real-tx-fail.mjs --to ${TO} --value 0.01 --rpc http://127.0.0.1:8545`;
      const { out, lines } = await runWithLog(root, PROMPT, [
        call('write_file', { path: 'wallet.mjs', content: 'export const version = 1;\n' }),
        call('run_tests', { command: 'node test/sim.test.mjs' }),
        call('run_tests', { command: realCmd }),
        plain('Done.'),
        plain('Done.'),
        plain('Done.'),
      ], metrics);
      assert.equal(out, null);
      assert.equal(metrics.realTx?.simulation, 'verified');
      assert.equal(metrics.realTx?.realTx, 'failed');
      assert.match(metrics.realTx?.error || '', /nonce too low/i);
      assert.equal(metrics.stopReason, 'real_transaction_failed');
      assert.notEqual(metrics.verification, 'passed');
      const text = lines.join('\n');
      assert.match(text, /\[real-tx\] Real transaction test: about to send 0\.01 ETH \(test funds\) to 0x1111/);
      assert.match(text, /\[real-tx\] Real transaction failed: (?:Error: )?nonce too low/);
      assert.match(text, /did NOT run the real transaction/i);
      const report = taskReportText(metrics);
      assert.match(report, /Real transaction: simulation verified — real transaction failed \((?:Error: )?nonce too low\)/);
      assert.doesNotMatch(report, /Done: all items verified/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('the money-lane explanation shortcut never hijacks a real-transaction task', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-realtx-money-'));
    const metrics = {};
    try {
      await mkdir(path.join(root, 'test'), { recursive: true });
      await writeFile(path.join(root, 'test', 'sim.test.mjs'),
        "import test from 'node:test'; import assert from 'node:assert/strict';\n" +
        "test('simulation', () => { console.log('SIMULATION ok'); assert.equal(1, 1); });\n");
      const prompt = 'Write wallet-balance.md as a wallet balance report. Use only this prompt data:\n' +
        'ETH balance: 1.5 ETH\nETH $2000 USD\n' +
        'Also build wallet.mjs. Run a simulation test, then run a real transaction test against a local chain stub. No real funds.';
      assert.equal(shouldRunMoneyLane(prompt), false);
      const { messages } = await runWithLog(root, prompt, [
        call('write_file', { path: 'wallet.mjs', content: 'export const version = 1;\n' }),
        call('run_tests', { command: 'node test/sim.test.mjs' }),
        plain('Done.'),
        plain('Done.'),
        plain('Done.'),
      ], metrics);
      const allText = messages.filter((m) => m.role === 'user').map((m) => String(m.content)).join('\n');
      assert.doesNotMatch(allText, /\[MONEY LANE\]/);
      assert.doesNotMatch(allText, /Do NOT call any tool/);
      assert.match(allText, /\[Real transaction test\]/);
      assert.notEqual(metrics.stopReason, 'model_answer');
      assert.match(taskReportText(metrics), /Real transaction: simulation verified — real transaction not run/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
