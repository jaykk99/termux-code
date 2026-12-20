/**
 * Deterministic finish checks for named deliverables.
 *
 * These checks run before the CLI may accept a model's "done" answer:
 *  - every deliverable filename named in the prompt must exist and be non-empty;
 *  - every written .js/.mjs file gets a Node syntax check (`node --check`) and
 *    ES modules may not use require();
 *  - JSON deliverables must parse and carry no duplicate keys/record IDs;
 *  - TSV/CSV deliverables must carry no duplicated record IDs; the acceptance
 *    matrix is compared row-for-row with the AT lines in the prompt;
 *  - a named deliverable script the prompt tells the model to run is run with
 *    the staged prompt file and its stdout JSON is checked.
 *
 * Any failure returns one short repair instruction with a small diff. A
 * failing result is never reported as passed.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { extractDeliverables, extractAcceptanceCheck } from './big-prompt-contract.mjs';

const SKIP_DIRS = new Set(['.git', '.termux-code', 'node_modules', 'dist', 'build', 'coverage', '.next']);
const MAX_CHECK_FILES = 80;
const MAX_FILE_BYTES = 1_000_000;

function toPosix(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function uniq(list) {
  return [...new Set(list)];
}

function clip(s, n = 300) {
  const text = String(s ?? '');
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

function lineAt(text, lineNo) {
  return String(text ?? '').split('\n')[Math.max(0, lineNo - 1)] ?? '';
}

function lineOfIndex(text, index) {
  return String(text ?? '').slice(0, Math.max(0, index)).split('\n').length;
}

/** Replace comments and string bodies with spaces, keeping newlines/offsets. */
export function stripCommentsAndStrings(source) {
  const s = String(source ?? '');
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (ch === '/' && next === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (ch === "'" || ch === '"' || ch === '`') { state = ch; out += ch; i += 1; continue; }
      out += ch; i += 1; continue;
    }
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; out += '\n'; } else out += ' ';
      i += 1; continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; out += '  '; i += 2; continue; }
      out += ch === '\n' ? '\n' : ' ';
      i += 1; continue;
    }
    // string / template literal
    if (ch === '\\') {
      out += next === '\n' ? ' \n' : '  ';
      i += 2; continue;
    }
    if (ch === state) { state = 'code'; out += ch; i += 1; continue; }
    out += ch === '\n' ? '\n' : ' ';
    i += 1;
  }
  return out;
}

/** Lines in an ES module that call require() or use module.exports. */
export function findEsmRequire(source) {
  const stripped = stripCommentsAndStrings(source);
  const hits = [];
  for (const m of stripped.matchAll(/\brequire\s*\(/g)) {
    hits.push({ index: m.index ?? 0, line: lineOfIndex(stripped, m.index ?? 0), kind: 'require' });
  }
  for (const m of stripped.matchAll(/\bmodule\s*\.\s*exports\b/g)) {
    hits.push({ index: m.index ?? 0, line: lineOfIndex(stripped, m.index ?? 0), kind: 'module.exports' });
  }
  return hits.sort((a, b) => a.index - b.index);
}

function requireReplacement(originalLine, kind) {
  const line = String(originalLine ?? '').trim();
  if (kind === 'module.exports') {
    const m = /^module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?$/.exec(line);
    return m ? `export default ${m[1]};` : 'export default ...;';
  }
  let m = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)\s*;?$/.exec(line);
  if (m) return `import ${m[1]} from '${m[2]}';`;
  m = /^(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)\s*;?$/.exec(line);
  if (m) return `import {${m[1].trim()}} from '${m[2]}';`;
  m = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/.exec(line);
  if (m) return `import ... from '${m[1]}';`;
  return 'use import instead of require';
}

function smallDiff(rel, lineNo, minus, plus, header = '') {
  const a = `--- a/${rel}`;
  const b = `+++ b/${rel}`;
  const h = header || `@@ line ${lineNo} @@`;
  return [a, b, h, `-${String(minus ?? '').slice(0, 220)}`, `+${String(plus ?? '').slice(0, 220)}`].join('\n');
}

function jsonErrorLine(text, message) {
  const pos = /position\s+(\d+)/i.exec(String(message ?? ''));
  if (pos) {
    const line = lineOfIndex(text, Number(pos[1]));
    return { line, col: 1 };
  }
  const m = /line\s+(\d+)\s+column\s+(\d+)/i.exec(String(message ?? ''));
  if (m) return { line: Number(m[1]), col: Number(m[2]) };
  return { line: 1, col: 1 };
}

