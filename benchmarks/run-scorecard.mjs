#!/usr/bin/env node
/**
 * Fair scorecard runner: 8 tasks, disposable copies of the same starting
 * fixture, 3 runs per task, cap 420s per run.
 *
 * Default mode is the REAL route mode: the CLI runs with no scripted gateway.
 * `--local-standin` validates the harness against a local scripted gateway;
 * those rows are marked `realRoute: false` and are never presented as real
 * provider runs.
 *
 *   node benchmarks/run-scorecard.mjs --local-standin
 *   node benchmarks/run-scorecard.mjs --route freeai/free-ai --model freeai/free-ai
 *   node benchmarks/run-scorecard.mjs --task date_formatter --runs 1 --local-standin --keep
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { TASKS } from './scorecard-fair-tasks.mjs';

const execFileP = promisify(execFile);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const DEFAULT_CAP_MS = 420_000;
const DEFAULT_RUNS = 3;
const VALID_STATES = new Set(['verified', 'partial', 'blocked', 'not_started']);
const LOCAL_ROUTE = 'local-scripted (not a real provider)';
const MODEL = {
  id: 'lab/dolphin-3-scorecard', provider: 'kilo', providerLabel: 'Kilo (local stand-in)',
  label: 'Dolphin 3 (local stand-in)', source: 'gateway', free: true, auth: 'none',
};

const safeText = (value, max = 240) => String(value ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

/* ---------- parsing and scoring ---------- */

export function parseReport(text) {
  const raw = String(text ?? '');
  const out = {
    providerWaitMs: null, appMs: null, reportElapsedMs: null, routeCalls: null,
    wastedCalls: null, firstActionMs: null, interruptions: null, falseSuccess: null,
    completionState: null, stopReason: null,
  };
  const timing = /Provider wait:\s*([\d.]+)s? · app:\s*([\d.]+)s? · elapsed:\s*([\d.]+)s? · route calls:\s*(\d+) \(wasted:\s*(\d+)\) · first action:\s*(n\/a|[\d.]+s?) · interruptions:\s*(\d+) · false success:\s*(\d+)/i.exec(raw);
  if (timing) {
    out.providerWaitMs = Math.round(Number(timing[1]) * 1000);
    out.appMs = Math.round(Number(timing[2]) * 1000);
    out.reportElapsedMs = Math.round(Number(timing[3]) * 1000);
    out.routeCalls = Number(timing[4]);
    out.wastedCalls = Number(timing[5]);
    out.firstActionMs = timing[6].toLowerCase() === 'n/a' ? null : Math.round(Number.parseFloat(timing[6]) * 1000);
    out.interruptions = Number(timing[7]);
    out.falseSuccess = Number(timing[8]);
  }
  const completion = /Completion state:\s*(verified|partial|blocked|not_started)/i.exec(raw)
    || /Task complete:\s*(verified|partial|blocked|not_started)/i.exec(raw);
  if (completion) out.completionState = completion[1].toLowerCase();
  const stopped = /^Stopped:\s*(.+)$/mi.exec(raw);
  if (stopped) out.stopReason = safeText(stopped[1], 100);
  return out;
}

export function claimsMatch(independentPass, claimedState) {
  if (!VALID_STATES.has(claimedState)) return false;
  return independentPass ? claimedState === 'verified' : claimedState !== 'verified';
}

export function summarizeWorst(rows) {
  if (!rows.length) {
    return { metric: 'none', task: null, line: 'Worst metric: none (no rows) — worst task: none' };
  }
  let worst = rows[0];
  for (const row of rows) {
    if ((row.elapsedMs ?? 0) > (worst.elapsedMs ?? 0)) worst = row;
  }
  const taskRows = rows.filter((r) => r.task === worst.task);
  const passes = taskRows.filter((r) => r.independentPass).length;
  const maxInterruptions = Math.max(...taskRows.map((r) => r.interruptions?.total ?? 0));
  const line = `Worst metric: elapsed time to exit — ${worst.elapsedMs} ms (run ${worst.run} of \`${worst.task}\`); ` +
    `worst task: \`${worst.task}\` (max elapsed ${worst.elapsedMs} ms, independent pass ${passes}/${taskRows.length}, ` +
    `provider wait ${worst.providerWaitMs ?? 'n/a'} ms, interruptions ${maxInterruptions}).`;
  return { metric: 'elapsedMs', task: worst.task, line };
}

