import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageBigPrompt, buildFileFocusPrompt, buildWorkOrder, piecePlanFor } from '../lib/prompt-input.mjs';
import { verifyPhase, nextPhaseFor, isStubFile } from '../lib/phase-checkpoint.mjs';
import { bigPromptContinuationText, hordeQueueBudgetMs, pickHordeUncensoredModels, noteHordeRouteWait } from '../lib/agent.mjs';
import { clearHordeWorkerMemory, noteHordeWorkerNoAnswer, noteHordeWorkerCutDown } from '../lib/models.mjs';
import { truncatedWriteTarget } from '../lib/large-write.mjs';
import { PromptPathGuard } from '../lib/prompt-path-guard.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROMPT = path.join(ROOT, 'benchmarks', 'hookwatch-prompt-100k.txt');

test('per-file prompt asks for one deliverable with its exact requirements and keeps the rest of the spec out', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-one-file-prompt-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const p2 = ctx.phases.find((p) => p.id === 'P2');
    const focus = buildFileFocusPrompt(ctx, p2);
    const full = buildWorkOrder(ctx, { phaseId: 'P2', completedPhases: ['P1'] });
    assert.ok(focus.length < full.length, `focus ${focus.length} is shorter than old work order ${full.length}`);
    assert.ok(focus.includes('[WORK ORDER'));
    assert.ok(focus.includes('Current phase: P2 Server — hookwatch/server.mjs'));
    assert.ok(focus.includes('Current phase deliverables: hookwatch/server.mjs'));
    assert.ok(focus.includes('HMAC requirement (exact):'));
    assert.ok(focus.includes('SSRF requirement (exact):'));
    assert.ok(focus.includes('Write ONLY this file now'));
    assert.ok(focus.includes('append_file'));
      assert.ok(/createServer as createHttpServer/.test(focus), 'P2 names the aliased http import to avoid a duplicate createServer');
    assert.ok(!focus.includes('[NEEDED EXCERPTS]'), 'no excerpts from the rest of the spec');
    assert.ok(!focus.includes('Phase checklist'), 'no checklist of later phases');
    assert.ok(!focus.includes('All deliverables (exact):'), 'no full deliverable list');
    assert.ok(!focus.includes('Deliverable and success check'), 'no success-check tail');
    assert.ok(!focus.includes('hookwatch/test/hookwatch.test.mjs'), 'no later deliverable work');
    assert.ok(!focus.includes(ctx.path), 'staged prompt path is not advertised in the short prompt');
    assert.ok(!focus.includes(ctx.outlinePath), 'outline path is not advertised in the short prompt');
    assert.ok(focus.length < 6000, `one-file prompt stays short (${focus.length})`);
    // P4 must not send the model off to read server.mjs first: read_file only
    // returns 120 lines and the micro-compact drops it, so small routes loop.
    const p4 = ctx.phases.find((p) => p.id === 'P4');
    const focus4 = buildFileFocusPrompt(ctx, p4);
    assert.ok(focus4.includes('Write real node:test tests'));
    assert.ok(!/Read [^\n]*server\.mjs FIRST/i.test(focus4));
    assert.ok(/Do NOT read [^\n]*server\.mjs/i.test(focus4));
    assert.ok(focus4.includes('404 on POST /events/:id/replay'), 'P4 names the replay route 404 repair');
    const p3 = ctx.phases.find((p) => p.id === 'P3');
    const focus3 = buildFileFocusPrompt(ctx, p3);
    assert.ok(focus3.includes('No (stub) placeholders'));
    // A CLI with stub subcommands is not a real CLI phase.
    await fs.mkdir(path.join(root, 'hookwatch', 'bin'), { recursive: true });
    await fs.writeFile(path.join(root, 'hookwatch', 'bin', 'hookwatch.js'),
      `import { createServer } from '../server.mjs';\nconst serve = () => createServer().listen(0);\nserve();\n// serve list show replay export --help\nconsole.log('List events (stub)');\n`);
    const cliGate = await verifyPhase(root, p3, { commands: [], canaries: ctx.canaries });
    assert.equal(cliGate.ok, false);
    assert.match(cliGate.reason, /stub commands/);
    // The continuation note points at the current file only.
    const note = bigPromptContinuationText({
      path: ctx.path, sha256: ctx.sha256,
      deliverables: ctx.deliverables, focusDeliverable: 'hookwatch/server.mjs',
    });
    assert.ok(note.includes('Current required file: hookwatch/server.mjs'));
    assert.ok(!note.includes('hookwatch/test/hookwatch.test.mjs'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('phase gate rejects missing files, stubs and the literal /hook/:source endpoint', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-one-file-gate-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const base = path.join(root, 'hookwatch');
    await fs.mkdir(path.join(base, 'test'), { recursive: true });
    await fs.mkdir(path.join(base, 'bin'), { recursive: true });
    const phase = (id) => ctx.phases.find((p) => p.id === id);
    const opts = () => ({ commands: [], canaries: ctx.canaries });

    // Missing required file never passes and never advances the phase pointer.
    const missingP1 = await verifyPhase(root, phase('P1'), opts());
    assert.equal(missingP1.ok, false);
    assert.match(missingP1.reason, /missing/);
    assert.match(nextPhaseFor({
      deliverables: ctx.deliverables, phases: ctx.phases,
      completedPhases: [], canaries: ctx.canaries,
    }), /^P0 /);

    // A stub manifest is not a manifest.
    await fs.writeFile(path.join(base, 'package.json'), '{"name":"hookwatch"}');
    assert.equal((await verifyPhase(root, phase('P1'), opts())).ok, false);
    assert.equal(isStubFile('{}', 'hookwatch/package.json'), true);
    await fs.writeFile(path.join(base, 'package.json'), JSON.stringify({ name: 'hookwatch', type: 'module', scripts: { test: 'node --test' } }));
    assert.equal((await verifyPhase(root, phase('P1'), opts())).ok, true);

    // Server code with HMAC/SSRF markers but a literal wrong endpoint fails.
    const shared = `import { createHmac, timingSafeEqual } from 'node:crypto';\n` +
      `export const replay_log = 'replay_log.jsonl'; export const block = 'ssrf_blocked';\n` +
      `export const dev = 'HOOKWATCH_ALLOW_PRIVATE'; export const signature = 'signature';\n` +
      `export const hmac = [createHmac, timingSafeEqual];\n` +
      `export function createServer() { return { listen() {} }; }\n`;
    await fs.writeFile(path.join(base, 'server.mjs'), shared +
      `export function route(pathname) { return pathname === '/hook/:source'; }\n`);
    const literal = await verifyPhase(root, phase('P2'), opts());
    assert.equal(literal.ok, false);
    assert.match(literal.reason, /dynamic \/hook\/:source|literal \/hook\/:source/);
    await fs.writeFile(path.join(base, 'server.mjs'), shared +
      `export function route(pathname) { return /^\\/hook\\/([a-z0-9_-]{1,64})$/.exec(pathname); }\n`);
    assert.equal((await verifyPhase(root, phase('P2'), opts())).ok, true);

    // Bad builtin named import passes node --check but breaks import at runtime.
    await fs.writeFile(path.join(base, 'server.mjs'),
      `import { crypto } from 'node:crypto';\n` +
      `export const replay_log = 'replay_log.jsonl'; export const block = 'ssrf_blocked';\n` +
      `export const dev = 'HOOKWATCH_ALLOW_PRIVATE'; export const signature = 'signature';\n` +
      `export const hmac = crypto;\n` +
      `export function createServer() { return { listen() {} }; }\n` +
      `export function route(pathname) { return /^\\/hook\\/([a-z0-9_-]{1,64})$/.exec(pathname); }\n`);
    const badCrypto = await verifyPhase(root, phase('P2'), opts());
    assert.equal(badCrypto.ok, false);
    assert.match(badCrypto.reason, /default import crypto from 'node:crypto'/);

    // Placeholder-only server is a stub even if syntax-valid.
    await fs.writeFile(path.join(base, 'server.mjs'), '// TODO\nexport const x = 1;\n');
    assert.equal((await verifyPhase(root, phase('P2'), opts())).ok, false);

    // A single empty node:test case is a stub test file.
    await fs.writeFile(path.join(base, 'test', 'hookwatch.test.mjs'), `import { test } from 'node:test';\ntest('ok', () => {});\n`);
    assert.equal(isStubFile(await fs.readFile(path.join(base, 'test', 'hookwatch.test.mjs'), 'utf8'), 'hookwatch/test/hookwatch.test.mjs'), true);
    // Small output caps: planned pieces, one call per piece, appended in order
    // and verified at the end. A big cap leaves the normal one-file prompt.
    const p2 = ctx.phases.find((p) => p.id === 'P2');
    const small = { ...ctx, routeCap: 713, truncatedFor: 'hookwatch/server.mjs' };
    const smallFocus = buildFileFocusPrompt(small, p2);
    assert.match(smallFocus, /planned pieces, ONE call per piece/i);
    assert.match(smallFocus, /Planned pieces: .*imports.*storage.*HMAC.*SSRF.*routes/i);
    assert.match(smallFocus, /append_file/);
    assert.match(smallFocus, /verify the finished file/i);
    assert.match(smallFocus, /must not leave a broken file/i);
    assert.ok(piecePlanFor('hookwatch/bin/hookwatch.js').some((x) => /argument parser/i.test(x)));
    assert.ok(piecePlanFor('hookwatch/test/hookwatch.test.mjs').some((x) => /canary 01-04/i.test(x)));
    const big = { ...ctx, routeCap: 4096, truncatedFor: '' };
    assert.ok(!/Planned pieces:/.test(buildFileFocusPrompt(big, p2)), 'a large cap keeps the plain prompt');

    // A truncated write_file never overwrites an existing non-empty file; an
    // append returns the combined text for a syntax check before atomic replace.
    const kept = truncatedWriteTarget({ name: 'write_file', content: 'export const x =' }, 'export const ok = 1;\n');
    assert.equal(kept.ok, false);
    assert.equal(kept.next, 'export const ok = 1;\n');
    const appended = truncatedWriteTarget({ name: 'append_file', content: 'export const y = 2;\n' }, 'export const ok = 1;\n');
    assert.equal(appended.ok, true);
    assert.match(appended.next, /export const ok = 1;[\s\S]*export const y = 2;/);
    const fresh = truncatedWriteTarget({ name: 'write_file', content: 'export const a = 1;\n' }, '');
    assert.equal(fresh.ok, true);

    // Waiting: a callWaitMs cap bounds the Horde queue budget, and a worker
    // that did not answer or was cut down sorts behind a healthy worker.
    assert.equal(hordeQueueBudgetMs('deep', { firstTokenMs: 300_000, providerWaitMs: 900_000, callWaitMs: 60_000 }), 55_000);
    assert.equal(hordeQueueBudgetMs('deep', { firstTokenMs: 300_000, providerWaitMs: 900_000, callWaitMs: 20_000 }), 20_000);
    clearHordeWorkerMemory();
    const feed = [
      { name: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', count: 1, eta: 0, queued: 0, jobs: 1, performance: 10 },
      { name: 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', count: 1, eta: 0, queued: 0, jobs: 1, performance: 10 },
      { name: 'Qwen/Qwen4-35B-A3B', count: 1, eta: 0, queued: 0, jobs: 1, performance: 10 },
    ];
    noteHordeWorkerNoAnswer('GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', 'queue timeout');
    noteHordeWorkerCutDown('Qwen/Qwen4-35B-A3B', 512);
    const ordered = pickHordeUncensoredModels(feed, { pin: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3' });
    assert.equal(ordered[0], 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B');
    assert.ok(ordered.indexOf('GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3') > ordered.indexOf('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B'));
    clearHordeWorkerMemory();

    // Measured answer time from this run's log beats catalogue order.
    noteHordeRouteWait('Qwen/Qwen4-35B-A3B', 900);
    noteHordeRouteWait('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 4_000);
    const measured = pickHordeUncensoredModels(feed, { waitCapSeconds: 30 });
    assert.equal(measured[0], 'Qwen/Qwen4-35B-A3B');
    // A route with live eta over the wait cap is dropped; unknown eta stays.
    const capped = pickHordeUncensoredModels([
      { name: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', count: 1, eta: 45, queued: 10 },
      { name: 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', count: 1, eta: 20, queued: 5 },
      { name: 'Qwen/Qwen4-35B-A3B', count: 1, eta: null, queued: 5 },
    ], { waitCapSeconds: 30 });
    assert.ok(!capped.includes('GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3'), 'eta over cap is dropped');
    assert.ok(capped.includes('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B'));
    assert.ok(capped.includes('Qwen/Qwen4-35B-A3B'), 'unknown eta is not over the cap');
    clearHordeWorkerMemory();

    // Shell reads of the staged prompt are held while a phase is active.
    const guard = new PromptPathGuard();
    const held = guard.check({ name: 'bash', args: { command: `cat ${ctx.path}` } }, ctx);
    assert.ok(held && /PROMPT_READ_HELD/.test(held.note));
    assert.equal(guard.check({ name: 'bash', args: { command: 'node --test test/hookwatch.test.mjs' } }, ctx), null);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('P4 gate kills a leaked-handle test at the hard timeout and shows its last output', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-leak-gate-'));
  try {
    const dir = path.join(root, 'hookwatch', 'test');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'hookwatch.test.mjs'), `import { test } from 'node:test';
import assert from 'node:assert/strict';
test('LEAK_HANDLE_MARKER passes then leaks an interval', () => {
  process.stderr.write('LEAK_HANDLE_MARKER passed; interval still open' + String.fromCharCode(10));
  setInterval(() => {}, 1000);
  assert.ok(true);
});
test('second ok', () => { assert.ok(true); });
`);
    const started = Date.now();
    const verdict = await verifyPhase(root, {
      id: 'P4', title: 'Tests', deliverables: ['hookwatch/test/hookwatch.test.mjs'],
    }, {
      commands: [{ command: 'node --test test/hookwatch.test.mjs', exitCode: 0 }],
      canaries: [], testTimeoutMs: 900,
    });
    const elapsed = Date.now() - started;
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason, /hung: node --test did not exit within 900ms/);
    assert.match(verdict.reason, /stopped the test process after the timeout/);
    assert.match(verdict.reason, /last output:/);
    assert.match(verdict.reason, /LEAK_HANDLE_MARKER/);
    assert.ok(elapsed < 6000, `leak test was killed promptly (${elapsed}ms)`);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
