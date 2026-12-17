/**
 * Owner authentication for the hosted app.
 *
 * Three pieces, all deliberately small:
 *
 *   1. GitHub OAuth sign-in. The hosted chatbot is a single-owner app: only
 *      OWNER_GITHUB_LOGIN (default jaykk99) may sign in. GitHub is the
 *      identity provider; this module builds the authorize URL, exchanges
 *      the callback code, and reads the user's login. No OAuth app secrets
 *      ever leave the server, and the GitHub access token from the exchange
 *      is used once (to read the login) and then discarded.
 *
 *   2. Sessions. A signed, expiring cookie: base64url(JSON {login, exp})
 *      plus an HMAC-SHA256 of the payload, keyed by SESSION_SECRET (or the
 *      OAuth client secret, or a per-process random secret as a dev
 *      fallback — sessions then die on restart, which is the honest
 *      behaviour for an unconfigured deployment). Verification also
 *      re-checks the allowlist, so a cookie minted for anyone else is void.
 *
 *   3. Gateway tokens for the phone CLI. The CLI can't do a browser OAuth
 *      dance, so after signing in the owner mints a gateway token on the
 *      landing page and pastes it into the CLI (or into the install command).
 *      Tokens are stateless and self-contained: `tc_v1.<login>.<exp>.<sig>`
 *      with sig an HMAC-SHA256 keyed by GATEWAY_TOKEN_SECRET (or the session
 *      secret as a fallback). Verification needs no store, which matters
 *      because the production runtime (Cloudflare Pages/Workers) has no
 *      persistent filesystem and, unless the deployer binds GATEWAY_KV, no
 *      KV either — a token minted into a store could verify on one isolate
 *      and vanish on the next, failing every phone call with NO_KEY. The
 *      old store-backed tokens (random strings whose SHA-256 lives in KV
 *      or the .data JSON file) are still accepted when their store
 *      survives. Trade-off, stated plainly: minting a second stateless
 *      token does not revoke the first, and list/revoke only cover stored
 *      tokens; a stateless token lives until its expiry or until the
 *      signing secret is rotated — that rotation is the revoke path.
 *      Gateway routes accept a session cookie OR a gateway token; the
 *      chatbot's tool routes accept the session ONLY — a gateway token can
 *      fetch completions for the phone, it can never drive server-side
 *      tools.
 */

import crypto from 'node:crypto';
import { GENERIC_USER_AGENT } from './untrackable.mjs';

// NOTE on Node-only imports in this module: the filesystem token store
// used to live here with static node:fs/node:path imports, which put
// Node-only imports into every route's bundle (this module is imported
// by the root page and every auth/chat route). The filesystem store now
// lives in lib/token-store-fs.mjs and is loaded via dynamic import,
// only on the filesystem branch, so the Cloudflare Pages worker never
// evaluates node:fs/node:path at startup. node:crypto stays: sessions
// are synchronous and WebCrypto is async-only, and the deployment runs
// with nodejs_compat (see DEPLOY-CLOUDFLARE.md), which provides it.

export const SESSION_COOKIE = 'tc_session';
export const STATE_COOKIE = 'tc_oauth_state';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN_PREFIX = 'tc_';

/** The one GitHub login allowed into the hosted app. */
export function ownerLogin(env = process.env) {
  return env.OWNER_GITHUB_LOGIN || 'jaykk99';
}

/** True when the GitHub OAuth env pair is present. */
export function oauthConfigured(env = process.env) {
  return !!(env.GITHUB_OAUTH_CLIENT_ID && env.GITHUB_OAUTH_CLIENT_SECRET);
}

let ephemeralSecret = null;
export function sessionSecret(env = process.env) {
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  if (env.GITHUB_OAUTH_CLIENT_SECRET) return env.GITHUB_OAUTH_CLIENT_SECRET;
  // Dev fallback: stable for the life of the process, gone on restart.
  if (!ephemeralSecret) ephemeralSecret = crypto.randomBytes(32).toString('hex');
  return ephemeralSecret;
}

