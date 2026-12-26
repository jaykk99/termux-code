import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { rankProviders, formatProviderRanking, PROVIDERS_RESEARCHED_AT } from '../lib/cc-crypto.mjs';
import { buildCcPlan, formatCcPlan, pickRoute, runCcScript, checkoutPrepFor } from '../lib/cc-script.mjs';
import { validateRealEvidence, wealthReportLines, ccWealthEvidence } from '../lib/evidence.mjs';

// audit442 (audit-438 rank4): money completion chain. (1) Fee cliff:
// a >30d provider snapshot zeroed every route and hard-blocked REAL.
// Now stale degrades to estimate-labelled priced rows, route non-null,
// REAL prepare allowed to the owner tap with a warning blocker-note.
// Fee numbers/date are NOT changed (no live re-research this slice).
// (2) Checkout honesty: no browser driver fills/drives checkout, so
// plan/format say prepared-for-your-tap; owner opens/fills/confirms.
// (3) Wealth chain-aware: BTC 64hex / SOL base58 / EVM 0x64 bound to
// coin/network/address/explorer; signed-checkpoint verified receipt
// (full or labelled partial) feeds wealth at the landed amount.

const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const ETH_ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';
const SOL_ADDR = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const at = (iso) => () => new Date(iso);

test('audit442 stale snapshot: priced estimate rows, route non-null, exact never claimed', () => {
  const stale = rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000, now: at('2027-01-18T00:00:00Z') });
  const priced = stale.filter((r) => r.ok);
  assert.ok(priced.length >= 3, `stale must still price routes, got ${JSON.stringify(stale)}`);
  for (const r of priced) {
    assert.equal(r.stale, true);
    assert.equal(r.researchedAt, PROVIDERS_RESEARCHED_AT);
    assert.equal(r.ageDays, 31);
    assert.equal(r.exactReceive, false, 'stale snapshot never claims exact receive');
    assert.match(r.warning, /estimate only, verify exact coin received at checkout tap/);
    assert.ok(r.receiveCoin > 0);
  }
  const route = pickRoute(stale);
  assert.ok(route, 'stale ranking must still pick a route (no fee cliff)');
  assert.match(route.pickedWhy, /stale fee snapshot.*estimate only/);
  const text = formatProviderRanking(stale, { coin: 'BTC', payCad: 200, priceCad: 100000, source: 'test', fetchedAt: '2027-01-18T00:00:00Z' });
  assert.match(text, /STALE FEE SNAPSHOT.*estimate only/);
  assert.match(text, /not hard-blocked/);
});

test('audit442 fresh snapshot unchanged: same numbers, no stale label', () => {
  const fresh = rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000, now: at('2026-12-24T00:00:00Z') });
  const stale = rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000, now: at('2027-01-18T00:00:00Z') });
  assert.ok(fresh.some((r) => r.ok));
  for (const r of fresh) assert.equal(r.stale, undefined, 'fresh rows carry no stale flag');
  const byName = new Map(stale.map((r) => [r.provider, r]));
  for (const r of fresh.filter((x) => x.ok)) {
    assert.equal(byName.get(r.provider).receiveCoin, r.receiveCoin, 'stale degrades the label, never the numbers');
  }
  // Boundary (audit473): 6 days fresh, 7 days stale.
  assert.ok(rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000, now: at('2026-12-24T00:00:00Z') }).every((r) => !r.stale));
  assert.ok(rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000, now: at('2026-12-25T00:00:00Z') }).filter((r) => r.ok).every((r) => r.stale));
});

