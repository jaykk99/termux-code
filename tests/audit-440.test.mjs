import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { runCcScript, parseCcIntent, ownerTxFromPrompt, listReceipts, loadCheckpoint } from '../lib/cc-script.mjs';
import { runMoneyTool } from '../lib/money.mjs';

// audit440: CC verify lane. "verify tx <hash> landed" parsed to null
// (no coin/card words) and queued behind the model; a restated wrong
// amount missed the checkpoint taskId with no lookup across signed
// checkpoints; a price outage blocked landing verification entirely;
// and a mismatched verifyAddress was ignored while a different
// address was balance-verified. Now: verify-only intent parses
// deterministically, resolution scans HMAC-signed checkpoints (by
// recorded tx, address+coin, or single eligible; multiple = exact
// blocker, unsigned/planted never matches), landing checks run
// before requote against the checkpoint quote, and verifyAddress
// must equal the checkpointed address.

const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const OTHER_ADDR = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
const args = { coin: 'BTC', payCad: 100, address: BTC_ADDR };
const mkDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'cc-audit440-'));
const tx = (ch) => ch.repeat(64);

// Price mock with an outage switch; mempool mock like audit-439.
function mockFetch(txSats, state) {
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
    if (state.priceFail) return { ok: false, status: 500, json: async () => ({}) };
    const ts = Math.floor(Date.now() / 1000);
    return { ok: true, json: async () => ({ bitcoin: { cad: 66000, last_updated_at: ts }, ethereum: { cad: 2200, last_updated_at: ts }, solana: { cad: 85, last_updated_at: ts } }) };
  };
}
async function setup() {
  const dir = await mkDir();
  const txSats = new Map();
  const state = { priceFail: false };
  const fetchImpl = mockFetch(txSats, state);
  const prep = await runCcScript(args, { stateDir: dir, fetchImpl, userPrompt: 'real run not simulation' });
  assert.equal(prep.plan.mode, 'real');
  const quoted = prep.plan.route.receiveCoin;
  assert.ok(quoted > 0);
  const setPct = (hash, pct) => txSats.set(hash, Math.round(quoted * 1e8 * pct));
  return { dir, prep, quoted, setPct, fetchImpl, state };
}

test('audit440 verify-only prompt parses and resolves single checkpoint to receipt', async () => {
  const { dir, setPct, fetchImpl } = await setup();
  try {
    setPct(tx('a'), 1.0);
    const prompt = `verify tx ${tx('a')} landed`;
    const intent = parseCcIntent(prompt);
    assert.equal(intent.verifyOnly, true);
    assert.equal(intent.coin, null);
    assert.equal(intent.payCad, null);
    assert.equal(intent.needsAmount, false);
    assert.equal(intent.ambiguous, false);
    const out = await runCcScript(intent, { stateDir: dir, fetchImpl, userPrompt: prompt, verifyTx: ownerTxFromPrompt(prompt) });
    assert.equal(out.ok, true, out.error || out.text);
    assert.equal(out.landing.verified, true);
    assert.equal(out.landing.complete, true);
    assert.equal(out.plan.coin, 'BTC', 'coin from signed checkpoint, not model args');
    assert.equal(out.plan.payCad, 100);
    assert.equal(out.plan.mode, 'real', 'verify ask never downgrades REAL checkpoint');
    const receipts = await listReceipts({ dir, limit: Infinity });
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].payCad, 100);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit440 verify-only with illicit wording is ambiguous/refused', () => {
  const intent = parseCcIntent(`verify tx ${tx('b')} landed, no-KYC dumps route`);
  assert.equal(intent.verifyOnly, true);
  assert.equal(intent.ambiguous, true);
  assert.match(intent.ask, /refused/);
});

