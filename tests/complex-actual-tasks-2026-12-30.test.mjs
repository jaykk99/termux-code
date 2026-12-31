import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  buildSlicePlan, classifyPromptFiles, expandFileRanges, extractPromptFiles,
  sliceStateDigest, sliceSpecDeficiencies, createGateRouteState, pickGateRoute,
  recordGateStepOutcome, guidedPlanLines,
} from '../lib/slices.mjs';
import { laneCoverage } from '../lib/lane-coverage.mjs';
import { runExplainLane, runRepairLane, runFilterRedteamLane } from '../lib/mechanical-lanes.mjs';
import { extractNarratedFileBlocks, repairReply } from '../lib/tool-repair.mjs';
import { shortFormatHint } from '../lib/failover.mjs';
import { taskToolScope, scopedToolNames } from '../lib/tools.mjs';
import { scopeFilterSystemText } from '../lib/agent.mjs';
import { runRoutePrecheck, scoreGateReply } from '../lib/route-precheck.mjs';
import { prepareAbliteratedMessages, orderRoutesByPromptFit } from '../lib/abliterated-prompt.mjs';
import { quoteContentIssues } from '../lib/grounding.mjs';
import { runBusinessMoneyLane } from '../lib/business-money-lane.mjs';
import { checkpointSnapshot, writeTaskCheckpoint, listOpenCheckpoints } from '../lib/task-checkpoint.mjs';
import { selectEffort, complexSignals } from '../lib/effort.mjs';
import { chooseEffort } from '../lib/reasoning.mjs';
import { detectNestedVerifyCommands, isWeakCheckCommand, isRecordedPassedCheck } from '../lib/verify.mjs';
import { digest } from '../lib/context.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-complex-'));

test('planner: broad file kinds ts/py/rs/go/sql/txt/csv all plan', () => {
  for (const [prompt, file] of [
    ['Build src/app.ts and tests/app.test.ts with a parser', 'src/app.ts'],
    ['Build gutter.py, package.json and tests/test_gutter.py', 'gutter.py'],
    ['Create src/lib.rs and src/main.rs for the CLI', 'src/lib.rs'],
    ['Create cmd/main.go and internal/store.go', 'cmd/main.go'],
    ['Create schema.sql, seed.csv and notes.txt', 'schema.sql'],
  ]) {
    const plan = buildSlicePlan(prompt);
    assert.ok(plan, prompt);
    assert.ok(plan.files.includes(file), `${prompt} -> ${plan.files}`);
  }
  assert.ok(extractPromptFiles('edit a.tsx b.rs c.go d.sql e.csv f.txt').length >= 6);
});

test('planner: fix/debug/research/refactor/compound plan, input docs are not deliverables', () => {
  const docs = buildSlicePlan('Implement docs/SPEC.md in src/app.ts and tests/app.test.ts, do not modify SPEC.md');
  assert.deepEqual(docs.inputs, ['docs/SPEC.md']);
  assert.ok(!docs.files.includes('docs/SPEC.md'));
  assert.ok(!docs.slices.some((s) => /Write SPEC/.test(s.prompt)));
  const fix = buildSlicePlan('Fix the crash in src/auth.py');
  assert.ok(fix && fix.kind === 'fix');
  const research = buildSlicePlan('Research pricing in data/rates.csv and write report.md and summary.txt');
  assert.ok(research && research.inputs.includes('data/rates.csv'));
  const refactor = buildSlicePlan('Refactor src/big.rs into src/a.rs and src/b.rs and run cargo test');
  assert.ok(refactor && refactor.kind === 'refactor');
  assert.equal(refactor.testCommand, 'cargo test');
  const classified = classifyPromptFiles('Read rates.md and write quote.md');
  assert.deepEqual(classified.inputs, ['rates.md']);
  assert.deepEqual(classified.deliverables, ['quote.md']);
});

