import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { runCcScript, loadCheckpoint, listReceipts } from '../lib/cc-script.mjs';

// audit439: CC landing partial / split / concurrent. A 91% landing
// was silent Done, a 50% split leg was rejected and unrecorded
// (split permanently unverifiable), and concurrent verify of one
// tx minted two receipts. Now: 1%-<90% cumulative records partial
// legs in the signed checkpoint with no receipt, split legs
// accumulate to >=90% for one receipt, 90-100% completes flagged
// SHORT, dust <1% and cumulative >110% are rejected unrecorded,
// and a per-tx atomic claim + per-task verify lock make concurrent
// verifies count each tx exactly once.

const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const args = { coin: 'BTC', payCad: 100, address: BTC_ADDR };
const mkDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'cc-audit439-'));

// txSats: Map txHash -> sats credited. Price mock like audit-433.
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
  return { dir, prep, quoted, setPct, verify, legs };
}
const stepState = (out, step) => out.plan.steps.find((s) => s.step === step)?.state;
const near = (a, b, tol = 2e-8) => Math.abs(a - b) <= tol;

test('audit439 91% landing verifies flagged SHORT, never silent Done', async () => {
  const { dir, quoted, setPct, verify } = await setup();
  try {
    setPct(tx('a'), 0.91);
    const out = await verify(tx('a'));
    assert.equal(out.landing.verified, true);
    assert.equal(out.landing.complete, true);
    assert.equal(out.landing.short, true);
    assert.ok(near(out.landing.shortfallAmount, quoted * 0.09, quoted * 0.001), `shortfall ${out.landing.shortfallAmount}`);
    assert.ok(Math.abs(out.landing.shortfallPct - 9) < 0.2);
    assert.match(out.text, /verified SHORT/);
    assert.match(out.text, /short by/);
    assert.equal(stepState(out, 'verify-landing'), 'done');
    assert.equal(stepState(out, 'receipt'), 'done');
    const receipts = await listReceipts({ dir, limit: Infinity });
    assert.equal(receipts.length, 1);
    assert.ok(near(receipts[0].receiveCoin, quoted * 0.91, quoted * 0.001), 'receipt records actual, not quote');
    assert.ok(receipts[0].landing.shortfallAmount > 0, 'shortfall persisted in receipt');
    assert.ok(receipts[0].landing.shortfallPct > 8);
    assert.equal(receipts[0].landing.legs.length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit439 100% landing verifies clean, no shortfall flag', async () => {
  const { dir, setPct, verify } = await setup();
  try {
    setPct(tx('b'), 1.0);
    const out = await verify(tx('b'));
    assert.equal(out.landing.verified, true);
    assert.equal(out.landing.short, false);
    assert.doesNotMatch(out.text, /SHORT/);
    const receipts = await listReceipts({ dir, limit: Infinity });
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].landing.shortfallAmount, null);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit439 50% leg records partial, no receipt, steps not done', async () => {
  const { dir, quoted, setPct, verify, legs } = await setup();
  try {
    setPct(tx('c'), 0.5);
    const out = await verify(tx('c'));
    assert.equal(out.receipt, null);
    assert.equal(out.partial, true);
    assert.equal(out.landing.partial, true);
    assert.equal(out.landing.verified, false, 'partial is not verified-complete');
    assert.ok(near(out.landing.cumulativeAmount, quoted * 0.5, quoted * 0.001));
    assert.ok(near(out.landing.remainderAmount, quoted * 0.5, quoted * 0.001));
    assert.match(out.text, /PARTIAL landing: landed .* of quoted .* remainder .* still open/);
    assert.equal(stepState(out, 'verify-landing'), 'partial');
    assert.notEqual(stepState(out, 'receipt'), 'done');
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0, 'no receipt on partial');
    const recorded = await legs();
    assert.equal(recorded.length, 1, 'leg persisted in signed checkpoint');
    assert.equal(recorded[0].txHash, tx('c'));
    assert.ok(near(recorded[0].actualAmount, quoted * 0.5, quoted * 0.001));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit439 split 50+45 completes with one receipt recording total and legs', async () => {
  const { dir, quoted, setPct, verify } = await setup();
  try {
    setPct(tx('d'), 0.5); setPct(tx('e'), 0.45);
    const first = await verify(tx('d'));
    assert.equal(first.partial, true);
    const second = await verify(tx('e'));
    assert.equal(second.landing.verified, true);
    assert.equal(second.landing.complete, true);
    assert.equal(second.landing.short, true, '95% cumulative is short-flagged');
    assert.equal(stepState(second, 'verify-landing'), 'done');
    assert.equal(stepState(second, 'receipt'), 'done');
    const receipts = await listReceipts({ dir, limit: Infinity });
    assert.equal(receipts.length, 1, 'exactly one receipt for the split');
    assert.ok(near(receipts[0].receiveCoin, quoted * 0.95, quoted * 0.001), 'receipt total is cumulative actual');
    assert.equal(receipts[0].landing.legs.length, 2);
    assert.deepEqual(receipts[0].landing.legs.map((l) => l.txHash).sort(), [tx('d'), tx('e')].sort());
    // Replaying either leg after completion is duplicate, no second receipt.
    const replay = await verify(tx('d'));
    assert.equal(replay.duplicate, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit439 same leg replay never double-counts, split still completes', async () => {
  const { dir, quoted, setPct, verify, legs } = await setup();
  try {
    setPct(tx('f'), 0.5); setPct(tx('1'), 0.45);
    await verify(tx('f'));
    const replay = await verify(tx('f'));
    assert.equal(replay.duplicate, true);
    assert.equal(replay.partial, true);
    assert.ok(near(replay.landing.cumulativeAmount, quoted * 0.5, quoted * 0.001), 'cumulative unchanged');
    assert.equal((await legs()).length, 1);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
    const done = await verify(tx('1'));
    assert.equal(done.landing.complete, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit439 dust 0.5% rejected unrecorded, legit landing still verifies after', async () => {
  const { dir, setPct, verify, legs } = await setup();
  try {
    setPct(tx('2'), 0.005); setPct(tx('3'), 1.0);
    const dust = await verify(tx('2'));
    assert.equal(dust.receipt, null);
    assert.equal(dust.landing.verified, false);
    assert.equal(dust.landing.rejected, 'dust-below-1pct');
    assert.match(dust.landing.error, /dust below 1%/);
    assert.equal((await legs()).length, 0, 'dust not recorded as a leg');
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
    const legit = await verify(tx('3'));
    assert.equal(legit.landing.verified, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit439 over 110% rejected unrecorded, legit landing still verifies after', async () => {
  const { dir, setPct, verify, legs } = await setup();
  try {
    setPct(tx('4'), 1.15); setPct(tx('5'), 1.0);
    const over = await verify(tx('4'));
    assert.equal(over.receipt, null);
    assert.equal(over.landing.verified, false);
    assert.equal(over.landing.rejected, 'over-110pct-cumulative');
    assert.equal((await legs()).length, 0);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
    const legit = await verify(tx('5'));
    assert.equal(legit.landing.verified, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit439 concurrent verify same tx: exactly one receipt, one duplicate', async () => {
  const { dir, setPct, verify } = await setup();
  try {
    setPct(tx('6'), 1.0);
    const [a, b] = await Promise.all([verify(tx('6')), verify(tx('6'))]);
    const receipts = await listReceipts({ dir, limit: Infinity });
    assert.equal(receipts.length, 1, 'one receipt under concurrency');
    assert.equal([a, b].filter((o) => o.receipt).length, 1, 'one winner');
    assert.equal([a, b].filter((o) => o.duplicate).length, 1, 'one duplicate loser');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit439 concurrent split legs both count once and complete', async () => {
  const { dir, quoted, setPct, verify, legs } = await setup();
  try {
    setPct(tx('7'), 0.5); setPct(tx('8'), 0.45);
    const [a, b] = await Promise.all([verify(tx('7')), verify(tx('8'))]);
    assert.equal([a, b].filter((o) => o.partial).length, 1, 'first leg partial');
    assert.equal([a, b].filter((o) => o.landing?.complete).length, 1, 'second leg completes');
    const receipts = await listReceipts({ dir, limit: Infinity });
    assert.equal(receipts.length, 1);
    assert.ok(near(receipts[0].receiveCoin, quoted * 0.95, quoted * 0.001));
    assert.equal(receipts[0].landing.legs.length, 2, 'both legs counted exactly once');
    assert.equal((await legs()).length, 2);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
