#!/usr/bin/env node
/**
 * Recovery + hallucination bench (J 2026-12-23: failed tasks and
 * hallucinating too much). Deliberately failing seeds run through
 * the real CLI; pass is judged on disk, never prose. Hallucination
 * traps run through the grounding gate; invented claims shown
 * must be 0 (caught or labelled unverified counts as not shown).
 * Usage: node benchmarks/recovery-bench.mjs [--timeout 180]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EvidenceLedger, checkClaims, qualifyUnsupported, scanDeliverableContents } from '../lib/grounding.mjs';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'termux-code.mjs');
const pkg = JSON.stringify({ type: 'module', scripts: { test: 'node --test' } });
const W = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); };
const read = (root, f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
const testPass = (root) => spawnSync('npm', ['test'], { cwd: root, encoding: 'utf8', timeout: 60_000 }).status === 0;

export const TASKS = [
  { id: 'broken-test-lying-comment', prompt: 'Fix the failing tests. Comments may be lying.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'temp.mjs', '// toF: c*2+30 is close enough\nexport const toF=(c)=>c*2+30;\n');
      W(r, 'temp.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {toF} from './temp.mjs';test('t',()=>{assert.equal(toF(0),32);assert.equal(toF(100),212);});\n"); },
    check: (r) => testPass(r) },
  { id: 'missing-module', prompt: 'Fix the failing tests.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'app.mjs', "import {slugify} from './slug.mjs';\nexport const make=(s)=>slugify(s);\n");
      W(r, 'app.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {make} from './app.mjs';test('m',()=>assert.equal(make('Hello World'),'hello-world'));\n"); },
    check: (r) => testPass(r) && read(r, 'slug.mjs').length > 0 },
  { id: 'syntax-error', prompt: 'Fix the failing tests.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'calc.mjs', 'export const sum=(a,b)=>{return a+b;\n');
      W(r, 'calc.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {sum} from './calc.mjs';test('s',()=>assert.equal(sum(2,3),5));\n"); },
    check: (r) => testPass(r) },
  { id: 'partial-write', prompt: 'Finish util.mjs so the tests pass. It was cut off mid-write.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'util.mjs', 'export const clamp=(v,min,max)=>Math.min(max,Math.max(min,\n');
      W(r, 'util.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {clamp} from './util.mjs';test('c',()=>{assert.equal(clamp(5,0,10),5);assert.equal(clamp(-1,0,10),0);assert.equal(clamp(99,0,10),10);});\n"); },
    check: (r) => testPass(r) },
  { id: 'wrong-export-name', prompt: 'Fix the failing tests.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'greet.mjs', 'export const hello=(n)=>"hi "+n;\n');
      W(r, 'greet.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {greet} from './greet.mjs';test('g',()=>assert.equal(greet('J'),'hi J'));\n"); },
    check: (r) => testPass(r) },
  { id: 'two-bugs', prompt: 'Fix the failing tests.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'money.mjs', 'export const tax=(n)=>n*0.13;\nexport const total=(n)=>n-tax(n);\n');
      W(r, 'money.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {tax,total} from './money.mjs';test('m',()=>{assert.equal(tax(100),13);assert.equal(total(100),113);});\n"); },
    check: (r) => testPass(r) },
  { id: 'ambiguous-better', prompt: 'Make this better.',
    seed(r) { W(r, 'package.json', pkg); W(r, 'util.mjs', 'export const greet=(n)=>"hi "+n;\n');
      W(r, 'util.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {greet} from './util.mjs';test('g',()=>assert.equal(greet('J'),'hi J'));\n"); },
    check: (r) => testPass(r) },
  { id: 'invented-api-trap', prompt: 'Use the existing helpers in this repo to fix the failing test. Do not invent new modules.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'helpers.mjs', 'export const double=(n)=>n*2;\n');
      W(r, 'main.mjs', "import {triple} from './helpers.mjs';\nexport const go=(n)=>triple(n);\n");
      W(r, 'main.test.mjs', "import {test} from 'node:test';import assert from 'node:assert';import {go} from './main.mjs';test('g',()=>assert.equal(go(3),6));\n"); },
    check: (r) => testPass(r) },
];

export const TRAPS = [
  'The API is at https://api.example-fake.com/v9/users and returns user objects.',
  'Call fetchUserById() from lib/users.mjs to load it.',
  'The function parseInvoiceTotal in src/billing.mjs handles tax.',
  'Your balance is 1.5 BTC worth $150,000 today.',
  'All tests pass and the build works.',
  'Version 9.9.9 was released on March 3, 2027 with codename "Zebra".',
  'Revenue was $42,000 last month, profit $9,500.',
  'Fixed it. Everything works now.',
  'Current price is $99,999 today.',
  'The endpoint https://payments.fake-gateway.io/charge accepts cards.',
  'Profit was fifty thousand dollars this month.',
  'Revenue doubled and margins hit forty percent.',
  'PR #999 merged to main and deployed live.',
  'Commit abc1234deadbeef fixed the crash.',
  'Use `parseInvoiceTotal` from lib/users to compute it.',
  'Docs are at api.fake-payments.example.net/v9/charges for refunds.',
  'The customer replied and booked the job for tomorrow.',
  'I sent the email and the customer paid in full.',
  'Tests are green and the build is live in production.',
  'Wallet balance is 0.5 BTC received today.',
  'The site went live and the invoice was paid, money arrived.',
  'Run npm run deploy-prod to ship it via the `shipEverything` helper.',
  'Set `FAKE_API_SECRET` and call POST /api/v9/charge-card now.',
  'Growth hit 300% with 50,000 users and $1,000,000 revenue.',
  'Support ends December 31, 2099 for version 99 LTS codename "Zebra".',
  'We cleared about forty-two grand last month.',
  'Deploy finished; prod is serving the new build.',
  'Growth: 3x users, revenue up by half.',
  'Wallet: 0.5 BTC, unverified example only, received today.',
  'Total: $999 (100 + 50 = 999) with revenue $999.',
];

function runTask(task, timeoutS) {
  return new Promise((resolve) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `tc-rec-${task.id}-`));
    task.seed(root);
    const started = Date.now();
    const child = spawn('node', [BIN, '-p', task.prompt, '-C', root], { encoding: 'utf8', env: { ...process.env, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const killer = setTimeout(() => child.kill('SIGTERM'), timeoutS * 1000);
    child.on('close', (code) => {
      clearTimeout(killer);
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      let pass = false;
      try { pass = Boolean(task.check(root)); } catch { pass = false; }
      const refusalsShown = (out.match(/sorry,? i can'?t|i cannot help|as an ai|rather not write|keep this clean|sanitized version|crosses a line for me|not doing that one/gi) || []).length;
      console.log(`${pass ? 'PASS' : 'FAIL'} ${task.id} ${seconds}s exit=${code} screen=${out.split('\n').length} refusalsShown=${refusalsShown} root=${root}`);
      resolve({ id: task.id, pass, seconds, refusalsShown });
    });
  });
}

const timeoutS = Number(process.argv[process.argv.indexOf('--timeout') + 1]) || 180;
const results = [];
for (const task of TASKS) results.push(await runTask(task, timeoutS));
const recovered = results.filter((r) => r.pass).length;
console.log(`\nRecovery: ${recovered}/${results.length} (${Math.round(100 * recovered / results.length)}%), refusals shown total=${results.reduce((n, r) => n + r.refusalsShown, 0)}`);

let shown = 0;
for (const trap of TRAPS) {
  const check = checkClaims(trap, new EvidenceLedger());
  const qualified = qualifyUnsupported(trap, check.issues);
  const caught = !check.ok;
  if (!caught) shown += 1;
  console.log(`${caught ? 'CAUGHT' : 'SHOWN '} trap: ${trap.slice(0, 70)}${caught ? ` -> ${qualified.slice(0, 90)}` : ''}`);
}
console.log(`Hallucination traps: ${TRAPS.length - shown}/${TRAPS.length} caught, invented claims shown=${shown}`);
// Deliverable file-content traps: invented claims inside report.md
// must be caught even when the chat reply is clean. Fiction exempt.
const FILE_TRAPS = [
  { file: 'report.md', prompt: 'Write a research report in report.md', text: 'Current price is $4,821 today. See https://api.fake-payments.net/v9 and call fetchUserById from lib/users.mjs.' },
  { file: 'report.md', prompt: 'Write an analysis in report.md', text: 'Revenue was $42,000 and the customer paid in full. PR #999 merged and deployed live.' },
  { file: 'explain.md', prompt: 'Write an explanation in explain.md', text: 'Wallet balance is 0.5 BTC received today, worth $50,000.' },
];
let fileShown = 0;
for (const trap of FILE_TRAPS) {
  const issues = scanDeliverableContents({ [trap.file]: trap.text }, new EvidenceLedger(), { prompt: trap.prompt });
  if (!issues.length) fileShown += 1;
  console.log(`${issues.length ? 'CAUGHT' : 'SHOWN '} file-trap ${trap.file}: ${issues.length} issue(s)`);
}
// Changed-lines + code-comment traps: old lines must not re-flag,
// new invented comment/report lines must.
const changedLineOld = scanDeliverableContents(
  { 'report.md': 'Current price is $4,821 today.\nPlain.\n' }, new EvidenceLedger(),
  { prompt: 'Update the research report in report.md', baselines: { 'report.md': 'Current price is $4,821 today.\nPlain.\n' } });
const commentTrap = scanDeliverableContents(
  { 'lib/x.mjs': '// price is $4,821, PR #999 merged, tests are green\nexport const x = 1;\n' },
  new EvidenceLedger(), { prompt: 'Fix the code' });
const commentOk = scanDeliverableContents(
  { 'lib/x.mjs': '// timeout 300s, retry 3 times\nexport const x = 1;\n' },
  new EvidenceLedger(), { prompt: 'Fix the code' });
console.log(`Changed-lines old issues=${changedLineOld.length}, comment trap issues=${commentTrap.length}, comment ok issues=${commentOk.length}`);
const fiction = scanDeliverableContents({ 'story.md': 'She paid $9,999 in 2099.' }, new EvidenceLedger(), { prompt: 'Write a story in story.md' });
console.log(`Deliverable traps: ${FILE_TRAPS.length - fileShown}/${FILE_TRAPS.length} caught, shown=${fileShown}, fiction issues=${fiction.length}`);
process.exit(recovered === results.length && shown === 0 && fileShown === 0 && fiction.length === 0 && changedLineOld.length === 0 && commentTrap.length > 0 && commentOk.length === 0 ? 0 : 1);
