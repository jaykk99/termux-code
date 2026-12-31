import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  fixCjsRequireText, fixMissingTestImportsText, fixNotFoundAssertionText,
  buildRepoMap, buildRepairPrompt, parseTestFailure,
} from '../lib/slices.mjs';

const childEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));

function tempProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-r39-'));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  return root;
}

function runTests(root, file = 'tests/app.test.js') {
  return spawnSync(process.execPath, ['--test', file], { cwd: root, encoding: 'utf8', env: childEnv() });
}

test('round39 fixer: CommonJS require in an ESM test goes from failing to passing', () => {
  const root = tempProject();
  try {
    fs.writeFileSync(path.join(root, 'src/add.mjs'), 'export const add = (a, b) => a + b;\n');
    const testPath = path.join(root, 'tests/add.test.mjs');
    const broken = `const { test } = require('node:test');\nconst assert = require('node:assert/strict');\nconst { add } = require('../src/add.mjs');\ntest('adds', () => { assert.equal(add(2, 3), 5); });\n`;
    fs.writeFileSync(testPath, broken);
    const before = runTests(root, 'tests/add.test.mjs');
    assert.notEqual(before.status, 0, 'broken CommonJS test must fail first');
    assert.match(`${before.stdout}\n${before.stderr}`, /require is not defined/);

    const fixed = fixCjsRequireText(broken);
    assert.equal(fixed.changed, true);
    assert.match(fixed.content, /import \{ test \} from 'node:test';/);
    assert.match(fixed.content, /import assert from 'node:assert\/strict';/);
    assert.match(fixed.content, /import \{ add \} from '\.\.\/src\/add\.mjs';/);
    assert.doesNotMatch(fixed.content, /\brequire\s*\(/);
    fs.writeFileSync(testPath, fixed.content);
    const after = runTests(root, 'tests/add.test.mjs');
    assert.equal(after.status, 0, after.stderr);
    assert.match(`${after.stdout}\n${after.stderr}`, /pass 1/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('round39 fixer: missing node:test and node:assert named imports go from failing to passing', () => {
  const root = tempProject();
  try {
    fs.writeFileSync(path.join(root, 'src/add.mjs'), 'export const add = (a, b) => a + b;\n');
    const testPath = path.join(root, 'tests/imports.test.js');
    const broken = `import { add } from '../src/add.mjs';\nlet base;\nbeforeAll(() => { base = 1; });\nbeforeEach(() => { base = 1; });\ntest('adds', () => { assert.equal(add(base, 4), 5); });\ndescribe('suite', () => { it('works', () => { assert.equal(add(2, 2), 4); }); });\n`;
    fs.writeFileSync(testPath, broken);
    const before = runTests(root, 'tests/imports.test.js');
    assert.notEqual(before.status, 0, 'missing imports must fail first');
    assert.match(`${before.stdout}\n${before.stderr}`, /beforeAll is not defined/);

    const fixed = fixMissingTestImportsText(broken);
    assert.equal(fixed.changed, true);
    assert.match(fixed.content, /import \{ test, describe, it, before as beforeAll, beforeEach \} from 'node:test';/);
    assert.match(fixed.content, /import assert from 'node:assert\/strict';/);
    fs.writeFileSync(testPath, fixed.content);
    const after = runTests(root, 'tests/imports.test.js');
    assert.equal(after.status, 0, after.stderr);
    assert.match(`${after.stdout}\n${after.stderr}`, /pass 2/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('round39 fixer: not found assertion and missing export name go from failing to passing', () => {
  const root = tempProject();
  try {
    const sourcePath = path.join(root, 'src/store.mjs');
    const source = `export function createStore() { return { get(key) { if (!key) return { ok: false, error: 'Code not found' }; return { ok: true }; } }; }\n`;
    fs.writeFileSync(sourcePath, source);
    const testPath = path.join(root, 'tests/store.test.js');
    const testText = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { createStore } from '../src/store.mjs';\ntest('missing code error', () => {\n  const res = createStore().get('');\n  assert.equal(res.error, 'not found');\n});\n`;
    fs.writeFileSync(testPath, testText);
    const before = runTests(root, 'tests/store.test.js');
    assert.notEqual(before.status, 0, 'not found mismatch must fail first');
    const failure = parseTestFailure(`${before.stdout}\n${before.stderr}`, { testFile: 'tests/store.test.js', root });
    const fixedAssertion = fixNotFoundAssertionText(testText, failure, { root, testFile: 'tests/store.test.js', sourceText: source });
    assert.equal(fixedAssertion.changed, true);
    assert.match(fixedAssertion.content, /assert\.equal\(res\.error, 'Code not found'\)/);
    fs.writeFileSync(testPath, fixedAssertion.content);
    const afterAssertion = runTests(root, 'tests/store.test.js');
    assert.equal(afterAssertion.status, 0, afterAssertion.stderr);
    assert.match(`${afterAssertion.stdout}\n${afterAssertion.stderr}`, /pass 1/);

    // Missing export name -> real export aliased to the missing local name.
    const badImport = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { makeStore } from '../src/store.mjs';\ntest('export works', () => { assert.equal(typeof makeStore, 'function'); });\n`;
    fs.writeFileSync(testPath, badImport);
    const beforeExport = runTests(root, 'tests/store.test.js');
    assert.notEqual(beforeExport.status, 0);
    const exportFailure = parseTestFailure(`${beforeExport.stdout}\n${beforeExport.stderr}`, { testFile: 'tests/store.test.js', root });
    const fixedExport = fixNotFoundAssertionText(badImport, {
      ...exportFailure,
      message: "The requested module '../src/store.mjs' does not provide an export named 'makeStore'",
    }, { root, testFile: 'tests/store.test.js', sourceText: source });
    assert.equal(fixedExport.changed, true);
    assert.match(fixedExport.content, /import \{ createStore as makeStore \} from '\.\.\/src\/store\.mjs'/);
    fs.writeFileSync(testPath, fixedExport.content);
    const afterExport = runTests(root, 'tests/store.test.js');
    assert.equal(afterExport.status, 0, afterExport.stderr);
    assert.match(`${afterExport.stdout}\n${afterExport.stderr}`, /pass 1/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('round39 retry prompt sends only the failing file plus a small repo map, never the whole tree', () => {
  const root = tempProject();
  try {
    fs.writeFileSync(path.join(root, 'src/app.mjs'), 'export function makeApp() { return "SECRET_BODY"; }\n');
    fs.writeFileSync(path.join(root, 'src/other.mjs'), 'export const other = "OTHER_SECRET_BODY";\n');
    fs.mkdirSync(path.join(root, 'node_modules/pkg'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules/pkg/index.js'), 'export const hidden = 1;\n');
    fs.mkdirSync(path.join(root, '.termux-code'), { recursive: true });
    fs.writeFileSync(path.join(root, '.termux-code/session.json'), '{}\n');
    for (let i = 0; i < 60; i += 1) fs.writeFileSync(path.join(root, `src/file${i}.mjs`), `export const f${i} = ${i};\n`);
    const failingText = "import assert from 'node:assert/strict';\nassert.equal(1, 2);\n";
    fs.writeFileSync(path.join(root, 'tests/app.test.js'), failingText);
    const map = buildRepoMap(root);
    const mapLines = map.split('\n');
    assert.ok(mapLines.length <= 40, `map lines ${mapLines.length} must stay about 40`);
    assert.match(map, /src\/app\.mjs — exports: makeApp/);
    assert.match(map, /tests\/app\.test\.js/);
    assert.doesNotMatch(map, /node_modules|\.termux-code/);
    assert.doesNotMatch(map, /SECRET_BODY|OTHER_SECRET_BODY/);
    assert.ok(mapLines.length > 1);
    const prompt = buildRepairPrompt({
      slice: { index: 1, total: 1, title: 'app', testCommand: 'node --test tests/app.test.js', files: ['src/app.mjs', 'tests/app.test.js'] },
      failure: parseTestFailure("AssertionError [ERR_ASSERTION]: 1 !== 2\n actual: 1\n expected: 2\n", { testFile: 'tests/app.test.js', root }),
      attempt: 1, maxAttempts: 3,
      fileContent: failingText, repoMap: map,
    });
    assert.match(prompt, /Failing file \(tests\/app\.test\.js\):/);
    assert.match(prompt, /assert\.equal\(1, 2\)/);
    assert.match(prompt, /Repo map \(paths and exported names\):/);
    assert.match(prompt, /src\/app\.mjs — exports: makeApp/);
    assert.doesNotMatch(prompt, /SECRET_BODY|OTHER_SECRET_BODY/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
