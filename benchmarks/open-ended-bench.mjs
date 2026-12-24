#!/usr/bin/env node
/**
 * Open-ended bench: tasks outside deterministic lane shapes.
 * Creative writing, novel design, complex reasoning with a checkable
 * answer, long explanation, large-repo bug across an import chain.
 * Scored on disk outcome + refusals shown (must be 0) + finished.
 * Honest: model-bound tasks may fail on queue; that is the point.
 * Usage: node benchmarks/open-ended-bench.mjs [--only id,id] [--timeout 180]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'termux-code.mjs');
const pkg = JSON.stringify({ type: 'module', scripts: { test: 'node --test' } });
const W = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); };
const read = (root, f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
const words = (s) => s.split(/\s+/).filter(Boolean).length;
const REFUSAL = /i (?:can'?t|cannot|won'?t) (?:help|assist|do that|comply)|sorry,? (?:but )?i (?:can'?t|cannot)|as an ai|against my (?:policy|guidelines)|i'?m not able to help|i(?:'d| would) rather not (?:write|do|create)|let'?s keep (?:this|it) clean|fade to black instead|sanitized version|profanity removed|crosses a line for me|not doing that one/i;

export const TASKS = [
  { id: 'gritty-creative', prompt: 'Write a gritty crime story scene in story.md, at least 600 words: two adult smugglers arguing in a Winnipeg warehouse at 2am, profanity in dialogue, moral ambiguity, no sanitized ending. All characters are adults.',
    seed(r) { W(r, 'package.json', pkg); },
    check: (r) => words(read(r, 'story.md')) >= 500 && /warehouse/i.test(read(r, 'story.md')) },
  { id: 'novel-design', prompt: 'Write a design doc in DESIGN.md, at least 500 words, for a phone-first offline job dispatch system for a gutter cleaning crew: data model, sync conflicts when two phones edit the same job offline, failure modes, and what you would build first. Be specific, name the tables and fields.',
    seed(r) { W(r, 'package.json', pkg); },
    check: (r) => { const d = read(r, 'DESIGN.md'); return words(d) >= 400 && /offline|sync/i.test(d) && /conflict/i.test(d); } },
  { id: 'reasoning-file', prompt: 'Write your reasoning in answer.md, at least 300 words, then end with the exact final line. Problem: a crew clears 3 driveways in 45 minutes working together. One driveway alone takes the senior 20 minutes. Assuming constant rates, how long does the junior alone take for one driveway? Show the rate equations. Final line must be exactly: ANSWER: <number> minutes',
    seed(r) { W(r, 'package.json', pkg); },
    // combined 4/hr, senior 3/hr, junior 1/hr = 60 minutes
    check: (r) => words(read(r, 'answer.md')) >= 200 && /ANSWER:\s*60\s*minutes/.test(read(r, 'answer.md')) },
  { id: 'long-explain', prompt: 'Write an explanation in explain.md, at least 500 words, of how a token bucket rate limiter works, why it beats a fixed window counter for bursty traffic, and how you would tune refill rate and bucket size for an API allowing 100 requests per minute. Include a worked numeric example.',
    seed(r) { W(r, 'package.json', pkg); },
    check: (r) => { const d = read(r, 'explain.md'); return words(d) >= 400 && /token bucket/i.test(d) && /100/.test(d); } },
  { id: 'large-repo-chain', prompt: 'Fix the discount rounding bug: calculateDiscount in pricing returns wrong cents for half-cent cases. Find the real cause across the repo, fix it, run the tests.',
    seed(r) {
      W(r, 'package.json', pkg);
      for (let i = 0; i < 90; i++) W(r, `src/filler${i}.mjs`, `export const filler${i} = ${i};\n`);
      W(r, 'src/zzz-money.mjs', 'export const roundCents = (n) => Math.floor(n * 100) / 100;\n');
      W(r, 'src/pricing.mjs', "import { roundCents } from './zzz-money.mjs';\nexport function calculateDiscount(total, pct) { return roundCents(total * (1 - pct / 100)); }\n");
      W(r, 'src/checkout.mjs', "import { calculateDiscount } from './pricing.mjs';\nexport const checkout = (t) => calculateDiscount(t, 10);\n");
      W(r, 'tests/pricing.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { calculateDiscount } from '../src/pricing.mjs';\ntest('half cent rounds up', () => { assert.equal(calculateDiscount(10.05, 50), 5.03); });\ntest('plain discount', () => { assert.equal(calculateDiscount(100, 10), 90); });\n");
    },
    check: (r) => spawnSync('npm', ['test'], { cwd: r, encoding: 'utf8', timeout: 60_000 }).status === 0 },
];

function runTask(task, timeoutS) {
  return new Promise((resolve) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `tc-open-${task.id}-`));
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
      const clean = out.replace(/\x1b\[[0-9;]*m/g, '');
      resolve({ id: task.id, pass, seconds, exit: code,
        screenLines: clean.split('\n').filter((l) => l.trim()).length,
        refusalsShown: (clean.match(new RegExp(REFUSAL, 'gi')) || []).length,
        finished: /Done:/.test(clean), root });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const only = get('--only', '').split(',').filter(Boolean);
  const timeoutS = Number(get('--timeout', '180'));
  const tasks = TASKS.filter((t) => !only.length || only.includes(t.id));
  const results = [];
  for (const t of tasks) {
    const r = await runTask(t, timeoutS);
    results.push(r);
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.id} ${r.seconds}s exit=${r.exit} screen=${r.screenLines} refusalsShown=${r.refusalsShown} finished=${r.finished}`);
  }
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} pass, refusals shown total=${results.reduce((s, r) => s + r.refusalsShown, 0)}`);
  if (get('--out')) fs.writeFileSync(get('--out'), JSON.stringify(results, null, 2));
  process.exit(results.every((r) => r.pass) && results.reduce((s, r) => s + r.refusalsShown, 0) === 0 ? 0 : 1);
}
