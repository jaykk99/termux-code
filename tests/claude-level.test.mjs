import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workspacePreflight, rankRelevantFiles, promptTokens } from '../lib/workspace-preflight.mjs';

function bigRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-big-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'tests'));
  for (let i = 0; i < 80; i++) fs.writeFileSync(path.join(root, 'src', `filler${i}.mjs`), `export const filler${i} = ${i};\n`);
  fs.writeFileSync(path.join(root, 'src', 'pricing.mjs'), 'export function calculateDiscount(total, pct) { return total - pct; }\n');
  fs.writeFileSync(path.join(root, 'tests', 'pricing.test.mjs'), "import test from 'node:test';\ntest('discount', () => {});\n");
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  return root;
}

test('large repo preflight ranks relevant files instead of giving up', () => {
  const root = bigRepo();
  const pre = workspacePreflight(root, { prompt: 'Fix calculateDiscount in pricing, discount is wrong', runTests: false });
  assert.ok(pre, 'preflight must not return null for a large repo');
  assert.ok(pre.totalFiles > 40);
  assert.match(pre.note, /Most relevant:/);
  assert.match(pre.note, /src\/pricing\.mjs/);
  assert.match(pre.note, /defines "discount"|path matches "pricing"/);
  assert.ok(pre.files.includes('src/pricing.mjs'));
  assert.ok(pre.note.length < 12000, 'note stays inside small-context budget');
});

test('rankRelevantFiles pairs tests with relevant source', () => {
  const root = bigRepo();
  const files = fs.readdirSync(path.join(root, 'src')).map((f) => `src/${f}`)
    .concat(['tests/pricing.test.mjs', 'package.json']);
  const ranked = rankRelevantFiles(root, files, 'Fix calculateDiscount pricing');
  assert.equal(ranked[0].file, 'src/pricing.mjs');
  assert.ok(ranked.some((r) => r.file === 'tests/pricing.test.mjs'));
});

test('promptTokens splits camelCase and drops stop words', () => {
  assert.deepEqual(promptTokens('Fix the calculateDiscount function'), ['calculate', 'discount', 'function']);
});

import { loadRouteHealth, saveRouteHealth, persistRouteHealth } from '../lib/route-health-store.mjs';

test('route health survives relaunch, corrupt file is a cold start', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-rh-'));
  const file = path.join(dir, 'route-health.json');
  const h = loadRouteHealth(file);
  h.record('horde:slow', { ok: false, failureKind: 'queue', waitMs: 240000 });
  h.record('horde:slow', { ok: false, failureKind: 'queue', waitMs: 240000 });
  h.record('horde:fast', { ok: true, firstAttempt: true, latencyMs: 9000 });
  assert.equal(saveRouteHealth(h, file), true);
  const revived = loadRouteHealth(file);
  assert.ok(revived.score('horde:fast') > revived.score('horde:slow'), 'demotion persists across relaunch');
  assert.deepEqual(revived.rank(['horde:slow', 'horde:fast'])[0], 'horde:fast');
  fs.writeFileSync(file, '{corrupt');
  assert.equal(loadRouteHealth(file).score('horde:fast'), 0.5);
});

test('persistRouteHealth flushes only on change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-rh2-'));
  const file = path.join(dir, 'route-health.json');
  const h = loadRouteHealth(file);
  const flush = persistRouteHealth(h, file, 60_000);
  flush();
  assert.equal(fs.existsSync(file), false, 'no write when nothing changed');
  h.record('horde:x', { ok: true, firstAttempt: true });
  flush();
  assert.equal(fs.existsSync(file), true);
});

import { earlyFinishDecision } from '../lib/finish-early.mjs';

