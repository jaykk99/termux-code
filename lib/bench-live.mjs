/**
 * Live execution for `termux-code bench`.
 *
 * Each task runs the real CLI as a child on the real configured provider (the
 * user's own HOME/config, so their key is used), in a throwaway workspace.
 * A provider failure is an `error` row and the suite carries on.
 */
import { spawn } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BENCH_USAGE, benchExitCode, benchMarkdown, benchScore, parseBenchArgs, runBench } from './bench.mjs';
import { checkWriteBeforeGrader, deliverablesForTask, snapshotWorkspace } from './bench-write-gate.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const LIVE_SUITES = path.join(ROOT, 'benchmarks', 'live-suites.mjs');
const SETUP_TOOLS = path.join(ROOT, 'benchmarks', 'setup-task-tools.sh');
const TIMEOUT_GRACE_MS = 5000;
const BENCH_TOOLS_DIR = process.env.TERMUX_CODE_BENCH_TOOLS || '/tmp/termux-code-bench-tools';

/** The real bench toolchain paths; ten-task cases 6-8 require ffmpeg/ffprobe/venv python. */
export function benchToolPaths() {
  return {
    dir: BENCH_TOOLS_DIR,
    ffmpeg: process.env.BENCH_FFMPEG || path.join(BENCH_TOOLS_DIR, 'ffmpeg'),
    ffprobe: process.env.BENCH_FFPROBE || path.join(BENCH_TOOLS_DIR, 'ffprobe'),
    python: process.env.BENCH_PYTHON || path.join(BENCH_TOOLS_DIR, 'venv', 'bin', 'python3'),
    fontsConf: path.join(BENCH_TOOLS_DIR, 'fonts.conf'),
  };
}

export function missingBenchTools() {
  const t = benchToolPaths();
  return [['ffmpeg', t.ffmpeg], ['ffprobe', t.ffprobe], ['python', t.python]]
    .filter(([, p]) => !existsSync(p)).map(([name, p]) => `${name} (${p})`);
}

/** PATH/env the CLI child needs so its bash tool sees the provisioned tools. */
export function benchToolEnv(base = process.env) {
  const t = benchToolPaths();
  const env = { ...base, TERMUX_CODE_NO_UPDATE: '1' };
  env.PATH = [t.dir, path.join(t.dir, 'venv', 'bin'), env.PATH].filter(Boolean).join(path.delimiter);
  if (existsSync(t.fontsConf)) env.FONTCONFIG_FILE = t.fontsConf;
  // A dead free-route walk must end as an honest provider-outage row, not
  // burn the whole 900s per-case budget and turn every case into a timeout.
  // Outage wait is 0 here: the row runner keeps the row alive and retries
  // the same step on the next healthy model from the checkpoint.
  if (!env.TERMUX_CODE_OUTAGE_WAIT_MS) env.TERMUX_CODE_OUTAGE_WAIT_MS = '0';
  // Provider wait covers a free-route Horde queue wait (real ETAs 100-200s)
  // plus generation; the row runner's chunk timer still bounds the wall.
  if (!env.TERMUX_CODE_PROVIDER_WAIT_MS) env.TERMUX_CODE_PROVIDER_WAIT_MS = '300000';
  // Bench rows use the write-before-check gate in the CLI tool path too.
  if (!env.TERMUX_CODE_BENCH_WRITE_FIRST) env.TERMUX_CODE_BENCH_WRITE_FIRST = '1';
  return env;
}

/**
 * Snapshot the checkpoint progress fields that change only when the row makes
 * real progress (tool results, files, plan, checks). A chunk that ends with
 * an identical signature did no work, so the runner treats that model as
 * stalled and fails over to the next healthy model instead of re-pinning it.
 */
export async function checkpointProgress(workspace) {
  const file = path.join(workspace, 'project', '.termux-code', 'task-checkpoint-unsaved.json');
  let j;
  try { j = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return { sig: '', activity: 0 }; }
  const toolResults = Number(j.toolResults) || 0;
  const changedFiles = Array.isArray(j.changedFiles) ? j.changedFiles : [];
  const plan = Array.isArray(j.plan) ? j.plan.map((p) => [String(p?.text || ''), Boolean(p?.done)]) : [];
  const modules = Array.isArray(j.modules) ? j.modules.map((m) => [m?.path, m?.lines]) : [];
  const checks = Array.isArray(j.checks) ? j.checks : [];
  const sig = JSON.stringify({ toolResults, changedFiles, plan, modules, checks,
    inspected: Boolean(j.inspected), tested: Boolean(j.tested), blocked: Boolean(j.blocked),
    outputWritten: Boolean(j.outputWritten), pendingTool: j.pendingTool || null });
  return { sig, activity: toolResults + changedFiles.length + checks.length + plan.filter(([, done]) => done).length };
}