function hmac(payload, env) {
  return crypto.createHmac('sha256', sessionSecret(env)).update(payload).digest('base64url');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/* ---------- sessions ---------- */

export function createSession(login, env = process.env, now = Date.now()) {
  const payload = Buffer.from(
    JSON.stringify({ login, exp: now + SESSION_TTL_MS })
  ).toString('base64url');
  return `${payload}.${hmac(payload, env)}`;
}

/** Returns { login, exp } for a valid owner session token, else null. */
export function verifySession(token, env = process.env, now = Date.now()) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig || !safeEqual(sig, hmac(payload, env))) return null;
  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!data || typeof data.login !== 'string' || !Number.isFinite(data.exp)) return null;
  if (data.exp <= now) return null;
  if (data.login !== ownerLogin(env)) return null; // allowlist re-checked every time
  return { login: data.login, exp: data.exp };
}

export function parseCookies(header) {
  const out = Object.create(null);
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name || Object.hasOwn(out, name)) continue;
    try { out[name] = decodeURIComponent(part.slice(idx + 1).trim()); }
    catch { /* malformed cookies are untrusted; ignore them */ }
  }
  return out;
}

/** Session from a Fetch Request (API routes) — null when signed out. */
export function sessionFromRequest(req, env = process.env) {
  const cookies = parseCookies(req.headers.get('cookie'));
  return verifySession(cookies[SESSION_COOKIE], env);
}

/** Session from a cookie value (server components via next/headers). */
export function sessionFromCookieValue(value, env = process.env) {
  return verifySession(value, env);
}

export function sessionCookieHeader(token, { secure = false, maxAgeMs = SESSION_TTL_MS } = {}) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookieHeader(name, { secure = false } = {}) {
  const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/* ---------- GitHub OAuth ---------- */

export function githubAuthorizeUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'read:user',
    state,
    allow_signup: 'false',
  });
  return `https://github.com/login/oauth/authorize?${params}`;
}

export async function exchangeGithubCode({ code, clientId, clientSecret, redirectUri }, fetchFn = fetch) {
  const res = await fetchFn('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `GitHub token exchange failed (${res.status}).`);
  }
  return data.access_token;
}

export async function fetchGithubUser(accessToken, fetchFn = fetch) {
  const res = await fetchFn('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': GENERIC_USER_AGENT,
    },
  });
  if (!res.ok) throw new Error(`GitHub /user failed (${res.status}).`);
  const user = await res.json();
  if (!user || typeof user.login !== 'string') throw new Error('GitHub /user returned no login.');
  return user;
}

/** The OAuth callback URL for a request, honoring NEXT_PUBLIC_SITE_URL. */
export function callbackUrl(req, env = process.env) {
  const base = (env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin).replace(/\/$/, '');
  return `${base}/api/auth/callback`;
}

export function newOAuthState() {
  return crypto.randomBytes(16).toString('hex');
}

/* ---------- gateway tokens (phone CLI) ---------- */

export function tokenStorePath(env = process.env) {
  // Same value path.join(process.cwd(), '.data', 'gateway-tokens.json')
  // produced, written without node:path so this module keeps no static
  // Node-only import beyond node:crypto (see the note at the top).
  return env.GATEWAY_TOKEN_STORE || [process.cwd(), '.data', 'gateway-tokens.json'].join('/');
}

/**
 * The KV key holding the whole token set. One key, one JSON document —
 * KV puts are atomic per key, so a mint can never leave a half-written
 * file behind (the failure mode the old filesystem store had on runtimes
 * without a disk).
 */
const KV_KEY = 'gateway-tokens';

/**
 * Where tokens live for this env. A KV namespace object (Cloudflare
 * binding, variable GATEWAY_KV) wins when present; otherwise the
 * filesystem JSON file. Anything with async get/put/delete counts as a
 * KV namespace, which is what lets tests pass a fake.
 */
