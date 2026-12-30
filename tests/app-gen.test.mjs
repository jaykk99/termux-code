import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expandSpec, generateToDisk } from '../lib/app-gen/generate.mjs';
import { adaptiveChunk } from '../lib/large-write.mjs';
import { moduleStepBudget } from '../lib/big-build.mjs';
import { runTool } from '../lib/tools.mjs';

function nestedTestEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key === 'NODE_TEST_CONTEXT' || key.startsWith('NODE_TEST_')) delete env[key];
  }
  return env;
}

function runGeneratedSuite(dir, { env = nestedTestEnv(), reporter = '' } = {}) {
  return new Promise((resolve) => {
    const args = reporter ? ['--test', `--test-reporter=${reporter}`] : ['--test'];
    execFile('node', args, { cwd: dir, timeout: 60000, env }, (err, stdout, stderr) => {
      const text = stdout + stderr;
      // Spec reporter prints "ℹ tests N"; TAP (CI non-TTY on
      // Node 20/22) prints "# tests N". Accept both summary lines.
      const count = /^(?:ℹ|#) tests (\d+)\s*$/m.exec(text);
      resolve({ code: err?.code ?? 0, total: count ? Number(count[1]) : 0, text });
    });
  });
}

async function assertGeneratedSuitePasses(dir, opts = {}) {
  const out = await runGeneratedSuite(dir, opts);
  assert.ok(out.total > 0, `inner suite ran zero tests:\n${out.text.slice(-800)}`);
  assert.equal(out.code, 0, out.text.slice(-800));
  return out;
}

const spec = {
  app: { name: 'job-tracker', title: 'Workshop Job Tracker', currency: 'CAD' },
  collections: [
    { name: 'jobs', singular: 'job', idPrefix: 'job', searchFields: ['title', 'notes'], sortFields: ['dueDate', 'priceCents'],
      fields: [
        { name: 'title', type: 'string', required: true, minLength: 3, maxLength: 80 },
        { name: 'status', type: 'enum', required: true, values: ['quoted', 'scheduled', 'done', 'paid', 'cancelled'], default: 'quoted', index: true },
        { name: 'priceCents', type: 'integer', required: true, min: 0, max: 10000000 },
        { name: 'depositCents', type: 'integer', required: false, default: 0, min: 0 },
        { name: 'dueDate', type: 'date', required: false, index: true },
        { name: 'notes', type: 'string', required: false, maxLength: 2000 },
        { name: 'tags', type: 'stringArray', required: false, maxItems: 12 },
      ] },
    { name: 'customers', singular: 'customer', idPrefix: 'cust', searchFields: ['name'], sortFields: ['name'],
      fields: [
        { name: 'name', type: 'string', required: true, minLength: 2, maxLength: 80 },
        { name: 'email', type: 'email', required: true, unique: true },
        { name: 'active', type: 'boolean', required: false, default: true },
      ] },
    { name: 'parts', singular: 'part', idPrefix: 'part', searchFields: ['name', 'sku'], sortFields: ['quantity'],
      fields: [
        { name: 'sku', type: 'string', required: true, unique: true, pattern: '^[A-Z0-9][A-Z0-9-]*$' },
        { name: 'name', type: 'string', required: true },
        { name: 'quantity', type: 'integer', required: true, min: 0 },
        { name: 'reorderLevel', type: 'integer', required: false, default: 0, min: 0 },
      ] },
  ],
  domain: { primary: 'jobs', statusField: 'status', priceField: 'priceCents', depositField: 'depositCents',
    closedStatuses: ['paid', 'cancelled'], overdueStatuses: ['scheduled'], taxRateBps: 1200,
    transitions: { quoted: ['scheduled', 'cancelled'], scheduled: ['done', 'cancelled'], done: ['paid'], paid: [], cancelled: [] } },
  commands: [
    { name: 'add', action: 'create', collection: 'jobs', help: 'Add a job' },
    { name: 'list', action: 'list', collection: 'jobs', help: 'List jobs' },
    { name: 'show', action: 'get', collection: 'jobs', help: 'Show one job' },
    { name: 'search', action: 'search', collection: 'jobs', help: 'Search jobs' },
    { name: 'transition', action: 'transition', collection: 'jobs', help: 'Move status' },
    { name: 'low-stock', action: 'lowStock', collection: 'parts', help: 'Low stock parts' },
    { name: 'report', action: 'summary', help: 'Summary report' },
  ],
  routes: [
    { method: 'GET', path: '/health', action: 'health' },
    { method: 'GET', path: '/jobs', action: 'list', collection: 'jobs' },
    { method: 'POST', path: '/jobs', action: 'create', collection: 'jobs' },
    { method: 'GET', path: '/jobs/:id', action: 'get', collection: 'jobs' },
    { method: 'DELETE', path: '/jobs/:id', action: 'remove', collection: 'jobs' },
  ],
};

test('expandSpec generates 1000+ substantive lines, padding gate passes', () => {
  const { files, gate } = expandSpec(spec);
  assert.equal(files.length, 11);
  assert.equal(gate.ok, true, gate.failures?.join('; '));
});

test('layout maps roles to user-named paths and rewrites imports', () => {
  const mapped = { ...spec, layout: { validation: 'src/models.mjs', test: 'test/store.test.mjs' } };
  const { files } = expandSpec(mapped);
  const paths = files.map((f) => f.path);
  assert.ok(paths.includes('src/models.mjs'));
  assert.ok(paths.includes('test/store.test.mjs'));
  const store = files.find((f) => f.path === 'src/store.mjs');
  assert.match(store.text, /from '\.\/models\.mjs'/);
  const suite = files.find((f) => f.path === 'test/store.test.mjs');
  assert.match(suite.text, /from '\.\.\/src\/models\.mjs'/);
});

test('generated app on disk passes its own suite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-appgen-'));
  generateToDisk(spec, dir);
  const out = await assertGeneratedSuitePasses(dir);
  assert.ok(out.total >= 19, `expected the full generated suite, got ${out.total} tests:\n${out.text.slice(-800)}`);
});