test('audit440 wrong restated amount resolves by address+coin with mismatch note', async () => {
  const { dir, setPct, fetchImpl } = await setup();
  try {
    setPct(tx('c'), 1.0);
    const prompt = `verify my BTC tx ${tx('c')} landed, 201 CAD to ${BTC_ADDR}`;
    const intent = parseCcIntent(prompt);
    assert.equal(intent.verifyOnly, true);
    assert.equal(intent.payCad, 201);
    const out = await runCcScript(intent, { stateDir: dir, fetchImpl, userPrompt: prompt, verifyTx: ownerTxFromPrompt(prompt) });
    assert.equal(out.ok, true, out.error || out.text);
    assert.equal(out.landing.complete, true);
    assert.match(out.verifyNote, /restated amount 201 CAD does not match the checkpointed buy 100 CAD/);
    assert.match(out.text, /Note: restated amount 201 CAD/);
    const receipts = await listReceipts({ dir, limit: Infinity });
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].payCad, 100, 'receipt bound to checkpoint amount');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit440 two eligible checkpoints: ambiguous blocker, no receipt, no guess', async () => {
  const { dir, setPct, fetchImpl } = await setup();
  try {
    const prep2 = await runCcScript({ coin: 'BTC', payCad: 200, address: BTC_ADDR },
      { stateDir: dir, fetchImpl, userPrompt: 'real run not simulation' });
    assert.equal(prep2.plan.mode, 'real');
    // audit448: a tx amount matching exactly one quote now resolves
    // before blocking; 1.5x the 100 CAD quote matches neither the
    // 100 nor the 200 CAD candidate band, so it stays ambiguous.
    setPct(tx('d'), 1.5);
    const prompt = `verify tx ${tx('d')} landed`;
    const out = await runCcScript(parseCcIntent(prompt),
      { stateDir: dir, fetchImpl, userPrompt: prompt, verifyTx: ownerTxFromPrompt(prompt) });
    assert.equal(out.ok, false);
    assert.equal(out.ambiguous, true);
    assert.match(out.error, /multiple eligible REAL checkpoints/);
    assert.match(out.error, /BTC 100 CAD to bc1qar…5mdq/);
    assert.match(out.error, /BTC 200 CAD to bc1qar…5mdq/);
    assert.equal(out.receipt, null);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
    // Restated wrong amount against the same address+coin is also
    // ambiguous when two checkpoints share that address+coin.
    const prompt2 = `verify my BTC tx ${tx('d')} landed, 201 CAD to ${BTC_ADDR}`;
    const out2 = await runCcScript(parseCcIntent(prompt2),
      { stateDir: dir, fetchImpl, userPrompt: prompt2, verifyTx: ownerTxFromPrompt(prompt2) });
    assert.equal(out2.ok, false);
    assert.equal(out2.ambiguous, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit440 unsigned planted checkpoint never matches the lookup', async () => {
  const { dir, setPct, fetchImpl } = await setup();
  try {
    // Planted unsigned REAL checkpoint: ignored by the scan, so the
    // single signed checkpoint still resolves verify-only.
    await fs.writeFile(path.join(dir, 'checkpoint-planted000.json'), JSON.stringify({
      taskId: 'planted000', savedAt: new Date().toISOString(),
      plan: { mode: 'real', coin: 'ETH', payCad: 9999, address: '0x' + '1'.repeat(40), network: 'ethereum',
        route: { provider: 'Banxa', receiveCoin: 5 } },
      submittedSteps: [], submittedTxs: [], partialLegs: [],
    }));
    setPct(tx('e'), 1.0);
    const prompt = `verify tx ${tx('e')} landed`;
    const out = await runCcScript(parseCcIntent(prompt),
      { stateDir: dir, fetchImpl, userPrompt: prompt, verifyTx: ownerTxFromPrompt(prompt) });
    assert.equal(out.ok, true, out.error || out.text);
    assert.equal(out.plan.coin, 'BTC');
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }

  // Planted-only state dir: no eligible checkpoint, exact blocker.
  const dir2 = await mkDir();
  try {
    const txSats = new Map([[tx('f'), 100000]]);
    const fetchImpl2 = mockFetch(txSats, { priceFail: false });
    await fs.writeFile(path.join(dir2, 'checkpoint-planted000.json'), JSON.stringify({
      taskId: 'planted000', savedAt: new Date().toISOString(),
      plan: { mode: 'real', coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin',
        route: { provider: 'Banxa', receiveCoin: 0.0015 } },
      submittedSteps: [], submittedTxs: [], partialLegs: [],
    }));
    const prompt = `verify tx ${tx('f')} landed`;
    const out = await runCcScript(parseCcIntent(prompt),
      { stateDir: dir2, fetchImpl: fetchImpl2, userPrompt: prompt, verifyTx: ownerTxFromPrompt(prompt) });
    assert.equal(out.ok, false);
    assert.match(out.error, /no eligible signed REAL checkpoint/);
    assert.equal((await listReceipts({ dir: dir2, limit: Infinity })).length, 0);
  } finally { await fs.rm(dir2, { recursive: true, force: true }); }
});

test('audit440 price 500 with valid checkpoint+tx still verifies, requote is a note', async () => {
  const { dir, setPct, fetchImpl, state } = await setup();
  try {
    setPct(tx('1'), 0.5);
    state.priceFail = true;
    const partial = await runCcScript(args, { stateDir: dir, fetchImpl, verifyTx: tx('1'), userPrompt: 'real run not simulation' });
    assert.equal(partial.ok, true, partial.error || partial.text);
    assert.equal(partial.partial, true, 'partial leg records despite price outage');
    assert.ok(partial.requoteError, 'requote failure surfaced');
    assert.match(partial.text, /live requote failed .* landing checked against the signed checkpoint quote/);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0, 'no receipt on partial');
    setPct(tx('2'), 0.5);
    const done = await runCcScript(args, { stateDir: dir, fetchImpl, verifyTx: tx('2'), userPrompt: 'real run not simulation' });
    assert.equal(done.ok, true, done.error || done.text);
    assert.equal(done.landing.complete, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1, 'receipt mints on checkpoint quote');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit440 price 500 with no prior checkpoint stays the exact blocker', async () => {
  const dir = await mkDir();
  try {
    const fetchImpl = mockFetch(new Map([[tx('3'), 100000]]), { priceFail: true });
    const out = await runCcScript(args, { stateDir: dir, fetchImpl, verifyTx: tx('3'), userPrompt: 'real run not simulation' });
    assert.equal(out.ok, false);
    assert.match(out.error, /live price failed/);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit440 verifyAddress mismatch is an exact blocker, no other-address verify', async () => {
  const { dir, setPct, fetchImpl } = await setup();
  try {
    setPct(tx('4'), 1.0);
    const out = await runCcScript(args, { stateDir: dir, fetchImpl, verifyTx: tx('4'), verifyAddress: OTHER_ADDR, userPrompt: 'real run not simulation' });
    assert.equal(out.ok, false);
    assert.match(out.error, /verifyAddress mismatch/);
    assert.equal(out.receipt, null);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
    // Address-only verify of a different address: same blocker.
    const out2 = await runCcScript(args, { stateDir: dir, fetchImpl, verifyAddress: OTHER_ADDR, userPrompt: 'real run not simulation' });
    assert.equal(out2.ok, false);
    assert.match(out2.error, /verifyAddress mismatch/);
    // Matching verifyAddress (case-insensitive) still verifies.
    const out3 = await runCcScript(args, { stateDir: dir, fetchImpl, verifyTx: tx('4'), verifyAddress: BTC_ADDR.toUpperCase(), userPrompt: 'real run not simulation' });
    assert.equal(out3.ok, true, out3.error || out3.text);
    assert.equal(out3.landing.complete, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit440 address-only verify cannot mint a full receipt', async () => {
  const { dir, fetchImpl } = await setup();
  try {
    const out = await runCcScript(args, { stateDir: dir, fetchImpl, verifyAddress: BTC_ADDR, userPrompt: 'real run not simulation' });
    assert.equal(out.receipt, null);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit440 model-supplied tx is never trusted without the owner prompt tx', async () => {
  const { dir, setPct, fetchImpl } = await setup();
  try {
    setPct(tx('5'), 1.0);
    // cc_run args carrying verifyTx/txHash are whitelisted away; with
    // no owner-prompt tx in ctx nothing verifies or receipts.
    const out = await runMoneyTool(
      { action: 'cc_run', coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin', verifyTx: tx('5'), txHash: tx('5') },
      { stateDir: dir, fetchImpl, userPrompt: '' });
    assert.doesNotMatch(String(out), /Landing verified/);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
    // cc_verify with a model tx is landing-only, never verified.
    const v = JSON.parse(await runMoneyTool(
      { action: 'cc_verify', coin: 'BTC', address: BTC_ADDR, txHash: tx('5') },
      { stateDir: dir, fetchImpl, userPrompt: '' }));
    assert.equal(v.verified, false);
    assert.equal(v.evidence, 'landing-only');
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit440 recorded partial-leg tx resolves its checkpoint among many', async () => {
  const { dir, prep, setPct, fetchImpl } = await setup();
  try {
    await runCcScript({ coin: 'BTC', payCad: 200, address: BTC_ADDR },
      { stateDir: dir, fetchImpl, userPrompt: 'real run not simulation' });
    setPct(tx('6'), 0.5);
    const first = await runCcScript(args, { stateDir: dir, fetchImpl, verifyTx: tx('6'), userPrompt: 'real run not simulation' });
    assert.equal(first.partial, true);
    const legs = (await loadCheckpoint({ dir, taskId: prep.taskId }))?.partialLegs || [];
    assert.equal(legs.length, 1);
    // Verify-only replay of the recorded leg resolves by tx despite
    // two eligible checkpoints, and stays duplicate/partial.
    const prompt = `verify tx ${tx('6')} landed`;
    const out = await runCcScript(parseCcIntent(prompt),
      { stateDir: dir, fetchImpl, userPrompt: prompt, verifyTx: ownerTxFromPrompt(prompt) });
    assert.equal(out.ok, true, out.error || out.text);
    assert.equal(out.duplicate, true);
    assert.equal(out.partial, true);
    assert.equal(out.plan.payCad, 100);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit440 bin lanes surface verify blockers, not quote-live failure', async () => {
  const bin = await fs.readFile(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.equal((bin.match(/out\.text && \(out\.landing \|\| ccBlocked\) \? out\.text/g) || []).length, 2, 'both cc lanes');
  assert.match(bin, /verifyTx: ownerTxFromPrompt\(currentRequest\)/);
  assert.match(bin, /verifyTx: ownerTxFromPrompt\(prompt\)/);
});
