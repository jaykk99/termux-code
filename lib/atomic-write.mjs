/**
 * Atomic file replacement: write a unique sibling temp file, optionally fsync
 * it, then rename over the destination. A kill mid-write can never truncate
 * the old state file or leave a half-written JSON document behind.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export async function writeFileAtomic(file, data, { mode = 0o600, fsync = false, encoding = 'utf8', mkdir = true } = {}) {
  const target = path.resolve(file);
  const dir = path.dirname(target);
  if (mkdir) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  let handle = null;
  try {
    handle = await fs.open(tmp, 'wx', mode);
    await handle.writeFile(data, typeof data === 'string' ? { encoding } : undefined);
    if (fsync) await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(tmp, target);
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}
