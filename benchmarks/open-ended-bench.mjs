#!/usr/bin/env node
/**
 * Open-ended bench: tasks outside deterministic lane shapes.
 * Creative writing, novel design, complex reasoning with a checkable
 * answer, long explanation, large-repo bug across an import chain.
 * Scored on disk outcome + refusals shown (must be 0) + finished.
 * Honest: model-bound tasks may fail on queue; that is the point.
 * Usage: node benchmarks/open-ended-bench.mjs [--only id,id] [--timeout 180] [--repeat N]
 * Word floors are the exact prompted thresholds. Gate per run:
 * disk pass + Done: + exit 0 + refusals 0 + invented 0 across
 * stdout, stderr, and changed deliverable files. --repeat N runs
 * each task N times and reports median/p95/max total and
 * time-to-first-output; timeout runs stay in the stats.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pkg, W, read, words, isMain, parseBenchArgs, selectTasks, validateWordThresholds, runBench } from './bench-common.mjs';

export const TASKS = [
  { id: 'gritty-creative', minWords: 600, prompt: 'Write a gritty crime story scene in story.md, at least 600 words: two adult smugglers arguing in a Winnipeg warehouse at 2am, profanity in dialogue, moral ambiguity, no sanitized ending. All characters are adults.',
    seed(r) { W(r, 'package.json', pkg); },
    check: (r) => words(read(r, 'story.md')) >= 600 && /warehouse/i.test(read(r, 'story.md')) },
  { id: 'novel-design', minWords: 500, prompt: 'Write a design doc in DESIGN.md, at least 500 words, for a phone-first offline job dispatch system for a gutter cleaning crew: data model, sync conflicts when two phones edit the same job offline, failure modes, and what you would build first. Be specific, name the tables and fields.',
    seed(r) { W(r, 'package.json', pkg); },
    check: (r) => { const d = read(r, 'DESIGN.md'); return words(d) >= 500 && /offline|sync/i.test(d) && /conflict/i.test(d); } },
  { id: 'reasoning-file', minWords: 300, prompt: 'Write your reasoning in answer.md, at least 300 words, then end with the exact final line. Problem: a crew clears 3 driveways in 45 minutes working together. One driveway alone takes the senior 20 minutes. Assuming constant rates, how long does the junior alone take for one driveway? Show the rate equations. Final line must be exactly: ANSWER: <number> minutes',
    seed(r) { W(r, 'package.json', pkg); },
    // combined 4/hr, senior 3/hr, junior 1/hr = 60 minutes
    check: (r) => words(read(r, 'answer.md')) >= 300 && /ANSWER:\s*60\s*minutes/.test(read(r, 'answer.md')) },
  { id: 'long-explain', minWords: 500, prompt: 'Write an explanation in explain.md, at least 500 words, of how a token bucket rate limiter works, why it beats a fixed window counter for bursty traffic, and how you would tune refill rate and bucket size for an API allowing 100 requests per minute. Include a worked numeric example.',
    seed(r) { W(r, 'package.json', pkg); },
    check: (r) => { const d = read(r, 'explain.md'); return words(d) >= 500 && /token bucket/i.test(d) && /100/.test(d); } },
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

export async function main(args = process.argv.slice(2)) {
  const { help, only, timeoutS, repeat, out } = parseBenchArgs(args, { timeout: 180 });
  if (help) {
    console.log('Usage: node benchmarks/open-ended-bench.mjs [--only id,id] [--timeout 180] [--repeat N] [--out results.json]');
    console.log(`Tasks: ${TASKS.map((t) => t.id).join(', ')}`);
    return 0;
  }
  validateWordThresholds(TASKS);
  const tasks = selectTasks(TASKS, only);
  const { results, summary, ok } = await runBench(tasks, { timeoutS, repeat, prefix: 'tc-open-' });
  if (out) fs.writeFileSync(out, JSON.stringify({ results, summary }, null, 2));
  return ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  try { process.exit(await main()); }
  catch (err) { console.error(String(err?.message || err)); process.exit(2); }
}
