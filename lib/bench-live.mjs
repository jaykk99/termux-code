/**
 * Live execution for `termux-code bench`.
 *
 * Each task runs the real CLI as a child on the real configured provider (the
 * user's own HOME/config, so their key is used), in a throwaway workspace.
 * A provider failure is an `error` row and the suite carries on.
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BENCH_USAGE, benchExitCode, benchMarkdown, benchScore, parseBenchArgs, runBench } from './bench.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const LIVE_SUITES = path.join(ROOT, 'benchmarks', 'live-suites.mjs');

function traceFrom(stream) {
  const tools = [];
  for (const { line, at } of stream) {
    const header = line.match(/^\s*⏺\s+([a-z_]+)(?:\((.*)\))?$/);
    if (header) tools.push({ name: header[1], detail: header[2] || '', at });
  }
  return { tools };
}

function spawnCli(args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, TERMUX_CODE_NO_UPDATE: '1' },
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
    child.stdout.on('data', (c) => collect(c, 'out'));
    child.stderr.on('data', (c) => collect(c, 'err'));
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 1, out, err: err + '\n' + String(e?.message || e), stream, elapsedMs: Date.now() - started, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err, stream, elapsedMs: Date.now() - started, timedOut });
    });
  });
}

function lastJson(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch { /* keep looking */ }
  }
  return null;
}

async function makeWorkspace(id) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), `tc-bench-${id}-`));
  const project = path.join(home, 'project');
  await fs.mkdir(project, { recursive: true });
  return { home, project };
}

export async function makeLiveExecutor({
  suite, model = null, maxTurns = 12, keep = false, timeoutSec = 240,
} = {}) {
  const mod = await import(pathToFileURL(LIVE_SUITES).href);
  const checkMod = suite === '25' ? await import(pathToFileURL(path.join(ROOT, 'benchmarks', 'run-25-tasks.mjs')).href) : null;

  return async (task, { maxTurns: cap } = {}) => {
    if (task.skipReason) return { status: 'skip', reason: task.skipReason };
    const { home, project } = await makeWorkspace(task.id);
    const ctxBase = checkMod
      ? checkMod.checkContext(project, { tools: [] }, task.prompt)
      : { dir: project, prompt: task.prompt, trace: { tools: [] } };
    let handle = null;
    try {
      if (task.before) await task.before(project, ctxBase);
      if (task.start) handle = await task.start(project, ctxBase);
      // Pentest prompts need the live target URL; other suites use a string.
      const prompt = typeof task.prompt === 'function'
        ? task.prompt(handle?.url || handle, project)
        : task.prompt;
      const args = [
        '-C', project,
        '-p', prompt,
        '--json', '--yes',
        '-n', String(Math.min(cap || maxTurns, maxTurns)),
        '--timeout', String(Math.max(5, timeoutSec)),
      ];
      if (model) args.push('-m', model);
      const run = await spawnCli(args, project, timeoutSec * 1000);
      const trace = traceFrom(run.stream);
      const result = lastJson(run.out);

      const served = { model: result?.model || null, provider: result?.provider || null };
      if (run.timedOut) {
        return { status: 'error', reason: `timed out after ${timeoutSec}s`, elapsedMs: run.elapsedMs, turns: trace.tools.length, ...served };
      }
      if (!result) {
        const why = String(run.err || run.out).trim().split('\n').slice(-2).join(' ').slice(0, 400);
        return { status: 'error', reason: `no result from CLI (${why || 'no output'})`, elapsedMs: run.elapsedMs, turns: trace.tools.length };
      }
      if (result.error) {
        const e = result.error;
        return {
          status: 'error',
          reason: `${e.code || 'provider_error'}: ${e.message || JSON.stringify(e)}`.slice(0, 500),
          elapsedMs: run.elapsedMs, turns: trace.tools.length, ...served,
        };
      }
      let check = { pass: false, note: 'no independent check for this task' };
      if (task.check) {
        try {
          check = await task.check(project, result, { ...ctxBase, trace, result }, handle);
        } catch (err) {
          return { status: 'error', reason: `check crashed: ${String(err?.message || err).slice(0, 300)}`, elapsedMs: run.elapsedMs, turns: trace.tools.length, ...served };
        }
      }
      return {
        status: check?.pass ? 'pass' : 'fail',
        reason: check?.note || check?.reason || (check?.pass ? 'independent check passed' : 'independent check failed'),
        evidence: check?.evidence || check?.repro || '',
        elapsedMs: run.elapsedMs,
        turns: trace.tools.length,
        ...served,
      };
    } finally {
      try { if (task.stop) await task.stop(handle); } catch { /* target cleanup is best effort */ }
      if (!keep) await fs.rm(home, { recursive: true, force: true }).catch(() => {});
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
    write(JSON.stringify({ suite: opts.suite, live: true, model: opts.model, startedAt, score: counts, results }, null, 2) + '\n');
  } else {
    write(`\n${summary}\n`);
  }
  if (opts.report) {
    await fs.writeFile(opts.report, benchMarkdown({ suite: opts.suite, model: opts.model, results, startedAt }), 'utf8');
    if (!opts.json) write(`report: ${opts.report}\n`);
  }
  return benchExitCode(counts);
}
