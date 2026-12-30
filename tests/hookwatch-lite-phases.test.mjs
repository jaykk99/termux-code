/**
 * Tests for the compact 100k HookWatch route: first-call prompt size,
 * per-phase work orders, phase gates, queue-shortest routing with a
 * parallel fallback, the first-20% warm-up route switch and reply guards.
 * Stubbed routes only: no live provider or Horde call.
 * Run: node --test tests/hookwatch-lite-phases.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stageBigPrompt, buildWorkOrder } from '../lib/prompt-input.mjs';
import { outlineFirstStepPlan } from '../lib/big-prompt-contract.mjs';
import { bigBuildPlan } from '../lib/big-build.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { verifyPhase, writePhaseCheckpoint, readPhaseCheckpoint } from '../lib/phase-checkpoint.mjs';
import {
  hordePrompt, TEXT_SYSTEM_PROMPT, textBrief,
  compactBigPromptMessages, compactBigPromptSystem, BIG_PROMPT_TEXT_SYSTEM,
} from '../lib/agent.mjs';
import { taskAnchor, withTaskAnchor } from '../lib/task-drift.mjs';
import { thinkingNotesPrompt } from '../lib/thinking-system.mjs';
import { taskToolScope, bigTaskToolScope, BIG_TASK_TOOLS } from '../lib/tools.mjs';
import { preflightRoutes, raceRoutes, RaceLimiter, RaceBudget } from '../lib/queue-race.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { stemDrift, specFiles } from '../lib/spec-files.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROMPT = path.join(ROOT, 'benchmarks', 'hookwatch-prompt-100k.txt');

const horde = (id, extra = {}) => ({
  id, provider: 'horde', auth: 'horde', free: true, source: 'direct',
  label: `${id} uncensored`, eta: 0, queued: 0, jobs: 0, workers: 4, params: 31,
  ...extra,
});
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const freshLimiter = () => new RaceLimiter();
const freshBudget = () => new RaceBudget();

function hookSystem(text) {
  return withTaskAnchor(TEXT_SYSTEM_PROMPT, taskAnchor(text)) + '\n\n' +
    thinkingNotesPrompt({
      goal: 'Build HookWatch inside ./hookwatch/',
      files: ['hookwatch/server.mjs', 'hookwatch/test/hookwatch.test.mjs'],
      checks: ['node --test'],
      steps: [{ text: 'Write package.json first', check: 'exists', done: false }],
    }) + '\n\n## Repository-wide delivery\nWorkspace: /tmp/hookwatch\n## Workspace MEMORY.md\nKeep every file under ./hookwatch/.';
}

test('first call for free-ai native and Horde small-context is under 12k chars; only the current phase sections are sent', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-lite-size-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const system = hookSystem(text);
    const scope = taskToolScope(text);
    const brief = textBrief([], { allowedTool: scope });

    // Native free-ai first call: compact system + work order + compact tool schema.
    const layered = `[Big build] ${'x'.repeat(2800)}\n[Spec anchor] ${'y'.repeat(700)}\n[Research how first] ${'z'.repeat(1000)}\n[Build state] Durable file plan: ${'step '.repeat(1400)}`;
    const nativeMsgs = compactBigPromptMessages([
      { role: 'system', content: system },
      { role: 'user', content: text },
      { role: 'user', content: layered },
    ], ctx).map((m, i) => i === 0 ? { ...m, content: compactBigPromptSystem(m.content, ctx) } : m);
    assert.ok(nativeMsgs.some((m) => m.content === '[Task context] Follow the current phase work order. Tests, smoke and the final report are separate verified phases.'), 'scaffold layered note is replaced by a compact pointer');
    const nativeText = nativeMsgs.reduce((n, m) => n + String(m.content || '').length, 0);
    assert.ok(nativeText < 7_500, `free-ai first-call text alone stays near the work order (${nativeText})`);
    const nativeTools = JSON.stringify(
      (await import('../lib/tools.mjs')).toolsForOpenAI().filter((t) => bigTaskToolScope(scope)(t.function.name)),
    ).length;
    assert.ok(nativeText < 12_000, `free-ai first-call text alone is under 12k (${nativeText})`);
    assert.ok(nativeText + nativeTools < 12_000, `free-ai first-call text+tools is under 12k (${nativeText + nativeTools})`);
    assert.ok(Object.keys(BIG_TASK_TOOLS).length <= 11);
    assert.equal(compactBigPromptSystem(system, ctx), compactBigPromptSystem(system, ctx));
    assert.ok(nativeMsgs[0].content.length < system.length + 1_500, 'native system is compacted from the full prompt');

    // Horde small-context (4k context => 10,752 char budget) first call.
    const hordeFirst = hordePrompt([
      { role: 'system', content: system },
      { role: 'user', content: text },
    ], brief, TEXT_SYSTEM_PROMPT, { bigPrompt: ctx, maxPromptChars: 10_752 });
    assert.ok(hordeFirst.length < 12_000, `Horde 4k first prompt is under 12k (${hordeFirst.length})`);
    assert.ok(hordeFirst.includes(ctx.path) && hordeFirst.includes(ctx.sha256));
    assert.ok(hordeFirst.includes('Current phase: P0 Canaries — hookwatch/CANARIES.md'));
    assert.ok(hordeFirst.includes('Current phase sections') && hordeFirst.includes(ctx.phases[0].sections.join(', ')));
    for (const line of ctx.canaries) assert.ok(hordeFirst.includes(line), 'early canary step carries the four exact lines');
    assert.ok(!hordeFirst.includes('S48'), 'the full 48-section index is not pasted');
    const diskOutline = await fs.readFile(path.join(root, ctx.outlinePath), 'utf8');
    const diskIds = new Set((diskOutline.match(/^S\d+ lines /gm) || []).map((l) => l.split(' ')[0]));
    assert.equal(diskIds.size, 48, 'all 48 section lines stay on disk');
    for (const sec of ctx.sections) assert.ok(diskIds.has(sec.id), `outline on disk has ${sec.id}`);

    // Each phase work order names only that phase's deliverable(s) and sections.
    const expected = {
      P0: ['hookwatch/CANARIES.md', ctx.phases.find((p) => p.id === 'P0').sections],
      P1: ['hookwatch/package.json', ['S01', 'S10']],
      P2: ['hookwatch/server.mjs', ['S03', 'S04', 'S05', 'S06', 'S07', 'S08']],
      P3: ['hookwatch/bin/hookwatch.js', ['S04', 'S07', 'S08']],
      P4: ['hookwatch/test/hookwatch.test.mjs', ['S10']],
      P5: ['hookwatch/index.html', ['S09']],
      P6: ['hookwatch/README.md', ['S10', 'S11']],
      P7: ['(verification phase; no new file)', ['S04', 'S07', 'S08', 'S10']],
      P8: ['hookwatch/RESEARCH.md', ['S11']],
    };
    for (const [id, [deliverable, sections]] of Object.entries(expected)) {
      const wo = buildWorkOrder(ctx, { phaseId: id });
      assert.ok(wo.includes(`Current phase deliverables: ${deliverable}`), `${id} current deliverable`);
      assert.ok(wo.includes(`Current phase sections (only these; read with read_spec_section {"section":"Sxx"} if needed): ${sections.join(', ')}`), `${id} sections`);
      assert.ok(wo.length < 7_000, `${id} work order stays compact (${wo.length})`);
    }
    // P4 is the tests phase; P7 the self-check; P8 the final report, each separate.
    const p5 = buildWorkOrder(ctx, { phaseId: 'P4' });
    assert.ok(p5.includes('timeout 30s node --test') && p5.includes('listen(0)'), 'tests phase asks for exit-clean tests');
    const p7 = buildWorkOrder(ctx, { phaseId: 'P7' });
    const p8 = buildWorkOrder(ctx, { phaseId: 'P8' });
    assert.ok(p5.includes('Do now:') && /node --test|tests/i.test(p5));
    assert.ok(p7.includes('Do now:') && /smoke|curl/i.test(p7));
    assert.ok(p8.includes('Do now:') && /RESEARCH\.md|canary/i.test(p8));
    // Canaries/HMAC/SSRF copyable text appears only where needed.
    for (const line of ctx.canaries) {
      assert.ok(buildWorkOrder(ctx, { phaseId: 'P0' }).includes(line), 'early canary phase carries the exact lines');
      assert.ok(!p5.includes(line), 'tests phase does not need raw canary lines');
      assert.ok(p7.includes(line) === false, 'smoke phase does not need raw canary lines');
      assert.ok(p8.includes(line), 'final report carries the exact canary lines');
    }
    assert.ok(!p1Text(ctx).includes('HMAC requirement (exact):'));
    assert.ok(buildWorkOrder(ctx, { phaseId: 'P2' }).includes('HMAC requirement (exact):'));
    assert.ok(buildWorkOrder(ctx, { phaseId: 'P2' }).includes('SSRF requirement (exact):'));
    assert.ok(p8.includes('HMAC requirement (exact):') && p8.includes('SSRF requirement (exact):'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

function p1Text(ctx) { return buildWorkOrder(ctx, { phaseId: 'P1' }); }

test('each phase is verified before the next starts: package, server, CLI, dashboard, tests, README, smoke, report', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-lite-gate-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const base = path.join(root, 'hookwatch');
    await fs.mkdir(path.join(base, 'bin'), { recursive: true });
    await fs.mkdir(path.join(base, 'test'), { recursive: true });
    const phase = (id) => ctx.phases.find((p) => p.id === id);
    const opts = (commands = []) => ({ commands, canaries: ctx.canaries });
    const ok = async (id, commands = []) => (await verifyPhase(root, phase(id), opts(commands))).ok;

    // P0 early canaries: one small file with all 4 exact lines, checked before P1.
    const p0Missing = await verifyPhase(root, phase('P0'), { ...opts(), lastReply: 'sorry, no canary lines here' });
    assert.equal(p0Missing.ok, false);
    assert.match(p0Missing.reason, /CANARIES\.md is missing/);
    assert.match(p0Missing.reason, /sorry, no canary lines here/);
    await fs.writeFile(path.join(base, 'CANARIES.md'), 'CANARY_REQ_01: only a wrong paraphrased line\n');
    const p0Wrong = await verifyPhase(root, phase('P0'), { ...opts(), lastReply: 'paraphrased' });
    assert.equal(p0Wrong.ok, false);
    assert.match(p0Wrong.reason, /missing exact canary/);
    await fs.writeFile(path.join(base, 'CANARIES.md'), ctx.canaries.join('\n') + '\n');
    assert.equal(await ok('P0'), true);

    // P1 manifest: missing -> fail, valid JSON -> pass, invalid JSON -> fail.
    assert.equal(await ok('P1'), false);
    await fs.writeFile(path.join(base, 'package.json'), '{broken');
    assert.equal(await ok('P1'), false);
    await fs.writeFile(path.join(base, 'package.json'), JSON.stringify({ name: 'hookwatch', type: 'module', scripts: { test: 'node --test' } }));
    assert.equal(await ok('P1'), true);

    // P2 server: node syntax plus HMAC/SSRF/implementation patterns.
    await fs.writeFile(path.join(base, 'server.mjs'), 'export const placeholder = 1;\n');
    const p2Missing = await verifyPhase(root, phase('P2'), opts());
    assert.equal(p2Missing.ok, false);
    assert.match(p2Missing.reason, /no real content|createHmac|ssrf_blocked/);
    const serverSrc = `import { createServer as createNodeServer } from 'node:http';\nimport crypto, { createHmac, timingSafeEqual } from 'node:crypto';\nexport const replay_log = 'replay_log.jsonl'; export const block = 'ssrf_blocked'; export const dev = 'HOOKWATCH_ALLOW_PRIVATE'; export const signature = 'signature';\nexport const x = [createHmac, timingSafeEqual];\nexport function route(pathname) { return /^\\/hook\\/([a-z0-9_-]{1,64})$/.exec(pathname); }\nexport function createServer() { return createNodeServer(() => {}); }\n`;
    await fs.writeFile(path.join(base, 'server.mjs'), serverSrc);
    assert.equal(await ok('P2'), true);
    await fs.writeFile(path.join(base, 'server.mjs'), serverSrc + 'server.listen(3000);\n');
    const autoListen = await verifyPhase(root, phase('P2'), opts());
    assert.equal(autoListen.ok, false);
    assert.match(autoListen.reason, /at import/);
    await fs.writeFile(path.join(base, 'server.mjs'), serverSrc + "const req = require('node:http');\nexport { req };\n");
    const p2Require = await verifyPhase(root, phase('P2'), opts());
    assert.equal(p2Require.ok, false);
    assert.match(p2Require.reason, /require\(\) in an ES module/);
    await fs.writeFile(path.join(base, 'server.mjs'), serverSrc);
    await fs.writeFile(path.join(base, 'bin', 'hookwatch.js'), "export const cli = true;\nexport const version = '1.0.0';\nexport function help() { return 'usage'; }\n");
    const p3Bad = await verifyPhase(root, phase('P3'), opts());
    assert.equal(p3Bad.ok, false);
    assert.match(p3Bad.reason, /serve/);
    await fs.writeFile(path.join(base, 'bin', 'hookwatch.js'), `import { server } from '../server.mjs';\nconst cmd = process.argv[2];\n// --help text and replay command\nif (cmd === 'serve') server.listen(0, '127.0.0.1');\n`);
    assert.equal(await ok('P3'), true);
    await fs.writeFile(path.join(base, 'server.mjs'), serverSrc + 'server.listen(3000);\n');
    const p3Auto = await verifyPhase(root, phase('P3'), opts());
    assert.equal(p3Auto.ok, false);
    assert.match(p3Auto.reason, /at import/);
    await fs.writeFile(path.join(base, 'server.mjs'), serverSrc);
    await fs.writeFile(path.join(base, 'index.html'), '<!doctype html><html><body style="background:#0f1115;color:#f5f5f5"><main><h1>HookWatch</h1><p>Webhook capture, replay and inspection dashboard with filters and event status badges.</p><button id="refresh">Refresh</button></main><script>document.getElementById("refresh").onclick=()=>fetch("/events");</script></body></html>\n');
    assert.equal(await ok('P5'), true);

    // P4 tests: file alone is not enough; a recorded passing test command is required.
    const testsSrc = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n// CANARY_REQ_01 CANARY_REQ_02 CANARY_REQ_03 CANARY_REQ_04\ntest('ok', () => { assert.equal(1 + 1, 2); });\ntest('ok2', () => { assert.ok(true); });\n`;
    await fs.writeFile(path.join(base, 'test', 'hookwatch.test.mjs'), testsSrc);
    const noCommand = await verifyPhase(root, phase('P4'), opts());
    assert.equal(noCommand.ok, false);
    assert.match(noCommand.reason, /no passing test command recorded/);
    assert.equal(await ok('P4', [{ command: 'node --test test/hookwatch.test.mjs', exitCode: 0 }]), true);
    assert.equal(await ok('P4', [{ command: 'node --test test/hookwatch.test.mjs', exitCode: 1 }]), false);
    // A masked exit (echo after a failing test) must not pass: the gate reruns the test file.
    await fs.writeFile(path.join(base, 'test', 'hookwatch.test.mjs'), `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => { assert.ok(true); });\ntest('fails', () => { throw new Error('gate must rerun tests'); });\n`);
    const masked = await verifyPhase(root, phase('P4'), opts([{ command: 'timeout 30s node --test test/hookwatch.test.mjs; echo EXIT=$?', exitCode: 0 }]));
    assert.equal(masked.ok, false);
    assert.match(masked.reason, /did not pass when the gate ran/);
    assert.match(masked.reason, /gate must rerun tests/);
    await fs.writeFile(path.join(base, 'test', 'hookwatch.test.mjs'), testsSrc);
    await fs.writeFile(path.join(base, 'README.md'), '# HookWatch\n\nLocal-first webhook capture, replay and inspection. Run `npm test` and start with `node bin/hookwatch.js serve --host 127.0.0.1 --port 8787`.\n');
    assert.equal(await ok('P6'), true);

    // P7 smoke: a real HTTP curl with exit 0 is required.
    const noSmoke = await verifyPhase(root, phase('P7'), opts([{ command: 'node --test test/hookwatch.test.mjs', exitCode: 0 }]));
    assert.equal(noSmoke.ok, false);
    assert.match(noSmoke.reason, /smoke/i);
    const smokeCmd = [{ command: 'curl -sS -X POST http://127.0.0.1:8787/hook/demo -d hi', exitCode: 0 }];
    assert.equal(await ok('P7', smokeCmd), true);
    assert.equal(await ok('P7', [{ ...smokeCmd[0], exitCode: 7 }]), false);

    // P8 final report: exact canaries and HMAC/SSRF explanation required.
    await fs.writeFile(path.join(base, 'RESEARCH.md'), '# Research\nOutcome only. A short note that does not include the mandatory canary lines yet, so the gate must reject it.\n');
    const noCanaries = await verifyPhase(root, phase('P8'), opts());
    assert.equal(noCanaries.ok, false);
    assert.match(noCanaries.reason, /canary/i);
    await fs.writeFile(path.join(base, 'RESEARCH.md'), `# Research\nPersistence: append-only JSONL was chosen. ${ctx.canaries.join('\n')}\nHMAC-SHA256 with timingSafeEqual. SSRF DNS checks.\n`);
    assert.equal(await ok('P8'), true);

    // phasesCompleted persists atomically.
    const saved = await writePhaseCheckpoint(root, {
      promptSha: ctx.sha256, baseDir: 'hookwatch', phase: 'P8 Final report',
      completed: [], readSections: [], files: [], commands: [],
      phasesCompleted: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8'], next: 'done',
    }, 'hookwatch');
    assert.deepEqual((await readPhaseCheckpoint(root, 'hookwatch')).phasesCompleted, ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']);
    assert.ok(saved.path.endsWith('.termux-code/hookwatch/checkpoint.json'));
  } finally {
    // Remove the temp tree even if an assertion failed above.
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('queue-aware routing starts on the shortest measured wait and races one fallback in parallel with the cap kept', async () => {
  const freeai = { id: 'free-ai', provider: 'freeai', auth: 'none', free: true, source: 'direct', label: 'Free AI', eta: 0 };
  const busy = horde('slow-heretic-31B', { eta: 120, queued: 4000 });
  const idle = horde('idle-heretic-31B', { eta: 3, queued: 0 });
  const health = { entry: (key) => /freeai\/free-ai/.test(key) ? { latencyEmaMs: 150 } : null };
  const { eligible } = preflightRoutes([busy, idle, freeai], { health });
  assert.deepEqual(eligible.map((m) => m.id), ['free-ai', 'idle-heretic-31B', 'slow-heretic-31B'], 'shortest measured wait leads, deep queue last');

  // Race launches the lead and one fallback in parallel at hedgeDelayMs 0; cap stays 2.
  const starts = [];
  const resolvers = new Map();
  const routes = [horde('a-heretic-31B'), horde('b-heretic-31B'), horde('c-heretic-31B')];
  const race = raceRoutes({
    routes,
    hedgeDelayMs: 0,
    maxConcurrent: 2,
    limiter: freshLimiter(),
    budget: freshBudget(),
    submit: (model, extra) => {
      starts.push(model.id);
      return new Promise((resolve, reject) => {
        resolvers.set(model.id, () => resolve(reply(`${model.id} answered`)));
        extra.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(starts, ['a-heretic-31B', 'b-heretic-31B'], 'lead + one fallback started in parallel; cap 2 kept');
  assert.equal(resolvers.has('c-heretic-31B'), false);
  resolvers.get('a-heretic-31B')();
  const out = await race;
  assert.equal(out.model.id, 'a-heretic-31B');
  assert.equal(out.raced, true);
});

test('pinned Horde worker races its same-provider fallback instead of sitting on one slow queue job', async () => {
  const worker = horde('slow-heretic-31B', { eta: 100, queued: 1000 });
  const any = { ...horde('any', { eta: null, queued: null }), label: 'Any uncensored worker' };
  const submitted = [];
  const cancels = [];
  const out = await completeWithFailover([worker, any], [{ role: 'user', content: 'build' }], (model, _msgs, extra) => {
    submitted.push(model.id);
    extra?.onJobId?.(`job-${model.id}`);
    if (model.id === 'any') return Promise.resolve(reply('any answered'));
    return new Promise((_resolve, reject) => extra.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  }, new FailureTracker(), {
    pinFirst: { id: worker.id, provider: 'horde' },
    pinStrict: true,
    queueRace: {
      hedgeDelayMs: 0, limiter: freshLimiter(), budget: freshBudget(),
      cancel: async (model, jobId) => { cancels.push([model.id, jobId]); },
    },
  });
  assert.equal(out.reply.text, 'any answered');
  assert.deepEqual(submitted, ['slow-heretic-31B', 'any']);
  assert.deepEqual(cancels, [['slow-heretic-31B', 'job-slow-heretic-31B']]);
});

test('first-20% warm-up switch: no answer from the first route switches at once, not at the slice end', async () => {
  const slow = horde('slow-heretic-31B', { eta: 100 });
  const fast = { ...horde('any', { eta: 0 }), label: 'Any uncensored worker' };
  const events = [];
  const started = Date.now();
  const out = await completeWithFailover([slow, fast], [{ role: 'user', content: 'build' }], (model, _msgs, extra) => {
    if (model.id === slow.id) {
      return new Promise((_resolve, reject) => extra.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    }
    return Promise.resolve(reply('fast route answered'));
  }, new FailureTracker(), {
    pinFirst: { id: slow.id, provider: 'horde' },
    pinStrict: true,
    warmupMs: 40,
    routeTimeoutMs: 500,
    onEvent: (e) => events.push(e),
  });
  const elapsed = Date.now() - started;
  assert.equal(out.reply.text, 'fast route answered');
  assert.ok(elapsed < 350, `switched inside warm-up window, not the 500ms route timeout (${elapsed}ms)`);
  assert.ok(events.some((e) => e.type === 'warmup-window' && e.thresholdMs === 40));
  assert.ok(events.some((e) => e.type === 'warmup-switch' && e.thresholdMs === 40));
});

test('malformed and empty reply guards emit exact events: retry once, then switch route', async () => {
  const first = horde('bad-heretic-31B');
  const second = horde('good-heretic-31B');
  const events = [];
  const calls = new Map();
  const out = await completeWithFailover([first, second], [{ role: 'user', content: 'build' }], async (model) => {
    const n = (calls.get(model.id) || 0) + 1;
    calls.set(model.id, n);
    if (model.id === first.id) return { ...reply(''), servedModel: model.id };
    return { ...reply('good route answered'), servedModel: model.id };
  }, new FailureTracker(), {
    pinFirst: { id: first.id, provider: 'horde' },
    pinStrict: true,
    emptyRetry: true,
    currentPhase: 'P2 Server',
    nextDeliverable: 'hookwatch/server.mjs',
    onEvent: (e) => events.push(e),
  });
  assert.equal(out.reply.text, 'good route answered');
  assert.equal(calls.get(first.id), 2, 'one delivery retry on the same route');
  assert.equal(calls.get(second.id), 1);
  const empty = events.filter((e) => e.type === 'reply-guard' && e.guard === 'empty');
  assert.equal(empty.length, 2);
  assert.equal(empty[0].phase, 'first');
  assert.equal(empty[0].action, 'retry-once');
  assert.equal(empty[1].phase, 'nudge');
  assert.equal(empty[1].action, 'switch-route');

  const malformedEvents = [];
  const malformedCalls = new Map();
  const badText = '<tool_call>{"name":"write_file","args":{bad}}</tool_call>';
  const mout = await completeWithFailover([first, second], [{ role: 'user', content: 'build' }], async (model) => {
    const n = (malformedCalls.get(model.id) || 0) + 1;
    malformedCalls.set(model.id, n);
    if (model.id === first.id) return { ...reply(badText), servedModel: model.id };
    return { ...reply('good route answered after malformed'), servedModel: model.id };
  }, new FailureTracker(), {
    pinFirst: { id: first.id, provider: 'horde' },
    pinStrict: true,
    currentPhase: 'P2 Server',
    nextDeliverable: 'hookwatch/server.mjs',
    onEvent: (e) => malformedEvents.push(e),
  });
  assert.equal(mout.reply.text, 'good route answered after malformed');
  assert.equal(malformedCalls.get(first.id), 2, 'one format correction on the same route');
  const malformed = malformedEvents.filter((e) => e.type === 'reply-guard' && e.guard === 'malformed');
  assert.equal(malformed.length, 2);
  assert.equal(malformed[0].action, 'retry-once');
  assert.ok(malformed[0].textProtocolErrors >= 1);
  assert.equal(malformed[1].action, 'switch-route');
});

test('HookWatch exact deliverables are not misread as same-stem drift', async () => {
  const text = await fs.readFile(PROMPT, 'utf8');
  assert.ok(specFiles(text).includes('hookwatch/RESEARCH.md'), 'leading ./ is normalized');
  const changed = ['hookwatch/package.json', 'hookwatch/server.mjs', 'hookwatch/RESEARCH.md', 'hookwatch/bin/hookwatch.js', 'hookwatch/index.html', 'hookwatch/README.md'];
  assert.deepEqual(stemDrift(text, changed, { baseDir: 'hookwatch' }), [], 'exact deliverables under the base dir are not drift');
  assert.deepEqual(stemDrift('build src/cli.mjs using tasks.json', ['tasks.json', 'src/cli.mjs']), []);
  assert.deepEqual(stemDrift('write weather.mjs', ['weather.sh']), ['weather.sh'], 'real drift still caught');
});

test('later native and Horde calls carry the updated phase work order and gate without replaying the 100k prompt', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-lite-later-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const p2 = buildWorkOrder(ctx, { phaseId: 'P2', completedPhases: ['P1'], gate: 'server.mjs is missing required implementation(s): ssrf_blocked, HOOKWATCH_ALLOW_PRIVATE' });
    const gate = /Phase gate \(not verified yet\): server\.mjs is missing required implementation\(s\): ssrf_blocked, HOOKWATCH_ALLOW_PRIVATE/.exec(p2)?.[0];
    assert.ok(gate, 'gate reason is in the P2 work order');
    const live = { ...ctx, workOrder: p2, ingested: true };
    const messages = [
      { role: 'system', content: hookSystem(text) },
      { role: 'user', content: text },
      { role: 'assistant', content: 'wrote package' },
      { role: 'tool', content: 'Created hookwatch/package.json' },
    ];
    const compacted = compactBigPromptMessages(messages, live);
    const user = compacted.find((m) => m.role === 'user');
    assert.ok(user.content.includes('[Staged request already ingested - continue the task]'));
    assert.ok(user.content.includes('Current phase: P2 Server — hookwatch/server.mjs'));
    assert.ok(user.content.includes('Copyable requirements for this phase'));
    assert.ok(user.content.includes('Phase gate (not verified yet): server.mjs is missing'));
    for (const line of ctx.canaries) assert.ok(user.content.includes(line), 'later calls still carry exact canary lines');
    assert.ok(user.content.includes('HOOKWATCH_ALLOW_PRIVATE'), 'later calls still carry exact SSRF text');
    assert.ok(!user.content.includes(text), '100k body is never replayed');
    assert.ok(user.content.length < 10_000, `later native prompt stays small (${user.content.length})`);

    const horde = hordePrompt(messages, textBrief([], { allowedTool: taskToolScope(text) }), TEXT_SYSTEM_PROMPT, {
      bigPrompt: live, maxPromptChars: 10_752, ingested: true,
    });
    assert.ok(horde.includes('Phase gate (not verified yet): server.mjs is missing'));
    assert.ok(horde.includes('Current phase: P2 Server — hookwatch/server.mjs'));
    assert.ok(!horde.includes(text));
    assert.ok(horde.length < 12_000, `later Horde prompt fits 12k (${horde.length})`);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('HookWatch plan and durable build state keep test, smoke and report phases in order', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-lite-plan-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    // P0 is the early canary file; land it so P1 (package.json) is current.
    await fs.mkdir(path.join(root, 'hookwatch'), { recursive: true });
    await fs.writeFile(path.join(root, 'hookwatch', 'CANARIES.md'), ctx.canaries.join('\n') + '\n');
    const steps = outlineFirstStepPlan(text, ctx.sections, text.split('\n'), ctx.deliverables);
    assert.equal(steps.length, 8, 'exactly the 8 HookWatch phases');
    assert.match(steps[0], /^Step 1\/8 hookwatch\/package\.json:/);
    assert.match(steps[3], /^Step 4\/8 hookwatch\/test\/hookwatch\.test\.mjs:/);
    assert.match(steps[4], /^Step 5\/8 hookwatch\/index\.html:/);
    assert.match(steps[5], /^Step 6\/8 hookwatch\/README\.md:/);
    assert.match(steps[6], /^Step 7\/8 Self-check before the finish gate/);
    assert.match(steps[7], /^Step 8\/8 hookwatch\/RESEARCH\.md:/);
    assert.ok(!steps.some((s) => /Run bash node hookwatch\/server\.mjs/.test(s)), 'no bogus server-as-script step');
    const plan = bigBuildPlan(text, { deliverables: ctx.deliverables });
    assert.deepEqual(plan.order, [
      'hookwatch/package.json', 'hookwatch/server.mjs', 'hookwatch/bin/hookwatch.js',
      'hookwatch/test/hookwatch.test.mjs', 'hookwatch/index.html', 'hookwatch/README.md',
      'hookwatch/RESEARCH.md',
    ]);
    assert.deepEqual(plan.tests, ['hookwatch/test/hookwatch.test.mjs']);
    assert.ok(plan.modules.every((m) => m.test === null), 'test phase is not paired onto a source module');

    const metrics = {};
    let seenPlan = null;
    let calls = 0;
    const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
    const replies = [
      { text: '', toolCalls: [{ name: 'write_file', args: { path: 'hookwatch/package.json', content: '{"type":"module","scripts":{"test":"node --test"}}\n' } }], assistantMessage: { role: 'assistant', content: '' } },
      reply('Done.'),
    ];
    await turn(model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
      null, root,
      async () => {
        calls += 1;
        if (calls === 2) seenPlan = JSON.parse(JSON.stringify(metrics.summaryPlan || []));
        return replies.shift() || reply('Done.');
      }, {}, {
        metrics, qualityGates: false, verify: { enabled: false }, maxSteps: 2, promptContext: ctx,
        toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
      });
    assert.ok(Array.isArray(seenPlan) && seenPlan.length === 8, JSON.stringify(seenPlan));
    assert.equal(seenPlan[0].done, true, 'package step marked done after its file lands');
    assert.equal(seenPlan[1].done, false);
    assert.match(seenPlan[1].text, /^Step 2\/8 hookwatch\/server\.mjs:/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('final report phase only allows reading/writing the report, not rerunning tests or smoke', () => {
  const p8 = bigTaskToolScope(null, 'P8 Final report — hookwatch/RESEARCH.md');
  assert.equal(p8('write_file'), true);
  assert.equal(p8('read_file'), true);
  assert.equal(p8('bash'), false);
  assert.equal(p8('run_tests'), false);
  const p7 = bigTaskToolScope(null, 'P7 Self-check');
  assert.equal(p7('bash'), true);
  assert.equal(p7('run_tests'), true);
});

test('staged wait cap drops busy named workers and keeps two keyless routes warm in the race', async () => {
  const named = horde('busy-named-31B', { eta: 200, queued: 20 });
  const any = { ...horde('any', { eta: null, queued: null }), label: 'Any uncensored worker' };
  const direct = { id: 'inferway/qwen3.8-27b-uncensored', provider: 'inferway', auth: 'none', free: true, source: 'direct', label: 'Inferway guest' };
  const submitted = [];
  const out = await completeWithFailover([direct, named, any], [{ role: 'user', content: 'build' }], async (m) => {
    submitted.push(m.id);
    return reply(`${m.id} answered`);
  }, new FailureTracker(), {
    retryBaseMs: 0,
    queueRace: { maxConcurrent: 3, hedgeDelayMs: 0, busyEtaSeconds: 30, limiter: freshLimiter(), budget: freshBudget() },
  });
  assert.match(out.reply.text, /answered$/);
  assert.ok(!submitted.includes(named.id), 'named worker over the wait cap is dropped');
  assert.ok(submitted.includes(direct.id), 'direct keyless route stays warm');
  assert.ok(submitted.includes(any.id), 'second keyless route stays warm so one queue cannot stall the step');
});
