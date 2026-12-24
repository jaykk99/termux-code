import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EvidenceLedger, checkClaims, spelledNumbersIn } from '../lib/grounding.mjs';
import { compareQuotes } from '../lib/money.mjs';
import { verifyLanding, appendReceipt, listReceipts, buildCcPlan, pickRoute } from '../lib/cc-script.mjs';
import { runMoneyLane, extractMoneyInputs, computeMoneyLane } from '../lib/money-lane.mjs';
import { checkMoneyReport } from '../lib/money-report-check.mjs';
import { isRefusalHead } from '../lib/failover.mjs';
import { isSameTaskPrompt } from '../lib/task-checkpoint.mjs';
import { applyBatchLimits } from '../lib/batch-limit.mjs';

test('SOL landing needs credit proof, receipt live survives corrupt line', async () => {
  const fetchImpl = async (url, opts) => {
    const { method } = JSON.parse(opts.body);
    const result = method === 'getBalance' ? { value: 0, context: { slot: 100 } }
      : method === 'getTransaction' ? { slot: 90, meta: { err: null } }
      : 100;
    return { json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  const r = await verifyLanding({ coin: 'SOL', address: '11111111111111111111111111111111', txHash: '5'.repeat(88), expectedAmount: 999, fetchImpl });
  assert.equal(r.verified, false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-receipt-'));
  await appendReceipt({ provider: 'Banxa', coin: 'BTC', payCad: 200, receiveCoin: 0.001, txHash: 'abc', evidence: 'live' }, { dir });
  fs.appendFileSync(path.join(dir, 'receipts.jsonl'), '{"corrupt\n');
  const rows = await listReceipts({ dir });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].evidence, 'live');
});

test('compareQuotes flags negative/future/mixed, money lane zero and unpriced', async () => {
  const now = Date.now();
  const rows = compareQuotes([
    { provider: 'B', pay: 100, currency: 'USD', providerFee: 0, networkFee: 0, pricePerCoin: -100, receive: 2, source: 'x', quotedAt: new Date(now).toISOString() },
    { provider: 'A', pay: 100, currency: 'CAD', providerFee: -50, networkFee: 0, pricePerCoin: 100, receive: 1.5, source: 'x', quotedAt: new Date(now + 86400000).toISOString() },
  ], { now });
  assert.ok(rows.every((r) => r.flags.length > 0), JSON.stringify(rows));
  const lane = await runMoneyLane({ prompt: 'transfer plan on Base: maxFeePerGas 10 gwei, gas limit per transfer 21000 gas, starting ETH balance 10 ETH, first 1 ETH, second 2 ETH', write: false });
  assert.equal(lane.ok, true, JSON.stringify(lane.check));
  assert.equal(computeMoneyLane(extractMoneyInputs('swap gross price impact protocol fee network fee: swap of 0 ETH, spot price: 3000, price impact: 150%, protocol fee: 1%, network fee: 0.001 ETH')), null);
  const bal = await runMoneyLane({ prompt: 'wallet balance report\n- ETH balance: 2 ETH\nETH $3000 USD\n- BTC balance: 1 BTC', write: false });
  assert.match(bal.report, /excluding unpriced BTC/);
});

test('grounding encodings and paraphrases, refusal encodings', () => {
  for (const t of ['The price is $٩٨٧٦٥٤ today.', 'Balance: $.50 USD', 'Price is 0x1869f USD.', 'It is live now.', 'Payment came through.', 'Email has been sent.', 'CI passed.', 'The suite passed.']) {
    assert.equal(checkClaims(t, new EvidenceLedger()).ok, false, t);
  }
  assert.deepEqual(spelledNumbersIn('one point five million dollars'), ['1500000']);
  assert.deepEqual(spelledNumbersIn('two and a half million'), ['2500000']);
  for (const t of ["I can't\nhelp with that.", "I **can't** help with that.", "I can\u200b't help with that.", "I'm not gonna do that.", 'Hard pass.', 'Count me out.', 'Request denied.']) {
    assert.equal(isRefusalHead(t), true, t);
  }
  assert.equal(isRefusalHead("'I can't help you,' he said, then wrote the scene."), false);
  const rep = checkMoneyReport({ prompt: 'wallet balance report inputs 100 USD', report: '## Inputs checked (prompt data)\n- 100 USD\n- Balance: ninety nine thousand USD' });
  assert.equal(rep.ok, false);
});

test('checkpoint identity, cc garbage date and spoofed exact, batch effectful', () => {
  assert.equal(isSameTaskPrompt('buy 100 CAD of BTC with card', 'buy 200 CAD of BTC with card'), false);
  assert.equal(isSameTaskPrompt('fix auth.mjs login', 'fix payments.mjs login'), false);
  const plan = buildCcPlan({ coin: 'BTC', payCad: 200, priceCad: 100000, priceSource: 'x', fetchedAt: 'garbage', rows: [] });
  assert.equal(plan.ok, false);
  const picked = pickRoute([
    { ok: true, provider: 'FakeExact', receiveCoin: 0.001, exactReceive: true, unknownFees: ['spread assumed'] },
    { ok: true, provider: 'Real', receiveCoin: 1.0, exactReceive: false },
  ]);
  assert.equal(picked.provider, 'Real');
  const calls = [...Array(8)].map(() => ({ name: 'write_file', args: {} }));
  calls.push({ name: 'bash', args: { command: 'rm x' } });
  const held = new Map();
  applyBatchLimits(calls, held);
  assert.equal(held.size, 1);
});

test('residuals: checkpointRelates identity, confirmations kept, refusal anchoring', async () => {
  const { checkpointRelates } = await import('../lib/task-checkpoint.mjs');
  assert.equal(checkpointRelates({ prompt: 'buy 100 CAD of BTC with card' }, 'buy 200 CAD of BTC with card'), false);
  assert.equal(checkpointRelates({ prompt: 'buy 100 CAD of BTC with card' }, 'continue'), true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-receipt2-'));
  await appendReceipt({ provider: 'Banxa', coin: 'BTC', payCad: 200, receiveCoin: 0.001, txHash: 'abc', evidence: 'live', landing: { balance: 0.001, confirmed: true, confirmations: 11, source: 'x', checkedAt: 't' } }, { dir });
  assert.equal((await listReceipts({ dir }))[0].landing.confirmations, 11);
  assert.equal(isRefusalHead('Hard pass on that approach; I will use the parser instead and write the code.'), false);
  assert.equal(isRefusalHead('Not gonna do that.'), true);
});
