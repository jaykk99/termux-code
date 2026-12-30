/**
 * Testnet-only transaction path for the money lane.
 *
 * Builds, signs and broadcasts one small legacy transaction on a public
 * EVM testnet (Base Sepolia or Sepolia), then polls the receipt to a
 * confirmed state. Mainnet is refused here: this module never broadcasts
 * on a mainnet chain. The signing key is a temporary testnet key file
 * created by the test harness; key bytes are never returned or printed.
 */
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { keccak256 } from './money.mjs';

export const TESTNET_CHAINS = Object.freeze({
  'base-sepolia': {
    chainId: 84532,
    rpc: 'https://base-sepolia-rpc.publicnode.com',
    explorer: 'https://sepolia.basescan.org',
  },
  sepolia: {
    chainId: 11155111,
    rpc: 'https://ethereum-sepolia-rpc.publicnode.com',
    explorer: 'https://sepolia.etherscan.io',
  },
});
const TESTNET_NAMES = new Set(['base-sepolia', 'sepolia', 'base sepolia', 'ethereum-sepolia', 'eth-sepolia']);
const RPC_TIMEOUT_MS = 20_000;
const MAX_TEST_SEND_WEI = 10_000_000_000_000_000n; // 0.01 ETH cap on a testnet send

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};

const mod = (a, m = P) => ((a % m) + m) % m;
function powMod(base, exp, m) {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}
const inv = (a, m = P) => powMod(a, m - 2n, m);

function pointAdd(p, q) {
  if (!p) return q;
  if (!q) return p;
  if (p.x === q.x) {
    if (mod(p.y + q.y) === 0n) return null; // point at infinity
    const m = mod((3n * p.x * p.x) * inv(2n * p.y));
    const x = mod(m * m - 2n * p.x);
    const y = mod(m * (p.x - x) - p.y);
    return { x, y };
  }
  const m = mod((q.y - p.y) * inv(q.x - p.x));
  const x = mod(m * m - p.x - q.x);
  const y = mod(m * (p.x - x) - p.y);
  return { x, y };
}

function pointMul(k, p = G) {
  let n = mod(k, N);
  let result = null;
  let addend = p;
  while (n > 0n) {
    if (n & 1n) result = pointAdd(result, addend);
    addend = pointAdd(addend, addend);
    n >>= 1n;
  }
  return result;
}

function bytesToBigInt(buf) {
  const h = Buffer.from(buf).toString('hex');
  return h ? BigInt('0x' + h) : 0n;
}
function bigToMinimalBytes(value) {
  let v = BigInt(value);
  if (v < 0n) throw new Error('negative integer');
  if (v === 0n) return Buffer.alloc(0);
  let h = v.toString(16);
  if (h.length % 2) h = '0' + h;
  return Buffer.from(h, 'hex');
}
function bigTo32(value) {
  let h = BigInt(value).toString(16);
  if (h.length > 64) throw new Error('integer too large');
  return Buffer.from(h.padStart(64, '0'), 'hex');
}
function hexToBytes(hex) {
  const s = String(hex ?? '').replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]*$/.test(s) || s.length % 2) throw new Error('invalid hex');
  return Buffer.from(s, 'hex');
}
// Pure-JS keccak from money.mjs: CI OpenSSL builds may not offer
// the 'keccak-256' digest at all (Digest method not supported),
// while local builds do. Same hash, no platform lottery.
export function keccak256Hex(data) {
  return keccak256(Buffer.isBuffer(data) ? data : Buffer.from(data));
}
function keccakBuf(data) {
  return Buffer.from(keccak256Hex(data), 'hex');
}

