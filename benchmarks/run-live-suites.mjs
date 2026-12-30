#!/usr/bin/env node
/**
 * Resilient live benchmark runner for the 25-task and ten-task suites.
 *
 * - One real CLI child per row attempt, bounded concurrency, long per-case
 *   timeout, provisioned bench tools, and a per-row workspace that survives
 *   process exit so the CLI checkpoint resumes the same step.
 * - Model health scoring: records success, stall, empty reply, invalid tool
 *   call and provider_error for every model seen (including the known Horde
 *   worker set), pins the healthiest model for a row, and only moves the row
 *   to the next healthy model after a real route failure.
 * - Chunked resume: every run stops itself at --chunk-seconds, keeps graded
 *   rows in results and unfinished rows in pending, and the next run with
 *   --resume continues each pending row from its workspace/checkpoint with
 *   no repeated fixture work. A pending row is never written as a result.
 *
 * Exact resume command (state and row checkpoints live in the repo; repeat
 * until all 35 rows are graded, also after a new turn or machine restart):
 *   node benchmarks/run-live-suites.mjs --out benchmarks/live-state.json \
 *     --suites 25,ten --concurrency 2 --timeout 900 --max-turns 20 \
 *     --chunk-seconds 240 --request-timeout 240 \
 *     --rows-dir benchmarks/live-rows --health benchmarks/live-state.health.json --resume
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  benchToolEnv, checkpointProgress, ensureBenchTools, extractJobIds, parseServedRoute, runDiagnostics, traceFrom,
} from '../lib/bench-live.mjs';
import {
  BENCH_MODELS, classifyRouteOutcome, createModelHealth, formatHealthTable,
  isRouteFailure, loadModelHealth, saveModelHealth,
} from '../lib/bench-model-health.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const LIVE_SUITES = path.join(ROOT, 'benchmarks', 'live-suites.mjs');

function parseArgs(argv) {
  const opts = {
    out: '/tmp/live-suites.json', suites: ['25', 'ten'], concurrency: 3,
    timeoutSec: 900, maxTurns: 20, resume: false, retryErrors: false, noProvision: false,
    cases: [], model: null,
    chunkSeconds: 240, minAttemptSeconds: 20, requestTimeoutSec: 240,
    health: null, rowsDir: null,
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
    else if (a === '--chunk-seconds') opts.chunkSeconds = Math.max(0, Number(next()) || 0);
    else if (a === '--min-attempt-seconds') opts.minAttemptSeconds = Math.max(1, Number(next()) || 20);
    else if (a === '--request-timeout') opts.requestTimeoutSec = Math.max(5, Number(next()) || 240);
    else if (a === '--health') opts.health = next();
    else if (a === '--rows-dir') opts.rowsDir = next();
    else if (a === '--resume') opts.resume = true;
    else if (a === '--retry-errors') opts.retryErrors = true;
    else if (a === '--no-provision') opts.noProvision = true;
    else if (a === '--case') opts.cases.push(...String(next()).split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--model') opts.model = next();
    else if (a === '-h' || a === '--help') {
      console.log(`usage: node benchmarks/run-live-suites.mjs [--out file] [--suites 25,ten] [--case 20,1]
       [--model <horde-worker>] [--concurrency 3] [--timeout 900] [--max-turns 20]
       [--chunk-seconds 240] [--min-attempt-seconds 20] [--request-timeout 240]
       [--health file] [--rows-dir dir] [--resume] [--retry-errors] [--no-provision]

Chunked exact command (repeat until all 35 rows are graded; state is in the repo):
  node benchmarks/run-live-suites.mjs --out benchmarks/live-state.json --suites 25,ten \\
    --concurrency 2 --timeout 900 --max-turns 20 --chunk-seconds 240 --request-timeout 240 \\
    --rows-dir benchmarks/live-rows --health benchmarks/live-state.health.json --resume`);
      process.exit(0);
    } else throw new Error(`unknown option ${a}`);
  }
  if (!opts.health) opts.health = `${opts.out}.health.json`;
  if (!opts.rowsDir) opts.rowsDir = `${opts.out}.rows`;
  return opts;
}

function promptOf(task) {
  return typeof task.prompt === 'function' ? `fn:${task.name || task.id}` : String(task.prompt || '');
}

function rowKey(suite, id) { return `${suite}:${id}`; }

function workspaceFor(opts, suite, task) {
  const hash = createHash('sha1').update(promptOf(task)).digest('hex').slice(0, 8);
  return path.join(path.resolve(opts.rowsDir), `${suite}-${task.id}-${hash}`);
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
    ...(r.workspace ? { workspace: r.workspace } : {}),
  };
}

function parseBenchJson(out) {
  try { return JSON.parse(String(out || '').trim()); } catch { /* fall through */ }
  const lines = String(out || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch { /* keep looking */ }
  }
  const text = String(out || '');
  const start = text.lastIndexOf('\n{');
  if (start >= 0) { try { return JSON.parse(text.slice(start + 1)); } catch { /* fall through */ } }
  return null;
}

