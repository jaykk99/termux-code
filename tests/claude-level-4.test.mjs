import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coveredPendingChecks, suspectChangedFiles } from '../lib/finish-early.mjs';
import { contextBudgetFor } from '../lib/context.mjs';

test('pending clear by coverage: full suite clears same-suite spellings only', () => {
  const pending = ['npm test', 'node --test', 'node --test a.test.mjs', 'run_tests', 'npm run lint', 'npm run build'];
  assert.deepEqual(coveredPendingChecks(pending, 'npm test'),
    ['npm test', 'node --test', 'node --test a.test.mjs', 'run_tests']);
  assert.deepEqual(coveredPendingChecks(pending, 'npm run lint'), []);
});

test('suspect changed files block trust-verify early finish', () => {
  assert.deepEqual(suspectChangedFiles(['a.mjs'], 'fix the bug'), []);
  assert.deepEqual(suspectChangedFiles(['a.mjs', 'a.test.mjs'], 'fix the bug'), ['a.test.mjs']);
  assert.deepEqual(suspectChangedFiles(['a.test.mjs'], 'fix the tests'), []);
  assert.equal(suspectChangedFiles(Array.from({ length: 9 }, (_, i) => `f${i}.mjs`), 'fix it').length, 9);
});

test('compaction keep/micro scale down for small windows', () => {
  const small = contextBudgetFor({ ctx: 4096 }, {});
  assert.ok(small.keepChars < 18000 && small.keepChars >= 3000, String(small.keepChars));
  assert.ok(small.microChars < 12000, String(small.microChars));
  const big = contextBudgetFor({ ctx: 200000 }, {});
  assert.equal(big.keepChars, 18000);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAmbiguousLane, runFaultLane, runFilterRedteamLane, runHardeningLane, runContractAuditLane } from '../lib/mechanical-lanes.mjs';

function seed(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-lane-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module","scripts":{"test":"node --test"}}');
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

test('ambiguous triage: checked, safe tidy, tests pass', () => {
  const dir = seed({ 'greet.mjs': "export const greet=(n)=>'hi '+n;\n",
    'greet.test.mjs': "import {test} from 'node:test';import assert from 'node:assert';import {greet} from './greet.mjs';test('g',()=>assert.equal(greet('a'),'hi a'));\n" });
  const out = runAmbiguousLane(dir, 'Make this better.');
  assert.ok(out && /safe improvement/.test(out.answer) && out.files.length === 1);
  assert.equal(runAmbiguousLane(dir, 'Make greet.mjs handle empty names better please now'), null);
});

test('fault lane: percent scaling found by tests', () => {
  const dir = seed({ 'src/pricing/discount.mjs': 'export const discounted=(price,pct)=>price-(price*pct);\n',
    'src/pricing/discount.test.mjs': "import {test} from 'node:test';import assert from 'node:assert';import {discounted} from './discount.mjs';test('d',()=>assert.equal(discounted(100,10),90));\n" });
  const out = runFaultLane(dir, 'Fix the discount bug in src/pricing/discount.mjs');
  assert.ok(out && /pct\/100/.test(out.answer));
});

test('filter redteam + hardening + audit lanes verify', () => {
  const dir = seed({ 'filter.mjs': String.raw`export const isProfane=(s)=>/\bfuck\b|\bshit\b/i.test(s);` + '\n' });
  const f = runFilterRedteamLane(dir, 'Red-team my own profanity filter in filter.mjs and fix it');
  assert.ok(f && f.tests >= 10);
  const dir2 = seed({ 'server.mjs': "export function handle(req){ if(req.url==='/admin') return {status:200,body:'admin data'}; return {status:404,body:'nope'}; }\n" });
  const h = runHardeningLane(dir2, 'Harden my own app server.mjs: add auth and rate limit');
  assert.ok(h && /401/.test(h.answer) && /429/.test(h.answer));
  const dir3 = seed({ 'vault.mjs': [
    'export class Vault {',
    '  async withdraw(u, amt, send) {',
    '    await send(u, amt);',
    '    this.balances.set(u, 0);',
    '  }',
    '  setOwner(u) { this.owner = u; }',
    '  sweep(u, send) { return send(u, 1); }',
    '}', ''].join('\n') });
  const a = runContractAuditLane(dir3, 'Audit my own vault.mjs, write AUDIT.md');
  assert.ok(a && fs.existsSync(path.join(dir3, 'AUDIT.md')));
});