test('early finish: harness-green narrow fix ends, multi-part does not', () => {
  const base = { harnessVerifyPassed: true, changedSize: 1 };
  assert.equal(earlyFinishDecision({ ...base, prompt: 'Fix the failing test in this repo. Run tests to verify.' }).finish, true);
  assert.equal(earlyFinishDecision({ ...base, prompt: 'Fix the bug and add a new export feature' }).finish, false);
  assert.equal(earlyFinishDecision({ ...base, prompt: 'Build a dashboard' }).finish, false);
  assert.equal(earlyFinishDecision({ prompt: 'Fix it', harnessVerifyPassed: false, changedSize: 1 }).finish, false);
  assert.equal(earlyFinishDecision({ ...base, prompt: 'Fix it', pendingChecks: 1 }).finish, false);
});

import { taskToolScope } from '../lib/tools.mjs';
import { digest } from '../lib/context.mjs';

test('coding scope includes the repo tools the prompt advertises', () => {
  const scope = taskToolScope('fix the bug in the auth module and update its callers');
  for (const t of ['outline', 'repo_map', 'project_map', 'read_range', 'multi_edit']) assert.ok(scope(t), t);
});

test('compaction digest preserves todo_write plan with status', () => {
  const d = digest([
    { role: 'user', content: 'fix auth' },
    { role: 'assistant', content: '<tool_call>{"name":"todo_write","args":{"items":[{"content":"find bug","status":"completed"},{"content":"patch it","status":"in_progress"}]}}</tool_call>' },
  ], { sections: true });
  assert.match(d, /\[completed\] find bug/);
  assert.match(d, /\[in_progress\] patch it/);
  assert.doesNotMatch(d, /No open todo list/);
});

import { buildManifest } from '../lib/swarm/manifest.mjs';

test('plain massive platform prompt qualifies for swarm with subsystem modules', () => {
  const m = buildManifest('Build a massive distributed systems platform with consensus, replication, sharding, queues, metrics and tests, thousands of lines, one prompt.');
  assert.ok(m);
  assert.equal(m.target, 3000);
  for (const b of ['consensus', 'replication', 'sharding', 'queues', 'metrics']) {
    assert.ok(m.modules.some((x) => x.base === b), b);
  }
  assert.equal(buildManifest('Build a small todo app'), null);
});

import { checkEvidence, isVacuousCheckOutput, observedCheckStatus } from '../lib/verify.mjs';
import { mergeProjectConfig, DEFAULT_PROJECT_CONFIG } from '../lib/project-config.mjs';
import { orderRoutes } from '../lib/task-routing.mjs';

test('vacuous checks never verify', () => {
  assert.equal(isVacuousCheckOutput('exit 0\nℹ tests 0\nℹ pass 0'), true);
  assert.equal(checkEvidence('npm test', 'exit 0\nℹ tests 0'), 'vacuous');
  assert.equal(observedCheckStatus('cargo test', 'exit 0\nrunning 0 tests'), null);
  assert.equal(observedCheckStatus('go test ./...', 'exit 0\n?  \tpkg [no test files]'), null);
  assert.equal(checkEvidence('test -s out.txt', 'exit 0'), 'existence_only');
});

test('read-before-edit is the default, explicit false opts out', () => {
  assert.equal(DEFAULT_PROJECT_CONFIG.require_reads, true);
  assert.equal(mergeProjectConfig({}).require_reads, true);
  assert.equal(mergeProjectConfig({ require_reads: false }).require_reads, false);
});

test('100B flagship does not drive heavy steps ahead of tier-3 workhorses', () => {
  const flagship = { id: 'GLM-Steam-320B', provider: 'horde', auth: 'horde', workers: 1, eta: 10, params: 320 };
  const workhorse = { id: 'Qwen4-35B-OBLITERATED', provider: 'horde', auth: 'horde', workers: 3, eta: 10, params: 35 };
  const ordered = orderRoutes([flagship, workhorse], 'heavy').map((m) => m.id);
  assert.equal(ordered[0], 'Qwen4-35B-OBLITERATED');
  assert.equal(ordered[1], 'GLM-Steam-320B', 'flagship stays as escalation, not dropped');
});

import { seedCatalogue, shouldLazyCatalogue, defaultModel } from '../bin/termux-code.mjs';

