import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buyCalc, fetchPrices, validateCoinAddress, receiptRecord } from '../lib/cc-crypto.mjs';
import { runMoneyTool, buildTxPreview } from '../lib/money.mjs';
import { maskVaultValue } from '../lib/secrets-vault.mjs';
import { appendReceipt, listReceipts } from '../lib/cc-script.mjs';

const ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';
const CARD = '4242 4242 4242 4242';
const SEED = 'seed phrase: ' + Array(11).fill('abandon').join(' ') + ' about';

test('buyCalc uses exact BigInt fee and spread math with full breakdown', () => {
  const c = buyCalc({ payCad: 100, priceCad: 66189.05, providerFeePct: 3.99, spreadPct: 0.5, fixedFeeCad: 0, networkFeeCoin: 0, coin: 'BTC' });
  assert.equal(c.ok, true);
  assert.equal(c.exact.feeCad, '3.99');
  assert.equal(c.exact.netCad, '96.01');
  assert.equal(c.exact.effectivePriceCad, '66519.99525');
  assert.equal(c.exact.receiveCoin, '0.001443325418758204');
  assert.equal(c.feeCad, 3.99);
  assert.ok(Math.abs(c.totalCostPct - 4.46) < 0.05, String(c.totalCostPct));
  assert.match(c.exact.formula, /spreadPct\/100/);
  assert.equal(buyCalc({ payCad: 100, priceCad: 66000, providerFeePct: -1, spreadPct: 0, fixedFeeCad: 0, networkFeeCoin: 0 }).ok, false);
});

test('live prices carry source and time, stale fallback refused', async () => {
  const at = new Date('2026-12-19T12:00:00Z');
  const cg = await fetchPrices(['BTC'], {
    now: () => at,
    fetchImpl: async () => ({ ok: true, json: async () => ({ bitcoin: { cad: 66000, usd: 45000, last_updated_at: 1797681600 } }) }),
  });
  assert.equal(cg.prices.BTC.source, 'api.coingecko.com');
  assert.ok(cg.prices.BTC.updatedAt);
  assert.equal(cg.prices.BTC.fetchedAt, at.toISOString());
  let n = 0;
  const kr = await fetchPrices(['BTC'], {
    now: () => at,
    fetchImpl: async () => (++n === 1 ? { ok: false, status: 429, json: async () => ({}) } : { ok: true, json: async () => ({ result: { XXBTZCAD: { c: ['66100'] } } }) }),
  });
  assert.equal(kr.ok, false, 'Kraken last-trade of unknown age is refused, never relabelled fresh');
  assert.match(kr.error, /no stale fallback/);
});

test('wallet address validation rejects mixed bech32 and bad SOL key length, warns on missing checksum', () => {
  assert.equal(validateCoinAddress('BTC', 'BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ').ok, true);
  assert.equal(validateCoinAddress('BTC', 'Bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq').ok, false);
  assert.equal(validateCoinAddress('SOL', '11111111111111111111111111111111111111111111').ok, false);
  assert.equal(validateCoinAddress('SOL', '11111111111111111111111111111111').ok, false);
  const lower = validateCoinAddress('ETH', ADDR.toLowerCase());
  assert.equal(lower.ok, true);
  assert.match(lower.warnings.join(' '), /No EIP-55/);
  assert.equal(validateCoinAddress('ETH', '0xde0b295669a9fd93d5f28d9ec85e40f4cb697bae'.replace('bae', 'BAE')).ok, false);
});

test('unsigned tx preview is watch-only, refuses secrets, and labels gas source/time', () => {
  const refusedCard = buildTxPreview({ to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20', note: CARD });
  assert.equal(refusedCard.ok, false);
  assert.match(refusedCard.error, /Refused: secret material/);
  const refusedSeed = buildTxPreview({ to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20', seed: SEED });
  assert.equal(refusedSeed.ok, false);
  const noGas = buildTxPreview({ to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20' });
  assert.equal(noGas.watchOnly, true);
  assert.equal(noGas.signing.startsWith('none'), true);
  assert.equal(noGas.unsignedTx.watchOnly, true);
  assert.match(noGas.warnings.join(' '), /Gas price has no source\/time label/);
  const labelled = buildTxPreview({ to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20', gasSource: 'https://gas.example/api', gasCheckedAt: '2026-12-19T12:00:00Z' });
  assert.equal(labelled.summary.gasSource, 'https://gas.example/api');
  assert.equal(labelled.summary.gasCheckedAt, '2026-12-19T12:00:00Z');
  assert.ok(!labelled.warnings.some((w) => /Gas price has no source/.test(w)));
});

test('receipts store source+time, redact card/seed, list back, and never echo secrets', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-receipts-'));
  try {
    const rec = receiptRecord({ provider: 'Banxa', coin: 'BTC', payCad: 100, receiveCoin: 0.00144, source: 'api.coingecko.com', quotedAt: '2026-12-19T12:00:00Z', note: `paid with ${CARD}`, txHash: '0xabc' });
    assert.equal(rec.evidence, 'unverified', 'a hash alone is not verified on-chain proof');
    const verified = receiptRecord({ provider: 'Banxa', coin: 'BTC', payCad: 100, receiveCoin: 0.00144, txHash: '0xabc', verified: true, evidence: 'live' });
    assert.equal(verified.evidence, 'live');
    assert.ok(!JSON.stringify(rec).includes('4242'), 'card never in receipt');
    await appendReceipt({ ...rec, cardNumber: CARD, seedPhrase: SEED }, { dir });
    const file = await readFile(path.join(dir, 'receipts.jsonl'), 'utf8');
    assert.ok(!file.includes('4242'));
    assert.ok(!file.includes('abandon'));
    assert.ok(!file.includes('cardNumber'));
    const rows = await listReceipts({ dir });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, 'api.coingecko.com');
    const viaTool = await runMoneyTool({ action: 'receipt_record', provider: 'Banxa', coin: 'BTC', payCad: 50, receiveCoin: 0.0007, note: `test ${CARD}`, source: 'given', quotedAt: '2026-12-19T12:00:00Z' }, { stateDir: dir });
    assert.match(viaTool, /Receipt saved \(unverified/);
    assert.ok(!viaTool.includes('4242'));
    const listed = await runMoneyTool({ action: 'receipts_list' }, { stateDir: dir });
    assert.match(listed, /Banxa/);
    assert.match(listed, /source given @/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('vault display masks card numbers and seeds', () => {
  const card = maskVaultValue('my-card', CARD, 'card');
  assert.ok(!card.includes('4242 4242') && !card.includes(CARD));
  assert.match(card, /ending 4242/);
  const seed = maskVaultValue('seed-phrase', SEED, 'seed-phrase');
  assert.ok(!seed.includes('abandon'));
  assert.match(seed, /hidden/);
  const key = maskVaultValue('private-key', '0x' + 'ab'.repeat(32), 'private-key');
  assert.ok(!key.includes('abab'));
  assert.match(key, /hidden/);
  assert.equal(maskVaultValue('openai-key', 'sk-proj-abcdefghijklmnopqrstuvwxyz012345', 'openai-key'), 'sk-proj-abcdefghijklmnopqrstuvwxyz012345');
});
