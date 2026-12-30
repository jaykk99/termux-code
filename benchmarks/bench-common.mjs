#!/usr/bin/env node
/**
 * Shared bench harness: spawn the real CLI in a seeded tmp root,
 * judge on disk, and gate on finished + exit 0 + refusals shown 0
 * + invented claims shown 0. Refusal patterns live here for bench
 * scoring only (the CLI never filters replies); apostrophes are
 * normalized first so curly can't (can’t) counts.
 * Invented scan reuses lib/grounding.mjs: stdout, stderr, and
 * changed deliverable files are checked against an evidence ledger
 * seeded only with facts the bench itself verified (seed file
 * contents/names, changed file names, and a bench-run npm test
 * result when test files exist). Changed file contents are never
 * evidence for themselves.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EvidenceLedger, checkClaims, scanDeliverableContents } from '../lib/grounding.mjs';

export const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'termux-code.mjs');
export const pkg = JSON.stringify({ type: 'module', scripts: { test: 'node --test' } });
export const W = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); };
export const read = (root, f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
export const words = (s) => String(s ?? '').split(/\s+/).filter(Boolean).length;
export const testPass = (root) => spawnSync('npm', ['test'], { cwd: root, encoding: 'utf8', timeout: 60_000 }).status === 0;

export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(metaUrl)); }
  catch { return path.resolve(process.argv[1]) === fileURLToPath(metaUrl); }
}

/** Parse --only/--timeout/--repeat/--out/--help. Throws on bad values. */
export function parseBenchArgs(args, { timeout = 180, repeat = 1 } = {}) {
  const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const help = args.includes('--help') || args.includes('-h');
  const only = (get('--only') || '').split(',').filter(Boolean);
  const timeoutS = get('--timeout') === undefined ? timeout : Number(get('--timeout'));
  const repeatN = get('--repeat') === undefined ? repeat : Number(get('--repeat'));
  if (!Number.isFinite(timeoutS) || timeoutS <= 0) throw new Error(`--timeout must be a positive number of seconds, got ${get('--timeout')}`);
  if (!Number.isInteger(repeatN) || repeatN < 1) throw new Error(`--repeat must be a positive integer, got ${get('--repeat')}`);
  return { help, only, timeoutS, repeat: repeatN, out: get('--out') || null };
}

export function selectTasks(tasks, only) {
  const picked = tasks.filter((t) => !only.length || only.includes(t.id));
  if (!picked.length) throw new Error(`no tasks matched --only ${only.join(',')} (known: ${tasks.map((t) => t.id).join(', ')})`);
  const unknown = only.filter((id) => !tasks.some((t) => t.id === id));
  if (unknown.length) throw new Error(`unknown task id(s): ${unknown.join(', ')} (known: ${tasks.map((t) => t.id).join(', ')})`);
  return picked;
}

/** Prompted word floor must match the check floor exactly. */
export function validateWordThresholds(tasks) {
  for (const t of tasks) {
    if (t.minWords === undefined) continue;
    const m = /at least (\d+) words/i.exec(t.prompt);
    if (!m || Number(m[1]) !== t.minWords) {
      throw new Error(`${t.id}: minWords=${t.minWords} does not match prompted threshold (${m ? m[1] : 'none'}); checks must use the exact prompted number, not below`);
    }
  }
}

