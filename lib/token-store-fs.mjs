/**
 * Filesystem gateway-token store — Node and tests ONLY.
 *
 * This module is deliberately separate from lib/auth.mjs and is loaded
 * from there via dynamic import, only on the filesystem branch. The
 * Cloudflare Pages worker has no filesystem and uses the KV branch
 * instead, so the worker must never evaluate node:fs/node:path at
 * startup: a static import of either in the shared auth module would
 * put a Node-only import into every route's bundle (the root page and
 * every auth/chat route import lib/auth.mjs). Keeping this module
 * dynamically loaded keeps that import out of the worker's startup
 * path entirely, while Node and the test suite keep the exact same
 * JSON-file behaviour.
 */
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** Default file location: <cwd>/.data/gateway-tokens.json. */
export function defaultStorePath() {
  return path.join(process.cwd(), '.data', 'gateway-tokens.json');
}

// Legacy store only. Bound memory and reject links and nonregular files.
const MAX_STORE_BYTES = 4 * 1024 * 1024;

/** Read the token document; an unreadable or unsafe store reads as empty. */
export async function fsReadStore(file) {
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = await handle.stat();
    if (!st.isFile() || st.nlink !== 1 || st.size > MAX_STORE_BYTES) return { tokens: [] };
    const buffer = Buffer.alloc(st.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total !== st.size) return { tokens: [] };
    const data = JSON.parse(buffer.subarray(0, total).toString('utf8'));
    return Array.isArray(data?.tokens) ? data : { tokens: [] };
  } catch {
    return { tokens: [] };
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/** Write the token document, creating parent directories as needed. */
export async function fsWriteStore(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const body = JSON.stringify(data, null, 2);
  if (Buffer.byteLength(body, 'utf8') > MAX_STORE_BYTES) throw new Error('Token store exceeds size limit');
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, body, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}
