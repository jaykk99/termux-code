import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { runCcScript, saveCheckpoint, loadCheckpoint, listReceipts, ccTaskId } from '../lib/cc-script.mjs';

const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const BTC_TX = 'b'.repeat(64);
const priceFetch = async () => {
  const ts = Math.floor(Date.now() / 1000);
  return { ok: true, json: async () => ({ bitcoin: { cad: 66000, last_updated_at: ts }, ethereum: { cad: 2200, last_updated_at: ts }, solana: { cad: 85, last_updated_at: ts } }) };
};
// Landing tx credits 0.00145 BTC, inside 10% of the 100 CAD quote.
const combinedFetch = async (url) => {
  if (String(url).includes('mempool.space')) {
    if (String(url).includes('/tx/')) {
      return { ok: true, json: async () => ({ status: { confirmed: true, block_height: 900000, block_time: Math.floor(Date.now() / 1000) }, vout: [{ scriptpubkey_address: BTC_ADDR, value: 145000 }] }) };
    }
    return { ok: true, json: async () => ({ chain_stats: { funded_txo_sum: 195000, spent_txo_sum: 50000 } }) };
  }
  return priceFetch(url);
};
const args = { coin: 'BTC', payCad: 100, address: BTC_ADDR };
const mkDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'cc-audit433-'));
const prepare = (dir) => runCcScript(args, { stateDir: dir, fetchImpl: combinedFetch, userPrompt: 'real run not simulation' });
const verify = (dir) => runCcScript(args, { stateDir: dir, fetchImpl: combinedFetch, verifyTx: BTC_TX, userPrompt: 'real run not simulation' });
const receiptCount = async (dir) => {
  try { return (await fs.readFile(path.join(dir, 'receipts.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).length; }
  catch { return 0; }
};

test('audit433 legit signed checkpoint from real prepare still mints receipt', async () => {
  const dir = await mkDir();
  try {
    const prep = await prepare(dir);
    assert.equal(prep.plan.mode, 'real');
    const raw = JSON.parse(await fs.readFile(path.join(dir, `checkpoint-${prep.taskId}.json`), 'utf8'));
    assert.match(raw._checkpointSig, /^[0-9a-f]{64}$/, 'checkpoint is signed on disk');
    const loaded = await loadCheckpoint({ dir, taskId: prep.taskId });
    assert.equal(loaded._checkpointSig, undefined, 'signature stripped from returned shape');
    assert.equal(loaded.plan.mode, 'real');
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(path.join(dir, 'checkpoint-secret.key'))).mode & 0o777, 0o600);
      assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
    }
    const out = await verify(dir);
    assert.equal(out.landing.verified, true);
    assert.ok(out.receipt, 'receipt mints for signed checkpoint');
    assert.equal(out.receipt.provider, prep.plan.route.provider);
    assert.equal(await receiptCount(dir), 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit433 planted unsigned checkpoint + matching tx mints no receipt', async () => {
  const src = await mkDir(); const dir = await mkDir();
  try {
    const prep = await prepare(src);
    const legit = await loadCheckpoint({ dir: src, taskId: prep.taskId });
    // Plant a forged REAL checkpoint (derivable taskId) in a fresh
    // state dir: forged provider/receive/savedAt, no signature.
    const forged = structuredClone(legit);
    forged.plan.route.provider = 'ForgedProvider';
    forged.plan.route.receiveCoin = 0.00145;
    forged.savedAt = new Date().toISOString();
    await fs.writeFile(path.join(dir, `checkpoint-${prep.taskId}.json`), JSON.stringify(forged, null, 2));
    assert.equal(await loadCheckpoint({ dir, taskId: prep.taskId }), null, 'unsigned checkpoint invalidated');
    const out = await verify(dir);
    assert.equal(out.receipt, null);
    assert.equal(out.landing.verified, false);
    assert.match(out.landing.error, /no checkpointed quote/);
    assert.equal(await receiptCount(dir), 0);
  } finally { await fs.rm(src, { recursive: true, force: true }); await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit433 tampered signed checkpoint (flipped receiveCoin/provider) mints no receipt', async () => {
  const dir = await mkDir();
  try {
    const prep = await prepare(dir);
    const file = path.join(dir, `checkpoint-${prep.taskId}.json`);
    const stored = JSON.parse(await fs.readFile(file, 'utf8'));
    stored.plan.route.receiveCoin = 0.00145;
    stored.plan.route.provider = 'ForgedProvider';
    await fs.writeFile(file, JSON.stringify(stored, null, 2));
    assert.equal(await loadCheckpoint({ dir, taskId: prep.taskId }), null, 'tampered checkpoint invalidated');
    const out = await verify(dir);
    assert.equal(out.receipt, null);
    assert.equal(out.landing.verified, false);
    assert.equal(await receiptCount(dir), 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit433 wrong-secret checkpoint invalidated, no receipt', async () => {
  const dir = await mkDir();
  try {
    const prep = await prepare(dir);
    await fs.writeFile(path.join(dir, 'checkpoint-secret.key'), 'ab'.repeat(32), { mode: 0o600 });
    assert.equal(await loadCheckpoint({ dir, taskId: prep.taskId }), null);
    const out = await verify(dir);
    assert.equal(out.receipt, null);
    assert.equal(await receiptCount(dir), 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('audit433 signed future/garbage/stale savedAt mints no receipt', async () => {
  for (const savedAt of [new Date(Date.now() + 3600_000).toISOString(), 'garbage-time', new Date(Date.now() - 8 * 24 * 3600_000).toISOString()]) {
    const dir = await mkDir();
    try {
      const prep = await prepare(dir);
      const state = await loadCheckpoint({ dir, taskId: prep.taskId });
      state.savedAt = savedAt;
      await saveCheckpoint(state, { dir, taskId: prep.taskId }); // validly signed, bad time
      const out = await verify(dir);
      assert.equal(out.receipt, null, `savedAt=${savedAt} must not receipt`);
      assert.equal(out.landing.verified, false);
      assert.equal(await receiptCount(dir), 0);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  }
});

test('audit433 ccTaskId normalization: case variants equal, swapTo distinct', () => {
  const a = ccTaskId({ coin: 'btc', payCad: 100, address: ` ${BTC_ADDR.toUpperCase()} `, network: ' Bitcoin ' });
  const b = ccTaskId({ coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin' });
  assert.equal(a, b);
  assert.notEqual(ccTaskId({ coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin', swapTo: 'ETH' }), b);
  assert.equal(
    ccTaskId({ coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin', swapTo: 'eth' }),
    ccTaskId({ coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin', swapTo: 'ETH' }),
  );
});

test('audit433 duplicate scan covers all receipts, not last 1000', async () => {
  const dir = await mkDir();
  try {
    await prepare(dir);
    const filler = JSON.stringify({ evidence: 'live', txHash: 'f'.repeat(64) });
    const lines = [JSON.stringify({ evidence: 'live', txHash: BTC_TX }), ...Array(1500).fill(filler)];
    await fs.writeFile(path.join(dir, 'receipts.jsonl'), lines.join('\n') + '\n');
    assert.equal((await listReceipts({ dir })).length, 20, 'default limit unchanged');
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1501);
    const out = await verify(dir);
    assert.equal(out.duplicate, true, 'oldest receipt still blocks a second mint');
    assert.equal(out.receipt, null);
    assert.equal(await receiptCount(dir), 1501, 'no new receipt appended');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