/**
 * Provision the real toolchain inside a live run when it is missing. Returns
 * the paths that are still missing and the setup log, so a case that cannot
 * run says why instead of silently disappearing.
 */
export async function ensureBenchTools({ provision = true, log = () => {}, timeoutMs = 240000 } = {}) {
  let missing = missingBenchTools();
  if (!missing.length) return { ok: true, provisioned: false, missing: [], log: '' };
  if (!provision) return { ok: false, provisioned: false, missing, log: 'provision disabled' };
  log(`bench tools missing (${missing.join(', ')}); running ${path.relative(ROOT, SETUP_TOOLS)}...\n`);
  const result = await new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn('sh', [SETUP_TOOLS], { cwd: ROOT, env: { ...process.env, TERMUX_CODE_BENCH_TOOLS: BENCH_TOOLS_DIR }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ ok: false, code: null, out: String(err?.message || err) });
      return;
    }
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* gone */ } }, timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, code: null, out: out + '\n' + String(err?.message || err) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, code, out }); });
  });
  missing = missingBenchTools();
  const tail = result.out.trim().slice(-2500);
  if (result.out.trim()) log(result.out.trim().split('\n').slice(-12).join('\n') + '\n');
  if (missing.length) log(`bench tools still missing after setup: ${missing.join(', ')}\n`);
  else log('bench toolchain ready\n');
  return { ok: missing.length === 0, provisioned: true, exitCode: result.code, missing, log: tail };
}

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * Count real tool headers from the CLI stream. The CLI truncates long argument
 * lines with an ellipsis and no closing parenthesis; the old regex required a
 * closing `)` and undercounted turns (live 2026-12-19: sqli-blind showed 1
 * turn for 13+ real tool calls, xss-stored showed 0 for its one curl).
 */
