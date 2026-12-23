import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTool } from '../lib/tools.mjs';
import {
  checkWriteGate, writeStubMarkers, backupBeforeOverwrite, restoreBackup,
} from '../lib/write-gate.mjs';
import { applyBatchLimits } from '../lib/batch-limit.mjs';
import { loopBreakerNote, stderrTailOf } from '../lib/loop-breaker.mjs';
import { COMPACT_AT_RATIO } from '../lib/context.mjs';

async function tmp() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-write-gate-'));
  const ctx = (extra = {}) => ({ root, approve: async () => true, requireReads: false, ...extra });
  return { root, ctx, done: () => rm(root, { recursive: true, force: true }) };
}

test('write gate blocks empty, stub markers, and syntax-failing writes before landing', async () => {
  const { root, ctx, done } = await tmp();
  try {
    const empty = await runTool('write_file', { path: 'empty.txt', content: '\n\n' }, ctx());
    assert.match(empty, /write gate blocked empty\.txt: empty\/0-line/);
    assert.equal(existsSync(path.join(root, 'empty.txt')), false);

    const stub = await runTool('write_file', { path: 'stub.sh', content: '#!/bin/bash\necho "TODO implement this"\n' }, ctx());
    assert.match(stub, /write gate blocked stub\.sh: .*echo\/printf TODO/);
    assert.equal(existsSync(path.join(root, 'stub.sh')), false);

    const plural = checkWriteGate({ rel: 'a.js', content: '// placeholder\nconst x = 1;\n' });
    assert.equal(plural.ok, false);
    assert.equal(plural.code, 'stub');
    assert.deepEqual(writeStubMarkers('// TODO: implement\nconst x = 1;'), ['TODO: implement']);
    // Real HTML/JS placeholder UI uses are not stub markers; placeholder prose is.
    assert.deepEqual(writeStubMarkers('<input placeholder="Filter source"><script>el.placeholder = "Search";</script>'), []);
    assert.deepEqual(writeStubMarkers('// placeholder body\nconst x = 1;'), ['placeholder']);

    await writeFile(path.join(root, 'app.mjs'), 'export const ok = 1;\n');
    const bad = await runTool('write_file', { path: 'app.mjs', content: 'export const ok = ;\n' }, ctx({ requireReads: false }));
    assert.match(bad, /write gate blocked app\.mjs: Syntax check failed/);
    assert.equal(await readFile(path.join(root, 'app.mjs'), 'utf8'), 'export const ok = 1;\n');
    assert.equal(existsSync(path.join(root, '.termux-code/backups')), false, 'blocked write does not touch backup');

    const sh = await runTool('write_file', { path: 'bad.sh', content: '#!/bin/bash\nif true; then\n' }, ctx());
    assert.match(sh, /write gate blocked bad\.sh: Syntax check failed/);
    assert.equal(existsSync(path.join(root, 'bad.sh')), false);
  } finally { await done(); }
});

