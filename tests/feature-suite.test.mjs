import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { buildSpecFromCompact, formatSpecProblems } from '../lib/app-gen/spec-step.mjs';
import { featureHintForPrompt, inferFeatures } from '../lib/app-gen/feature-schema.mjs';
import { generateToDisk } from '../lib/app-gen/generate.mjs';
import { checkPadding } from '../lib/app-gen/padding-check.mjs';
import { runTool } from '../lib/tools.mjs';

const MASSIVE_PROMPT = 'Build me a complete inventory and invoicing system for a small shop. It needs user login with roles, stock tracking, an HTTP API, a CLI, reports, CSV import and export, and exact money handling for invoices with line items, tax, discounts, payments and refunds. Use exact decimal/integer-cent math, never floats. Include tests and make it production-sized: at least 3000 lines across 20 or more modules.';

const CANONICAL_COLLECTIONS = [
  { name: 'stock-items', fields: [
    { name: 'sku', type: 'string', required: true }, { name: 'name', type: 'string', required: true },
    { name: 'quantity', type: 'integer', required: true }, { name: 'unitCostCents', type: 'integer', required: true },
    { name: 'unitPriceCents', type: 'integer', required: true },
  ] },
  { name: 'customers', fields: [
    { name: 'email', type: 'email', required: true }, { name: 'name', type: 'string', required: true },
  ] },
  { name: 'invoices', fields: [
    { name: 'customerId', type: 'string', required: true },
    { name: 'status', type: 'enum', values: ['draft', 'issued', 'partial', 'paid', 'void'], required: true },
    { name: 'totalCents', type: 'integer', required: true },
  ] },
];

const CUSTOM_COLLECTIONS = [
  { name: 'products', fields: ['sku:string', 'name:string', 'category:string', 'priceCents:integer', 'stockQuantity:integer', 'active:boolean', 'notes:string:optional'] },
  { name: 'suppliers', fields: ['name:string', 'email:email', 'phone:phone:optional', 'city:string', 'country:string', 'rating:integer', 'active:boolean'] },
  { name: 'purchase-orders', fields: ['supplierId:string', 'status:enum:draft|ordered|received|cancelled', 'orderDate:date', 'receivedDate:date:optional', 'totalCents:integer', 'reference:string'] },
];

function suiteSpec(collections = CANONICAL_COLLECTIONS, options = {}) {
  return buildSpecFromCompact({
    app_name: 'invoice-app',
    title: 'Invoice App',
    collections,
    target_lines: 3000,
  }, { features: featureHintForPrompt(MASSIVE_PROMPT), targetLines: 3000, ...options });
}

test('plain inventory prompt infers the business suite and auto-adds canonical collections', () => {
  const hint = featureHintForPrompt(MASSIVE_PROMPT);
  assert.equal(hint.suite, true);
  assert.equal(hint.invoicing, true);
  assert.equal(hint.inventory, true);
  assert.equal(hint.auth, true);
  assert.equal(hint.money, true);
  assert.equal(hint.csv, true);
  assert.equal(hint.reports, true);
  assert.equal(hint.api, true);
  assert.equal(inferFeatures({ app: { name: 'recipe-box' }, collections: [{ name: 'recipes' }, { name: 'ingredients' }] }).suite, false);

  const result = suiteSpec();
  assert.deepEqual(result.errors, []);
  assert.equal(result.gateOk, true);
  assert.equal(result.spec.features.suite, true);
  assert.deepEqual(result.spec.collections.map((c) => c.name).sort(), [
    'audit-log', 'customers', 'invoice-lines', 'invoices', 'payments',
    'refunds', 'sessions', 'stock-items', 'stock-movements', 'users',
  ]);
  const pad = checkPadding(result.files, { targetCodeLines: 3000 });
  assert.equal(pad.ok, true, pad.deficiencies.join('; '));
  assert.ok(pad.totals.codeModules >= 20, `got ${pad.totals.codeModules} modules`);
  assert.ok(pad.totals.codeSubstantive >= 3000, `got ${pad.totals.codeSubstantive} substantive lines`);
  assert.ok(pad.totals.assertions >= pad.totals.codeModules * 5);
  assert.ok(result.files.some((f) => f.path === 'src/field-schemas.json'));
});