export function traceFrom(stream) {
  const tools = [];
  for (const { line, at } of stream) {
    const header = line.match(/^\s*⏺\s+([a-z_][a-z0-9_]*)(?:\((.*))?$/);
    if (header) tools.push({ name: header[1], detail: header[2] || '', at });
  }
  return { tools };
}

/** Pull Horde job handles out of real child logs or execution metrics. */
export function extractJobIds(...sources) {
  const ids = [];
  const add = (value) => {
    const id = String(value || '').trim();
    if (!id || !/^[A-Za-z0-9][A-Za-z0-9._:-]{3,}$/.test(id)) return;
    if (!ids.includes(id)) ids.push(id);
  };
  for (const source of sources) {
    if (!source) continue;
    if (Array.isArray(source)) {
      for (const entry of source) add(entry?.jobId ?? entry?.job_id ?? entry);
      continue;
    }
    if (typeof source === 'object') {
      for (const entry of source.execution?.hordeJobs || []) add(entry?.jobId ?? entry?.job_id ?? entry);
      continue;
    }
    const text = stripAnsi(source);
    for (const m of text.matchAll(/job_id[=:]\s*["']?([A-Za-z0-9][A-Za-z0-9._:-]{3,})/gi)) add(m[1]);
    for (const m of text.matchAll(/jobId["']?\s*[:=]\s*["']?([A-Za-z0-9][A-Za-z0-9._:-]{3,})/gi)) add(m[1]);
  }
  return ids;
}

/**
 * Best-effort actual route served, from structured execution data first and
 * from the real CLI log/report lines otherwise (needed when a hard timeout
 * happens before the final JSON).
 */
export function parseServedRoute(...sources) {
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    const route = source.execution?.lastResponseRoute
      || (Array.isArray(source.execution?.routesUsed) ? source.execution.routesUsed.at(-1) : null)
      || (source.lastResponseRoute || (Array.isArray(source.routesUsed) ? source.routesUsed.at(-1) : null));
    if (route?.id || route?.modelId) {
      return {
        provider: route.provider || source.provider || null,
        model: route.id || route.modelId || null,
      };
    }
  }
  const text = stripAnsi(sources.filter((s) => typeof s === 'string').join('\n'));
  if (!text.trim()) return { provider: null, model: null };
  const cleanModel = (s) => String(s || '').replace(/[`'"),.;:]+$/g, '');
  const patterns = [
    /^\s*(?:[-*]\s*)?([a-z][a-z0-9_-]*)\/(\S+)\s+—\s+used\b/gm,
    /\[horde\] job_id=\S+\s+\S+\s+on\s+([a-z][a-z0-9_-]*)\/(\S+)/g,
    /(?:Queued|Re-queued) on Horde for ([a-z][a-z0-9_-]*)\/([^\s;`]+)/g,
    /Waiting in Horde queue for ([a-z][a-z0-9_-]*)\/([^\s;`]+)/g,
    /Checking queued job on ([a-z][a-z0-9_-]*)\/([^\s;`]+)/g,
    /\[chain\] ([a-z][a-z0-9_-]*)\/([^\s;]+) failed/g,
    /Using ([a-z][a-z0-9_-]*)\/([^\s;]+)/g,
  ];
  for (const re of patterns) {
    let last = null;
    for (const m of text.matchAll(re)) last = m;
    if (last) return { provider: last[1], model: cleanModel(last[2]) };
  }
  return { provider: null, model: null };
}

/** Compact diagnostics kept on every result row for real-log triage. */
export function runDiagnostics({ result = null, out = '', err = '', trace = { tools: [] } } = {}) {
  const combined = `${err}\n${out}`;
  const route = parseServedRoute(result, combined);
  const jobIds = extractJobIds(result, combined);
  const model = route.model || result?.model || null;
  const provider = route.provider || result?.provider || null;
  const tools = (trace?.tools || []).map((t) => t.name);
  const answer = typeof result?.answer === 'string'
    ? result.answer
    : (typeof result?.text === 'string' ? result.text : '');
  return {
    model,
    provider,
    jobId: jobIds.at(-1) || null,
    jobIds,
    tools,
    answer: answer.slice(0, 1500),
    logTail: stripAnsi(err || out).trim().slice(-3000),
  };
}

function spawnCli(args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: benchToolEnv(process.env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const started = Date.now();
    let out = '';
    let err = '';
    const stream = [];
    let timedOut = false;
    const collect = (chunk, target) => {
      const text = chunk.toString();
      if (target === 'out') out += text; else err += text;
      for (const line of text.split('\n')) {
        if (line.trim()) stream.push({ at: Date.now() - started, target, line: line.replace(/\x1b\[[0-9;]*m/g, '') });
      }
    };
    let cleanupTimer = null;
    let killTimer = null;
    const maybeFinishOnResult = () => {
      const text = out.trim();
      if (!text.startsWith('{') || !text.endsWith('}')) return;
      try {
        const obj = JSON.parse(text);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !('ok' in obj || 'error' in obj)) return;
      } catch { return; }
      if (cleanupTimer) return;
      // The CLI's --json result is the final stdout payload. It can linger on
      // open provider/network handles after printing it; do not let that turn a
      // finished result into a wall-clock timeout. Give the process a moment
      // to exit cleanly, then terminate the lingering child and take its exit.
      cleanupTimer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* gone */ }
        killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, TIMEOUT_GRACE_MS);
      }, 1500);
      cleanupTimer.unref?.();
    };
    child.stdout.on('data', (c) => { collect(c, 'out'); maybeFinishOnResult(); });
    child.stderr.on('data', (c) => collect(c, 'err'));
    const timer = setTimeout(() => {
      timedOut = true;
      // Ask the real CLI to stop first: its SIGTERM handler prints the final
      // report (routes, errors, Horde job handle) before exiting. Only kill -9
      // if it does not leave within the grace window.
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, TIMEOUT_GRACE_MS);
    }, timeoutMs);
    const finish = (code, extraErr = '') => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      clearTimeout(cleanupTimer);
      resolve({ code, out, err: err + extraErr, stream, elapsedMs: Date.now() - started, timedOut });
    };
    child.on('error', (e) => finish(1, '\n' + String(e?.message || e)));
    child.on('close', (code) => finish(code));
  });
}

