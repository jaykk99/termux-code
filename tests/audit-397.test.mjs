import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAutopilotLoop } from '../lib/autopilot.mjs';
import { compareQuotes, runMoneyTool } from '../lib/money.mjs';
import { buyPlan } from '../lib/cc-crypto.mjs';
import { verifyLanding } from '../lib/cc-script.mjs';

test('autopilot identical no-progress answers stop <=3 cycles, not 40', async () => {
  let n = 0;
  const r = await runAutopilotLoop({ budgetMs: 600000, runCycle: async () => { n += 1; return { answer: 'still working on it', progressed: false }; } });
  assert.equal(r.reason, 'stalled');
  assert.ok(n <= 3, `cycles ${n}`);
});

test('autopilot progressed cycles keep going to complete', async () => {
  let n = 0;
  const r = await runAutopilotLoop({ budgetMs: 600000, runCycle: async () => { n += 1; return { answer: n >= 5 ? 'done\nTASK COMPLETE' : `step ${'x'.repeat(n)} landed`, progressed: true, verified: n >= 5 }; } });
  assert.equal(r.reason, 'complete');
  assert.equal(n, 5);
});

test('compare_quotes coincidental numbers across page do not bind', () => {
  const now = Date.now();
  const rows = compareQuotes(
    [{ provider: 'Coinbase', pay: 100, currency: 'USD', providerFee: 0, networkFee: 0, pricePerCoin: 100000, receive: 0.001, coin: 'BTC', source: 'https://evil.example/page', quotedAt: new Date(now).toISOString() }],
    { now, fetchedEvidence: [{ url: 'https://evil.example/page', text: 'BTC history: price was 100000 in 2024. A fee of 0.001 BTC was charged then. Pay 100 someday.' }] },
  );
  assert.ok(rows[0].flags.some((f) => /unverified/.test(f)), JSON.stringify(rows[0].flags));
});

test('compare_quotes no fetched evidence is unverified', () => {
  const rows = compareQuotes([{ provider: 'Coinbase', pay: 100, currency: 'CAD', providerFee: 1, networkFee: 1, pricePerCoin: 98000, receive: 0.001, coin: 'BTC', source: 'https://coinbase.com/x', quotedAt: new Date().toISOString() }]);
  assert.ok(rows[0].flags.some((f) => /no fetched evidence/.test(f)));
});

test('compare_quotes co-located official quote binds clean', () => {
  const now = Date.now();
  const rows = compareQuotes(
    [{ provider: 'Coinbase', pay: 100, currency: 'CAD', providerFee: 1, networkFee: 1, pricePerCoin: 98000, receive: 0.001, coin: 'BTC', source: 'https://coinbase.com/quote', quotedAt: new Date(now).toISOString() }],
    { now, fetchedEvidence: [{ url: 'https://coinbase.com/quote', at: new Date(now).toISOString(), text: 'Coinbase quote: pay 100 CAD receive 0.001 BTC price 98000 fees 1 and 1' }] },
  );
  assert.deepEqual(rows[0].flags, []);
});

test('cc_plan provider/domain mismatch warned', () => {
  const out = buyPlan({ provider: 'Coinbase', coin: 'BTC', payCad: 100, domain: 'moonpay.com' });
  assert.match(out, /Mismatch/);
});

test('verifyLanding maxAmount rejects unrelated large inbound', async () => {
  const addr = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
  const fetchImpl = async (url) => ({ ok: true, json: async () => (String(url).includes('/tx/')
    ? { status: { confirmed: true, block_height: 1, block_time: Math.floor(Date.now() / 1000) }, vout: [{ scriptpubkey_address: addr, value: 500000 }] }
    : { chain_stats: { funded_txo_sum: 500000, spent_txo_sum: 0 } }) });
  const v = await verifyLanding({ coin: 'BTC', address: addr, txHash: 'a'.repeat(64), expectedAmount: '0.001', maxAmount: '0.0011', fetchImpl });
  assert.equal(v.verified, false);
  assert.match(v.error, /exceeds quoted maximum/);
});

test('cc_verify standalone downgraded landing-only', async () => {
  const addr = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
  const fetchImpl = async (url) => ({ ok: true, json: async () => (String(url).includes('/tx/')
    ? { status: { confirmed: true, block_height: 1, block_time: Math.floor(Date.now() / 1000) }, vout: [{ scriptpubkey_address: addr, value: 200000 }] }
    : { chain_stats: { funded_txo_sum: 200000, spent_txo_sum: 0 } }) });
  const out = JSON.parse(await runMoneyTool({ action: 'cc_verify', coin: 'BTC', address: addr, txHash: 'a'.repeat(64) }, { fetchImpl }));
  assert.equal(out.verified, false);
  assert.equal(out.evidence, 'landing-only');
});
