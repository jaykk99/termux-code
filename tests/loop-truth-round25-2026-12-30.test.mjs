import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { testEvidenceWithSource, nodeTestSourceHasCases } from '../lib/verify.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';
import { RepeatedActionGuard, NoProgressGuard, buildTestFailureFeedback } from '../lib/action-guards.mjs';
import { checkExportDrop } from '../lib/export-guard.mjs';
import { runTool } from '../lib/tools.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';

const tempRoot = async (prefix) => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const rm = (dir) => fs.rm(dir, { recursive: true, force: true });

test('round25 job1: empty test file reports not verified with a plain reason; one real passing test verifies', async () => {
  const root = await tempRoot('r25-empty-');
  try {
    await fs.mkdir(path.join(root, 'tests'), { recursive: true });
    await fs.writeFile(path.join(root, 'src.mjs'), 'export function add(a, b) { return a + b; }\n');
    await fs.writeFile(path.join(root, 'tests/empty.test.js'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\n");
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
    const out = 'exit 0\nℹ tests 1\nℹ pass 1\nℹ fail 0\n';
    const empty = await testEvidenceWithSource(root, 'npm test', out);
    assert.equal(empty.status, null);
    assert.equal(empty.reason, 'test file has no test cases');
    assert.equal(nodeTestSourceHasCases(await fs.readFile(path.join(root, 'tests/empty.test.js'), 'utf8')), false);

    const emptyGate = await checkFinishDeliverables(root, 'DELIVERABLE: tests/empty.test.js\nRun node --test', { changed: ['tests/empty.test.js'], runScripts: false });
    assert.equal(emptyGate.ok, false, 'an empty test file must not finish done');
    assert.ok(emptyGate.issues.some((i) => /test file has no test cases/.test(i.message)), JSON.stringify(emptyGate.issues));

    const realFile = path.join(root, 'tests/real.test.js');
    await fs.writeFile(realFile, "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src.mjs';\ntest('add adds', () => { assert.equal(add(2, 3), 5); });\n");
    const real = await testEvidenceWithSource(root, 'npm test', out);
    assert.equal(real.status, 'passed');
    const realGate = await checkFinishDeliverables(root, 'DELIVERABLE: tests/real.test.js\nRun node --test', { changed: ['tests/real.test.js'], runScripts: false });
    assert.equal(realGate.ok, true, JSON.stringify(realGate.issues));
  } finally {
    await rm(root);
  }
});

test('round25 job2a: repeated action with the same input is held until a file changes', () => {
  const guard = new RepeatedActionGuard();
  const call = { name: 'read_file', args: { path: 'src/site.mjs' } };
  for (let i = 0; i < 4; i += 1) {
    assert.equal(guard.check(call).blocked, false, `bounded retry ${i + 1} runs`);
    guard.record(call);
  }
  const held = guard.check({ name: 'read_file', args: { path: 'src/site.mjs' } });
  assert.equal(held.blocked, true);
  assert.match(held.note, /already ran/i);
  assert.match(held.note, /different action/i);
  assert.equal(guard.check({ name: 'read_file', args: { path: 'src/other.mjs' } }).blocked, false);
  guard.noteProgress();
  assert.equal(guard.check({ name: 'read_file', args: { path: 'src/site.mjs' } }).blocked, false);
});

test('round25 job2b: no-progress guard stops after K steps with no file change and no new command', () => {
  const guard = new NoProgressGuard({ limit: 3 });
  assert.equal(guard.note({ fileChanged: false, newCommand: false }).stop, false);
  assert.equal(guard.note({ fileChanged: false, newCommand: true }).stop, false, 'a new command resets the streak');
  assert.equal(guard.note({ fileChanged: false, newCommand: false }).stop, false);
  assert.equal(guard.note({ fileChanged: true, newCommand: false }).stop, false, 'a file change resets the streak');
  assert.equal(guard.note({ fileChanged: false, newCommand: false }).stop, false);
  assert.equal(guard.note({ fileChanged: false, newCommand: false }).stop, false);
  const stop = guard.note({ fileChanged: false, newCommand: false });
  assert.equal(stop.stop, true);
  assert.equal(stop.count, 3);
  const decision = autoContinueDecision({ stopReason: 'no_progress', noProgressSteps: 3, remainingDeliverables: ['write tests'], summaryFiles: [] }, {});
  assert.equal(decision.action, 'stop');
  assert.match(decision.reason, /no-progress guard stopped/i);
  assert.match(decision.reason, /\/resume/);
});

test('round25 job2c: export guard refuses a rewrite that drops an imported export and names it', async () => {
  const root = await tempRoot('r25-export-');
  try {
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    const original = 'export function buildSite() { return 1; }\nexport function renderMarkdown() { return 2; }\n';
    await fs.writeFile(path.join(root, 'src/site.mjs'), original);
    await fs.writeFile(path.join(root, 'src/cli.mjs'), "import { buildSite } from './site.mjs';\nconsole.log(buildSite());\n");
    const bad = await checkExportDrop({ root, rel: 'src/site.mjs', nextContent: 'export function renderMarkdown() { return 2; }\n' });
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.dropped.map((d) => d.name), ['buildSite']);
    assert.match(bad.reason, /buildSite/);
    assert.match(bad.reason, /src\/cli\.mjs/);
    const good = await checkExportDrop({ root, rel: 'src/site.mjs', nextContent: "export function buildSite() { return 3; }\nexport function renderMarkdown() { return 2; }\n" });
    assert.equal(good.ok, true);

    const write = await runTool('write_file', { path: 'src/site.mjs', content: 'export function renderMarkdown() { return 2; }\n' }, { root, approve: async () => true });
    assert.match(String(write), /^write_file rejected:/);
    assert.match(String(write), /buildSite/);
    assert.equal(await fs.readFile(path.join(root, 'src/site.mjs'), 'utf8'), original, 'file stays untouched');
  } finally {
    await rm(root);
  }
});

test('round25 job2d: failure feedback includes failing test name, assertion diff, current file, and fix-the-code instruction', async () => {
  const root = await tempRoot('r25-feedback-');
  try {
    const src = path.join(root, 'src/math.mjs');
    await fs.mkdir(path.dirname(src), { recursive: true });
    await fs.writeFile(src, 'export function add(a, b) { return a - b; } // CURRENT_FILE_MARKER\n');
    const output = [
      'exit 1',
      '✖ add returns the sum (2.1ms)',
      '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
      '  actual: 1',
      '  expected: 5',
      '  operator: strictEqual',
      '',
      'ℹ tests 1',
      'ℹ pass 0',
      'ℹ fail 1',
    ].join('\n');
    const note = await buildTestFailureFeedback({ root, output, command: 'node --test tests/math.test.js', focusFile: 'src/math.mjs' });
    assert.match(note, /add returns the sum/);
    assert.match(note, /actual: 1/);
    assert.match(note, /expected: 5/);
    assert.match(note, /CURRENT_FILE_MARKER/);
    assert.match(note, /Do NOT replace the module/);
  } finally {
    await rm(root);
  }
});
