import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareQuotes } from '../lib/money.mjs';
import { parseCcIntent } from '../lib/cc-script.mjs';
import { wealthReportLines } from '../lib/evidence.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';

test('404 compare segment currency/date and mixed pay', () => {
  const now = Date.now(); const at = new Date(now).toISOString();
  const q = { provider: 'Coinbase', coin: 'BTC', currency: 'CAD', pay: 200, providerFee: 1, networkFee: 1,
    pricePerCoin: 100000, receive: 0.00198, source: 'https://coinbase.com/q', quotedAt: at };
  const rows = compareQuotes([q], { now, fetchedEvidence: [{ url: q.source, at,
    text: 'Coinbase BTC buy pay 200 price 100000 receive 0.00198 fee 1 network 1\nAll figures USD. CAD available' }] });
  assert.ok(rows[0].flags.length, JSON.stringify(rows[0]));
  const mixed = compareQuotes([q, { ...q, pay: 10000 }], { now, fetchedEvidence: [] });
  assert.ok(mixed.every((r) => r.flags.some((f) => /mixed pay/.test(f))));
});

test('404 CC quote-only/future ambiguous, evidence dedupe case, Qwen3-8B', () => {
  assert.equal(parseCcIntent('quote only, no simulation, buy 200 CAD BTC wallet bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq on bitcoin').ambiguous, true);
  assert.equal(parseCcIntent('tomorrow buy 200 CAD BTC real run wallet bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq on bitcoin').ambiguous, true);
  const e = { kind: 'wallet-balance', amount: '1.0', asset: 'ETH', address: '0xABCDEF0123456789ABCDEF0123456789ABCDEF01',
    evidenceUrl: 'https://etherscan.io/address/0xabcdef0123456789abcdef0123456789abcdef01', checkedAt: new Date().toISOString(), harnessVerified: true };
  const lines = wealthReportLines({ realEvidence: [e, { ...e, amount: 1, address: '0xabcdef0123456789abcdef0123456789abcdef01' }] });
  assert.equal(lines.filter((l) => l.startsWith('- Real')).length, 1);
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/Qwen3-8B' }), false); // leak re-probe
});
