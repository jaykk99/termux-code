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
