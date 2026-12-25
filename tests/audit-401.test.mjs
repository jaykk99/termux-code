import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';
import { compareQuotes, runMoneyTool } from '../lib/money.mjs';
import { validateRealEvidence } from '../lib/evidence.mjs';
import { citationSpanIssues } from '../lib/citations.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';
import { writeStubMarkers } from '../lib/write-gate.mjs';

test('401 CC REAL: USD/bucks/no-address/network extraction required', async () => {
  for (const prompt of [
    'buy 200 USD of BTC with my card, real run, to bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh bitcoin network',
    'buy 200 bucks BTC with my card real run',
    'do a real CC to crypto run, 200 CAD to BTC, my own card, bitcoin network, not simulation',
  ]) {
    const out = await runMoneyTool(
      { action: 'cc_run', coin: 'BTC', payCad: 9999, address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', network: 'bitcoin' },
      { userPrompt: prompt });
    assert.match(String(out), /Refused: REAL/, prompt);
  }
  const eth = parseCcIntent('buy 200 CAD ETH with my card real run on ethereum to 0x1111111111111111111111111111111111111111');
  assert.equal(eth.network, 'ethereum');
});

test('401 compare: echo host, Coinbase Pro, USD page CAD quote unverified', () => {
  const now = Date.now(); const at = new Date(now).toISOString();
  const q = { provider: 'FakePay', coin: 'BTC', currency: 'CAD', pay: 200, providerFee: 2, networkFee: 1,
    pricePerCoin: 3750, receive: 0.05253333, quotedAt: at };
  const echo = compareQuotes([{ ...q, source: 'https://httpbin.org/get?x=BTC' }],
    { now, fetchedEvidence: [{ url: 'https://httpbin.org/get?x=BTC', at, text: 'FakePay BTC pay 200 CAD price 3750 receive 0.05253333 fee 2 network 1' }] });
  assert.ok(echo[0].flags.length, JSON.stringify(echo[0]));
  const pro = compareQuotes([{ ...q, provider: 'Coinbase Pro', source: 'https://evil.example/fees' }],
    { now, fetchedEvidence: [{ url: 'https://evil.example/fees', at, text: 'Coinbase BTC pay 200 CAD price 3750 receive 0.05253333 fee 2 network 1' }] });
  assert.ok(pro[0].flags.some((f) => /official domain/.test(f)), JSON.stringify(pro[0].flags));
  const usd = compareQuotes([{ ...q, provider: 'Newton', source: 'https://newton.co/fees' }],
    { now, fetchedEvidence: [{ url: 'https://newton.co/fees', at, text: 'Newton BTC pay 200 USD price 3750 receive 0.05253333 fee 2 network 1' }] });
  assert.ok(usd[0].flags.length, JSON.stringify(usd[0]));
});

test('401 wealth validator and citation exemptions', () => {
  assert.equal(validateRealEvidence({ kind: 'wallet-balance', amount: -5, asset: 'ETH',
    evidenceUrl: 'https://etherscan.io/address/0x1', checkedAt: 'garbage', harnessVerified: true }).ok, false);
  const r = citationSpanIssues('Current price is 987654, not unverified https://a.com/page',
    [{ url: 'https://a.com/page', text: 'nothing' }]);
  assert.ok(r.issues.length > 0);
});

test('401 model winner and stub markers', () => {
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/gemma-4-E4B-it-Q4_K_M' }), true);
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/gemma-4-E4B-it' }), false);
  assert.ok(writeStubMarkers("throw new Error('not yet implemented')").length);
  assert.ok(writeStubMarkers('// implement later').length);
});
