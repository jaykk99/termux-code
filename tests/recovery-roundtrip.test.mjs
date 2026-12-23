/**
 * P-B Part 2: recovery that is really tested.
 * - multi-file project stopped at a set point, resumed, finished, state checked
 * - /rewind returns file hashes to the checkpoint and reports outside effects
 * - a resumed run holds a write to a module already marked landed
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import {
  checkpointSnapshot, readTaskCheckpoint, writeTaskCheckpoint,
} from '../lib/task-checkpoint.mjs';
import {
  makeBuildState, readBuildState, reconcileBuildStateAfterRewind, writeBuildState,
} from '../lib/build-state.mjs';
import { createCheckpoint, rewindTo } from '../lib/rewind.mjs';
import { completionState } from '../lib/completion-state.mjs';

const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

const progress = () => ({
  coding: true, inspected: true, changed: true, tested: false, blocked: false,
  urls: [], visitedUrls: new Set(),
});

test('multi-file project: kill checkpoint resumes plan, landed modules, build state and partial state; finishes files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-recovery-roundtrip-'));
  try {
    const prompt = 'Finish the three-module utility project: src/a.mjs, src/b.mjs, src/c.mjs with a real check.';
    const plan = ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'];
    await mkdir(path.join(root, 'src'), { recursive: true });
    const aBefore = 'export const a = 1;\n';
    const bBefore = 'export const b = 2;\n';
    await writeFile(path.join(root, 'src/a.mjs'), aBefore);
    await writeFile(path.join(root, 'src/b.mjs'), bBefore);
    const build = makeBuildState({
      prompt, plan,
      landed: [{ path: 'src/a.mjs', lines: 1 }, { path: 'src/b.mjs', lines: 1 }],
      phase: 'planned',
    });
    await writeBuildState(root, build);
    const effects = [
      'started server/background process: node server.mjs',
      'sent request: https://example.com/api',
    ];
    await writeTaskCheckpoint(root, checkpointSnapshot(progress(), {
      prompt, stopReason: 'interrupted', sessionId: null, plan,
      modules: [{ path: 'src/a.mjs', lines: 1 }, { path: 'src/b.mjs', lines: 1 }],
      changedFiles: ['src/a.mjs', 'src/b.mjs'],
      verification: 'failed',
      unverified: { check: 'node --test', reason: 'the process was killed before the check passed', nextStep: 'resume and run the check' },
      completionState: 'partial',
      externalEffects: effects,
      buildState: build,
    }));

    // The checkpoint on disk states what recovery restores and what it cannot undo.
    const killed = await readTaskCheckpoint(root, null);
    assert.equal(killed.completionState, 'partial');
    assert.deepEqual(killed.buildState.plan, plan);
    assert.equal(killed.buildState.landed.length, 2);
    assert.deepEqual(killed.externalEffects, effects);

    let replies = 0;
    const written = [];
    const metrics = {};
    const { lines } = await captureLog(() => turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
      null, root,
      async () => {
        replies += 1;
        if (replies === 1) return call('write_file', { path: 'src/c.mjs', content: 'export const c = 3;\n' });
        return plain('All three modules are now in place.');
      },
      {},
      {
        metrics, maxSteps: 4, autoContinue: false, qualityGates: false, verify: { enabled: false },
        toolRunner: (name, args, ctx) => {
          if (['write_file', 'append_file', 'edit_file'].includes(name)) written.push(args.path);
          return runTool(name, args, { ...ctx, approve: async () => true });
        },
      },
    ));
    const screen = lines.join('\n');

    assert.match(screen, /Completion state at stop: partial/);
    assert.match(screen, /Checkpoint does not undo outside effects: started server\/background process: node server\.mjs; sent request: https:\/\/example\.com\/api/);
    assert.deepEqual(written, ['src/c.mjs'], `resume must not rewrite landed modules\n${screen}`);
    assert.equal(await readFile(path.join(root, 'src/a.mjs'), 'utf8'), aBefore);
    assert.equal(await readFile(path.join(root, 'src/b.mjs'), 'utf8'), bBefore);
    assert.equal(await readFile(path.join(root, 'src/c.mjs'), 'utf8'), 'export const c = 3;\n');
    assert.equal(completionState(metrics).state, 'partial', 'no check re-ran, so the final state cannot be verified');
    const finalBuild = await readBuildState(root);
    assert.deepEqual((finalBuild.landed || []).map((m) => m.path).sort(), plan);
    assert.notEqual(finalBuild.next, 'src/c.mjs');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rewind restores file hashes to the checkpoint, warns about outside effects, and reconciles landed state', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-recovery-rewind-'));
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recovery-rewind-home-'));
  try {
    await mkdir(path.join(root, 'src'), { recursive: true });
    const aPath = path.join(root, 'src/a.mjs');
    const bPath = path.join(root, 'src/b.mjs');
    await writeFile(aPath, 'export const a = "one";\n');
    await writeFile(bPath, 'export const b = "one";\n');
    const hashes = {
      a: sha(await readFile(aPath)),
      b: sha(await readFile(bPath)),
    };
    const c1 = await createCheckpoint({
      root, home, sessionId: 's1', tool: 'write_file', args: { path: 'src/a.mjs' },
      turn: 1, turnLabel: 'write a', externalEffects: ['started server/background process: node server.mjs'],
    });
    const c2 = await createCheckpoint({
      root, home, sessionId: 's1', tool: 'write_file', args: { path: 'src/b.mjs' }, turn: 1, turnLabel: 'write b',
    });
    assert.equal(c1.ok, true);
    assert.equal(c2.ok, true);
    assert.match(c1.manifest.outsideEffectsWarning, /does not undo outside effects: started server/);

    await writeBuildState(root, makeBuildState({
      prompt: 'two module task', plan: ['src/a.mjs', 'src/b.mjs'],
      landed: [{ path: 'src/a.mjs', lines: 1 }, { path: 'src/b.mjs', lines: 1 }], phase: 'generated',
    }));

    await writeFile(aPath, 'export const a = "changed";\n');
    await writeFile(bPath, 'export const b = "changed";\n');

    const restored = await rewindTo('s1', 1, { root, home });
    assert.equal(restored.ok, true);
    assert.equal(sha(await readFile(aPath)), hashes.a);
    assert.equal(sha(await readFile(bPath)), hashes.b);
    assert.match(restored.outsideEffectsWarning, /Checkpoint does not undo outside effects: started server\/background process: node server\.mjs/);

    // If a rewind leaves a landed file missing, durable state stops calling it landed.
    await rm(bPath);
    const reconciled = await reconcileBuildStateAfterRewind(root);
    assert.deepEqual((reconciled.landed || []).map((m) => m.path), ['src/a.mjs']);
    assert.equal(reconciled.next, 'src/b.mjs');
    assert.equal(reconciled.phase, 'planned');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('a resumed run does not rewrite a module already marked landed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-recovery-landed-'));
  try {
    const prompt = 'Finish the two-module utility project: src/a.mjs and src/b.mjs.';
    const plan = ['src/a.mjs', 'src/b.mjs'];
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'src/a.mjs'), 'export const a = "keep me";\n');
    const build = makeBuildState({
      prompt, plan, landed: [{ path: 'src/a.mjs', lines: 1 }], phase: 'planned',
    });
    await writeBuildState(root, build);
    await writeTaskCheckpoint(root, checkpointSnapshot(progress(), {
      prompt, stopReason: 'interrupted', sessionId: null, plan,
      modules: [{ path: 'src/a.mjs', lines: 1 }], changedFiles: ['src/a.mjs'],
      completionState: 'partial', buildState: build,
    }));

    let replies = 0;
    const writes = [];
    const metrics = {};
    const { lines } = await captureLog(() => turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
      null, root,
      async () => {
        replies += 1;
        if (replies === 1) return call('write_file', { path: 'src/a.mjs', content: 'export const a = "OVERWRITTEN";\n' });
        if (replies === 2) return call('write_file', { path: 'src/b.mjs', content: 'export const b = "new";\n' });
        return plain('The project is finished.');
      },
      {},
      {
        metrics, maxSteps: 6, autoContinue: false, qualityGates: false, verify: { enabled: false },
        toolRunner: (name, args, ctx) => {
          if (['write_file', 'edit_file', 'append_file'].includes(name)) writes.push(args.path);
          return runTool(name, args, { ...ctx, approve: async () => true });
        },
      },
    ));
    const screen = lines.join('\n');
    assert.match(screen, /Held src\/a\.mjs; already landed; write src\/b\.mjs next\./);
    assert.equal(await readFile(path.join(root, 'src/a.mjs'), 'utf8'), 'export const a = "keep me";\n');
    assert.equal(await readFile(path.join(root, 'src/b.mjs'), 'utf8'), 'export const b = "new";\n');
    assert.ok(!writes.includes('src/a.mjs'), 'model write to landed module must be held');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a landed module with a syntax error can be repaired while later modules are missing', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-recovery-repair-'));
  try {
    const prompt = 'Finish the three-module utility project: src/a.mjs, src/b.mjs and src/c.mjs.';
    const plan = ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'];
    await mkdir(path.join(root, 'src'), { recursive: true });
    const broken = 'function computeHmac(rawBody(raw) {\n  return raw;\n}\nexport { computeHmac };\n';
    await writeFile(path.join(root, 'src/a.mjs'), broken);
    await writeFile(path.join(root, 'src/b.mjs'), 'export const b = "keep me";\n');
    const build = makeBuildState({
      prompt, plan,
      landed: [{ path: 'src/a.mjs', lines: 4 }, { path: 'src/b.mjs', lines: 1 }],
      phase: 'planned',
    });
    await writeBuildState(root, build);

    let replies = 0;
    const writes = [];
    const metrics = {};
    const { lines } = await captureLog(() => turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
      null, root,
      async () => {
        replies += 1;
        if (replies === 1) return call('write_file', { path: 'src/a.mjs', content: 'export function computeHmac(rawBody) { return rawBody; }\n' });
        if (replies === 2) return call('write_file', { path: 'src/b.mjs', content: 'export const b = "OVERWRITTEN";\n' });
        if (replies === 3) return call('write_file', { path: 'src/c.mjs', content: 'export const c = "new";\n' });
        return plain('The project is finished.');
      },
      {},
      {
        metrics, maxSteps: 8, autoContinue: false, qualityGates: false, verify: { enabled: false },
        toolRunner: (name, args, ctx) => {
          if (['write_file', 'edit_file', 'append_file'].includes(name)) writes.push(args.path);
          return runTool(name, args, { ...ctx, approve: async () => true });
        },
      },
    ));
    const screen = lines.join('\n');
    assert.match(await readFile(path.join(root, 'src/a.mjs'), 'utf8'), /export function computeHmac\(rawBody\)/, 'syntax-broken landed file is repaired');
    assert.equal(await readFile(path.join(root, 'src/b.mjs'), 'utf8'), 'export const b = "keep me";\n', 'valid landed module is still protected');
    assert.match(screen, /Held src\/b\.mjs; already landed; write src\/c\.mjs next\./);
    assert.ok(writes.includes('src/a.mjs'), 'repair write to syntax-broken landed module is allowed');
    assert.ok(!writes.includes('src/b.mjs'), 'write to valid landed module is held');
    assert.equal(await readFile(path.join(root, 'src/c.mjs'), 'utf8'), 'export const c = "new";\n');
  } finally { await rm(root, { recursive: true, force: true }); }
});