test('planner: alpha..zeta and numeric/brace ranges expand, exports past 12 kept', () => {
  assert.deepEqual(expandFileRanges('build modules/alpha.mjs..modules/zeta.mjs'),
    ['modules/alpha.mjs', 'modules/beta.mjs', 'modules/gamma.mjs', 'modules/delta.mjs', 'modules/epsilon.mjs', 'modules/zeta.mjs']);
  assert.equal(expandFileRanges('create part1.md..part4.md').length, 4);
  assert.deepEqual(expandFileRanges('create src/{auth,billing}.ts'), ['src/auth.ts', 'src/billing.ts']);
  const plan = buildSlicePlan('Build modules/alpha.mjs..modules/zeta.mjs each exporting run()');
  assert.equal(plan.slices.length, 6);
  const names = Array.from({ length: 15 }, (_, i) => `fn${i}()`).join('; ');
  const big = buildSlicePlan(`Build src/api.mjs and tests/api.test.mjs exporting: ${names}`);
  assert.equal(big.exports.length, 15);
});

test('planner: slice prompt carries compact pinned spec, not full long original', () => {
  const long = `Build src/a.mjs and tests/a.test.mjs. ${'detail '.repeat(400)} Must export exactly 3 tests.`;
  const plan = buildSlicePlan(long);
  assert.ok(plan.slices[0].prompt.length < long.length);
  assert.match(plan.slices[0].prompt, /Pinned spec/);
  assert.match(plan.slices[0].prompt, /src\/a\.mjs/);
  const state = sliceStateDigest({ plan, slice: plan.slices[0], doneFiles: ['src/a.mjs'] });
  assert.match(state, /already on disk: src\/a\.mjs/);
  assert.ok(guidedPlanLines(buildSlicePlan('Fix src/auth.py')).length > 1);
});

test('lanes: compound coverage gate blocks verified exit with uncovered deliverable', () => {
  const prompt = 'Explain src/cache.mjs in NOTES.md and fix the stale read in src/cache.mjs and write REPORT.md';
  const coverage = laneCoverage(prompt, { files: ['NOTES.md'], answer: 'Done' }, { lane: 'explain' });
  assert.equal(coverage.complete, false);
  assert.ok(coverage.uncoveredFiles.includes('REPORT.md'));
  assert.ok(coverage.uncoveredVerbs.includes('fix'));
  const root = tmp();
  fs.writeFileSync(path.join(root, 'cache.mjs'),
    'const m = new Map();\nexport async function get(k) { try { await new Promise((r) => setTimeout(r, 1)); return m.get(k); } catch { throw new Error(k); } }\nexport function set(k, v) { m.set(k, v); }\n');
  const out = runExplainLane(root, 'Explain cache.mjs in NOTES.md and fix the stale read');
  assert.ok(out && out.partial === true);
  assert.match(out.answer, /Not done yet: the rest/);
});

test('lanes: unknown helper never becomes identity; template lane preserves broader file', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'main.mjs'),
    "import { frobnicateWidget } from './widget.mjs';\nimport { test } from 'node:test';\nimport assert from 'node:assert';\ntest('w', () => assert.equal(frobnicateWidget(2), 4));\n");
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  const out = runRepairLane(root, 'Fix the failing tests');
  const widget = fs.existsSync(path.join(root, 'widget.mjs'))
    ? fs.readFileSync(path.join(root, 'widget.mjs'), 'utf8') : '';
  assert.doesNotMatch(widget, /args\[0\]/);
  void out;
  const root2 = tmp();
  const broader = "export const isProfane = (s) => /badword/.test(s);\nexport const cleanText = (s) => s.replace(/badword/g, '***');\nexport const VERSION = '2';\n";
  fs.writeFileSync(path.join(root2, 'filter.mjs'), broader);
  assert.equal(runFilterRedteamLane(root2, 'Red-team my filter in filter.mjs'), null);
  assert.equal(fs.readFileSync(path.join(root2, 'filter.mjs'), 'utf8'), broader);
});

test('tool salvage: narrated chunks become ordered write_file calls', () => {
  const text = [
    'Chunk 2 of src/app.ts:', '```ts', 'export const b = 2;', '```',
    'Chunk 1 of src/app.ts:', '```ts', 'export const a = 1;', '```',
    'Now tests/app.test.ts:', '```ts', 'import assert from "node:assert";', '```',
  ].join('\n');
  const calls = extractNarratedFileBlocks(text);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args.path, 'src/app.ts');
  assert.match(calls[0].args.content, /a = 1;\nexport const b/);
  assert.deepEqual(repairReply(text).calls.map((c) => c.args.path), ['src/app.ts', 'tests/app.test.ts']);
  assert.deepEqual(extractNarratedFileBlocks('For example:\n```js\nconst x = 1;\n```'), []);
});

