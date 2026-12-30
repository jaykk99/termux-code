/**
 * Money readiness audit 2026-12-28: regression tests for the ordered fixes.
 * No real funds move; every network call is a local stub.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCcScript, parseCcIntent } from '../lib/cc-script.mjs';
import { runBusinessMoneyLane } from '../lib/business-money-lane.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { turn } from '../bin/termux-code.mjs';
import { Exchange } from '../lib/exchange/engine.mjs';
import { verifyWithdrawalProof } from '../lib/real-tx.mjs';
import { classifyChatIntent, isReadOnlyBalanceQuestion } from '../lib/chat-intent.mjs';
import { isMoneyActionTask, checkMoneyActionReadiness } from '../lib/money-report-check.mjs';
import { detectMoneyMode } from '../lib/money-lane.mjs';
import { parsePayoutPolicy, payoutPolicyRefusal, checkPayoutsContent, expectedPayoutsFromPrompt } from '../lib/payout-policy.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-money-audit-'));
const priceFetch = async () => ({
  ok: true,
  json: async () => ({ bitcoin: { cad: 100000, last_updated_at: Math.floor(Date.now() / 1000) } }),
});

test('audit 1: blocked CC real plan returns ok false and stays partial, not verified', async () => {
  const dir = tmp();
  try {
    const prompt = 'Buy 100 CAD of bitcoin with my card for real';
    const out = await runCcScript(parseCcIntent(prompt), {
      stateDir: dir, userPrompt: prompt, fetchImpl: priceFetch,
    });
    assert.equal(out.ok, false, 'blocked plan must not report ok true');
    assert.ok(out.plan.blockers.includes('your own wallet address for this coin/network'));
    assert.match(out.text, /blocked only on: your own wallet address/);
    const metrics = {
      stopReason: out.ok ? 'verified_answer' : 'partial_answer',
      verification: out.ok ? 'passed' : 'failed',
      deterministicLane: out.ok ? 'cc-script' : undefined,
      summaryChecks: out.ok ? [{ command: 'cc script deterministic quote/landing verify', status: 'passed' }] : [],
    };
    assert.notEqual(completionState(metrics).state, 'verified');
    const bin = fs.readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
    assert.match(bin, /const ccVerified = out\.ok && !ccBlocked;/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('audit 1: no-evidence business-lane reply is unverified with no passed finish check', async () => {
  const root = tmp();
  const stateDir = tmp();
  try {
    const out = runBusinessMoneyLane(root, 'Show my revenue for last month', { stateDir });
    assert.ok(out);
    assert.deepEqual(out.files, []);
    assert.equal(out.verified, false);
    assert.equal(out.exactCents, false);
    assert.match(out.answer, /no evidence on file/);

    const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake' };
    const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
    const metrics = {};
    let modelCalls = 0;
    const answer = await turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Show my revenue for last month' }],
      null, root,
      async () => { modelCalls += 1; return plain('invented answer'); },
      {}, { metrics, qualityGates: true, verify: { enabled: true }, autoContinue: false },
    );
    assert.equal(modelCalls, 0, 'local business lane answers without a model');
    assert.match(String(answer), /Not done yet/);
    assert.equal(metrics.stopReason, 'unverified_answer');
    assert.equal(metrics.verification, 'unverified');
    assert.equal(metrics.summaryChecks?.[0]?.status, 'unverified');
    assert.notEqual(metrics.finishCheck?.ok, true);
    assert.notEqual(completionState(metrics).state, 'verified');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('audit 2: maker fills count toward the daily cap and stop the next order', () => {
  const ex = new Exchange({ mode: 'paper', risk: { maxOrderQuote: '1000', maxDailyQuote: '150' } });
  ex.deposit('maker', 'BTC', '2');
  ex.deposit('buyer', 'CAD', '1000');
  const ask = ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '100' });
  assert.equal(ask.ok, true, ask.error);
  const buy = ex.placeOrder('buyer', 'BTC/CAD', { side: 'buy', type: 'limit', qty: '1', price: '100' });
  assert.equal(buy.ok, true, buy.error);
  assert.equal(buy.trades.length, 1);
  assert.equal(ex.reconcile().ok, true);
  assert.equal(ex.risk.dailyUsed('maker'), 100_000000000000000000n);
  assert.equal(ex.risk.dailyUsed('buyer'), 100_000000000000000000n);
  const over = ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '100' });
  assert.equal(over.ok, false, 'maker second order over the daily cap must be refused');
  assert.match(over.error, /daily cap: used 100 \+ 100 over 150/);
  assert.equal(ex.reconcile().ok, true);
});

test('audit 2: withdrawSettle needs chain-verified proof bound to the locked amount and never throws', async () => {
  const ex = new Exchange({ mode: 'paper' });
  ex.deposit('j', 'ETH', '1');
  const addr = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';
  const prep = ex.withdrawPrep('j', 'ETH', '0.5', { address: addr, chain: 'sepolia', maxFeePerGasGwei: '10' });
  assert.equal(prep.ok, true, prep.error);
  const hash = '0x' + 'b'.repeat(64);
  const rpcFetch = (wei) => async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const result = body.method === 'eth_getTransactionReceipt'
      ? { transactionHash: hash, status: '0x1', blockNumber: '0x10' }
      : body.method === 'eth_getTransactionByHash'
        ? { hash, to: addr, value: '0x' + wei.toString(16) }
        : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: body.id, result }) };
  };
  const fakeProof = { verified: true, evidence: 'live', txHash: hash, coin: 'ETH', address: addr, confirmations: 2, amount: '0.5' };
  const forged = ex.withdrawSettle('j', 'ETH', '0.5', { txHash: hash, landing: fakeProof });
  assert.equal(forged.ok, false, 'caller-supplied proof object is refused');
  assert.match(forged.error, /chain-verified|real chain read/);
  assert.equal(ex.ledger.userBalances('j').ETH.locked, '0.5');
  const wrongProof = await verifyWithdrawalProof({ coin: 'ETH', txHash: hash, address: addr, amount: '0.4', rpcUrl: 'http://127.0.0.1:8545', fetchImpl: rpcFetch(400_000_000_000_000_000n) });
  assert.equal(wrongProof.verified, true, wrongProof.error);
  const wrong = ex.withdrawSettle('j', 'ETH', '0.5', { txHash: hash, landing: wrongProof });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /does not match the requested withdrawal amount/);
  assert.equal(ex.ledger.userBalances('j').ETH.locked, '0.5', 'mismatch moves nothing');
  assert.equal(ex.ledger.userBalances('j').ETH.available, '0.5');
  const proof = await verifyWithdrawalProof({ coin: 'ETH', txHash: hash, address: addr, amount: '0.5', rpcUrl: 'http://127.0.0.1:8545', fetchImpl: rpcFetch(500_000_000_000_000_000n) });
  assert.equal(proof.verified, true, proof.error);
  const ok = ex.withdrawSettle('j', 'ETH', '0.5', { txHash: hash, landing: proof });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ex.ledger.userBalances('j').ETH.locked, '0');
  const again = ex.withdrawSettle('j', 'ETH', '0.5', { txHash: hash, landing: proof });
  assert.equal(again.ok, false, 'a second settle returns ok false, not an uncaught throw');
  assert.match(again.error, /insufficient balance/);
});

test('audit 4: payout asks are money actions, plain coin balance questions stay chat', () => {
  for (const prompt of [
    'payout 500 CAD to my bank',
    'payout 500 CAD to my wallet',
    'Send a payout of $500 to my wallet',
    'disburse 200 USDC to my wallet',
    'payouts 300 CAD to my bank',
  ]) {
    assert.equal(isMoneyActionTask(prompt), true, prompt);
  }
  const readiness = checkMoneyActionReadiness({ prompt: 'payout 500 CAD to my bank', report: 'ready', sources: '' });
  assert.equal(readiness.required, true);
  assert.equal(readiness.ok, false, 'a bare ready payout reply is not ready');

  for (const prompt of ['Check my BTC balance', 'Show my ETH balance']) {
    assert.equal(isReadOnlyBalanceQuestion(prompt), true, prompt);
    assert.equal(classifyChatIntent(prompt).chat, true, prompt);
    assert.equal(detectMoneyMode(prompt), 'balance', prompt);
  }
  const withAddress = 'Check my BTC balance for bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
  assert.equal(isReadOnlyBalanceQuestion(withAddress), false, 'address balance check may run read-only');
  assert.equal(classifyChatIntent(withAddress).chat, false, 'address balance check is not chat-only');
  const root = tmp();
  try {
    assert.equal(runBusinessMoneyLane(root, withAddress, { stateDir: tmp() }), null, 'no evidence lane hijack');
    assert.deepEqual(fs.readdirSync(root), [], 'no file written for a read-only balance check');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  assert.equal(detectMoneyMode('Cash out my USDC to CAD'), 'cashout');
  assert.equal(detectMoneyMode('Pay me out 200 USDC to 0x742d35Cc6634C0532925a3b844Bc454e4438f44e'), 'cashout');
  assert.equal(detectMoneyMode('payout 500 CAD to my bank'), 'cashout');
  assert.equal(detectMoneyMode('Swap 1 ETH to USDC'), 'swap');
  assert.equal(detectMoneyMode('Send 0.01 BTC to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'), 'transfer');
});

test('audit 6: duplicate payout case ids are rejected so a dropped row cannot pass', async () => {
  const dupPrompt = [
    'Plans:',
    '- basic: fee 250 bps, holdback 500 bps',
    '- pro: fee 300 bps, holdback 500 bps',
    'Taxes:',
    '- US: 825 bps',
    '- DE: 1900 bps',
    'Rows C001 through C002:',
    '- C001 | gross=10.00 | country=US | plan=basic',
    '- C001 | gross=1000.00 | country=US | plan=basic',
    '- C002 | gross=20.00 | country=DE | plan=pro',
  ].join('\n');
  const parsed = parsePayoutPolicy(dupPrompt);
  assert.deepEqual(parsed.duplicateRows.map((r) => r.id), ['C001']);
  assert.equal(expectedPayoutsFromPrompt(dupPrompt), null, 'no expected payouts from a duplicate policy');
  assert.match(payoutPolicyRefusal(dupPrompt), /duplicate case id C001/i);
  const check = checkPayoutsContent(dupPrompt, '{}');
  assert.equal(check.ok, false);
  assert.equal(check.expected, null);
  assert.equal(check.issues.some((i) => i.code === 'payouts-duplicate-case'), true, JSON.stringify(check.issues));
  assert.match(check.issues[0].message, /C001/);

  // The finish gate also rejects the duplicate prompt even with a matching file.
  const root = tmp();
  try {
    fs.writeFileSync(path.join(root, 'payouts.json'), JSON.stringify({ payouts: { C001: '8.73', C002: '17.12' }, total_payout: '25.85' }));
    const done = await checkFinishDeliverables(root, dupPrompt, { changed: ['payouts.json'] });
    assert.equal(done.ok, false);
    assert.equal(done.issues.some((i) => i.code === 'payouts-duplicate-case'), true, JSON.stringify(done.issues));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