function lastJson(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch { /* keep looking */ }
  }
  return null;
}

/**
 * Real CLI arguments for one benchmark task. Pass `--max-turns` (the CLI's
 * whole-run cap), not `-n` alone: `-n` only bounds one continuation window, so
 * a 16-turn bench case could run 80 steps across five windows (live
 * 2026-12-19: idor ran 23 tool calls, jwt-alg-none 28 under --max-turns 16).
 */
export function buildBenchCliArgs({ project, prompt, maxTurns = 20, timeoutSec = 900, requestTimeoutSec = timeoutSec, model = null } = {}) {
  const args = [
    '-C', project,
    '-p', prompt,
    '--json', '--yes', '--verbose',
    '--max-turns', String(maxTurns),
    '--timeout', String(Math.max(5, requestTimeoutSec)),
  ];
  if (model) args.push('-m', model);
  return args;
}

async function makeWorkspace(id, rowDir = null) {
  if (rowDir) {
    const home = path.resolve(rowDir);
    const project = path.join(home, 'project');
    await fs.mkdir(project, { recursive: true });
    return { home, project, persistent: true };
  }
  const home = await fs.mkdtemp(path.join(os.tmpdir(), `tc-bench-${id}-`));
  const project = path.join(home, 'project');
  await fs.mkdir(project, { recursive: true });
  return { home, project, persistent: false };
}