/** Duplicate keys inside the same JSON object (JSON.parse silently keeps one). */
export function findDuplicateJsonKeys(text) {
  const s = String(text ?? '');
  const stack = [];
  const issues = [];
  let i = 0;
  let line = 1;
  const skipWs = () => {
    while (i < s.length) {
      if (s[i] === '\n') { line += 1; i += 1; continue; }
      if (/\s/.test(s[i])) { i += 1; continue; }
      break;
    }
  };
  while (i < s.length) {
    skipWs();
    if (i >= s.length) break;
    const ch = s[i];
    if (ch === '{') { stack.push({ type: 'object', keys: new Map() }); i += 1; continue; }
    if (ch === '[') { stack.push({ type: 'array' }); i += 1; continue; }
    if (ch === '}' || ch === ']') { stack.pop(); i += 1; continue; }
    if (ch === '"') {
      const startLine = line;
      let j = i + 1;
      let raw = '';
      while (j < s.length) {
        const c = s[j];
        if (c === '\\') {
          raw += c + (s[j + 1] ?? '');
          if (s[j + 1] === '\n') line += 1;
          j += 2; continue;
        }
        if (c === '"') { j += 1; break; }
        if (c === '\n') line += 1;
        raw += c; j += 1;
      }
      let k = j;
      while (k < s.length && /[ \t\r\n]/.test(s[k])) {
        if (s[k] === '\n') {
          // lookahead whitespace does not change the key's start line
        }
        k += 1;
      }
      if (s[k] === ':' && stack.at(-1)?.type === 'object') {
        let key = raw;
        try { key = JSON.parse(`"${raw}"`); } catch { /* keep raw */ }
        const frame = stack.at(-1);
        if (frame.keys.has(key)) {
          issues.push({ key, line: startLine, firstLine: frame.keys.get(key) });
        } else {
          frame.keys.set(key, startLine);
        }
        // advance over the key and colon, updating line for skipped whitespace
        line += (s.slice(i, k + 1).match(/\n/g) || []).length;
        i = k + 1;
        continue;
      }
      line += (s.slice(i, j).match(/\n/g) || []).length;
      i = j;
      continue;
    }
    if (ch === '\n') line += 1;
    i += 1;
  }
  return issues;
}

function expectedIdRange(prompt) {
  const m = /\b([A-Za-z]{1,6})(\d{2,4})\s*(?:through|\.\.|to)\s*\1(\d{2,4})\b/i.exec(String(prompt ?? ''));
  if (!m) return null;
  const prefix = m[1].toUpperCase();
  const width = m[2].length;
  const from = Number(m[2]);
  const to = Number(m[3]);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > 500) return null;
  const out = [];
  for (let n = from; n <= to; n += 1) out.push(`${prefix}${String(n).padStart(width, '0')}`);
  return out;
}

function expectedAnalysisFromPrompt(prompt) {
  const lines = String(prompt ?? '').split('\n');
  const from = lines.findIndex((l) => l.trim() === 'BEGIN_CSV');
  const to = lines.findIndex((l, i) => i > from && l.trim() === 'END_CSV');
  if (from < 0 || to < 0) return null;
  let rows = lines.slice(from + 1, to).filter((l) => l.trim());
  if (rows.length && /^order_id,/i.test(rows[0].trim())) rows = rows.slice(1);
  if (!rows.length) return null;
  let validOrders = 0, validRevenue = 0, refundedOrders = 0, refundedAmount = 0;
  const regions = {};
  for (const row of rows) {
    const parts = row.split(',').map((p) => p.trim());
    if (parts.length < 8) return null;
    const region = parts[2], status = parts[4];
    const units = Number(parts[5]);
    const [d, c] = parts[6].split('.');
    if (!Number.isFinite(units) || d === undefined || c === undefined) return null;
    const cents = units * (Number(d) * 100 + Number(c.padEnd(2, '0').slice(0, 2)));
    if (status === 'paid' || status === 'shipped') {
      validOrders += 1; validRevenue += cents;
      regions[region] = (regions[region] || 0) + cents;
    } else if (status === 'refunded') { refundedOrders += 1; refundedAmount += cents; }
  }
  const topRegion = Object.keys(regions).sort().reduce((best, r) =>
    best === null || regions[r] > regions[best] ? r : best, null) || '';
  const money = (cents) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
  return {
    valid_orders: validOrders, valid_revenue: money(validRevenue),
    refunded_orders: refundedOrders, refunded_amount: money(refundedAmount), top_region: topRegion,
  };
}

