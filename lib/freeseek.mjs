/**
 * freeseek (deepseek-flash) keyless anon route.
 *
 * One enrolment per install: POST /v1/anon/challenge, solve the SHA-256
 * leading-zero-bits proof of work locally, POST /v1/anon/token, save the
 * single bearer token in a 0600 file under ~/.termux-code. The token is
 * valid 7 days and auto-renews by re-enrolling only after it expires. Never
 * mint extra tokens or outsource the PoW.
 *
 * Provider quota: 30 requests, 60,000 input tokens and 20,000 output tokens
 * per UTC day per enrolment; 4096 max output; 128 KB body. The shared pool
 * can answer HTTP 402 free_tier_exhausted ("pool out of credit"): that is a
 * short park, not a whole-day cap.
 */
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withFileLock } from './file-lock.mjs';
import { proxyFetch } from './proxy.mjs';

export const FREESEEK_BASE = 'https://freeseek.1lm.io';
export const FREESEEK_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const FREESEEK_DEFAULT_DIFFICULTY = 20;
const MAX_DIFFICULTY = 28;
const MAX_POW_ITERATIONS = 40_000_000;

export function freeseekTokenFile(env = process.env) {
  if (env?.TERMUX_CODE_FREESEEK_TOKEN_FILE) return env.TERMUX_CODE_FREESEEK_TOKEN_FILE;
  const home = env?.HOME || os.homedir();
  return path.join(home, '.termux-code', 'freeseek-token.json');
}

/** True when sha256(input) starts with at least `bits` zero bits. */
export function hasLeadingZeroBits(digest, bits) {
  const n = Number(bits);
  if (!Number.isInteger(n) || n < 0 || n > 256) return false;
  const bytes = Buffer.isBuffer(digest) ? digest : Buffer.from(digest);
  const full = Math.floor(n / 8);
  for (let i = 0; i < full; i += 1) if (bytes[i] !== 0) return false;
  const rem = n % 8;
  if (rem) {
    const mask = (0xff << (8 - rem)) & 0xff;
    if ((bytes[full] & mask) !== 0) return false;
  }
  return true;
}

/**
 * Solve the brief's PoW: find a decimal nonce string where
 * sha256("<challenge>:<nonce>") begins with at least `difficulty` zero bits.
 */
export function solveFreeseekPow(challenge, difficulty, { maxIterations = MAX_POW_ITERATIONS } = {}) {
  const bits = Number(difficulty);
  if (typeof challenge !== 'string' || !challenge) throw new Error('freeseek challenge is missing');
  if (!Number.isInteger(bits) || bits < 0 || bits > MAX_DIFFICULTY) {
    throw new Error(`freeseek challenge difficulty is out of range (${difficulty})`);
  }
  const targetBytes = Math.ceil(bits / 8);
  for (let nonce = 0n; nonce < BigInt(maxIterations); nonce += 1n) {
    const digest = crypto.createHash('sha256').update(`${challenge}:${nonce}`).digest();
    if (bits === 0) return nonce.toString();
    if (hasLeadingZeroBits(digest.subarray(0, targetBytes), bits)) return nonce.toString();
  }
  throw new Error(`freeseek proof of work did not solve within ${maxIterations} nonces`);
}

async function readTokenFile(file) {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.token !== 'string' || !raw.token.startsWith('dsf_')) return null;
    return raw;
  } catch {
    return null;
  }
}

async function writeTokenFile(file, record) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  await fs.rename(tmp, file);
  try { await fs.chmod(file, 0o600); } catch { /* best effort on platforms without chmod */ }
}

function validTokenRecord(raw, now) {
  if (!raw || typeof raw.token !== 'string' || !raw.token.startsWith('dsf_')) return false;
  const expiresAt = Date.parse(raw.expiresAt || '');
  return Number.isFinite(expiresAt) && expiresAt > now + 60_000;
}

async function readJsonResponse(res, label) {
  let text = '';
  try {
    text = await res.text();
  } catch {
    text = '';
  }
  try {
    return JSON.parse(text);
  } catch {
    const err = new Error(`${label} returned a non-JSON body (HTTP ${res.status})`);
    err.status = res.status;
    err.retryable = false;
    throw err;
  }
}

