import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { buildSlicePlan, fixTestRunnerText, buildReadmeContent, repairReadmeContent, sliceSpecDeficiencies, sliceFinalAnswer } from '../lib/slices.mjs';
import { exactFilesSpec, scaffoldAllowed, specDeficiencies } from '../lib/spec-files.mjs';
import { bigBuildPlan, bigBuildScaffold } from '../lib/big-build.mjs';
import { FailureTracker, buildFailoverPlan, completeWithFailover } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { rankProviders } from '../lib/cc-crypto.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXACT4 = 'Build exactly 4 files: src/calc.mjs, src/format.mjs, test/calc.test.mjs, README.md. '
  + 'test/calc.test.mjs must use node:test with exactly 6 tests. README.md # Calc usage Tests: 6. No other files.';
const BIG = 'Build exactly 6 files: src/calc.mjs, src/format.mjs, src/cli.mjs, test/calc.test.mjs, test/cli.test.mjs, README.md. '
  + 'test/calc.test.mjs must use node:test with exactly 6 tests. README.md # Calc usage Tests: 6. No other files.';

test('exact 4 files: plan is the named set, scaffold suppressed', () => {
  assert.deepEqual(exactFilesSpec(EXACT4).files,
    ['src/calc.mjs', 'src/format.mjs', 'test/calc.test.mjs', 'README.md']);
  assert.equal(scaffoldAllowed(EXACT4, 'package.json'), false);
  const plan = buildSlicePlan(EXACT4);
  assert.deepEqual(plan.files, exactFilesSpec(EXACT4).files);
  assert.equal(plan.packageFile, null);
  assert.deepEqual(plan.slices[0].files, plan.files);
  assert.doesNotMatch(plan.slices[0].prompt, /package\.json is already scaffolded/);
  assert.match(plan.slices[0].prompt, /Do not create any other file/);
  const bigPlan = bigBuildPlan(EXACT4);
  assert.equal(bigBuildScaffold(bigPlan, EXACT4).packageJson, null);
});

test('big planner includes cli source/test pair, not only first pair', () => {
  const plan = buildSlicePlan(BIG);
  assert.equal(plan.slices.length, 2);
  assert.deepEqual(plan.slices[0].files, ['src/calc.mjs', 'src/format.mjs', 'test/calc.test.mjs']);
  assert.deepEqual(plan.slices[1].files, ['src/cli.mjs', 'test/cli.test.mjs', 'README.md']);
  assert.equal(plan.slices[1].testCommand, 'node --test test/calc.test.mjs test/cli.test.mjs');
  assert.equal(plan.testCounts['test/calc.test.mjs'], 6);
  assert.equal(plan.testCounts['test/cli.test.mjs'], undefined);
  const big = bigBuildPlan(BIG);
  assert.deepEqual(big.order, ['src/calc.mjs', 'test/calc.test.mjs', 'src/format.mjs', 'src/cli.mjs', 'test/cli.test.mjs', 'README.md']);
});

test('custom runner fixer + exact count/readme/extra deficiencies block Done', () => {
  const custom = "function test(name, fn) { try { fn(); console.log('ok', name); } catch (e) { console.log(e); } }\n"
    + "test('a', () => assert.equal(1, 1));\n";
  const fixed = fixTestRunnerText(custom);
  assert.equal(fixed.changed, true);
  assert.match(fixed.content, /from 'node:test'/);
  assert.doesNotMatch(fixed.content, /function test/);
  const plan = buildSlicePlan(EXACT4);
  const finalFiles = {
    'src/calc.mjs': 'export const add = (a, b) => a + b;\n',
    'src/format.mjs': 'export const fmt = (n) => String(n);\n',
    'test/calc.test.mjs': fixed.content,
    'README.md': '# App\n',
  };
  const defs = sliceSpecDeficiencies({
    plan, finalFiles, changedFiles: [...Object.keys(finalFiles), 'package.json'],
    test: { tests: 1, pass: 1, fail: 0, ok: true }, final: true,
  });
  assert.ok(defs.some((d) => /exact file set violated.*package\.json/.test(d)), defs.join('; '));
  assert.ok(defs.some((d) => /declares 1 test case.*exactly 6/.test(d)), defs.join('; '));
  assert.ok(defs.some((d) => /test run counted 1.*exactly 6/.test(d)), defs.join('; '));
  assert.ok(defs.some((d) => /missing the requested title "# Calc"/.test(d)), defs.join('; '));
  assert.ok(defs.some((d) => /missing the requested line "Tests: 6"/.test(d)), defs.join('; '));
  const answer = sliceFinalAnswer({
    plan, finalFiles, deficiencies: defs,
    results: [{ index: 1, total: 1, counted: false, reason: defs[0], test: { tests: 1, pass: 1 } }],
  });
  assert.match(answer, /Not done yet:/);
  assert.match(answer, /README\.md/);
  // specDeficiencies (non-slice gate) sees the same class.
  const spec = specDeficiencies(EXACT4, [...Object.keys(finalFiles), 'package.json'], finalFiles);
  assert.ok(spec.some((d) => /exact file set violated/.test(d)));
  assert.ok(spec.some((d) => /exactly 6 tests/.test(d)));
});

