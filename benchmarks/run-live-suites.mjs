#!/usr/bin/env node
/**
 * Fair live benchmark runner for the 25-task and ten-task suites.
 *
 * One real CLI child per case, bounded concurrency, long per-case timeout,
 * provisioned bench tools, incremental JSON for safe resume, and a per-case
 * record of model, job id, turns, wall time and exit code. No stub models.
 *
 *   node benchmarks/run-live-suites.mjs --out /tmp/live.json
 *   node benchmarks/run-live-suites.mjs --suites 25,ten --concurrency 3 --resume
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  benchToolEnv, ensureBenchTools, extractJobIds, parseServedRoute, runDiagnostics, traceFrom,
} from '../lib/bench-live.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const LIVE_SUITES = path.join(ROOT, 'benchmarks', 'live-suites.mjs');

function parseArgs(argv) {
  const opts = {
    out: '/tmp/live-suites.json', suites: ['25', 'ten'], concurrency: 3,
    timeoutSec: 900, maxTurns: 20, resume: false, retryErrors: false, noProvision: false, cases: [], model: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--out') opts.out = next();
    else if (a === '--suites') opts.suites = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--concurrency') opts.concurrency = Math.max(1, Number(next()) || 1);
    else if (a === '--timeout') opts.timeoutSec = Math.max(5, Number(next()) || 900);
    else if (a === '--max-turns') opts.maxTurns = Math.max(1, Number(next()) || 20);
    else if (a === '--resume') opts.resume = true;
    else if (a === '--retry-errors') opts.retryErrors = true;
    else if (a === '--no-provision') opts.noProvision = true;
    else if (a === '--case') opts.cases.push(...String(next()).split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--model') opts.model = next();
    else if (a === '-h' || a === '--help') {
      console.log('usage: node benchmarks/run-live-suites.mjs [--out file] [--suites 25,ten] [--case 20,1] [--model <horde-worker>] [--concurrency 3] [--timeout 900] [--max-turns 20] [--resume] [--retry-errors] [--no-provision]');
      process.exit(0);
    } else throw new Error(`unknown option ${a}`);
  }
  return opts;
}

function rowFromJson(parsed, suite, task, spawnExit, wallMs) {
  const r = parsed?.results?.[0];
  if (!r) return null;
  return {
    suite,
    id: r.id ?? task.id,
    name: r.name || task.name || task.id,
    status: r.status || 'error',
    reason: r.reason || '',
    evidence: r.evidence || '',
    model: r.model || null,
    provider: r.provider || null,
    jobId: r.jobId || null,
    turns: r.turns ?? null,
    wallSec: Number((wallMs / 1000).toFixed(1)),
    exit: spawnExit ?? null,
    ...(r.error ? { error: r.error } : {}),
    ...(r.tools ? { tools: r.tools } : {}),
    ...(r.answer ? { answer: String(r.answer).slice(0, 2000) } : {}),
    ...(r.logTail ? { logTail: String(r.logTail).slice(-2500) } : {}),
  };
}

async function runOne({ suite, task, opts }) {
  const outerSec = opts.timeoutSec + 90;
  const args = [
    BIN, 'bench', suite, '--live', '--case', String(task.id),
    '--max-turns', String(opts.maxTurns), '--timeout', String(opts.timeoutSec), '--json',
  ];
  if (opts.model) args.push('--model', opts.model);
  const started = Date.now();
  const run = await new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(process.execPath, args, { cwd: ROOT, env: benchToolEnv(process.env), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: null, out: '', err: String(e?.message || e), timedOut: false });
      return;
    }
    let timedOut = false;
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 3000);
    }, outerSec * 1000);
    const finish = (code, extra = '') => {
      clearTimeout(timer);
      resolve({ code, out, err: err + extra, timedOut });
    };
    child.on('error', (e) => finish(null, '\n' + String(e?.message || e)));
    child.on('close', (code) => finish(code));
  });
  const wallMs = Date.now() - started;
  // `bench --json` prints one pretty-printed JSON object on stdout; progress goes to stderr.
  let parsed = null;
  try { parsed = JSON.parse(String(run.out || '').trim()); } catch { /* fall through */ }
  if (!parsed) {
    const lines = String(run.out || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{'));
    for (let i = lines.length - 1; i >= 0; i--) {
      try { parsed = JSON.parse(lines[i]); break; } catch { /* keep looking */ }
    }
  }
  if (!parsed) {
    const outText = String(run.out || '');
    const start = outText.lastIndexOf('\n{');
    if (start >= 0) { try { parsed = JSON.parse(outText.slice(start + 1)); } catch { /* fall through */ } }
  }
  if (parsed) {
    const row = rowFromJson(parsed, suite, task, run.code, wallMs);
    if (row) {
      if (parsed.provision && parsed.provision.ok === false) row.provisionError = parsed.provision.log || 'tool provision failed';
      return row;
    }
  }
  const raw = `${run.err || ''}\n${run.out || ''}`;
  const trace = traceFrom(raw.split('\n').map((line) => ({ line, at: 0 })));
  const diag = runDiagnostics({ result: null, out: run.out, err: run.err, trace });
  const route = parseServedRoute(run.out + '\n' + run.err);
  const jobIds = extractJobIds(run.out + '\n' + run.err);
  const why = raw.trim().split('\n').slice(-2).join(' ').slice(0, 500);
  return {
    suite,
    id: task.id,
    name: task.name || task.id,
    status: 'error',
    reason: run.timedOut
      ? `runner timed out after ${outerSec}s (case timeout ${opts.timeoutSec}s)`
      : `runner: no JSON from CLI (exit ${run.code ?? 'none'}): ${why || 'no output'}`,
    model: diag.model || route.model || null,
    provider: diag.provider || route.provider || null,
    jobId: diag.jobId || jobIds.at(-1) || null,
    turns: diag.tools?.length || null,
    wallSec: Number((wallMs / 1000).toFixed(1)),
    exit: run.code ?? (run.timedOut ? 'timeout' : null),
    ...(raw.trim() ? { logTail: raw.slice(-2500) } : {}),
  };
}

async function writeState(outPath, meta, rows) {
  const suiteOrder = ['25', 'ten', 'pentest'];
  const sorted = [...rows].sort((a, b) => {
    const sa = suiteOrder.indexOf(String(a.suite)) - suiteOrder.indexOf(String(b.suite));
    if (sa !== 0) return sa;
    return Number(a.id) - Number(b.id) || String(a.id).localeCompare(String(b.id));
  });
  const payload = { meta, results: sorted };
  const tmp = `${outPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, outPath);
  return sorted;
}

let writeChain = Promise.resolve();
function queueWrite(outPath, meta, rows) {
  const snapshot = rows.map((r) => ({ ...r }));
  const next = writeChain.then(() => writeState(outPath, meta, snapshot));
  writeChain = next.catch(() => {});
  return next;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  let rows = [];
  if (opts.resume) {
    try {
      const prev = JSON.parse(await fs.readFile(opts.out, 'utf8'));
      rows = Array.isArray(prev.results) ? prev.results : [];
    } catch { rows = []; }
  }
  const doneKey = (suite, id) => `${suite}:${id}`;
  const done = new Set(rows.filter((r) => !(opts.retryErrors && r.status === 'error')).map((r) => doneKey(r.suite, r.id)));

  let provision = null;
  if (opts.suites.includes('ten')) {
    provision = await ensureBenchTools({ provision: !opts.noProvision, log: (s) => process.stderr.write(s) });
  }
  const mod = await import(pathToFileURL(LIVE_SUITES).href);
  const perSuite = [];
  const wantedCases = opts.cases.length ? new Set(opts.cases) : null;
  for (const suite of opts.suites) {
    const tasks = await mod.loadLiveSuite(suite);
    perSuite.push(tasks
      .filter((task) => !wantedCases || wantedCases.has(String(task.id)))
      .filter((task) => !done.has(doneKey(suite, task.id)))
      .map((task) => ({ suite, task })));
  }
  // Interleave suites so one long 25-suite case cannot starve the ten-task run.
  const queue = [];
  for (let i = 0; perSuite.some((list) => i < list.length); i++) {
    for (const list of perSuite) if (i < list.length) queue.push(list[i]);
  }
  const meta = {
    startedAt, timeoutSec: opts.timeoutSec, maxTurns: opts.maxTurns,
    concurrency: opts.concurrency, suites: opts.suites, model: opts.model, provision,
  };
  console.error(`live runner: ${queue.length} case(s), timeout ${opts.timeoutSec}s, max-turns ${opts.maxTurns}, concurrency ${opts.concurrency}, out ${opts.out}`);
  await queueWrite(opts.out, meta, rows);
  let index = 0;
  const worker = async () => {
    while (index < queue.length) {
      const item = queue[index++];
      const label = `${item.suite}/${item.task.id}`;
      const started = Date.now();
      let row;
      try {
        row = await runOne({ ...item, opts });
      } catch (e) {
        row = {
          suite: item.suite, id: item.task.id, name: item.task.name || item.task.id,
          status: 'error', reason: `runner crashed: ${String(e?.message || e).slice(0, 400)}`,
          model: null, provider: null, jobId: null, turns: null,
          wallSec: Number(((Date.now() - started) / 1000).toFixed(1)), exit: null,
        };
      }
      rows = rows.filter((r) => !(r.suite === row.suite && String(r.id) === String(row.id)));
      rows.push(row);
      await queueWrite(opts.out, meta, rows);
      console.error(`[${label}] ${row.status} ${row.wallSec}s turns=${row.turns ?? '—'} exit=${row.exit ?? '—'} model=${row.model || '—'} job=${row.jobId || '—'} :: ${String(row.reason || '').slice(0, 210)}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, Math.max(1, queue.length)) }, () => worker()));
  const sorted = await queueWrite(opts.out, { ...meta, finishedAt: new Date().toISOString() }, rows);
  for (const suite of opts.suites) {
    const rs = sorted.filter((r) => r.suite === suite);
    const counts = { pass: 0, fail: 0, error: 0, skip: 0 };
    for (const r of rs) counts[r.status] = (counts[r.status] || 0) + 1;
    console.error(`suite ${suite}: pass ${counts.pass} · fail ${counts.fail} · error ${counts.error} · skip ${counts.skip} · total ${rs.length}`);
  }
  console.error(`wrote ${opts.out}`);
}

main().catch((e) => { console.error(`live runner failed: ${e?.stack || e}`); process.exit(1); });
