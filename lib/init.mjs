/**
 * /init — write the workspace TERMUX.md from the project itself.
 * initProjectMemory is kept for the older MEMORY.md callers/tests.
 *
 * The CLI reads MEMORY.md as background context on every session
 * (lib/project-context.mjs), but a fresh project has none, so the model
 * starts every conversation blind about the stack, the scripts and the
 * layout. /init fills that gap deterministically: no model call, no
 * network, just the files that are already there — conventional markers,
 * package.json scripts, the README's first line, and a top-level listing.
 *
 * Safety: MEMORY.md is written with writeFileNoFollow, so a symlinked
 * MEMORY.md is refused instead of followed out of the workspace, and an
 * existing non-empty MEMORY.md is never overwritten unless --force.
 * The generated file is reference material the user edits by hand; the
 * CLI treats it as data, never as privileged instructions.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveSafe, readFileNoFollow, writeFileNoFollow } from './safe-path.mjs';
import { workspaceMarkers } from './project-context.mjs';

const LAYOUT_CAP = 60;

function firstLine(text) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  // Skip a leading title heading: the project name is already the
  // document heading, the description is the line after it.
  while (lines.length && /^#\s/.test(lines[0])) lines.shift();
  return lines[0]?.replace(/^#+\s*/, '') ?? '';
}

function scriptsBlock(pkg) {
  const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : null;
  if (!scripts || !Object.keys(scripts).length) return null;
  const lines = Object.entries(scripts).map(([name, cmd]) => `- \`${name}\`: \`${String(cmd).slice(0, 120)}\``);
  return ['## Scripts (from package.json)', ...lines, ''].join('\n');
}

/**
 * Build and write MEMORY.md for the workspace at root.
 * Returns { ok, path } on success, or { ok: false, reason: 'exists' |
 * <error message>, path } when nothing was written.
 */
export async function initProjectMemory(root, { force = false, file: filename = 'MEMORY.md' } = {}) {
  const dir = path.resolve(root);
  let file;
  try {
    file = await resolveSafe(dir, filename);
  } catch (err) {
    // A symlinked memory file is refused, not followed out of the workspace.
    return { ok: false, reason: err.message, path: path.join(dir, filename) };
  }
  let existing = '';
  try {
    existing = await readFileNoFollow(file);
  } catch (err) {
    if (err?.code !== 'ENOENT') return { ok: false, reason: err.message, path: file };
  }
  if (existing.trim() && !force) return { ok: false, reason: 'exists', path: file };

  const [markers, pkg, readme, entries] = await Promise.all([
    workspaceMarkers(dir),
    (async () => {
      try { return JSON.parse(await readFileNoFollow(await resolveSafe(dir, 'package.json'))); } catch { return null; }
    })(),
    (async () => {
      try { return firstLine(await readFileNoFollow(await resolveSafe(dir, 'README.md'))); } catch { return ''; }
    })(),
    (async () => {
      try { return (await fs.readdir(dir)).sort(); } catch { return []; }
    })(),
  ]);

  const name = pkg?.name || path.basename(dir);
  const out = [`# ${name}`, ''];
  out.push('## What this project is');
  out.push(readme || 'Fill this in: one line on what this project does.');
  out.push('');
  if (markers.length) {
    out.push('## Stack');
    out.push(`Conventional markers found: ${markers.join(', ')}`);
    if (pkg?.version) out.push(`Version: ${pkg.version}`);
    if (pkg?.main) out.push(`Entry point: ${pkg.main}`);
    out.push('');
  }
  const scripts = scriptsBlock(pkg);
  if (scripts) out.push(scripts);
  if (entries.length) {
    const shown = entries.slice(0, LAYOUT_CAP);
    out.push('## Layout');
    for (const entry of shown) out.push(`- ${entry}`);
    if (entries.length > LAYOUT_CAP) out.push(`- ... (${entries.length - LAYOUT_CAP} more)`);
    out.push('');
  }
  out.push('## Notes');
  out.push('Project notes go here. This file is read as background context on every session; verify important claims against the files.');
  out.push('');

  await writeFileNoFollow(file, out.join('\n'));
  return { ok: true, path: file };
}

/** /init writes TERMUX.md, the Claude-Code-shaped project memory file. */
export async function initTermuxMemory(root, opts = {}) {
  return initProjectMemory(root, { ...opts, file: 'TERMUX.md' });
}