test('suite generation stays valid for arbitrary model-named collections (13 collections)', () => {
  const result = suiteSpec(CUSTOM_COLLECTIONS);
  assert.deepEqual(result.errors, []);
  assert.equal(result.gateOk, true, (result.gate?.deficiencies || []).join('; '));
  assert.equal(result.spec.collections.length, 13);
  assert.ok(result.spec.collections.some((c) => c.name === 'products'));
  assert.ok(result.spec.collections.some((c) => c.name === 'invoices'));
  const pad = checkPadding(result.files, { targetCodeLines: 3000 });
  assert.equal(pad.ok, true, pad.deficiencies.join('; '));
  assert.ok(pad.totals.codeSubstantive >= 3000);
});

test('app_spec tool honors specTargetLines above 1000 and writes the feature suite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-feature-tool-'));
  const goodCols = [
    { name: 'stock-items', singular: 'stockItem', fields: ['sku:string', 'name:string', 'category:string', 'quantity:integer', 'reorderLevel:integer', 'unitCostCents:integer', 'unitPriceCents:integer', 'taxRateBps:integer'] },
    { name: 'customers', singular: 'customer', fields: ['name:string', 'email:email', 'phone:phone:optional', 'address:string:optional', 'creditLimitCents:integer:optional'] },
    { name: 'invoices', singular: 'invoice', fields: ['number:string', 'customerId:string', 'status:enum:draft|issued|partial|paid|void', 'issueDate:date', 'dueDate:date', 'totalCents:integer'] },
  ];
  const out = await runTool('app_spec', {
    action: 'author', app_name: 'invoice-app', title: 'Invoice App', collections: goodCols,
  }, { root: dir, specFeatures: featureHintForPrompt(MASSIVE_PROMPT), specTargetLines: 3000 });
  assert.match(out, /^Wrote app-spec\.json and expanded 41 files/, out.slice(0, 200));
  assert.match(out, /PADDING CHECK: PASS/);
  const saved = JSON.parse(readFileSync(join(dir, 'app-spec.json'), 'utf8'));
  assert.equal(saved.features.suite, true);
  assert.ok(saved.collections.length >= 10);
  assert.ok(existsSync(join(dir, 'src/api-handlers.mjs')));
  assert.ok(existsSync(join(dir, 'src/cli-auth-commands.mjs')));
  assert.ok(existsSync(join(dir, 'src/field-schemas.json')));

  // Non-suite recipe app: a 5000-line target must be enforced (old code silently used 1000).
  const recipe = buildSpecFromCompact({
    app_name: 'recipe-box', title: 'Recipe Box',
    collections: [
      { name: 'recipes', singular: 'recipe', fields: ['title:string', 'prepMinutes:integer', 'servings:integer', 'status:enum:draft|published|archived'] },
      { name: 'ingredients', singular: 'ingredient', fields: ['name:string', 'calories:integer', 'unit:string', 'wholeFood:boolean'] },
      { name: 'meal-plans', singular: 'mealPlan', fields: ['name:string', 'day:date', 'recipeId:string', 'servings:integer', 'notes:string'] },
    ],
  }, { targetLines: 5000 });
  assert.equal(recipe.gateOk, false);
  assert.match(formatSpecProblems(recipe), /SPEC_TOO_SMALL/);
  assert.ok(recipe.gate.deficiencies.some((d) => /target 5000/.test(d)), recipe.gate.deficiencies.join('; '));
});

