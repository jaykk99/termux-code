import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { syntaxCheckFiles, runProjectTests } from '../lib/fast-verify.mjs';
import { buildManifest } from '../lib/swarm/manifest.mjs';

function tmpProject(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-verify-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
}

test('batched syntax check catches a bad module by name', () => {
  const root = tmpProject({
    'src/ok.mjs': 'export const ok = 1;\n',
    'src/bad.mjs': 'export const = 2;\n',
  });
  const good = syntaxCheckFiles(root, ['src/ok.mjs']);
  assert.equal(good.ok, true);
  const bad = syntaxCheckFiles(root, ['src/ok.mjs', 'src/bad.mjs']);
  assert.equal(bad.ok, false);
  assert.equal(bad.file, 'src/bad.mjs');
});

test('fast test run really runs assertions, failure rechecked via npm', () => {
  const root = tmpProject({
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'test/a.test.mjs': "import test from 'node:test'; import assert from 'node:assert'; test('a', () => assert.equal(1, 1));\n",
    'test/b.test.mjs': "import test from 'node:test'; import assert from 'node:assert'; test('b', () => assert.equal(2, 2));\n",
  });
  const out = runProjectTests(root);
  assert.equal(out.status, 0);
  assert.equal(out.passCount, 2);

  fs.writeFileSync(path.join(root, 'test/b.test.mjs'),
    "import test from 'node:test'; import assert from 'node:assert'; test('b', () => assert.equal(2, 3));\n");
  const failed = runProjectTests(root);
  assert.notEqual(failed.status, 0, 'a real failure must not pass fast');
  assert.equal(failed.mode, 'npm-after-fast-fail');
});

test('custom test script keeps npm test', () => {
  const root = tmpProject({
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node check.mjs' } }),
    'check.mjs': "console.log('# pass 3');\n",
  });
  const out = runProjectTests(root);
  assert.equal(out.status, 0);
  assert.equal(out.passCount, 3);
  assert.equal(out.mode, 'npm');
});

test('manifest scales to crazy named-module counts, exact-file mega stays out', () => {
  const names = Array.from({ length: 40 }, (_, i) => `src/mod-${i}.mjs (part ${i} logic)`).join(', ');
  const m = buildManifest(`Build a complete massive platform in Node ESM with tests, at least 6000 lines total. Files: ${names}, src/cli.mjs (terminal), README.md.`);
  assert.ok(m, '40 named modules should be swarm territory');
  assert.ok(m.modules.length >= 40);
  const exact = Array.from({ length: 79 }, (_, i) => `src/f${i}.mjs`).join(', ');
  assert.equal(buildManifest(`Build a toolkit with 79 modules. Create these 79 exact files: ${exact}.`), null);
  const unnamed = buildManifest('Build a complete massive data platform in Node ESM with tests, at least 6000 lines total. No external dependencies.');
  assert.ok(unnamed);
  assert.ok(unnamed.modules.length > 22, `support expansion past old cap: ${unnamed.modules.length}`);
  assert.ok(unnamed.modules.length <= 64);
});

test('one-shot crazy build with zero model steps refuses honestly and writes no project', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-cli-'));
  const prompt = 'Build a complete spreadsheet formula engine in Node ESM with tests, at least 1500 lines total. Files: src/lexer.mjs (tokenizer), src/parser.mjs (AST), src/evaluator.mjs (evaluate), src/sheet.mjs (cells), src/functions.mjs (library), src/cli.mjs (terminal), README.md. No external dependencies. Run the tests.';
  const started = Date.now();
  const out = spawnSync(process.execPath,
    [path.join(process.cwd(), 'bin/termux-code.mjs'), '--no-update-check', '-C', root, '-p', prompt],
    { encoding: 'utf8', timeout: 60_000, env: { ...process.env, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' } });
  assert.equal(out.status, 1, out.stderr);
  assert.match(out.stdout, /Could not get a model answer/);
  assert.match(out.stdout, /zero model steps/);
  assert.doesNotMatch(out.stdout, /^Done:/m);
  assert.ok(!fs.existsSync(path.join(root, 'src')), 'no generated project files');
  assert.ok(Date.now() - started < 4000, 'well under the old ~6s wall');
});
