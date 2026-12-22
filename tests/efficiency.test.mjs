import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  compactToolSchema, ReadCache, whitespaceAnchorRepair,
  parseLocalIntent, firstFailureExtract, ErrorTaxonomy,
  bigModelUse, parseStructuredPlan, planCacheKey, PlanCache, modelParamsFor,
  shellMayWrite, shouldInvalidateReadCache,
} from '../lib/efficiency.mjs';
import { TOOL_SCHEMA, toolsForOpenAI, toolsForAnthropic, runTool, applyEdits } from '../lib/tools.mjs';
import { salvageToolJson } from '../lib/first-attempt.mjs';

test('compact schema keeps every tool name, cuts chars', () => {
  const full = JSON.stringify(TOOL_SCHEMA).length;
  const compact = compactToolSchema(TOOL_SCHEMA);
  assert.deepEqual(compact.map((t) => t.name), TOOL_SCHEMA.map((t) => t.name));
  // Descriptions keep two sentences (~400 chars) so action phrases survive,
  // so the cut is smaller than the old 140-char slice but still real.
  assert.ok(JSON.stringify(compact).length < full * 0.85,
    `${JSON.stringify(compact).length} vs ${full}`);
  assert.deepEqual(toolsForOpenAI().map((t) => t.function.name), TOOL_SCHEMA.map((t) => t.name));
  assert.deepEqual(toolsForAnthropic().map((t) => t.name), TOOL_SCHEMA.map((t) => t.name));
  // enums survive compaction
  const money = compact.find((t) => t.name === 'money');
  assert.ok(JSON.stringify(money).includes('cc_compare'));
});