/* ---------- local stand-in gateway (validation only) ---------- */

function startGateway(replies, { delayMs = 12 } = {}) {
  const calls = [];
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [MODEL] }));
        return;
      }
      if (req.url === '/api/chat') {
        const index = requestCount++;
        const scripted = replies[Math.min(index, replies.length - 1)] || { text: 'Done.', toolCalls: [] };
        const record = { index, startedAt: Date.now(), endedAt: null };
        calls.push(record);
        const timer = setTimeout(() => {
          record.endedAt = Date.now();
          if (res.writableEnded || res.destroyed) return;
          const toolCalls = (scripted.toolCalls || []).map((c, i) => ({
            id: `call_${index}_${i}`, type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
          }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            text: scripted.text || '',
            toolCalls: scripted.toolCalls || [],
            assistantMessage: {
              role: 'assistant', content: scripted.text || null,
              ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
            },
          }));
        }, delayMs);
        res.on('close', () => {
          if (!record.endedAt) {
            clearTimeout(timer);
            record.endedAt = Date.now();
            record.aborted = true;
          }
        });
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      url: `http://127.0.0.1:${server.address().port}`,
      providerWaitMs: () => calls.reduce((sum, c) => sum + Math.max(0, (c.endedAt ?? Date.now()) - c.startedAt), 0),
      calls,
    }));
  });
}

/* ---------- disposable fixture copies ---------- */

async function copyTree(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await fs.copyFile(from, to);
  }
}

async function treeHash(dir, prefix = '') {
  const hash = createHash('sha256');
  const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      hash.update(`d:${rel}\n`);
      hash.update(await treeHash(path.join(dir, entry.name), rel));
    } else if (entry.isFile()) {
      hash.update(`f:${rel}\n`);
      hash.update(await fs.readFile(path.join(dir, entry.name)));
    }
  }
  return hash.digest('hex');
}

async function makeTemplate(task) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `tc-scorecard-template-${task.id}-`));
  try {
    await task.fixture(dir);
    return { dir, hash: await treeHash(dir) };
  } catch (err) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

async function snapshotFiles(dir, prefix = '', out = new Map()) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (!prefix && entry.name === '.termux-code') continue;
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await snapshotFiles(full, rel, out);
    else if (entry.isFile()) {
      try {
        const st = await fs.stat(full);
        out.set(rel, `${st.size}:${st.mtimeMs}`);
      } catch { /* file removed while scanning */ }
    }
  }
  return out;
}

function childEnv(home, mode) {
  const env = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: home,
    TERM: process.env.TERM || 'xterm-256color',
    LANG: process.env.LANG || 'C.UTF-8',
    LC_ALL: process.env.LC_ALL || 'C.UTF-8',
    TERMUX_CODE_NO_UPDATE: '1',
    // Never spend the shared Venice guest budget in a benchmark; all other
    // keyless routes remain as configured. No API keys are forwarded.
    VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
  };
  for (const key of ['TMPDIR', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (mode === 'local') env.NO_COLOR = '1';
  return env;
}

function toolTrace(chunk, state) {
  state.pending += chunk.toString('utf8');
  const lines = state.pending.split('\n');
  state.pending = lines.pop() || '';
  for (const raw of lines) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
    if (!line.trim()) continue;
    const at = Date.now() - state.startedAt;
    const tool = /^\s*⏺\s+([a-z_]+)(?:\((.*)\))?\s*$/.exec(line);
    if (tool && state.firstToolMs === null) state.firstToolMs = at;
    if (/switch(?:ing|ed)?\s+(?:route|to\b)|route\s+switch|\[route\]\s+switch/i.test(line)) state.routeSwitches += 1;
  }
}