test('generated suite count parses TAP reporter summary (CI non-TTY)', async () => {
  // CI on Node 20/22 runs the inner suite under TAP ("# tests 19"), not the
  // spec reporter ("ℹ tests 19"); the count must parse either format or the
  // suite reads as zero tests. Force TAP so this holds on any Node version.
  const dir = mkdtempSync(join(tmpdir(), 'tc-appgen-tap-'));
  generateToDisk(spec, dir);
  const out = await assertGeneratedSuitePasses(dir, { reporter: 'tap' });
  assert.match(out.text, /^# tests \d+\s*$/m, out.text.slice(-800));
  assert.ok(out.total >= 19, `expected the full generated suite, got ${out.total} tests:\n${out.text.slice(-800)}`);
});

test('raw full spec gets export, search before :id, and reports summary', () => {
  const { files } = expandSpec(spec);
  const cli = files.find((f) => f.path === 'src/cli.mjs').text;
  assert.match(cli, /export function cmdExport/);
  assert.match(cli, /'export': \{/);
  const router = files.find((f) => f.path === 'src/router.mjs').text;
  const searchAt = router.indexOf("path: '/jobs/search'");
  const idAt = router.indexOf("path: '/jobs/:id'");
  assert.ok(searchAt >= 0, 'search route is generated');
  assert.ok(idAt > searchAt, 'search route comes before /:id so it cannot be shadowed');
  assert.ok(router.includes("path: '/reports/summary'"), 'summary route is generated');
  const suite = files.find((f) => f.path === 'test/app.test.mjs').text;
  assert.ok(suite.includes("test('cli export returns all collections'"));
  assert.ok(suite.includes("'/jobs/search?q='"));
  assert.ok(suite.includes("'/reports/summary'"));
});

test('nested test env is scrubbed and a zero-test inner run fails', async () => {
  const env = nestedTestEnv();
  assert.ok(!('NODE_TEST_CONTEXT' in env));
  const dir = mkdtempSync(join(tmpdir(), 'tc-appgen-zero-'));
  writeFileSync(join(dir, 'empty.test.mjs'), '// no tests here\n');
  const leaked = { env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' } };
  const skipped = await runGeneratedSuite(dir, leaked);
  assert.equal(skipped.total, 0, skipped.text);
  await assert.rejects(() => assertGeneratedSuitePasses(dir, leaked), /zero tests/);
});

test('kebab-case collection names generate valid identifiers, quoted keys and passing tests', async () => {
  const hyphen = structuredClone(spec);
  hyphen.collections.push({ name: 'meal-plans', singular: 'mealPlan', idPrefix: 'mp',
    searchFields: ['title'], sortFields: ['title'], fields: [
      { name: 'title', type: 'string', required: true, minLength: 2, maxLength: 80 },
      { name: 'servings', type: 'integer', required: true, min: 1 },
    ] });
  const { files, gate } = expandSpec(hyphen);
  assert.equal(gate.ok, true);
  const store = files.find((f) => f.path === 'src/store.mjs').text;
  assert.match(store, /"meal-plans": \{/);
  assert.match(store, /export const mealPlansCrud =/);
  assert.ok(!/meal-plansCrud/.test(store));
  assert.match(files.find((f) => f.path === 'src/search.mjs').text, /export function searchMealPlans/);
  const dir = mkdtempSync(join(tmpdir(), 'tc-appgen-hyphen-'));
  generateToDisk(hyphen, dir);
  await assertGeneratedSuitePasses(dir);
});

test('bad spec bounces with named errors, nothing generated', () => {
  assert.throws(() => expandSpec({ app: { name: 'Bad Name' }, collections: [] }), /invalid spec/);
});

test('expand_app_spec tool writes files, keeps existing on re-run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-expand-'));
  writeFileSync(join(dir, 'app-spec.json'), JSON.stringify(spec));
  const first = await runTool('expand_app_spec', { spec_path: 'app-spec.json' }, { root: dir });
  assert.match(first, /wrote 11 files/);
  assert.match(first, /PADDING CHECK: PASS/);
  assert.ok(existsSync(join(dir, 'src/cli.mjs')));
  const second = await runTool('expand_app_spec', { spec_path: 'app-spec.json' }, { root: dir });
  assert.match(second, /Kept existing, not overwritten/);
  const bad = await runTool('expand_app_spec', { spec_path: 'nope.json' }, { root: dir });
  assert.match(bad, /could not read\/parse/);
});

test('adaptiveChunk probes up on clean landings, halves on truncation', () => {
  let st = { chunk: 2000, cleanStreak: 0, cooldown: 0 };
  st = adaptiveChunk(st, { landed: true });
  st = adaptiveChunk(st, { landed: true });
  assert.equal(st.chunk, 2600);
  st = adaptiveChunk(st, { truncated: true });
  assert.equal(st.chunk, 1300);
  assert.equal(st.cooldown, 3);
  assert.equal(adaptiveChunk({ chunk: 3200 }, { health: 0.2 }).chunk, 1400);
  assert.equal(adaptiveChunk({ chunk: 3200 }, { etaSeconds: 200 }).chunk, 1400);
});

test('moduleStepBudget sizes by budget, not flat 6', () => {
  assert.ok(moduleStepBudget({ minLines: 120 }) <= 6);
  assert.ok(moduleStepBudget({ budgetLines: 180, testBudgetLines: 108 }) >= 7);
  assert.ok(moduleStepBudget({ budgetLines: 400 }) <= 12);
});

test('compact spec authoring normalizes identifiers/types and expands a passing app', async () => {
  const { buildSpecFromCompact } = await import('../lib/app-gen/spec-step.mjs');
  const result = buildSpecFromCompact({
    action: 'author',
    app_name: 'Recipe Box CLI',
    title: 'Recipe Box CLI',
    collections: [
      { name: 'recipes', singular: 'recipe', fields: ['title:str', 'prep-minutes:int', 'servings:int:min=1', 'status:enum:draft|published|archived'] },
      { name: 'ingredients', singular: 'ingredient', fields: { name: 'string', calories: 'int', unit: 'string', wholeFood: 'bool' } },
      { name: 'meal_plans', fields: ['name:string', 'day:date', 'recipeId:string', 'servings:int', 'notes:string:optional'] },
    ],
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.gateOk, true);
  assert.equal(result.spec.app.name, 'recipe-box-cli');
  assert.deepEqual(result.spec.collections.map((c) => c.name), ['recipes', 'ingredients', 'meal-plans']);
  assert.equal(result.spec.collections[0].fields[1].name, 'prepMinutes');
  assert.equal(result.spec.collections[0].fields[1].type, 'integer');
  assert.equal(result.spec.collections[2].singular, 'mealPlan');
  const dir = mkdtempSync(join(tmpdir(), 'tc-compact-'));
  generateToDisk(result.spec, dir);
  await assertGeneratedSuitePasses(dir);
});

test('invalid compact specs return exact schema errors and write nothing; wrong shapes are named', async () => {
  const { buildSpecFromCompact } = await import('../lib/app-gen/spec-step.mjs');
  const { validateSpec } = await import('../lib/app-gen/spec-util.mjs');
  const bad = buildSpecFromCompact({ app_name: 'Recipe Box', collections: [{ name: 'recipes', singular: 'recipe', fields: ['status:enum'] }] });
  assert.ok(bad.errors.some((e) => e.includes('enum needs 2+ values')), bad.errors.join('; '));
  assert.ok(bad.errors.some((e) => /need at least 3 collections/.test(e)), bad.errors.join('; '));
  assert.ok(!bad.files);
  const wrongShape = validateSpec({ app: { name: 'x', title: 'X' }, collections: { recipes: { fields: ['title'] } }, roles: [], storage: {} });
  assert.ok(wrongShape.some((e) => /collections must be a non-empty array/.test(e)), wrongShape.join('; '));
  assert.ok(wrongShape.some((e) => e.includes('unknown top-level key(s) roles, storage')), wrongShape.join('; '));
  // Raw field/collection shape errors must never throw a TypeError.
  const nulls = validateSpec({ app: { name: 'x', title: 'X' }, collections: [null, { name: 'recipes', singular: 'recipe', fields: [null, { name: 'bad-name', type: 'str' }] }] });
  assert.ok(nulls.some((e) => /collections\[0\] must be an object/.test(e)), nulls.join('; '));
  assert.ok(nulls.some((e) => /fields\[0\] must be an object/.test(e)), nulls.join('; '));
  assert.ok(nulls.some((e) => /field name "bad-name" must be camelCase/.test(e)), nulls.join('; '));
  assert.ok(nulls.some((e) => /unknown type "str"/.test(e)), nulls.join('; '));
});

test('app_spec tool authors one-call compact spec, returns errors on invalid input, and repairs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-appspec-'));
  const goodCols = [
    { name: 'recipes', singular: 'recipe', fields: ['title:string', 'cuisine:string', 'servings:integer', 'prepMinutes:integer', 'instructions:string', 'status:enum:draft|published|archived'] },
    { name: 'ingredients', singular: 'ingredient', fields: ['name:string', 'calories:integer', 'unit:string', 'category:string', 'wholeFood:boolean'] },
    { name: 'meal-plans', singular: 'mealPlan', fields: ['name:string', 'day:date', 'recipeId:string', 'servings:integer', 'notes:string'] },
  ];
  const bad = await runTool('app_spec', { action: 'author', app_name: 'Recipe Box CLI', collections: [{ name: 'recipes', singular: 'recipe', fields: ['title:str', 'status:enum'] }] }, { root: dir });
  assert.match(bad, /^APP_SPEC_INVALID/);
  assert.match(bad, /enum needs 2\+ values/);
  assert.deepEqual(readdirSync(dir), [], 'nothing written on invalid spec');
  const good = await runTool('app_spec', { action: 'author', app_name: 'Recipe Box CLI', title: 'Recipe Box CLI', collections: goodCols }, { root: dir });
  assert.match(good, /^Wrote app-spec\.json and expanded 11 files/);
  assert.ok(existsSync(join(dir, 'app-spec.json')));
  assert.ok(existsSync(join(dir, 'src/store.mjs')));
  const saved = JSON.parse(readFileSync(join(dir, 'app-spec.json'), 'utf8'));
  assert.equal(saved.app.name, 'recipe-box-cli');
});

