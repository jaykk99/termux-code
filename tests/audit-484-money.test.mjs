import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { compareQuotes, formatQuoteComparison } from '../lib/money.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';
import { validateCoinAddress } from '../lib/cc-crypto.mjs';
import { verifyLanding } from '../lib/cc-script.mjs';

// Audit 484:
// (1) provider-less quote bypassed official-domain binding and ranked best;
//     known aliases like 'Ramp Network' / 'Coinbase Inc' failed the domain key.
// (2) object-inserted corrections ('Switch storage from Postgres to SQLite',
//     'No more Postgres, use SQLite') kept the stale old constraint.
// (3) USDC on Solana / USDT on Tron passed validateCoinAddress but verifyLanding
//     refused them late; validation now blocks them up front.

const now = Date.parse('2026-12-26T00:00:00Z');
const at = new Date(now).toISOString();
const base = {
  coin: 'BTC', currency: 'CAD', pay: '30', providerFee: '2', networkFee: '1',
  pricePerCoin: '1000', receive: '0.027', quotedAt: at,
};

test('484 compare quotes: provider-less/unknown never verified or best; aliases normalize', () => {
  const providerless = compareQuotes([
    { ...base, providerFee: '0', networkFee: '0', receive: '0.03', source: 'https://evil.example/quote' },
  ], {
    now,
    fetchedEvidence: [{
      url: 'https://evil.example/quote', at,
      text: 'pay 30 CAD fee 0 receive 0.03 price 1000 BTC provider fee 0 network fee 0',
    }],
  });
  assert.ok(providerless[0].flags.some((f) => /unknown provider/.test(f)),
    JSON.stringify(providerless[0].flags));
  const noBest = formatQuoteComparison(providerless);
  assert.doesNotMatch(noBest, /best effective price first|Verdict: best/);
  assert.match(noBest, /Verdict: no best/);

  // Raw unknown row handed straight to the formatter is also never best/verified.
  const raw = formatQuoteComparison([{
    provider: 'unknown', coin: 'BTC', currency: 'CAD', pay: '30', receive: '0.027',
    fees: '3', feePct: '10', pricePerCoin: '1000', effectivePrice: '1111',
    source: 'https://evil.example/quote', quotedAt: at, flags: [],
  }]);
  assert.doesNotMatch(raw, /best effective price first|Verdict: best/);
  assert.match(raw, /unknown provider/);

  for (const [provider, source, pageProvider] of [
    ['Ramp Network', 'https://ramp.network/quote', 'Ramp Network'],
    ['Coinbase Inc', 'https://coinbase.com/quote', 'Coinbase'],
    ['ramp.network', 'https://ramp.network/quote', 'Ramp Network'],
  ]) {
    const rows = compareQuotes([{ ...base, provider, source }], {
      now,
      fetchedEvidence: [{
        url: source, at,
        text: `${pageProvider} BTC pay 30 CAD price 1000 receive 0.027 provider fee 2 network fee 1`,
      }],
    });
    assert.deepEqual(rows[0].flags, [], `${provider}: ${JSON.stringify(rows[0].flags)}`);
    assert.match(formatQuoteComparison(rows).split('\n')[0], /best effective price first/);
  }

  const wrongDomain = compareQuotes([
    { ...base, provider: 'Ramp Network', source: 'https://evil.example/quote' },
  ], {
    now,
    fetchedEvidence: [{
      url: 'https://evil.example/quote', at,
      text: 'Ramp Network BTC pay 30 CAD price 1000 receive 0.027 provider fee 2 network fee 1',
    }],
  });
  assert.ok(wrongDomain[0].flags.some((f) => /official domain/.test(f)),
    JSON.stringify(wrongDomain[0].flags));
});

test('484 task drift: object-inserted corrections replace old constraint and keep unrelated', () => {
  for (const correction of [
    'Switch storage from Postgres to SQLite',
    'Change the database from Postgres to SQLite',
    'Move storage from PostgreSQL to SQLite',
    'Migrate storage from Postgres to SQLite',
    'No more Postgres, use SQLite',
  ]) {
    const constraints = extractConstraints(
      `Must use Postgres for storage. Must use Redis for cache. ${correction}`);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} drops Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${correction} keeps Redis: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /SQLite/.test(c)), `${correction} adds SQLite: ${JSON.stringify(constraints)}`);
  }
});

test('484 landing: unsupported USDC Solana / USDT Tron are blocked before RPC', async () => {
  const SOL_ADDR = 'So11111111111111111111111111111111111111112';
  const TRON_ADDR = 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7';
  for (const [coin, address, network] of [
    ['USDC', SOL_ADDR, 'solana'],
    ['USDT', TRON_ADDR, 'tron'],
  ]) {
    const v = validateCoinAddress(coin, address, network);
    assert.equal(v.ok, false, `${coin} on ${network} blocked by validation`);
    assert.match(v.error, /does not deliver on/);
    let fetched = 0;
    const res = await verifyLanding({
      coin, address, network, txHash: 'x',
      fetchImpl: async () => { fetched += 1; throw new Error('no RPC expected'); },
    });
    assert.equal(res.verified, false);
    assert.equal(res.ok, false);
    assert.equal(fetched, 0, `${coin} on ${network} fails before any RPC`);
  }
  // Supported EVM USDC still validates.
  assert.equal(validateCoinAddress('USDC', '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', 'base').ok, true);
});