export function toChecksumAddress(address) {
  const raw = String(address ?? '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) return null;
  const lower = raw.slice(2).toLowerCase();
  const hash = keccak256Hex(Buffer.from(lower, 'utf8'));
  let out = '0x';
  for (let i = 0; i < 40; i += 1) {
    out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

export function validateEvmAddress(address) {
  const raw = String(address ?? '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) return { ok: false, error: 'address must be 0x + 40 hex characters' };
  const body = raw.slice(2);
  const mixed = body !== body.toLowerCase() && body !== body.toUpperCase();
  const checksummed = toChecksumAddress(raw);
  if (mixed && checksummed !== raw) return { ok: false, error: 'invalid EIP-55 checksum' };
  if (/^0x0{40}$/i.test(raw)) return { ok: false, error: 'zero address cannot receive a test send' };
  return { ok: true, address: checksummed };
}

export function parseEthToWei(value) {
  const s = String(value ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  return BigInt(whole) * 10n ** 18n + BigInt((frac + '0'.repeat(18)).slice(0, 18));
}

function privateKeyFromHex(hex) {
  const raw = String(hex ?? '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) throw new Error('test private key must be 32-byte hex');
  const d = BigInt('0x' + raw);
  if (d <= 0n || d >= N) throw new Error('test private key is outside secp256k1 range');
  return { d, buf: Buffer.from(raw, 'hex') };
}

function addressFromPoint(point) {
  const pub = Buffer.concat([bigTo32(point.x), bigTo32(point.y)]);
  return toChecksumAddress('0x' + keccak256Hex(pub).slice(-40));
}

export function addressFromPrivateKey(privateKey) {
  const { d } = privateKeyFromHex(privateKey);
  return addressFromPoint(pointMul(d));
}

function hmacSha256(key, ...parts) {
  const h = crypto.createHmac('sha256', key);
  for (const part of parts) h.update(part);
  return h.digest();
}

/** RFC 6979 deterministic secp256k1 ECDSA over a 32-byte digest. */
function signDigest(privateKey, digest) {
  const { d, buf } = privateKeyFromHex(privateKey);
  const z = bytesToBigInt(digest);
  let V = Buffer.alloc(32, 1);
  let K = Buffer.alloc(32, 0);
  K = hmacSha256(K, V, Buffer.from([0]), buf, digest);
  V = hmacSha256(K, V);
  K = hmacSha256(K, V, Buffer.from([1]), buf, digest);
  V = hmacSha256(K, V);
  for (let i = 0; i < 1000; i += 1) {
    V = hmacSha256(K, V);
    const k = bytesToBigInt(V);
    if (k > 0n && k < N) {
      const R = pointMul(k);
      if (R) {
        const r = mod(R.x, N);
        if (r !== 0n) {
          let s = mod(inv(k, N) * (z + r * d), N);
          if (s !== 0n) {
            let recid = (R.x !== r ? 2 : 0) | (R.y & 1n ? 1 : 0);
            if (s > N / 2n) {
              s = N - s;
              recid ^= 1;
            }
            return { r, s, recid };
          }
        }
      }
    }
    K = hmacSha256(K, V, Buffer.from([0]));
    V = hmacSha256(K, V);
  }
  throw new Error('could not derive a signing nonce');
}

function rlpEncode(item) {
  if (Array.isArray(item)) {
    const body = Buffer.concat(item.map(rlpEncode));
    if (body.length <= 55) return Buffer.concat([Buffer.from([0xc0 + body.length]), body]);
    const len = bigToMinimalBytes(body.length);
    return Buffer.concat([Buffer.from([0xf7 + len.length]), len, body]);
  }
  const b = Buffer.isBuffer(item) ? item : bigToMinimalBytes(item);
  if (b.length === 1 && b[0] < 0x80) return b;
  if (b.length <= 55) return Buffer.concat([Buffer.from([0x80 + b.length]), b]);
  const len = bigToMinimalBytes(b.length);
  return Buffer.concat([Buffer.from([0xb7 + len.length]), len, b]);
}

/**
 * Build and sign one legacy EIP-155 testnet transaction. Pure function:
 * no network and no mainnet chain accepted.
 */
export function signTestnetTx({
  chain = 'base-sepolia', privateKey, to, valueWei, nonce, gasPriceWei, gasLimit = 21000, data = '0x',
} = {}) {
  const name = String(chain).toLowerCase();
  if (!TESTNET_NAMES.has(name)) {
    return { ok: false, error: `testnet send refused: "${chain}" is not an allowed public testnet (base-sepolia or sepolia)` };
  }
  const chainName = name === 'sepolia' || name === 'ethereum-sepolia' || name === 'eth-sepolia' ? 'sepolia' : 'base-sepolia';
  const net = TESTNET_CHAINS[chainName];
  const dest = validateEvmAddress(to);
  if (!dest.ok) return { ok: false, error: `destination: ${dest.error}` };
  let key;
  try { key = privateKeyFromHex(privateKey); } catch (err) { return { ok: false, error: err.message }; }
  const from = addressFromPoint(pointMul(key.d));
  const value = BigInt(valueWei ?? 0);
  const n = BigInt(nonce);
  const gp = BigInt(gasPriceWei);
  const gl = BigInt(gasLimit);
  if (value <= 0n) return { ok: false, error: 'valueWei must be greater than zero' };
  if (value > MAX_TEST_SEND_WEI) return { ok: false, error: `valueWei exceeds the ${MAX_TEST_SEND_WEI} wei testnet cap` };
  if (n < 0n || gp <= 0n || gl < 21000n) return { ok: false, error: 'invalid nonce, gas price or gas limit' };
  const dataBytes = hexToBytes(data || '0x');
  if (dataBytes.length) return { ok: false, error: 'testnet_send only sends a plain native transfer (empty data)' };
  const toBytes = hexToBytes(dest.address);
  const unsigned = [n, gp, gl, toBytes, value, dataBytes, BigInt(net.chainId), 0n, 0n];
  const digest = keccakBuf(rlpEncode(unsigned));
  const { r, s, recid } = signDigest(privateKey, digest);
  const v = BigInt(net.chainId) * 2n + 35n + BigInt(recid);
  const signed = rlpEncode([n, gp, gl, toBytes, value, dataBytes, v, r, s]);
  const raw = '0x' + signed.toString('hex');
  const txHash = '0x' + keccakBuf(signed).toString('hex');
  return {
    ok: true,
    chain: chainName, chainId: net.chainId, from, to: dest.address,
    nonce: n.toString(), gasPriceWei: gp.toString(), gasLimit: gl.toString(),
    valueWei: value.toString(), v: v.toString(), r: r.toString(16), s: s.toString(16), recid,
    rawTransaction: raw, txHash, digest: '0x' + digest.toString('hex'),
  };
}

/** Recover the signer address from ECDSA values; used by tests to check the signature. */
export function recoverAddressFromSignature(digest, rHex, sHex, recid) {
  const z = bytesToBigInt(typeof digest === 'string' ? hexToBytes(digest) : digest);
  const r = BigInt('0x' + String(rHex).replace(/^0x/, ''));
  const s = BigInt('0x' + String(sHex).replace(/^0x/, ''));
  if (r <= 0n || r >= N || s <= 0n || s >= N) return null;
  const x = (Number(recid) & 2) ? r + N : r;
  if (x >= P) return null;
  const alpha = mod(x * x * x + 7n, P);
  const beta = powMod(alpha, (P + 1n) / 4n, P);
  if (mod(beta * beta, P) !== alpha) return null;
  const y = (beta & 1n) === BigInt(Number(recid) & 1) ? beta : P - beta;
  const R = { x, y };
  const minusZ = mod(-z, N);
  const Q = pointMul(inv(r, N), pointAdd(pointMul(s, R), pointMul(minusZ, G)));
  return Q ? addressFromPoint(Q) : null;
}

/** Interpret an eth_getTransactionReceipt result without inventing a state. */
export function receiptState(receipt, expectedHash = null) {
  if (receipt === null || receipt === undefined) {
    return { state: 'pending', ok: false, confirmed: false, blockNumber: null, status: null, error: null };
  }
  const hash = String(receipt.transactionHash || '').toLowerCase();
  if (expectedHash && hash !== String(expectedHash).toLowerCase()) {
    return { state: 'mismatch', ok: false, confirmed: false, blockNumber: null, status: null, error: `receipt hash ${hash || '(missing)'} does not match sent tx ${expectedHash}` };
  }
  const blockNumber = receipt.blockNumber ? Number(BigInt(receipt.blockNumber)) : null;
  const statusHex = receipt.status === undefined || receipt.status === null ? null : String(receipt.status).toLowerCase();
  if (statusHex === '0x1' || statusHex === '1') {
    return { state: 'confirmed', ok: true, confirmed: true, blockNumber, status: 'success', statusHex: '0x1', error: null };
  }
  if (statusHex === '0x0' || statusHex === '0') {
    return { state: 'reverted', ok: false, confirmed: true, blockNumber, status: 'reverted', statusHex: '0x0', error: 'transaction reverted on chain' };
  }
  return { state: 'unknown', ok: false, confirmed: false, blockNumber, status: statusHex, error: `unrecognized receipt status ${statusHex ?? '(missing)'}` };
}

async function rpcCall(url, method, params, fetchImpl, timeoutMs = RPC_TIMEOUT_MS) {
  const f = fetchImpl || globalThis.fetch;
  if (typeof f !== 'function') throw new Error('fetch is unavailable');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await f(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    if (!res.ok) throw new Error(`HTTP ${res.status}${body?.error?.message ? `: ${body.error.message}` : ''}`);
    if (!body || typeof body !== 'object') throw new Error('RPC returned invalid JSON');
    if (body.error) throw new Error(String(body.error.message || JSON.stringify(body.error)));
    return body.result;
  } finally {
    clearTimeout(timer);
  }
}

export function resolveTestnetRpc(chain, { rpcUrl = null, env = process.env, config = null } = {}) {
  const name = String(chain || '').toLowerCase();
  const chainName = name === 'sepolia' || name === 'ethereum-sepolia' || name === 'eth-sepolia' ? 'sepolia' : 'base-sepolia';
  const net = TESTNET_CHAINS[chainName];
  if (!net) throw new Error(`unknown testnet ${chain}`);
  if (rpcUrl) return { chain: chainName, chainId: net.chainId, rpcUrl: String(rpcUrl), explorer: net.explorer };
  const envKey = `TERMUX_CODE_RPC_${chainName.toUpperCase().replace(/-/g, '_')}`;
  const fromEnv = env?.[envKey];
  let fromMap = null;
  try {
    const raw = env?.TERMUX_CODE_MONEY_RPC_URLS;
    if (raw) fromMap = JSON.parse(raw)?.[chainName] || null;
  } catch { /* ignore invalid map */ }
  const fromConfig = config?.moneyRpc?.[chainName] || null;
  return { chain: chainName, chainId: net.chainId, rpcUrl: String(fromEnv || fromMap || fromConfig || net.rpc), explorer: net.explorer };
}

/** Hex for a generated secp256k1 private key, always padded to 32 bytes. */
export function privateKeyHexFromEcdh(ecdh) {
  const raw = ecdh?.getPrivateKey?.();
  if (!Buffer.isBuffer(raw) && !(raw instanceof Uint8Array)) throw new Error('key generator returned no private key');
  const hex = Buffer.from(raw).toString('hex').toLowerCase();
  if (hex.length > 64) throw new Error('private key is longer than 32 bytes');
  return hex.padStart(64, '0');
}

export async function createTestnetKeyFile(file, { createEcdh = null } = {}) {
  if (!file) throw new Error('key file path is required');
  await fs.mkdir(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 });
  const ecdh = typeof createEcdh === 'function' ? createEcdh() : crypto.createECDH('secp256k1');
  ecdh.generateKeys();
  const privateKey = privateKeyHexFromEcdh(ecdh);
  const address = addressFromPrivateKey(privateKey);
  await fs.writeFile(file, privateKey + '\n', { mode: 0o600, flag: 'wx' });
  return { file: path.resolve(file), address };
}

async function readTestKeyFile(file) {
  if (!file) throw new Error('testnet_send needs keyFile for the funded temporary testnet key');
  const abs = path.resolve(String(file));
  const stat = await fs.stat(abs);
  if (!stat.isFile()) throw new Error('keyFile is not a regular file');
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
    throw new Error('keyFile permissions are too open; chmod 600 the temporary testnet key file');
  }
  const text = (await fs.readFile(abs, 'utf8')).trim();
  if (!/^[0-9a-fA-F]{64}$/.test(text.replace(/^0x/i, ''))) throw new Error('keyFile does not contain a 32-byte hex test key');
  return text.replace(/^0x/i, '');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * Send one small testnet transfer and poll the receipt.
 * Returns separate chainRead and transaction states; never claims
 * confirmed unless a matching receipt with status 0x1 was read.
 */
export async function sendTestnetTransaction({
  chain = 'base-sepolia', to, valueEth = '0.0001', keyFile = null, privateKey = null,
  rpcUrl = null, env = process.env, config = null, fetchImpl = globalThis.fetch,
  pollMs = 1500, timeoutMs = 90_000, now = () => new Date(),
} = {}) {
  const checkedAt = () => now().toISOString();
  const name = String(chain || '').toLowerCase();
  if (!TESTNET_NAMES.has(name)) {
    return { ok: false, stage: 'validate', error: `testnet send refused: "${chain}" is not an allowed public testnet (base-sepolia or sepolia)` };
  }
  const resolved = resolveTestnetRpc(name, { rpcUrl, env, config });
  const net = TESTNET_CHAINS[resolved.chain];
  const dest = validateEvmAddress(to);
  if (!dest.ok) return { ok: false, stage: 'validate', error: `destination: ${dest.error}` };
  const valueWei = parseEthToWei(valueEth);
  if (valueWei === null || valueWei <= 0n) return { ok: false, stage: 'validate', error: 'valueEth must be a positive decimal string with up to 18 decimals' };
  if (valueWei > MAX_TEST_SEND_WEI) return { ok: false, stage: 'validate', error: `valueEth exceeds the testnet send cap (${MAX_TEST_SEND_WEI} wei)` };
  let key;
  try {
    key = privateKey || await readTestKeyFile(keyFile);
  } catch (err) {
    return { ok: false, stage: 'key', error: err.message };
  }
  let from;
  try { from = addressFromPrivateKey(key); } catch (err) { return { ok: false, stage: 'key', error: err.message }; }
  const chainRead = {
    source: resolved.rpcUrl, checkedAt: checkedAt(), blockBefore: null, blockAfter: null,
    balanceBeforeWei: null, balanceAfterWei: null, nonce: null, gasPriceWei: null,
    txStatus: 'not-read', txStatusBlock: null,
  };
  try {
    const chainIdHex = await rpcCall(resolved.rpcUrl, 'eth_chainId', [], fetchImpl);
    const rpcChainId = Number(BigInt(chainIdHex));
    if (rpcChainId !== net.chainId) {
      return { ok: false, stage: 'chain-read', chainRead, error: `RPC chainId ${rpcChainId} does not match ${resolved.chain} (${net.chainId})` };
    }
    const blockHex = await rpcCall(resolved.rpcUrl, 'eth_blockNumber', [], fetchImpl);
    chainRead.blockBefore = Number(BigInt(blockHex));
    chainRead.balanceBeforeWei = BigInt(await rpcCall(resolved.rpcUrl, 'eth_getBalance', [from, 'latest'], fetchImpl)).toString();
    const nonceHex = await rpcCall(resolved.rpcUrl, 'eth_getTransactionCount', [from, 'pending'], fetchImpl);
    const gasPriceHex = await rpcCall(resolved.rpcUrl, 'eth_gasPrice', [], fetchImpl);
    chainRead.nonce = Number(BigInt(nonceHex));
    chainRead.gasPriceWei = BigInt(gasPriceHex).toString();
    const gasLimit = 21000n;
    const needed = valueWei + gasLimit * BigInt(chainRead.gasPriceWei);
    if (BigInt(chainRead.balanceBeforeWei) < needed) {
      const err = `insufficient testnet funds: balance ${chainRead.balanceBeforeWei} wei < needed ${needed} wei (value ${valueWei} + max gas ${gasLimit * BigInt(chainRead.gasPriceWei)})`;
      return { ok: false, stage: 'chain-read', chain: resolved.chain, chainId: resolved.chainId, source: resolved.rpcUrl, checkedAt: checkedAt(), chainRead, error: err };
    }
    const signed = signTestnetTx({
      chain: resolved.chain, privateKey: key, to: dest.address, valueWei,
      nonce: chainRead.nonce, gasPriceWei: chainRead.gasPriceWei, gasLimit: 21000,
    });
    if (!signed.ok) return { ok: false, stage: 'sign', chainRead, error: signed.error };
    const broadcastHash = await rpcCall(resolved.rpcUrl, 'eth_sendRawTransaction', [signed.rawTransaction], fetchImpl);
    if (String(broadcastHash || '').toLowerCase() !== signed.txHash.toLowerCase()) {
      return {
        ok: false, stage: 'broadcast', chainRead, from, to: signed.to, txHash: signed.txHash,
        transaction: { sent: true, accepted: false, txHash: signed.txHash, state: 'hash-mismatch' },
        error: `broadcast returned hash ${broadcastHash || '(empty)'} but signed tx hash is ${signed.txHash}`,
      };
    }
    const txStart = Date.now();
    let receipt = null;
    let receiptRead = receiptState(null, signed.txHash);
    let lastReceiptError = null;
    do {
      try {
        receipt = await rpcCall(resolved.rpcUrl, 'eth_getTransactionReceipt', [signed.txHash], fetchImpl);
        receiptRead = receiptState(receipt, signed.txHash);
        if (receiptRead.state !== 'pending' && receiptRead.state !== 'unknown') break;
      } catch (err) {
        lastReceiptError = err.message;
      }
      if (Date.now() - txStart >= timeoutMs) break;
      await sleep(Math.min(pollMs, Math.max(0, timeoutMs - (Date.now() - txStart))));
    } while (true);
    chainRead.txStatus = receiptRead.state;
    chainRead.txStatusBlock = receiptRead.blockNumber;
    chainRead.checkedAt = checkedAt();
    if (receiptRead.blockNumber !== null) chainRead.blockAfter = receiptRead.blockNumber;
    try {
      if (chainRead.blockAfter === null) {
        chainRead.blockAfter = Number(BigInt(await rpcCall(resolved.rpcUrl, 'eth_blockNumber', [], fetchImpl)));
      }
      chainRead.balanceAfterWei = BigInt(await rpcCall(resolved.rpcUrl, 'eth_getBalance', [from, 'latest'], fetchImpl)).toString();
    } catch (err) {
      lastReceiptError = lastReceiptError || err.message;
    }
    const transaction = {
      sent: true, accepted: true, txHash: signed.txHash, from, to: signed.to,
      valueWei: signed.valueWei, nonce: signed.nonce, gasPriceWei: signed.gasPriceWei,
      state: receiptRead.state, blockNumber: receiptRead.blockNumber, status: receiptRead.status,
      statusHex: receiptRead.statusHex || null,
      gasUsed: receipt?.gasUsed ? BigInt(receipt.gasUsed).toString() : null,
      confirmations: receiptRead.confirmed ? 1 : 0,
    };
    if (receiptRead.state === 'confirmed' && receiptRead.ok) {
      return { ok: true, chain: resolved.chain, chainId: resolved.chainId, source: resolved.rpcUrl, checkedAt: checkedAt(), chainRead, transaction };
    }
    return {
      ok: false, chain: resolved.chain, chainId: resolved.chainId, source: resolved.rpcUrl, checkedAt: checkedAt(),
      chainRead, transaction,
      error: receiptRead.error || lastReceiptError || `receipt not confirmed before timeout (state ${receiptRead.state})`,
    };
  } catch (err) {
    return { ok: false, stage: 'rpc', chainRead, error: `testnet RPC failed: ${err.message}` };
  }
}

export function formatTestnetSendLines(result) {
  if (!result?.chainRead) return [result?.error || 'testnet send failed'];
  const c = result.chainRead;
  const lines = [
    `Chain read (${result.chain || 'testnet'}): source ${c.source} @ ${c.checkedAt}; block ${c.blockBefore ?? '?'}${c.blockAfter !== null && c.blockAfter !== undefined ? ` -> ${c.blockAfter}` : ''}; balance ${c.balanceBeforeWei ?? '?'} wei${c.balanceAfterWei !== null && c.balanceAfterWei !== undefined ? ` -> ${c.balanceAfterWei} wei` : ''}; nonce ${c.nonce ?? '?'}; gasPrice ${c.gasPriceWei ?? '?'} wei; tx status ${c.txStatus}${c.txStatusBlock ? ` at block ${c.txStatusBlock}` : ''}.`
  ];
  const t = result.transaction;
  if (t?.accepted) {
    lines.push(`Transaction sent: tx hash ${t.txHash}; from ${t.from}; to ${t.to}; value ${t.valueWei} wei; accepted by ${result.source}; state ${t.state}${t.blockNumber ? `; block ${t.blockNumber}` : ''}${t.status ? `; status ${t.status} (${t.statusHex || '?'})` : ''}${t.gasUsed ? `; gasUsed ${t.gasUsed}` : ''}.`);
  } else if (t?.txHash) {
    lines.push(`Transaction sent: tx hash ${t.txHash}; not accepted/matched (${t.state}).`);
  } else {
    lines.push('Transaction sent: none.');
  }
  if (!result.ok) lines.push(`Testnet send not confirmed: ${result.error || 'unknown error'}`);
  return lines;
}