test('README fixer uses extracted pins, never invents generic', () => {
  const plan = buildSlicePlan(EXACT4);
  const built = buildReadmeContent(plan);
  assert.match(built, /^# Calc$/m);
  assert.match(built, /## Usage/);
  assert.match(built, /^Tests: 6$/m);
  const repaired = repairReadmeContent('# App\n\nhello\n', plan);
  assert.match(repaired.content, /^# Calc$/m);
  assert.match(repaired.content, /hello/);
  assert.match(repaired.content, /^Tests: 6$/m);
  const noPins = buildSlicePlan('Build src/a.mjs and test/a.test.mjs and README.md with tests');
  assert.equal(buildReadmeContent(noPins), null);
});

test('503 moves to next route once, parks dead route, seat cannot re-promote it', async () => {
  const M = (id, provider) => ({ id, provider, auth: 'none', free: true, source: 'direct', label: `${id} uncensored` });
  const dead = M('auto', 'flm');
  const good = M('dolphin-4', 'kilo');
  const tracker = new FailureTracker();
  const calls = [];
  const out = await completeWithFailover([dead, good], [{ role: 'user', content: 'hi' }], async (m) => {
    calls.push(`${m.provider}/${m.id}`);
    if (m.provider === 'flm') throw Object.assign(new Error('HTTP 503 rate limited'), { status: 503 });
    return { text: 'ok', toolCalls: [], assistantMessage: { role: 'assistant', content: 'ok' } };
  }, tracker, { maxRetryDelayMs: 0, seatFirst: dead, parkUnavailableForSlice: true });
  assert.equal(out.model.provider, 'kilo');
  assert.deepEqual(calls.filter((c) => c === 'flm/auto').length, 1, 'no same-route instant retry');
  assert.equal(tracker.isSliceParked('flm', 'auto'), true);
  const plan = buildFailoverPlan([dead, good], tracker);
  assert.equal(plan[0].provider, 'kilo', 'slice-parked route demoted behind unparked');
  // Repair walk: parked lead is not re-hit first.
  const calls2 = [];
  await completeWithFailover([dead, good], [{ role: 'user', content: 'repair' }], async (m) => {
    calls2.push(m.provider);
    return { text: 'ok', toolCalls: [], assistantMessage: { role: 'assistant', content: 'ok' } };
  }, tracker, { maxRetryDelayMs: 0, seatFirst: dead, parkUnavailableForSlice: true });
  assert.equal(calls2[0], 'kilo');
});

test('money quote wording does not contradict on unknown minimum', () => {
  const picked = pickRoute(rankProviders({ coin: 'ETH', payCad: 10, priceCad: 1000 }));
  if (/no known-minimum-ok route exists/.test(picked.pickedWhy)) {
    assert.doesNotMatch(picked.pickedWhy, /among known-minimum-ok routes/);
    assert.match(picked.pickedWhy, /none known-minimum-ok/);
  } else {
    assert.doesNotMatch(picked.pickedWhy, /no known-minimum-ok route exists.*among known-minimum-ok/s);
  }
});

test('piped /vault multi-command runs each line; /model bad shows query', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ models: [{ id: 'lab/dolphin-3-test', provider: 'kilo', label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none' }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-vault-'));
  const project = path.join(home, 'project');
  fs.mkdirSync(path.join(home, '.termux-code'), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(home, '.termux-code', 'config.json'),
    JSON.stringify({ gateway: `http://127.0.0.1:${server.address().port}` }));
  try {
    const run = (args, input) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'termux-code.mjs'), ...args], {
        cwd: project,
        env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1', VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', (c) => { stdout += c; });
      child.stderr.on('data', (c) => { stderr += c; });
      const timer = setTimeout(() => child.kill('SIGKILL'), 45_000);
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
      child.stdin.end(input);
    });
    const piped = await run([], '/vault list\n/vault lock\n/model zzzqqq\n/exit\n');
    assert.match(piped.stdout, /No secrets saved yet/);
    assert.match(piped.stdout, /Vault locked/);
    assert.match(piped.stdout, /zzzqqq/);
    assert.match(piped.stdout, /Near matches|No near matches/);
    const dashP = await run(['-p', '-'], '/vault list\n/vault lock\n');
    assert.match(dashP.stdout + dashP.stderr, /No secrets saved yet/);
    assert.match(dashP.stdout + dashP.stderr, /Vault locked/);
    const argvMulti = await run(['-p', '/vault list\n/vault lock'], '');
    assert.match(argvMulti.stdout + argvMulti.stderr, /No secrets saved yet/);
    assert.match(argvMulti.stdout + argvMulti.stderr, /Vault locked/);
  } finally {
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
