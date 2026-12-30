// Orchestrator: spec -> files -> strict padding gate.
// The model writes the spec (and optionally edits domain.mjs after);
// expansion, counting and gating are local and instant.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { validateSpec } from './spec-util.mjs';
import { generateValidation } from './gen-validation.mjs';
import { generateStore } from './gen-store.mjs';
import { generatePersistence } from './gen-persistence.mjs';
import { generateSearch } from './gen-search.mjs';
import { generateDomain } from './gen-domain.mjs';
import { generateCli } from './gen-cli.mjs';
import { generateRouter } from './gen-router.mjs';
import { generateApp, generateTests } from './gen-app.mjs';
import { checkPadding, formatPaddingReport } from './padding-check.mjs';
import { FEATURE_MODULE_PATHS, FEATURE_TEST_PATHS } from './feature-schema.mjs';

export const DEFAULT_LAYOUT = Object.freeze({
  validation: 'src/validation.mjs', store: 'src/store.mjs',
  persistence: 'src/persistence.mjs', search: 'src/search.mjs',
  domain: 'src/domain.mjs', cli: 'src/cli.mjs', router: 'src/router.mjs',
  app: 'src/app.mjs', test: 'test/app.test.mjs', readme: 'README.md', package: 'package.json',
});

const FEATURE_TEMPLATE_MODULES = [
  ['errors.mjs', FEATURE_MODULE_PATHS.errors], ['money.mjs', FEATURE_MODULE_PATHS.money],
  ['query.mjs', FEATURE_MODULE_PATHS.query], ['audit.mjs', FEATURE_MODULE_PATHS.audit],
  ['auth.mjs', FEATURE_MODULE_PATHS.auth], ['inventory.mjs', FEATURE_MODULE_PATHS.inventory],
  ['invoices.mjs', FEATURE_MODULE_PATHS.invoices], ['payments.mjs', FEATURE_MODULE_PATHS.payments],
  ['csv.mjs', FEATURE_MODULE_PATHS.csv], ['reports.mjs', FEATURE_MODULE_PATHS.reports],
  ['middleware.mjs', FEATURE_MODULE_PATHS.middleware], ['api.mjs', FEATURE_MODULE_PATHS.api],
  ['api-handlers.mjs', FEATURE_MODULE_PATHS.apiHandlers],
  ['services.mjs', FEATURE_MODULE_PATHS.services], ['migrations.mjs', FEATURE_MODULE_PATHS.migrations],
  ['cli-features.mjs', FEATURE_MODULE_PATHS.cliFeatures],
  ['cli-support.mjs', FEATURE_MODULE_PATHS.cliSupport],
  ['cli-auth-commands.mjs', FEATURE_MODULE_PATHS.cliAuthCommands],
  ['cli-billing-commands.mjs', FEATURE_MODULE_PATHS.cliBillingCommands],
  ['cli-data-commands.mjs', FEATURE_MODULE_PATHS.cliDataCommands],
];

function featureTemplate(name, appName) {
  const text = readFileSync(new URL(`./feature-templates/${name}`, import.meta.url), 'utf8');
  return text.replaceAll('__APP_NAME__', appName);
}

const ROLE_GENERATORS = [
  ['validation', generateValidation], ['store', generateStore],
  ['persistence', generatePersistence], ['search', generateSearch],
  ['domain', generateDomain], ['cli', generateCli],
  ['router', generateRouter], ['app', generateApp], ['test', generateTests],
];