async function enrolFreshToken({ env, now, fetchImpl, file }) {
  const challengeRes = await fetchImpl(`${FREESEEK_BASE}/v1/anon/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(20_000),
  });
  if (!challengeRes.ok) {
    const err = new Error(`freeseek challenge failed (HTTP ${challengeRes.status})`);
    err.status = challengeRes.status;
    err.retryable = challengeRes.status === 429 || challengeRes.status >= 500;
    throw err;
  }
  const challenge = await readJsonResponse(challengeRes, 'freeseek challenge');
  const algorithm = String(challenge?.algorithm || 'sha256-leading-zero-bits');
  if (algorithm !== 'sha256-leading-zero-bits') {
    const err = new Error(`freeseek challenge used an unsupported algorithm (${algorithm})`);
    err.retryable = false;
    throw err;
  }
  const difficulty = Number(challenge?.difficulty ?? FREESEEK_DEFAULT_DIFFICULTY);
  const nonce = solveFreeseekPow(String(challenge?.challenge || ''), difficulty);
  const tokenRes = await fetchImpl(`${FREESEEK_BASE}/v1/anon/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ challenge: challenge.challenge, nonce }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!tokenRes.ok) {
    const err = new Error(`freeseek token enrolment failed (HTTP ${tokenRes.status})`);
    err.status = tokenRes.status;
    err.retryable = tokenRes.status === 429 || tokenRes.status >= 500;
    throw err;
  }
  const tokenBody = await readJsonResponse(tokenRes, 'freeseek token');
  if (typeof tokenBody?.token !== 'string' || !tokenBody.token.startsWith('dsf_')) {
    const err = new Error('freeseek token response did not include a dsf_ bearer token');
    err.retryable = false;
    throw err;
  }
  const explicitTtl = Number(tokenBody.expires_in_ms) > 0
    ? Number(tokenBody.expires_in_ms)
    : Number(tokenBody.expires_in) > 0 ? Number(tokenBody.expires_in) * 1000 : FREESEEK_TOKEN_TTL_MS;
  const record = {
    version: 1,
    token: tokenBody.token,
    subject: tokenBody.subject || tokenBody.quota?.subject || null,
    tier: tokenBody.tier || tokenBody.quota?.tier || 'anon',
    obtainedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + Math.max(60_000, explicitTtl)).toISOString(),
    quota: tokenBody.quota || null,
  };
  await writeTokenFile(file, record);
  return record;
}

/**
 * Return this install's single freeseek token, enrolling once when there is
 * no valid token. Existing valid tokens are reused without contacting the
 * challenge/token endpoints (no extra minting). Expired tokens auto-renew.
 */
export async function ensureFreeseekToken({
  env = process.env,
  now = Date.now(),
  fetchImpl = proxyFetch,
  forceRenew = false,
} = {}) {
  const file = freeseekTokenFile(env);
  const lockFile = `${file}.lock`;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(lockFile, async () => {
    const existing = await readTokenFile(file);
    if (!forceRenew && validTokenRecord(existing, now)) {
      return { ...existing, reused: true, file };
    }
    const fresh = await enrolFreshToken({ env, now, fetchImpl, file });
    return { ...fresh, reused: false, file };
  }, { waitMs: 20_000, staleMs: 30_000, pollMs: 25 });
}

/** Read the stored token without any network call (for status/usage). */
export async function readFreeseekTokenInfo({ env = process.env, now = Date.now() } = {}) {
  const file = freeseekTokenFile(env);
  const raw = await readTokenFile(file);
  if (!raw) return null;
  return { ...raw, valid: validTokenRecord(raw, now), file };
}

/** GET /v1/anon/quota with the stored token (no new token minted). */
export async function fetchFreeseekQuota({
  env = process.env,
  now = Date.now(),
  fetchImpl = proxyFetch,
} = {}) {
  const tokenInfo = await ensureFreeseekToken({ env, now, fetchImpl });
  const res = await fetchImpl(`${FREESEEK_BASE}/v1/anon/quota`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${tokenInfo.token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const err = new Error(`freeseek quota failed (HTTP ${res.status})`);
    err.status = res.status;
    err.retryable = res.status === 429 || res.status >= 500;
    throw err;
  }
  const quota = await readJsonResponse(res, 'freeseek quota');
  try {
    const file = freeseekTokenFile(env);
    const stored = await readTokenFile(file);
    if (stored) await writeTokenFile(file, { ...stored, quota, quotaCheckedAt: new Date(now).toISOString() });
  } catch { /* quota display only */ }
  return quota;
}