test('read cache: hit, stamp invalidation, TTL, write clears', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-eff-'));
  try {
    await writeFile(path.join(root, 'a.txt'), 'hello\n');
    const ctx = { root, approve: async () => true };
    const first = await runTool('read_file', { path: 'a.txt' }, ctx);
    const second = await runTool('read_file', { path: 'a.txt' }, ctx);
    assert.match(second, /cached: unchanged/);
    assert.ok(second.startsWith(first.split('\n')[0]));
    await runTool('write_file', { path: 'a.txt', content: 'changed\n' }, ctx);
    const third = await runTool('read_file', { path: 'a.txt' }, ctx);
    assert.match(third, /changed/);
    assert.doesNotMatch(third, /cached/);
    await writeFile(path.join(root, 'b.txt'), 'second\n');
    const batch1 = await runTool('read_files', { paths: ['a.txt', 'b.txt'] }, ctx);
    const batch2 = await runTool('read_files', { paths: ['a.txt', 'b.txt'] }, ctx);
    assert.equal(batch2, batch1 + '\n[cached: unchanged since last read this turn]');
    let fetches = 0;
    const webCtx = {
      root, approve: async () => true,
      fetchImpl: async () => { fetches += 1; return new Response('web body', { status: 200, headers: { 'content-type': 'text/plain' } }); },
    };
    const fetch1 = await runTool('fetch_url', { url: 'https://example.com/page' }, webCtx);
    const fetch2 = await runTool('fetch_url', { url: 'https://example.com/page' }, webCtx);
    assert.match(fetch1, /web body/);
    assert.match(fetch2, /cached: unchanged/);
    assert.equal(fetches, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
  const c = new ReadCache({ ttlMs: 10 });
  c.set('/r', 'grep', { pattern: 'x' }, 'hits', null, 1000);
  assert.equal(c.get('/r', 'grep', { pattern: 'x' }, null, 1005), 'hits');
  assert.equal(c.get('/r', 'grep', { pattern: 'x' }, null, 2000), null);
});

test('read-only shell commands keep the read cache; real writes clear it', () => {
  assert.equal(shellMayWrite('bash', { command: 'ls -la' }), false);
  assert.equal(shellMayWrite('bash', { command: 'git status --short && git diff --stat' }), false);
  assert.equal(shellMayWrite('bash', { command: 'node --check src/app.mjs' }), false);
  assert.equal(shellMayWrite('bash', { command: 'cat a.txt | grep x 2>/dev/null' }), false);
  assert.equal(shellMayWrite('bash', { command: 'git config --get user.name' }), false);
  assert.equal(shellMayWrite('run_tests', { command: 'node --test' }), false);
  assert.equal(shellMayWrite('bash', { command: 'echo hi > out.txt' }), true);
  assert.equal(shellMayWrite('bash', { command: 'rm -rf tmp && ls' }), true);
  assert.equal(shellMayWrite('bash', { command: 'git add . && git commit -m x' }), true);
  assert.equal(shellMayWrite('bash', { command: 'git config user.name x' }), true);
  assert.equal(shellMayWrite('bash', { command: 'node build.mjs' }), true);
  assert.equal(shellMayWrite('git', { args: ['status'] }), false);
  assert.equal(shellMayWrite('git', { args: ['add', 'a.txt'] }), true);
  assert.equal(shellMayWrite('ls -la'), false);
  assert.equal(shellMayWrite('echo hi > file.txt'), true);
  assert.equal(shouldInvalidateReadCache('read_file', { path: 'a' }), false);
  assert.equal(shouldInvalidateReadCache('write_file', { path: 'a' }), true);
  assert.equal(shouldInvalidateReadCache('bash', { command: 'ls' }), false);
  assert.equal(shouldInvalidateReadCache('bash', { command: 'mkdir out' }), true);
  // A cached read survives a read-only shell round through the same predicate.
  const cache = new ReadCache();
  cache.set('/r', 'read_file', { path: 'a' }, 'body');
  for (const [name, args] of [['bash', { command: 'git status' }], ['run_tests', { command: 'node --check a.mjs' }]]) {
    if (shouldInvalidateReadCache(name, args)) cache.invalidate();
  }
  assert.equal(cache.get('/r', 'read_file', { path: 'a' }), 'body');
  if (shouldInvalidateReadCache('bash', { command: 'echo x > a' })) cache.invalidate();
  assert.equal(cache.get('/r', 'read_file', { path: 'a' }), null);
});

test('whitespace-unique edit anchor lands re-indented, ambiguous refused', () => {
  const text = 'function f() {\n    return 1;\n}\n';
  const r = applyEdits(text, [{ old_string: 'return 1;', new_string: 'return 2;' }]);
  assert.equal(r.error, undefined);
  assert.match(r.text, /    return 2;/);
  const repair = whitespaceAnchorRepair('  a\n  a\n', 'a', 'b');
  assert.equal(repair, null);
});

test('local intents strict: git/list/tests yes, build asks no', () => {
  assert.equal(parseLocalIntent('What is the git status of this repo? Just tell me.')?.kind, 'git-status');
  assert.equal(parseLocalIntent('git status')?.kind, 'git-status');
  assert.equal(parseLocalIntent('list the files')?.kind, 'list-files');
  assert.equal(parseLocalIntent('run the tests')?.kind, 'run-tests');
  assert.equal(parseLocalIntent('git status and fix the failing test'), null);
  assert.equal(parseLocalIntent('build a job tracker app with git status display'), null);
  assert.equal(parseLocalIntent('explain why git status shows modified files in detail please and how staging works'), null);
});

test('salvage is string-aware: content never corrupted', () => {
  const out = salvageToolJson("{path:'a.txt',content:'True, } it\\'s None',flag:True,}");
  assert.equal(out.content, "True, } it's None");
  assert.equal(out.flag, true);
  assert.deepEqual(salvageToolJson('{"a":1,}'), { a: 1 });
});

test('grep literal retry finds metachar text', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-eff-'));
  try {
    await writeFile(path.join(root, 'x.mjs'), 'const y = foo.bar(1);\n');
    const out = await runTool('grep', { pattern: 'foo.bar(' }, { root, approve: async () => true });
    assert.match(out, /foo\.bar\(1\)/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('write-time import check flags invented import in the write result', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-eff-'));
  try {
    await writeFile(path.join(root, 'real.mjs'), 'export const real = 1;\n');
    const out = await runTool('write_file',
      { path: 'app.mjs', content: "import { nope } from './real.mjs';\nimport { x } from './ghost.mjs';\n" },
      { root, approve: async () => true });
    assert.match(out, /import check/);
    assert.match(out, /ghost/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('first failure extraction + taxonomy', () => {
  const out = 'ok 1 - a\nnot ok 2 - b\nAssertionError: 1 !== 2\n at tests/x.test.mjs:12:3\n5 passed, 1 failed';
  const f = firstFailureExtract(out);
  assert.equal(f.location, 'tests/x.test.mjs:12');
  const tax = new ErrorTaxonomy();
  tax.recordResult('old_string was not found.');
  tax.recordResult('Unknown tool: readfile');
  assert.match(tax.top(), /edit-anchor×1/);
});

test('big model discipline: planner only, skip trivial, plan parse/cache, params', () => {
  assert.equal(bigModelUse({ paramsB: 320, routeClass: 'heavy' }).use, 'planner');
  assert.equal(bigModelUse({ paramsB: 120, routeClass: 'fast' }).use, 'skip');
  assert.equal(bigModelUse({ paramsB: 35, routeClass: 'heavy' }).use, 'driver');
  const plan = parseStructuredPlan('junk [{"step":"write store","files":["src/store.mjs"],"check":"npm test"}] tail');
  assert.equal(plan[0].step, 'write store');
  assert.equal(parseStructuredPlan('no json'), null);
  const cache = new PlanCache();
  const key = planCacheKey('Build tracker', ['b.mjs', 'a.mjs']);
  assert.equal(key, planCacheKey('build  tracker', ['a.mjs', 'b.mjs']));
  cache.set(key, plan);
  assert.equal(cache.get(key), plan);
  assert.ok(modelParamsFor({ paramsB: 320 }).temperature < modelParamsFor({ paramsB: 35 }).temperature);
  assert.ok(modelParamsFor({ paramsB: 320 }).maxTokens <= 512);
});

import { startStallBudget } from '../lib/stall.mjs';
import { stallMsForRoute } from '../lib/failover.mjs';

test('stall: processing worker gets generation extension, static queue fires', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Slow-but-generating big model: processing at 40ms, answer at
  // 160ms, stall window 90ms. Before: false stall at 90ms.
  const b = startStallBudget({ stallMs: 90, ceilingMs: 5_000, generationMs: 300 });
  setTimeout(() => b.noteQueueStatus({ status: 'processing', processing: true }), 40);
  await sleep(170);
  assert.equal(b.state().fired, null, 'generating route must not false-stall');
  b.done();
  // Static queue: no processing, stall fires on time.
  const c = startStallBudget({ stallMs: 60, ceilingMs: 5_000 });
  c.noteQueueStatus({ status: 'queued', queuePosition: 8, processing: false });
  await sleep(140);
  assert.ok(c.state().fired?.stalled, 'static queue still stalls');
  assert.match(c.state().fired.message, /resuming the same step automatically/);
  c.done();
  // Eta-aware budgets: 100B+ and Horde get room, weak stays tight.
  assert.ok(stallMsForRoute({ id: 'koboldcpp/demigod-goliath-120b', provider: 'horde', eta: 57 }) >= 180_000);
  assert.ok(stallMsForRoute({ id: 'GLM-Steam-320B-A18B', provider: 'horde', eta: 197, params: 320 }) >= 240_000);
  assert.equal(stallMsForRoute({ id: 'koboldcpp/busy-8b', provider: 'horde', eta: 265 }), 300_000, 'Horde stall cap matches the 300s route timeout instead of firing before the queue budget');
  assert.equal(stallMsForRoute({ id: 'small-8b', provider: 'kilo' }), 90_000);
});