// Rewrite generated relative imports when spec.layout maps a role to a
// user-named path (src/models.mjs for validation, test/store.test.mjs
// for the suite): imports name the default basename, so remap each
// './x.mjs' / '../src/x.mjs' to the mapped path relative to this file.
function remapImports(text, fromPath, layout) {
  const byBase = new Map(Object.entries(DEFAULT_LAYOUT)
    .filter(([role]) => role !== 'package')
    .map(([role, def]) => [posix.basename(def), layout[role]]));
  return text.replace(/(['"])((?:\.\.?\/)[^'"]+\.mjs)\1/g, (m, q, spec) => {
    const target = byBase.get(posix.basename(spec));
    if (!target) return m;
    let rel = posix.relative(posix.dirname(fromPath), target);
    if (!rel.startsWith('.')) rel = './' + rel;
    return q + rel + q;
  });
}

export function generateReadme(spec, layout = DEFAULT_LAYOUT) {
  const cols = spec.collections.map((c) =>
    `- **${c.name}**: ${c.fields.map((f) => f.name).join(', ')}`).join('\n');
  const cmds = (spec.commands || []).map((c) => `- \`${c.name}\` — ${c.help || c.action}`).join('\n');
  const routes = (spec.routes || []).map((r) => `- \`${r.method} ${r.path}\``).join('\n');
  const suite = spec.features?.suite
    ? `\n## Feature suite\n\nBusiness modules added: errors, money (BigInt cents, no floats), query, audit, auth (scrypt + sessions + roles), inventory, invoices, payments/refunds, csv, reports, middleware, api, services, migrations and cli-features.\n\nExtra CLI commands: bootstrap-admin, login, user-create, stock-add, stock-receive, stock-adjust, stock-list, low-stock, stock-valuation, customer-add, invoice-create, invoice-show, invoice-issue, invoice-void, invoice-list, payment-record, refund-record, csv-export, csv-import, report-dashboard, report-tax, report-aging, report-inventory, report-payments, report-customers, audit-list, audit-verify, integrity-check.\n\nProtected HTTP API under /api: POST /api/auth/bootstrap, POST /api/auth/login, GET /api/auth/me, POST /api/auth/logout, /api/users, /api/stock, /api/customers, /api/invoices, /api/payments, /api/refunds, /api/reports/*, /api/csv/export/:collection, /api/csv/import, /api/audit, /api/audit/verify, /api/integrity.\n`
    : '';
  return `# ${spec.app.title}

A Node.js (ESM, standard library only) application generated from a
compact spec by termux-code templates. Edit the spec and re-expand,
or extend the domain module (${layout.domain}) by hand.

## Run

\`\`\`bash
node ${layout.app} help
node ${layout.app} list
node ${layout.app} serve --port 3000
\`\`\`

Data persists to a JSON file (\`--db <file>\` or the app env var),
saved atomically with a checksum envelope and backup recovery.

## Collections

${cols}

## Commands

${cmds}

## HTTP routes

${routes}

## Tests

\`\`\`bash
npm test
\`\`\`

## Layout

- \`${layout.validation}\` field schemas and validation
- \`${layout.store}\` indexed in-memory store, transactions, versioning
- \`${layout.persistence}\` atomic JSON persistence with recovery
- \`${layout.search}\` inverted-index search, filters, pagination
- \`${layout.domain}\` status transitions, pricing, summary reports
- \`${layout.cli}\` typed flag parser and command handlers
- \`${layout.router}\` HTTP router with 404/405 and error shapes
- \`${layout.app}\` entry point wiring store, CLI and server
${suite}`;
}

/**
 * A raw full JSON spec can omit pieces the generated templates always
 * expose: an export command, the collection search route, and the reports
 * summary route. Add the missing defaults on the effective spec, and place
 * search before /:id so the parameter route cannot shadow it.
 */
export function normalizeSpecSurface(spec) {
  const commands = [...(spec.commands || [])];
  if (!commands.some((c) => c && c.name === 'export')) {
    commands.push({ name: 'export', action: 'export', help: 'Export all data as JSON' });
  }
  let routes = [...(spec.routes || [])];
  const primary = (spec.collections || []).find((c) => c && c.name === spec.domain?.primary) || spec.collections?.[0];
  if (primary) {
    const get = (r) => String(r?.method || '').toUpperCase() === 'GET';
    const searchPath = `/${primary.name}/search`;
    const existing = routes.find((r) => get(r) && r.path === searchPath);
    const searchRoute = existing || { method: 'GET', path: searchPath, action: 'search', collection: primary.name };
    const rest = routes.filter((r) => r !== existing);
    const idPattern = new RegExp(`^/${String(primary.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/:[^/]+$`);
    const idAt = rest.findIndex((r) => get(r) && idPattern.test(String(r?.path || '')));
    if (idAt >= 0) rest.splice(idAt, 0, searchRoute);
    else if (!existing) rest.push(searchRoute);
    else rest.push(searchRoute);
    routes = rest;
  }
  if (!routes.some((r) => String(r?.method || '').toUpperCase() === 'GET' && r.path === '/reports/summary')) {
    routes.push({ method: 'GET', path: '/reports/summary', action: 'summary' });
  }
  return { ...spec, commands, routes };
}

export function generateFiles(rawSpec) {
  const errors = validateSpec(rawSpec);
  if (errors.length) {
    throw new Error('invalid spec:\n' + errors.map((e) => ' - ' + e).join('\n'));
  }
  const spec = normalizeSpecSurface(rawSpec);
  const layout = { ...DEFAULT_LAYOUT, ...(spec.layout || {}) };
  const files = ROLE_GENERATORS.map(([role, gen]) => ({
    path: layout[role], role,
    text: remapImports(gen(spec), layout[role], layout),
  }));
  if (spec.features?.suite) {
    const schemaData = Object.fromEntries(spec.collections.map((col) => [col.name, col.fields]));
    files.push({ path: 'src/field-schemas.json', role: 'data', text: JSON.stringify(schemaData, null, 2) + '\n' });
    for (const [template, dest] of FEATURE_TEMPLATE_MODULES) {
      files.push({ path: dest, role: 'feature', text: remapImports(featureTemplate(template, spec.app.name), dest, layout) });
    }
    for (const [template, dest] of Object.entries(FEATURE_TEST_PATHS)) {
      files.push({ path: dest, role: 'test', text: remapImports(featureTemplate(template, spec.app.name), dest, layout) });
    }
  }
  // Second named test file: split the generated suite at the CLI
  // tests so both named suites are real, distinct and passing.
  if (layout.test2) {
    const suite = files.find((f) => f.role === 'test');
    const marker = suite.text.indexOf("test('cli parser");
    if (marker > 0) {
      const head = suite.text.slice(0, suite.text.indexOf("const SAMPLE"));
      const shared = suite.text.slice(suite.text.indexOf("const SAMPLE"), suite.text.indexOf("test('validation"));
      files.push({ path: layout.test2, role: 'test2',
        text: remapImports(head + shared + suite.text.slice(marker), layout.test2, layout) });
      suite.text = suite.text.slice(0, marker);
    }
  }
  files.push({ path: layout.readme, role: 'readme', text: generateReadme(spec, layout) });
  files.push({ path: layout.package, role: 'package', text: JSON.stringify({
    name: spec.app.name, version: '1.0.0', private: true, type: 'module',
    scripts: { test: 'node --test', start: 'node ' + layout.app },
  }, null, 2) + '\n' });
  return files;
}

/** Expand a spec in memory: files + strict padding gate, no disk. */
export function expandSpec(spec, { targetCodeLines = 1000 } = {}) {
  const files = generateFiles(spec);
  const gate = checkPadding(files, { targetCodeLines });
  return { files, gate, report: formatPaddingReport(gate) };
}

export function generateToDisk(spec, outDir, { targetCodeLines = 1000 } = {}) {
  const files = generateFiles(spec);
  const gate = checkPadding(files, { targetCodeLines });
  for (const file of files) {
    const dest = join(outDir, file.path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, file.text, 'utf8');
  }
  return { files, gate, report: formatPaddingReport(gate) };
}

const invoked = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (invoked) {
  const [specPath, outDir] = process.argv.slice(2);
  if (!specPath || !outDir) {
    console.error('usage: node lib/generate.mjs <spec.json> <outDir>');
    process.exitCode = 2;
  } else {
    const spec = JSON.parse(readFileSync(specPath, 'utf8'));
    const { gate, report } = generateToDisk(spec, outDir);
    console.log(report);
    if (!gate.ok) process.exitCode = 1;
  }
}
