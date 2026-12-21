#!/usr/bin/env node
/**
 * The 25 complex prompts, run through the real CLI against a scripted local
 * gateway, one task at a time, in a throwaway workspace.
 *
 * No provider key and no network: each task's model transcript is scripted,
 * so this measures the APPLICATION (planning, tool execution, file writes,
 * shell, error recovery, verification) rather than a hosted model's choices.
 * A task passes only when its independent check runs the deliverable and
 * agrees — the model's own final sentence is never evidence.
 *
 *   node benchmarks/run-25-tasks.mjs
 *   node benchmarks/run-25-tasks.mjs --case 7,12 --keep
 *   node benchmarks/run-25-tasks.mjs --report benchmarks/tasks-25-report.md
 *
 * Cases live in benchmarks/tasks-25/cases-*.mjs (see shared.mjs for the shape).
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const CASES_DIR = path.join(ROOT, 'benchmarks', 'tasks-25');
const DEFAULT_TIMEOUT_MS = 180_000;
const MODEL = {
  id: 'lab/dolphin-3-bench', provider: 'kilo', providerLabel: 'Kilo (bench)',
  label: 'Dolphin 3 (bench)', source: 'gateway', free: true, auth: 'none',
};

const TOOLS_DIR = process.env.TERMUX_CODE_BENCH_TOOLS || '/tmp/termux-code-bench-tools';
export function toolEnv() {
  const env = { ...process.env };
  env.PATH = [
    TOOLS_DIR,
    path.join(TOOLS_DIR, 'bin'),
    path.join(TOOLS_DIR, 'venv', 'bin'),
    env.PATH,
  ].filter(Boolean).join(path.delimiter);
  if (existsSync(path.join(TOOLS_DIR, 'fonts.conf'))) env.FONTCONFIG_FILE = path.join(TOOLS_DIR, 'fonts.conf');
  return env;
}

/* ---------- case loading ---------- */

export async function loadCases() {
  const files = (await fs.readdir(CASES_DIR).catch(() => []))
    .filter((f) => /^cases-\d.*\.mjs$/.test(f))
    .sort();
  const cases = [];
  for (const file of files) {
    const mod = await import(pathToFileURL(path.join(CASES_DIR, file)).href);
    if (!Array.isArray(mod.default)) throw new Error(`${file} must export default an array of cases`);
    cases.push(...mod.default);
  }
  const ids = new Set();
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error(`duplicate case id ${c.id}`);
    ids.add(c.id);
    if (!c.prompt || !Array.isArray(c.replies) || typeof c.check !== 'function') {
      throw new Error(`case ${c.id} is missing prompt/replies/check`);
    }
  }
  return cases.sort((a, b) => a.id - b.id);
}

/* ---------- local scripted gateway ---------- */

function stubGateway(replies) {
  const seen = [];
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
        seen.push(raw);
        const scripted = replies[Math.min(seen.length - 1, replies.length - 1)];
        const calls = (scripted.toolCalls || []).map((c, i) => ({
          id: `call_${seen.length}_${i}`,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          text: scripted.text || '',
          toolCalls: scripted.toolCalls || [],
          assistantMessage: {
            role: 'assistant',
            content: scripted.text || null,
            ...(calls.length ? { tool_calls: calls } : {}),
          },
        }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

/* ---------- sandbox and CLI ---------- */

async function makeSandbox(gatewayUrl, id) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), `tc25-${id}-`));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(
    path.join(home, '.termux-code', 'config.json'),
    JSON.stringify({ gateway: gatewayUrl, verify: 'off' }),
    'utf8'
  );
  return { home, project };
}

function spawnCli(args, { home, project }, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: project,
      env: { ...toolEnv(), HOME: home, TERMUX_CODE_NO_UPDATE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const started = Date.now();
    let out = '';
    let err = '';
    const stream = [];
    let killed = false;
    const onData = (chunk, target) => {
      const text = chunk.toString();
      if (target === 'out') out += text; else err += text;
      for (const line of text.split('\n')) {
        if (line.trim()) {
          stream.push({ at: Date.now() - started, target, line: line.replace(/\x1b\[[0-9;]*m/g, '') });
        }
      }
    };
    child.stdout.on('data', (c) => onData(c, 'out'));
    child.stderr.on('data', (c) => onData(c, 'err'));
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err, stream, elapsedMs: Date.now() - started, killed });
    });
  });
}

/** Tool requests observed in the CLI's own trace. */
export function traceFrom(stream) {
  const tools = [];
  for (const { line, at } of stream) {
    const header = line.match(/^\s*⏺\s+([a-z_]+)(?:\((.*)\))?$/);
    if (header) tools.push({ name: header[1], detail: header[2] || '', at });
  }
  return { tools };
}

