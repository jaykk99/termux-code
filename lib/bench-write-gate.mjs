/**
 * Write-before-check gate (2026-12-20).
 *
 * A benchmark row must write its deliverable files before it runs a local
 * check or the independent grader. Live rows kept failing because the model
 * ran `python3 migrate.py`, `cat out.jsonl` or `npm test` before the file
 * existed, then spent the rest of the row on the resulting error. The gate
 * has two parts:
 *   - CLI tool gate (`writeBeforeCheckToolGate`): in bench mode, block a
 *     check-like bash/run_tests call until at least one deliverable file has
 *     been written this row (or the named deliverable/script exists).
 *   - Row grader gate (`checkWriteBeforeGrader`): compare the workspace with
 *     its fixture baseline; block the grader when no deliverable file was
 *     written, or a prompt-named deliverable is missing. A read-only audit
 *     row is the only exemption: it must not write files.
 *
 * Pure filesystem helpers; no grader is weakened and no test/runtime file is
 * changed.
 */
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { creationNamedFiles, updateNamedFiles } from './spec-files.mjs';
import { extractDeliverables } from './big-prompt-contract.mjs';

const EXCLUDED_DIRS = new Set(['.termux-code', '.git', 'node_modules']);
// Runtime files created by a fixture server/prepare step, not deliverables.
const EXCLUDED_FILES = new Set(['device.txt']);

const READ_ONLY_PROMPT = /\b(?:read[- ]only|before touching anything|change nothing|do not (?:change|edit|modify|touch)|without (?:changing|editing|modifying)|inspect only|audit only)\b/i;

/** True when the prompt asks for an analysis/report and forbids edits. */
export function isReadOnlyPrompt(prompt) {
  return READ_ONLY_PROMPT.test(String(prompt ?? ''));
}

