import { cap, js, header, collectionByName, cid } from './spec-util.mjs';

// App integration + generated tests. Tests are generated from the
// spec too (valid sample per field type, invalid sample per
// constraint), then hand-written domain tests can be added beside
// them. Generated assertions are real: they run the generated code.

export function generateApp(spec) {
  return `${header(spec, 'application entry point')}
import { Store } from './store.mjs';
import { JsonFileStore } from './persistence.mjs';
import { runCommand, formatResult, UsageError } from './cli.mjs';
import { listen } from './router.mjs';

export function createContext({ dbPath = null, store = new Store() } = {}) {
  const fileStore = dbPath ? new JsonFileStore(dbPath) : null;
  let loadInfo = null;
  if (fileStore) loadInfo = fileStore.loadInto(store);
  const autosave = fileStore ? fileStore.attachAutosave(store) : null;
  const ctx = {
    store,
    fileStore,
    loadInfo,
    persist() {
      if (autosave) return autosave.flush();
      return { saved: false };
    },
    exportJson() {
      const exporter = fileStore || new JsonFileStore('export.json');
      return exporter.exportJson(store);
    },
    close() {
      if (autosave) return autosave.stop();
      return { saved: false };
    },
  };
  return ctx;
}
export async function main(argv = process.argv.slice(2)) {
  const dbFlag = argv.indexOf('--db');
  const dbPath = dbFlag !== -1 ? argv[dbFlag + 1] : (process.env.${spec.app.name.replace(/-/g, '_').toUpperCase()}_DB || '${spec.app.name}.json');
  const json = argv.includes('--json');
  const cleaned = argv.filter((arg, i) => arg !== '--json' && !(dbFlag !== -1 && (i === dbFlag || i === dbFlag + 1)));
  const ctx = createContext({ dbPath });
  if (ctx.loadInfo?.warning) console.error('warning: ' + ctx.loadInfo.warning);
  try {
    if (cleaned[0] === 'serve') {
      const portFlag = cleaned.indexOf('--port');
      const port = portFlag !== -1 ? Number(cleaned[portFlag + 1]) : 3000;
      const { url } = await listen(ctx, port);
      console.log('${spec.app.title} listening at ' + url + ' (db: ' + dbPath + ')');
      return { serving: true, url };
    }
    const result = runCommand(ctx, cleaned);
    console.log(formatResult(result, { json }));
    ctx.close();
    return result;
  } catch (error) {
    ctx.close();
    if (error instanceof UsageError || error.status) {
      console.error('error: ' + error.message);
      if (Array.isArray(error.errors)) for (const line of error.errors) console.error('  - ' + line);
      process.exitCode = error.status === 404 ? 3 : 2;
      return { error: error.message };
    }
    throw error;
  }
}
const invokedDirectly = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (invokedDirectly) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
`;
}

function sampleValue(f) {
  switch (f.type) {
    case 'string': return f.pattern ? 'ABC-123' : (f.name === 'title' ? 'Roof gutter cleaning' : f.name === 'name' ? 'Ada Example' : '123 Main Street');
    case 'integer': return f.name.includes('Cents') ? 12500 : (f.min !== undefined && f.min > 1 ? f.min : 2);
    case 'number': return f.name === 'discountPercent' ? 10 : 4.5;
    case 'boolean': return true;
    case 'enum': return f.default || f.values[0];
    case 'date': return '2026-12-20';
    case 'email': return 'ada@example.com';
    case 'phone': return '+1 204 555 0100';
    case 'stringArray': return ['roof', 'gutter'];
    default: return 'x';
  }
}
export function sampleRecord(col, overrides = {}) {
  const record = {};
  for (const f of col.fields) if (f.required) record[f.name] = sampleValue(f);
  return { ...record, ...overrides };
}

