/**
 * Round 19 item 1: read-only ERC-20/SPL/BTC/SOL balances, EVM tx status/receipt,
 * owner RPC map and missing testnet RPC defaults.
 * All network calls go to a local fake HTTP JSON-RPC/Esplora server.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as money from '../lib/money.mjs';

const ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';
const TOKEN = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const TO = '0x1111111111111111111111111111111111111111';
const TX = `0x${'ab'.repeat(32)}`;
const PENDING_TX = `0x${'cd'.repeat(32)}`;
const SOL_ADDR = 'So11111111111111111111111111111111111111112';
const SOL_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BTC_ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080';

function abiString(text) {
  const hex = Buffer.from(text, 'utf8').toString('hex');
  const len = (text.length).toString(16).padStart(64, '0');
  const padded = hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
  return `0x${(32).toString(16).padStart(64, '0')}${len}${padded}`;
}

async function startFakeServer() {
  const seen = [];
  const handler = async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { /* REST request */ }
    seen.push({ method: req.method, url: req.url, rpc: body?.method || null });
    const send = (obj, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'GET' && req.url.startsWith('/address/')) {
      return send({ chain_stats: { funded_txo_sum: 150_000_000, spent_txo_sum: 50_000_000, tx_count: 4 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } });
    }
    if (!body) return send({ error: 'no body' }, 400);
    const method = body.method;
    const params = body.params || [];
    const resultFor = () => {
      if (method === 'eth_chainId') return '0xaa36a7';
      if (method === 'eth_getBalance') return '0xde0b6b3a7640000';
      if (method === 'eth_getTransactionCount') return '0x7';
      if (method === 'eth_gasPrice') return '0x4a817c800';
      if (method === 'eth_blockNumber') return '0x66';
      if (method === 'eth_call') {
        const data = String(params[0]?.data || '').toLowerCase();
        if (data.startsWith('0x70a08231')) return `0x${(1234500000n).toString(16).padStart(64, '0')}`;
        if (data.startsWith('0x313ce567')) return `0x${(6).toString(16).padStart(64, '0')}`;
        if (data.startsWith('0x95d89b41')) return abiString('USDC');
        return '0x';
      }
      if (method === 'eth_getTransactionReceipt') {
        if (params[0] === PENDING_TX) return null;
        return {
          transactionHash: TX, status: '0x1', blockNumber: '0x64', blockHash: `0x${'11'.repeat(32)}`,
          gasUsed: '0x5208', cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00',
          contractAddress: null, logs: [{}, {}],
        };
      }
      if (method === 'eth_getTransactionByHash') {
        if (params[0] === PENDING_TX) return { hash: PENDING_TX, from: ADDR, to: TO, value: '0x0', blockNumber: null };
        return { hash: TX, from: ADDR, to: TO, value: '0xde0b6b3a7640000', blockNumber: '0x64' };
      }
      if (method === 'getBalance') return { context: { slot: 12345 }, value: 2_500_000_000 };
      if (method === 'getTokenAccountsByOwner') {
        return {
          context: { slot: 12345 },
          value: [{
            pubkey: 'TokenAccount1111111111111111111111111111111',
            account: { data: { parsed: { info: { tokenAmount: { amount: '2500000', decimals: 6, uiAmountString: '2.5' } } } } },
          }],
        };
      }
      return null;
    };
    return send({ jsonrpc: '2.0', id: body.id ?? 1, result: resultFor() });
  };
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => server.close(resolve));
  return { url, seen, close };
}

