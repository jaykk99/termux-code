/**
 * Per-phase checkpoint for big-prompt builds. A timeout or provider kill
 * must cost at most one phase: base dir, prompt hash, phase, completed
 * steps, sections read and files/commands already landed survive on disk.
 * Written atomically (temp file + rename) so a kill never leaves half JSON.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const PHASE_CHECKPOINT_REL = '.termux-code/hookwatch/checkpoint.json';

function normalizeReadSections(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((s) => String(s || '').trim()).filter(Boolean))].sort();
}

export function normalizePhaseCheckpoint(input = {}) {
  const obj = input && typeof input === 'object' ? input : {};
  return {
    promptSha: typeof obj.promptSha === 'string' ? obj.promptSha : '',
    baseDir: typeof obj.baseDir === 'string' ? obj.baseDir : '',
    phase: typeof obj.phase === 'string' ? obj.phase : '',
    completed: Array.isArray(obj.completed) ? [...new Set(obj.completed.map(String).filter(Boolean))] : [],
    readSections: normalizeReadSections(obj.readSections),
    files: Array.isArray(obj.files) ? [...new Set(obj.files.map(String).filter(Boolean))] : [],
    commands: Array.isArray(obj.commands) ? obj.commands.filter((c) => c && typeof c === 'object').slice(-200) : [],
    next: typeof obj.next === 'string' ? obj.next : '',
    updatedAt: obj.updatedAt || new Date().toISOString(),
  };
}

export function phaseCheckpointPath(root, baseDir = '') {
  const shaPath = path.join(path.resolve(root), PHASE_CHECKPOINT_REL);
  if (!baseDir) return shaPath;
  const safe = String(baseDir).replace(/[^A-Za-z0-9_.-]/g, '');
  return safe && safe !== 'hookwatch'
    ? path.join(path.resolve(root), '.termux-code', safe, 'checkpoint.json')
    : shaPath;
}

export async function readPhaseCheckpoint(root, baseDir = '') {
  try {
    const raw = await fs.readFile(phaseCheckpointPath(root, baseDir), 'utf8');
    return normalizePhaseCheckpoint(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Atomically merge and write one checkpoint. Returns the saved record. */
export async function writePhaseCheckpoint(root, patch = {}, baseDir = '') {
  const file = phaseCheckpointPath(root, patch.baseDir || baseDir);
  const prior = await readPhaseCheckpoint(root, patch.baseDir || baseDir);
  const merged = normalizePhaseCheckpoint({
    ...(prior || {}),
    ...patch,
    completed: [...new Set([...(prior?.completed || []), ...(patch.completed || [])])],
    readSections: [...new Set([...(prior?.readSections || []), ...(patch.readSections || [])])],
    files: [...new Set([...(prior?.files || []), ...(patch.files || [])])],
    commands: [...(prior?.commands || []), ...(Array.isArray(patch.commands) ? patch.commands : [])].slice(-200),
    updatedAt: new Date().toISOString(),
  });
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
  return { ...merged, path: path.relative(path.resolve(root), file).replace(/\\/g, '/') };
}

/** Phase-ordered next step suggestion derived from what is complete. */
export function nextPhaseFor({ deliverables = [], completed = [], readSections = [], canaries = [] } = {}) {
  const done = new Set(completed.map((s) => String(s).toLowerCase()));
  // Get files on disk early: manifest, test, server, then docs, RESEARCH last.
  const rank = (f) => {
    const s = String(f).toLowerCase();
    if (/(^|\/)package\.json$/.test(s)) return 1;
    if (/(^|\/)test\//.test(s) || /\.test\./.test(s)) return 2;
    if (/(^|\/)server\.mjs$/.test(s)) return 3;
    if (/(^|\/)bin\//.test(s)) return 4;
    if (/(^|\/)index\.html$/.test(s)) return 5;
    if (/readme\.md$/.test(s)) return 6;
    if (/research\.md$/.test(s)) return 7;
    return 4.5;
  };
  const ordered = [...deliverables].sort((a, b) => rank(a) - rank(b));
  const missingFile = ordered.find((f) => !done.has(String(f).toLowerCase()));
  if (missingFile) return `Write ${missingFile}`;
  if (canaries.length && !completed.some((c) => /canar/i.test(String(c)))) return 'Quote exact canary lines in RESEARCH.md and verify implementations';
  if (!completed.some((c) => /test/i.test(String(c)))) return 'Run the automated test suite and fix failures';
  if (!completed.some((c) => /smoke/i.test(String(c)))) return 'Run a real curl/HTTP smoke test';
  if (!readSections.length) return 'Read the needed spec sections';
  return 'Run final deterministic checks and report';
}