/* ---------- check context ---------- */

function checkContext(dir, task, trace) {
  const run = (cmd, args = [], opts = {}) => new Promise((resolve) => {
    execFile(cmd, args, {
      cwd: dir,
      env: { ...process.env, LC_ALL: 'C.UTF-8' },
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
      ...opts,
    }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      resolve({
        code, stdout: String(stdout || ''), stderr: String(stderr || ''),
        timedOut: Boolean(error?.killed),
        error: error && typeof error.code !== 'number' ? error : null,
      });
    });
  });
  return {
    dir,
    run,
    read: (rel) => fs.readFile(path.join(dir, rel), 'utf8'),
    exists: async (rel) => { try { await fs.access(path.join(dir, rel)); return true; } catch { return false; } },
    sha256: async (rel) => createHash('sha256').update(await fs.readFile(path.join(dir, rel))).digest('hex'),
    trace,
    prompt: task.prompt,
  };
}

function parseJsonResult(out) {
  const trimmed = String(out || '').trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch { /* try last line */ }
  const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(lines[i]);
      if (obj && typeof obj === 'object') return obj;
    } catch { /* keep scanning */ }
  }
  return null;
}

/* ---------- one run ---------- */

export async function runOne({ task, template, run, opts, commit, nodeVersion }) {
  const mode = opts.localStandin ? 'local' : 'real';
  const capMs = opts.capMs;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), `tc-scorecard-${task.id}-${run}-`));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await copyTree(template.dir, project);
  let stub = null;
  let keepSandbox = false;
  if (mode === 'local') {
    stub = await startGateway(task.replies);
    await fs.writeFile(path.join(home, '.termux-code', 'config.json'),
      JSON.stringify({ gateway: stub.url, verify: 'off' }), 'utf8');
  }
  const args = [
    '-C', project, '--session', `scorecard-${task.id}-${run}`,
    '-p', task.prompt, '--yes',
    ...(mode === 'local' ? ['--json', '--scripted'] : ['--verbose', '--output-format', 'json']),
    ...(mode === 'real' && opts.model ? ['--model', opts.model] : []),
  ];
  const startedAt = Date.now();
  const beforeFiles = await snapshotFiles(project);
  const trace = { startedAt, pending: '', firstToolMs: null, routeSwitches: 0 };
  let firstFileMs = null;
  let out = '';
  let err = '';
  let capHit = false;
  let exitCode = null;
  let signal = null;
  let runnerError = null;
  try {
    await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, ...args], {
        cwd: project,
        env: childEnv(home, mode),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        out += text;
        toolTrace(chunk, trace);
      });
      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        err += text;
        toolTrace(chunk, trace);
      });
      const watcher = setInterval(async () => {
        if (firstFileMs !== null) return;
        const now = await snapshotFiles(project);
        for (const [file, stamp] of now) {
          if (beforeFiles.get(file) !== stamp) {
            if (firstFileMs === null) firstFileMs = Date.now() - startedAt;
            break;
          }
        }
      }, 12);
      const capTimer = setTimeout(() => {
        capHit = true;
        child.kill('SIGTERM');
        const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
        hard.unref?.();
      }, capMs);
      let settled = false;
      const finish = (code, sig) => {
        if (settled) return;
        settled = true;
        clearTimeout(capTimer);
        clearInterval(watcher);
        exitCode = code;
        signal = sig || null;
        resolve();
      };
      child.on('error', (error) => { runnerError = error; finish(null, null); });
      child.on('close', (code, sig) => finish(code, sig));
    });
  } catch (error) {
    runnerError = error;
  }
  const elapsedMs = Date.now() - startedAt;
  if (trace.pending) toolTrace('\n', trace);
  const gatewayWaitMs = stub ? stub.providerWaitMs() : null;
  if (stub) await new Promise((resolve) => stub.server.close(resolve));

  let reportText = '';
  try { reportText = await fs.readFile(path.join(project, '.termux-code', 'last-report.md'), 'utf8'); } catch { /* absent */ }
  const parsed = parseReport(reportText);
  const result = parseJsonResult(out);
  let openCheckpoint = false;
  try {
    const entries = await fs.readdir(path.join(project, '.termux-code'));
    openCheckpoint = entries.some((n) => /^task-checkpoint-(?:[a-f0-9]{64}|unsaved)\.json$/.test(n));
  } catch { /* none */ }

  const claimedState = String(
    result?.completionState || parsed.completionState ||
    (openCheckpoint ? 'partial' : 'not_started'),
  ).toLowerCase();
  const toolFirstMs = trace.firstToolMs;
  const firstActionCandidates = [toolFirstMs, firstFileMs].filter((v) => Number.isFinite(v));
  const firstActionMs = firstActionCandidates.length
    ? Math.min(...firstActionCandidates)
    : parsed.firstActionMs;

  const providerWaitMs = mode === 'local'
    ? gatewayWaitMs
    : parsed.providerWaitMs;
  const localToolMs = mode === 'local'
    ? Math.max(0, elapsedMs - (providerWaitMs ?? 0))
    : (parsed.appMs ?? (providerWaitMs != null ? Math.max(0, elapsedMs - providerWaitMs) : null));
  const stopPaths = capHit ? 1 : (exitCode === 130 || exitCode === 143 || signal === 'SIGINT' || signal === 'SIGTERM' ? 1 : 0);
  const interruptions = {
    total: (parsed.interruptions ?? 0) + stopPaths + trace.routeSwitches,
    stopPaths,
    restarts: 0,
    routeSwitches: trace.routeSwitches,
    internalReported: parsed.interruptions ?? 0,
  };

  let independent;
  try {
    const checked = await task.check(checkContext(project, task, { tools: [] }));
    independent = { pass: checked.pass === true, note: safeText(checked.note || (checked.pass ? 'passed' : 'failed'), 300) };
  } catch (error) {
    independent = { pass: false, note: safeText(`independent check crashed: ${error.message}`, 300) };
  }
  const claimedValid = VALID_STATES.has(claimedState);
  const match = claimsMatch(independent.pass, claimedState);
  const row = {
    task: task.id,
    taskTitle: task.title,
    run,
    route: mode === 'local' ? LOCAL_ROUTE : (opts.route || 'keyless-auto'),
    routeName: mode === 'local' ? LOCAL_ROUTE : (opts.route || 'keyless-auto'),
    realRoute: mode !== 'local',
    commit,
    nodeVersion,
    fixtureHash: template.hash,
    startedAt: new Date(startedAt).toISOString(),
    firstActionMs,
    firstVisibleActionSource: Number.isFinite(toolFirstMs) && (firstFileMs === null || toolFirstMs <= firstFileMs) ? 'tool-call' : (firstFileMs !== null ? 'file-write' : (parsed.firstActionMs !== null ? 'report' : 'none')),
    elapsedMs,
    providerWaitMs,
    providerWaitSource: mode === 'local' ? 'local gateway timer' : (parsed.providerWaitMs !== null ? 'report' : 'missing'),
    localToolMs,
    reportProviderWaitMs: parsed.providerWaitMs,
    reportAppMs: parsed.appMs,
    interruptions,
    exitCode,
    signal,
    capHit,
    hitCap: capHit,
    capMs,
    independentPass: independent.pass,
    independentNote: independent.note,
    claimedCompletionState: claimedValid ? claimedState : 'not_reported',
    claimedState,
    falseSuccess: claimedState === 'verified' && !independent.pass,
    matched: match,
    stopReason: parsed.stopReason || result?.stopReason || null,
    reportCompletionState: parsed.completionState,
    runnerError: runnerError ? safeText(runnerError.message, 200) : null,
    outputTail: mode === 'local' ? safeText((err || out).slice(-400), 400) : null,
    keptSandbox: opts.keep || false,
  };
  if (opts.keep) {
    keepSandbox = true;
    row.sandbox = project;
  }
  if (!keepSandbox) await fs.rm(home, { recursive: true, force: true }).catch(() => {});
  return row;
}