/** Named deliverable files from a prompt (creation, update and contract names). */
export function promptDeliverables(prompt) {
  const text = String(prompt ?? '');
  return [...new Set([
    ...creationNamedFiles(text),
    ...updateNamedFiles(text),
    ...extractDeliverables(text),
  ].map((p) => String(p).replace(/^\.\//, '')).filter(Boolean))];
}

/**
 * What a live suite task requires before its grader may run.
 * `readOnly` tasks are answer-only (Ghost in the Machine).
 */
export function deliverablesForTask(task) {
  const prompt = typeof task?.prompt === 'string' ? task.prompt : '';
  const readOnly = task?.readOnly === true || isReadOnlyPrompt(prompt);
  const files = [...new Set([...(Array.isArray(task?.deliverables) ? task.deliverables : []), ...promptDeliverables(prompt)])];
  return { readOnly, files, mode: readOnly ? 'answer' : 'files' };
}

/** Stat-only workspace snapshot. Excludes agent state, VCS and runtime files. */
export async function snapshotWorkspace(root) {
  const out = {};
  if (!root) return out;
  const base = path.resolve(root);
  const walk = async (dir, rel) => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        await walk(path.join(dir, entry.name), childRel);
        continue;
      }
      if (EXCLUDED_FILES.has(entry.name)) continue;
      try {
        const st = await fs.lstat(path.join(dir, entry.name));
        if (st.isSymbolicLink()) { out[childRel] = 'link'; continue; }
        if (!st.isFile()) continue;
        out[childRel] = `${st.size}:${Math.round(st.mtimeMs)}`;
      } catch { /* vanished mid-scan */ }
    }
  };
  await walk(base, '');
  return out;
}

export function diffWorkspace(before = {}, after = {}) {
  const created = [];
  const modified = [];
  const deleted = [];
  for (const [rel, sig] of Object.entries(after)) {
    if (!(rel in before)) created.push(rel);
    else if (before[rel] !== sig) modified.push(rel);
  }
  for (const rel of Object.keys(before)) {
    if (!(rel in after)) deleted.push(rel);
  }
  return { created: created.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

/**
 * Gate before the independent grader. Returns { ok, blocked, reason, written, missing }.
 * For normal rows, at least one deliverable file must be written and every
 * prompt-named deliverable must be written. For a read-only row, writing or
 * deleting any file blocks the grader (it must change nothing).
 */
export function checkWriteBeforeGrader({ before = {}, after = {}, requiredFiles = [], readOnly = false } = {}) {
  const diff = diffWorkspace(before, after);
  const written = [...diff.created, ...diff.modified].sort();
  const changed = [...written, ...diff.deleted].sort();
  if (readOnly) {
    if (changed.length) {
      return {
        ok: false, blocked: true, diff, written, missing: [],
        reason: `write-before-check gate: read-only row changed files (${changed.slice(0, 6).join(', ')})`,
      };
    }
    return { ok: true, blocked: false, diff, written, missing: [], reason: '' };
  }
  const missing = [...new Set(requiredFiles.map((f) => String(f).replace(/^\.\//, '')))]
    .filter((f) => !written.includes(f) || !(f in after));
  if (missing.length) {
    return {
      ok: false, blocked: true, diff, written, missing,
      reason: `write-before-check gate: required deliverable(s) not written before the check/grader: ${missing.join(', ')}`,
    };
  }
  if (!written.length) {
    return {
      ok: false, blocked: true, diff, written, missing: [],
      reason: 'write-before-check gate: no deliverable file was written before the check/grader; write the deliverable file(s) first',
    };
  }
  return { ok: true, blocked: false, diff, written, missing: [], reason: '' };
}

/** True when a shell command runs a test, build, interpreter script or probe. */
export function isCheckLikeCommand(command) {
  const cmd = String(command ?? '').trim();
  if (!cmd) return false;
  if (/^(?:ls|ll|pwd|cat|head|tail|sed|awk|grep|rg|find|file|stat|wc|sort|uniq|tree|du|df|env|echo|printf|which|command -v|mkdir|touch|cp|mv|chmod|git\s+(?:status|log|diff|show|add|commit|branch|ls-files)|curl|wget)\b/i.test(cmd)) {
    // A cat/pipe that runs node/python still checks; pure inspection does not.
    if (!/\|\s*(?:node|python3?|bash|sh|npm|npx|test|grep|jq)\b/.test(cmd)) return false;
  }
  return /\b(?:node|nodejs|python3?|bash|sh|zsh|npm|npx|yarn|pnpm|bun|pytest|make|cmake|gcc|clang|g\+\+|cargo|go|rustc|javac|java|ffmpeg|ffprobe)\b|^\.\//.test(cmd)
    || /\b(?:test|tests|verify|build|lint|typecheck|check|run)\b/i.test(cmd.split(/\s+/)[0] || '');
}

/** Relative script/data file missing from the command's first script argument. */
export function missingScriptTarget(command, root, exists = existsSync) {
  const cmd = String(command ?? '').trim();
  if (!cmd || !root) return null;
  const m = /^(?:env\s+\S+\s+)*(?:node|nodejs|python3?|bash|sh|zsh)\s+(?:-[A-Za-z]+\s+)*(?:\.\/)?([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:mjs|cjs|js|py|sh))(?:\s|$)/.exec(cmd)
    || /^\.\/([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:mjs|cjs|js|py|sh))(?:\s|$)/.exec(cmd);
  if (!m) return null;
  const rel = m[1];
  if (rel.startsWith('/') || rel.includes('..')) return null;
  return exists(path.join(root, rel)) ? null : rel;
}

/**
 * Gate before a CLI tool call. Only active in bench mode
 * (TERMUX_CODE_BENCH_WRITE_FIRST=1). Returns { blocked, message, required }.
 */
export function writeBeforeCheckToolGate({
  tool = '', args = {}, root = '', prompt = '', changedFiles = [],
  benchMode = process.env.TERMUX_CODE_BENCH_WRITE_FIRST === '1',
  exists = existsSync,
  coding = true,
} = {}) {
  if (!benchMode || !root || !coding) return { blocked: false, message: '', required: [] };
  if (isReadOnlyPrompt(prompt)) return { blocked: false, message: '', required: [] };
  const isCheck = tool === 'run_tests' || (tool === 'bash' && isCheckLikeCommand(args.command));
  if (!isCheck) return { blocked: false, message: '', required: [] };
  const required = promptDeliverables(prompt);
  const missingRequired = required.filter((f) => !exists(path.join(root, f)));
  if (missingRequired.length) {
    return {
      blocked: true, required,
      message: `Write-before-check gate: write the deliverable file(s) before running a check or grader. Missing: ${missingRequired.join(', ')}. Call write_file for the deliverable first, then rerun the check.`,
    };
  }
  const written = (changedFiles || []).map((f) => String(f).replace(/^\.\//, '')).filter((f) => !f.startsWith('.termux-code/'));
  const missingScript = tool === 'bash' ? missingScriptTarget(args.command, root, exists) : null;
  if (missingScript) {
    return {
      blocked: true, required,
      message: `Write-before-check gate: ${missingScript} does not exist yet. Write that deliverable file with write_file before running it; a check on a missing file is not a check.`,
    };
  }
  if (!written.length) {
    return {
      blocked: true, required,
      message: `Write-before-check gate: no deliverable file has been written yet. Write the deliverable file(s) with write_file first, then run the check or tests. Do not run checks on an empty workspace.`,
    };
  }
  return { blocked: false, message: '', required };
}