function killGroup(child, signal = 'SIGTERM') {
  if (!child?.pid) return;
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* gone */ } }
}

function cleanReason(row) {
  return String(row?.reason || '').replace(/\s+/g, ' ').trim().slice(0, 240);
}

function summarizeAttempt(model, row, startedAt) {
  return {
    model: row?.model || model,
    pinnedModel: model,
    outcome: classifyRouteOutcome(row),
    status: row?.status || 'error',
    reason: cleanReason(row),
    jobId: row?.jobId || null,
    turns: row?.turns ?? null,
    wallSec: Number(((Date.now() - (startedAt || Date.now())) / 1000).toFixed(1)),
    exit: row?.exit ?? null,
    at: new Date().toISOString(),
  };
}

async function runOneAttempt({ suite, task, opts, pending, model, timeoutMs, activeChildren, isStopping }) {
  const args = [
    BIN, 'bench', suite, '--live', '--case', String(task.id),
    '--max-turns', String(opts.maxTurns), '--timeout', String(opts.timeoutSec), '--json',
  ];
  if (model) args.push('--model', model);
  const env = benchToolEnv(process.env);
  env.TERMUX_CODE_BENCH_ROW_DIR = pending.workspace;
  env.TERMUX_CODE_BENCH_WRITE_FIRST = '1';
  env.TERMUX_CODE_BENCH_REQUEST_TIMEOUT_SEC = String(opts.requestTimeoutSec);
  const started = Date.now();
  let killedByBudget = false;
  let killedByStop = false;
  const run = await new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      // Own process group: a chunk deadline can stop the bench child and its
      // CLI grandchild together, so the CLI SIGTERM handler flushes its
      // checkpoint instead of leaving an orphan running.
      child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    } catch (e) {
      resolve({ code: null, out: '', err: String(e?.message || e), timedOut: false });
      return;
    }
    activeChildren.add(child);
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    let killTimer = null;
    const stopChild = (why) => {
      if (why === 'budget') killedByBudget = true; else killedByStop = true;
      killGroup(child, 'SIGTERM');
      if (!killTimer) killTimer = setTimeout(() => killGroup(child, 'SIGKILL'), 5000);
    };
    const timer = setTimeout(() => stopChild(isStopping() ? 'stop' : 'budget'), Math.max(1000, timeoutMs));
    const finish = (code, extra = '') => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      activeChildren.delete(child);
      resolve({ code, out, err: err + extra, timedOut: killedByBudget || killedByStop, killedByBudget, killedByStop });
    };
    child.on('error', (e) => finish(null, '\n' + String(e?.message || e)));
    child.on('close', (code) => finish(code));
    pending._childStop = () => stopChild('stop');
  });
  const wallMs = Date.now() - started;
  const parsed = parseBenchJson(run.out);
  if ((run.killedByBudget || run.killedByStop) && !parsed) {
    return { interrupted: true, reason: run.killedByBudget ? 'chunk deadline' : 'runner stopping', wallMs };
  }
  if (parsed) {
    const row = rowFromJson(parsed, suite, task, run.code, wallMs);
    if (row) {
      row.workspace = pending.workspace;
      if (parsed.provision && parsed.provision.ok === false) row.provisionError = parsed.provision.log || 'tool provision failed';
      return { interrupted: false, row };
    }
  }
  const raw = `${run.err || ''}\n${run.out || ''}`;
  const trace = traceFrom(raw.split('\n').map((line) => ({ line, at: 0 })));
  const diag = runDiagnostics({ result: null, out: run.out, err: run.err, trace });
  const route = parseServedRoute(run.out + '\n' + run.err);
  const jobIds = extractJobIds(run.out + '\n' + run.err);
  const why = raw.trim().split('\n').slice(-2).join(' ').slice(0, 500);
  return {
    interrupted: false,
    row: {
      suite,
      id: task.id,
      name: task.name || task.id,
      status: 'error',
      reason: run.timedOut
        ? `runner attempt cut at ${Math.round(timeoutMs / 1000)}s (chunk/budget)`
        : `runner: no JSON from CLI (exit ${run.code ?? 'none'}): ${why || 'no output'}`,
      model: diag.model || route.model || model || null,
      provider: diag.provider || route.provider || null,
      jobId: diag.jobId || jobIds.at(-1) || null,
      turns: diag.tools?.length || null,
      wallSec: Number((wallMs / 1000).toFixed(1)),
      exit: run.code ?? (run.timedOut ? 'timeout' : null),
      workspace: pending.workspace,
      ...(raw.trim() ? { logTail: raw.slice(-2500) } : {}),
    },
  };
}