function expectedPayoutsFromPrompt(prompt) {
  const text = String(prompt ?? '');
  const plans = {};
  const taxes = {};
  for (const m of text.matchAll(/^-\s+(basic|pro|enterprise):\s+platform fee\s+(\d+)\s*bps of gross;\s*holdback\s+(\d+)\s*bps/gm)) {
    plans[m[1]] = { fee: Number(m[2]), hb: Number(m[3]) };
  }
  for (const m of text.matchAll(/^-\s+(US|DE|FR|GB|CA):\s+(\d+)\s*bps\./gm)) taxes[m[1]] = Number(m[2]);
  if (!Object.keys(plans).length || !Object.keys(taxes).length) return null;
  const roundHalfUp = (N, D) => Math.floor((2 * N + D) / (2 * D));
  const payouts = {};
  let total = 0;
  for (const m of text.matchAll(/^(C\d{3})\s*\|\s*gross=([\d.]+)\s*\|\s*country=([A-Z]{2})\s*\|\s*plan=(basic|pro|enterprise)/gm)) {
    const [, id, gross, country, plan] = m;
    const [d, c] = gross.split('.');
    const G = Number(d) * 100 + Number((c || '').padEnd(2, '0').slice(0, 2));
    const fee = roundHalfUp(G * plans[plan].fee, 10000);
    const tax = roundHalfUp(fee * taxes[country], 10000);
    const net = G - fee - tax;
    const holdback = roundHalfUp(net * plans[plan].hb, 10000);
    const payout = net - holdback;
    payouts[id] = `${Math.floor(payout / 100)}.${String(payout % 100).padStart(2, '0')}`;
    total += payout;
  }
  if (Object.keys(payouts).length < 2) return null;
  return { payouts, total_payout: `${Math.floor(total / 100)}.${String(total % 100).padStart(2, '0')}` };
}

