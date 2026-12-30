/**
 * Round 24 job 1: testnet-only send path.
 * All RPC calls use a fake fetchImpl; no network in these unit tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TESTNET_CHAINS, addressFromPrivateKey, validateEvmAddress, parseEthToWei,
  signTestnetTx, receiptState, sendTestnetTransaction, formatTestnetSendLines,
  createTestnetKeyFile, privateKeyHexFromEcdh, resolveTestnetRpc, recoverAddressFromSignature,
} from '../lib/testnet-tx.mjs';
import { runMoneyTool, keccak256 } from '../lib/money.mjs';

const KEY = '0x' + '1'.padStart(64, '0');
const FROM = '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf';
const TO = '0x1111111111111111111111111111111111111111';
const TX = '0x' + 'ab'.repeat(32);

function fakeRpc(handlers = {}) {
  const calls = [];
  let block = 100;
  let receiptCalls = 0;
  const defaults = {
    eth_chainId: () => '0x14a34', // Base Sepolia
    eth_blockNumber: () => '0x' + (block++).toString(16),
    eth_getBalance: () => '0x2386f26fc10000', // 0.01 ETH
    eth_getTransactionCount: () => '0x5',
    eth_gasPrice: () => '0x3b9aca00',
    eth_sendRawTransaction: (params) => '0x' + keccak256(Buffer.from(String(params[0]).slice(2), 'hex')),
    eth_getTransactionReceipt: (params) => {
      receiptCalls += 1;
      const hash = String(params[0]);
      return { transactionHash: hash, status: '0x1', blockNumber: '0x65', gasUsed: '0x5208' };
    },
  };
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: body.method, params: body.params });
    const handler = handlers[body.method] || defaults[body.method];
    if (!handler) throw new Error('unexpected RPC method ' + body.method);
    const result = await handler(body.params || [], body, { get receiptCalls() { return receiptCalls; } });
    return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) };
  };
  return { fetchImpl, calls, get receiptCalls() { return receiptCalls; } };
}

test('round24 testnet-tx: key/address, EIP-55, signing and mainnet refusal', () => {
  assert.equal(addressFromPrivateKey(KEY), FROM);
  assert.equal(addressFromPrivateKey(KEY), addressFromPrivateKey(KEY.replace(/^0x/, '')));
  assert.equal(validateEvmAddress(FROM).ok, true);
  assert.equal(validateEvmAddress(FROM.toLowerCase().replace('0x7e5f', '0x7E5F')).ok, false, 'mixed wrong checksum rejected');
  assert.equal(validateEvmAddress('not-an-address').ok, false);
  assert.equal(parseEthToWei('0.0001'), 100000000000000n);
  assert.equal(parseEthToWei('1.234567890123456789'), 1234567890123456789n);
  assert.equal(parseEthToWei('bad'), null);
  assert.equal(parseEthToWei('-1'), null);

  const args = { chain: 'base-sepolia', privateKey: KEY, to: TO, valueWei: 100000000000000n, nonce: 3n, gasPriceWei: 1000000000n, gasLimit: 21000 };
  const a = signTestnetTx(args);
  const b = signTestnetTx(args);
  assert.equal(a.ok, true, a.error);
  assert.match(a.txHash, /^0x[0-9a-f]{64}$/);
  assert.match(a.rawTransaction, /^0xf8/);
  assert.equal(a.txHash, b.txHash, 'deterministic RFC6979 signing');
  assert.equal(a.rawTransaction, b.rawTransaction);
  assert.equal(a.from, FROM);
  assert.equal(a.chainId, TESTNET_CHAINS['base-sepolia'].chainId);
  assert.equal(a.recid === 0 || a.recid === 1, true);
  assert.ok(BigInt('0x' + a.s) <= 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n / 2n, 'low-s signature');
  // Recover the signer from r/s/recid over the exact signing digest.
  assert.equal(recoverAddressFromSignature(a.digest, a.r, a.s, a.recid), FROM);
  assert.notEqual(recoverAddressFromSignature('0x' + '00'.repeat(32), a.r, a.s, a.recid), FROM);

  const main = signTestnetTx({ ...args, chain: 'ethereum' });
  assert.equal(main.ok, false);
  assert.match(main.error, /not an allowed public testnet/);
  const over = signTestnetTx({ ...args, valueWei: 10n ** 18n });
  assert.equal(over.ok, false);
  assert.match(over.error, /testnet cap/);
});

test('round24 testnet-tx: receipt states are pending, confirmed, reverted or mismatch; never invented', () => {
  assert.deepEqual(receiptState(null, TX), { state: 'pending', ok: false, confirmed: false, blockNumber: null, status: null, error: null });
  const ok = receiptState({ transactionHash: TX, status: '0x1', blockNumber: '0x64' }, TX);
  assert.equal(ok.state, 'confirmed'); assert.equal(ok.ok, true); assert.equal(ok.blockNumber, 100); assert.equal(ok.status, 'success');
  const rev = receiptState({ transactionHash: TX, status: '0x0', blockNumber: '0x64' }, TX);
  assert.equal(rev.state, 'reverted'); assert.equal(rev.ok, false); assert.equal(rev.confirmed, true); assert.match(rev.error, /reverted/);
  const wrong = receiptState({ transactionHash: '0x' + 'cd'.repeat(32), status: '0x1', blockNumber: '0x64' }, TX);
  assert.equal(wrong.state, 'mismatch'); assert.equal(wrong.ok, false); assert.match(wrong.error, /does not match/);
  const unknown = receiptState({ transactionHash: TX, status: '0x2', blockNumber: '0x64' }, TX);
  assert.equal(unknown.state, 'unknown'); assert.equal(unknown.ok, false);
});

test('round24 testnet-tx: fake RPC send builds, signs, broadcasts and polls to confirmed receipt', async () => {
  const fake = fakeRpc({
    eth_getBalance: (params) => (params[1] === 'latest' ? (fake.calls.filter((c) => c.method === 'eth_getBalance').length > 1 ? '0x2386f26f9ff6000' : '0x2386f26fc10000') : '0x0'),
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r24-tx-'));
  try {
    const keyFile = path.join(dir, 'testnet-key');
    await fs.writeFile(keyFile, KEY.slice(2) + '\n', { mode: 0o600 });
    const res = await sendTestnetTransaction({
      chain: 'base-sepolia', to: TO, valueEth: '0.0001', keyFile, fetchImpl: fake.fetchImpl, pollMs: 1, timeoutMs: 50,
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.chain, 'base-sepolia');
    assert.equal(res.transaction.state, 'confirmed');
    assert.equal(res.transaction.status, 'success');
    assert.equal(res.transaction.statusHex, '0x1');
    assert.equal(res.transaction.blockNumber, 101);
    assert.equal(res.transaction.from, FROM);
    assert.equal(res.transaction.to, TO);
    assert.equal(res.transaction.valueWei, '100000000000000');
    assert.equal(res.chainRead.txStatus, 'confirmed');
    assert.equal(res.chainRead.nonce, 5);
    assert.equal(res.chainRead.gasPriceWei, '1000000000');
    assert.equal(res.chainRead.balanceBeforeWei, '10000000000000000');
    assert.ok(res.chainRead.balanceAfterWei !== null);
    assert.match(res.transaction.txHash, /^0x[0-9a-f]{64}$/);
    const sent = fake.calls.find((c) => c.method === 'eth_sendRawTransaction');
    assert.ok(sent, 'raw tx was broadcast');
    assert.equal(keccak256(Buffer.from(sent.params[0].slice(2), 'hex')), res.transaction.txHash.slice(2));
    assert.ok(!JSON.stringify(res).includes(KEY.slice(2)), 'private key never appears in result');
    const lines = formatTestnetSendLines(res);
    assert.match(lines[0], /^Chain read \(base-sepolia\):/);
    assert.match(lines[0], /balance 10000000000000000 wei/);
    assert.match(lines[0], /tx status confirmed at block 101/);
    assert.match(lines[1], /^Transaction sent: tx hash 0x[0-9a-f]{64};/);
    assert.match(lines[1], /state confirmed; block 101; status success \(0x1\)/);
    assert.ok(!lines.join('\n').includes(KEY.slice(2)));

    const tool = await runMoneyTool({ action: 'testnet_send', chain: 'base-sepolia', to: TO, valueEth: '0.0001', keyFile }, { fetchImpl: fake.fetchImpl, env: {} });
    assert.match(tool, /^Chain read \(base-sepolia\):/);
    assert.match(tool, /^Transaction sent: tx hash/m);
    assert.ok(!tool.includes(KEY.slice(2)));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('round24 testnet-tx: pending timeout, reverted, insufficient funds and mainnet/secret refusal add no fake success', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r24-tx2-'));
  try {
    const keyFile = path.join(dir, 'testnet-key');
    await fs.writeFile(keyFile, KEY.slice(2) + '\n', { mode: 0o600 });
    const pending = fakeRpc({ eth_getTransactionReceipt: () => null });
    const p = await sendTestnetTransaction({ chain: 'base-sepolia', to: TO, valueEth: '0.0001', keyFile, fetchImpl: pending.fetchImpl, pollMs: 1, timeoutMs: 5 });
    assert.equal(p.ok, false);
    assert.equal(p.transaction.state, 'pending');
    assert.match(p.error, /not confirmed before timeout/);
    assert.match(formatTestnetSendLines(p).join('\n'), /Testnet send not confirmed/);

    const reverted = fakeRpc({ eth_getTransactionReceipt: (params) => ({ transactionHash: params[0], status: '0x0', blockNumber: '0x65', gasUsed: '0x5208' }) });
    const r = await sendTestnetTransaction({ chain: 'base-sepolia', to: TO, valueEth: '0.0001', keyFile, fetchImpl: reverted.fetchImpl, pollMs: 1, timeoutMs: 20 });
    assert.equal(r.ok, false);
    assert.equal(r.transaction.state, 'reverted');
    assert.match(r.error, /reverted/);

    const empty = fakeRpc({ eth_getBalance: () => '0x0' });
    const e = await sendTestnetTransaction({ chain: 'base-sepolia', to: TO, valueEth: '0.0001', keyFile, fetchImpl: empty.fetchImpl, pollMs: 1, timeoutMs: 20 });
    assert.equal(e.ok, false);
    assert.equal(e.stage, 'chain-read');
    assert.match(e.error, /insufficient testnet funds/);
    assert.ok(!empty.calls.some((c) => c.method === 'eth_sendRawTransaction'), 'no broadcast when balance is short');
    assert.match(formatTestnetSendLines(e).join('\n'), /^Chain read \(base-sepolia\):/m);

    const main = await runMoneyTool({ action: 'testnet_send', chain: 'ethereum', to: TO, valueEth: '0.0001', keyFile }, { fetchImpl: pending.fetchImpl, env: {} });
    assert.match(main, /testnet send refused: "ethereum" is not an allowed public testnet/);
    const secret = await runMoneyTool({ action: 'testnet_send', chain: 'base-sepolia', to: TO, valueEth: '0.0001', privateKey: KEY }, { fetchImpl: pending.fetchImpl, env: {} });
    assert.match(secret, /^Refused:/);
    assert.ok(!secret.includes(KEY.slice(2)));

    const open = path.join(dir, 'open-key');
    await fs.writeFile(open, KEY.slice(2) + '\n', { mode: 0o644 });
    await fs.chmod(open, 0o644);
    const badPerm = await sendTestnetTransaction({ chain: 'base-sepolia', to: TO, valueEth: '0.0001', keyFile: open, fetchImpl: pending.fetchImpl, pollMs: 1, timeoutMs: 5 });
    assert.equal(badPerm.ok, false);
    assert.match(badPerm.error, /permissions are too open/);

    const generated = await createTestnetKeyFile(path.join(dir, 'generated-key'));
    assert.match(generated.address, /^0x[0-9a-fA-F]{40}$/);
    const shortKey = await createTestnetKeyFile(path.join(dir, 'short-key'), {
      createEcdh: () => ({ generateKeys() {}, getPrivateKey: () => Buffer.from('11'.repeat(31), 'hex') }),
    });
    const shortText = (await fs.readFile(shortKey.file, 'utf8')).trim();
    assert.equal(shortText.length, 64, '31-byte key is padded to 32 bytes (64 hex chars)');
    assert.equal(shortText, '11'.repeat(31).padStart(64, '0'));
    assert.equal(privateKeyHexFromEcdh({ getPrivateKey: () => Buffer.from('11'.repeat(31), 'hex') }), shortText);
    assert.match(shortKey.address, /^0x[0-9a-fA-F]{40}$/);
    assert.equal(Object.hasOwn(generated, 'privateKey'), false, 'generator never returns key material');
    const stat = await fs.stat(generated.file);
    assert.equal(stat.mode & 0o077, 0, 'generated key file is mode 0600');
    assert.equal(resolveTestnetRpc('base-sepolia', { env: {} }).rpcUrl, TESTNET_CHAINS['base-sepolia'].rpc);
    assert.equal(resolveTestnetRpc('sepolia', { rpcUrl: 'http://127.0.0.1:1' }).rpcUrl, 'http://127.0.0.1:1');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