test('app_spec piece-by-piece start/add_collection/add_field/finalize works', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-appspec-pieces-'));
  const start = await runTool('app_spec', { action: 'start', app_name: 'job tracker', title: 'Job Tracker' }, { root: dir });
  assert.match(start, /Started app-spec draft/);
  for (const col of [
    { name: 'jobs', singular: 'job', fields: ['title:string', 'status:enum:quoted|scheduled|done', 'priceCents:integer', 'notes:string', 'dueDate:date'] },
    { name: 'customers', singular: 'customer', fields: ['name:string', 'email:email', 'phone:phone:optional', 'active:boolean'] },
    { name: 'parts', singular: 'part', fields: ['name:string', 'sku:string', 'quantity:integer', 'reorderLevel:integer'] },
  ]) {
    const added = await runTool('app_spec', { action: 'add_collection', collection: col.name, name: col.name, singular: col.singular, fields: col.fields }, { root: dir });
    assert.match(added, /Added collection/, added);
  }
  const field = await runTool('app_spec', { action: 'add_field', collection: 'parts', field: 'unitCostCents:integer:optional' }, { root: dir });
  assert.match(field, /Added field parts\.unitCostCents/);
  const fin = await runTool('app_spec', { action: 'finalize' }, { root: dir });
  assert.match(fin, /^Wrote app-spec\.json and expanded 11 files/, fin);
  assert.ok(existsSync(join(dir, 'app-spec.json')));
});

