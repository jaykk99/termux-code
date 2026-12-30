/**
 * Round 19 item 4: bounded workspace symbol/reference index.
 * Local fixture only; no network, no HOME writes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTool } from '../lib/tools.mjs';

async function write(root, rel, text) {
  await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await fs.writeFile(path.join(root, rel), text);
}

test('round19 item4: find_symbol indexes cross-file definitions and skips vendor/build folders', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r19-symbols-'));
  try {
    await write(root, 'src/lib.mjs', 'export function greet(name) {\n  return `hi ${name}`;\n}\n');
    await write(root, 'vendor/dep.mjs', 'export function greet() { return "vendor"; }\n');
    await write(root, 'dist/out.mjs', 'export function greet() { return "dist"; }\n');
    await write(root, 'build/out.mjs', 'export function greet() { return "build"; }\n');
    await write(root, 'node_modules/pkg/index.mjs', 'export function greet() { return "dep"; }\n');
    const ctx = { root };
    const out = await runTool('find_symbol', { name: 'greet' }, ctx);
    assert.match(out, /^Found 1 symbol\(s\) named "greet":/m, out);
    assert.match(out, /^src\/lib\.mjs:1: function greet\b/m, out);
    assert.doesNotMatch(out, /vendor|dist|build|node_modules/, out);
    assert.match(await runTool('find_symbol', { name: 'missingSymbol' }, ctx), /No symbol named "missingSymbol"/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round19 item4: find_references finds references across three files and marks the definition', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r19-refs-'));
  try {
    await write(root, 'src/lib.mjs', 'export function greet(name) {\n  return `hi ${name}`;\n}\n');
    await write(root, 'src/a.mjs', "import { greet } from './lib.mjs';\nexport const a = () => greet('a');\n");
    await write(root, 'src/b.mjs', "import { greet } from './lib.mjs';\nconst b = greet('b');\n");
    await write(root, 'src/c.mjs', "import { greet } from './lib.mjs';\nexport function run() { return greet('c'); }\n");
    await write(root, 'vendor/dep.mjs', "export function greet() {}\ngreet();\n");
    await write(root, 'dist/out.mjs', "export function greet() {}\ngreet();\n");
    const ctx = { root };
    const out = await runTool('find_references', { name: 'greet' }, ctx);
    assert.match(out, /^References to "greet" \(\d+ reference\(s\), 1 definition\(s\)\):/m, out);
    for (const file of ['src/a.mjs', 'src/b.mjs', 'src/c.mjs']) {
      assert.match(out, new RegExp(`${file.replace('.', '\\.')}:\\d+:`, 'm'), `missing reference in ${file}\n${out}`);
    }
    assert.match(out, /^src\/lib\.mjs:1:\d+ definition greet/m, out);
    assert.doesNotMatch(out, /vendor|dist|node_modules/, out);
    const noDef = await runTool('find_references', { name: 'greet', include_definition: false }, ctx);
    assert.doesNotMatch(noDef, / definition greet/m);
    const limited = await runTool('find_references', { name: 'greet', limit: 2 }, ctx);
    const rows = limited.split('\n').filter((l) => /^(?:src|vendor|dist)\//.test(l));
    assert.ok(rows.length <= 2, `limit not honored:\n${limited}`);
    const scoped = await runTool('find_references', { name: 'greet', path: 'src/a.mjs' }, ctx);
    assert.match(scoped, /src\/a\.mjs:/);
    assert.doesNotMatch(scoped, /src\/b\.mjs|src\/c\.mjs/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round19 item4: index refreshes after an edit without a restart or rename', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r19-refresh-'));
  try {
    await write(root, 'src/lib.mjs', 'export function greet() { return "hi"; }\n');
    await write(root, 'src/use.mjs', "import { greet } from './lib.mjs';\ngreet();\n");
    const ctx = { root };
    assert.match(await runTool('find_symbol', { name: 'greet' }, ctx), /src\/lib\.mjs:1: function greet/);
    assert.doesNotMatch(await runTool('find_symbol', { name: 'freshSymbol' }, ctx), /src\/lib\.mjs:/);
    // No rename: edit adds a new symbol and a new call in place.
    await write(root, 'src/lib.mjs', 'export function greet() { return "hi"; }\nexport function freshSymbol() { return greet(); }\n');
    await write(root, 'src/use.mjs', "import { greet } from './lib.mjs';\ngreet();\nfreshSymbol();\n");
    const fresh = await runTool('find_symbol', { name: 'freshSymbol' }, ctx);
    assert.match(fresh, /^src\/lib\.mjs:2: function freshSymbol/m, fresh);
    const refs = await runTool('find_references', { name: 'greet' }, ctx);
    assert.match(refs, /src\/lib\.mjs:2:\d+ reference greet/, refs);
    assert.match(refs, /3 reference\(s\), 1 definition\(s\)/ , refs);
    // Remove the symbol: next call must not serve the stale cached entry.
    await write(root, 'src/lib.mjs', 'export function other() { return "hi"; }\n');
    assert.match(await runTool('find_symbol', { name: 'greet' }, ctx), /No symbol named "greet"/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round19 item4: oversized files are capped and skipped instead of hanging the index', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r19-cap-'));
  try {
    await write(root, 'src/small.mjs', 'export function smallOne() { return 1; }\n');
    await write(root, 'src/huge.mjs', `export function hugeOnly() {}\n${'// filler\n'.repeat(30000)}`);
    const out = await runTool('find_symbol', { name: 'smallOne' }, { root });
    assert.match(out, /src\/small\.mjs:1: function smallOne/);
    const huge = await runTool('find_symbol', { name: 'hugeOnly' }, { root });
    assert.match(huge, /No symbol named "hugeOnly"/);
    assert.match(huge, /index capped.*large file/i, huge);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