test('write gate enforces planned min lines unless explicitly allowed small', async () => {
  const { root, done } = await tmp();
  try {
    const ctx = { root, approve: async () => true, writeGate: { minLinesFor: (rel) => rel === 'fixture.json' ? 6 : 12 } };
    const small = await runTool('write_file', { path: 'src/app.mjs', content: 'export const a = 1;\nexport const b = 2;\n' }, ctx);
    assert.match(small, /write gate blocked src\/app\.mjs: below minimum line threshold \(2\/12/);
    assert.equal(existsSync(path.join(root, 'src/app.mjs')), false);

    const fixture = await runTool('write_file', { path: 'fixture.json', content: '{"values":[1,2,3]}\n' }, { ...ctx, writeGate: { minLinesFor: () => 6, allowSmallFor: (r) => r === 'fixture.json' } });
    assert.match(fixture, /^Wrote 1 lines/);
  } finally { await done(); }
});

test('overwrite backs up previous bytes and restoreBackup brings them back', async () => {
  const { root, ctx, done } = await tmp();
  try {
    await writeFile(path.join(root, 'a.mjs'), 'export const old = 1;\nexport const keep = 2;\n');
    const res = await runTool('write_file', { path: 'a.mjs', content: 'export const old = 9;\nexport const keep = 2;\n' }, ctx());
    assert.match(res, /^Wrote 2 lines/);
    assert.match(res, /Backup: \.termux-code\/backups\/a\.mjs\.bak/);
    assert.match(await readFile(path.join(root, '.termux-code/backups/a.mjs.bak'), 'utf8'), /old = 1/);
    const restored = await restoreBackup(root, 'a.mjs');
    assert.equal(restored.lines, 2);
    assert.match(await readFile(path.join(root, 'a.mjs'), 'utf8'), /old = 1/);
    const direct = await backupBeforeOverwrite(root, 'a.mjs', 'manual backup\n');
    assert.equal(direct, path.join('.termux-code', 'backups', 'a.mjs.bak'));
  } finally { await done(); }
});

test('batch limit runs a normal multi-file batch whole, splits only absurd batches into a queue', () => {
  // Normal build batch: 3 modules + tests + run, nothing held.
  const normal = [
    { name: 'write_file', args: { path: 'src/a.mjs', content: 'export {};' } },
    { name: 'write_file', args: { path: 'src/b.mjs', content: 'export {};' } },
    { name: 'write_file', args: { path: 'src/cli.mjs', content: 'export {};' } },
    { name: 'write_file', args: { path: 'test/a.test.mjs', content: 'export {};' } },
    { name: 'bash', args: { command: 'node --test' } },
  ];
  const heldNormal = new Map();
  assert.equal(applyBatchLimits(normal, heldNormal).length, 0);
  assert.equal(heldNormal.size, 0);
  // Absurd batch: first slice runs, remainder queued with the call
  // attached so the turn loop runs it next, in order, no re-ask.
  const calls = Array.from({ length: 55 }, (_, i) => ({ name: 'write_file', args: { path: `bin/s${i}.sh`, content: '#!/bin/bash\necho ok\n' } }));
  const held = new Map();
  const blocked = applyBatchLimits(calls, held);
  assert.equal(blocked.length, 47);
  assert.equal(blocked[0].call, calls[8]);
  assert.match(held.get(calls[8]), /Queued: this batch was split/);
  assert.doesNotMatch(held.get(calls[8]), /did not run/);
  const shells = Array.from({ length: 10 }, () => ({ name: 'bash', args: { command: 'echo hi' } }));
  const heldShells = new Map();
  applyBatchLimits(shells, heldShells);
  assert.equal(heldShells.size, 6);
});

test('loop breaker note forbids rerunning the same failing command and focuses ONE file + stderr', () => {
  const note = loopBreakerNote({
    action: 'switch', trips: 1, evidence: 'bash bin/emit.sh test repeated 3 times',
    failingCommand: 'bash bin/emit.sh test', stderrTail: 'Error: missing output at line 4', focusFile: 'bin/emit.sh',
  });
  assert.match(note, /Do NOT rerun the same failing command \(bash bin\/emit\.sh test\)/);
  assert.match(note, /edit ONE file \(bin\/emit\.sh\)/);
  assert.match(note, /non-empty/);
  assert.match(note, /Error: missing output at line 4/);
  assert.match(stderrTailOf('a\nb\nc\n', { lines: 2 }), /^b\nc$/);
});

test('context compacts at ~35-40 percent and fixture numbers live in the fixture file', () => {
  assert.ok(COMPACT_AT_RATIO >= 0.35 && COMPACT_AT_RATIO <= 0.40);
  const fixture = JSON.parse(readFileSync(path.join(process.cwd(), 'fixtures/ledger-numbers.json'), 'utf8'));
  assert.deepEqual(fixture.values, [0.00412, 0.0002, 0.00398, 0.0001, 0.00401, 0.0003]);
});
