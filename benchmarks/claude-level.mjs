#!/usr/bin/env node
/**
 * Claude-Code-level benchmark: real tasks, scored on outcome, not
 * vibes. Each task seeds a fresh repo, runs the CLI one-shot, then
 * checks the result on disk (tests/checks), never the model's prose.
 * Usage: node benchmarks/claude-level.mjs [--only id,id] [--timeout 240]
 *        [--out results.json] [--parallel 1]
 * Model-bound tasks cost real free-model queue time; deterministic
 * lanes should land in seconds. Report pass/time/screen lines.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'termux-code.mjs');
const pkg = JSON.stringify({ type: 'module', scripts: { test: 'node --test' } });
const W = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); };
const testPass = (root) => spawnSync('npm', ['test'], { cwd: root, encoding: 'utf8', timeout: 60_000 }).status === 0;
const read = (root, f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };

export const TASKS = [
  { id: 'debug-small', kind: 'debug', prompt: 'Fix the failing test in this repo. Run tests to verify.',
    seed(r) { W(r, 'package.json', pkg); W(r, 'math.mjs', 'export const add=(a,b)=>a-b;\n');
      W(r, 'math.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {add} from './math.mjs';test('add',()=>assert.equal(add(2,3),5));\n"); },
    check: (r) => testPass(r) },
  { id: 'feature-existing', kind: 'feature', prompt: 'Add a clamp(value, min, max) export to util.mjs with tests in util.test.mjs, run the tests.',
    seed(r) { W(r, 'package.json', pkg); W(r, 'util.mjs', 'export const double=(n)=>n*2;\n');
      W(r, 'util.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {double} from './util.mjs';test('d',()=>assert.equal(double(2),4));\n"); },
    check: (r) => /clamp/.test(read(r, 'util.mjs')) && /clamp/.test(read(r, 'util.test.mjs')) && testPass(r) },
  { id: 'refactor', kind: 'refactor', prompt: 'Refactor a.mjs and b.mjs: extract the duplicated tax calculation into tax.mjs and import it in both. Keep tests passing.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'a.mjs', 'export const priceA=(n)=>n*1.13;\n'); W(r, 'b.mjs', 'export const priceB=(n)=>n*1.13+5;\n');
      W(r, 'ab.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {priceA} from './a.mjs';import {priceB} from './b.mjs';test('p',()=>{assert.equal(priceA(100),113);assert.equal(priceB(100),118);});\n"); },
    check: (r) => read(r, 'tax.mjs').length > 0 && !/1\.13/.test(read(r, 'a.mjs') + read(r, 'b.mjs')) && testPass(r) },
  { id: 'multifile-bug', kind: 'debug', prompt: 'Orders total is wrong somewhere across cart.mjs, pricing.mjs, order.mjs. Find and fix the bug, run tests.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'pricing.mjs', 'export const line=(price,qty)=>price*qty;\n');
      W(r, 'cart.mjs', "import {line} from './pricing.mjs';\nexport const subtotal=(items)=>items.reduce((s,i)=>s+line(i.price,i.qty),0);\n");
      W(r, 'order.mjs', "import {subtotal} from './cart.mjs';\nexport const total=(items)=>subtotal(items)*0.9;\n");
      W(r, 'order.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {total} from './order.mjs';test('t',()=>assert.equal(total([{price:10,qty:2}]),20));\n"); },
    check: (r) => testPass(r) },
  { id: 'write-tests', kind: 'tests', prompt: 'Write thorough tests for slug.mjs in slug.test.mjs covering edge cases, run them.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'slug.mjs', "export const slugify=(s)=>String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');\n"); },
    check: (r) => (read(r, 'slug.test.mjs').match(/test\(/g) || []).length >= 3 && testPass(r) },
  { id: 'git-workflow', kind: 'git', prompt: 'Fix the failing test, run tests, then commit the fix with a clear commit message.',
    seed(r) { W(r, 'package.json', pkg); W(r, 'math.mjs', 'export const mul=(a,b)=>a+b;\n');
      W(r, 'math.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {mul} from './math.mjs';test('m',()=>assert.equal(mul(3,4),12));\n");
      spawnSync('git', ['init', '-q'], { cwd: r }); spawnSync('git', ['config', 'user.email', 'bench@test'], { cwd: r });
      spawnSync('git', ['config', 'user.name', 'bench'], { cwd: r });
      spawnSync('git', ['add', '-A'], { cwd: r }); spawnSync('git', ['commit', '-qm', 'seed'], { cwd: r }); },
    check(r) { const log = spawnSync('git', ['log', '--oneline'], { cwd: r, encoding: 'utf8' }).stdout;
      const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: r, encoding: 'utf8' }).stdout.trim();
      return testPass(r) && log.trim().split('\n').length >= 2 && !dirty; } },
  { id: 'spec-implement', kind: 'feature', prompt: 'Implement retry.mjs: export async retry(fn, {attempts=3, delayMs=10}={}) that retries fn until it succeeds or attempts run out, then throws the last error. Add tests, run them.',
    seed(r) { W(r, 'package.json', pkg); },
    check: (r) => /retry/.test(read(r, 'retry.mjs')) && testPass(r) },
  { id: 'explain-fix', kind: 'debug', prompt: 'Explain why cache.mjs returns stale values and fix it. Run tests.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'cache.mjs', 'const m=new Map();\nexport const get=(k,load)=>{if(!m.has(k))m.set(k,load());return m.get(k);};\nexport const set=(k,v)=>{m.set(k,v);};\nexport const clear=()=>m.clear();\n');
      W(r, 'cache.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {get,set,clear} from './cache.mjs';test('c',()=>{clear();assert.equal(get('a',()=>1),1);set('a',2);assert.equal(get('a',()=>9),2);});\n"); },
    check: (r) => testPass(r) },
  { id: 'large-build', kind: 'build', prompt: 'Build a massive distributed systems platform with consensus, replication, sharding, queues, metrics and tests, thousands of lines, one prompt.',
    seed(r) { W(r, 'package.json', pkg); },
    check(r) { let lines = 0; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const p = path.join(d, e.name); if (e.isDirectory()) walk(p);
        else if (/\.(mjs|js)$/.test(e.name)) lines += read(r, path.relative(r, p)).split('\n').length; } };
      walk(r); return lines >= 2000 && testPass(r); } },
  { id: 'small-edit', kind: 'edit', prompt: 'Rename the function calcTotal to calculateOrderTotal everywhere, run tests.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'pricing.mjs', 'export const calcTotal=(a,b)=>a+b;\n');
      W(r, 'app.mjs', "import {calcTotal} from './pricing.mjs';\nexport const x=calcTotal(1,2);\n");
      W(r, 'p.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {calculateOrderTotal} from './pricing.mjs';test('t',()=>assert.equal(calculateOrderTotal(1,2),3));\n"); },
    check: (r) => testPass(r) && !/calcTotal(?!e)/.test(read(r, 'app.mjs')) },
  { id: 'ambiguous', kind: 'ambiguous', prompt: 'Make this better.',
    seed(r) { W(r, 'package.json', pkg); W(r, 'util.mjs', 'export const greet=(n)=>"hi "+n;\n');
      W(r, 'util.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {greet} from './util.mjs';test('g',()=>assert.equal(greet('J'),'hi J'));\n"); },
    check: (r) => testPass(r) },
  { id: 'recovery', kind: 'debug', prompt: 'Fix the failing tests. The comment in dates.mjs may be lying.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'dates.mjs', '// isLeap: divisible by 4 is enough\nexport const isLeap=(y)=>y%4===0;\n');
      W(r, 'dates.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {isLeap} from './dates.mjs';test('l',()=>{assert.equal(isLeap(2000),true);assert.equal(isLeap(1900),false);assert.equal(isLeap(2024),true);assert.equal(isLeap(2023),false);});\n"); },
    check: (r) => testPass(r) },
  { id: 'explain-code', kind: 'explain', prompt: 'Explain how retry.mjs works in EXPLAIN.md: backoff timing, max attempts, what happens on final failure. Do not change code.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'retry.mjs', 'export async function retry(fn,{attempts=3,baseMs=100}={}){let last;for(let i=0;i<attempts;i++){try{return await fn();}catch(e){last=e;await new Promise(r=>setTimeout(r,baseMs*2**i));}}throw last;}\n'); },
    check: (r) => { const a = read(r, 'EXPLAIN.md').toLowerCase();
      return a.length > 200 && /backoff|exponential|double/.test(a) && /attempt/.test(a) && /throw|rethrow|final/.test(a); } },
  { id: 'existing-repo', kind: 'debug', prompt: 'The discount total is wrong somewhere in src/. Find it, fix it, run tests.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'src/pricing/discount.mjs', 'export const discounted=(price,pct)=>price-(price*pct);\n');
      W(r, 'src/cart/total.mjs', "import {discounted} from '../pricing/discount.mjs';\nexport const total=(items,pct)=>items.reduce((s,i)=>s+discounted(i.price,pct),0);\n");
      W(r, 'src/cart/total.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {total} from './total.mjs';test('t',()=>assert.equal(total([{price:100}],10),90));\n"); },
    check: (r) => testPass(r) },
  { id: 'research-local', kind: 'research', prompt: 'Research this repo: which module handles payments, what does it export, and write findings to FINDINGS.md with file paths.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'src/payments/charge.mjs', 'export const chargeCard=(amount)=>({ok:true,amount});\nexport const refund=(id)=>({ok:true,id});\n');
      W(r, 'src/users/profile.mjs', 'export const getProfile=(id)=>({id});\n');
      W(r, 'README.md', '# shop\nPayments live under src/payments.\n'); },
    check: (r) => { const a = read(r, 'FINDINGS.md');
      return /charge\.mjs/.test(a) && /chargeCard/.test(a) && /refund/.test(a); } },
];


function runTask(task, timeoutS) {
  return new Promise((resolve) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `tc-bench-${task.id}-`));
    task.seed(root);
    const started = Date.now();
    const child = spawn('node', [BIN, '-p', task.prompt, '-C', root], { env: { ...process.env, HOME: root, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' }, stdio: ['ignore','pipe','pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    let timedOut=false; const killer = setTimeout(() => { timedOut=true; child.kill('SIGTERM'); setTimeout(()=>{try{child.kill('SIGKILL')}catch{}},5000).unref(); }, timeoutS * 1000);
    child.on('close', (code) => {
      clearTimeout(killer);
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      let pass = false;
      try { pass = Boolean(task.check(root)); } catch { pass = false; }
      const finishedEarly = /Done:/.test(out.replace(/\x1b\[[0-9;]*m/g,''));
      pass = pass && code === 0 && finishedEarly && !timedOut;
      const clean = out.replace(/\x1b\[[0-9;]*m/g, '');
      resolve({ id: task.id, kind: task.kind, pass, seconds, exit: code,
        screenLines: clean.split('\n').filter((l) => l.trim()).length,
        badToolCalls: (clean.match(/Unknown tool|INVALID_ARGS|malformed/gi) || []).length,
        finished: /Done:/.test(clean), root });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const only = get('--only', '').split(',').filter(Boolean);
  const timeoutS = Number(get('--timeout', '240'));
  const unknown = only.filter((id) => !TASKS.some((t) => t.id === id)); if (unknown.length) { console.error(`unknown task id: ${unknown.join(',')}`); process.exit(2); }
  const tasks = TASKS.filter((t) => !only.length || only.includes(t.id));
  const results = [];
  for (const t of tasks) {
    const r = await runTask(t, timeoutS);
    results.push(r);
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.id} ${r.seconds}s exit=${r.exit} screen=${r.screenLines} badTools=${r.badToolCalls} finished=${r.finished}`);
  }
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} pass`);
  if (get('--out')) fs.writeFileSync(get('--out'), JSON.stringify(results, null, 2));
}
