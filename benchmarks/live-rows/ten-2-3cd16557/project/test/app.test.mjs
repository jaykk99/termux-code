// Recipe Box CLI - generated tests. Generated from spec by termux-code templates;
// edit the spec or the domain module, not this file by hand.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, recipesCrud, NotFoundError, ConflictError } from '../src/store.mjs';
import { validateRecord, ValidationError } from '../src/validation.mjs';
import { JsonFileStore, unwrapDatabase, wrapDatabase, PersistenceError } from '../src/persistence.mjs';
import { searchRecipes, tokenize, SearchIndex } from '../src/search.mjs';
import { transitionRecipe, priceBreakdown, summarizeRecipes, isOverdue, lowStockParts, formatMoney } from '../src/domain.mjs';
import { parseArgs, runCommand, helpText, UsageError } from '../src/cli.mjs';
import { createRouter, compilePattern, matchRoute, ROUTES, HttpError } from '../src/router.mjs';
import { createContext } from '../src/app.mjs';

const SAMPLE = {"title":"Roof gutter cleaning","cuisine":"123 Main Street","servings":2,"prepMinutes":2,"instructions":"123 Main Street","status":"draft"};
const REQUIRED = ["title","cuisine","servings","prepMinutes","instructions","status"];
const validateOne = (input, options) => validateRecord('recipes', 'recipe', input, options);
function variant(n) {
  const out = { ...SAMPLE };
  
  return out;
}
function seeded() {
  const store = new Store();
  const record = recipesCrud.create(store, { ...SAMPLE });
  return { store, record };
}
test('validation accepts a valid recipe', () => {
  const record = validateOne({ ...SAMPLE });
  for (const name of REQUIRED) assert.notEqual(record[name], undefined, name);
  assert.equal(record.status, "draft");
});
test('validation rejects missing required fields by name', () => {
  assert.throws(() => validateOne({}), (error) => {
    assert.ok(error instanceof ValidationError);
    for (const name of REQUIRED) {
      assert.ok(error.errors.some((line) => line.includes(name)), name);
    }
    return true;
  });
});
test('validation rejects unknown fields and bad values', () => {
  assert.throws(() => validateOne({ ...SAMPLE, unknownField: 1 }), /unknownField/);
  assert.throws(() => validateOne({ ...SAMPLE, status: 'bogus' }), /status/);
  const numeric = null;
  if (numeric) assert.throws(() => validateOne({ ...SAMPLE, [numeric]: -999999 }), new RegExp(numeric));
});
test('store CRUD round trip with versioning', () => {
  const { store, record } = seeded();
  assert.equal(recipesCrud.get(store, record.id).id, record.id);
  const patchField = "title";
  const updated = recipesCrud.update(store, record.id, { [patchField]: SAMPLE[patchField] }, record.version);
  assert.equal(updated.version, record.version + 1);
  assert.throws(() => recipesCrud.update(store, record.id, { [patchField]: SAMPLE[patchField] }, record.version), ConflictError);
  assert.equal(recipesCrud.remove(store, record.id).id, record.id);
  assert.throws(() => recipesCrud.get(store, record.id), NotFoundError);
});
test('store counts and transaction rollback', () => {
  const { store } = seeded();
  assert.equal(store.counts()['recipes'], 1);
  const before = store.counts();
  assert.throws(() => store.transaction(() => {
    recipesCrud.create(store, variant(7));
    throw new Error('boom');
  }), /boom/);
  assert.deepEqual(store.counts(), before);
});

