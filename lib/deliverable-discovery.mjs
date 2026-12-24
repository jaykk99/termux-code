/**
 * Deliverable diff-discovery (J 2026-12-23: hallucinating too much).
 *
 * The grounding gate scanned only files the tool layer reported as
 * changed. A report written through bash never entered that set, so
 * invented figures shipped unscanned. Discovery asks what actually
 * changed on disk this turn:
 *   - git status (tracked modifications + untracked + ignored)
 *   - files committed mid-turn (git status is clean after a commit,
 *     so diff turn-start HEAD..HEAD too)
 *   - baseline-dirty files REWRITTEN this turn (fingerprint at turn
 *     start vs now; untouched pre-existing dirt stays excluded)
 *   - non-git workspaces: bounded walk for files modified since
 *     turn start (no git used to mean no discovery at all)
 * Discovery never throws into the finish gate.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SCAN_EXT = /\.(?:md|markdown|txt|html?|json|csv|tsv|ya?ml|rst|xml|svg|php|log|ini|toml|env|properties|pdf|xlsx|xlsm|docx|ods|odt|pptx|mdx|tex|mjs|cjs|js|ts|tsx|jsx|py|sh|css)$/i;
const SKIP_PREFIX = ['.git/', 'node_modules/', '.termux-code/', '.next/', 'coverage/'];
const SKIP_DIR = new Set(['.git', 'node_modules', '.termux-code', 'dist', 'build', '.next', 'coverage']);

export function parsePorcelainZ(text) {
  const out = [];
  const parts = String(text ?? '').split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    let rel = entry.slice(3);
    if (status.includes('R') || status.includes('C')) i += 1;
    rel = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) continue;
    if (status.includes('D')) continue;
    out.push(rel);
  }
  return out;
}

function git(root, args, run) {
  try {
    const res = run ? run(root, args)
      : spawnSync('git', ['-C', root, ...args],
        { encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
    if (!res || res.status !== 0) return null;
    return res.stdout || '';
  } catch { return null; }
}

export function fingerprintFile(root, rel) {
  try {
    const full = path.join(root, rel);
    const st = fs.statSync(full);
    if (!st.isFile()) return null;
    let hash = '';
    if (st.size <= 2_000_000) {
      hash = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
    return { size: st.size, mtimeMs: Math.round(st.mtimeMs), hash };
  } catch { return null; }
}

const sameFingerprint = (a, b) => Boolean(a && b)
  && a.size === b.size
  && (a.hash && b.hash ? a.hash === b.hash : a.mtimeMs === b.mtimeMs);

/**
 * Capture turn-start state: HEAD (for committed-mid-turn diff),
 * fingerprints of already-dirty files (rewrite detection), and the
 * start clock (non-git walk). Never throws.
 */
export function captureTurnBaseline(root, { run = null, now = Date.now() } = {}) {
  const baseline = { head: null, dirty: new Map(), startedAt: now, git: false };
  if (!root) return baseline;
  const head = git(root, ['rev-parse', 'HEAD'], run);
  if (head !== null) { baseline.git = true; baseline.head = head.trim() || null; }
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching'], run);
  if (status !== null) {
    baseline.git = true;
    const prefix = gitTop(root, run);
    for (const repoRel of parsePorcelainZ(status)) {
      const rel = !prefix ? repoRel
        : repoRel.startsWith(`${prefix}/`) ? repoRel.slice(prefix.length + 1)
        : path.posix.relative(prefix, repoRel);
      const fp = fingerprintFile(root, rel);
      if (fp) baseline.dirty.set(rel, fp);
    }
  }
  return baseline;
}

function gitTop(root, run) {
  const top = git(root, ['rev-parse', '--show-toplevel'], run)?.trim();
  if (!top || !path.isAbsolute(top)) return '';
  try { if (!fs.statSync(top).isDirectory()) return ''; } catch { return ''; }
  const rel = path.relative(top, path.resolve(root));
  if (rel.startsWith('..')) return '';
  return rel.replace(/\\/g, '/');
}

function walkRecent(root, sinceMs, cap) {
  const out = [];
  const stack = [''];
  let visited = 0;
  while (stack.length && visited < 20_000 && out.length < cap * 4) {
    const relDir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(path.join(root, relDir), { withFileTypes: true }); }
    catch { continue; }
    for (const e of entries) {
      visited += 1;
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIR.has(e.name)) stack.push(rel);
      } else if (e.isFile() && SCAN_EXT.test(rel)) {
        try {
          const st = fs.statSync(path.join(root, rel));
          if (st.mtimeMs >= sinceMs - 1000) out.push(rel);
        } catch { /* gone */ }
      }
    }
  }
  return out;
}

export function discoverChangedDeliverables(root, {
  knownChanged = new Set(),
  baselineDirty = new Set(),
  baseline = null,
  cap = 200,
  run = null,
} = {}) {
  if (!root) return [];
  const found = new Set();
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching'], run);
  if (status === null) {
    // Non-git workspace: mtime walk since turn start. Without a
    // baseline clock there is no honest window, so stay empty.
    if (!baseline?.startedAt) return [];
    for (const rel of walkRecent(root, baseline.startedAt, cap)) found.add(rel);
  } else {
    for (const rel of parsePorcelainZ(status)) found.add(rel);
    // Committed mid-turn: status clean, HEAD moved.
    if (baseline?.head) {
      const headNow = git(root, ['rev-parse', 'HEAD'], run)?.trim();
      if (headNow && headNow !== baseline.head) {
        const diff = git(root, ['diff', '--name-only', '-z', `${baseline.head}..${headNow}`], run);
        if (diff) for (const rel of diff.split('\0')) if (rel) found.add(rel.replace(/\\/g, '/'));
      }
    }
  }
  // Subdir root: porcelain paths are repo-relative, callers join
  // them to root. Rebase to root-relative (../sibling included).
  let prefix = '';
  if (status !== null) {
    prefix = gitTop(root, run);
  }
  const rebased = new Set();
  for (const rel of found) {
    if (!prefix) { rebased.add(rel); continue; }
    if (rel === prefix) continue;
    rebased.add(rel.startsWith(`${prefix}/`) ? rel.slice(prefix.length + 1)
      : path.posix.relative(prefix, rel));
  }
  const out = [];
  for (const rel of rebased) {
    if (knownChanged.has(rel)) continue;
    if (SKIP_PREFIX.some((p) => rel.startsWith(p))) continue;
    if (!SCAN_EXT.test(rel)) continue;
    // Baseline-dirty: exclude only when untouched this turn. A
    // rewrite (fingerprint changed) is this turn's deliverable.
    const baseFp = baseline?.dirty?.get?.(rel) ?? (prefix ? baseline?.dirty?.get?.(path.posix.normalize(path.posix.join(prefix, rel))) : undefined);
    if (baseFp) {
      if (sameFingerprint(baseFp, fingerprintFile(root, rel))) continue;
    } else if (baselineDirty.has(rel) && !baseline) {
      continue; // legacy caller without fingerprints
    }
    out.push(rel);
  }
  out.sort((a, b) => Number(/report|money|balance|invoice|ledger|wealth/i.test(b)) - Number(/report|money|balance|invoice|ledger|wealth/i.test(a)));
  return out.slice(0, cap);
}
