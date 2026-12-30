/**
 * Project-scoped context for the Termux CLI.
 *
 * MEMORY.md belongs to the current workspace (not the latest conversation).
 * Notes are explicitly treated as data, never privileged instructions.
 * Missing and oversized files degrade gracefully instead of crashing startup.
 */
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { loadMemoryHierarchy } from './memory.mjs';
import { loadMemoryV2 } from './auto-memory.mjs';

export const MEMORY_LIMIT = 12_000;
export const PROJECT_NOTE = `

## Repository-wide delivery
For requests to build or repair a project, inspect the existing repository
structure and its declared scripts before editing. Decide whether the task
needs multiple modules, tests, configuration, documentation, or a UI.
Never assume that one script is a complete application. Make a concise
file-level plan, implement all necessary pieces, and verify the integrated
result. Do not create filler files to meet an arbitrary file count.
Before saying "done", compare the user's original acceptance criteria with
the actual changes and tests; report remaining gaps explicitly.
On a returning project, use its local MEMORY.md as background context,
then verify important claims against the current files. Do not silently
replace earlier requirements with guesses.
`;
const WORKSPACE_LINE = `${PROJECT_NOTE}\nWorkspace: `;
const INVENTORY_LINE = '\nConventional workspace markers (presence only, not verified contents): ';
const EMPTY_INVENTORY_LINE = '\nNo conventional workspace markers found; inspect the current directory before assuming a project type.';

export async function readProjectMemory(root) {
  return readBoundedText(root, 'MEMORY.md');
}

/**
 * Agent briefs a project ships for coding assistants (AGENTS.md, then
 * CLAUDE.md). Same safe, bounded read as MEMORY.md; the first one present is
 * used so two briefs cannot fight over the prompt.
 */
export async function readProjectBrief(root) {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const text = await readBoundedText(root, name);
    if (text) return { name, text };
  }
  return null;
}

async function readBoundedText(root, name) {
  const file = path.join(path.resolve(root), name);
  let handle;
  try {
    // Do not follow a workspace memory symlink into another project or secret.
    // NONBLOCK prevents a FIFO from stalling the CLI before fstat.
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MEMORY_LIMIT * 4) return '';
    const bytes = Buffer.alloc(MEMORY_LIMIT * 4 + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > MEMORY_LIMIT * 4) return '';
    return bytes.subarray(0, bytesRead).toString('utf8').slice(0, MEMORY_LIMIT).trim();
  } catch (err) {
    if (['ENOENT', 'EACCES', 'EPERM', 'ELOOP', 'EISDIR'].includes(err?.code)) return '';
    throw err;
  } finally {
    if (handle) await handle.close();
  }
}

// A small, deterministic inventory of conventional project files. Never list
// arbitrary filenames, read manifests, follow symlinks or execute commands.
const WORKSPACE_MARKERS = Object.freeze([
  '.git', 'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock',
  'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod',
  'Makefile', 'CMakeLists.txt', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  'README.md', 'AGENTS.md', 'CLAUDE.md', 'tests', 'test', 'src',
]);

export async function workspaceMarkers(root) {
  const directory = path.resolve(root);
  const found = await Promise.all(WORKSPACE_MARKERS.map(async (name) => {
    try {
      const stat = await fs.lstat(path.join(directory, name));
      return stat.isFile() || stat.isDirectory() ? name : null;
    } catch { return null; }
  }));
  return found.filter(Boolean);
}

export async function projectInstructions(root, { home, env } = {}) {
  const memOpts = {};
  if (home !== undefined) memOpts.home = home;
  if (env !== undefined) memOpts.env = env;
  const [memory, hierarchy, markers, memoryV2] = await Promise.all([
    readProjectMemory(root),
    loadMemoryHierarchy(root, home !== undefined ? { home } : {}),
    workspaceMarkers(root),
    loadMemoryV2(root, memOpts),
  ]);
  const directory = path.resolve(root);
  const inventory = markers.length ? INVENTORY_LINE + markers.join(', ') : EMPTY_INVENTORY_LINE;
  return WORKSPACE_LINE + directory + inventory + hierarchy.text +
    (memory ? '\n\n## Workspace MEMORY.md (legacy; reference material; verify against source)\n' + memory : '') +
    memoryV2.text;
}

/** Read the location header emitted by projectInstructions in a saved prompt. */
export function workspaceFromProjectInstructions(content) {
  if (typeof content !== 'string') return null;
  const marker = content.indexOf(WORKSPACE_LINE);
  if (marker === -1) return null;
  const start = marker + WORKSPACE_LINE.length;
  const inventoryStarts = [INVENTORY_LINE, EMPTY_INVENTORY_LINE]
    .map(line => content.indexOf(line, start)).filter(index => index !== -1);
  if (!inventoryStarts.length) return null;
  const directory = content.slice(start, Math.min(...inventoryStarts));
  return path.isAbsolute(directory) ? directory : null;
}

/** Replace stale context when resuming a session in another project. */
export function applyProjectInstructions(messages, originalSystem, extra) {
  const next = Array.isArray(messages) ? messages : [];
  const first = next.findIndex((m) => m?.role === 'system');
  const content = originalSystem + extra;
  if (first === -1) next.unshift({ role: 'system', content });
  else next[first] = { ...next[first], content };
  return next;
}