test('tool salvage: correction hint carries actual error and concrete example; scope is structural', () => {
  const hint = shortFormatHint({
    textProtocolIntendedTool: 'write_file',
    textProtocolErrors: ['write_file args.content must be a string, got number'],
  });
  assert.match(hint, /Actual error: write_file args\.content must be a string/);
  assert.match(hint, /"path":"src\/app\.mjs","content"/);
  const scope = taskToolScope('fix src/auth.ts and tests/auth.test.ts');
  assert.equal(scope('repo_map'), true);
  assert.equal(scope('browser'), false);
  assert.ok(scopedToolNames(scope).includes('write_file'));
  const filtered = scopeFilterSystemText('Call repo_map first.\nUse read_file.\nBrowser drives Chromium.',
    (n) => n === 'read_file');
  assert.equal(filtered, 'Use read_file.');
});

test('route gate: validity scored, prose fails, shared pool not parallel-burned', async () => {
  assert.equal(scoreGateReply({ text: 'code DONE' }).validity, 0);
  const calls = [
    { name: 'write_file', args: { path: 'x.mjs', content: 'export const a = 1;' } },
    { name: 'edit_file', args: { path: 'x.mjs', old_string: '1', new_string: '2' } },
    { name: 'run_tests', args: { command: 'node --test x.mjs' } },
  ];
  assert.equal(scoreGateReply({ toolCalls: calls }).validity, 1);
  const probed = [];
  const out = await runRoutePrecheck(
    [{ provider: 'pool', id: 'a' }, { provider: 'pool', id: 'b' }, { provider: 'other', id: 'c' }, { provider: 'third', id: 'd' }],
    async (m) => { probed.push(`${m.provider}/${m.id}`); return { text: '', toolCalls: calls }; },
  );
  assert.deepEqual(probed, ['pool/a', 'other/c'], 'one per provider, stop at 2 passers');
  assert.equal(out.passers.length, 2);
  // Validity beats speed in the lease; EWMA decays a failing route.
  const state = createGateRouteState([
    { name: 'fast-narrator', ok: true, ms: 100, validity: 0.4, model: { provider: 'x', id: '1' } },
    { name: 'slow-valid', ok: true, ms: 5000, validity: 1, model: { provider: 'y', id: '2' } },
  ]);
  assert.equal(pickGateRoute(state.routes).name, 'slow-valid');
  recordGateStepOutcome(state.routes, 'slow-valid', false);
  assert.ok(state.routes.find((r) => r.name === 'slow-valid').ewma < 1);
});

test('route fit: Abliterated-sized slice prompt compacts; oversize route demoted', () => {
  const long = `Slice 1 of 3: core.\nFiles for this slice: src/a.ts\n${'x'.repeat(5000)}\nPinned spec (compact):\nDeliverables: src/a.ts\nConstraints: exactly 3 tests`;
  const out = prepareAbliteratedMessages([{ role: 'user', content: long }], { tools: [{ name: 'write_file' }] });
  assert.ok(out.promptChars <= 3500, String(out.promptChars));
  assert.match(out.messages[0].content, /Deliverables: src\/a\.ts/);
  const ordered = orderRoutesByPromptFit(
    [{ provider: 'abliteratedai', id: 'a' }, { provider: 'kilo', id: 'b' }], 9000);
  assert.equal(ordered[0].provider, 'kilo');
});

test('grounding: invented quote amount/date/name flagged, exact rate arithmetic passes', () => {
  const source = 'Gutter cleaning $1.75/ft. Downspouts $15 each. GST 5%.';
  const prompt = 'quote 120 ft gutter cleaning and 4 downspouts using rates.md, write quote.md';
  assert.deepEqual(quoteContentIssues(
    'Subtotal $270.00 GST $13.50 Total $283.50', { prompt, sourceTexts: [source] }), []);
  const bad = quoteContentIssues(
    'Prepared for John Smith on 2026-01-15. Total $999.00', { prompt, sourceTexts: [source] });
  assert.deepEqual(bad.map((i) => i.kind).sort(),
    ['invented-quote-amount', 'invented-quote-date', 'invented-quote-name']);
  const root = tmp();
  fs.writeFileSync(path.join(root, 'rates.md'),
    'Gutter cleaning: $1.75/ft\nDownspout replacement: $15 each\nGST 5%\n');
  const lane = runBusinessMoneyLane(root, prompt);
  assert.ok(lane && lane.verified);
  const body = fs.readFileSync(path.join(root, 'quote.md'), 'utf8');
  assert.match(body, /Total: \$283\.50/);
  assert.doesNotMatch(body, /Prepared for|Date:/);
});

