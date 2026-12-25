import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { runCcScript, loadCheckpoint, listReceipts } from '../lib/cc-script.mjs';

// audit446 (audit-444 rank2): CC claim-brick + full-resend overage.
// A crash after the per-tx claim but before persist left a claim
// file that made every retry duplicate:true verified:false with 0
// receipts forever. Now a stale claim (age > 10min lease, or holder
// pid dead) with no receipt and no partial leg recorded for that tx
// is reclaimable under the verify lock; fresh claim / receipt /
// recorded leg stays duplicate, concurrent winner still 1 receipt.
// A 50% partial then a provider full-resend 100% leg was rejected
// over-110pct-cumulative with 0 receipts and 150% received stuck
// partial forever. Now leg-alone <=110% with cumulative >110%
// completes flagged OVERAGE at the cumulative actual (cap 250%
// cumulative, past that an exact manual-review blocker, no
// receipt); a leg alone >110% stays rejected unrelated.

const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const args = { coin: 'BTC', payCad: 100, address: BTC_ADDR };
const mkDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'cc-audit446-'));

function mockFetch(txSats) {
  return async (url) => {
    const u = String(url);
    if (u.includes('mempool.space')) {
      const m = u.match(/\/tx\/([0-9a-f]{64})/i);
      if (m) {
        const sats = txSats.get(m[1].toLowerCase());
        if (sats == null) return { ok: false, status: 404, json: async () => ({}) };
        return { ok: true, json: async () => ({
          status: { confirmed: true, block_height: 900000, block_time: Math.floor(Date.now() / 1000) },
          vout: [{ scriptpubkey_address: BTC_ADDR, value: sats }],
        }) };
      }
      return { ok: true, json: async () => ({ chain_stats: { funded_txo_sum: 500000, spent_txo_sum: 0 } }) };
    }
    const ts = Math.floor(Date.now() / 1000);
    return { ok: true, json: async () => ({ bitcoin: { cad: 66000, last_updated_at: ts }, ethereum: { cad: 2200, last_updated_at: ts }, solana: { cad: 85, last_updated_at: ts } }) };
  };
}
const tx = (ch) => ch.repeat(64);
async function setup() {
  const dir = await mkDir();
  const txSats = new Map();
  const fetchImpl = mockFetch(txSats);
  const prep = await runCcScript(args, { stateDir: dir, fetchImpl, userPrompt: 'real run not simulation' });
  assert.equal(prep.plan.mode, 'real');
  const quoted = prep.plan.route.receiveCoin;
  assert.ok(quoted > 0);
  const setPct = (hash, pct) => txSats.set(hash, Math.round(quoted * 1e8 * pct));
  const verify = (hash) => runCcScript(args, { stateDir: dir, fetchImpl, verifyTx: hash, userPrompt: 'real run not simulation' });
  const legs = async () => (await loadCheckpoint({ dir, taskId: prep.taskId }))?.partialLegs || [];
  const claimPath = (hash) => path.join(dir, 'claims',
    `${createHash('sha256').update(hash.toLowerCase()).digest('hex')}.json`);
  const plantClaim = async (hash, { ageMs = 0, pid = process.pid } = {}) => {
    await fs.mkdir(path.join(dir, 'claims'), { recursive: true });
    await fs.writeFile(claimPath(hash), JSON.stringify({
      txHash: hash, at: new Date(Date.now() - ageMs).toISOString(), pid,
    }));
  };
  return { dir, prep, quoted, setPct, verify, legs, plantClaim };
}
const stepState = (out, step) => out.plan.steps.find((s) => s.step === step)?.state;
const near = (a, b, tol) => Math.abs(a - b) <= tol;

