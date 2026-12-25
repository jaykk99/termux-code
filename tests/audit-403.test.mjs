import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareQuotes } from '../lib/money.mjs';
import { rankProviders } from '../lib/cc-crypto.mjs';
import { parseCcIntent } from '../lib/cc-script.mjs';
import { validateRealEvidence } from '../lib/evidence.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';

test('403 compare variant provider and missing coin/currency unverified', () => {
  const now = Date.now(); const at = new Date(now).toISOString();
  const base = { pay: 200, providerFee: 1, networkFee: 1, pricePerCoin: 100000, receive: 0.00198, quotedAt: at };
  const v = compareQuotes([{ ...base, provider: 'Coinbase.com', coin: 'BTC', currency: 'CAD', source: 'https://evil.example/q' }],
    { now, fetchedEvidence: [{ url: 'https://evil.example/q', at, text: 'Coinbase BTC pay 200 CAD price 100000 receive 0.00198 fee 1 network 1' }] });
  assert.ok(v[0].flags.some((f) => /official domain/.test(f)), JSON.stringify(v[0].flags));
  const missing = compareQuotes([{ ...base, provider: 'Newton', source: 'https://newton.co/fees' }],
    { now, fetchedEvidence: [{ url: 'https://newton.co/fees', at, text: 'Newton pay 200 price 100000 receive 0.00198 fee 1 network 1' }] });
  assert.ok(missing[0].flags.length);
});

test('403 Kraken snapshot not exact, CC third-party, evidence future', () => {
  const rows = rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000 });
  assert.ok(rows.every((r) => !r.exactReceive));
  assert.equal(parseCcIntent('buy 200 CAD BTC real run wallet bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq bitcoin network for my brother').ambiguous, true);
  assert.equal(validateRealEvidence({ kind: 'wallet-balance', amount: 1, asset: 'ETH',
    evidenceUrl: 'https://etherscan.io/x', checkedAt: new Date(Date.now() + 86400000).toISOString(),
    harnessVerified: true }).ok, false);
});

test('403 denylist reversals admitted exact', () => {
  for (const id of ['koboldcpp/Qwen4-35B-A3B','koboldcpp/mini-magnum-12b-v1.1','koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650'])
    assert.equal(isUncensoredModel({ provider: 'horde', id }), true, id);
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/L3-8B-Stheno-v3.4-Q4_K_M' }), false);
});
