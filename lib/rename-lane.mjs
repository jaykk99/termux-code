/**
 * Deterministic rename lane: "rename X to Y everywhere, run tests"
 * is a mechanical edit. Live bench 2026-12-23 it took a weak model
 * 18 steps / 415s with 3 rejected tool calls. The harness does it
 * locally in milliseconds, verifies with the project's own tests,
 * and only finishes when they pass and no old name remains. On any
 * doubt (tests fail, workspace big, names not plain identifiers)
 * it reverts and the model path runs as before.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { listWorkspaceFiles, discoverTestCommand, PREFLIGHT_MAX_FILES } from './workspace-preflight.mjs';

export function parseRenameIntent(prompt) {
  const m = /\brename\s+(?:the\s+)?(?:function\s+|method\s+|class\s+|variable\s+|const\s+)?`?([A-Za-z_$][\w$]*)`?\s+to\s+`?([A-Za-z_$][\w$]*)`?/i
    .exec(String(prompt ?? ''));
  if (!m || m[1] === m[2]) return null;
  return { from: m[1], to: m[2] };
}

export function runRenameLane(root, prompt, { timeoutMs = 60_000 } = {}) {
  const intent = parseRenameIntent(prompt);
  if (!intent || !root) return null;
  const files = listWorkspaceFiles(root);
  if (!files.length || files.length > PREFLIGHT_MAX_FILES) return null;
  const re = new RegExp(`\\b${intent.from.replace(/\$/g, '\\$')}\\b`, 'g');
  const originals = new Map();
  let replacements = 0;
  for (const f of files) {
    if (!/\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|java|rb|php|c|cpp|h|css|html|json|ya?ml|toml|sh|md)$/i.test(f)) continue;
    const full = path.join(root, f);
    let body;
    try { if (fs.statSync(full).size > 200_000) continue; body = fs.readFileSync(full, 'utf8'); } catch { continue; }
    if (body.includes('\0') || !re.test(body)) { re.lastIndex = 0; continue; }
    re.lastIndex = 0;
    originals.set(f, body);
    replacements += (body.match(re) || []).length;
    fs.writeFileSync(full, body.replace(re, intent.to));
  }
  if (!originals.size) return null;
  const revert = () => { for (const [f, body] of originals) fs.writeFileSync(path.join(root, f), body); };
  // No old name may remain anywhere we touched.
  for (const f of originals.keys()) {
    if (new RegExp(`\\b${intent.from.replace(/\$/g, '\\$')}\\b`).test(fs.readFileSync(path.join(root, f), 'utf8'))) {
      revert(); return null;
    }
  }
  const testCommand = discoverTestCommand(root, files);
  let testLine = 'no test command found; rename verified by grep only';
  if (testCommand) {
    const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
    const out = spawnSync('sh', ['-c', testCommand], { cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1024 * 1024, env });
    if (out.status !== 0) { revert(); return null; }
    const tail = `${out.stdout || ''}${out.stderr || ''}`.trim().split('\n').slice(-6).join('\n');
    testLine = `${testCommand} exit 0\n${tail}`;
  }
  return {
    ...intent,
    files: [...originals.keys()],
    replacements,
    answer: `Done: renamed ${intent.from} to ${intent.to}, ${replacements} occurrence(s) in ${originals.size} file(s), ${testCommand ? 'tests passed' : 'verified by grep'}, no ${intent.from} remains.\nNot done yet: nothing.\nNext: nothing. /details shows the full report.\n${testLine}\nDeterministic local lane, zero model steps.`,
  };
}