test('round19 money: missing testnet RPC defaults and owner RPC map/custom rpcUrl are honored', async () => {
  for (const chain of ['base-sepolia', 'arbitrum-sepolia', 'optimism-sepolia']) {
    assert.match(money.DEFAULT_RPC[chain] || '', /^https:\/\//, `${chain} testnet RPC default exists`);
  }
  assert.equal(typeof money.resolveRpcUrl, 'function');
  const fake = await startFakeServer();
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r19-money-home-'));
  try {
    assert.equal(money.resolveRpcUrl('sepolia', { env: { TERMUX_CODE_MONEY_RPC_URLS: JSON.stringify({ sepolia: fake.url }) } }), fake.url);
    assert.equal(money.resolveRpcUrl('base-sepolia', { env: {}, config: { moneyRpc: { 'base-sepolia': fake.url } } }), fake.url);
    assert.equal(money.resolveRpcUrl('optimism-sepolia', { env: { TERMUX_CODE_RPC_OPTIMISM_SEPOLIA: fake.url } }), fake.url);
    assert.equal(money.resolveRpcUrl('sepolia', { env: {}, config: {}, rpcUrl: fake.url }), fake.url);
    await fs.mkdir(path.join(tmpHome, '.termux-code'), { recursive: true });
    await fs.writeFile(path.join(tmpHome, '.termux-code', 'config.json'), JSON.stringify({ moneyRpc: { sepolia: fake.url } }));
    assert.equal(money.resolveRpcUrl('sepolia', { env: { HOME: tmpHome } }), fake.url);

    const direct = await money.checkAddress({ address: ADDR, chain: 'sepolia', rpcUrl: fake.url, fetchImpl: globalThis.fetch, now: () => new Date('2026-12-30T01:00:00Z') });
    assert.equal(direct.ok, true, direct.error);
    assert.equal(direct.source, fake.url, 'explicit custom rpcUrl is actually used');
    assert.ok(fake.seen.some((r) => r.url === '/' && r.rpc === 'eth_chainId' && r.method === 'POST'));
    const viaMap = await money.checkAddress({ address: ADDR, chain: 'sepolia', env: { TERMUX_CODE_MONEY_RPC_URLS: JSON.stringify({ sepolia: fake.url }) }, fetchImpl: globalThis.fetch });
    assert.equal(viaMap.ok, true, viaMap.error);
    assert.equal(viaMap.source, fake.url);
    const viaFile = await money.checkAddress({ address: ADDR, chain: 'sepolia', env: { HOME: tmpHome }, fetchImpl: globalThis.fetch });
    assert.equal(viaFile.ok, true, viaFile.error);
    assert.equal(viaFile.source, fake.url);
  } finally {
    await fake.close();
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('round19 money: ERC-20 token balance formats raw units from a fake JSON-RPC server', async () => {
  const fake = await startFakeServer();
  try {
    const r = await money.tokenBalance({ address: ADDR, token: TOKEN, chain: 'sepolia', rpcUrl: fake.url, fetchImpl: globalThis.fetch, now: () => new Date('2026-12-30T01:00:00Z') });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.symbol, 'USDC');
    assert.equal(r.decimals, 6);
    assert.equal(r.balanceRaw, '1234500000');
    assert.equal(r.balance, '1234.5');
    assert.equal(r.source, fake.url);
    assert.ok(fake.seen.filter((x) => x.rpc).every((x) => ['eth_chainId', 'eth_call'].includes(x.rpc)));
    assert.ok(fake.seen.some((x) => x.rpc === 'eth_call'));
    const viaTool = await money.runMoneyTool({ action: 'erc20_balance', address: ADDR, token: TOKEN, chain: 'sepolia', rpcUrl: fake.url });
    assert.match(viaTool, /USDC/);
    assert.match(viaTool, /1234\.5/);
    assert.match(viaTool, /Read-only/);
  } finally {
    await fake.close();
  }
});

test('round19 money: SPL token balance and SOL balance use fake Solana JSON-RPC', async () => {
  const fake = await startFakeServer();
  try {
    const spl = await money.splTokenBalance({ address: SOL_ADDR, mint: SOL_MINT, rpcUrl: fake.url, fetchImpl: globalThis.fetch });
    assert.equal(spl.ok, true, spl.error);
    assert.equal(spl.balanceRaw, '2500000');
    assert.equal(spl.decimals, 6);
    assert.equal(spl.balance, '2.5');
    assert.equal(spl.accounts, 1);
    const sol = await money.solBalance({ address: SOL_ADDR, rpcUrl: fake.url, fetchImpl: globalThis.fetch });
    assert.equal(sol.ok, true, sol.error);
    assert.equal(sol.lamports, '2500000000');
    assert.equal(sol.balance, '2.5');
    assert.equal(sol.slot, 12345);
    assert.ok(fake.seen.filter((x) => x.rpc).some((x) => x.rpc === 'getTokenAccountsByOwner'));
    assert.ok(fake.seen.filter((x) => x.rpc).some((x) => x.rpc === 'getBalance'));
    const splTool = await money.runMoneyTool({ action: 'spl_balance', address: SOL_ADDR, mint: SOL_MINT, rpcUrl: fake.url });
    assert.match(splTool, /SPL token/);
    assert.match(splTool, /2\.5/);
    const solTool = await money.runMoneyTool({ action: 'solana_balance', address: SOL_ADDR, rpcUrl: fake.url });
    assert.match(solTool, /2\.5 SOL/);
  } finally {
    await fake.close();
  }
});

test('round19 money: EVM transaction status and receipt work from fake JSON-RPC and report pending', async () => {
  const fake = await startFakeServer();
  try {
    const status = await money.txStatus({ txHash: TX, chain: 'sepolia', rpcUrl: fake.url, fetchImpl: globalThis.fetch });
    assert.equal(status.ok, true, status.error);
    assert.equal(status.status, 'success');
    assert.equal(status.blockNumber, 100);
    assert.equal(status.confirmations, 3);
    assert.equal(status.gasUsed, '21000');
    assert.equal(status.logsCount, 2);
    const receipt = await money.txReceipt({ txHash: TX, chain: 'sepolia', rpcUrl: fake.url, fetchImpl: globalThis.fetch });
    assert.equal(receipt.ok, true, receipt.error);
    assert.equal(receipt.status, 'success');
    assert.equal(receipt.cumulativeGasUsed, '21000');
    assert.equal(receipt.effectiveGasPrice, '1000000000');
    assert.equal(receipt.to, TO);
    const pending = await money.txStatus({ txHash: PENDING_TX, chain: 'sepolia', rpcUrl: fake.url, fetchImpl: globalThis.fetch });
    assert.equal(pending.ok, true, pending.error);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.confirmed, false);
    const noReceipt = await money.txReceipt({ txHash: PENDING_TX, chain: 'sepolia', rpcUrl: fake.url, fetchImpl: globalThis.fetch });
    assert.equal(noReceipt.ok, false);
    assert.match(noReceipt.error, /No receipt yet/);
    const badHash = await money.txStatus({ txHash: 'not-a-hash', rpcUrl: fake.url, fetchImpl: globalThis.fetch });
    assert.equal(badHash.ok, false);
    const statusTool = await money.runMoneyTool({ action: 'transaction_status', txHash: TX, chain: 'sepolia', rpcUrl: fake.url });
    assert.match(statusTool, /status success/);
    const receiptTool = await money.runMoneyTool({ action: 'transaction_receipt', txHash: TX, chain: 'sepolia', rpcUrl: fake.url });
    assert.match(receiptTool, /cumulativeGasUsed 21000/);
    assert.ok(fake.seen.filter((x) => x.rpc).every((x) => !/send|sign|broadcast/i.test(x.rpc)), 'only read methods were called');
  } finally {
    await fake.close();
  }
});

test('round19 money: BTC balance uses a read-only fake explorer API and rejects bad addresses', async () => {
  const fake = await startFakeServer();
  try {
    const r = await money.btcBalance({ address: BTC_ADDR, rpcUrl: fake.url, fetchImpl: globalThis.fetch });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.balanceSats, '100000000');
    assert.equal(r.balance, '1');
    assert.equal(r.txCount, 4);
    assert.equal(r.source, fake.url);
    assert.ok(fake.seen.some((x) => x.method === 'GET' && x.url.includes(`/address/${BTC_ADDR}`)));
    const viaTool = await money.runMoneyTool({ action: 'btc_balance', address: BTC_ADDR, rpcUrl: fake.url });
    assert.match(viaTool, /1 BTC/);
    assert.match(viaTool, /100000000 sats/);
    const bad = await money.btcBalance({ address: 'not-an-address', rpcUrl: fake.url, fetchImpl: globalThis.fetch });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /Not a Bitcoin public address/);
  } finally {
    await fake.close();
  }
});