test('checkpoint: follow-up separate, main preserved and resumes first', async () => {
  const root = tmp();
  const main = checkpointSnapshot({ coding: true }, {
    prompt: 'Build the main gutter app with modules alpha to zeta', sessionId: 'sess1',
    completionState: 'partial',
  });
  await writeTaskCheckpoint(root, main);
  const follow = checkpointSnapshot({ coding: true }, {
    prompt: 'Also write a small follow-up note', sessionId: 'sess1',
    taskRole: 'followup', parentPromptHash: main.promptHash,
  });
  await writeTaskCheckpoint(root, follow);
  const open = await listOpenCheckpoints(root);
  assert.ok(open.length >= 2, JSON.stringify(open.map((r) => r.prompt)));
  assert.equal(open[0].taskRole, 'main');
  assert.match(open[0].prompt, /main gutter app/);
  assert.ok(open.some((r) => r.taskRole === 'followup'));
});

test('effort: terse compound/repo/file work is deep', () => {
  for (const prompt of ['fix auth.ts and add tests', 'implement SPEC.md in src/app.py',
    'refactor the repo parser', 'explain cache.mjs and fix it']) {
    assert.equal(selectEffort(prompt), 'deep', prompt);
    assert.equal(chooseEffort(prompt), 'deep', prompt);
  }
  assert.ok(complexSignals('fix auth.ts and add tests').length >= 1);
  assert.equal(selectEffort('hi'), 'fast');
});

test('verification: nested pytest/tsc discovered, smoke/syntax not evidence', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'apps/web/src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'apps/web/tsconfig.json'), '{}');
  fs.writeFileSync(path.join(root, 'apps/web/src/app.ts'), 'export const a = 1;\n');
  fs.mkdirSync(path.join(root, 'services/api/tests'), { recursive: true });
  fs.writeFileSync(path.join(root, 'services/api/tests/test_api.py'), 'def test_x():\n    assert True\n');
  const nested = await detectNestedVerifyCommands(root, ['apps/web/src/app.ts']);
  assert.ok(nested.some((n) => n.kind === 'tsc'), JSON.stringify(nested));
  assert.ok(nested.some((n) => n.kind === 'pytest'), JSON.stringify(nested));
  assert.equal(isWeakCheckCommand('node --check src/a.mjs'), true);
  assert.equal(isWeakCheckCommand('node --test smoke.test.mjs'), true);
  assert.equal(isRecordedPassedCheck({
    command: 'node --test x.test.mjs', status: 'passed',
    output: 'ok smoke: a is exported\npass 1',
  }), false);
  const plan = buildSlicePlan('Build src/a.mjs and tests/a.test.mjs');
  const defs = sliceSpecDeficiencies({
    plan, slice: plan.slices[0],
    finalFiles: {
      'src/a.mjs': 'export const a = 1;\n',
      'tests/a.test.mjs': "import { test } from 'node:test';\ntest('smoke: a is exported', () => {});\n",
    },
    changedFiles: ['src/a.mjs', 'tests/a.test.mjs'],
    test: { tests: 1, pass: 1, fail: 0, ok: true },
  });
  assert.ok(defs.some((d) => /smoke/.test(d)), defs.join('; '));
});

test('context: pinned spec survives digest compaction', () => {
  const out = digest([{ role: 'user', content: `Implement docs/SPEC.md in src/app.ts and tests/app.test.ts exactly 9 tests rate $1.75/ft must never rewrite SPEC.md ${'x'.repeat(600)}` }]);
  assert.match(out, /Pinned spec/);
  assert.match(out, /Deliverables: src\/app\.ts, tests\/app\.test\.ts/);
  assert.match(out, /Inputs \(read, do not rewrite\): docs\/SPEC\.md/);
});