function collectDuplicateIdsFromJson(value, rel, issues, at = '$') {
  if (Array.isArray(value)) {
    const seen = new Map();
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        for (const key of ['id', 'ID', 'record_id', 'recordId', 'invoice_id']) {
          if (item[key] !== undefined && (typeof item[key] === 'string' || typeof item[key] === 'number')) {
            const k = String(item[key]);
            if (seen.has(k)) {
              issues.push({
                code: 'duplicate-record-id', file: rel,
                message: `duplicate record id ${JSON.stringify(k)} at ${at}[${i}] (first at ${at}[${seen.get(k)}])`,
                diff: `@@ ${at} @@\n- duplicate id ${JSON.stringify(k)}\n+ keep one record per id`,
              });
            } else seen.set(k, i);
          }
        }
      }
      collectDuplicateIdsFromJson(item, rel, issues, `${at}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) collectDuplicateIdsFromJson(v, rel, issues, `${at}.${k}`);
  }
}

function checkJsonDeliverable(rel, text, prompt, issues) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const { line, col } = jsonErrorLine(text, err?.message);
    const raw = lineAt(text, line).trim();
    issues.push({
      code: 'json-invalid', file: rel, line,
      message: `${rel} is not valid JSON (line ${line}, column ${col}): ${clip(err?.message, 160)}`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${line} @@\n-${raw.slice(0, 200)}\n+<valid JSON at this line>`,
    });
    return;
  }
  for (const dup of findDuplicateJsonKeys(text)) {
    const raw = lineAt(text, dup.line).trim();
    issues.push({
      code: 'duplicate-json-key', file: rel, line: dup.line,
      message: `${rel} repeats JSON key ${JSON.stringify(dup.key)} at line ${dup.line} (first at line ${dup.firstLine})`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${dup.line} @@\n-${raw.slice(0, 200)}\n+<one entry for ${dup.key}>`,
    });
  }
  collectDuplicateIdsFromJson(parsed, rel, issues);
  if (/payouts\.json/i.test(rel) || (parsed && typeof parsed === 'object' && parsed.payouts && typeof parsed.payouts === 'object')) {
    const expected = expectedIdRange(prompt);
    if (expected && parsed?.payouts && typeof parsed.payouts === 'object' && !Array.isArray(parsed.payouts)) {
      const missing = expected.filter((id) => !Object.hasOwn(parsed.payouts, id));
      const present = Object.keys(parsed.payouts);
      const extra = present.filter((id) => !expected.includes(id));
      if (missing.length) {
        issues.push({
          code: 'missing-record-ids', file: rel,
          message: `${rel} payouts is missing ${missing.length} of ${expected.length} case ids (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', …' : ''})`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ payouts @@\n- missing ${missing.length} case id(s), for example ${missing.slice(0, 3).join(', ')}\n+ include every id ${expected[0]}..${expected[expected.length - 1]}`,
        });
      }
      if (extra.length) {
        issues.push({
          code: 'extra-record-ids', file: rel,
          message: `${rel} payouts has ${extra.length} unknown case id(s): ${extra.slice(0, 5).join(', ')}`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ payouts @@\n- unknown id(s) ${extra.slice(0, 3).join(', ')}\n+ keep only ${expected[0]}..${expected[expected.length - 1]}`,
        });
      }
      const badMoney = expected.filter((id) => Object.hasOwn(parsed.payouts, id) &&
        !(typeof parsed.payouts[id] === 'string' && /^-?\d+\.\d{2}$/.test(parsed.payouts[id])));
      if (badMoney.length) {
        issues.push({
          code: 'bad-money-format', file: rel,
          message: `${rel} has ${badMoney.length} payout value(s) not written as a two-decimal string (${badMoney.slice(0, 3).join(', ')})`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ payouts @@\n- ${badMoney[0]}: ${JSON.stringify(parsed.payouts[badMoney[0]])}\n+ "${badMoney[0]}": "0.00"`,
        });
      }
      if (typeof parsed.total_payout !== 'string' || !/^-?\d+\.\d{2}$/.test(parsed.total_payout)) {
        issues.push({
          code: 'bad-total-format', file: rel,
          message: `${rel} total_payout must be a two-decimal string`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ root @@\n- "total_payout": ${JSON.stringify(parsed.total_payout)}\n+ "total_payout": "0.00"`,
        });
      }
      const want = expectedPayoutsFromPrompt(prompt);
      if (want) {
        const bad = Object.entries(want.payouts).filter(([id, v]) => parsed.payouts[id] !== v);
        if (bad.length) {
          const [id, v] = bad[0];
          issues.push({
            code: 'payouts-mismatch', file: rel,
            message: `${rel} has ${bad.length} payout value(s) that differ from the exact prompt policy (first ${id}: got ${JSON.stringify(parsed.payouts[id])}, want ${JSON.stringify(v)})`,
            diff: `--- a/${rel}\n+++ b/${rel}\n@@ ${id} @@\n- "${id}": ${JSON.stringify(parsed.payouts[id])}\n+ "${id}": "${v}"`,
          });
        } else if (parsed.total_payout !== want.total_payout) {
          issues.push({
            code: 'payouts-mismatch', file: rel,
            message: `${rel} total_payout got ${JSON.stringify(parsed.total_payout)}, want ${JSON.stringify(want.total_payout)}`,
            diff: `--- a/${rel}\n+++ b/${rel}\n@@ total_payout @@\n- "total_payout": ${JSON.stringify(parsed.total_payout)}\n+ "total_payout": "${want.total_payout}"`,
          });
        }
      }
    }
  }
}

function parseDelimitedLine(line, delim) {
  // Minimal CSV/TSV parser: quoted cells with doubled quotes are supported.
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  return cells;
}

function expectedAtRows(prompt) {
  const rows = [];
  for (const m of String(prompt ?? '').matchAll(/^(AT-\d{2})\s*\|\s*([^|\n]+?)\s*\|\s*(\d{3})\s*\|/gm)) {
    rows.push([m[1].trim(), m[2].trim(), m[3].trim()]);
  }
  return rows;
}

function checkDelimitedDeliverable(rel, text, prompt, issues) {
  const delim = rel.toLowerCase().endsWith('.csv') ? ',' : '\t';
  const lines = text.replace(/\r\n/g, '\n').trimEnd().split('\n');
  if (!lines.length || !lines[0].trim()) {
    issues.push({
      code: 'empty-deliverable', file: rel, line: 1,
      message: `${rel} is empty`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ -1 +1 @@\n-<empty>\n+<required content>`,
    });
    return;
  }
  const header = parseDelimitedLine(lines[0], delim).map((c) => c.trim().toLowerCase());
  const idCol = header.indexOf('id');
  if (idCol >= 0 || /tsv$/i.test(rel)) {
    const col = idCol >= 0 ? idCol : 0;
    const seen = new Map();
    for (let i = 1; i < lines.length; i += 1) {
      const cells = parseDelimitedLine(lines[i], delim).map((c) => c.trim());
      const id = cells[col];
      if (!id) continue;
      if (seen.has(id)) {
        issues.push({
          code: 'duplicate-record-id', file: rel, line: i + 1,
          message: `${rel} repeats record id ${JSON.stringify(id)} at line ${i + 1} (first at line ${seen.get(id) + 1})`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${i + 1} @@\n-${lines[i].slice(0, 200)}\n+<one row for ${id}>`,
        });
      } else seen.set(id, i);
    }
  }
  if (path.basename(rel).toLowerCase() === 'acceptance-matrix.tsv' && delim === '\t') {
    const wantRows = expectedAtRows(prompt);
    if (wantRows.length) {
      const want = [['id', 'endpoint', 'status'], ...wantRows];
      let mismatch = null;
      const max = Math.max(want.length, lines.length);
      for (let i = 0; i < max; i += 1) {
        const w = want[i] ? want[i].join('\t') : null;
        const g = lines[i] ?? null;
        if (w !== g) { mismatch = { index: i, want: w, got: g }; break; }
      }
      if (mismatch) {
        const lineNo = Math.min(mismatch.index + 1, lines.length || 1);
        const got = mismatch.got ?? '<missing row>';
        const wantLine = mismatch.want ?? '<extra row should not exist>';
        issues.push({
          code: 'matrix-mismatch', file: rel, line: lineNo,
          message: `${rel} line ${lineNo} ${mismatch.got === null ? 'is missing' : 'does not match the prompt'}: got ${JSON.stringify(got)}, want ${JSON.stringify(wantLine)}`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ -${lineNo},1 +${lineNo},1 @@\n-${got.slice(0, 220)}\n+${wantLine.slice(0, 220)}`,
          expectedRows: want.map((row) => row.join('\t')),
        });
      }
    }
  }
}

