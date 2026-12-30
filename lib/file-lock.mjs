/**
 * Cross-process lock file with an owner pid + nonce.
 * A live owner is never bypassed; a dead-owner or stale ownerless lock is
 * renamed aside and broken once. Release only removes our own nonce, so a
 * late release cannot delete another holder's lock.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

function parseOwner(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    const pid = Number(obj?.pid);
    if (Number.isInteger(pid) && pid > 0) return { pid, nonce: typeof obj.nonce === 'string' ? obj.nonce : null };
  } catch { /* legacy plain-text lock */ }
  const m = /^(\d+)\b/.exec(raw);
  return m ? { pid: Number(m[1]), nonce: null } : null;
}

export async function withFileLock(lockFile, fn, { waitMs = 30_000, staleMs = 15_000, pollMs = 25 } = {}) {
  await fs.mkdir(path.dirname(lockFile), { recursive: true, mode: 0o700 });
  const nonce = randomUUID();
  const payload = JSON.stringify({ pid: process.pid, nonce, at: Date.now() }) + '\n';
  const deadline = Date.now() + waitMs;
  let handle = null;
  while (!handle) {
    try {
      handle = await fs.open(lockFile, 'wx', 0o600);
      try {
        await handle.writeFile(payload, 'utf8');
        await handle.sync?.().catch(() => {});
      } catch (err) {
        await handle.close().catch(() => {});
        await fs.rm(lockFile, { force: true }).catch(() => {});
        throw err;
      }
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let stat = null;
      let owner = null;
      try { stat = await fs.lstat(lockFile); } catch { /* removed between checks */ }
      try { owner = parseOwner(await fs.readFile(lockFile, 'utf8')); } catch { /* vanished or mid-write */ }
      const liveOwner = owner?.pid && pidAlive(owner.pid);
      const ownerlessStale = !owner && stat && Date.now() - stat.mtimeMs > staleMs;
      if ((owner && !liveOwner) || ownerlessStale) {
        const aside = `${lockFile}.dead-${process.pid}-${nonce.slice(0, 8)}`;
        try {
          await fs.rename(lockFile, aside);
          let asideOwner = null;
          try { asideOwner = parseOwner(await fs.readFile(aside, 'utf8')); } catch { /* ownerless */ }
          if (asideOwner?.pid && pidAlive(asideOwner.pid)) {
            // It was replaced by a live owner in the race: put it back.
            try { await fs.rename(aside, lockFile); } catch { /* slot taken */ }
            await new Promise((r) => setTimeout(r, pollMs));
            continue;
          }
          await fs.rm(aside, { force: true }).catch(() => {});
          continue;
        } catch { /* another waiter broke it first */ }
      }
      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for lock ${path.basename(lockFile)}${liveOwner ? ` (held by live pid ${owner.pid})` : ''}`);
      }
      await new Promise((r) => setTimeout(r, pollMs + Math.floor(Math.random() * 10)));
    }
  }
  try {
    return await fn();
  } finally {
    await handle.close().catch(() => {});
    const aside = `${lockFile}.release-${process.pid}-${nonce.slice(0, 8)}`;
    try {
      await fs.rename(lockFile, aside);
      let owner = null;
      try { owner = parseOwner(await fs.readFile(aside, 'utf8')); } catch { /* not ours */ }
      if (owner?.nonce === nonce) {
        await fs.rm(aside, { force: true }).catch(() => {});
      } else {
        // Never delete a replacement holder's lock.
        try { await fs.rename(aside, lockFile); } catch { /* slot taken; leave aside */ }
      }
    } catch { /* already gone */ }
  }
}
