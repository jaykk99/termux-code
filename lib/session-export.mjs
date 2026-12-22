/**
 * The /export command, reachable from the model as session_command(export).
 * Split out of the REPL so the case that broke is testable: a session gets its
 * id on the first save, and that save normally happens at the end of a turn, so
 * an export asked for during the first turn used to answer "not been saved yet"
 * instead of writing the file. `ensureSaved` is the REPL's persist(): it
 * creates the id and returns the saved session.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { redactAllSecrets } from './secret-guard.mjs';

export async function exportSession({ args = {}, session, ensureSaved, sessionsDir, root, store }) {
  if (!session?.meta?.id && typeof ensureSaved === 'function') {
    session = (await ensureSaved()) || session;
  }
  if (!session?.meta?.id) return 'This conversation could not be saved, so there is nothing to export yet.';
  const rel = typeof args.path === 'string' ? args.path.trim() : '';
  let dest = path.join(sessionsDir, `${session.meta.id}.md`);
  if (rel) {
    const full = path.resolve(root, rel);
    const inside = full === root || full.startsWith(root + path.sep) || full.startsWith(sessionsDir + path.sep);
    if (!inside) return 'Export path must stay inside the workspace or the sessions directory.';
    dest = full;
  }
  const md = redactAllSecrets(await store.exportMarkdown(session.meta.id));
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, md, 'utf8');
  return { exportedTo: dest };
}