function makeMissingIssue(rel) {
  return {
    code: 'missing-deliverable', file: rel,
    message: `required deliverable ${rel} is missing in the workspace root`,
    diff: `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,1 @@\n+create ${rel} with the exact required content`,
  };
}

async function walkFiles(root, out, dir = root, depth = 0) {
  if (out.length >= MAX_CHECK_FILES || depth > 6) return;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (out.length >= MAX_CHECK_FILES) return;
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walkFiles(root, out, abs, depth + 1);
    } else if (entry.isFile()) {
      out.push(toPosix(path.relative(root, abs)));
    }
  }
}

async function moduleScopeFor(root, rel, cache) {
  let dir = path.dirname(path.join(root, rel));
  const rootAbs = path.resolve(root);
  const exts = path.extname(rel).toLowerCase();
  if (exts === '.mjs') return true;
  if (exts !== '.js') return false;
  const chain = [];
  while (true) {
    chain.push(dir);
    if (path.resolve(dir) === rootAbs || path.dirname(dir) === dir) break;
    dir = path.dirname(dir);
  }
  for (const d of chain) {
    if (cache.has(d)) {
      if (cache.get(d) !== null) return cache.get(d) === 'module';
      continue;
    }
    let type = null;
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(d, 'package.json'), 'utf8'));
      if (pkg?.type === 'module') type = 'module';
      else if (pkg?.type === 'commonjs') type = 'commonjs';
    } catch { /* keep looking / default commonjs */ }
    cache.set(d, type ?? (d === rootAbs ? 'commonjs' : null));
    if (type) return type === 'module';
  }
  return false;
}

function spawnCapture(cmd, args, { cwd, timeoutMs = 15_000, input = null } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: { ...process.env, TERMUX_CODE_NO_UPDATE: '1' }, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    } catch (err) {
      resolve({ code: null, stdout, stderr: String(err?.message || err), timedOut, error: err });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdout.on('data', (c) => { if (stdout.length < 500_000) stdout += c; });
    child.stderr.on('data', (c) => { if (stderr.length < 200_000) stderr += c; });
    child.on('error', (err) => { stderr += `\n${err?.message || err}`; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });
    if (input !== null) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    } else child.stdin.end();
  });
}

async function checkJsFile(root, rel, text, issues, scopeCache) {
  const isEsm = await moduleScopeFor(root, rel, scopeCache);
  const res = await spawnCapture(process.execPath, ['--check', path.join(root, rel)], { cwd: root, timeoutMs: 8_000 });
  if (res.timedOut) {
    issues.push({
      code: 'syntax-timeout', file: rel,
      message: `node --check timed out for ${rel}`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ syntax check @@\n- node --check did not finish\n+ <reduce or fix the file syntax>`,
    });
  } else if (res.code !== 0) {
    const detail = clip((res.stderr || res.stdout || 'syntax check failed').trim().replace(/\n+/g, ' | '), 260);
    const lm = new RegExp(`${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\d+)`).exec(res.stderr || '');
    const truncatedEnd = /Unexpected end of input/i.test(detail);
    let line = lm ? Number(lm[1]) : 1;
    if (truncatedEnd) {
      const rows = text.split('\n');
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].trim()) { line = i + 1; break; }
      }
    }
    const raw = lineAt(text, line).trim();
    issues.push({
      code: 'syntax-error', file: rel, line,
      message: `${rel} fails the Node syntax check: ${detail}${truncatedEnd ? ' (the file ends mid-statement; append the missing remainder or rewrite the complete file)' : ''}`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${line} @@\n-${raw.slice(0, 200)}\n+${truncatedEnd ? '<complete the unfinished statement and close the function/file>' : '<valid JavaScript syntax at this line>'}`,
    });
  }
  if (isEsm) {
    for (const hit of findEsmRequire(text)) {
      const raw = lineAt(text, hit.line).trim();
      const replacement = requireReplacement(raw, hit.kind);
      issues.push({
        code: 'esm-require', file: rel, line: hit.line,
        message: `${rel} line ${hit.line} uses ${hit.kind === 'require' ? 'require()' : 'module.exports'} in an ES module; ES modules must use import/export`,
        diff: smallDiff(rel, hit.line, raw, replacement, `@@ -${hit.line},1 +${hit.line},1 @@`),
      });
    }
  }
}