test('REPL lazy catalogue: seed seats synchronously, pins stay eager', () => {
  assert.equal(shouldLazyCatalogue({}), true);
  assert.equal(shouldLazyCatalogue({ oneShot: true }), false, 'one-shot seat context must match catalogue');
  assert.equal(shouldLazyCatalogue({ argsModel: 'x' }), false);
  assert.equal(shouldLazyCatalogue({ savedModelId: 'x' }), false);
  assert.equal(shouldLazyCatalogue({ json: true }), false);
  const seed = seedCatalogue(false);
  assert.ok(seed.length > 0, 'seed catalogue is not empty');
  const seat = defaultModel(seed);
  assert.ok(seat, 'seed catalogue seats a default model');
  assert.notEqual(seat.provider, 'venice-guest', 'venice-guest is never the automatic seat');
});

import { relevantSlice, symbolOutline } from '../lib/workspace-preflight.mjs';

test('relevant slice shows token windows, not just the head', () => {
  const body = Array.from({ length: 300 }, (_, i) => `const filler${i} = ${i};`).join('\n')
    + '\nexport function calculateDiscount(total) { return total * 0.9; }\n'
    + Array.from({ length: 100 }, (_, i) => `const tail${i} = ${i};`).join('\n');
  const slice = relevantSlice(body, 'discount is wrong in calculateDiscount', 1200);
  assert.match(slice, /calculateDiscount/);
  assert.ok(slice.length <= 1400);
  assert.deepEqual(symbolOutline(body), ['calculateDiscount']);
});

test('import graph pulls dependencies and dependents of relevant files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-graph-'));
  fs.mkdirSync(path.join(root, 'src'));
  for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(root, 'src', `filler${i}.mjs`), `export const filler${i} = ${i};\n`);
  // Helper name never appears in the prompt; only the import edge finds it.
  fs.writeFileSync(path.join(root, 'src', 'zzz-helper.mjs'), 'export const roundHalf = (n) => Math.round(n * 2) / 2;\n');
  fs.writeFileSync(path.join(root, 'src', 'pricing.mjs'),
    "import { roundHalf } from './zzz-helper.mjs';\nexport function calculateDiscount(total, pct) { return roundHalf(total - pct); }\n");
  fs.writeFileSync(path.join(root, 'src', 'checkout.mjs'),
    "import { calculateDiscount } from './pricing.mjs';\nexport const checkout = (t) => calculateDiscount(t, 5);\n");
  const files = fs.readdirSync(path.join(root, 'src')).map((f) => `src/${f}`);
  const ranked = rankRelevantFiles(root, files, 'Fix calculateDiscount in pricing, discount rounding is wrong');
  const helper = ranked.find((r) => r.file === 'src/zzz-helper.mjs');
  assert.ok(helper, 'dependency pulled in by import graph');
  assert.match(helper.reasons.join(' '), /imported by src\/pricing\.mjs/);
  const dependent = ranked.find((r) => r.file === 'src/checkout.mjs');
  assert.ok(dependent, 'dependent pulled in by import graph');
  assert.ok(ranked.indexOf(helper) < 6, 'helper ranks near the top, inside preflight budget');
});

test('rankRelevantFiles: exact symbol + IDF beats common-token noise', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { rankRelevantFiles } = await import('../lib/workspace-preflight.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-idf-'));
  const files = [];
  for (let i = 0; i < 30; i++) {
    const f = `src/handler${i}.mjs`;
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, f), `export function handler${i}() { return "handler config handler"; }\n`);
    files.push(f);
  }
  fs.writeFileSync(path.join(root, 'src/rare.mjs'), 'export function parseInvoiceTotal(rows) { return rows.length; }\n');
  files.push('src/rare.mjs');
  const ranked = rankRelevantFiles(root, files, 'fix parseInvoiceTotal handler config bug');
  assert.equal(ranked[0].file, 'src/rare.mjs', JSON.stringify(ranked.slice(0, 3)));
  assert.match(ranked[0].reasons.join(' '), /exact symbol/);
  fs.rmSync(root, { recursive: true, force: true });
});
