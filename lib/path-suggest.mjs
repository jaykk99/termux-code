/**
 * Did-you-mean for a path that does not exist.
 *
 * A model that invents or misremembers a path ("src/app.js" when the
 * file is "src/app.mjs") used to get a bare "does not exist" and guess
 * again, sometimes for the whole step budget. Claude Code answers a
 * missing file with the closest real names; this does the same from
 * one bounded directory listing: the parent folder of the asked path
 * when it exists, else the workspace root.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { suggestToolNames } from './tool-suggest.mjs';

const MAX_LISTED = 12;

/**
 * One hint sentence for a missing workspace-relative path, or '' when
 * nothing useful can be said. Never throws: a hint must not fail a tool.
 *
 * @param {string} root workspace root (absolute)
 * @param {string} rel the path the model asked for (workspace-relative)
 */
export async function missingPathHint(root, rel) {
  try {
    const asked = String(rel ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!asked || asked.startsWith('/') || asked.split('/').includes('..')) return '';
    const parent = path.posix.dirname(asked);
    const base = path.posix.basename(asked);
    const dirRel = parent === '.' ? '' : parent;
    let entries = null;
    try {
      entries = await fs.readdir(path.join(root, dirRel), { withFileTypes: true });
    } catch {
      entries = null;
    }
    if (!entries) {
      // The parent folder itself is missing: point at the root listing
      // instead of another guess.
      return dirRel
        ? ` The folder ${dirRel} does not exist either; list_dir "." shows what is here.`
        : '';
    }
    const names = entries
      .filter((e) => !e.name.startsWith('.'))
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort();
    if (!names.length) return ` ${dirRel || '.'} is empty; list_dir "." shows what is here.`;
    const close = suggestToolNames(base, names.map((n) => n.replace(/\/$/, '')), 3)
      .map((n) => (dirRel ? `${dirRel}/${n}` : n));
    if (close.length) return ` Did you mean: ${close.join(', ')}?`;
    const shown = names.slice(0, MAX_LISTED).join(', ');
    const more = names.length > MAX_LISTED ? `, and ${names.length - MAX_LISTED} more` : '';
    return ` ${dirRel || '.'} contains: ${shown}${more}.`;
  } catch {
    return '';
  }
}
