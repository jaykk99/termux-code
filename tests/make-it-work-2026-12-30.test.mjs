import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runRoutePrecheck, routePrecheckLines } from '../lib/route-precheck.mjs';
import { parseCcIntent } from '../lib/cc-script.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { exportedNames, importedNames, checkExportDrop } from '../lib/export-guard.mjs';
import { nodeTestSourceHasCases } from '../lib/verify.mjs';
import { redactDeep } from '../lib/secret-guard.mjs';
import { buildSlicePlan } from '../lib/slices.mjs';

test('gate scores tool validity, probes sequentially, stops when lease is full', async () => {
  const models = [{provider:'a',id:'slow'},{provider:'b',id:'fast'},{provider:'c',id:'bad'}];
  const probed = [];
  const calls = [
    { name: 'write_file', args: { path: 'x.mjs', content: 'export const a = 1;' } },
    { name: 'edit_file', args: { path: 'x.mjs', old_string: '1', new_string: '2' } },
    { name: 'run_tests', args: { command: 'node --test x.mjs' } },
  ];
  const out = await runRoutePrecheck(models, async (m) => {
    probed.push(m.id);
    if (m.id==='slow') await new Promise(r=>setTimeout(r,30));
    return m.id==='bad' ? { text: 'code\nDONE' } : { text: '', toolCalls: calls };
  });
  assert.equal(out.chosen.name, 'b/fast');
  assert.deepEqual(out.passers.map(r=>r.name), ['b/fast','a/slow']);
  assert.deepEqual(probed, ['slow','fast'], 'third route not burned once 2 pass');
  assert.equal(routePrecheckLines(out).length, 2);
  assert.match(routePrecheckLines(out)[0], /2\/3 routes passed/);
});

test('cc quote phrasing parses, network inferred, blocker exact only', () => {
  const intent = parseCcIntent('quote 200 CAD BTC own wallet exact blocker');
  assert.equal(intent.coin, 'BTC'); assert.equal(intent.payCad, 200);
  assert.equal(intent.network, 'bitcoin'); assert.equal(intent.networkInferred, true);
  const noCoin = parseCcIntent('buy 200 CAD with my card');
  assert.match(noCoin.ask, /BLOCKER: coin missing/);
  assert.doesNotMatch(noCoin.ask, /network and your own wallet/);
});

test('recon evidence blocks pure-answer verified', () => {
  const out = completionState({ stopReason:'model_answer', toolResults:0, evidenceRequired:'recon', completeAnswerNoCheck:true });
  assert.notEqual(out.state, 'verified');
});

test('trivial test without assert is not cases', () => {
  assert.equal(nodeTestSourceHasCases("import test from 'node:test'; test('ok',()=>{})"), false);
  assert.equal(nodeTestSourceHasCases("import test from 'node:test'; import assert from 'node:assert'; test('ok',()=>assert.equal(1,1))"), true);
});

test('export guard comment fake, generator, namespace', async () => {
  assert.deepEqual([...exportedNames('export function* a(){} export const {b}=o, c=1; // export function fake(){}')].sort(), ['a','b','c']);
  assert.deepEqual([...importedNames('x.mjs', "import * as lib from './lib.mjs'; lib.needed();")][0][1], new Set(['needed']));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-export-'));
  fs.writeFileSync(path.join(root,'lib.mjs'), 'export function needed(){}\n');
  fs.writeFileSync(path.join(root,'main.mjs'), "import {needed} from './lib.mjs'; needed();\n");
  const out = await checkExportDrop({ root, rel:'lib.mjs', nextContent:'// export function needed(){}\n' });
  assert.equal(out.ok, false);
});

test('redactDeep shared references are not cycles', () => {
  const shared = ['a']; const out = redactDeep({ x: shared, y: shared });
  assert.deepEqual(out, { x:['a'], y:['a'] });
});

test('slice prompt batches source and test', () => {
  const plan = buildSlicePlan('Build app.mjs and app.test.mjs package.json exports: add, sub, mul, div, pow, sqrt with 6 tests');
  assert.ok(plan);
  assert.match(plan.slices[0].prompt, /ONE batched reply/);
});