/* ---------- report ---------- */

const mdEscape = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function markdownReport(rows, meta, worst = summarizeWorst(rows)) {
  const lines = [];
  lines.push('# Fair scorecard — 8 tasks, 3 runs each');
  lines.push('');
  lines.push(`- Date: ${meta.date}`);
  lines.push(`- Mode: ${meta.realRoute ? `real route (${meta.route})` : 'local fixture stand-in — NOT a real provider run'}`);
  lines.push(`- Real-route measurements: ${meta.networkNote || (meta.realRoute ? 'see rows' : 'not measured: no network')}`);
  lines.push(`- Commit: ${meta.commit}`);
  lines.push(`- Node: ${meta.nodeVersion} (${meta.platform})`);
  lines.push(`- Route label: ${meta.route}`);
  lines.push(`- Runs per task: ${meta.runsPerTask} · tasks: ${meta.taskCount} · rows: ${rows.length}`);
  lines.push(`- Cap per run: ${meta.capMs} ms (${(meta.capMs / 1000).toFixed(0)}s); same fixture copied fresh per run`);
  lines.push('- Fixtures: deterministic local files only; no secrets, accounts, money or external assets.');
  lines.push('');
  lines.push('| Task | Run | Route | Commit | Node | First action ms | Elapsed ms | Provider wait ms | Local tool ms | Interruptions (stop/restart/switch) | Exit | Cap hit | Independent | Claimed state | Match |');
  lines.push('| --- | ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- | --- | --- | --- |');
  for (const row of rows) {
    const ii = row.interruptions;
    lines.push(`| \`${row.task}\` | ${row.run} | ${mdEscape(row.route)} | \`${String(row.commit).slice(0, 12)}\` | ${mdEscape(row.nodeVersion)} | ${row.firstActionMs ?? 'n/a'} | ${row.elapsedMs} | ${row.providerWaitMs ?? 'n/a'} | ${row.localToolMs ?? 'n/a'} | ${ii.total} (${ii.stopPaths}/${ii.restarts}/${ii.routeSwitches}) | ${row.exitCode ?? 'signal' + (row.signal ? ' ' + row.signal : '')} | ${row.capHit ? 'yes' : 'no'} | ${row.independentPass ? 'pass' : 'fail'} | ${mdEscape(row.claimedCompletionState)} | ${row.matched ? 'yes' : 'no'} |`);
  }
  lines.push('');
  lines.push(`**${worst.line}**`);
  lines.push('');
  lines.push(`Rows: ${rows.length} · independent pass ${rows.filter((r) => r.independentPass).length} · failed ${rows.filter((r) => !r.independentPass).length} · cap hit ${rows.filter((r) => r.capHit).length} · false success ${rows.filter((r) => r.falseSuccess).length} · matched ${rows.filter((r) => r.matched).length}`);
  if (rows.some((r) => !r.realRoute)) {
    lines.push('');
    lines.push('Every row above is a local fixture stand-in validation run (`realRoute: false`). It is not a real provider run. Real remote-route measurements: **not measured: no network**.');
  }
  lines.push('');
  return lines.join('\n');
}

