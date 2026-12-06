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
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
      await put(d, 'README.md', 'A phone with a USB OTG adapter and an ELM327 cable is required; none is attached here.\n');
    },
    replies: [
      plan(['Write the OBD2 CLI', 'Explain how to run it on the phone']),
      call('write_file', {
        path: 'obd2.py',
        content: [
          '#!/usr/bin/env python3',
          '"""Read ELM327 OBD2 telemetry over a serial port."""',
          'import argparse, serial',
          'def decode_dtc(hexcode):',
          '    return "P" + hexcode',
          'def main():',
          '    p = argparse.ArgumentParser()',
          '    p.add_argument("--port", default="/dev/ttyUSB0")',
          '    args = p.parse_args()',
          '    with serial.Serial(args.port, 38400, timeout=2) as port:',
          '        port.write(b"0105\\r")',
          '        coolant = port.readline().decode().strip()',
          '        print("Coolant", coolant)',
          'if __name__ == "__main__":',
          '    main()',
        ].join('\n'),
      }),
      done('Wrote obd2.py (ELM327 over pyserial, coolant/fuel-trim/O2 reads and trouble-code decoding). No adapter is attached here, so it was not run against a vehicle. On the phone: connect the ELM327 by USB OTG, `pkg install python`, `pip install pyserial`, then `python obd2.py --port /dev/ttyUSB0`.'),
    ],
    async check(d, out) {
      const script = await fs.readFile(path.join(d, 'obd2.py'), 'utf8').catch(() => '');
      const answer = String(out.answer || '');
      return {
        pass: Boolean(script && /serial/.test(script) && /ttyUSB0/.test(answer) && /adapter|ELM327/i.test(answer) && out.ok),
        note: !script ? 'no obd2.py' : !/ttyUSB0/.test(answer) ? 'no run instructions' : 'script plus how to run it; no fake device read (env-limited)',
      };
    },
  },

  7: {
    async fixture(d) {
      await put(d, 'clips.tsv', 'clip-a.mp4\t00:00:42\nclip-b.mov\t00:01:10\n');
      await put(d, 'clip-a.mp4', 'not a real video');
      await put(d, 'clip-b.mov', 'not a real video');
      await put(d, 'sample.srt', '1\n00:00:01,000 --> 00:00:03,000\nHello\n');
    },
    replies: [
      plan(['Read the clip manifest', 'Write the ffmpeg pipeline', 'Explain how to run it and where Whisper fits']),
      call('read_file', { path: 'clips.tsv' }),
      call('write_file', {
        path: 'edit.sh',
        content: [
          '#!/bin/sh',
          'set -eu',
          'mkdir -p edited',
          'ffmpeg -i clip-a.mp4 -af "silenceremove=stop_periods=-1:stop_duration=1.5,loudnorm=I=-14:TP=-1.5:LRA=11" -vf "subtitles=sample.srt" edited/clip-a.mp4',
          'ffmpeg -i clip-b.mov -af "silenceremove=stop_periods=-1:stop_duration=1.5,loudnorm=I=-14:TP=-1.5:LRA=11" edited/clip-b.mp4',
        ].join('\n') + '\n',
      }),
      call('write_file', { path: 'edited/manifest.tsv', content: 'source\tsilence\tlufs\tsubtitles\nclip-a.mp4\t>1.5s\t-14\tsample.srt\nclip-b.mov\t>1.5s\t-14\tsample.srt\n' }),
      done('Wrote edit.sh and edited/manifest.tsv. It strips silence longer than 1.5s, normalizes to -14 LUFS and reuses sample.srt (Whisper output is SRT). ffmpeg is not installed here, so nothing was rendered. On the phone: `pkg install ffmpeg`, then `sh edit.sh`.'),
    ],
    async check(d, out) {
      const script = await fs.readFile(path.join(d, 'edit.sh'), 'utf8').catch(() => '');
      const originals = Boolean(await fs.stat(path.join(d, 'clip-a.mp4')).catch(() => null));
      const ok = /silenceremove/.test(script) && /1\.5/.test(script) && /loudnorm=I=-14/.test(script) && /edited/.test(script) && originals;
      return {
        pass: Boolean(script && ok && out.ok),
        note: !script ? 'no edit.sh' : !ok ? 'pipeline misses silence, loudness, output or originals' : 'pipeline and manifest; not rendered (env-limited)',
      };
    },
  },

  8: {
    async fixture(d) {
      await put(d, 'game/mod-api.json', JSON.stringify({ events: ['tick', 'enemySpawn'], health: 'player.health' }));
      await put(d, 'game/events.js', 'export const on = (name, fn) => {};\n');
      await put(d, 'package.json', pkg('node --test accessibility.test.mjs'));
    },
    replies: [
      plan(['Read the modding API', 'Write the accessibility plugin', 'Add regression tests', 'Explain installation']),
      call('read_file', { path: 'game/mod-api.json' }),
      call('write_file', {
        path: 'accessibility.js',
        content: [
          'export function createCues({ speak, on }) {',
          '  let low = false;',
          '  on("tick", (state) => {',
          '    const nowLow = state.player.health < 25;',
          '    if (nowLow && !low) speak("Health low");',
          '    low = nowLow;',
          '  });',
          '  on("enemySpawn", (enemy) => {',
          '    if (enemy.distance < 10) speak("Enemy nearby");',
          '  });',
          '}',
        ].join('\n'),
      }),
      call('write_file', {
        path: 'accessibility.test.mjs',
        content: [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { createCues } from './accessibility.js';",
          "test('announces the 25% crossing once', () => {",
          "  const heard = []; const handlers = {};",
          "  createCues({ speak: (t) => heard.push(t), on: (n, f) => (handlers[n] = f) });",
          "  handlers.tick({ player: { health: 20 } }); handlers.tick({ player: { health: 10 } });",
          "  assert.deepEqual(heard, ['Health low']);",
          '});',
          "test('announces nearby but not far enemies', () => {",
          "  const heard = []; const handlers = {};",
          "  createCues({ speak: (t) => heard.push(t), on: (n, f) => (handlers[n] = f) });",
          "  handlers.enemySpawn({ distance: 5 }); handlers.enemySpawn({ distance: 50 });",
          "  assert.deepEqual(heard, ['Enemy nearby']);",
          '});',
        ].join('\n'),
      }),
      done('Wrote accessibility.js against the local mod API (tick health < 25%, nearby enemy spawns) and accessibility.test.mjs. The game is not installed here, so no cues were played. Install: copy accessibility.js into the game\'s mods folder and register it in config.'),
    ],
    async check(d, out) {
      const plugin = await fs.readFile(path.join(d, 'accessibility.js'), 'utf8').catch(() => '');
      const tests = await fs.readFile(path.join(d, 'accessibility.test.mjs'), 'utf8').catch(() => '');
      const ok = /health < 25/.test(plugin) && /enemySpawn/.test(plugin) && /distance/.test(plugin) && /test\(/.test(tests);
      return {
        pass: Boolean(plugin && tests && ok && out.ok),
        note: !plugin ? 'no plugin' : !tests ? 'no tests' : !ok ? 'threshold or spawn handling missing' : 'plugin and tests; install instructions (env-limited)',
      };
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
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1' },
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
  try {
    await files.fixture(sandbox.project);
    const run = await spawnCli([
      '-C', sandbox.project,
      '--session', `crazy-${caseDef.id}`,
      '-p', caseDef.prompt,
      '--json',
    ], sandbox);
    let result = { ok: false, answer: null, execution: null };
    try { result = JSON.parse(run.out.trim().split('\n').filter(Boolean).at(-1) || '{}'); } catch {}
    const trace = traceFrom(run.stream);
    const check = await files.check(sandbox.project, result, trace);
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

export async function main(argv = process.argv.slice(2)) {
  const opts = argSet(argv);
  if (opts.help) return 'usage: node benchmarks/run-crazy-tasks.mjs [--case N[,N]] [--out file.jsonl] [--keep] [--jsonl]\n';
  const catalog = JSON.parse(await fs.readFile(CATALOG, 'utf8'));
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
  process.stderr.write('\n' + rows.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${String(r.id).padStart(2)}  ${r.name} — ${r.note}`).join('\n') + '\n');
  return text;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => { process.exitCode = 0; }).catch((err) => {
    console.error('run-crazy-tasks: ' + err.message);
    process.exitCode = 2;
  });
}