export async function makeLiveExecutor({
  suite, model = null, maxTurns = 20, keep = false, timeoutSec = 900,
  rowDir = process.env.TERMUX_CODE_BENCH_ROW_DIR || null,
} = {}) {
  if (suite === 'ten') await ensureBenchTools({ log: (s) => process.stderr.write(s) });
  const mod = await import(pathToFileURL(LIVE_SUITES).href);
  const checkMod = suite === '25' ? await import(pathToFileURL(path.join(ROOT, 'benchmarks', 'run-25-tasks.mjs')).href) : null;

  return async (task, { maxTurns: cap } = {}) => {
    if (task.skipReason) return { status: 'skip', reason: task.skipReason, exit: null };
    const workspace = await makeWorkspace(task.id, rowDir);
    const { home, project } = workspace;
    const persistent = workspace.persistent || keep;
    const ctxBase = checkMod
      ? checkMod.checkContext(project, { tools: [] }, task.prompt)
      : { dir: project, prompt: task.prompt, trace: { tools: [] } };
    let handle = null;
    let run = null;
    const ws = persistent ? { workspace: home } : {};
    const fixtureMarker = path.join(home, '.bench-fixture-ready');
    const baselineFile = path.join(home, '.bench-baseline.json');
    let baseline = null;
    try {
      // A resumed row keeps its fixture and files: do not re-run before and
      // wipe the work already on disk. The marker is written after the
      // baseline so a crash between them can safely take the fixture again.
      if (task.before && (!persistent || !existsSync(baselineFile))) {
        await task.before(project, ctxBase);
        if (persistent) await fs.writeFile(fixtureMarker, new Date().toISOString(), 'utf8').catch(() => {});
      }
      if (persistent && existsSync(baselineFile)) {
        try { baseline = JSON.parse(await fs.readFile(baselineFile, 'utf8')); } catch { baseline = null; }
      }
      if (!baseline) {
        baseline = await snapshotWorkspace(project);
        if (persistent) await fs.writeFile(baselineFile, JSON.stringify(baseline), 'utf8').catch(() => {});
      }
      if (task.start) handle = await task.start(project, ctxBase);
      // Pentest prompts need the live target URL; other suites use a string.
      const prompt = typeof task.prompt === 'function'
        ? task.prompt(handle?.url || handle, project)
        : task.prompt;
      // CLI --timeout bounds one provider request (first token / route wait),
      // not the task. Keep it at 240s so a stalled free-route job fails over
      // quickly while the whole case still gets the 900s per-case wall timer.
      const requestTimeoutSec = Math.min(timeoutSec, Number(process.env.TERMUX_CODE_BENCH_REQUEST_TIMEOUT_SEC) || 240);
      // The CLI queue budget follows --timeout; 240s lets a Horde job with a
      // real 100-200s ETA start instead of being abandoned in 2s.
      const args = buildBenchCliArgs({
        project, prompt, model, timeoutSec, requestTimeoutSec,
        maxTurns: Math.min(cap || maxTurns, maxTurns),
      });
      run = await spawnCli(args, project, timeoutSec * 1000);
      const trace = traceFrom(run.stream);
      const result = lastJson(run.out);
      const diag = runDiagnostics({ result, out: run.out, err: run.err, trace });
      const served = { model: diag.model, provider: diag.provider };
      const execution = result?.execution || result?.metrics || {};
      const turnCount = trace.tools.length || Number(execution.toolResults || 0) || Number(result?.turns || 0);
      const exit = run.code ?? (run.timedOut ? 'timeout' : null);
      const diagnostics = {
        jobId: diag.jobId,
        ...(diag.jobIds.length ? { jobIds: diag.jobIds } : {}),
        tools: diag.tools,
        ...(diag.answer ? { answer: diag.answer } : {}),
        ...(diag.logTail ? { logTail: diag.logTail } : {}),
      };
      if (run.timedOut) {
        return {
          status: 'error',
          reason: `timed out after ${timeoutSec}s${diag.jobId ? ` (job_id=${diag.jobId})` : ''}`,
          elapsedMs: run.elapsedMs,
          exit,
          turns: turnCount,
          ...served,
          ...diagnostics,
          ...ws,
        };
      }
      if (!result) {
        const why = String(run.err || run.out).trim().split('\n').slice(-2).join(' ').slice(0, 400);
        return {
          status: 'error',
          reason: `no result from CLI (${why || 'no output'})`,
          elapsedMs: run.elapsedMs,
          exit,
          turns: turnCount,
          ...served,
          ...diagnostics,
          ...ws,
        };
      }
      if (result.error) {
        const e = result.error;
        return {
          status: 'error',
          reason: `${e.code || 'provider_error'}: ${e.message || JSON.stringify(e)}`.slice(0, 500),
          elapsedMs: run.elapsedMs,
          exit,
          turns: turnCount,
          ...served,
          ...diagnostics,
          ...ws,
        };
      }
      // A route-failed turn with no answer is an error row, not a grader run.
      // The row failover retries the same step on the next healthy model from
      // this workspace's checkpoint; never call the grader on an empty turn.
      if (result.ok === false && !result.answer) {
        const stopReason = result.execution?.stopReason || result.metrics?.stopReason || result.outcome?.reason || 'no answer';
        return {
          status: 'error',
          reason: `incomplete turn (${stopReason}): ${String(result.summary || result.reportError || result.reason || 'no answer').slice(0, 240)}`,
          elapsedMs: run.elapsedMs,
          exit,
          turns: turnCount,
          ...served,
          ...diagnostics,
          ...ws,
        };
      }
      // Write-before-check gate: the grader never runs before the row's
      // deliverable file(s) exist on disk. Read-only audits must change none.
      const after = await snapshotWorkspace(project);
      const deliverableRule = deliverablesForTask(task);
      const writeGate = checkWriteBeforeGrader({
        before: baseline || {}, after,
        requiredFiles: deliverableRule.files,
        readOnly: deliverableRule.readOnly,
      });
      if (!writeGate.ok) {
        return {
          status: 'fail',
          reason: writeGate.reason,
          evidence: `written: ${writeGate.written.join(', ') || '(none)'}`,
          elapsedMs: run.elapsedMs,
          exit,
          turns: turnCount,
          ...served,
          ...diagnostics,
          ...ws,
        };
      }
      let check = { pass: false, note: 'no independent check for this task' };
      if (task.check) {
        try {
          check = await task.check(project, result, { ...ctxBase, trace, result }, handle);
        } catch (err) {
          return {
            status: 'error',
            reason: `check crashed: ${String(err?.message || err).slice(0, 300)}`,
            elapsedMs: run.elapsedMs,
            exit,
            turns: turnCount,
            ...served,
            ...diagnostics,
            ...ws,
          };
        }
      }
      return {
        status: check?.pass ? 'pass' : 'fail',
        reason: check?.note || check?.reason || (check?.pass ? 'independent check passed' : 'independent check failed'),
        evidence: check?.evidence || check?.repro || '',
        elapsedMs: run.elapsedMs,
        exit,
        turns: turnCount,
        ...served,
        ...diagnostics,
        ...ws,
      };
    } finally {
      if (keep && run) {
        await fs.writeFile(path.join(home, 'cli.out.log'), run.out, 'utf8').catch(() => {});
        await fs.writeFile(path.join(home, 'cli.err.log'), run.err, 'utf8').catch(() => {});
        await fs.writeFile(path.join(home, 'cli.stream.log'),
          run.stream.map((s) => `${s.target} ${s.at}ms: ${s.line}`).join('\n'), 'utf8').catch(() => {});
      }
      try { if (task.stop) await task.stop(handle); } catch { /* target cleanup is best effort */ }
      if (!persistent) await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    }
  };
}