test('generated suite passes its own tests; money, audit, CLI flags and API routes are real', async () => {
  const result = suiteSpec();
  const dir = mkdtempSync(join(tmpdir(), 'tc-feature-suite-'));
  generateToDisk(result.spec, dir, { targetCodeLines: 3000 });
  const testOut = await new Promise((resolve) => {
    execFile('node', ['--test'], { cwd: dir, timeout: 60000 }, (err, stdout, stderr) =>
      resolve({ code: err?.code ?? 0, text: stdout + stderr }));
  });
  assert.equal(testOut.code, 0, testOut.text.slice(-1200));

  const runOut = await runTool('run_tests', { command: 'node --test test/' }, { root: dir, approve: async () => true });
  assert.doesNotMatch(runOut, /Cannot find module/);
  assert.match(runOut, /pass \d+/, runOut.slice(-500));

  const money = await import(pathToFileURL(join(dir, 'src/money.mjs')).href);
  const totals = money.calculateInvoice([
    { quantity: 2, unitPriceCents: 10000, discountBps: 0, taxRateBps: 1300 },
    { quantity: 1, unitPriceCents: 5000, discountBps: 1000, taxRateBps: 500 },
  ], { invoiceDiscountBps: 500 });
  assert.equal(totals.discountCents, 1725);
  assert.equal(totals.taxCents, 2684);
  assert.equal(totals.totalCents, 25959);
  assert.throws(() => money.parseDecimal(12.34), /floating-point/);
  assert.equal(money.centsToDecimal(money.centsFromDecimal('12.34')), '12.34');

  const { createContext } = await import(pathToFileURL(join(dir, 'src/app.mjs')).href);
  const audit = await import(pathToFileURL(join(dir, 'src/audit.mjs')).href);
  const ctx = createContext({});
  audit.recordAudit(ctx.store, { actorId: 'tester', action: 'first', entity: 'test', at: '2026-12-19T00:00:00.000Z' });
  audit.recordAudit(ctx.store, { actorId: 'tester', action: 'second', entity: 'test', at: '2026-12-19T00:00:00.000Z' });
  const chain = audit.verifyAuditChain(ctx.store);
  assert.equal(chain.ok, true, JSON.stringify(chain));
  assert.equal(chain.entries, 2);
  const rows = ctx.store.collection('audit-log').all();
  assert.notEqual(rows[0].at, rows[1].at, 'audit timestamps must be strictly increasing');
  assert.equal(audit.orderedAuditRows(ctx.store)[1].action, 'second');

  const cli = await import(pathToFileURL(join(dir, 'src/cli.mjs')).href);
  const features = await import(pathToFileURL(join(dir, 'src/cli-features.mjs')).href);
  assert.equal(features.validateFeatureCommands().ok, true);
  assert.ok(features.featureCommandNames().includes('bootstrap-admin'));
  assert.match(cli.helpText(), /bootstrap-admin/);
  const parsed = cli.parseArgs(['--email', 'x@y.test', '--amount-cents', '500', '--issue'], undefined);
  assert.equal(parsed.flags.email, 'x@y.test');
  assert.equal(parsed.flags.amountCents, 500);
  assert.equal(parsed.flags.issue, true);

  const stockCtx = createContext({});
  const added = cli.runCommand(stockCtx, ['stock-add', '--sku', 'SKU-1', '--name', 'Widget', '--quantity', '10', '--unit-cost-cents', '600', '--unit-price-cents', '1000', '--tax-rate-bps', '1300']);
  assert.match(added.message, /stock item SKU-1 created with qty 10/);
  const received = cli.runCommand(stockCtx, ['stock-receive', 'SKU-1', '--quantity', '5', '--unit-cost-cents', '600']);
  assert.match(received.message, /received 5 of SKU-1; qty now 15/);
  const adjusted = cli.runCommand(stockCtx, ['stock-adjust', 'SKU-1', '--delta', '-2']);
  assert.match(adjusted.message, /adjusted SKU-1 by -2; qty 15 -> 13/);

  const api = await import(pathToFileURL(join(dir, 'src/api.mjs')).href);
  assert.equal(api.assertUniqueFeatureRoutes().ok, true);
  assert.ok(api.findFeatureRoute('GET', '/api/self-check'));
  assert.equal(api.featureRouteAllowsPublic({ path: '/api/health' }), true);
  assert.equal(api.featureRouteAllowsPublic({ path: '/api/stock' }), false);
  assert.ok(api.featureRoutePathsForMethod('POST').includes('/api/payments'));
});