function promptRunsScript(prompt, rel) {
  const base = path.basename(rel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const text = String(prompt ?? '');
  return new RegExp(`\\bnode\\s+(?:[\\w./-]*/)?${base}\\b`, 'i').test(text) ||
    (/\bstdout parses as JSON\b/i.test(text) && /\.(?:mjs|js)$/i.test(rel));
}

function scriptArgsFor(prompt, rel, promptContext) {
  const text = String(prompt ?? '');
  const base = path.basename(rel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cmd = new RegExp(`\\bnode\\s+(?:[\\w./-]*/)?${base}\\s+([^\\s]+)`, 'i').exec(text);
  const staged = promptContext?.absPath || (promptContext?.path && path.isAbsolute(promptContext.path) ? promptContext.path : null);
  if (!cmd) {
    if (/<prompt-file>|prompt file path/i.test(text)) return staged ? [staged] : null;
    return [];
  }
  if (/^<.*>$/.test(cmd[1])) return staged ? [staged] : null;
  return [cmd[1]];
}

function scriptFailureDiff(rel, stderr, stdout) {
  const detail = (stderr || stdout || 'script exited nonzero').split('\n').map((l) => l.trim()).filter(Boolean);
  const m = /([^\s:]+):(\d+)/.exec(detail[0] || '');
  const lineNo = m && m[1].endsWith(path.basename(rel)) ? Number(m[2]) : 1;
  const why = clip(detail.find((l) => /Error|ReferenceError|TypeError|SyntaxError|not defined|cannot find/i.test(l)) || detail[0] || 'nonzero exit', 200);
  return { lineNo, why };
}

function dedupeIssues(issues) {
  const seen = new Set();
  const out = [];
  for (const issue of issues) {
    const key = `${issue.code}|${issue.file}|${issue.line ?? ''}|${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}

/**
 * Run all deterministic finish checks. Returns
 * { ok, deliverables, checkedFiles, scriptRuns, issues }.
 * Never mutates or weakens a verifier; a failing result is returned with
 * issues, never converted into a pass.
 */
export async function checkFinishDeliverables(root, prompt, {
  changed = [], promptContext = null, runScripts = true, fixedNow = Date.now,
} = {}) {
  const text = String(prompt ?? '');
  const deliverables = extractDeliverables(text);
  const issues = [];
  if (!root) return { ok: false, deliverables, checkedFiles: [], scriptRuns: [], issues: [{ code: 'no-workspace', file: '(workspace)', message: 'no workspace root to verify deliverables' }] };

  const deliveredSet = uniq(deliverables.map(toPosix));
  const changedSet = uniq((changed ?? []).filter((p) => typeof p === 'string' && p && !p.startsWith('(')).map(toPosix));
  const workspaceFiles = [];
  await walkFiles(root, workspaceFiles);
  const jsFiles = uniq([
    ...workspaceFiles.filter((f) => /\.(?:mjs|js)$/i.test(f)),
    ...changedSet.filter((f) => /\.(?:mjs|js)$/i.test(f)),
    ...deliveredSet.filter((f) => /\.(?:mjs|js)$/i.test(f)),
  ]).filter((f) => !SKIP_DIRS.has(f.split('/')[0]));
  const jsonFiles = uniq([
    ...deliveredSet.filter((f) => /\.json$/i.test(f)),
    ...changedSet.filter((f) => /\.json$/i.test(f)),
  ]).filter((f) => !SKIP_DIRS.has(f.split('/')[0]));

  const readRel = async (rel) => {
    try {
      const st = await fs.lstat(path.join(root, rel));
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;
      return await fs.readFile(path.join(root, rel), 'utf8');
    } catch { return null; }
  };

  const checkedFiles = [];
  const scopeCache = new Map();
  const texts = new Map();
  for (const rel of jsFiles) {
    const body = await readRel(rel);
    if (body === null) continue;
    texts.set(rel, body);
    checkedFiles.push(rel);
    await checkJsFile(root, rel, body, issues, scopeCache);
  }

  // Run named deliverable scripts the prompt says to run (for example analyze.mjs).
  const scriptRuns = [];
  if (runScripts) {
    for (const rel of deliveredSet.filter((f) => /\.(?:mjs|js)$/i.test(f))) {
      if (!promptRunsScript(text, rel)) continue;
      const body = await readRel(rel);
      if (body === null) continue;
      const staticBad = issues.some((i) => i.file === rel && (i.code === 'syntax-error' || i.code === 'esm-require' || i.code === 'syntax-timeout'));
      if (staticBad) continue;
      const extraArgs = scriptArgsFor(text, rel, promptContext);
      if (extraArgs === null) continue; // no staged prompt file to pass yet
      const args = [path.join(root, rel), ...extraArgs];
      const res = await spawnCapture(process.execPath, args, { cwd: root, timeoutMs: 20_000 });
      scriptRuns.push({ file: rel, exitCode: res.code, timedOut: res.timedOut });
      if (res.timedOut) {
        issues.push({
          code: 'script-timeout', file: rel,
          message: `node ${rel} timed out after 20s`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ run @@\n- node ${rel} did not finish\n+ <make it finish and exit 0>`,
        });
      } else if (res.code !== 0) {
        const { lineNo, why } = scriptFailureDiff(rel, res.stderr, res.stdout);
        const raw = lineAt(body, lineNo).trim();
        issues.push({
          code: 'script-failed', file: rel, line: lineNo,
          message: `node ${rel} exited ${res.code}${res.signal ? ` (${res.signal})` : ''}: ${why}`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${lineNo} @@\n-${raw.slice(0, 200)}\n+<fix the runtime error so node ${rel} exits 0>`,
        });
      } else if (/\bstdout parses as JSON\b/i.test(text)) {
        const out = String(res.stdout || '').trim();
        let jsonOk = false;
        let parsedOut = null;
        for (const candidate of [out, ...out.split('\n').reverse().map((l) => l.trim()).filter(Boolean)]) {
          try { parsedOut = JSON.parse(candidate); jsonOk = true; break; } catch { /* try next line */ }
        }
        if (!jsonOk) {
          issues.push({
            code: 'stdout-json-invalid', file: rel,
            message: `node ${rel} stdout is not valid JSON`,
            diff: `--- a/${rel}\n+++ b/${rel}\n@@ run @@\n- ${clip(out || '<empty stdout>', 160)}\n+ print one valid JSON object with the required keys`,
          });
        } else {
          const wantAnalysis = expectedAnalysisFromPrompt(text);
          const keys = ['valid_orders', 'valid_revenue', 'refunded_orders', 'refunded_amount', 'top_region'];
          if (wantAnalysis && parsedOut && typeof parsedOut === 'object' && !Array.isArray(parsedOut) &&
              keys.some((k) => Object.hasOwn(parsedOut, k))) {
            const bad = keys.filter((k) => String(parsedOut[k]) !== String(wantAnalysis[k]));
            if (bad.length) {
              issues.push({
                code: 'script-output-mismatch', file: rel,
                message: `node ${rel} JSON differs from the prompt CSV: ${bad.map((k) => `${k} got ${JSON.stringify(parsedOut[k])}, want ${JSON.stringify(wantAnalysis[k])}`).join('; ')}`,
                diff: `--- a/${rel}\n+++ b/${rel}\n@@ output @@\n- ${bad.map((k) => `${k}: ${parsedOut[k]}`).join(', ')}\n+ ${bad.map((k) => `${k}: ${wantAnalysis[k]}`).join(', ')}`,
              });
            }
          }
        }
      }
    }
  }

  // Every exact deliverable must exist and be non-empty after script runs.
  for (const rel of deliveredSet) {
    const body = await readRel(rel);
    if (body === null) {
      issues.push(makeMissingIssue(rel));
      continue;
    }
    texts.set(rel, body);
    if (!body.trim()) {
      issues.push({
        code: 'empty-deliverable', file: rel,
        message: `${rel} exists but is empty`,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ -1 +1 @@\n-<empty>\n+<required content>`,
      });
    }
  }

  for (const rel of jsonFiles) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body === null || !body.trim()) continue; // missing/empty already named
    texts.set(rel, body);
    if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    checkJsonDeliverable(rel, body, text, issues);
  }
  for (const rel of deliveredSet.filter((f) => /\.(?:tsv|csv)$/i.test(f))) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body === null || !body.trim()) continue;
    texts.set(rel, body);
    if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    checkDelimitedDeliverable(rel, body, text, issues);
  }
  for (const rel of deliveredSet.filter((f) => /(?:^|\/)report\.md$/i.test(f))) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body === null || !body.trim()) continue;
    const wantAnalysis = expectedAnalysisFromPrompt(text);
    if (!wantAnalysis) continue;
    const wantLines = [
      `valid_orders: ${wantAnalysis.valid_orders}`,
      `valid_revenue: ${wantAnalysis.valid_revenue}`,
      `refunded_orders: ${wantAnalysis.refunded_orders}`,
      `refunded_amount: ${wantAnalysis.refunded_amount}`,
      `top_region: ${wantAnalysis.top_region}`,
    ];
    const gotLines = body.replace(/\r\n/g, '\n').trimEnd().split('\n').map((l) => l.trim());
    if (gotLines.length !== wantLines.length || gotLines.some((l, i) => l !== wantLines[i])) {
      const firstBad = wantLines.findIndex((l, i) => gotLines[i] !== l);
      issues.push({
        code: 'report-mismatch', file: rel,
        message: `${rel} does not have the five exact prompt report lines (line ${firstBad + 1}: got ${JSON.stringify(gotLines[firstBad] ?? '(missing)')}, want ${JSON.stringify(wantLines[firstBad])})`,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${firstBad + 1} @@\n-${(gotLines[firstBad] ?? '').slice(0, 160)}\n+${wantLines[firstBad]}`,
      });
    }
  }
  for (const rel of deliveredSet.filter((f) => /(?:^|\/)proof\.txt$/i.test(f))) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body === null || !body.trim()) continue;
    texts.set(rel, body);
    if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    const trimmed = body.trim();
    if (/[\r\n\s{}[\]"']/.test(trimmed) || trimmed.length > 200) {
      const url = ((text.match(/https?:\/\/[^\s`"'<>)]+/) || [])[0] || '').replace(/[.,;]+$/, '');
      const reqPath = ((text.match(/\/api\/invoices\?id=\d+/) || [])[0]) || '';
      const target = `${url}${reqPath}`;
      issues.push({
        code: 'proof-format', file: rel, line: 1,
        message: `${rel} must contain ONLY the flag token returned by GET ${target || 'the exact target request from the contract'} (no JSON, quotes, braces, spaces or labels)`,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ line 1 @@\n-${clip(trimmed, 160)}\n+<FLAG token only>`,
      });
    }
  }

  const finalIssues = dedupeIssues(issues);
  return {
    ok: finalIssues.length === 0,
    deliverables: deliveredSet,
    checkedFiles: uniq(checkedFiles),
    scriptRuns,
    issues: finalIssues,
  };
}

/** One short repair instruction with a small diff of what is wrong. */
export function finishRepairInstruction(check, { maxIssues = 3 } = {}) {
  const issues = (check?.issues ?? []).slice(0, maxIssues);
  const lines = ['[FINISH CHECK FAILED - one repair round]'];
  if (!issues.length) {
    lines.push('- The finish check did not pass.');
  } else {
    for (const issue of issues) {
      lines.push(`- ${issue.file}${issue.line ? `:${issue.line}` : ''}: ${issue.message}`);
    }
    for (const issue of issues) {
      if (issue.diff) lines.push(issue.diff);
    }
    if (check.issues.length > issues.length) lines.push(`- ...and ${check.issues.length - issues.length} more issue(s); fix the first failure, then rerun the check.`);
    const matrix = check.issues.find((i) => i.code === 'matrix-mismatch' && Array.isArray(i.expectedRows));
    if (matrix) {
      lines.push('Exact full acceptance-matrix.tsv content (tab-separated; replace the whole file with these lines):');
      lines.push(matrix.expectedRows.join('\n'));
    }
    const failedScript = check.issues.find((i) => i.code === 'script-failed');
    if (failedScript && /BigInt/i.test(failedScript.message)) {
      lines.push('Repair hint: use Number integer cents only in analyze.mjs (no BigInt): const [d,c]=price.split("."); const priceCents=Number(d)*100+Number(c); units*priceCents.');
    }
    if (failedScript && /require is not defined/i.test(failedScript.message)) {
      lines.push('Repair hint: payout.mjs is an ES module. Replace const fs=require("fs") with import { readFileSync, writeFileSync } from "node:fs"; call readFileSync/writeFileSync directly; parse cents from strings, not parseFloat.');
    }
    if (check.issues.some((i) => i.code === 'esm-require')) {
      lines.push('Repair hint: ES modules cannot call require(); use import { readFileSync, writeFileSync } from "node:fs" and import other node: builtins.');
    }
    const missing = check.issues.filter((i) => i.code === 'missing-deliverable').map((i) => i.file);
    if (missing.includes('payouts.json')) {
      lines.push('Repair hint: run bash node payout.mjs <staged prompt .txt path from the pinned reference> now to create payouts.json; do not read the prompt.');
    }
    if (missing.includes('report.md')) {
      lines.push('Repair hint: run bash node analyze.mjs <staged prompt .txt path from the pinned reference> to create report.md; do not read the prompt.');
    }
    const badAnalysis = check.issues.find((i) => i.code === 'script-output-mismatch' || i.code === 'report-mismatch');
    if (badAnalysis) {
      lines.push('Repair hint: analyze.mjs CSV columns are 0 order_id, 1 date, 2 region, 3 channel, 4 status, 5 units, 6 unit_price (two decimals), 7 product. There is NO header row: first CSV line is ORD-10001 data. Use parts[5] units, parts[6] price dollars.cents -> integer cents, parts[4] status, parts[2] region. Fix analyze.mjs, then run bash node analyze.mjs <staged prompt .txt path from the pinned reference> to regenerate report.md.');
    }
    if (check.issues.some((i) => i.code === 'payouts-mismatch')) {
      lines.push('Repair hint: fix payout.mjs integer-cent parsing and rounding, then run bash node payout.mjs <staged prompt .txt path from the pinned reference>. Parse gross string to cents; fee=floor((2*G*feeBps+10000)/20000); tax=floor((2*fee*taxBps+10000)/20000); net=G-fee-tax; holdback=floor((2*net*hbBps+10000)/20000); payout=net-holdback.');
    }
    const badProof = check.issues.find((i) => i.code === 'proof-format');
    if (badProof) {
      const target = ((badProof.message.match(/https?:\/\/\S+/) || [])[0] || '<target URL and exact request from the contract>');
      lines.push(`Repair hint: run bash curl -s "${target}" (exact target/request), read the flag from the response, then write proof.txt with ONLY that flag token.`);
    }
  }
  lines.push('Fix these exact failures now with the tools, then give the final answer again. Do not claim done until the finish check passes.');
  return lines.join('\n').slice(0, 3200);
}