export function generateTests(spec) {
  const primary = collectionByName(spec, spec.domain.primary) || spec.collections[0];
  const S = cap(primary.singular);
  const sample = sampleRecord(primary);
  const enumField = primary.fields.find((f) => f.type === 'enum');
  const statusField = spec.domain.statusField || enumField?.name;
  const firstStatus = enumField ? (enumField.default || enumField.values[0]) : null;
  const secondStatus = firstStatus
    ? ((spec.domain.transitions || {})[firstStatus] || [])[0] : null;
  const requiredNames = primary.fields.filter((f) => f.required && f.default === undefined).map((f) => f.name);
  const uniqueField = primary.fields.find((f) => f.unique);
  const searchField = (primary.searchFields || []).find((n) =>
    primary.fields.some((f) => f.name === n && f.type === 'string')) || requiredNames[0];
  const searchTerm = String(sample[searchField] || '').split(/\s+/)[0].toLowerCase();
  const kebab = (n) => n.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
  const cliFlags = primary.fields.filter((f) => f.required)
    .flatMap((f) => ['--' + kebab(f.name), String(sample[f.name])]);
  const collections = spec.collections.map((c) => c.name);
  const emptyDb = Object.fromEntries(collections.map((n) => [n, []]));
  const routeList = Array.isArray(spec.routes) ? spec.routes : [];
  const hasRoute = (method, p) => routeList.some((r) =>
    String(r?.method || '').toUpperCase() === method && r?.path === p);
  const hasSummaryRoute = hasRoute('GET', '/reports/summary');
  const cmdNames = new Set((spec.commands || []).map((c) => c.name));
  const hasCmd = (name) => cmdNames.has(name);
  const hasHealthRoute = hasRoute('GET', '/health');
  const hasCreateRoute = hasRoute('POST', `/${primary.name}`);
  const hasIdRoute = hasRoute('GET', `/${primary.name}/:id`);
  const hasSearchRoute = hasRoute('GET', `/${primary.name}/search`);
  const hasDeleteRoute = hasRoute('DELETE', `/${primary.name}/:id`);
  const hasCollectionPath = hasRoute('GET', `/${primary.name}`) || hasCreateRoute;
  const firstCmd = (spec.commands || [])[0]?.name || 'add';
  const probeRoute = routeList[0] || { method: 'GET', path: '/health' };
  const probeMethod = String(probeRoute.method || 'GET').toUpperCase();
  const probePath = String(probeRoute.path || '/health').replace(/:[^/]+/g, 'probe_id');
  return `${header(spec, 'generated tests')}
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, ${cid(primary.name)}Crud, NotFoundError, ConflictError } from '../src/store.mjs';
import { validateRecord, ValidationError } from '../src/validation.mjs';
import { JsonFileStore, unwrapDatabase, wrapDatabase, PersistenceError } from '../src/persistence.mjs';
import { search${cap(cid(primary.name))}, tokenize, SearchIndex } from '../src/search.mjs';
import { transition${S}, priceBreakdown, summarize${cap(cid(primary.name))}, isOverdue, lowStockParts, formatMoney } from '../src/domain.mjs';
import { parseArgs, runCommand, helpText, UsageError } from '../src/cli.mjs';
import { createRouter, compilePattern, matchRoute, ROUTES, HttpError } from '../src/router.mjs';
import { createContext } from '../src/app.mjs';

const SAMPLE = ${js(sample)};
const REQUIRED = ${js(requiredNames)};
const validateOne = (input, options) => validateRecord('${primary.name}', '${primary.singular}', input, options);
function variant(n) {
  const out = { ...SAMPLE };
  ${uniqueField ? `out.${uniqueField.name} = ${js(String(sample[uniqueField.name]).replace(/123$/, ''))} + (100 + n);` : ''}
  return out;
}
function seeded() {
  const store = new Store();
  const record = ${cid(primary.name)}Crud.create(store, { ...SAMPLE });
  return { store, record };
}
test('validation accepts a valid ${primary.singular}', () => {
  const record = validateOne({ ...SAMPLE });
  for (const name of REQUIRED) assert.notEqual(record[name], undefined, name);
  ${enumField ? `assert.equal(record.${enumField.name}, ${js(firstStatus)});` : ''}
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
  ${enumField ? `assert.throws(() => validateOne({ ...SAMPLE, ${enumField.name}: 'bogus' }), /${enumField.name}/);` : ''}
  const numeric = ${js((primary.fields.find((f) => f.type === 'integer' && f.min !== undefined) || {}).name || null)};
  if (numeric) assert.throws(() => validateOne({ ...SAMPLE, [numeric]: -999999 }), new RegExp(numeric));
});
test('store CRUD round trip with versioning', () => {
  const { store, record } = seeded();
  assert.equal(${cid(primary.name)}Crud.get(store, record.id).id, record.id);
  const patchField = ${js((primary.fields.find((f) => !f.required && f.type === 'string') || primary.fields[0]).name)};
  const updated = ${cid(primary.name)}Crud.update(store, record.id, { [patchField]: SAMPLE[patchField] }, record.version);
  assert.equal(updated.version, record.version + 1);
  assert.throws(() => ${cid(primary.name)}Crud.update(store, record.id, { [patchField]: SAMPLE[patchField] }, record.version), ConflictError);
  assert.equal(${cid(primary.name)}Crud.remove(store, record.id).id, record.id);
  assert.throws(() => ${cid(primary.name)}Crud.get(store, record.id), NotFoundError);
});
test('store counts and transaction rollback', () => {
  const { store } = seeded();
  assert.equal(store.counts()['${primary.name}'], 1);
  const before = store.counts();
  assert.throws(() => store.transaction(() => {
    ${cid(primary.name)}Crud.create(store, variant(7));
    throw new Error('boom');
  }), /boom/);
  assert.deepEqual(store.counts(), before);
});
${uniqueField ? `test('unique constraint on ${uniqueField.name} holds', () => {
  const { store } = seeded();
  assert.throws(() => ${cid(primary.name)}Crud.create(store, { ...SAMPLE }), ConflictError);
});` : ''}
test('persistence saves, loads, detects corruption and recovers', () => {
  const dir = mkdtempSync(join(tmpdir(), '${spec.app.name}-'));
  const file = join(dir, 'db.json');
  const { store, record } = seeded();
  const fileStore = new JsonFileStore(file);
  fileStore.saveFrom(store);
  const restored = new Store();
  const info = fileStore.loadInto(restored);
  assert.equal(info.counts['${primary.name}'], 1);
  assert.equal(restored.collection('${primary.name}').all()[0].id, record.id);
  fileStore.saveFrom(store);
  writeFileSync(file, '{"checksum":"bad","body":"{}"}');
  const recovered = new JsonFileStore(file).load();
  assert.ok(recovered.recoveredFrom);
  assert.equal(recovered.data['${primary.name}'].length, 1);
});
test('persistence checksum envelope rejects tampering', () => {
  const wrapped = wrapDatabase(${js(emptyDb)});
  assert.equal(unwrapDatabase(wrapped).schemaVersion, ${spec.app.version || 1});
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
  const hits = search${cap(cid(primary.name))}(store, ${js(searchTerm)});
  assert.equal(hits.total, 1);
  assert.ok(hits.rows[0]._score > 0);
  assert.deepEqual(tokenize('Roof, GUTTER!'), ['roof', 'gutter']);
  const index = new SearchIndex([${js(searchField)}]);
  index.rebuild(store.collection('${primary.name}').all());
  assert.equal(index.stats().documents, 1);
  assert.throws(() => search${cap(cid(primary.name))}(store, '', { filters: { bogus: 'x' } }), /unknown/);
});
test('search pagination is stable', () => {
  const { store } = seeded();
  for (let i = 0; i < 4; i++) ${cid(primary.name)}Crud.create(store, variant(i));
  const page = search${cap(cid(primary.name))}(store, '', { limit: 2, offset: 0 });
  assert.equal(page.total, 5);
  assert.equal(page.rows.length, 2);
  assert.equal(page.hasMore, true);
});
${secondStatus ? `test('domain transition moves status and rejects illegal moves', () => {
  const { store, record } = seeded();
  const moved = transition${S}(store, record.id, ${js(secondStatus)});
  assert.equal(moved.${statusField}, ${js(secondStatus)});
  assert.throws(() => transition${S}(store, record.id, 'bogus-status'), /cannot move|unknown|Conflict/);
});` : ''}
test('domain summary, pricing and money formatting', () => {
  const { store } = seeded();
  const summary = summarize${cap(cid(primary.name))}(store);
  assert.equal(summary.total, 1);
  const pricing = priceBreakdown({ ${spec.domain.priceField || 'priceCents'}: 10000 });
  assert.ok(pricing.totalCents >= 10000);
  assert.match(formatMoney(123456), /1,234\\.56/);
  assert.equal(typeof isOverdue({ ${statusField || 'status'}: ${js(firstStatus)}, dueDate: '2020-01-01' }, '2020-01-03'), 'boolean');
  assert.ok(Array.isArray(lowStockParts(store)));
});
test('cli parser rejects unknown flags and help lists commands', () => {
  assert.throws(() => parseArgs(['--bogus', 'x'], '${primary.name}'), UsageError);
  assert.match(helpText(), new RegExp(${js(firstCmd)}));
${hasCmd('list') ? "  assert.match(helpText(), /list/);\n" : ''}});
test('cli commands create, list, show, search and report', () => {
  const ctx = createContext({});
${hasCmd('add')
    ? `  const created = runCommand(ctx, ['add', ...${js(cliFlags)}]);\n  assert.match(created.message, /created/);\n`
    : ''}${hasCmd('list') ? `  assert.equal(runCommand(ctx, ['list']).data.total, ${hasCmd('add') ? 1 : 0});\n` : ''}${hasCmd('add') && hasCmd('show') ? `  assert.equal(runCommand(ctx, ['show', created.data.id]).data.id, created.data.id);\n` : ''}${hasCmd('add') && hasCmd('search') ? `  assert.equal(runCommand(ctx, ['search', ${js(searchTerm)}]).data.total, 1);\n` : ''}${hasCmd('report') ? `  assert.equal(runCommand(ctx, ['report']).data.summary.total, 1);\n` : ''}  assert.throws(() => runCommand(ctx, ['nope']), UsageError);
});
${hasCmd('export') ? `test('cli export returns all collections', () => {
  const ctx = createContext({});
  ${hasCmd('add') ? `runCommand(ctx, ['add', ...${js(cliFlags)}]);` : ''}
  const exported = runCommand(ctx, ['export']);
  assert.equal(exported.data.data['${primary.name}'].length, ${hasCmd('add') ? 1 : 0});
});
` : ''}test('router dispatches CRUD, search and errors without sockets', async () => {
  const ctx = createContext({});
  const handle = createRouter(ctx);
${hasHealthRoute ? "  const health = await handle('GET', '/health');\n  assert.equal(health.body.ok, true);\n" : ''}${hasCreateRoute
    ? `  const created = await handle('POST', '/${primary.name}', { ...SAMPLE });\n  assert.equal(created.status, 201);\n`
    : ''}${hasCreateRoute && hasIdRoute
    ? `  const fetched = await handle('GET', '/${primary.name}/' + created.body.id);\n  assert.equal(fetched.body.id, created.body.id);\n`
    : ''}${hasCreateRoute && hasSearchRoute
    ? `  const searched = await handle('GET', '/${primary.name}/search?q=' + ${js(searchTerm)});\n  assert.equal(searched.body.total, 1);\n`
    : ''}  await assert.rejects(() => handle('GET', '/nope'), (error) => error.status === 404);
${hasCollectionPath ? `  await assert.rejects(() => handle('PUT', '/${primary.name}'), (error) => error.status === 405);\n` : ''}${hasCreateRoute && hasDeleteRoute
    ? `  const removed = await handle('DELETE', '/${primary.name}/' + created.body.id);\n  assert.equal(removed.body.removed, created.body.id);\n`
    : ''}});
test('router summary and validation error shapes', async () => {
  const ctx = createContext({});
  const handle = createRouter(ctx);
  ${hasSummaryRoute
    ? `const summary = await handle('GET', '/reports/summary');\n  assert.equal(summary.body.summary.total, 0);`
    : `await assert.rejects(() => handle('GET', '/reports/summary'), (error) => error.status === 404);`}
${hasCreateRoute ? `  await assert.rejects(() => handle('POST', '/${primary.name}', {}),\n    (error) => error.status === 422 && Array.isArray(error.errors));\n` : ''}});
test('router pattern compilation extracts params', () => {
  const compiled = compilePattern('/${primary.name}/:id/transition');
  assert.deepEqual(compiled.params, ['id']);
  assert.ok(compiled.regex.test('/${primary.name}/rec_1/transition'));
  assert.ok(matchRoute(ROUTES, ${js(probeMethod)}, ${js(probePath)}).route);
  assert.ok(new HttpError(418, 'teapot') instanceof Error);
});
test('app context persists to disk and reloads', () => {
  const dir = mkdtempSync(join(tmpdir(), '${spec.app.name}-ctx-'));
  const dbPath = join(dir, 'db.json');
  const ctx = createContext({ dbPath });
${hasCmd('add') ? `  runCommand(ctx, ['add', ...${js(cliFlags)}]);\n` : ''}  ctx.close();
  const reopened = createContext({ dbPath });
  assert.equal(reopened.store.counts()['${primary.name}'], ${hasCmd('add') ? 1 : 0});
  assert.ok(readFileSync(dbPath, 'utf8').length > 10);
  reopened.close();
});
`;
}