function tokenStore(env) {
  if (env.GATEWAY_KV) return { kind: 'kv', kv: env.GATEWAY_KV };
  return { kind: 'fs', file: tokenStorePath(env) };
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function readStore(env) {
  const store = tokenStore(env);
  if (store.kind === 'kv') {
    try {
      const raw = await store.kv.get(KV_KEY);
      if (!raw) return { tokens: [] };
      const data = JSON.parse(raw);
      return Array.isArray(data.tokens) ? data : { tokens: [] };
    } catch {
      // Fail closed: an unreadable store verifies nothing, and a mint
      // against it fails at the write below instead of minting a token
      // that can never be verified.
      return { tokens: [] };
    }
  }
  // Filesystem branch: the fs store module is loaded lazily so the
  // worker never evaluates node:fs/node:path at startup (see the note
  // at the top of this file). KV is the Cloudflare path and never
  // touches this branch.
  const { fsReadStore } = await import('./token-store-fs.mjs');
  return fsReadStore(store.file);
}

async function writeStore(env, data) {
  const store = tokenStore(env);
  if (store.kind === 'kv') {
    await store.kv.put(KV_KEY, JSON.stringify(data));
    return;
  }
  // Same lazy-load as readStore: the worker never evaluates node:fs
  // at startup; only the Node/tests filesystem branch loads this module.
  const { fsWriteStore } = await import('./token-store-fs.mjs');
  await fsWriteStore(store.file, data);
}

/**
 * Stateless gateway tokens (the fix for filesystem-less runtimes).
 *
 * Production runs on Cloudflare Pages/Workers with no persistent disk
 * and, unless the deployer binds GATEWAY_KV, no KV either — so a token
 * minted into the JSON/KV store can verify on one isolate and vanish on
 * the next, and every phone call then fails with NO_KEY. These tokens
 * are self-contained instead: `tc_v1.<base64url(login)>.<expMs>.<sig>`
 * where sig is HMAC-SHA256 over the payload, keyed by GATEWAY_TOKEN_SECRET
 * (or the session secret as a fallback — sessions already work on the
 * deployment, so at least one of those is always set there). Verification
 * needs no store at all, so it behaves identically on every isolate.
 *
 * Trade-off, stated plainly: minting a second token no longer revokes
 * the first, and list/revoke below only cover pre-stateless tokens that
 * live in the store. A stateless token lives until its expiry (below)
 * or until the signing secret is rotated — that rotation is the revoke
 * path. New tokens default to 30 days (configurable from 1 to 90 days).
 * Existing signed tokens retain their original expiry until secret rotation.
 */
const GATEWAY_TOKEN_VERSION = 'v1';
const DAY_MS = 24 * 60 * 60 * 1000;
export function gatewayTokenTtlMs(env = process.env) {
  const raw = String(env.GATEWAY_TOKEN_TTL_DAYS ?? '').trim();
  const days = /^\d+$/.test(raw) ? Number(raw) : 30;
  return (Number.isSafeInteger(days) && days >= 1 && days <= 90 ? days : 30) * DAY_MS;
}

function gatewaySecret(env) {
  if (env.GATEWAY_TOKEN_SECRET) return env.GATEWAY_TOKEN_SECRET;
  return sessionSecret(env);
}

function gatewayHmac(payload, env) {
  return crypto.createHmac('sha256', gatewaySecret(env)).update(payload).digest('base64url');
}

/**
 * Mint a stateless gateway token for the owner. No store write is
 * needed, so minting works on runtimes with no disk and no KV binding.
 * The plaintext is returned exactly once, as before.
 */
export async function issueGatewayToken(login, env = process.env, now = Date.now()) {
  const payload = `${GATEWAY_TOKEN_VERSION}.${Buffer.from(login, 'utf8').toString('base64url')}.${now + gatewayTokenTtlMs(env)}`;
  return `${TOKEN_PREFIX}${payload}.${gatewayHmac(payload, env)}`;
}

/** { login } when the token is a live gateway token, else null. */
export async function verifyGatewayToken(token, env = process.env, now = Date.now()) {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) return null;
  // Stateless tokens first: no store access, so they verify on any isolate.
  const rest = token.slice(TOKEN_PREFIX.length);
  const parts = rest.split('.');
  if (parts.length === 4 && parts[0] === GATEWAY_TOKEN_VERSION) {
    const [, loginB64, expRaw, sig] = parts;
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp <= now) return null;
    const login = Buffer.from(loginB64, 'base64url').toString('utf8');
    const payload = `${parts[0]}.${loginB64}.${expRaw}`;
    if (
      /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/.test(login) &&
      login === ownerLogin(env) &&
      safeEqual(sig, gatewayHmac(payload, env))
    ) {
      return { login };
    }
    return null;
  }
  // Legacy tokens: random strings whose hash lives in the store (KV or
  // the JSON file). Kept so tokens minted before stateless issuance
  // keep working wherever their store survived.
  const store = await readStore(env);
  const digest = hashToken(token);
  const hit = store.tokens.find((t) => validLegacyRecord(t) && t.login === ownerLogin(env) && safeEqual(t.hash, digest));
  if (!hit) return null;
  // Verification is read-only: rewriting an old snapshot can undo a concurrent revocation.
  return { login: hit.login };
}