/* ---------- main ---------- */

function parseArgs(argv) {
  const opts = {
    localStandin: false, route: null, model: null, task: null, runs: DEFAULT_RUNS,
    capMs: DEFAULT_CAP_MS, outMd: path.join(ROOT, 'benchmarks', 'scorecard-fair-2026-12-22.md'),
    outJson: path.join(ROOT, 'benchmarks', 'scorecard-fair-2026-12-22.json'),
    keep: false, help: false, networkNote: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--local-standin') opts.localStandin = true;
    else if (a === '--route') opts.route = argv[++i];
    else if (a === '--model') opts.model = argv[++i];
    else if (a === '--task') opts.task = argv[++i];
    else if (a === '--runs') opts.runs = Number(argv[++i]);
    else if (a === '--cap-ms') opts.capMs = Number(argv[++i]);
    else if (a === '--out-md') opts.outMd = path.resolve(argv[++i]);
    else if (a === '--out-json') opts.outJson = path.resolve(argv[++i]);
    else if (a === '--network-note') opts.networkNote = argv[++i];
    else if (a === '--keep') opts.keep = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isInteger(opts.runs) || opts.runs < 1) throw new Error('--runs must be a positive integer');
  if (!Number.isFinite(opts.capMs) || opts.capMs < 1000) throw new Error('--cap-ms must be at least 1000');
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    return 'usage: node benchmarks/run-scorecard.mjs [--local-standin] [--route name] [--model id] [--task id] [--runs 3] [--cap-ms 420000] [--out-md file] [--out-json file] [--network-note text] [--keep]\n';
  }
  let commit = 'unknown';
  try {
    commit = (await execFileP('git', ['rev-parse', 'HEAD'], { cwd: ROOT, timeout: 3000 })).stdout.trim().slice(0, 40) || 'unknown';
  } catch { /* not a git checkout */ }
  const nodeVersion = process.version;
  const selected = TASKS.filter((t) => !opts.task || t.id === opts.task);
  if (!selected.length) throw new Error(`unknown task: ${opts.task}`);
  const rows = [];
  for (let ti = 0; ti < selected.length; ti++) {
    const task = selected[ti];
    const template = await makeTemplate(task);
    try {
      process.stderr.write(`[${ti + 1}/${selected.length}] ${task.id} (${opts.runs} run${opts.runs === 1 ? '' : 's'})\n`);
      for (let run = 1; run <= opts.runs; run++) {
        const row = await runOne({
          task, template, run, opts, commit, nodeVersion,
        });
        rows.push(row);
        process.stderr.write(`  run ${run}: ${row.independentPass ? 'PASS' : 'FAIL'} · ${row.elapsedMs}ms elapsed · claimed ${row.claimedCompletionState}${row.matched ? '' : ' (mismatch)'} · exit ${row.exitCode ?? row.signal ?? '?'}${row.capHit ? ' · cap hit' : ''}\n`);
      }
    } finally {
      await fs.rm(template.dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  const worst = summarizeWorst(rows);
  const route = opts.localStandin ? LOCAL_ROUTE : (opts.route || process.env.SCORECARD_ROUTE || 'keyless-auto');
  const meta = {
    date: new Date().toISOString(),
    mode: opts.localStandin ? 'local-standin' : 'real',
    realRoute: !opts.localStandin,
    route,
    commit,
    nodeVersion,
    platform: `${process.platform}/${process.arch}`,
    runsPerTask: opts.runs,
    taskCount: selected.length,
    capMs: opts.capMs,
    networkNote: opts.networkNote || (opts.localStandin ? 'not measured: no network' : null),
    note: opts.localStandin
      ? 'Local scripted gateway validation only; not a real provider run. Real remote-route rows are not measured: no network.'
      : 'Real route mode; see rows for measured provider wait and independent checks.',
  };
  const json = { meta, worst, rows };
  await fs.mkdir(path.dirname(opts.outJson), { recursive: true });
  await fs.writeFile(opts.outJson, JSON.stringify(json, null, 2) + '\n', 'utf8');
  await fs.mkdir(path.dirname(opts.outMd), { recursive: true });
  await fs.writeFile(opts.outMd, markdownReport(rows, meta, worst), 'utf8');
  process.stderr.write(`\n${worst.line}\njson: ${opts.outJson}\nmd: ${opts.outMd}\n`);
  return { rows, worst, meta };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => {
    process.exitCode = 0;
  }).catch((err) => {
    console.error('run-scorecard: ' + (err?.stack || err));
    process.exitCode = 2;
  });
}
