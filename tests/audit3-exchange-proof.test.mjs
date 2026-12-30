/**
 * Round 3 audit regression tests for money truth/proof modules.
 * No real funds move; every network call is a local fetch stub.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTxPreview, runMoneyTool } from '../lib/money.mjs';
import { Exchange } from '../lib/exchange/engine.mjs';
import {
  hasConfirmationEvidence, classifyRealTxResult, confirmRealTxResult,
  deriveRealTxState, verifyBtcTx, verifySolTx, verifyWithdrawalProof,
} from '../lib/real-tx.mjs';

const BTC_ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const SOL_ADDR = 'So11111111111111111111111111111111111111112';
const ETH_ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';
const BTC_HASH = 'a'.repeat(64);
const SOL_SIG = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
const EVM_HASH = '0x' + 'b'.repeat(64);

const jsonResult = (result) => ({ ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) });
const btcFetch = (txid, address, sats) => async () => ({
  ok: true,
  json: async () => ({
    txid,
    status: { confirmed: true, block_height: 800000, confirmations: 2 },
    vout: [{ scriptpubkey_address: address, value: sats }],
  }),
});
const solFetch = (sig, address, lamports) => async (_url, opts) => {
  const body = JSON.parse(opts.body);
  if (body.method === 'getSignatureStatuses') return jsonResult({ value: [{ slot: 123, confirmations: 2, confirmationStatus: 'confirmed', err: null }] });
  if (body.method === 'getTransaction') {
    return jsonResult({
      meta: { err: null, preBalances: [1_000_000_000, 0], postBalances: [1_000_000_000 - lamports, lamports] },
      transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: 'Payer1111111111111111111111111111111111111111' }, { pubkey: address }] } },
    });
  }
  return jsonResult(null);
};
const evmFetch = (hash, address, wei) => async (_url, opts) => {
  const body = JSON.parse(opts.body);
  if (body.method === 'eth_getTransactionReceipt') return jsonResult({ transactionHash: hash, status: '0x1', blockNumber: '0x10' });
  if (body.method === 'eth_getTransactionByHash') return jsonResult({ hash, to: address, value: '0x' + wei.toString(16) });
  return jsonResult(null);
};

test('audit3 proof: underscore and camelCase secret fields are refused by preview_tx and never echoed', async () => {
  const seed = Array(12).fill('abandon').join(' ');
  const key = 'a'.repeat(64);
  const cases = [
    { secret_phrase: seed },
    { seed_words: seed },
    { recovery_seed: seed },
    { private_key_hex: key },
    { private_key_hex: '0x' + key },
    { seed_phrase: seed },
    { seedPhrase: seed },
    { mnemonic: seed },
    { privateKey: '0x' + key },
  ];
  for (const extra of cases) {
    const direct = buildTxPreview({ chain: 'sepolia', to: ETH_ADDR, valueEth: '0', data: '0x', ...extra });
    assert.equal(direct.ok, false, `direct preview refused for ${Object.keys(extra)[0]}`);
    assert.match(direct.error, /secrets must never be passed to preview_tx/i);
    const text = JSON.stringify(direct);
    assert.ok(!text.includes(seed) && !text.includes(key), 'secret value never echoed');
    const viaTool = await runMoneyTool({ action: 'preview_tx', chain: 'sepolia', to: ETH_ADDR, valueEth: '0.1', ...extra });
    assert.match(viaTool, /secrets must never be passed to preview_tx/i);
    assert.ok(!viaTool.includes(seed) && !viaTool.includes(key), 'tool text never echoes the secret');
  }
  const normal = buildTxPreview({ chain: 'sepolia', to: ETH_ADDR, valueEth: '0.1', maxFeePerGasGwei: '20' });
  assert.equal(normal.ok, true, normal.error);
});

test('audit3 proof: withdrawSettle refuses forged proof objects for all coins and keeps balances locked', () => {
  const cases = [
    ['BTC', BTC_ADDR, BTC_HASH],
    ['SOL', SOL_ADDR, SOL_SIG],
    ['ETH', ETH_ADDR, EVM_HASH],
  ];
  for (const [coin, address, hash] of cases) {
    const ex = new Exchange({ mode: 'paper' });
    ex.deposit('j', coin, '1');
    const prep = ex.withdrawPrep('j', coin, '0.5', { address, chain: 'sepolia', maxFeePerGasGwei: '10' });
    assert.equal(prep.ok, true, `${coin}: ${prep.error}`);
    const forged = { verified: true, evidence: 'live', txHash: hash, coin, address, confirmations: 2, amount: '0.5' };
    const res = ex.withdrawSettle('j', coin, '0.5', { txHash: hash, landing: forged });
    assert.equal(res.ok, false, `${coin}: forged proof must be refused`);
    assert.match(res.error, /chain-verified|real chain read/);
    assert.equal(ex.ledger.userBalances('j')[coin].locked, '0.5', `${coin}: lock stays`);
    assert.equal(ex.ledger.userBalances('j')[coin].available, '0.5');
  }
});

test('audit3 proof: BTC/SOL chain verifiers require real explorer/RPC output and bind address+amount', async () => {
  const btcHash = 'c'.repeat(64);
  const btcProof = await verifyBtcTx({
    txid: btcHash, address: BTC_ADDR, amount: '0.5', explorerUrl: 'http://explorer.local',
    fetchImpl: btcFetch(btcHash, BTC_ADDR, 50_000_000),
  });
  assert.equal(btcProof.verified, true, btcProof.error);
  assert.equal(btcProof.coin, 'BTC');
  assert.equal(btcProof.address, BTC_ADDR);
  assert.equal(btcProof.confirmations, 2);

  const wrongBtc = await verifyBtcTx({
    txid: btcHash, address: BTC_ADDR, amount: '0.4', explorerUrl: 'http://explorer.local',
    fetchImpl: btcFetch(btcHash, BTC_ADDR, 50_000_000),
  });
  assert.equal(wrongBtc.verified, false);
  assert.match(wrongBtc.error, /does not match/);

  const unconfirmedBtc = await verifyBtcTx({
    txid: btcHash, explorerUrl: 'http://explorer.local',
    fetchImpl: async () => ({ ok: true, json: async () => ({ txid: btcHash, status: { confirmed: false }, vout: [] }) }),
  });
  assert.equal(unconfirmedBtc.verified, false);

  const solProof = await verifySolTx({
    signature: SOL_SIG, address: SOL_ADDR, amount: '0.5', rpcUrl: 'http://sol.local',
    fetchImpl: solFetch(SOL_SIG, SOL_ADDR, 500_000_000),
  });
  assert.equal(solProof.verified, true, solProof.error);
  assert.equal(solProof.coin, 'SOL');
  assert.equal(solProof.address, SOL_ADDR);

  const wrongSol = await verifySolTx({
    signature: SOL_SIG, address: SOL_ADDR, amount: '0.4', rpcUrl: 'http://sol.local',
    fetchImpl: solFetch(SOL_SIG, SOL_ADDR, 500_000_000),
  });
  assert.equal(wrongSol.verified, false);
  assert.match(wrongSol.error, /does not match/);

  const evmProof = await verifyWithdrawalProof({
    coin: 'ETH', txHash: EVM_HASH, address: ETH_ADDR, amount: '0.5',
    rpcUrl: 'http://rpc.local', fetchImpl: evmFetch(EVM_HASH, ETH_ADDR, 500_000_000_000_000_000n),
  });
  assert.equal(evmProof.verified, true, evmProof.error);

  const ex = new Exchange({ mode: 'paper' });
  ex.deposit('j', 'BTC', '1');
  assert.equal(ex.withdrawPrep('j', 'BTC', '0.5', { address: BTC_ADDR }).ok, true);
  const copied = { ...btcProof };
  assert.equal(ex.withdrawSettle('j', 'BTC', '0.5', { txHash: btcHash, landing: copied }).ok, false, 'copied proof is not branded');
  const settled = ex.withdrawSettle('j', 'BTC', '0.5', { txHash: btcHash, landing: btcProof });
  assert.equal(settled.ok, true, settled.error);
  assert.equal(ex.ledger.userBalances('j').BTC.locked, '0');
});

test('audit3 proof: BTC and SOL command text never confirms; explorer/RPC proof does', async () => {
  const btcText = `txid ${BTC_HASH}\nconfirmations: 1`;
  const btcCommand = 'bitcoin-cli sendtoaddress';
  assert.equal(hasConfirmationEvidence(btcText, { chain: 'btc' }), false);
  assert.equal(hasConfirmationEvidence(`txid ${BTC_HASH}\nconfirmations: 1`, { chain: 'btc' }), false);
  assert.equal(classifyRealTxResult({ command: btcCommand, result: btcText, ok: true }).state, 'sent');
  assert.equal(deriveRealTxState({
    prompt: 'Run a real transaction test on bitcoin testnet and report the result.',
    metrics: { reportSteps: [{ tool: 'bash', ok: true, target: btcCommand, result: btcText }] },
  }).realTx, 'sent');
  const noUrl = await confirmRealTxResult({ command: btcCommand, result: btcText, ok: true });
  assert.equal(noUrl.state, 'sent', 'text alone with no explorer stays sent');
  const withExplorer = await confirmRealTxResult({
    command: `bitcoin-cli sendtoaddress --explorer http://explorer.local`, result: btcText, ok: true,
    fetchImpl: btcFetch(BTC_HASH, BTC_ADDR, 50_000_000),
  });
  assert.equal(withExplorer.state, 'confirmed');
  assert.ok(withExplorer.receiptProof, 'chain proof recorded');

  const solText = `Signature: ${SOL_SIG}\nStatus: confirmed`;
  const solCommand = 'solana transfer --url devnet';
  assert.equal(hasConfirmationEvidence(solText, { chain: 'sol' }), false);
  assert.equal(classifyRealTxResult({ command: solCommand, result: solText, ok: true }).state, 'sent');
  assert.equal(deriveRealTxState({
    prompt: 'Run a real transaction test on solana devnet and report the result.',
    metrics: { reportSteps: [{ tool: 'bash', ok: true, target: solCommand, result: solText }] },
  }).realTx, 'sent');
  const solNoRpc = await confirmRealTxResult({ command: solCommand, result: solText, ok: true });
  assert.equal(solNoRpc.state, 'sent', 'text alone with no RPC stays sent');
  const solWithRpc = await confirmRealTxResult({
    command: solCommand, result: solText, ok: true, rpcUrl: 'http://sol.local',
    fetchImpl: solFetch(SOL_SIG, SOL_ADDR, 500_000_000),
  });
  assert.equal(solWithRpc.state, 'confirmed');
  assert.ok(solWithRpc.receiptProof, 'chain proof recorded');

  const evmText = `Transaction confirmed\n0x${'d'.repeat(64)}`;
  assert.equal(classifyRealTxResult({ command: 'cast send --rpc-url http://127.0.0.1:8545', result: evmText, ok: true }).state, 'sent');
});
