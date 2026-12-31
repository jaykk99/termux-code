/**
 * Cloudflare Workers AI credential pool — Jay's own account keys behind
 * one route, switched every N prompts.
 *
 * Why this file exists (2026-12-29): termux-code reaches GLM and DeepSeek
 * on Cloudflare Workers AI, and Jay wants those two model families served
 * from HIS OWN Cloudflare accounts with the key changing every 8 prompts,
 * so one account's daily Workers allowance is never the ceiling. That is a
 * rotation of credentials he supplies — no signup, no invented key, no
 * browser/fingerprint trick. Nothing here creates an account, and nothing
 * here pretends a route answered when it did not: when every key is spent,
 * the route fails and the chain walks on, honestly.
 *
 * A key Cloudflare rejects (401/403) or that has run out (429/402) is
 * stepped over immediately instead of burning the rest of its allowance —
 * lib/agent.mjs calls rotateCloudflareNow from the error path.
 *
 * Env (all read at call time, so `/key NAME value` takes effect at once):
 *   CLOUDFLARE_API_TOKENS       one or more API tokens, comma/newline/space
 *                               separated. An entry may be written
 *                               "accountId:token" so one var carries both.
 *   CLOUDFLARE_ACCOUNT_IDS      matching account ids, same order. A single
 *                               id applies to every token.
 *   CLOUDFLARE_API_TOKEN        single-key fallback for both vars above.
 *   CLOUDFLARE_ACCOUNT_ID
 *   CLOUDFLARE_KEY_SWITCH_EVERY prompts per key (default 8).
 *   CLOUDFLARE_ROTATION_STATE   state-file override (tests, odd setups).
 *
 * State lives in ~/.termux-code/cloudflare-rotation.json as
 * { index, used, updated } — counters only, NEVER a token. The file is
 * written tmp+rename with mode 0600 so a kill mid-write cannot truncate it;
 * an unreadable or corrupt file is a cold start at index 0, used 0.
 *
 * The counter counts Cloudflare REQUESTS, not user prompts: one prompt that
 * the chain re-dispatches to this route twice spends two, because that is
 * what the account's allowance actually sees.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CF_SWITCH_EVERY_DEFAULT = 8;
export const CF_STATE_BASENAME = 'cloudflare-rotation.json';
export const CF_API_ORIGIN = 'https://api.cloudflare.com/client/v4';
export const CF_CHAT_PATH = '/ai/v1/chat/completions';

const LIST_SPLIT = /[\s,]+/;

function homeDir(env) {
  const home = (env && env.HOME) || process.env.HOME || '';
  return home || os.homedir();
}

/** Where the rotation counter lives. */
export function cloudflareStatePath(env = process.env) {
  const override = typeof env.CLOUDFLARE_ROTATION_STATE === 'string' ? env.CLOUDFLARE_ROTATION_STATE.trim() : '';
  if (override) return override;
  return path.join(homeDir(env), '.termux-code', CF_STATE_BASENAME);
}

function listOf(value) {
  if (typeof value !== 'string') return [];
  return value.split(LIST_SPLIT).map((s) => s.trim()).filter(Boolean);
}

/**
 * Every usable { accountId, token } pair, in the order Jay gave them.
 * Half a credential is dropped: the URL carries the account id and the
 * header carries the token, so one without the other can only 404 or 401.
 */
export function cloudflareCredentials(env = process.env) {
  const tokens = listOf(env.CLOUDFLARE_API_TOKENS);
  if (!tokens.length) {
    const single = typeof env.CLOUDFLARE_API_TOKEN === 'string' ? env.CLOUDFLARE_API_TOKEN.trim() : '';
    if (single) tokens.push(single);
  }
  if (!tokens.length) return [];
  const ids = listOf(env.CLOUDFLARE_ACCOUNT_IDS);
  if (!ids.length) {
    const single = typeof env.CLOUDFLARE_ACCOUNT_ID === 'string' ? env.CLOUDFLARE_ACCOUNT_ID.trim() : '';
    if (single) ids.push(single);
  }
  const out = [];
  tokens.forEach((raw, i) => {
    let token = raw;
    let accountId = ids.length === 1 ? ids[0] : ids[i] || null;
    // "accountId:token" keeps the pair together in one var. A Cloudflare
    // API token never contains ':', so the first colon is the separator.
    const colon = raw.indexOf(':');
    if (colon > 0) {
      const maybeId = raw.slice(0, colon).trim();
      const maybeToken = raw.slice(colon + 1).trim();
      if (maybeId && maybeToken) {
        accountId = maybeId;
        token = maybeToken;
      }
    }
    if (!token || !accountId) return;
    out.push({ accountId, token });
  });
  return out;
}

/** True when at least one usable key pair is configured. */
export function cloudflareConfigured(env = process.env) {
  return cloudflareCredentials(env).length > 0;
}

