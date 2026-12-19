import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expandSpec, generateToDisk } from '../lib/app-gen/generate.mjs';
import { adaptiveChunk } from '../lib/large-write.mjs';
import { moduleStepBudget } from '../lib/big-build.mjs';
import { runTool } from '../lib/tools.mjs';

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
  const { execFile } = await import('node:child_process');
  const out = await new Promise((resolve) => {
    execFile('node', ['--test'], { cwd: dir, timeout: 60000 }, (err, stdout, stderr) =>
      resolve({ code: err?.code ?? 0, text: stdout + stderr }));
  });
  assert.equal(out.code, 0, out.text.slice(-800));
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
  const { execFile } = await import('node:child_process');
  const out = await new Promise((resolve) => {
    execFile('node', ['--test'], { cwd: dir, timeout: 60000 }, (err, stdout, stderr) =>
      resolve({ code: err?.code ?? 0, text: stdout + stderr }));
  });
  assert.equal(out.code, 0, out.text.slice(-800));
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

test('specFromPrompt expands inventory/jobs/notes/generic, rejects games', async () => {
  const { specFromPrompt, layoutFromNamedFiles } = await import('../lib/app-gen/spec-from-prompt.mjs');
  for (const prompt of ['inventory CLI app', 'job tracker schedule invoice app', 'notes bookmarks API', 'records manager app']) {
    const spec = specFromPrompt(prompt, ['src/models.mjs', 'src/store.mjs', 'src/report.mjs', 'src/cli.mjs', 'test/store.test.mjs', 'test/cli.test.mjs']);
    assert.ok(spec, prompt);
    assert.equal(spec.layout.validation, 'src/models.mjs');
    assert.equal(spec.layout.domain, 'src/report.mjs');
    assert.equal(spec.layout.test, 'test/store.test.mjs');
    const { gate } = expandSpec(spec);
    assert.equal(gate.ok, true, prompt);
  }
  assert.equal(specFromPrompt('chess game engine', []), null);
  assert.deepEqual(layoutFromNamedFiles(['src/server.mjs']), { router: 'src/server.mjs' });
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