/* ---------- independent-check context ---------- */

export function checkContext(dir, trace, prompt) {
  const env = toolEnv();
  const run = (cmd, args = [], opts = {}) => new Promise((resolve) => {
    execFile(cmd, args, {
      cwd: dir,
      env,
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
      ...opts,
    }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      resolve({
        code,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        timedOut: Boolean(error?.killed),
        error: error && typeof error.code !== 'number' ? error : null,
      });
    });
  });
  const node = (file, args = [], opts = {}) => run(process.execPath, [file, ...args], opts);
  const python = (file, args = [], opts = {}) => run(env.BENCH_PYTHON || 'python3', [file, ...args], opts);
  const abs = (rel) => path.join(dir, rel);
  const read = (rel) => fs.readFile(abs(rel), 'utf8');
  const readBuf = (rel) => fs.readFile(abs(rel));
  const exists = (rel) => existsSync(abs(rel));
  const sha256 = (rel) => {
    if (!existsSync(abs(rel))) return null;
    return crypto.createHash('sha256').update(readFileSync(abs(rel))).digest('hex');
  };
  return { dir, run, node, python, read, readBuf, exists, sha256, trace, prompt, env };
}

/* ---------- one case ---------- */

async function runCase(caseDef, { keep = false } = {}) {
  const stub = await stubGateway(caseDef.replies);
  const sandbox = await makeSandbox(stub.url, caseDef.id);
  let cleanup = null;
  const ctxBase = checkContext(sandbox.project, { tools: [] }, caseDef.prompt);
  try {
    if (caseDef.fixture) await caseDef.fixture(sandbox.project, ctxBase);
    if (caseDef.prepare) cleanup = await caseDef.prepare(sandbox.project, ctxBase);
    const run = await spawnCli([
      '-C', sandbox.project,
      '--session', `task-${caseDef.id}`,
      '-p', caseDef.prompt,
      '--json',
      '--yes',
      '--scripted',
    ], sandbox, caseDef.timeoutMs || DEFAULT_TIMEOUT_MS);
    let result = { ok: false, answer: null, execution: null };
    try {
      result = JSON.parse(run.out.trim().split('\n').filter(Boolean).at(-1) || '{}');
    } catch { /* the check still looks at the workspace */ }
    const trace = traceFrom(run.stream);
    const ctx = { ...ctxBase, trace, result };
    let check;
    try {
      check = await caseDef.check(sandbox.project, result, ctx);
    } catch (err) {
      check = { pass: false, note: `check crashed: ${err.message}`, detail: err.stack };
    }
    return { caseDef, result, trace, check, run, dir: sandbox.project, keep };
  } finally {
    if (cleanup) {
      try { await cleanup(); } catch { /* case already has its verdict */ }
    }
    await new Promise((r) => stub.server.close(r));
    if (!keep) await fs.rm(sandbox.home, { recursive: true, force: true }).catch(() => {});
  }
}

/* ---------- report ---------- */

