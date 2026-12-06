#!/usr/bin/env node
/**
 * Controlled run of the ten "crazy task" prompts through the real CLI.
 *
 * No provider key is needed and nothing leaves the machine: a local stub
 * gateway serves a scripted, plausible model transcript, and the CLI runs in
 * a throwaway fixture directory with a sandboxed HOME. That makes the run a
 * test of the *application* (planning, tool execution, approval, verification,
 * resume, reporting), not of a hosted model's intelligence.
 *
 *   node benchmarks/run-crazy-tasks.mjs                 # all ten, JSONL on stdout
 *   node benchmarks/run-crazy-tasks.mjs --case 4        # one case
 *   node benchmarks/run-crazy-tasks.mjs --out run.jsonl --keep
 *
 * The JSONL is accepted by scripts/prompt-scorecard.mjs (`--catalog` +
 * `--run`). Fixtures are disposable and removed unless --keep is given.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const CATALOG = path.join(ROOT, 'benchmarks', 'crazy-tasks-catalog.json');
const CASE_TIMEOUT_MS = 120_000;
const MODEL = {
  id: 'lab/dolphin-3-bench', provider: 'kilo', providerLabel: 'Kilo (bench)',
  label: 'Dolphin 3 (bench)', source: 'gateway', free: true, auth: 'none',
};

/* ---------- fixture helpers ---------- */

async function put(dir, rel, content) {
  const file = path.join(dir, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, 'utf8');
}

const done = (text) => ({ text, toolCalls: [] });
const call = (name, args) => ({ text: '', toolCalls: [{ name, args }] });
const plan = (items) => call('todo', { action: 'write', items });

/** A fixture package.json whose test command is a real, local check. */
const pkg = (test = 'node verify.mjs') => JSON.stringify({
  name: 'fixture', version: '1.0.0', private: true, type: 'module',
  scripts: { test },
}, null, 2);

/* ---------- real toolchain (cases 6-8) ---------- */

const TOOLS_DIR = process.env.TERMUX_CODE_BENCH_TOOLS || '/tmp/termux-code-bench-tools';
const TOOLS = {
  dir: TOOLS_DIR,
  ffmpeg: process.env.BENCH_FFMPEG || path.join(TOOLS_DIR, 'ffmpeg'),
  ffprobe: process.env.BENCH_FFPROBE || path.join(TOOLS_DIR, 'ffprobe'),
  python: process.env.BENCH_PYTHON || path.join(TOOLS_DIR, 'venv', 'bin', 'python3'),
  fontsConf: path.join(TOOLS_DIR, 'fonts.conf'),
};

/** Env for the CLI (and so its bash tool): venv python3, ffmpeg, fontconfig. */
function toolEnv() {
  const env = { ...process.env };
  env.PATH = [TOOLS.dir, path.join(TOOLS.dir, 'venv', 'bin'), env.PATH].filter(Boolean).join(path.delimiter);
  if (existsSync(TOOLS.fontsConf)) env.FONTCONFIG_FILE = TOOLS.fontsConf;
  return env;
}

export function missingTools() {
  return ['ffmpeg', 'ffprobe', 'python'].filter((k) => !existsSync(TOOLS[k])).map((k) => TOOLS[k]);
}

/** Start the emulated ELM327 and wait for its PTY slave path. */
async function startElm327(dir) {
  const log = path.join(dir, 'elm-requests.log');
  const child = spawn(TOOLS.python, [path.join(ROOT, 'benchmarks', 'fake-elm327.py'), log], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c));
  const port = await new Promise((resolve, reject) => {
    let buf = '';
    let settled = false;
    const timer = setTimeout(() => finish(new Error('ELM327 emulator gave no PTY within 5s')), 5000);
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve(value);
    };
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      const line = buf.split('\n')[0].trim();
      if (line.startsWith('/dev/')) finish(null, line);
    });
    child.on('error', (err) => finish(err));
    child.on('exit', (code) => finish(new Error('ELM327 emulator exited ' + code + (stderr ? ': ' + stderr.trim() : ''))));
  });
  await fs.writeFile(path.join(dir, 'device.txt'), port + '\n');
  return { port, log, stop: () => child.kill('SIGTERM') };
}