test('audit442 stale REAL prepare: allowed to owner tap, warning blocker-note not hard block', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-audit442-'));
  try {
    const fetchImpl = async () => {
      const ts = Math.floor(Date.now() / 1000);
      return { ok: true, json: async () => ({ bitcoin: { cad: 66000, last_updated_at: ts } }) };
    };
    const out = await runCcScript(
      { coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin' },
      { stateDir: dir, fetchImpl, userPrompt: 'real run not simulation', now: at('2027-01-18T00:00:00Z') },
    );
    assert.equal(out.ok, true, out.error || out.text);
    assert.equal(out.plan.mode, 'real');
    assert.ok(out.plan.route, 'stale fees must not zero the REAL route');
    assert.deepEqual(out.plan.blockers, [], 'stale snapshot is not a hard blocker');
    assert.match(out.text, /STALE FEE SNAPSHOT \(blocker-note, not a hard block\)/);
    assert.match(out.text, /estimate only, verify exact coin received at checkout tap/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit442 checkout honesty: prepared for your tap, no drives/fill claim', () => {
  const rows = rankProviders({ coin: 'ETH', payCad: 100, priceCad: 2200, now: at('2026-12-25T00:00:00Z') });
  const plan = buildCcPlan({ coin: 'ETH', payCad: 100, address: ETH_ADDR, network: 'ethereum', priceCad: 2200, priceSource: 'test', fetchedAt: new Date().toISOString(), rows });
  assert.ok(Array.isArray(plan.checkout.preparedForTap));
  assert.equal(plan.checkout.automatable, undefined);
  assert.ok(plan.checkout.ownerTap.some((s) => /open the official domain.*fill/.test(s)));
  const text = formatCcPlan(plan);
  assert.match(text, /Prepared for your tap:/);
  assert.doesNotMatch(text, /Script drives|prefill|fill card fields from the vault/);
  assert.doesNotMatch(JSON.stringify(plan.checkout), /Script drives|prefill|fill card fields from the vault/);
  const banxa = checkoutPrepFor('Banxa');
  assert.ok(banxa.fields.every((f) => f.automatable === undefined));
  assert.ok(banxa.fields.some((f) => /cardNumber/.test(f.field) && f.preparedForTap === false && /owner fills/.test(f.source)));
});

const nowIso = () => new Date().toISOString();
const btcEntry = {
  kind: 'tx', harnessVerified: true, amount: 0.0015, asset: 'BTC', network: 'bitcoin', address: BTC_ADDR,
  txHash: 'a'.repeat(64), explorerUrl: `https://mempool.space/tx/${'a'.repeat(64)}`, checkedAt: nowIso(),
};
const solSig = 'z'.repeat(88);
const solEntry = {
  kind: 'tx', harnessVerified: true, amount: 1.25, asset: 'SOL', network: 'solana', address: SOL_ADDR,
  txHash: solSig, explorerUrl: `https://solscan.io/tx/${solSig}`, checkedAt: nowIso(),
};
const evmEntry = {
  kind: 'tx', harnessVerified: true, amount: 0.05, asset: 'ETH', network: 'ethereum', address: ETH_ADDR,
  txHash: `0x${'cd'.repeat(32)}`, explorerUrl: `https://etherscan.io/tx/0x${'cd'.repeat(32)}`, checkedAt: nowIso(),
};

test('audit442 wealth chain-aware: BTC/SOL/EVM bound evidence accepted', () => {
  for (const e of [btcEntry, solEntry, evmEntry]) {
    const v = validateRealEvidence(e);
    assert.equal(v.ok, true, `${e.asset}: ${v.problems.join('; ')}`);
  }
  const lines = wealthReportLines({ realEvidence: [btcEntry, solEntry] }).join('\n');
  assert.match(lines, /Real tx: 0\.0015 BTC at bc1q.*on bitcoin/);
  assert.match(lines, /Real tx: 1\.25 SOL/);
  assert.match(wealthReportLines({}).join('\n'), /Real: not verified/);
});

test('audit442 wealth garbage/short/planted/cross-chain rejected', () => {
  const bad = [
    { ...btcEntry, txHash: `0x${'a'.repeat(64)}`, explorerUrl: `https://mempool.space/tx/0x${'a'.repeat(64)}` }, // BTC with 0x
    { ...btcEntry, txHash: 'abc123', explorerUrl: 'https://mempool.space/tx/abc123' }, // short
    { ...btcEntry, txHash: 'g'.repeat(64), explorerUrl: `https://mempool.space/tx/${'g'.repeat(64)}` }, // non-hex
    { ...solEntry, txHash: 'a'.repeat(64), explorerUrl: `https://solscan.io/tx/${'a'.repeat(64)}` }, // SOL hex
    { ...evmEntry, txHash: 'cd'.repeat(32), explorerUrl: `https://etherscan.io/tx/${'cd'.repeat(32)}` }, // EVM no 0x
    { ...btcEntry, explorerUrl: `https://etherscan.io/tx/${'a'.repeat(64)}` }, // explorer cross-chain
    { ...btcEntry, explorerUrl: `https://mempool.space/tx/${'b'.repeat(64)}` }, // planted url mismatch
    { ...btcEntry, network: 'ethereum' }, // coin/network mismatch
    { ...btcEntry, address: ETH_ADDR }, // address cross-chain
    { ...btcEntry, harnessVerified: false }, // model-supplied
    { ...btcEntry, amount: 0 },
  ];
  for (const e of bad) assert.equal(validateRealEvidence(e).ok, false, JSON.stringify(e));
});

test('audit442 ccWealthEvidence: signed checkpoint only, unverified counts nothing', () => {
  const plan = { coin: 'BTC', address: BTC_ADDR, network: 'bitcoin' };
  const landing = { complete: true, evidence: 'live', txHash: 'a'.repeat(64), explorerUrl: btcEntry.explorerUrl, checkedAt: nowIso(), cumulativeAmount: 0.0015, actualAmount: 0.0015 };
  const receipt = { evidence: 'live', coin: 'BTC', receiveCoin: 0.0015, txHash: 'a'.repeat(64), explorerUrl: btcEntry.explorerUrl, address: BTC_ADDR, network: 'bitcoin' };
  assert.equal(ccWealthEvidence({ receipt, landing, plan, signedCheckpoint: false }), null, 'unsigned/planted receipt never mints wealth');
  assert.equal(ccWealthEvidence({ receipt: { ...receipt, evidence: 'unverified' }, landing: { ...landing, evidence: 'unverified' }, plan, signedCheckpoint: true }), null);
  const entry = ccWealthEvidence({ receipt, landing, plan, signedCheckpoint: true });
  assert.equal(entry.amount, 0.0015);
  assert.equal(entry.asset, 'BTC');
  const partial = ccWealthEvidence({
    receipt: null, plan, signedCheckpoint: true,
    landing: { partial: true, evidence: 'live', txHash: 'b'.repeat(64), explorerUrl: `https://mempool.space/tx/${'b'.repeat(64)}`, checkedAt: nowIso(), cumulativeAmount: 0.0007, remainderAmount: 0.0008, quotedReceiveCoin: 0.0015 },
  });
  assert.equal(partial.partial, true);
  assert.equal(partial.amount, 0.0007, 'partial counts landed amount only');
  assert.match(wealthReportLines({ realEvidence: [partial] }).join('\n'), /partial landing, landed so far only, remainder 0\.0008 BTC still open/);
});

test('audit442 verified CC receipt feeds wealth; partial labelled; unverified does not', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-audit442-wealth-'));
  try {
    const txSats = new Map();
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes('mempool.space')) {
        const m = u.match(/\/tx\/([0-9a-f]{64})/i);
        if (m) {
          const sats = txSats.get(m[1].toLowerCase());
          if (sats == null) return { ok: false, status: 404, json: async () => ({}) };
          return { ok: true, json: async () => ({ status: { confirmed: true, block_height: 900000, block_time: Math.floor(Date.now() / 1000) }, vout: [{ scriptpubkey_address: BTC_ADDR, value: sats }] }) };
        }
        return { ok: true, json: async () => ({ chain_stats: { funded_txo_sum: 500000, spent_txo_sum: 0 } }) };
      }
      const ts = Math.floor(Date.now() / 1000);
      return { ok: true, json: async () => ({ bitcoin: { cad: 66000, last_updated_at: ts } }) };
    };
    const args = { coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin' };
    const prep = await runCcScript(args, { stateDir: dir, fetchImpl, userPrompt: 'real run not simulation' });
    assert.equal(prep.plan.mode, 'real');
    assert.deepEqual(prep.wealthEvidence, [], 'prepare alone is not wealth');
    const quoted = prep.plan.route.receiveCoin;
    const leg = (ch, pct) => txSats.set(ch.repeat(64), Math.round(quoted * 1e8 * pct));

    leg('a', 0.5);
    const partial = await runCcScript(args, { stateDir: dir, fetchImpl, userPrompt: `verify tx ${'a'.repeat(64)} landed`, verifyTx: 'a'.repeat(64) });
    assert.equal(partial.partial, true, partial.text);
    assert.equal(partial.wealthEvidence.length, 1);
    assert.equal(partial.wealthEvidence[0].partial, true);
    assert.ok(Math.abs(partial.wealthEvidence[0].amount - quoted * 0.5) < 1e-8, 'partial wealth = landed amount');
    assert.match(partial.text, /partial landing, landed so far only/);

    leg('b', 0.5);
    const done = await runCcScript(args, { stateDir: dir, fetchImpl, userPrompt: `verify tx ${'b'.repeat(64)} landed`, verifyTx: 'b'.repeat(64) });
    assert.equal(done.landing.complete, true, done.text);
    assert.equal(done.wealthEvidence.length, 1);
    assert.equal(done.wealthEvidence[0].partial, undefined);
    assert.ok(Math.abs(done.wealthEvidence[0].amount - quoted) < quoted * 0.01, 'wealth = actual landed cumulative, not a guess');
    assert.equal(done.wealthEvidence[0].txHash, 'b'.repeat(64));
    assert.match(done.text, /Real tx: .* BTC/);

    const garbage = await runCcScript(args, { stateDir: dir, fetchImpl, userPrompt: 'verify tx landed', verifyTx: 'not-a-tx' });
    assert.deepEqual(garbage.wealthEvidence ?? [], [], 'unverified/garbage verify mints no wealth');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
