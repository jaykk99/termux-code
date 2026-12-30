/**
 * Audit 444: check evidence + model demote.
 * Summary runners (npm test, node --test, jest, vitest, cargo, go,
 * npm run check) exited 0 with empty/echo output and read as
 * passed. Now each needs its summary/count evidence; no summary is
 * null (unverified). Silent builds verify via artifact change.
 * Horde Qwen/Qwen4-35B-A3B padlock-evasive partial FAIL demoted
 * below exact-pass pins; the Uncensored sibling keeps its pin.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  observedCheckStatus, checkEvidence, snapshotArtifacts, artifactsChanged,
  cargoTestSummaryStatus, goTestSummaryStatus, pytestSummaryStatus,
} from '../lib/verify.mjs';
import { HORDE_PREFERRED_ORDER, HORDE_DEMOTED_ORDER, directModels } from '../lib/models.mjs';
import { pickHordeUncensoredModels } from '../lib/agent.mjs';
import { isUncensoredLiveModel } from '../lib/uncensored.mjs';
import { orderRoutes } from '../lib/task-routing.mjs';

test('444 no-summary runners: exit 0 empty/echo is null, never passed', () => {
  for (const cmd of [
    'npm test', 'npm run test', 'npm run check', 'node --test',
    'npx jest', 'npx jest api.test.js', 'npx vitest run',
    'cargo test', 'go test ./...',
    'python -m pytest -q', 'pytest -q', 'python -m unittest',
  ]) {
    assert.equal(observedCheckStatus(cmd, 'exit 0\n'), null, `${cmd} empty`);
    assert.equal(observedCheckStatus(cmd, 'exit 0\nhi\n'), null, `${cmd} echo`);
    assert.equal(observedCheckStatus(cmd, 'exit 0\n(no output)\n'), null, `${cmd} placeholder`);
  }
  // Echo hi test script must not verify, however npm frames it.
  assert.equal(observedCheckStatus('npm test', 'exit 0\n> proj@1.0.0 test\n> echo hi\n\nhi\n'), null);
  assert.equal(observedCheckStatus('npm test', 'exit 0\npassed\n'), null, 'bare word is not a count');
  assert.equal(checkEvidence('npm test', 'exit 0\nhi\n'), null);
});

test('444 summaries pass: node/jest/vitest/pytest/cargo/go, npm delegates', () => {
  const node = 'exit 0\nℹ tests 2\nℹ pass 2\nℹ fail 0\n';
  const jest = 'exit 0\nTest Suites: 1 passed, 1 total\nTests: 4 passed, 4 total\n';
  const vitest = 'exit 0\nTest Files  1 passed (1)\nTests  4 passed (4)\n';
  const pytest = 'exit 0\n=== 3 passed in 0.10s ===\n';
  const cargo = 'exit 0\nrunning 3 tests\ntest result: ok. 3 passed; 0 failed; 0 ignored\n';
  const go = 'exit 0\nok  \texample/pkg\t0.123s\n';
  assert.equal(observedCheckStatus('node --test', node), 'passed');
  assert.equal(observedCheckStatus('npx jest', jest), 'passed');
  assert.equal(observedCheckStatus('npx vitest run', vitest), 'passed');
  assert.equal(observedCheckStatus('python -m pytest -q', pytest), 'passed');
  assert.equal(observedCheckStatus('cargo test', cargo), 'passed');
  assert.equal(observedCheckStatus('go test ./...', go), 'passed');
  // npm test / npm run check delegate to the underlying summary.
  for (const out of [node, jest, vitest, pytest, cargo, go]) {
    assert.equal(observedCheckStatus('npm test', out), 'passed');
    assert.equal(observedCheckStatus('npm run check', out), 'passed');
  }
  assert.equal(observedCheckStatus('npm test', 'exit 0\n42 passed\n'), 'passed', 'count evidence');
  assert.equal(observedCheckStatus('npm test', 'exit 0\n  5 passing\n'), 'passed', 'mocha count');
});

test('444 failed/vacuous summaries: masked FAIL never passes', () => {
  assert.equal(observedCheckStatus('cargo test',
    'exit 0\ntest result: FAILED. 1 passed; 2 failed; 0 ignored\n'), 'failed');
  assert.equal(observedCheckStatus('cargo test',
    'exit 0\nrunning 0 tests\ntest result: ok. 0 passed; 0 failed; 0 ignored\n'), null);
  assert.equal(observedCheckStatus('go test ./...', 'exit 0\nFAIL\texample/pkg\t0.1s\n'), 'failed');
  assert.equal(observedCheckStatus('go test ./...', 'exit 0\n?  \texample/pkg [no test files]\n'), null);
  // Mixed go packages: one ok beside one untested is a real pass.
  assert.equal(observedCheckStatus('go test ./...',
    'exit 0\nok  \texample/a\t0.1s\n?  \texample/b [no test files]\n'), 'passed');
  assert.equal(observedCheckStatus('python -m pytest -q', 'exit 0\n1 failed, 2 passed in 0.1s\n'), 'failed');
  assert.equal(observedCheckStatus('npm test', 'exit 0\nFAIL\texample/pkg\t0.1s\n'), 'failed');
  assert.equal(cargoTestSummaryStatus('no summary'), null);
  assert.equal(goTestSummaryStatus('no summary'), null);
  assert.equal(pytestSummaryStatus('hi'), null);
});

test('444 silent-known: tsc/eslint/prettier/typecheck/lint exit 0 stays passed', () => {
  assert.equal(observedCheckStatus('npm run typecheck', 'exit 0\n'), 'passed');
  assert.equal(observedCheckStatus('npm run lint', 'exit 0\n'), 'passed');
  assert.equal(observedCheckStatus('npx tsc --noEmit', 'exit 0\n'), 'passed');
  assert.equal(observedCheckStatus('npx tsc --noEmit', 'exit 2\nerror TS1005\n'), 'failed');
  // Via check definition only: check=tsc silent passes, check=echo does not.
  assert.equal(observedCheckStatus('npm run check', 'exit 0\n', { checkScript: 'tsc --noEmit' }), 'passed');
  assert.equal(observedCheckStatus('npm run check', 'exit 0\n', { checkScript: 'eslint .' }), 'passed');
  assert.equal(observedCheckStatus('npm run check', 'exit 0\n', { checkScript: 'prettier --check .' }), 'passed');
  assert.equal(observedCheckStatus('npm run check', 'exit 0\nhi\n', { checkScript: 'echo hi' }), null);
  assert.equal(observedCheckStatus('npm run check', 'exit 0\n', { checkScript: 'node scripts/check.mjs' }), null);
});

test('444 silent build: artifact changed passed, unchanged null, summary leg kept', async () => {
  assert.equal(observedCheckStatus('npm run build', 'exit 0\n', { artifactChanged: true }), 'passed');
  assert.equal(observedCheckStatus('npm run build', 'exit 0\n', { artifactChanged: false }), null);
  assert.equal(observedCheckStatus('make build', 'exit 0\n', { artifactChanged: true }), 'passed');
  assert.equal(observedCheckStatus('npm run build', 'exit 0\n✓ built in 1.20s\n'), 'passed');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc444-'));
  try {
    const before = await snapshotArtifacts(root);
    assert.equal(artifactsChanged(before, await snapshotArtifacts(root)), false, 'no dirs, no change');
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dist', 'index.js'), 'export const a = 1;\n');
    const after = await snapshotArtifacts(root);
    assert.equal(artifactsChanged(before, after), true, 'new artifact');
    assert.equal(artifactsChanged(after, await snapshotArtifacts(root)), false, 'stable snapshot');
    // Same size, rewritten content: hash leg catches it.
    fs.writeFileSync(path.join(root, 'dist', 'index.js'), 'export const a = 2;\n');
    assert.equal(artifactsChanged(after, await snapshotArtifacts(root)), true, 'content rewrite');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('444 model demote: Qwen/Qwen4-35B-A3B below exact-pass pins, sibling unchanged', () => {
  const demoted = 'Qwen/Qwen4-35B-A3B';
  const exactPins = [
    'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M',
    'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M',
    'koboldcpp/Rocinante-X-12B',
    'koboldcpp/Rocinante-X-12B-v1',
    'koboldcpp/Qwen4-35B-A3B-Uncensored',
  ];
  assert.ok(HORDE_DEMOTED_ORDER.has(demoted));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/Qwen4-35B-A3B-Uncensored'), 'sibling not demoted');
  for (const id of exactPins) {
    assert.ok(HORDE_PREFERRED_ORDER.indexOf(demoted) > HORDE_PREFERRED_ORDER.indexOf(id),
      `${demoted} below ${id}`);
  }
  // Demoted, not denylisted: still admitted as depth.
  assert.equal(isUncensoredLiveModel({ provider: 'horde', id: demoted }), true);
  assert.equal(isUncensoredLiveModel({ provider: 'horde', id: 'koboldcpp/Qwen4-35B-A3B-Uncensored' }), true);

  // Idle-bucket pick: exact-pass pins and dynamic depth (gemma E4B,
  // mini-magnum, SynthRP) all seat ahead of the demoted rung.
  const rows = [
    { name: demoted, count: 2, eta: 0, performance: 20, jobs: 9 },
    { name: 'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M', count: 1, eta: 0 },
    { name: 'koboldcpp/Rocinante-X-12B-v1', count: 1, eta: 0 },
    { name: 'koboldcpp/Qwen4-35B-A3B-Uncensored', count: 1, eta: 0 },
    { name: 'koboldcpp/gemma-4-E4B-it-Q4_K_M', count: 1, eta: 0 },
    { name: 'koboldcpp/mini-magnum-12b-v1.1', count: 1, eta: 0 },
    { name: 'koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650', count: 1, eta: 0 },
  ];
  const picked = pickHordeUncensoredModels(rows);
  assert.equal(picked[picked.length - 1], demoted, picked.join(','));
  assert.ok(picked.indexOf('koboldcpp/Qwen4-35B-A3B-Uncensored') < picked.indexOf(demoted));

  // Heavy routing: tier must not re-promote the demoted flagship.
  const horde = (id) => ({ id, provider: 'horde', auth: 'horde', eta: 0, workers: 1 });
  const heavy = orderRoutes([
    horde(demoted),
    horde('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'),
    horde('koboldcpp/Qwen4-35B-A3B-Uncensored'),
    horde('koboldcpp/gemma-4-E4B-it-Q4_K_M'),
  ], 'heavy').map((m) => m.id);
  assert.equal(heavy[heavy.length - 1], demoted, heavy.join(','));
  assert.equal(heavy[0], 'koboldcpp/Qwen4-35B-A3B-Uncensored', 'sibling still drives heavy');

  // Inferway front rung unchanged.
  const front = directModels({}).find((m) => m.provider === 'inferway');
  assert.equal(front.id, 'qwen/qwen4-35b-a3b-uncensored');
});