// Do not trust the shape of persisted legacy records. Bad records cannot
// authorize a request or prevent the owner from listing/revoking valid ones.
function validLegacyRecord(record) {
  return record !== null && typeof record === 'object' && !Array.isArray(record)
    && typeof record.login === 'string' && typeof record.hash === 'string'
    && /^[a-f0-9]{64}$/.test(record.hash);
}

function legacyDate(value) {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))
    ? value : null;
}

/** Metadata only — never enough of a token to use it. Stored (legacy) tokens only. */
export async function listGatewayTokens(login, env = process.env) {
  const store = await readStore(env);
  return store.tokens
    .filter((t) => validLegacyRecord(t) && t.login === login)
    .map(({ prefix, createdAt, lastUsedAt }) => ({
      prefix: typeof prefix === 'string' && /^tc_[A-Za-z0-9_-]{0,5}$/.test(prefix) ? prefix : 'tc_',
      createdAt: legacyDate(createdAt),
      lastUsedAt: legacyDate(lastUsedAt),
    }));
}

/** Removes stored (legacy) tokens only. Stateless tokens are unaffected: rotate the signing secret to revoke those. */
export async function revokeGatewayTokens(login, env = process.env) {
  const store = await readStore(env);
  const before = store.tokens.length;
  store.tokens = store.tokens.filter((t) => !validLegacyRecord(t) || t.login !== login);
  await writeStore(env, store);
  return before - store.tokens.length;
}

/* ---------- gate helpers for API routes ---------- */

export function bearerToken(req) {
  const auth = req.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match ? match[1].trim() : null;
}

/**
 * Gateway access: a browser session cookie OR a phone gateway token.
 * Returns { login, via } or null. Used by /api/chat, /api/ask,
 * /api/models and /api/models/prefs.
 */
export async function gatewayAccess(req, env = process.env) {
  const session = sessionFromRequest(req, env);
  if (session) return { ...session, via: 'session' };
  const token = bearerToken(req);
  if (token) {
    const hit = await verifyGatewayToken(token, env);
    if (hit) return { login: hit.login, via: 'token' };
  }
  return null;
}

/**
 * Owner-session-only access for the chatbot and its tool routes. A gateway
 * token is NOT enough here: server-side tools only ever run behind the
 * signed-in browser session.
 */
export function ownerSession(req, env = process.env) {
  return sessionFromRequest(req, env);
}