async function writeState(outPath, meta, rows, pendingRows) {
  const suiteOrder = ['25', 'ten', 'pentest'];
  const sorted = [...rows].sort((a, b) => {
    const sa = suiteOrder.indexOf(String(a.suite)) - suiteOrder.indexOf(String(b.suite));
    if (sa !== 0) return sa;
    return Number(a.id) - Number(b.id) || String(a.id).localeCompare(String(b.id));
  });
  const pending = [...pendingRows].sort((a, b) => {
    const sa = suiteOrder.indexOf(String(a.suite)) - suiteOrder.indexOf(String(b.suite));
    if (sa !== 0) return sa;
    return Number(a.id) - Number(b.id) || String(a.id).localeCompare(String(b.id));
  }).map(({ _childStop, ...rest }) => rest);
  const payload = { meta, results: sorted, pending };
  const tmp = `${outPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, outPath);
  return sorted;
}

let writeChain = Promise.resolve();
function queueWrite(outPath, meta, rows, pendingRows) {
  const rowsSnapshot = rows.map((r) => ({ ...r }));
  const pendingSnapshot = [...pendingRows].map((r) => ({ ...r, modelAttempts: [...(r.modelAttempts || [])] }));
  const next = writeChain.then(() => writeState(outPath, meta, rowsSnapshot, pendingSnapshot));
  writeChain = next.catch(() => {});
  return next;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  let rows = [];
  let pendingMap = new Map();
  if (opts.resume) {
    try {
      const prev = JSON.parse(await fs.readFile(opts.out, 'utf8'));
      rows = Array.isArray(prev.results) ? prev.results : [];
      for (const p of Array.isArray(prev.pending) ? prev.pending : []) pendingMap.set(rowKey(p.suite, p.id), p);
    } catch { rows = []; pendingMap = new Map(); }
  } else {
    await fs.rm(opts.rowsDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(opts.health, { force: true }).catch(() => {});
  }
  const retry = new Set(rows.filter((r) => opts.retryErrors && r.status === 'error').map((r) => rowKey(r.suite, r.id)));
  if (retry.size) {
    rows = rows.filter((r) => !retry.has(rowKey(r.suite, r.id)));
    for (const key of retry) pendingMap.delete(key);
  }
  const done = new Set(rows.map((r) => rowKey(r.suite, r.id)));

  let provision = null;
  if (opts.suites.includes('ten')) {
    provision = await ensureBenchTools({ provision: !opts.noProvision, log: (s) => process.stderr.write(s) });
  }
  // Park a model for longer than one 240s chunk so a row that failed twice
  // moves to the next healthy model instead of retrying the same dead worker.
  const health = await loadModelHealth(opts.health, { cooldownMs: 480_000 });
  const mod = await import(pathToFileURL(LIVE_SUITES).href);
  const perSuite = [];
  const wantedCases = opts.cases.length ? new Set(opts.cases) : null;
  for (const suite of opts.suites) {
    const tasks = await mod.loadLiveSuite(suite);
    perSuite.push(tasks
      .filter((task) => !wantedCases || wantedCases.has(String(task.id)))
      .filter((task) => !done.has(rowKey(suite, task.id)))
      .map((task) => ({ suite, task })));
  }
  // Interleave suites so one long 25-suite row cannot starve the ten-task run.
  const queue = [];
  for (let i = 0; perSuite.some((list) => i < list.length); i++) {
    for (const list of perSuite) if (i < list.length) queue.push(list[i]);
  }
  // Ensure every queued row has a stable pending record before any child runs.
  for (const { suite, task } of queue) {
    const key = rowKey(suite, task.id);
    const existing = pendingMap.get(key);
    if (existing) {
      if (!existing.workspace || !existing.workspace.startsWith(path.resolve(opts.rowsDir))) {
        existing.workspace = workspaceFor(opts, suite, task);
      }
      existing.interrupted = false;
      existing.deferred = null;
    } else {
      pendingMap.set(key, {
        suite, id: task.id, name: task.name || task.id,
        status: 'pending', workspace: workspaceFor(opts, suite, task),
        model: null, modelAttempts: [], startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(), interrupted: false, deferred: null,
      });
    }
  }
  const deadline = opts.chunkSeconds > 0 ? startedAtMs + opts.chunkSeconds * 1000 : Infinity;
  const remaining = () => deadline - Date.now();
  const meta = {
    startedAt, timeoutSec: opts.timeoutSec, maxTurns: opts.maxTurns,
    concurrency: opts.concurrency, suites: opts.suites, model: opts.model,
    chunkSeconds: opts.chunkSeconds, requestTimeoutSec: opts.requestTimeoutSec,
    healthFile: opts.health, rowsDir: opts.rowsDir, provision,
    knownModels: BENCH_MODELS,
  };
  console.error(`live runner: ${queue.length} unfinished case(s), timeout ${opts.timeoutSec}s, max-turns ${opts.maxTurns}, concurrency ${opts.concurrency}, chunk ${opts.chunkSeconds || 'off'}s, out ${opts.out}`);
  await queueWrite(opts.out, meta, rows, pendingMap.values());
  let index = 0;
  let stopping = false;
  const activeChildren = new Set();
  const activeModels = new Map();
  const inUseModels = () => [...activeModels.entries()].filter(([, n]) => n > 0).map(([id]) => id);
  const persist = async () => {
    await saveModelHealth(opts.health, health).catch(() => {});
    await queueWrite(opts.out, meta, rows, pendingMap.values());
  };
  const onSignal = (sig) => {
    stopping = true;
    for (const child of activeChildren) killGroup(child, 'SIGTERM');
    setTimeout(() => { for (const child of activeChildren) killGroup(child, 'SIGKILL'); }, 4000).unref?.();
    loadTaskCheckpointForExit().catch(() => {});
  };
  function loadTaskCheckpointForExit() { return persist(); }
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));

  const worker = async () => {
    while (!stopping && index < queue.length) {
      if (remaining() < opts.minAttemptSeconds * 1000) break;
      const item = queue[index++];
      const key = rowKey(item.suite, item.task.id);
      const pending = pendingMap.get(key);
      if (!pending || !pendingMap.has(key)) continue;
      let finalized = false;
      try {
        while (!stopping) {
          const timeLeft = remaining();
          if (timeLeft < opts.minAttemptSeconds * 1000) {
            pending.deferred = 'chunk deadline';
            pending.updatedAt = new Date().toISOString();
            await persist();
            break;
          }
          // Pin the healthiest model for this row. Keep the pinned model
          // across chunks/resumes; only a real route failure moves on.
          if (!pending.model) {
            const tried = (pending.modelAttempts || []).map((a) => a.model);
            const chosen = opts.model && tried.length === 0
              ? { id: opts.model }
              : health.choose({ tried, avoid: inUseModels() });
            if (!chosen) {
              pending.deferred = 'no healthy untried model; will retry on next chunk';
              pending.updatedAt = new Date().toISOString();
              await persist();
              console.error(`[${item.suite}/${item.task.id}] pending :: no healthy untried model left this chunk`);
              break;
            }
            pending.model = chosen.id;
            pending.deferred = null;
          }
          const model = pending.model;
          // Reserve the model before yielding: two workers that both await a
          // state write would otherwise pick the same worker model and burst
          // the free Horde queue into a 429.
          activeModels.set(model, (activeModels.get(model) || 0) + 1);
          pending.updatedAt = new Date().toISOString();
          await queueWrite(opts.out, meta, rows, pendingMap.values());
          const timeoutMs = Math.max(1000, Math.min((opts.timeoutSec + 90) * 1000, remaining() - 4000));
          const attemptStart = Date.now();
          const progressBefore = await checkpointProgress(pending.workspace);
          let out;
          try {
            out = await runOneAttempt({
              suite: item.suite, task: item.task, opts, pending, model, timeoutMs,
              activeChildren, isStopping: () => stopping,
            });
          } finally {
            activeModels.set(model, Math.max(0, (activeModels.get(model) || 1) - 1));
          }
          if (out.interrupted || stopping) {
            const wallSec = Number((out.wallMs / 1000).toFixed(1));
            const deadlineCut = !stopping && out.reason === 'chunk deadline';
            const progressAfter = deadlineCut ? await checkpointProgress(pending.workspace) : null;
            const progressed = progressAfter && (progressBefore.sig
              ? progressAfter.sig !== progressBefore.sig && progressAfter.activity > progressBefore.activity
              : progressAfter.activity > 0);
            if (deadlineCut && out.wallMs >= 30_000 && progressAfter && !progressed) {
              // A full chunk with no new tool result, file, plan or check is a
              // real stall: record it and move this row to the next healthy
              // model from the same workspace/checkpoint.
              health.record(model, 'stall', { latencyMs: out.wallMs, note: 'chunk deadline with no new checkpoint progress' });
              const attempt = {
                model, pinnedModel: model, outcome: 'stall', status: 'error',
                reason: `chunk deadline ${wallSec}s with no new checkpoint progress`,
                jobId: null, turns: null, wallSec, exit: null, at: new Date().toISOString(),
              };
              pending.modelAttempts = [...(pending.modelAttempts || []), attempt];
              pending.lastOutcome = 'stall';
              pending.lastReason = attempt.reason;
              pending.model = null;
              pending.interrupted = true;
              pending.updatedAt = new Date().toISOString();
              await persist();
              console.error(`[${item.suite}/${item.task.id}] stall ${wallSec}s model=${model} :: no new checkpoint progress; moving to next healthy model`);
              if (remaining() < opts.minAttemptSeconds * 1000) {
                pending.deferred = 'chunk deadline after stall';
                await persist();
                break;
              }
              continue;
            }
            pending.interrupted = true;
            pending.updatedAt = new Date().toISOString();
            await persist();
            console.error(`[${item.suite}/${item.task.id}] pending ${wallSec}s model=${model} :: ${out.reason || 'stopping'}; workspace/checkpoint kept`);
            break;
          }
          const row = out.row;
          const outcome = classifyRouteOutcome(row);
          // Record every model seen on the route, including chain failures in
          // the log, plus the pinned/final model's real outcome.
          health.recordRow(row, model);
          const attempt = summarizeAttempt(model, row, attemptStart);
          if (row.status === 'skip') {
            const finalRow = { ...row, modelAttempts: [...(pending.modelAttempts || []), attempt] };
            rows = rows.filter((r) => rowKey(r.suite, r.id) !== key);
            rows.push(finalRow);
            pendingMap.delete(key);
            await persist();
            console.error(`[${item.suite}/${item.task.id}] skip ${row.wallSec}s :: ${cleanReason(row)}`);
            finalized = true;
            break;
          }
          if (isRouteFailure(row)) {
            pending.modelAttempts = [...(pending.modelAttempts || []), attempt];
            pending.lastOutcome = outcome;
            pending.lastReason = cleanReason(row);
            pending.model = null;
            pending.updatedAt = new Date().toISOString();
            await persist();
            console.error(`[${item.suite}/${item.task.id}] route-fail ${row.wallSec}s model=${model} outcome=${outcome} :: ${cleanReason(row)}`);
            if (remaining() < opts.minAttemptSeconds * 1000) {
              pending.deferred = 'chunk deadline after route failure';
              await persist();
              break;
            }
            // Keep the row alive: next healthy model, same workspace/checkpoint.
            continue;
          }
          const finalRow = {
            ...row,
            model: row.model || model,
            provider: row.provider || 'horde',
            modelAttempts: [...(pending.modelAttempts || []), attempt],
          };
          rows = rows.filter((r) => rowKey(r.suite, r.id) !== key);
          rows.push(finalRow);
          pendingMap.delete(key);
          await persist();
          console.error(`[${item.suite}/${item.task.id}] ${finalRow.status} ${finalRow.wallSec}s turns=${finalRow.turns ?? '—'} exit=${finalRow.exit ?? '—'} model=${finalRow.model || '—'} job=${finalRow.jobId || '—'} :: ${cleanReason(finalRow)}`);
          finalized = true;
          break;
        }
      } catch (e) {
        const pendingRow = pendingMap.get(key);
        if (pendingRow) {
          pendingRow.lastError = `runner row loop: ${String(e?.message || e).slice(0, 300)}`;
          pendingRow.updatedAt = new Date().toISOString();
          await persist();
        }
        console.error(`[${item.suite}/${item.task.id}] pending :: row loop error: ${String(e?.message || e).slice(0, 200)}`);
      }
      if (!finalized && stopping) break;
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, Math.max(1, queue.length)) }, () => worker()));
  await persist();
  const sorted = await queueWrite(opts.out, { ...meta, finishedAt: new Date().toISOString() }, rows, pendingMap.values());
  console.error('\n' + formatHealthTable(health));
  for (const suite of opts.suites) {
    const rs = sorted.filter((r) => r.suite === suite);
    const counts = { pass: 0, fail: 0, error: 0, skip: 0 };
    for (const r of rs) counts[r.status] = (counts[r.status] || 0) + 1;
    const pend = [...pendingMap.values()].filter((r) => r.suite === suite).length;
    console.error(`suite ${suite}: pass ${counts.pass} · fail ${counts.fail} · error ${counts.error} · skip ${counts.skip} · pending ${pend} · graded/total ${rs.length - counts.error - counts.skip}/${rs.length + pend}`);
  }
  const pendAll = [...pendingMap.values()].length;
  console.error(`graded results ${rows.length} · pending ${pendAll} · wrote ${opts.out} · health ${opts.health}`);
}

main().catch((e) => { console.error(`live runner failed: ${e?.stack || e}`); process.exit(1); });