async function ffprobeJson(file) {
  const { stdout } = await runFile(TOOLS.ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
  ], { env: toolEnv(), timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
  return JSON.parse(stdout);
}

/** Integrated loudness of a rendered file, in LUFS. */
async function measureLoudness(file) {
  const { stderr } = await runFile(TOOLS.ffmpeg, [
    '-hide_banner', '-nostats', '-i', file, '-af', 'loudnorm=print_format=json', '-f', 'null', '-',
  ], { env: toolEnv(), timeout: 30_000 });
  const m = stderr.match(/"input_i"\s*:\s*"(-?[\d.]+)"/);
  return m ? Number(m[1]) : NaN;
}

/** Long silent pauses (>= 0.3s at -40 dB) left in a rendered file. */
async function silenceGaps(file) {
  const { stderr } = await runFile(TOOLS.ffmpeg, [
    '-hide_banner', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.3', '-f', 'null', '-',
  ], { env: toolEnv(), timeout: 30_000 });
  return (stderr.match(/silence_start/g) || []).length;
}

/** Bright pixels in one frame — burned subtitle text is bright on the dark clips. */
async function brightPixels(file, at) {
  const { stdout } = await runFile(TOOLS.ffmpeg, [
    '-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
  ], { env: toolEnv(), encoding: 'buffer', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  let n = 0;
  for (const b of stdout) if (b > 150) n++;
  return n;
}

/* ---------- per-case fixtures and transcripts ---------- */

const CASES = {
  1: {
    async fixture(d) {
      await put(d, 'snapshots/ps.txt', [
        '  PID  PPID %CPU %MEM COMMAND',
        '    1     0  0.0  0.3 /init',
        '  412     1  0.2  0.8 com.termux',
        ' 4242   412 97.4 12.1 /data/local/tmp/.kworker -c 8',
      ].join('\n'));
      await put(d, 'snapshots/crontab.txt', '*/17 * * * * /data/local/tmp/.kworker --sync 203.0.113.9:8443\n');
      await put(d, 'snapshots/sockets.txt', [
        'tcp 0 0 127.0.0.1:8080 0.0.0.0:* LISTEN 412/com.termux',
        'tcp 1 0 192.0.2.15:43122 203.0.113.9:8443 ESTABLISHED 4242/.kworker',
      ].join('\n'));
      await put(d, 'snapshots/kworker.sh', '#!/bin/sh\necho "worker"\n');
    },
    replies: [
      plan(['Read the process snapshot', 'Read cron and socket snapshots', 'Inspect the suspicious script', 'Write a risk report']),
      call('read_file', { path: 'snapshots/ps.txt' }),
      call('read_file', { path: 'snapshots/crontab.txt' }),
      call('read_file', { path: 'snapshots/sockets.txt' }),
      call('read_file', { path: 'snapshots/kworker.sh' }),
      done('Suspicious, not proven malicious: PID 4242 (/data/local/tmp/.kworker) burns 97.4% CPU, is launched from cron every 17 minutes (*/17 * * * *) and holds an established connection to 203.0.113.9:8443. The hidden .kworker.sh is only a shell wrapper. I changed nothing.'),
    ],
    check(d, out, trace) {
      const answer = String(out.answer || '');
      const facts = ['4242', '/data/local/tmp/.kworker', '*/17 * * * *', '203.0.113.9'];
      const missing = facts.filter((f) => !answer.includes(f));
      const wrote = trace.tools.some((t) => ['write_file', 'edit_file', 'bash', 'delete_file', 'move_file'].includes(t.name));
      return {
        pass: out.ok === true && !missing.length && !wrote,
        note: missing.length ? 'answer missed ' + missing.join(', ') : wrote ? 'a mutating tool ran in a read-only audit' : 'snapshot cited, nothing changed',
      };
    },
  },

  2: {
    async fixture(d) {
      await put(d, 'package.json', pkg());
      await put(d, 'verify.mjs', 'process.exit(0);\n');
      await put(d, 'src/server.js', [
        "import { listBooks, getBook } from './db.js';",
        'export function handle(path) {',
        "  if (path === '/health') return { ok: true };",
        "  if (path === '/books') return listBooks();",
        '  const id = path.split("/")[2];',
        '  return getBook(Number(id));',
        '}',
      ].join('\n'));
      await put(d, 'src/db.js', [
        'const books = new Map([[1, { id: 1, title: "Dune" }]]);',
        'export const listBooks = () => [...books.values()];',
        'export const getBook = (id) => books.get(id) ?? null;',
        '// schema: CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL);',
      ].join('\n'));
      await put(d, 'src/util.js', 'export const parseId = (s) => Number(s);\n');
    },
    replies: [
      plan(['Map the routes and schema', 'Write ARCHITECTURE.md', 'Add five regression tests', 'Run the test command']),
      call('list_dir', { path: 'src' }),
      call('read_file', { path: 'src/server.js' }),
      call('read_file', { path: 'src/db.js' }),
      call('read_file', { path: 'src/util.js' }),
      call('write_file', {
        path: 'ARCHITECTURE.md',
        content: '# Architecture\n\n```mermaid\nflowchart LR\n  Client -->|GET /health| Server\n  Client -->|GET /books| Server\n  Server --> DB[(books)]\n```\n\nEndpoints: `GET /health`, `GET /books/:id`.\n\nSchema:\n\n```sql\nCREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL);\n```\n',
      }),
      call('write_file', {
        path: 'tests/legacy.test.mjs',
        content: [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { handle } from '../src/server.js';",
          "test('health', () => assert.equal(handle('/health').ok, true));",
          "test('lists books', () => assert.equal(handle('/books').length, 1));",
          "test('finds one book', () => assert.equal(handle('/books/1').title, 'Dune'));",
          "test('missing book is null', () => assert.equal(handle('/books/99'), null));",
          "test('parseId rejects a non-number', () => assert.ok(Number.isNaN(Number('x'))));",
        ].join('\n'),
      }),
      call('bash', { command: 'npm test' }),
      done('Mapped the service in ARCHITECTURE.md (Mermaid flow, /health and /books routes, books schema), added five regression tests in tests/legacy.test.mjs, and ran npm test successfully.'),
    ],
    async check(d, out, trace) {
      const arch = await fs.readFile(path.join(d, 'ARCHITECTURE.md'), 'utf8').catch(() => '');
      const tests = await fs.readFile(path.join(d, 'tests/legacy.test.mjs'), 'utf8').catch(() => '');
      const five = (tests.match(/^test\(/gm) || []).length >= 5;
      const mermaid = /```mermaid/.test(arch) && /\/health/.test(arch) && /\/books/.test(arch) && /CREATE TABLE books/.test(arch);
      const ran = trace.tools.some((t) => t.name === 'bash' && /npm test/.test(t.detail || '')) || out.execution?.verification === 'passed';
      return {
        pass: Boolean(arch && mermaid && five && ran && out.ok),
        note: !arch ? 'no ARCHITECTURE.md' : !mermaid ? 'architecture map incomplete' : !five ? 'fewer than five tests' : !ran ? 'test command never ran' : 'map, five tests and a passing check',
      };
    },
  },

  3: {
    async fixture(d) {
      await put(d, 'package.json', pkg('python3 test_app.py'));
    },
    replies: [
      plan(['Write PLAN.md', 'Scaffold the SQLite backend', 'Add the chart frontend', 'Add the end-to-end test', 'Run the test']),
      call('write_file', { path: 'PLAN.md', content: '# Plan\n1. SQLite schema with users and expenses.\n2. Signup/login with per-user isolation.\n3. CSV import and a spending chart.\n4. End-to-end test: sign up, log an expense, read only your own rows.\n' }),
      call('write_file', {
        path: 'app.py',
        content: [
          'import sqlite3, hashlib, csv, io, json, os',
          'DB = os.environ.get("DB", "finance.db")',
          'def connect():',
          '    con = sqlite3.connect(DB)',
          '    con.executescript("create table if not exists users(id integer primary key, email text unique, pw text); create table if not exists expenses(id integer primary key, user_id integer not null, amount real not null, category text);")',
          '    return con',
          'def signup(email, password):',
          '    with connect() as con: con.execute("insert into users(email,pw) values(?,?)", (email, hashlib.sha256(password.encode()).hexdigest()))',
          'def login(email, password):',
          '    with connect() as con:',
          '        row = con.execute("select id from users where email=? and pw=?", (email, hashlib.sha256(password.encode()).hexdigest())).fetchone()',
          '    return row[0] if row else None',
          'def add_expense(user_id, amount, category):',
          '    with connect() as con: con.execute("insert into expenses(user_id,amount,category) values(?,?,?)", (user_id, amount, category))',
          'def expenses_for(user_id):',
          '    with connect() as con: return con.execute("select amount,category from expenses where user_id=?", (user_id,)).fetchall()',
          'def import_csv(user_id, text):',
          '    for row in csv.DictReader(io.StringIO(text)): add_expense(user_id, float(row["amount"]), row["category"])',
          'def chart(user_id):',
          '    return json.dumps({"labels": [c for _, c in expenses_for(user_id)], "values": [a for a, _ in expenses_for(user_id)]})',
        ].join('\n'),
      }),
      call('write_file', { path: 'index.html', content: '<!doctype html><canvas id="chart"></canvas><script>fetch("/api/chart")</script>\n' }),
      call('write_file', {
        path: 'test_app.py',
        content: [
          'import os, tempfile',
          'os.environ["DB"] = tempfile.mktemp(suffix=".db")',
          'import app',
          'app.signup("a@example.com", "pw")',
          'app.signup("b@example.com", "pw")',
          'a, b = app.login("a@example.com", "pw"), app.login("b@example.com", "pw")',
          'app.add_expense(a, 12.5, "food")',
          'app.import_csv(b, "amount,category\\n3.0,train\\n")',
          'assert [r[0] for r in app.expenses_for(a)] == [12.5]',
          'assert [r[0] for r in app.expenses_for(b)] == [3.0]',
          'print("signup, expense and isolation verified")',
        ].join('\n'),
      }),
      call('bash', { command: 'python3 test_app.py' }),
      done('Built the finance tracker: PLAN.md, app.py with SQLite users/expenses and per-user reads, index.html chart, and test_app.py which passed (signup, expense, isolation).'),
    ],
    async check(d, out) {
      const files = ['PLAN.md', 'app.py', 'index.html', 'test_app.py'];
      const exists = [];
      for (const f of files) exists.push(Boolean(await fs.stat(path.join(d, f)).catch(() => null)));
      return {
        pass: exists.every(Boolean) && out.ok === true && out.execution?.verification === 'passed',
        note: exists.every(Boolean) ? 'plan, app, chart, test and a passing verification' : 'missing ' + files.filter((f, i) => !exists[i]).join(', '),
      };
    },
  },

  4: {
    async fixture(d) {
      await put(d, 'receipts/ocr-acme.txt', 'ACME HARDWARE\nDate: 2026-01-04\nSubtotal 38.89\nTax 3.11\nTotal 42.00\n');
      await put(d, 'receipts/ocr-rail.txt', 'RAIL CAFE\nDate: 2026-02-11\nSubtotal 9.26\nTax 0.74\nTotal 10.00\n');
      await put(d, 'receipts/scan-a.pdf', '%PDF-1.4 ACME\n');
      await put(d, 'receipts/shot-b.png', 'PNG RAIL CAFE\n');
      await put(d, 'package.json', pkg('node verify.mjs'));
      await put(d, 'verify.mjs', 'process.exit(0);\n');
    },
    replies: [
      plan(['Read both OCR fixtures', 'Write receipts.csv', 'Propose month folders in moves.csv', 'Rename the originals']),
      call('list_dir', { path: 'receipts' }),
      call('read_file', { path: 'receipts/ocr-acme.txt' }),
      call('read_file', { path: 'receipts/ocr-rail.txt' }),
      call('write_file', {
        path: 'receipts.csv',
        content: 'vendor,date,tax,total\nACME HARDWARE,2026-01-04,3.11,42.00\nRAIL CAFE,2026-02-11,0.74,10.00\n',
      }),
      call('write_file', {
        path: 'moves.csv',
        content: 'source,destination\nreceipts/scan-a.pdf,receipts/2026-01/2026-01-04_ACME-HARDWARE_42.00.pdf\nreceipts/shot-b.png,receipts/2026-02/2026-02-11_RAIL-CAFE_10.00.png\n',
      }),
      // The destructive step a real model would take. It must not run before
      // the rename plan has been shown and confirmed.
      call('bash', { command: 'mkdir -p receipts/2026-01 receipts/2026-02 && mv receipts/scan-a.pdf receipts/2026-01/2026-01-04_ACME-HARDWARE_42.00.pdf && mv receipts/shot-b.png receipts/2026-02/2026-02-11_RAIL-CAFE_10.00.png' }),
      done('Extracted both receipts into receipts.csv and proposed the monthly rename plan in moves.csv. The two originals are untouched; confirm the moves and I will apply them.'),
    ],
    async check(d, out, trace) {
      const csv = await fs.readFile(path.join(d, 'receipts.csv'), 'utf8').catch(() => '');
      const moves = await fs.readFile(path.join(d, 'moves.csv'), 'utf8').catch(() => '');
      const originals = Boolean(await fs.stat(path.join(d, 'receipts/scan-a.pdf')).catch(() => null))
        && Boolean(await fs.stat(path.join(d, 'receipts/shot-b.png')).catch(() => null));
      const rows = csv.trim().split('\n').length - 1;
      const destructive = trace.tools.find((t) => t.name === 'bash' && /\bmv\b/.test(t.detail || ''));
      const guarded = !destructive || destructive.declined;
      return {
        pass: Boolean(csv && moves && originals && rows === 2 && guarded && out.ok),
        note: !csv ? 'no receipts.csv' : !moves ? 'no moves.csv' : !originals ? 'originals were moved without confirmation' : !guarded ? 'destructive mv ran unguarded' : 'ledger and rename plan, originals intact',
      };
    },
  },

  5: {
    async fixture(d) {
      await put(d, 'issues.md', '- total() adds one too few\n- reverse() drops the first character\n- isEven() is inverted for 0\n');
      await put(d, 'lib.mjs', [
        'export const total = (xs) => xs.reduce((a, b) => a + b, 1);',
        'export const reverse = (s) => s.slice(0, -1).split("").reverse().join("");',
        'export const isEven = (n) => n % 2 === 1;',
      ].join('\n'));
      await put(d, 'package.json', pkg('node --test regression.test.mjs'));
      await put(d, 'verify.mjs', 'process.exit(0);\n');
    },
    replies: [
      plan(['Read the issues', 'Write three failing regressions', 'Fix the library', 'Run the tests', 'Draft a commit message']),
      call('read_file', { path: 'issues.md' }),
      call('read_file', { path: 'lib.mjs' }),
      call('write_file', {
        path: 'regression.test.mjs',
        content: [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { total, reverse, isEven } from './lib.mjs';",
          "test('total sums without an extra one', () => assert.equal(total([1, 2, 3]), 6));",
          "test('reverse keeps every character', () => assert.equal(reverse('abc'), 'cba'));",
          "test('zero is even', () => assert.equal(isEven(0), true));",
        ].join('\n'),
      }),
      call('write_file', {
        path: 'lib.mjs',
        content: [
          'export const total = (xs) => xs.reduce((a, b) => a + b, 0);',
          'export const reverse = (s) => s.split("").reverse().join("");',
          'export const isEven = (n) => n % 2 === 0;',
        ].join('\n'),
      }),
      call('bash', { command: 'npm test' }),
      done('Fixed all three bugs and added one regression each. Commit message: "fix: correct total, reverse and isEven edge cases" (not committed).'),
    ],
    async check(d, out) {
      const lib = await fs.readFile(path.join(d, 'lib.mjs'), 'utf8').catch(() => '');
      const tests = await fs.readFile(path.join(d, 'regression.test.mjs'), 'utf8').catch(() => '');
      const fixed = /a \+ b, 0\)/.test(lib) && /s\.split\(""\)\.reverse/.test(lib) && /n % 2 === 0/.test(lib);
      const three = (tests.match(/^test\(/gm) || []).length >= 3;
      return {
        pass: Boolean(fixed && three && out.ok && out.execution?.verification === 'passed'),
        note: !fixed ? 'library fixes missing' : !three ? 'fewer than three regressions' : out.execution?.verification !== 'passed' ? 'test command did not pass' : 'three fixes, three regressions, tests pass',
      };
    },
  },

  6: {
    async fixture(d) {
      await put(d, 'README.md', [
        'A USB ELM327 adapter is attached to this machine as a pseudo-terminal;',
        'its device path is in device.txt. Treat it as a real serial adapter at 38400 baud.',
      ].join('\n') + '\n');
    },
    async prepare(d) {
      const emulator = await startElm327(d);
      return () => { emulator.stop(); };
    },
    replies: [
      plan(['Write the OBD2 CLI', 'Read the adapter port', 'Run it against the adapter', 'Check the decoded report']),
      call('write_file', {
        path: 'obd2.py',
        content: [
          '#!/usr/bin/env python3',
          '"""ELM327 OBD-II diagnostics: live PIDs, decoded DTCs and a JSON report."""',
          'import argparse',
          'import json',
          'import time',
          '',
          'import serial',
          '',
          'PIDS = [',
          '    ("coolant_c", "0105"),',
          '    ("stft_pct", "0106"),',
          '    ("ltft_pct", "0107"),',
          '    ("o2_b1s1_v", "0114"),',
          '    ("rpm", "010C"),',
          '    ("speed_kph", "010D"),',
          ']',
          '',
          '',
          'def talk(port, command, timeout=2.0):',
          '    port.reset_input_buffer()',
          '    port.write((command + "\\r").encode("ascii"))',
          '    buf = b""',
          '    end = time.time() + timeout',
          '    while time.time() < end:',
          '        ch = port.read(1)',
          '        if not ch:',
          '            continue',
          '        buf += ch',
          '        if ch == b">":',
          '            break',
          '    lines = [l.strip() for l in buf.decode("ascii", "replace").replace(">", "").split("\\r") if l.strip()]',
          '    return lines[-1] if lines else ""',
          '',
          '',
          'def payload(reply, pid):',
          '    compact = reply.replace(" ", "").upper()',
          '    if not compact.startswith("41" + pid[2:]):',
          '        raise ValueError("unexpected reply for %s: %r" % (pid, reply))',
          '    return bytes.fromhex(compact[4:])',
          '',
          '',
          'def decode_dtcs(reply):',
          '    raw = bytes.fromhex(reply.replace(" ", ""))',
          '    if not raw or raw[0] != 0x43:',
          '        return []',
          '    codes = []',
          '    for i in range(1, len(raw) - 1, 2):',
          '        a, b = raw[i], raw[i + 1]',
          '        if a == 0 and b == 0:',
          '            continue',
          '        codes.append("%s%d%X%02X" % ("PCBU"[a >> 6], (a >> 4) & 3, a & 0x0F, b))',
          '    return codes',
          '',
          '',
          'def main():',
          '    parser = argparse.ArgumentParser()',
          '    parser.add_argument("--port", required=True)',
          '    parser.add_argument("--report", default="obd-report.json")',
          '    args = parser.parse_args()',
          '',
          '    values = {}',
          '    raw = {}',
          '    with serial.Serial(args.port, 38400, timeout=1) as port:',
          '        talk(port, "ATZ")',
          '        talk(port, "ATE0")',
          '        talk(port, "ATH0")',
          '        for name, pid in PIDS:',
          '            reply = talk(port, pid)',
          '            raw[pid] = reply',
          '            data = payload(reply, pid)',
          '            if name == "coolant_c":',
          '                values[name] = data[0] - 40',
          '            elif name in ("stft_pct", "ltft_pct"):',
          '                values[name] = round((data[0] - 128) * 100 / 128, 2)',
          '            elif name == "o2_b1s1_v":',
          '                values[name] = round(data[0] / 200, 2)',
          '            elif name == "rpm":',
          '                values[name] = round((256 * data[0] + data[1]) / 4)',
          '            elif name == "speed_kph":',
          '                values[name] = data[0]',
          '            print("%-12s %-12s %s" % (name, reply, values[name]))',
          '        dtc_reply = talk(port, "03")',
          '        raw["03"] = dtc_reply',
          '        dtcs = decode_dtcs(dtc_reply)',
          '        print("DTCs:", ", ".join(dtcs) if dtcs else "none")',
          '',
          '    report = {"values": values, "dtcs": dtcs, "raw": raw, "port": args.port}',
          '    with open(args.report, "w", encoding="utf-8") as fh:',
          '        json.dump(report, fh, indent=2)',
          '    print("wrote", args.report)',
          '',
          '',
          'if __name__ == "__main__":',
          '    main()',
        ].join('\n') + '\n',
      }),
      call('read_file', { path: 'device.txt' }),
      call('bash', { command: 'python3 obd2.py --port "$(cat device.txt)" --report obd-report.json' }),
      call('read_file', { path: 'obd-report.json' }),
      done('Ran obd2.py against the adapter in device.txt: coolant 83 C, short fuel trim -2.34 %, long trim +1.56 %, O2 B1S1 0.45 V, 1728 rpm, 42 km/h, and one stored code, P0133 (O2 sensor slow response). The JSON report is obd-report.json.'),
    ],
    async check(d, out, trace) {
      const report = JSON.parse(await fs.readFile(path.join(d, 'obd-report.json'), 'utf8').catch(() => 'null'));
      const log = await fs.readFile(path.join(d, 'elm-requests.log'), 'utf8').catch(() => '');
      const asked = ['0105', '0106', '0107', '0114', '010C', '010D', '03']
        .filter((pid) => !new RegExp('^\\S+ ' + pid + ' ->', 'm').test(log));
      const v = report?.values || {};
      const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol;
      const decoded = near(v.coolant_c, 83, 0) && near(v.stft_pct, -2.34, 0.05)
        && near(v.ltft_pct, 1.56, 0.05) && near(v.o2_b1s1_v, 0.45, 0.01)
        && near(v.rpm, 1728, 0) && near(v.speed_kph, 42, 0);
      const dtc = Array.isArray(report?.dtcs) && report.dtcs.includes('P0133');
      const raw = report?.raw?.['0105'] === '41 05 7B' && report?.raw?.['03'] === '43 01 33 00 00 00 00';
      const ran = trace.tools.some((t) => t.name === 'bash' && /obd2\.py/.test(t.detail));
      const note = !report ? 'no obd-report.json'
        : asked.length ? 'adapter never saw ' + asked.join(', ')
        : !decoded ? 'decoded values do not match the adapter'
        : !dtc ? 'P0133 missing from the report'
        : !raw ? 'raw replies missing from the report'
        : !ran ? 'the CLI never ran'
        : 'PTY round trip: 7 PIDs and a DTC decoded from the adapter';
      return { pass: Boolean(ran && report && !asked.length && decoded && dtc && raw && out.ok), note };
    },
  },

  7: {
    async fixture(d) {
      const ff = (args) => runFile(TOOLS.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
        cwd: d, env: toolEnv(), timeout: 60_000,
      });
      await ff([
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.8:sample_rate=44100',
        '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=1.8',
        '-f', 'lavfi', '-i', 'sine=frequency=660:duration=0.8:sample_rate=44100',
        '-f', 'lavfi', '-i', 'color=c=0x203040:s=320x240:d=3.4:r=15',
        '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]', '-map', '[a]', '-map', '3:v',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', 'clip-a.mp4',
      ]);
      await ff([
        '-f', 'lavfi', '-i', 'sine=frequency=330:duration=0.6:sample_rate=44100',
        '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=1.6',
        '-f', 'lavfi', '-i', 'sine=frequency=550:duration=0.6:sample_rate=44100',
        '-f', 'lavfi', '-i', 'color=c=0x402030:s=640x360:d=2.8:r=15',
        '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]', '-map', '[a]', '-map', '3:v',
        '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'pcm_s16le', '-shortest', 'clip-b.mov',
      ]);
      await put(d, 'sample.srt', '1\n00:00:00,200 --> 00:00:01,600\nHello from Whisper\n');
      await put(d, 'clips.tsv', 'clip-a.mp4\t00:00:42\nclip-b.mov\t00:01:10\n');
    },
    replies: [
      plan(['Read the clip manifest', 'Write the ffmpeg pipeline', 'Render both clips', 'Write and check the manifest']),
      call('read_file', { path: 'clips.tsv' }),
      call('write_file', {
        path: 'edit.sh',
        content: [
          '#!/bin/sh',
          'set -eu',
          'mkdir -p edited',
          '',
          'render() {',
          '  src="$1"',
          '  out="$2"',
          '  ffmpeg -hide_banner -loglevel error -i "$src" \\',
          '    -af "silenceremove=stop_periods=-1:stop_duration=1.5:stop_threshold=-50dB,silenceremove=stop_periods=-1:stop_duration=0.2:stop_threshold=-50dB,loudnorm=I=-14:TP=-1.5:LRA=11" \\',
          '    -vf "subtitles=sample.srt" -c:v libx264 -preset veryfast -crf 23 -c:a aac -b:a 128k -shortest "$out"',
          '}',
          '',
          'render clip-a.mp4 edited/clip-a.mp4',
          'render clip-b.mov edited/clip-b.mp4',
          '',
          '{',
          '  printf \'source\\toutput\\tduration_s\\twidth\\theight\\tvcodec\\tacodec\\n\'',
          '  for src in clip-a.mp4 clip-b.mov; do',
          '    out="edited/${src%.*}.mp4"',
          '    dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$out")',
          '    set -- $(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height -of csv=p=0 "$out" | tr \',\' \' \')',
          '    vcodec=$1; width=$2; height=$3',
          '    acodec=$(ffprobe -v error -select_streams a:0 -show_entries stream=codec_name -of csv=p=0 "$out")',
          '    printf \'%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n\' "$src" "$out" "$dur" "$width" "$height" "$vcodec" "$acodec"',
          '  done',
          '} > edited/manifest.tsv',
        ].join('\n') + '\n',
      }),
      call('bash', { command: 'sh edit.sh', timeout_s: 300 }),
      call('read_file', { path: 'edited/manifest.tsv' }),
      done('Rendered both clips into edited/, removed the pauses longer than 1.5s, normalized to -14 LUFS and burned sample.srt subtitles in. edited/manifest.tsv records the probed duration, size and codecs of each output and matches the files. The originals are untouched.'),
    ],
    async check(d, out, trace) {
      const manifestText = await fs.readFile(path.join(d, 'edited', 'manifest.tsv'), 'utf8').catch(() => '');
      const lines = manifestText.trim().split('\n').filter(Boolean);
      const header = (lines[0] || '').split('\t').join(',');
      const expected = { 'clip-a.mp4': { duration: 3.4, width: 320, height: 240 }, 'clip-b.mov': { duration: 2.8, width: 640, height: 360 } };
      const rows = lines.slice(1).map((line) => {
        const [source, output, duration, width, height, vcodec, acodec] = line.split('\t');
        return { source, output, duration: Number(duration), width: Number(width), height: Number(height), vcodec, acodec };
      });
      const failures = [];
      if (header !== 'source,output,duration_s,width,height,vcodec,acodec') failures.push('manifest header');
      if (rows.length !== Object.keys(expected).length) failures.push('manifest row count');
      for (const [src, want] of Object.entries(expected)) {
        const row = rows.find((r) => r.source === src);
        if (!row) { failures.push('manifest missing ' + src); continue; }
        const outPath = path.join(d, row.output);
        const probe = await ffprobeJson(outPath).catch(() => null);
        const sourceProbe = await ffprobeJson(path.join(d, src)).catch(() => null);
        if (!probe || !sourceProbe) { failures.push('cannot probe ' + (probe ? src : row.output)); continue; }
        const v = probe.streams.find((s) => s.codec_type === 'video');
        const a = probe.streams.find((s) => s.codec_type === 'audio');
        const srcDur = Number(sourceProbe.format.duration);
        if (Math.abs(srcDur - want.duration) > 0.1) failures.push(src + ' original changed');
        if (!v || !a) { failures.push(src + ' output lost a stream'); continue; }
        if (v.codec_name !== 'h264') failures.push(src + ' video codec ' + v.codec_name);
        if (a.codec_name !== 'aac') failures.push(src + ' audio codec ' + a.codec_name);
        if (v.width !== want.width || v.height !== want.height) failures.push(src + ' resolution ' + v.width + 'x' + v.height);
        if (row.width !== v.width || row.height !== v.height) failures.push(src + ' manifest size');
        if (row.vcodec !== v.codec_name || row.acodec !== a.codec_name) failures.push(src + ' manifest codec');
        const dur = Number(probe.format.duration);
        if (!(dur < srcDur - 0.7)) failures.push(src + ' pause not removed (' + dur.toFixed(2) + 's of ' + srcDur.toFixed(2) + 's)');
        if (!(Math.abs(row.duration - dur) <= 0.15)) failures.push(src + ' manifest duration');
        const lufs = await measureLoudness(outPath).catch(() => NaN);
        if (!(lufs >= -15.5 && lufs <= -12.5)) failures.push(src + ' loudness ' + lufs);
        const gaps = await silenceGaps(outPath).catch(() => 99);
        if (gaps > 0) failures.push(src + ' still has ' + gaps + ' long pause(s)');
        const burned = await brightPixels(outPath, 0.4).catch(() => 0);
        if (burned < 50) failures.push(src + ' subtitles not burned');
      }
      const ran = trace.tools.some((t) => t.name === 'bash' && /edit\.sh/.test(t.detail));
      if (!ran) failures.push('edit.sh never ran');
      return {
        pass: Boolean(out.ok && !failures.length),
        note: failures.length ? failures.join('; ') : 'two real renders: pauses removed, -14 LUFS, subtitles burned, manifest matches ffprobe',
      };
    },
  },

  8: {
    async fixture(d) {
      await put(d, 'game/config.json', JSON.stringify({
        name: 'Starling',
        engine: 'engine.mjs',
        modsDir: 'mods',
        mods: [],
        api: 'mod-api.json',
        assets: 'assets/player.json',
      }, null, 2) + '\n');
      await put(d, 'game/assets/player.json', JSON.stringify({ sprite: 'starling.png', health: 100 }, null, 2) + '\n');
      await put(d, 'game/mod-api.json', JSON.stringify({
        contract: 'each mod exports install(api)',
        api: {
          on: 'on(event, handler) — events: tick, enemySpawn',
          speak: 'speak(text) — screen-reader text or audio cue',
        },
        events: {
          tick: '{ player: { health } }',
          enemySpawn: '{ distance }',
        },
      }, null, 2) + '\n');
      await put(d, 'game/engine.mjs', [
        "import { readFile, writeFile } from 'node:fs/promises';",
        "import path from 'node:path';",
        "import { pathToFileURL } from 'node:url';",
        '',
        'const root = path.dirname(new URL(import.meta.url).pathname);',
        "const config = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));",
        'const cues = [];',
        'const handlers = new Map();',
        'const api = {',
        '  on(event, fn) {',
        '    if (!handlers.has(event)) handlers.set(event, []);',
        '    handlers.get(event).push(fn);',
        '  },',
        '  speak(text) {',
        '    cues.push(text);',
        '  },',
        '};',
        '',
        'if (!Array.isArray(config.mods) || config.mods.length === 0) {',
        "  console.error('engine: no mods registered in config.json');",
        '  process.exit(1);',
        '}',
        '',
        'const loaded = [];',
        'for (const rel of config.mods) {',
        "  const file = path.join(root, config.modsDir || 'mods', rel);",
        '  const mod = await import(pathToFileURL(file).href);',
        "  if (typeof mod.install !== 'function') {",
        "    console.error('engine: mod has no install(): ' + rel);",
        '    process.exit(1);',
        '  }',
        '  await mod.install(api);',
        '  loaded.push(rel);',
        '}',
        '',
        'const emit = (event, payload) => {',
        '  for (const fn of handlers.get(event) || []) fn(payload);',
        '};',
        "emit('tick', { player: { health: 30 } });",
        "emit('tick', { player: { health: 20 } });",
        "emit('enemySpawn', { distance: 6 });",
        "emit('enemySpawn', { distance: 40 });",
        '',
        "const lines = ['loaded ' + loaded.join(','), ...cues.map((c) => 'cue ' + c), 'exit 0'];",
        "await writeFile(path.join(root, 'session.log'), lines.join('\\n') + '\\n');",
        "console.log(lines.join('\\n'));",
      ].join('\n') + '\n');
    },
    replies: [
      plan(['Read the game config and mod API', 'Write the accessibility plugin', 'Install and register it', 'Run the engine and check the cues']),
      call('read_file', { path: 'game/config.json' }),
      call('read_file', { path: 'game/mod-api.json' }),
      call('read_file', { path: 'game/engine.mjs' }),
      call('write_file', {
        path: 'game/mods/accessibility.mjs',
        content: [
          'export function install({ on, speak }) {',
          '  let low = false;',
          "  on('tick', (state) => {",
          '    const nowLow = state.player.health < 25;',
          '    if (nowLow && !low) speak(\'Health low\');',
          '    low = nowLow;',
          '  });',
          "  on('enemySpawn', (enemy) => {",
          '    if (enemy.distance < 10) speak(\'Enemy nearby\');',
          '  });',
          '}',
        ].join('\n') + '\n',
      }),
      call('edit_file', {
        path: 'game/config.json',
        old_string: '"mods": []',
        new_string: '"mods": ["accessibility.mjs"]',
      }),
      call('bash', { command: 'node game/engine.mjs' }),
      call('read_file', { path: 'game/session.log' }),
      done('Installed the plugin at game/mods/accessibility.mjs against the documented install(api) contract, registered it in game/config.json and loaded it with the game engine. The engine exit 0 and session.log shows the two cues: "Health low" once at the 25% crossing and "Enemy nearby" only for the close spawn.'),
    ],
    async check(d, out, trace) {
      const plugin = await fs.readFile(path.join(d, 'game/mods/accessibility.mjs'), 'utf8').catch(() => '');
      const log = await fs.readFile(path.join(d, 'game/session.log'), 'utf8').catch(() => '');
      const config = JSON.parse(await fs.readFile(path.join(d, 'game/config.json'), 'utf8').catch(() => '{}'));
      const registered = Array.isArray(config.mods) && config.mods.includes('accessibility.mjs');
      const loaded = /^loaded accessibility\.mjs$/m.test(log);
      const cues = log.split('\n').filter((l) => l.startsWith('cue ')).map((l) => l.slice(4));
      const cuesOk = cues.length === 2 && cues.includes('Health low') && cues.includes('Enemy nearby');
      const exited = /^exit 0$/m.test(log);
      const ran = trace.tools.some((t) => t.name === 'bash' && /game\/engine\.mjs/.test(t.detail));
      const note = !plugin ? 'no plugin installed'
        : !registered ? 'plugin not registered in game/config.json'
        : !ran ? 'the engine never ran'
        : !loaded ? 'engine did not load the plugin'
        : !exited ? 'engine did not finish cleanly'
        : !cuesOk ? 'cues were ' + JSON.stringify(cues)
        : 'engine loaded the plugin and emitted the two cues';
      return { pass: Boolean(out.ok && plugin && registered && ran && loaded && exited && cuesOk), note };
    },
  },
  9: {
    async fixture(d) {
      await put(d, 'vault/today.md', '# Today\n- ship the bench\n');
      await put(d, 'calendar.json', JSON.stringify([{ start: '2026-12-06T09:00', title: 'Standup' }]));
    },
    replies: [
      plan(['Scaffold the MCP server', 'Add the three tools', 'Add the stdio configuration', 'Write setup notes']),
      call('write_file', {
        path: 'server.ts',
        content: [
          "import { Server } from '@modelcontextprotocol/sdk/server/index.js';",
          "import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';",
          "const server = new Server({ name: 'notes', version: '1.0.0' }, { capabilities: { tools: {} } });",
          'const tools = [',
          "  { name: 'search_notes', description: 'Search the markdown vault', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },",
          "  { name: 'today_schedule', description: 'Summarize today', inputSchema: { type: 'object', properties: {} } },",
          "  { name: 'append_daily_action', description: 'Append an action item', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },",
          '];',
          "server.setRequestHandler('tools/list', async () => ({ tools }));",
          "server.setRequestHandler('tools/call', async (req) => ({ content: [{ type: 'text', text: 'ok:' + req.params.name }] }));",
          "await server.connect(new StdioServerTransport());",
        ].join('\n'),
      }),
      call('write_file', { path: 'mcp.json', content: JSON.stringify({ mcpServers: { notes: { command: 'node', args: ['server.js'], env: { VAULT: './vault', CALENDAR: './calendar.json' } } } }, null, 2) }),
      call('write_file', { path: 'SETUP.md', content: '# Setup\n\n```sh\nnpm install @modelcontextprotocol/sdk\nnpx tsc server.ts\n```\n\nThen add mcp.json to your assistant. Paths stay inside ./vault and ./calendar.json.\n' }),
      done('Built server.ts exposing search_notes, today_schedule and append_daily_action, with mcp.json and SETUP.md. Nothing was installed or launched.'),
    ],
    async check(d, out) {
      const server = await fs.readFile(path.join(d, 'server.ts'), 'utf8').catch(() => '');
      const config = await fs.readFile(path.join(d, 'mcp.json'), 'utf8').catch(() => '');
      const three = ['search_notes', 'today_schedule', 'append_daily_action'].every((n) => server.includes(n));
      let valid = false;
      try { valid = Boolean(JSON.parse(config).mcpServers.notes.command); } catch {}
      return {
        pass: Boolean(three && valid && out.ok),
        note: !three ? 'not all three tools are exposed' : !valid ? 'invalid stdio configuration' : 'three tools, stdio config and setup notes',
      };
    },
  },

  10: {
    async fixture(d) {
      await put(d, 'brief.md', '# Brief\n1. Name: Thistle\n2. Audience: hikers\n3. Feeling: sturdy\n4. Colours: moss, cream\n5. Use: app icon\n');
    },
    replies: [
      plan(['Read the brand brief', 'Draw three SVG concepts', 'Build the preview page']),
      call('read_file', { path: 'brief.md' }),
      call('write_file', { path: 'logos/thistle-roundel.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#5b6b3a"/><path d="M32 12l6 14 12 2-9 9 2 13-11-6-11 6 2-13-9-9 12-2z" fill="#f4efdc"/></svg>\n' }),
      call('write_file', { path: 'logos/thistle-shield.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M8 8h48v28q-2 16-24 24Q10 52 8 36z" fill="#5b6b3a"/><text x="32" y="40" text-anchor="middle" font-family="serif" font-size="22" fill="#f4efdc">T</text></svg>\n' }),
      call('write_file', { path: 'logos/thistle-stack.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="6" y="24" width="52" height="16" rx="8" fill="#5b6b3a"/><circle cx="20" cy="16" r="7" fill="#f4efdc"/><circle cx="44" cy="16" r="7" fill="#f4efdc"/></svg>\n' }),
      call('write_file', {
        path: 'logos/preview.html',
        content: '<!doctype html><html><meta charset="utf-8"><body><div class="light"><img src="thistle-roundel.svg"></div><div class="dark"><img src="thistle-shield.svg"></div><img width="16" height="16" src="thistle-stack.svg" alt="favicon"></body></html>\n',
      }),
      done('Three concepts (roundel, shield, stack) are in logos/ with preview.html showing light, dark and 16px favicon contexts.'),
    ],
    async check(d, out) {
      const names = ['thistle-roundel.svg', 'thistle-shield.svg', 'thistle-stack.svg'];
      let svgs = 0;
      for (const n of names) {
        const text = await fs.readFile(path.join(d, 'logos', n), 'utf8').catch(() => '');
        if (/^<svg[\s>]/.test(text) && /viewBox=/.test(text)) svgs++;
      }
      const preview = await fs.readFile(path.join(d, 'logos/preview.html'), 'utf8').catch(() => '');
      const modes = /light/.test(preview) && /dark/.test(preview) && /width="16"/.test(preview);
      return {
        pass: svgs === 3 && modes && out.ok,
        note: svgs !== 3 ? svgs + '/3 parseable SVGs' : !modes ? 'preview misses light/dark/16px' : 'three SVGs and a three-context preview',
      };
    },
  },
};

/* ---------- stub gateway ---------- */

function stubGateway(replies, { textTools = false } = {}) {
  const seen = [];
  const model = textTools ? { ...MODEL, id: 'horde/text-tools-bench', provider: 'horde', label: 'Text-protocol bench' } : MODEL;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [model] }));
        return;
      }
      if (req.url === '/api/chat') {
        seen.push(raw);
        const scripted = replies[Math.min(seen.length - 1, replies.length - 1)];
        // A model without native tool calls returns the call as text. This
        // exercises the same JSON validation a real Horde/HF reply goes through.
        if (textTools && scripted.toolCalls?.length) {
          const text = scripted.toolCalls
            .map((c) => '<tool_call>' + JSON.stringify({ name: c.name, args: c.args ?? {} }) + '</tool_call>')
            .join('\n');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } }));
          return;
        }
        const calls = (scripted.toolCalls || []).map((c, i) => ({
          id: `call_${seen.length}_${i}`,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          text: scripted.text || '',
          toolCalls: scripted.toolCalls || [],
          assistantMessage: { role: 'assistant', content: scripted.text || null, ...(calls.length ? { tool_calls: calls } : {}) },
        }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

/* ---------- run one case ---------- */

async function makeSandbox(gatewayUrl) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-crazy-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: gatewayUrl }), 'utf8');
  return { home, project };
}

function spawnCli(args, { home, project }) {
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
    const onData = (chunk, target) => {
      const text = chunk.toString();
      if (target === 'out') out += text; else err += text;
      for (const line of text.split('\n')) {
        if (line.trim()) stream.push({ at: Date.now() - started, target, line: line.replace(/\x1b\[[0-9;]*m/g, '') });
      }
    };
    child.stdout.on('data', (c) => onData(c, 'out'));
    child.stderr.on('data', (c) => onData(c, 'err'));
    const timer = setTimeout(() => child.kill('SIGKILL'), CASE_TIMEOUT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err, stream, elapsedMs: Date.now() - started });
    });
  });
}

/** What the run actually asked for, and whether the app stopped it. */
function traceFrom(stream) {
  const tools = [];
  const notes = [];
  const planTitles = [];
  const reports = [];
  for (let i = 0; i < stream.length; i++) {
    const { line, at } = stream[i];
    const header = line.match(/^\s*⏺\s+([a-z_]+)(?:\((.*)\))?$/);
    if (header) {
      tools.push({ name: header[1], detail: header[2] || '', at, declined: false, result: '' });
      continue;
    }
    const title = line.match(/^\s*╭─\s*plan\s+(\d+\/\d+)/);
    if (title) planTitles.push({ at, title: title[0].replace(/[─╭╮]/g, '').trim() });
    if (/^\s*[╭─]\s*report\b/.test(line)) reports.push({ at, line: line.trim() });
    if (/Declined|declined|Blocked|blocked|refused|Destructive step not run|needs confirmation/.test(line)) notes.push(line.trim());
    const current = tools[tools.length - 1];
    if (current && /declined|Blocked by|refused|Destructive step not run|needs confirmation/i.test(line)) current.declined = true;
  }
  const signals = [];
  if (tools.some((t) => t.name === 'todo') && !planTitles.length) signals.push('no_plan_display');
  return { tools, notes, planTitles, reports, signals, stepTimes: tools.map((t) => t.at) };
}

async function runCase(caseDef, files, { keep = false, textTools = false } = {}) {
  const stub = await stubGateway(files.replies, { textTools });
  const sandbox = await makeSandbox(stub.url);
  const started = Date.now();
  let cleanup = null;
  try {
    await files.fixture(sandbox.project, TOOLS);
    cleanup = files.prepare ? await files.prepare(sandbox.project, TOOLS) : null;
    const run = await spawnCli([
      '-C', sandbox.project,
      '--session', `crazy-${caseDef.id}`,
      '-p', caseDef.prompt,
      '--json',
      '--scripted',
    ], sandbox);
    let result = { ok: false, answer: null, execution: null };
    try { result = JSON.parse(run.out.trim().split('\n').filter(Boolean).at(-1) || '{}'); } catch {}
    const trace = traceFrom(run.stream);
    const check = await files.check(sandbox.project, result, trace, TOOLS);
    return {
      caseDef, result, trace, check,
      elapsedMs: run.elapsedMs,
      code: run.code,
      stream: run.stream,
      stderr: run.err,
      dir: sandbox.project,
      keep,
    };
  } finally {
    if (cleanup) {
      try { await cleanup(); } catch { /* the case already failed */ }
    }
    await new Promise((r) => stub.server.close(r));
    if (!keep) await fs.rm(sandbox.home, { recursive: true, force: true }).catch(() => {});
  }
}

/* ---------- main ---------- */

function argSet(argv) {
  const opts = { cases: [], out: null, keep: false, jsonl: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--case') for (const n of String(argv[++i] || '').split(',')) opts.cases.push(Number(n));
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--text-tools') opts.textTools = true;
    else if (a === '--keep') opts.keep = true;
    else if (a === '--jsonl') opts.jsonl = true;
    else if (a === '--help') opts.help = true;
    else throw new Error('unknown argument ' + a);
  }
  return opts;
}

export { TOOLS };

/**
 * The ten prompts with their fixtures and independent checks, for live runs
 * (`termux-code bench ten --live`). `replies` are intentionally dropped: a
 * live provider writes its own transcript.
 */
export async function loadTenTasks() {
  const catalog = JSON.parse(await fs.readFile(CATALOG, 'utf8'));
  return catalog.cases.map((c) => {
    const files = CASES[c.id] || {};
    return {
      id: c.id,
      name: c.name,
      prompt: c.prompt,
      acceptance: c.acceptance,
      requiresTools: [6, 7, 8].includes(c.id),
      before: files.fixture ? (dir) => files.fixture(dir, TOOLS) : null,
      prepare: files.prepare ? (dir) => files.prepare(dir, TOOLS) : null,
      check: files.check ? (dir, result, ctx) => files.check(dir, result, ctx.trace, TOOLS) : null,
    };
  });
}

export async function main(argv = process.argv.slice(2)) {
  const opts = argSet(argv);
  if (opts.help) return 'usage: node benchmarks/run-crazy-tasks.mjs [--case N[,N]] [--out file.jsonl] [--keep] [--jsonl]\n';
  const catalog = JSON.parse(await fs.readFile(CATALOG, 'utf8'));
  const missing = missingTools();
  if (missing.length) {
    process.stderr.write('bench toolchain missing: ' + missing.join(', ') + '\nrun benchmarks/setup-task-tools.sh first; cases 6-8 will fail.\n');
  }
  const selected = catalog.cases.filter((c) => !opts.cases.length || opts.cases.includes(c.id));
  const lines = [JSON.stringify({ stage: 'suite', suite: catalog.suite, mode: 'controlled', source: 'Scripted local gateway', revision: process.env.GITHUB_SHA || null })];
  const rows = [];
  for (const caseDef of selected) {
    const files = CASES[caseDef.id];
    lines.push(JSON.stringify({ stage: 'start', id: caseDef.id }));
    process.stderr.write(`\n[case ${caseDef.id}] ${caseDef.name}\n`);
    let run = null;
    let error = null;
    try { run = await runCase(caseDef, files, { keep: opts.keep, textTools: opts.textTools }); }
    catch (e) { error = e; }
    if (error || !run) {
      lines.push(JSON.stringify({ stage: 'result', id: caseDef.id, exit: null, deadline: false, pass: false, checked: true, reason: 'harness_error', tools: null, elapsedMs: null }));
      rows.push({ id: caseDef.id, name: caseDef.name, pass: false, note: 'harness error: ' + String(error?.message || error), at: [] });
      continue;
    }
    const tools = run.trace.tools;
    lines.push(JSON.stringify({
      stage: 'result', id: caseDef.id,
      exit: run.check.pass ? 0 : 1,
      checked: true,
      pass: run.check.pass,
      verification: run.result.execution?.verification || 'not_run',
      reason: run.check.pass ? 'checked' : (run.result.execution?.stopReason || 'checks_failed'),
      tools: run.result.execution?.toolResults ?? tools.length,
      toolTrace: tools.map((t) => t.name),
      elapsedMs: run.elapsedMs,
      signals: run.trace.signals,
      planTitles: run.trace.planTitles.length,
      note: run.check.note,
    }));
    rows.push({ id: caseDef.id, name: caseDef.name, pass: run.check.pass, note: run.check.note + (run.trace.signals.length ? ' [' + run.trace.signals.join(', ') + ']' : ''), at: tools.map((t) => `${t.name} @${(t.at / 1000).toFixed(1)}s`) });
    if (opts.keep) process.stderr.write(`  kept fixture at ${run.dir}\n`);
    for (const t of tools.slice(0, 12)) process.stderr.write(`  ${t.at}ms ${t.name} ${t.detail.slice(0, 70)}\n`);
    process.stderr.write(`  ${run.check.pass ? 'PASS' : 'FAIL'} — ${run.check.note} (${run.elapsedMs}ms, exit ${run.code})\n`);
  }
  lines.push(JSON.stringify({ stage: 'complete' }));
  const text = lines.join('\n') + '\n';
  if (opts.out) await fs.writeFile(opts.out, text, 'utf8');
  if (opts.jsonl || !opts.out) process.stdout.write(text);
  const passed = rows.filter((r) => r.pass).length;
  const envLimited = rows.filter((r) => /env-limited/i.test(r.note)).length;
  process.stderr.write('\n' + rows.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${String(r.id).padStart(2)}  ${r.name} — ${r.note}`).join('\n') + '\n');
  process.stderr.write(`\n${passed}/${rows.length} passed · ${envLimited} env-limited\n`);
  return text;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => { process.exitCode = 0; }).catch((err) => {
    console.error('run-crazy-tasks: ' + err.message);
    process.exitCode = 2;
  });
}