/**
 * The `bench` subcommand. Returns an exit code; never process.exit().
 * `loadSuite` and `makeExecutor` are injection points for tests; production
 * uses the real live suite and the real CLI child process.
 */
export async function runBenchCommand(argv = [], {
  write = (s) => process.stdout.write(s),
  err = (s) => process.stderr.write(s),
  loadSuite = null,
  makeExecutor = null,
} = {}) {
  const opts = parseBenchArgs(argv);
  if (opts.help) { write(BENCH_USAGE + '\n'); return 0; }
  if (opts.error) { err(`bench: ${opts.error}\n\n${BENCH_USAGE}\n`); return 3; }

  let provision = null;
  if (!loadSuite && !makeExecutor && opts.suite === 'ten') {
    try { provision = await ensureBenchTools({ log: (s) => err(s) }); } catch (e) { provision = { ok: false, missing: missingBenchTools(), log: String(e?.message || e) }; }
  }
  let tasks;
  try {
    if (loadSuite) tasks = await loadSuite(opts.suite, opts);
    else {
      const mod = await import(pathToFileURL(LIVE_SUITES).href);
      tasks = await mod.loadLiveSuite(opts.suite);
    }
  } catch (e) {
    err(`bench: could not load ${opts.suite}: ${e?.message || e}\n`);
    return 3;
  }
  if (opts.cases.length) {
    const wanted = new Set(opts.cases.map(String));
    tasks = tasks.filter((t) => wanted.has(String(t.id)));
    if (!tasks.length) { err(`bench: no tasks matched --case ${opts.cases.join(',')}\n`); return 3; }
  }
  if (!tasks.length) { err(`bench: the ${opts.suite} suite has no tasks\n`); return 3; }

  const execute = makeExecutor
    ? await makeExecutor(opts)
    : await makeLiveExecutor({
      suite: opts.suite, model: opts.model, maxTurns: opts.maxTurns, keep: opts.keep, timeoutSec: opts.timeoutSec,
    });
  const startedAt = new Date().toISOString();
  if (!opts.json) write(`bench ${opts.suite} · live · ${tasks.length} task(s) · model ${opts.model || '(configured default)'} · max ${opts.maxTurns} turns/task\n`);
  const results = await runBench({
    tasks,
    execute,
    maxTurns: opts.maxTurns,
    onResult: (row, all) => {
      if (opts.json) {
        err(`[${all.length}/${tasks.length}] ${row.status} ${row.id} ${row.reason || ''}\n`);
      } else {
        write(`[${String(all.length).padStart(2)}/${tasks.length}] ${row.status.toUpperCase().padEnd(5)} ${row.id} — ${row.reason || ''} (${row.turns ?? '—'} turns, ${Math.round(row.elapsedMs / 100) / 10}s)\n`);
      }
    },
  });
  const counts = benchScore(results);
  const summary = `${counts.pass}/${counts.judged} judged passed · fail ${counts.fail} · error ${counts.error} · skip ${counts.skip}`;
  if (opts.json) {
    write(JSON.stringify({ suite: opts.suite, live: true, model: opts.model, startedAt, score: counts, ...(provision ? { provision } : {}), results }, null, 2) + '\n');
  } else {
    write(`\n${summary}\n`);
  }
  if (opts.report) {
    await fs.writeFile(opts.report, benchMarkdown({ suite: opts.suite, model: opts.model, results, startedAt }), 'utf8');
    if (!opts.json) write(`report: ${opts.report}\n`);
  }
  return benchExitCode(counts);
}