test('specStepEligible covers plain app requests and excludes named-file builds and non-app work', async () => {
  const { specStepEligible, initialSpecNote } = await import('../lib/app-gen/spec-step.mjs');
  assert.ok(specStepEligible('build me a recipe box CLI with tests'));
  assert.ok(specStepEligible('build me a tool-lending web API service with tests'));
  assert.ok(specStepEligible('build me a personal money ledger app with tests'));
  assert.equal(specStepEligible('Build an app with tests: src/models.mjs, src/store.mjs, src/cli.mjs'), null);
  assert.equal(specStepEligible('build me a chess game engine with tests'), null);
  assert.equal(specStepEligible('fix the typo in README'), null);
  const note = initialSpecNote('build me a recipe box CLI with tests');
  assert.match(note, /app_spec/);
  assert.match(note, /action.*author/);
});

test('shrink guard rejects stub overwrite of a landed module', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-shrink-'));
  const big = Array.from({ length: 80 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
  writeFileSync(join(dir, 'mod.mjs'), big);
  const rejected = await runTool('write_file', { path: 'mod.mjs', content: '...\n' }, { root: dir });
  assert.match(rejected, /destroys landed work/);
  assert.equal(readFileSync(join(dir, 'mod.mjs'), 'utf8'), big);
  const empty = await runTool('write_file', { path: 'mod.mjs', content: '' }, { root: dir });
  assert.match(empty, /destroys landed work/);
});
