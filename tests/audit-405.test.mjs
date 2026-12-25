import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareQuotes } from '../lib/money.mjs';
import { parseCcIntent } from '../lib/cc-script.mjs';

test('405 compare header/query echo and sample segment unverified', () => {
  const now = Date.now(); const at = new Date(now).toISOString();
  const q = { provider: 'Newton', coin: 'BTC', currency: 'CAD', pay: 200, providerFee: 1, networkFee: 1,
    pricePerCoin: 100000, receive: 0.00198, quotedAt: at,
    source: 'https://newton.co/fees?x=Newton-BTC-pay-200-CAD-price-100000-receive-0.00198-fee-1-network-1' };
  const rows = compareQuotes([q], { now, fetchedEvidence: [{ url: q.source, at,
    text: `HTTP 200 ${q.source} · Fetched: ${at} · source: ${q.source}\nWelcome to Newton` }] });
  assert.ok(rows[0].flags.length, JSON.stringify(rows[0]));
  const sample = compareQuotes([{ ...q, source: 'https://newton.co/fees' }], { now,
    fetchedEvidence: [{ url: 'https://newton.co/fees', at,
      text: 'Sample Newton BTC pay 200 CAD price 100000 receive 0.00198 fee 1 network 1' }] });
  assert.ok(sample[0].flags.length);
});

test('405 CC third-party/future/limit ambiguous', () => {
  const tail = 'wallet bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq on bitcoin';
  for (const p of [
    `buy 200 CAD BTC real run ${tail} for my mom`,
    `buy 200 CAD BTC real run ${tail} next Monday`,
    `buy BTC real run ${tail}, my card limit is 200 CAD, spend whatever fits`,
  ]) assert.equal(parseCcIntent(p).ambiguous, true, p);
});