test('persistence saves, loads, detects corruption and recovers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-box-cli-'));
  const file = join(dir, 'db.json');
  const { store, record } = seeded();
  const fileStore = new JsonFileStore(file);
  fileStore.saveFrom(store);
  const restored = new Store();
  const info = fileStore.loadInto(restored);
  assert.equal(info.counts['recipes'], 1);
  assert.equal(restored.collection('recipes').all()[0].id, record.id);
  fileStore.saveFrom(store);
  writeFileSync(file, '{"checksum":"bad","body":"{}"}');
  const recovered = new JsonFileStore(file).load();
  assert.ok(recovered.recoveredFrom);
  assert.equal(recovered.data['recipes'].length, 1);
});
test('persistence checksum envelope rejects tampering', () => {
  const wrapped = wrapDatabase({"recipes":[],"ingredients":[],"meal-plans":[]});
  assert.equal(unwrapDatabase(wrapped).schemaVersion, 1);
  const tampered = wrapped.replace('schemaVersion', 'schemaVersioX');
  assert.throws(() => unwrapDatabase(tampered), PersistenceError);
});
test('persistence rejects a tampered envelope and bad imports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tamper-'));
  const file = join(dir, 'db.json');
  writeFileSync(file, JSON.stringify({ checksum: 'x', body: '{}' }));
  assert.throws(() => new JsonFileStore(file).load(), PersistenceError);
  const ctx = createContext({});
  const exporter = new JsonFileStore(join(dir, 'x.json'));
  assert.throws(() => exporter.importJson(ctx.store, 'not json'), PersistenceError);
});
test('search finds seeded record by term and tokenizes', () => {
  const { store } = seeded();
  const hits = searchRecipes(store, "roof");
  assert.equal(hits.total, 1);
  assert.ok(hits.rows[0]._score > 0);
  assert.deepEqual(tokenize('Roof, GUTTER!'), ['roof', 'gutter']);
  const index = new SearchIndex(["title"]);
  index.rebuild(store.collection('recipes').all());
  assert.equal(index.stats().documents, 1);
  assert.throws(() => searchRecipes(store, '', { filters: { bogus: 'x' } }), /unknown/);
});
test('search pagination is stable', () => {
  const { store } = seeded();
  for (let i = 0; i < 4; i++) recipesCrud.create(store, variant(i));
  const page = searchRecipes(store, '', { limit: 2, offset: 0 });
  assert.equal(page.total, 5);
  assert.equal(page.rows.length, 2);
  assert.equal(page.hasMore, true);
});
test('domain transition moves status and rejects illegal moves', () => {
  const { store, record } = seeded();
  const moved = transitionRecipe(store, record.id, "published");
  assert.equal(moved.status, "published");
  assert.throws(() => transitionRecipe(store, record.id, 'bogus-status'), /cannot move|unknown|Conflict/);
});
test('domain summary, pricing and money formatting', () => {
  const { store } = seeded();
  const summary = summarizeRecipes(store);
  assert.equal(summary.total, 1);
  const pricing = priceBreakdown({ servings: 10000 });
  assert.ok(pricing.totalCents >= 10000);
  assert.match(formatMoney(123456), /1,234\.56/);
  assert.equal(typeof isOverdue({ status: "draft", dueDate: '2020-01-01' }, '2020-01-03'), 'boolean');
  assert.ok(Array.isArray(lowStockParts(store)));
});
test('cli parser rejects unknown flags and help lists commands', () => {
  assert.throws(() => parseArgs(['--bogus', 'x'], 'recipes'), UsageError);
  assert.match(helpText(), /add/);
  assert.match(helpText(), /list/);
});
test('cli commands create, list, show, search and report', () => {
  const ctx = createContext({});
  const created = runCommand(ctx, ['add', ...["--title","Roof gutter cleaning","--cuisine","123 Main Street","--servings","2","--prep-minutes","2","--instructions","123 Main Street","--status","draft"]]);
  assert.match(created.message, /created/);
  assert.equal(runCommand(ctx, ['list']).data.total, 1);
  assert.equal(runCommand(ctx, ['show', created.data.id]).data.id, created.data.id);
  assert.equal(runCommand(ctx, ['search', "roof"]).data.total, 1);
  assert.equal(runCommand(ctx, ['report']).data.summary.total, 1);
  assert.throws(() => runCommand(ctx, ['nope']), UsageError);
});
test('cli export returns all collections', () => {
  const ctx = createContext({});
  runCommand(ctx, ['add', ...["--title","Roof gutter cleaning","--cuisine","123 Main Street","--servings","2","--prep-minutes","2","--instructions","123 Main Street","--status","draft"]]);
  const exported = runCommand(ctx, ['export']);
  assert.equal(exported.data.data['recipes'].length, 1);
});
test('router dispatches CRUD, search and errors without sockets', async () => {
  const ctx = createContext({});
  const handle = createRouter(ctx);
  const health = await handle('GET', '/health');
  assert.equal(health.body.ok, true);
  const created = await handle('POST', '/recipes', { ...SAMPLE });
  assert.equal(created.status, 201);
  const fetched = await handle('GET', '/recipes/' + created.body.id);
  assert.equal(fetched.body.id, created.body.id);
  const searched = await handle('GET', '/recipes/search?q=' + "roof");
  assert.equal(searched.body.total, 1);
  await assert.rejects(() => handle('GET', '/nope'), (error) => error.status === 404);
  await assert.rejects(() => handle('PUT', '/recipes'), (error) => error.status === 405);
  const removed = await handle('DELETE', '/recipes/' + created.body.id);
  assert.equal(removed.body.removed, created.body.id);
});
test('router summary and validation error shapes', async () => {
  const ctx = createContext({});
  const handle = createRouter(ctx);
  const summary = await handle('GET', '/reports/summary');
  assert.equal(summary.body.summary.total, 0);
  await assert.rejects(() => handle('POST', '/recipes', {}),
    (error) => error.status === 422 && Array.isArray(error.errors));
});
test('router pattern compilation extracts params', () => {
  const compiled = compilePattern('/recipes/:id/transition');
  assert.deepEqual(compiled.params, ['id']);
  assert.ok(compiled.regex.test('/recipes/rec_1/transition'));
  assert.equal(matchRoute(ROUTES, 'GET', '/health').route.path, '/health');
  assert.ok(new HttpError(418, 'teapot') instanceof Error);
});
test('app context persists to disk and reloads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-box-cli-ctx-'));
  const dbPath = join(dir, 'db.json');
  const ctx = createContext({ dbPath });
  runCommand(ctx, ['add', ...["--title","Roof gutter cleaning","--cuisine","123 Main Street","--servings","2","--prep-minutes","2","--instructions","123 Main Street","--status","draft"]]);
  ctx.close();
  const reopened = createContext({ dbPath });
  assert.equal(reopened.store.counts()['recipes'], 1);
  assert.ok(readFileSync(dbPath, 'utf8').length > 10);
  reopened.close();
});