test('audit446 stale claim, no receipt/leg: reclaim verifies with one receipt', async () => {
  const { dir, setPct, verify, plantClaim } = await setup();
  try {
    setPct(tx('a'), 1.0);
    await plantClaim(tx('a'), { ageMs: 11 * 60_000 }); // crash after claim, lease expired
    const out = await verify(tx('a'));
    assert.equal(out.duplicate, false);
    assert.equal(out.landing.verified, true);
    assert.equal(out.landing.complete, true);
    assert.equal(stepState(out, 'verify-landing'), 'done');
    assert.equal(stepState(out, 'receipt'), 'done');
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit446 fresh claim stays duplicate, no receipt', async () => {
  const { dir, setPct, verify, plantClaim } = await setup();
  try {
    setPct(tx('b'), 1.0);
    await plantClaim(tx('b'), { ageMs: 1000 }); // another verify owns it right now
    const out = await verify(tx('b'));
    assert.equal(out.duplicate, true);
    assert.equal(out.landing.verified, false);
    assert.equal(out.receipt, null);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit446 stale claim but receipt exists: duplicate, never a second receipt', async () => {
  const { dir, setPct, verify, plantClaim } = await setup();
  try {
    setPct(tx('c'), 1.0);
    const first = await verify(tx('c'));
    assert.equal(first.landing.complete, true);
    await plantClaim(tx('c'), { ageMs: 60 * 60_000 }); // age the claim past lease
    const again = await verify(tx('c'));
    assert.equal(again.duplicate, true);
    assert.equal(again.receipt, null);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit446 stale claim but leg recorded: duplicate, no double count, split completes', async () => {
  const { dir, quoted, setPct, verify, legs, plantClaim } = await setup();
  try {
    setPct(tx('d'), 0.5); setPct(tx('e'), 0.45);
    const first = await verify(tx('d'));
    assert.equal(first.partial, true);
    await plantClaim(tx('d'), { ageMs: 60 * 60_000 });
    const replay = await verify(tx('d'));
    assert.equal(replay.duplicate, true);
    assert.equal(replay.partial, true);
    assert.ok(near(replay.landing.cumulativeAmount, quoted * 0.5, quoted * 0.001), 'cumulative unchanged');
    assert.equal((await legs()).length, 1, 'leg counted once');
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
    const done = await verify(tx('e'));
    assert.equal(done.landing.complete, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit446 concurrent same tx: exactly one receipt', async () => {
  const { dir, setPct, verify } = await setup();
  try {
    setPct(tx('f'), 1.0);
    const [a, b] = await Promise.all([verify(tx('f')), verify(tx('f'))]);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
    assert.equal([a, b].filter((o) => o.receipt).length, 1, 'one winner');
    assert.equal([a, b].filter((o) => o.duplicate).length, 1, 'one duplicate loser');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit446 50% partial + 100% full-resend completes OVERAGE at cumulative actual', async () => {
  const { dir, quoted, setPct, verify } = await setup();
  try {
    setPct(tx('1'), 0.5); setPct(tx('2'), 1.0);
    const first = await verify(tx('1'));
    assert.equal(first.partial, true);
    const out = await verify(tx('2'));
    assert.equal(out.landing.verified, true);
    assert.equal(out.landing.complete, true);
    assert.equal(out.landing.partial, false);
    assert.equal(out.landing.overage, true);
    assert.ok(near(out.landing.cumulativeAmount, quoted * 1.5, quoted * 0.001), 'cumulative 150%');
    assert.ok(near(out.landing.overageAmount, quoted * 0.5, quoted * 0.001), 'overage amount 50% of quote');
    assert.ok(Math.abs(out.landing.overagePct - 50) < 0.2, `overagePct ${out.landing.overagePct}`);
    assert.match(out.text, /verified OVERAGE/);
    assert.match(out.text, /over by/);
    assert.equal(stepState(out, 'verify-landing'), 'done');
    assert.equal(stepState(out, 'receipt'), 'done');
    const receipts = await listReceipts({ dir, limit: Infinity });
    assert.equal(receipts.length, 1, 'exactly one receipt');
    assert.ok(near(receipts[0].receiveCoin, quoted * 1.5, quoted * 0.001), 'receipt is cumulative actual');
    assert.equal(receipts[0].landing.overage, true, 'overage persisted in receipt');
    assert.ok(near(receipts[0].landing.overageAmount, quoted * 0.5, quoted * 0.001));
    assert.ok(Math.abs(receipts[0].landing.overagePct - 50) < 0.2);
    assert.equal(receipts[0].landing.legs.length, 2, 'both legs on receipt');
    assert.equal(out.wealthEvidence.length, 1);
    assert.ok(near(out.wealthEvidence[0].amount, quoted * 1.5, quoted * 0.001), 'wealth at cumulative actual');
    assert.equal(out.wealthEvidence[0].overage, true, 'wealth flagged overage');
    assert.ok(near(out.wealthEvidence[0].overageAmount, quoted * 0.5, quoted * 0.001));
    assert.ok(Math.abs(out.wealthEvidence[0].overagePct - 50) < 0.2);
    assert.match(out.text, /landed OVERAGE of quote/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit446 single 150% leg, no prior partial: rejected unrelated, legit still verifies', async () => {
  const { dir, setPct, verify, legs } = await setup();
  try {
    setPct(tx('3'), 1.5); setPct(tx('4'), 1.0);
    const over = await verify(tx('3'));
    assert.equal(over.receipt, null);
    assert.equal(over.landing.verified, false);
    assert.equal(over.landing.rejected, 'over-110pct-cumulative');
    assert.equal((await legs()).length, 0);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
    const legit = await verify(tx('4'));
    assert.equal(legit.landing.verified, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit446 leg alone over 110% after partial rejected, partial proof retained', async () => {
  const { dir, quoted, setPct, verify, legs } = await setup();
  try {
    setPct(tx('5'), 0.5); setPct(tx('6'), 1.5);
    await verify(tx('5'));
    const over = await verify(tx('6'));
    assert.equal(over.receipt, null);
    assert.equal(over.landing.rejected, 'over-110pct-cumulative');
    assert.equal(over.partial, true, 'prior partial still proven');
    assert.ok(near(over.landing.cumulativeAmount, quoted * 0.5, quoted * 0.001));
    assert.equal((await legs()).length, 1, 'rejected leg unrecorded');
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit446 cumulative over 250% is exact manual-review blocker, no receipt', async () => {
  const { dir, quoted, setPct, verify, legs } = await setup();
  try {
    setPct(tx('7'), 0.5); setPct(tx('8'), 2.1); // 50 + 210 = 260% cumulative
    await verify(tx('7'));
    const out = await verify(tx('8'));
    assert.equal(out.receipt, null);
    assert.equal(out.landing.verified, false);
    assert.equal(out.landing.rejected, 'over-250pct-cumulative-manual-review');
    assert.match(out.landing.error, /exact blocker: manual review/);
    assert.match(out.text, /manual review/);
    assert.equal(out.partial, true, 'prior partial proof retained');
    assert.ok(near(out.landing.cumulativeAmount, quoted * 0.5, quoted * 0.001));
    assert.equal((await legs()).length, 1, 'blocked leg unrecorded');
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0, 'no receipt past cap');
    assert.notEqual(stepState(out, 'receipt'), 'done');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
