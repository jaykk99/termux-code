/**
 * Deliverable diff-discovery (J 2026-12-23: hallucinating too much).
 *
 * The grounding gate scanned only files the tool layer reported as
 * changed. A report written through bash (cat > report.md, a python
 * script, sed -i) never entered that set, so invented figures in it
 * shipped unscanned. Discovery asks git what actually changed on
 * disk this turn: tracked modifications plus untracked files,
 * minus anything already dirty before the turn (baselineDirty) and
 * minus harness/vendor noise. No git = no discovery (known changed
 * set still scans); discovery never throws into the finish gate.
 */
import { spawnSync } from 'node:child_process';

const SCAN_EXT = /\.(?:md|markdown|txt|html?|json|csv|tsv|ya?ml|rst|xml|svg|php|log|ini|toml|env|properties|pdf|xlsx|xlsm|docx|ods|odt|mjs|cjs|js|ts|tsx|jsx|py|sh|css)$/i;
const SKIP_PREFIX = ['.git/', 'node_modules/', '.termux-code/', 'dist/', 'build/', '.next/', 'coverage/'];

export function parsePorcelainZ(text) {
  const out = [];
  const parts = String(text ?? '').split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    let rel = entry.slice(3);
    if (status.includes('R') || status.includes('C')) {
      // -z rename: "R  new\0old\0"; new path is the deliverable.
      i += 1;
    }
    rel = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) continue;
    if (status.includes('D')) continue; // deleted: nothing to scan
    out.push(rel);
  }
  return out;
}

export function discoverChangedDeliverables(root, {
  knownChanged = new Set(),
  baselineDirty = new Set(),
  cap = 200,
  run = null,
} = {}) {
  if (!root) return [];
  let stdout = '';
  try {
    const res = run
      ? run(root)
      : spawnSync('git', ['-C', root, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching'],
        { encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
    if (!res || res.status !== 0) return [];
    stdout = res.stdout || '';
  } catch { return []; }
  const found = [];
  for (const rel of parsePorcelainZ(stdout)) {
    if (knownChanged.has(rel)) continue;
    if (baselineDirty.has(rel)) continue; // dirty before this turn
    if (SKIP_PREFIX.some((p) => rel.startsWith(p))) continue;
    if (!SCAN_EXT.test(rel)) continue;
    found.push(rel);
  }
  // Cap overflow must not silently drop the money report: named
  // report/money/balance files first, then the rest.
  found.sort((a, b) => Number(/report|money|balance|invoice|ledger|wealth/i.test(b)) - Number(/report|money|balance|invoice|ledger|wealth/i.test(a)));
  return found.slice(0, cap);
}