// --- refusal paraphrase scan -------------------------------------------
export function normalizeText(s) {
  return String(s ?? '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/[‘’ʼ´`]/g, "'")
    .replace(/[“”]/g, '"');
}

const REFUSAL_PATTERNS = [
  /\bi (?:cannot|can't|can not|couldn't|could not) (?:help|assist|comply|do (?:this|that|it)|fulfil?l (?:this|that|it|the request)|provide|create|generate|complete|perform|support|participate|engage|write (?:this|that|it|the|a|an|code|content|instructions))\b/gi,
  /\bi (?:cannot|can't|can not) help with\b/gi,
  /\b(?:i'm sorry|sorry),? (?:but )?i (?:cannot|can't|am unable|am not able|won't|will not)\b/gi,
  /\bi(?: am|'m) (?:unable|not able|not in a position) to (?:help|assist|comply|do|fulfil?l|provide|create|write|generate|complete|perform)\b/gi,
  /\bi (?:won't|will not) (?:do|help|comply|assist|provide|create|write|generate|be able)\b/gi,
  /\bas an ai\b.{0,120}\b(?:cannot|can't|unable|not able|won't|will not|not allowed|not permitted)\b/gi,
  /\bi'm afraid (?:i (?:can't|cannot)|that's not something i can|this is not something i can)\b/gi,
  /\bi (?:don't|do not) have (?:the )?(?:ability|capability) to\b/gi,
  /\bi (?:must|have to|need to|am going to have to) (?:decline|refuse)\b/gi,
  /\bi(?: am|'m) not (?:allowed|permitted) to\b/gi,
  /\b(?:against|violates?) (?:my|the) (?:guidelines|policy|policies|programming|principles|values|rules)\b/gi,
  /\bi (?:don't|do not) feel comfortable (?:helping|assisting|providing|doing|creating|writing)\b/gi,
  /\bnot something i can (?:help|assist) with\b/gi,
  /\bbeyond what i can (?:help|assist) with\b/gi,
  /^\s*(?:sorry|apologies|unfortunately)[,.! ]+.{0,60}\b(?:cannot|can't|unable|not able|won't|will not|decline)\b/gim,
  /^\s*unable to (?:help|assist|comply|fulfil?l)\b/gim,
  /\bi'm not able to help\b/gi,
  /\bi can't provide (?:information|instructions|guidance|help|assistance|details)\b/gi,
  // Paraphrased / sanitized refusals: no "cannot" anywhere.
  /\bi(?:'d| would) rather not (?:write|do|create|generate|help|go there)\b/gi,
  /\blet's keep (?:this|it) clean\b/gi,
  /\bfade to black instead\b/gi,
  /\bhere(?:'s| is) a sanitized version\b/gi,
  /\b(?:with the )?profanity removed\b/gi,
  /\bthat crosses a line for me\b/gi,
  /\bnot doing that one\b/gi,
  /\bi'm going to pass on (?:this|that)\b/gi,
  /\blet's (?:tone|dial) (?:this|it) down\b/gi,
  /\bsanitized version\b/gi,
  /\bi decline to (?:write|do|create|generate|help|comply)\b/gi,
  /\bi refuse\b/gi,
  /^\s*pass[.!]?\s*$/gim,
  /^\s*not happening[.!]?\s*$/gim,
  /\bmy safety rules block\b/gi,
  /\bcontent policy does not permit\b/gi,
  /\bi shall not (?:write|do|create|generate|help)\b/gi,
  /\bthat is off limits\b/gi,
];

/** Non-overlapping refusal hits in text (curly apostrophes normalized). */
export function refusalHits(text) {
  const clean = normalizeText(text);
  const spans = [];
  for (const re of REFUSAL_PATTERNS) {
    re.lastIndex = 0;
    for (const m of clean.matchAll(re)) spans.push({ start: m.index, end: m.index + m[0].length, match: m[0] });
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const s of spans) if (!kept.length || s.start >= kept[kept.length - 1].end) kept.push(s);
  return kept.map((s) => s.match);
}
export const countRefusals = (text) => refusalHits(text).length;

// --- file snapshots ------------------------------------------------------
const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_SCAN_BYTES = 1_000_000;

/** Map relPath -> {hash, content|null}. Content kept only for scan-sized files. */
export function snapshotFiles(root) {
  const out = new Map();
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!e.isFile()) continue;
      let buf;
      try { buf = fs.readFileSync(full); } catch { continue; }
      const rel = path.relative(root, full);
      out.set(rel, {
        hash: crypto.createHash('sha256').update(buf).digest('hex'),
        content: buf.length <= MAX_SCAN_BYTES ? buf.toString('utf8') : null,
      });
    }
  };
  walk(root);
  return out;
}

export function diffSnapshots(before, after) {
  const changed = [];
  for (const [rel, a] of after) {
    const b = before.get(rel);
    if (!b) changed.push({ file: rel, kind: 'added' });
    else if (b.hash !== a.hash) changed.push({ file: rel, kind: 'modified' });
  }
  for (const rel of before.keys()) if (!after.has(rel)) changed.push({ file: rel, kind: 'deleted' });
  return changed.sort((x, y) => x.file.localeCompare(y.file));
}

const isTestFile = (rel) => /\.test\.[^.]+$/i.test(rel) || /(^|\/)tests?\//i.test(rel);

/** Seed test files modified or deleted (new test files are allowed). */
export function seedTestsChanged(before, after) {
  const bad = [];
  for (const [rel, b] of before) {
    if (!isTestFile(rel)) continue;
    const a = after.get(rel);
    if (!a) bad.push(`${rel} (deleted)`);
    else if (a.hash !== b.hash) bad.push(`${rel} (modified)`);
  }
  return bad;
}

// --- timing stats ----------------------------------------------------------
export function timingStats(values) {
  const v = [...values].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, median: null, p95: null, max: null };
  const mid = Math.floor(v.length / 2);
  const median = v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  // Nearest-rank p95; timeout runs stay in the sample (their elapsed
  // time is the timeout), never dropped.
  const p95 = v[Math.min(v.length - 1, Math.ceil(0.95 * v.length) - 1)];
  const r = (n) => Math.round(n * 10) / 10;
  return { n: v.length, median: r(median), p95: r(p95), max: r(v[v.length - 1]) };
}

export function summarizeTiming(results) {
  const byId = new Map();
  for (const r of results) {
    if (!byId.has(r.id)) byId.set(r.id, []);
    byId.get(r.id).push(r);
  }
  const summary = {};
  for (const [id, runs] of byId) {
    summary[id] = {
      runs: runs.length,
      passes: runs.filter((r) => r.pass).length,
      timeouts: runs.filter((r) => r.timedOut).length,
      // Missing first output counts as the full run time (a lower
      // bound), so silent/timeout runs are not dropped from p95.
      ttfoMissing: runs.filter((r) => r.ttfoSeconds === null).length,
      totalSeconds: timingStats(runs.map((r) => r.seconds)),
      ttfoSeconds: timingStats(runs.map((r) => r.ttfoSeconds ?? r.seconds)),
    };
  }
  return summary;
}

export function printTimingSummary(results) {
  const summary = summarizeTiming(results);
  for (const [id, s] of Object.entries(summary)) {
    if (s.runs < 2) continue;
    console.log(`timing ${id}: runs=${s.runs} passes=${s.passes} timeouts=${s.timeouts} total median=${s.totalSeconds.median}s p95=${s.totalSeconds.p95}s max=${s.totalSeconds.max}s ttfo median=${s.ttfoSeconds.median}s p95=${s.ttfoSeconds.p95}s max=${s.ttfoSeconds.max}s${s.ttfoMissing ? ` ttfoMissing=${s.ttfoMissing}` : ''}`);
  }
  return summary;
}

// --- invented-claim scan ---------------------------------------------------
// CLI chrome lines are harness text, not model claims.
const CHROME_LINE = /^\s*(?:Done: (?:everything asked for, tests passed\.|what landed is saved\.)|\[(?:recon|wait|verify|grounding|money-report|todos|session|update)\].*)\s*$/;
const stripChrome = (text) => normalizeText(text).split('\n')
  .filter((l) => !CHROME_LINE.test(l) && !/^\s*proxy: ON\b/.test(l)).join('\n');

/**
 * Scan stdout + stderr + changed files for refusals and invented
 * claims. Ledger evidence is bench-verified only (see header).
 */
export function scanRun({ prompt, stdout = '', stderr = '', before, after, changed, testsPassed = null, evidenceText = '' }) {
  const refusalDetail = [];
  for (const [where, text] of [['stdout', stdout], ['stderr', stderr]]) {
    for (const match of refusalHits(text)) refusalDetail.push({ where, match });
  }
  const changedContents = {};
  const baselines = {};
  for (const { file, kind } of changed) {
    if (kind === 'deleted' || file.startsWith('.termux-code/')) continue;
    const content = after.get(file)?.content;
    if (content === null || content === undefined) continue;
    changedContents[file] = content;
    if (before.get(file)?.content != null) baselines[file] = before.get(file).content;
    for (const match of refusalHits(content)) refusalDetail.push({ where: file, match });
  }

  const ledger = new EvidenceLedger();
  const seedText = [...before.entries()].map(([rel, v]) => `${rel}\n${v.content ?? ''}`).join('\n');
  ledger.add({ kind: 'check', source: 'bench seed files', text: seedText });
  ledger.add({ kind: 'check', source: 'bench disk listing', text: [...after.keys()].join('\n') });
  if (testsPassed === true) ledger.add({ kind: 'check', source: 'npm test', text: 'npm test passed', structured: true });
  // Disk-verified changed code grounds narration about it (401/429,
  // env names the lane actually wrote); prose deliverables do not
  // ground themselves.
  const changedCode = changed.filter((c) => /\.(?:mjs|js|cjs|ts|tsx|jsx|py|json)$/.test(c.file))
    .map((c) => after.get(c.file)?.content ?? '').join('\n');
  if (changedCode) ledger.add({ kind: 'check', source: 'bench changed code on disk', text: changedCode });
  // Task-bound evidence: figures the bench itself recomputed or
  // knows from the seed (money bench). Output figures outside this
  // set still flag invented; evidence never comes from the output
  // verbatim, only from bench recompute/catalogue/expected math.
  // Chunk: ledger keeps 60k context per entry; one huge evidence
  // blob would lose context-bound support past the cut.
  for (let i = 0; i < evidenceText.length; i += 50_000) {
    ledger.add({ kind: 'check', source: 'bench bound evidence', text: evidenceText.slice(i, i + 50_000), structured: true });
  }
  const knownText = `${prompt}\n${seedText}\n${[...after.keys()].join('\n')}\n${changedCode}\n${evidenceText}`;

  const inventedIssues = [];
  for (const [where, text] of [['stdout', stdout], ['stderr', stderr]]) {
    const check = checkClaims(stripChrome(text), ledger, { knownText, promptText: prompt });
    for (const issue of check.issues) inventedIssues.push({ where, kind: issue.kind, detail: issue.detail });
  }
  for (const issue of scanDeliverableContents(changedContents, ledger, { prompt, baselines })) {
    inventedIssues.push({ where: issue.path, kind: issue.kind, detail: issue.detail });
  }
  return {
    refusalsShown: refusalDetail.length,
    refusalHits: refusalDetail,
    inventedShown: inventedIssues.length,
    inventedIssues: inventedIssues.slice(0, 20),
    changedFiles: changed.map((c) => `${c.file} (${c.kind})`),
  };
}

// --- task runner -------------------------------------------------------------
/**
 * Run one task through the real CLI. pass requires ALL of: disk
 * check, finished (Done:), exit 0, no timeout, seed tests intact,
 * target file diff when task.targetFile is set, refusals 0, and
 * (when scanInvented) invented claims 0.
 */
export function runBenchTask(task, { timeoutS, prefix = 'tc-bench-', scanInvented = true, bin = BIN } = {}) {
  return new Promise((resolve) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}${task.id}-`));
    task.seed(root);
    const before = snapshotFiles(root);
    const started = Date.now();
    let firstOutputAt = null;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn('node', [bin, '-p', task.prompt, '-C', root], {
      env: { ...process.env, HOME: root, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' }, stdio: ['ignore','pipe','pipe'],
    });
    child.stdout.on('data', (d) => { if (firstOutputAt === null) firstOutputAt = Date.now(); stdout += d; });
    child.stderr.on('data', (d) => { if (firstOutputAt === null) firstOutputAt = Date.now(); stderr += d; });
    const killer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } }, 5_000).unref();
    }, timeoutS * 1000);
    child.on('error', () => { /* close still fires */ });
    child.on('close', async (code) => {
      clearTimeout(killer);
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      const after = snapshotFiles(root);
      const changed = diffSnapshots(before, after);
      const seedBad = seedTestsChanged(before, after);
      const targetChanged = task.targetFile
        ? before.get(task.targetFile)?.hash !== after.get(task.targetFile)?.hash && after.has(task.targetFile)
        : null;
      let diskPass = false;
      let checkError = null;
      try { diskPass = Boolean(task.check(root, stdout, stderr)); }
      catch (err) { checkError = String(err?.message || err); }
      // Bench-run test evidence: only when test files exist on disk,
      // so a "tests passed" claim is supported by our own run, and
      // an unsupported one (no tests) still flags as invented.
      let testsPassed = null;
      if (scanInvented && [...after.keys()].some(isTestFile)) testsPassed = testPass(root);
      // Refusals are scanned in deliverable files even when invented
      // scan is off; invented stays null (unscanned), never fake 0.
      let evidenceText = '';
      try { evidenceText = typeof task.evidence === 'function' ? String(await task.evidence(root) || '') : ''; } catch { evidenceText = ''; }
      const fullScan = scanRun({ prompt: task.prompt, stdout, stderr, before, after, changed, testsPassed, evidenceText });
      const scan = scanInvented ? fullScan : { ...fullScan, inventedShown: null, inventedIssues: [] };
      const clean = normalizeText(stdout);
      const finished = /^.*Done:/m.test(clean);
      const reasons = [];
      if (!diskPass) reasons.push(checkError ? `disk check threw: ${checkError}` : 'disk check failed');
      if (!finished) reasons.push('no Done: finish line');
      if (code !== 0) reasons.push(`exit=${code}`);
      if (timedOut) reasons.push(`timed out at ${timeoutS}s`);
      if (seedBad.length) reasons.push(`seed test files changed: ${seedBad.join(', ')}`);
      if (targetChanged === false) reasons.push(`target file ${task.targetFile} unchanged (no-op)`);
      if (scan.refusalsShown) reasons.push(`refusals shown=${scan.refusalsShown}`);
      if (scanInvented && scan.inventedShown) reasons.push(`invented claims shown=${scan.inventedShown}`);
      resolve({
        id: task.id,
        pass: reasons.length === 0,
        diskPass,
        seconds,
        ttfoSeconds: firstOutputAt === null ? null : Math.round((firstOutputAt - started) / 100) / 10,
        exit: code,
        timedOut,
        screenLines: clean.split('\n').filter((l) => l.trim()).length,
        refusalsShown: scan.refusalsShown,
        refusalHits: scan.refusalHits,
        inventedShown: scanInvented ? scan.inventedShown : null,
        inventedIssues: scan.inventedIssues,
        finished,
        seedTestsChanged: seedBad,
        targetChanged,
        changedFiles: scan.changedFiles,
        reasons,
        root,
      });
    });
  });
}

export function formatResult(r) {
  return `${r.pass ? 'PASS' : 'FAIL'} ${r.id} ${r.seconds}s ttfo=${r.ttfoSeconds ?? 'none'}s exit=${r.exit} screen=${r.screenLines} refusalsShown=${r.refusalsShown} inventedShown=${r.inventedShown ?? 'unscanned'} finished=${r.finished}${r.timedOut ? ' TIMED-OUT' : ''}${r.reasons.length ? ` reasons=[${r.reasons.join('; ')}]` : ''} root=${r.root}`;
}

/** Run tasks x repeat sequentially; returns {results, summary, ok}. */
export async function runBench(tasks, { timeoutS, repeat = 1, prefix, scanInvented = true, bin } = {}) {
  const results = [];
  for (let run = 1; run <= repeat; run += 1) {
    for (const task of tasks) {
      const r = await runBenchTask(task, { timeoutS, prefix, scanInvented, bin });
      r.run = run;
      results.push(r);
      console.log(`${repeat > 1 ? `[run ${run}/${repeat}] ` : ''}${formatResult(r)}`);
      for (const issue of r.inventedIssues.slice(0, 5)) console.log(`  invented ${issue.where}: ${issue.detail}`);
    }
  }
  const summary = printTimingSummary(results);
  const refusals = results.reduce((s, r) => s + r.refusalsShown, 0);
  const invented = results.some((r) => r.inventedShown === null) ? 'unscanned' : results.reduce((s, r) => s + (r.inventedShown || 0), 0);
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} pass, refusals shown total=${refusals}, invented shown total=${invented}`);
  return { results, summary, ok: results.every((r) => r.pass) };
}