function mdEscape(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function failureDetail(row) {
  const parts = [];
  if (row.check.detail) parts.push(String(row.check.detail).slice(0, 1200));
  if (row.result?.answer) parts.push('answer: ' + String(row.result.answer).slice(0, 600));
  if (row.run) {
    const tail = row.run.stream.slice(-18).map((l) => l.line).join('\n');
    if (tail) parts.push('cli tail:\n```\n' + tail.slice(0, 1800) + '\n```');
    if (row.run.code !== 0) parts.push(`exit ${row.run.code}${row.run.killed ? ' (killed at deadline)' : ''}`);
  }
  return parts.join('\n\n');
}

async function writeReport(results, filePath, meta) {
  const passed = results.filter((r) => r.check.pass).length;
  const lines = [];
  lines.push('# termux-code — 25 complex prompts + 4 money workflows');
  lines.push('');
  lines.push(`- Run: ${meta.date}`);
  lines.push(`- Mode: **controlled** — real CLI, scripted local gateway (no provider key, no network)`);
  lines.push(`- Node: ${meta.node} on ${meta.platform}`);
  lines.push(`- Score: **${passed}/${results.length}**`);
  lines.push('');
  lines.push('| # | Task | Result | Time | Tool calls | Independent check |');
  lines.push('|---:|---|---:|---:|---:|---|');
  for (const r of results) {
    const toolCount = r.result?.execution?.toolResults ?? r.trace.tools.length;
    lines.push(`| ${r.caseDef.id} | ${mdEscape(r.caseDef.name)} | ${r.check.pass ? 'PASS' : 'FAIL'} | ${(r.run?.elapsedMs / 1000 || 0).toFixed(1)}s | ${toolCount} | ${mdEscape(r.check.note)} |`);
  }
  lines.push('');
  lines.push('A tool call is a request the CLI executed; the check is the thing that decided the result.');
  lines.push('');
  lines.push('## Tasks');
  for (const r of results) {
    lines.push('');
    lines.push(`### ${r.caseDef.id}. ${r.caseDef.name} — ${r.check.pass ? 'PASS' : 'FAIL'}`);
    lines.push('');
    const toolCount = r.result?.execution?.toolResults ?? r.trace.tools.length;
    lines.push(`- Time: ${(r.run?.elapsedMs / 1000 || 0).toFixed(2)}s · tool calls: ${toolCount} · exit: ${r.run?.code}`);
    lines.push(`- Check: ${r.check.note}`);
    if (r.trace.tools.length) {
      lines.push(`- Tools: ${r.trace.tools.map((t) => t.name).join(', ')}`);
    }
    if (!r.check.pass) {
      lines.push('- Why it failed:');
      lines.push('');
      lines.push(failureDetail(r));
    }
  }
  lines.push('');
  await fs.writeFile(filePath, lines.join('\n'), 'utf8');
}

/* ---------- main ---------- */

function argSet(argv) {
  const opts = { cases: [], keep: false, report: null, json: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--case') for (const n of String(argv[++i] || '').split(',')) opts.cases.push(Number(n));
    else if (a === '--keep') opts.keep = true;
    else if (a === '--report') opts.report = argv[++i];
    else if (a === '--json') opts.json = argv[++i];
    else if (a === '--help') opts.help = true;
    else throw new Error('unknown argument ' + a);
  }
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = argSet(argv);
  if (opts.help) {
    return 'usage: node benchmarks/run-25-tasks.mjs [--case N[,N]] [--keep] [--report file.md] [--json file.json]\n';
  }
  const all = await loadCases();
  const selected = all.filter((c) => !opts.cases.length || opts.cases.includes(c.id));
  if (!selected.length) throw new Error('no cases selected');
  const results = [];
  for (const caseDef of selected) {
    process.stderr.write(`\n[${caseDef.id}/${all.length}] ${caseDef.name}\n`);
    const started = Date.now();
    let row;
    try {
      row = await runCase(caseDef, { keep: opts.keep });
    } catch (err) {
      row = {
        caseDef,
        result: null,
        trace: { tools: [] },
        check: { pass: false, note: 'harness error: ' + err.message, detail: err.stack },
        run: { elapsedMs: Date.now() - started, code: null, stream: [] },
        dir: null,
      };
    }
    results.push(row);
    const pass = row.check.pass;
    process.stderr.write(`  ${pass ? 'PASS' : 'FAIL'} — ${row.check.note} (${(row.run?.elapsedMs / 1000 || 0).toFixed(1)}s, ${row.trace.tools.length} tool calls)\n`);
    if (!pass && row.check.detail) process.stderr.write('  ' + String(row.check.detail).split('\n').slice(0, 6).join('\n  ') + '\n');
    if (opts.keep && row.dir) process.stderr.write(`  kept: ${row.dir}\n`);
  }
  const passed = results.filter((r) => r.check.pass).length;
  process.stderr.write(`\n${passed}/${results.length} passed\n`);
  if (opts.report) {
    await writeReport(results, path.resolve(opts.report), {
      date: new Date().toISOString().slice(0, 10),
      node: process.version,
      platform: `${process.platform}/${process.arch}`,
    });
    process.stderr.write(`report: ${path.resolve(opts.report)}\n`);
  }
  if (opts.json) {
    const toolCount = (r) => r.result?.execution?.toolResults ?? r.trace.tools.length;
    await fs.writeFile(path.resolve(opts.json), JSON.stringify(results.map((r) => ({
      id: r.caseDef.id,
      name: r.caseDef.name,
      pass: r.check.pass,
      note: r.check.note,
      elapsedMs: r.run?.elapsedMs ?? null,
      toolCalls: toolCount(r),
      tools: r.trace.tools.map((t) => t.name),
      exit: r.run?.code ?? null,
      answer: r.result?.answer ?? null,
    })), null, 2) + '\n', 'utf8');
  }
  return { passed, total: results.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(({ passed, total }) => {
    process.exitCode = passed === total ? 0 : 1;
  }).catch((err) => {
    console.error('run-25-tasks: ' + err.stack);
    process.exitCode = 2;
  });
}
