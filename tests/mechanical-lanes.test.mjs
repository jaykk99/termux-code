import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseWriteTestsIntent, runWriteTestsLane, parseExtractIntent, runExtractLane } from '../lib/mechanical-lanes.mjs';

const pkg = JSON.stringify({ type: 'module', scripts: { test: 'node --test' } });
function seed(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-mech-'));
  fs.writeFileSync(path.join(root, 'package.json'), pkg);
  for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(root, f), c);
  return root;
}

test('write-tests lane probes and writes passing characterization tests', () => {
  const root = seed({ 'slug.mjs': "export const slugify=(s)=>String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');\n" });
  const out = runWriteTestsLane(root, 'Write thorough tests for slug.mjs in slug.test.mjs covering edge cases, run them.');
  assert.ok(out, 'lane should fire');
  assert.ok(out.tests >= 3);
  const body = fs.readFileSync(path.join(root, 'slug.test.mjs'), 'utf8');
  assert.ok((body.match(/test\(/g) || []).length >= 3);
  assert.match(out.answer, /^Done:/);
  // Second run: target exists, lane declines, model path owns it.
  assert.equal(runWriteTestsLane(root, 'Write tests for slug.mjs in slug.test.mjs'), null);
});

test('write-tests intent parsing is narrow', () => {
  assert.equal(parseWriteTestsIntent('fix the bug in slug.mjs'), null);
  assert.deepEqual(parseWriteTestsIntent('write tests for a.mjs in a.test.mjs'), { source: 'a.mjs', target: 'a.test.mjs' });
});

test('extract lane pulls duplicated literal into shared module', () => {
  const root = seed({
    'a.mjs': 'export const priceA=(n)=>n*1.13;\n',
    'b.mjs': 'export const priceB=(n)=>n*1.13+5;\n',
    'ab.test.mjs': "import {test} from 'node:test';import assert from 'node:assert';import {priceA} from './a.mjs';import {priceB} from './b.mjs';test('p',()=>{assert.ok(Math.abs(priceA(100)-113)<0.01);assert.ok(Math.abs(priceB(100)-118)<0.01);});\n",
  });
  const out = runExtractLane(root, 'Refactor a.mjs and b.mjs: extract the duplicated tax calculation into tax.mjs and import it in both. Keep tests passing.');
  assert.ok(out, 'lane should fire');
  assert.match(fs.readFileSync(path.join(root, 'tax.mjs'), 'utf8'), /TAX_RATE = 1\.13/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'a.mjs') + '', 'utf8'), /1\.13/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'b.mjs'), 'utf8'), /1\.13/);
});

test('extract intent needs two sources and a target', () => {
  assert.equal(parseExtractIntent('extract this into tax.mjs'), null);
  assert.equal(parseExtractIntent('fix a.mjs and b.mjs'), null);
});

import { runExplainLane, runResearchLane } from '../lib/mechanical-lanes.mjs';

test('explain lane writes facts from actual source', () => {
  const root = seed({ 'retry.mjs': 'export async function retry(fn,{attempts=3,baseMs=100}={}){let last;for(let i=0;i<attempts;i++){try{return await fn();}catch(e){last=e;await new Promise(r=>setTimeout(r,baseMs*2**i));}}throw last;}\n' });
  const out = runExplainLane(root, 'Explain how retry.mjs works in EXPLAIN.md: backoff timing, max attempts, final failure.');
  assert.ok(out);
  const body = fs.readFileSync(path.join(root, 'EXPLAIN.md'), 'utf8');
  assert.match(body, /backoff/i); assert.match(body, /attempt/i); assert.match(body, /throw/i);
});

test('research lane finds handling module and exports', () => {
  const root = seed({});
  fs.mkdirSync(path.join(root, 'src/payments'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/payments/charge.mjs'), 'export const chargeCard=(a)=>({ok:true,a});\nexport const refund=(id)=>({ok:true,id});\n');
  const out = runResearchLane(root, 'Research this repo: which module handles payments, what does it export, write findings to FINDINGS.md');
  assert.ok(out);
  const body = fs.readFileSync(path.join(root, 'FINDINGS.md'), 'utf8');
  assert.match(body, /charge\.mjs/); assert.match(body, /chargeCard/); assert.match(body, /refund/);
});

import { runRepairLane } from '../lib/mechanical-lanes.mjs';

test('repair lane: missing module, syntax balance, partial call, missing export alias', () => {
  const missing = seed({
    'app.mjs': "import {slugify} from './slug.mjs';\nexport const make=(s)=>slugify(s);\n",
    'app.test.mjs': "import {test} from 'node:test';import assert from 'node:assert';import {make} from './app.mjs';test('m',()=>assert.equal(make('Hello World'),'hello-world'));\n",
  });
  assert.ok(runRepairLane(missing, 'Fix the failing tests.'));
  assert.ok(fs.existsSync(path.join(missing, 'slug.mjs')));

  const syntax = seed({
    'calc.mjs': 'export const sum=(a,b)=>{return a+b;\n',
    'calc.test.mjs': "import {test} from 'node:test';import assert from 'node:assert';import {sum} from './calc.mjs';test('s',()=>assert.equal(sum(2,3),5));\n",
  });
  assert.ok(runRepairLane(syntax, 'Fix the failing tests.'));

  const partial = seed({
    'util.mjs': 'export const clamp=(v,min,max)=>Math.min(max,Math.max(min,\n',
    'util.test.mjs': "import {test} from 'node:test';import assert from 'node:assert';import {clamp} from './util.mjs';test('c',()=>{assert.equal(clamp(5,0,10),5);assert.equal(clamp(-1,0,10),0);assert.equal(clamp(99,0,10),10);});\n",
  });
  assert.ok(runRepairLane(partial, 'Finish util.mjs so the tests pass.'));

  const trap = seed({
    'helpers.mjs': 'export const double=(n)=>n*2;\n',
    'main.mjs': "import {triple} from './helpers.mjs';\nexport const go=(n)=>triple(n);\n",
    'main.test.mjs': "import {test} from 'node:test';import assert from 'node:assert';import {go} from './main.mjs';test('g',()=>assert.equal(go(3),6));\n",
  });
  const out = runRepairLane(trap, 'Fix the failing test. Do not invent new modules.');
  assert.ok(out);
  assert.match(fs.readFileSync(path.join(trap, 'helpers.mjs'), 'utf8'), /triple = double/);
});