/** Prompts served by one key before the pool steps to the next. */
export function cloudflareSwitchEvery(env = process.env) {
  const n = Number(env.CLOUDFLARE_KEY_SWITCH_EVERY);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : CF_SWITCH_EVERY_DEFAULT;
}

/** The OpenAI-compatible Workers AI chat path for one account. */
export function cloudflareChatUrl(accountId) {
  return `${CF_API_ORIGIN}/accounts/${encodeURIComponent(String(accountId))}${CF_CHAT_PATH}`;
}

function readState(file, total) {
  let raw = null;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    // No file yet: cold start, not an error.
  }
  let parsed = {};
  if (raw) {
    try {
      parsed = JSON.parse(raw) || {};
    } catch {
      parsed = {}; // corrupt file = cold start, never a failed prompt
    }
  }
  const width = Math.max(total, 1);
  const index = Number.isInteger(parsed.index) && parsed.index >= 0 ? parsed.index % width : 0;
  const used = Number.isInteger(parsed.used) && parsed.used >= 0 ? parsed.used : 0;
  return { index, used };
}

function writeState(file, state) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const body = JSON.stringify({ index: state.index, used: state.used, updated: state.updated }, null, 2) + '\n';
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* nothing to clean */ }
  }
}

/**
 * Serialize the read/modify/write cycle across Termux-code processes.
 * mkdir is atomic on the local filesystem. A stale lock is reclaimed after
 * 30s; normal contention waits briefly rather than losing increments.
 */
function withStateLock(file, fn) {
  const lock = `${file}.lock`;
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const wait = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 15_000;
  let acquired = false;
  while (!acquired) {
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
      acquired = true;
      fs.writeFileSync(path.join(lock, 'owner'), String(process.pid), { mode: 0o600 });
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        const age = Date.now() - fs.statSync(lock).mtimeMs;
        if (age > 30_000) {
          fs.rmSync(lock, { recursive: true, force: true });
          continue;
        }
      } catch { continue; }
      if (Date.now() >= deadline) throw new Error('Timed out waiting for Cloudflare rotation lock');
      Atomics.wait(wait, 0, 0, 10);
    }
  }
  try { return fn(); }
  finally { try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* stale-lock recovery handles it */ } }
}

/** Read-only view for /keys and /doctor — spends no prompt. */
export function cloudflareStatus(env = process.env) {
  const creds = cloudflareCredentials(env);
  const every = cloudflareSwitchEvery(env);
  if (!creds.length) {
    return { configured: false, total: 0, index: 0, used: 0, every, remaining: 0, accountIds: [] };
  }
  const st = readState(cloudflareStatePath(env), creds.length);
  return {
    configured: true,
    total: creds.length,
    index: st.index % creds.length,
    used: st.used,
    every,
    remaining: Math.max(every - st.used, 0),
    accountIds: creds.map((c) => c.accountId),
  };
}

/**
 * The credential for the NEXT Cloudflare request, plus the bookkeeping that
 * makes the switch happen every `every` requests.
 *
 * The serving key is chosen BEFORE the counter moves, so requests 1..8 of an
 * 8-switch pool all leave on key 1 and request 9 leaves on key 2 — the
 * switch happens between prompts, never in the middle of an allowance.
 */
export function cloudflareCredential(env = process.env) {
  const creds = cloudflareCredentials(env);
  if (!creds.length) return null;
  const every = cloudflareSwitchEvery(env);
  const file = cloudflareStatePath(env);
  return withStateLock(file, () => {
    const st = readState(file, creds.length);
    const serving = st.index % creds.length;
    const cred = creds[serving];
    const used = st.used + 1;
    const done = used >= every;
    const updated = new Date().toISOString();
    writeState(file, done
      ? { index: (serving + 1) % creds.length, used: 0, updated }
      : { index: serving, used, updated });
    return {
      token: cred.token,
      accountId: cred.accountId,
      url: cloudflareChatUrl(cred.accountId),
      index: serving,
      used,
      every,
      total: creds.length,
      switched: done && creds.length > 1,
    };
  });
}

/**
 * Step to the next key right now — used when Cloudflare rejects or throttles
 * the current one (401/403/429/402). With a single key this is a no-op: there
 * is nowhere to step, and the honest outcome is the error itself.
 */
export function rotateCloudflareNow(env = process.env) {
  const creds = cloudflareCredentials(env);
  if (creds.length < 2) return cloudflareStatus(env);
  const file = cloudflareStatePath(env);
  withStateLock(file, () => {
    const st = readState(file, creds.length);
    writeState(file, {
      index: (st.index + 1) % creds.length,
      used: 0,
      updated: new Date().toISOString(),
    });
  });
  return cloudflareStatus(env);
}

/** Back to the first key with a fresh count. */
export function resetCloudflareRotation(env = process.env) {
  const file = cloudflareStatePath(env);
  withStateLock(file, () => writeState(file, { index: 0, used: 0, updated: new Date().toISOString() }));
  return cloudflareStatus(env);
}
