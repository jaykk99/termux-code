/**
 * D7 rewind v2: dry-run preview, exact hashes, later landed modules kept,
 * resume continues at the right next module, SIGTERM partial stays partial.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createCheckpoint, rewindTo, listCheckpoints, formatRewindList, formatRewindPreview,
} from '../lib/rewind.mjs';
import {
  makeBuildState, readBuildState, writeBuildState,
} from '../lib/build-state.mjs';
import {
  checkpointSnapshot, readTaskCheckpoint, writeTaskCheckpoint,
} from '../lib/task-checkpoint.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

async function sandbox() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-d7-root-'));
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-d7-home-'));
  return { root, home, done: async () => { await rm(root, { recursive: true, force: true }); await rm(home, { recursive: true, force: true }); } };
}

async function snapshotTree(root) {
  const out = {};
  const walk = async (dir) => {
    let entries = [];
    try { entries = await (await import('node:fs/promises')).readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (ent.isDirectory()) await walk(full);
      else if (ent.isFile()) out[rel] = sha(await readFile(full));
    }
  };
  await walk(root);
  return out;
}

const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
const progress = () => ({ coding: true, inspected: true, changed: true, tested: false, blocked: false, urls: [], visitedUrls: new Set() });

test('D7 dry run previews restore/delete/kept exactly and changes nothing on disk', async () => {
  const s = await sandbox();
  try {
    await mkdir(path.join(s.root, 'src'), { recursive: true });
    await writeFile(path.join(s.root, 'src/a.mjs'), 'export const a = 0;\n');
    const c1 = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 'd7', tool: 'write_file', args: { path: 'src/a.mjs' },
      turn: 1, turnLabel: 'land a', module: 'src/a.mjs', stepId: 'step-a', externalEffects: ['sent request: https://example.com/api'],
    });
    const cGone = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 'd7', tool: 'write_file', args: { path: 'gone.txt' },
      turn: 1, module: 'gone.txt', stepId: 'step-gone',
    });
    assert.equal(c1.ok, true); assert.equal(cGone.ok, true);
    await writeFile(path.join(s.root, 'src/a.mjs'), 'export const a = 1;\n');
    await writeFile(path.join(s.root, 'gone.txt'), 'created after target\n');
    // Later checkpoint touches b.txt, outside build state.
    const c2 = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 'd7', tool: 'write_file', args: { path: 'b.txt' },
      turn: 2, module: 'b.txt', stepId: 'step-b',
    });
    assert.equal(c2.ok, true);
    await writeFile(path.join(s.root, 'b.txt'), 'later work\n');
    await writeBuildState(s.root, makeBuildState({
      prompt: 'd7 dry run', plan: ['src/a.mjs'], landed: [{ path: 'src/a.mjs', lines: 1 }], phase: 'planned',
    }));
    const before = await snapshotTree(s.root);
    const preview = await rewindTo('d7', 1, { root: s.root, home: s.home, dryRun: true });
    assert.equal(preview.ok, true);
    assert.equal(preview.dryRun, true);
    assert.deepEqual(preview.restore, ['src/a.mjs']);
    assert.deepEqual(preview.delete, ['gone.txt']);
    assert.ok(preview.kept.some((k) => k.path === 'b.txt' && /outside build state/.test(k.reason)));
    assert.match(preview.outsideEffectsWarning, /does not undo outside effects/);
    assert.match(preview.outsideEffectsWarning, /sent request: https:\/\/example\.com\/api/);
    const text = formatRewindPreview(preview);
    assert.match(text, /rewind preview \(dry run\)/);
    assert.match(text, /restore src\/a\.mjs/);
    assert.match(text, /delete gone\.txt/);
    assert.match(text, /left b\.txt — outside build state, changed after target checkpoint/);
    assert.match(text, /outside effects: .*does not undo outside effects/);
    assert.match(text, /completion state after rewind: partial/);
    const after = await snapshotTree(s.root);
    assert.deepEqual(after, before, 'dry run must not change any file under the workspace');
    assert.equal(await readFile(path.join(s.root, 'src/a.mjs'), 'utf8'), 'export const a = 1;\n');
    assert.equal(await readFile(path.join(s.root, 'gone.txt'), 'utf8'), 'created after target\n');
    // Listing shows timestamp, files and module/step id.
    const listed = formatRewindList(await listCheckpoints('d7', { home: s.home, root: s.root }));
    assert.match(listed.join('\n'), /module src\/a\.mjs · step step-a · files: src\/a\.mjs/);
    assert.match(listed.join('\n'), /module b\.txt · step step-b/);
  } finally { await s.done(); }
});

test('D7 apply restores exact target hashes and leaves outside effects warning clear', async () => {
  const s = await sandbox();
  try {
    const file = path.join(s.root, 'answer.txt');
    await writeFile(file, 'TARGET-HASH-CONTENT\n');
    const targetHash = sha(await readFile(file));
    const cp = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 'd7', tool: 'edit_file', args: { path: 'answer.txt' },
      turn: 1, module: 'answer.txt', stepId: 'step-1', externalEffects: ['installed package: left-pad'],
    });
    await writeFile(file, 'CHANGED AFTER TARGET\n');
    assert.notEqual(sha(await readFile(file)), targetHash);
    const applied = await rewindTo('d7', cp.id, { root: s.root, home: s.home });
    assert.equal(applied.ok, true, applied.summary);
    assert.equal(sha(await readFile(file)), targetHash, 'rewind must restore the exact target hash');
    assert.deepEqual(applied.restored, ['answer.txt']);
    assert.match(applied.outsideEffectsWarning, /installed package: left-pad/);
    assert.equal(applied.completionState, 'partial');
  } finally { await s.done(); }
});

test('D7 landed module from a later checkpoint is reported and kept', async () => {
  const s = await sandbox();
  try {
    await mkdir(path.join(s.root, 'src'), { recursive: true });
    await writeFile(path.join(s.root, 'src/a.mjs'), 'A0\n');
    const target = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 'd7', tool: 'write_file', args: { path: 'src/a.mjs' },
      turn: 1, module: 'src/a.mjs', stepId: 'step-a',
    });
    await writeFile(path.join(s.root, 'src/a.mjs'), 'A1\n');
    const later = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 'd7', tool: 'write_file', args: { path: 'src/b.mjs' },
      turn: 2, module: 'src/b.mjs', stepId: 'step-b',
    });
    await writeFile(path.join(s.root, 'src/b.mjs'), 'B-LANDED\n');
    await writeBuildState(s.root, makeBuildState({
      prompt: 'two modules', plan: ['src/a.mjs', 'src/b.mjs'],
      landed: [{ path: 'src/a.mjs', lines: 1 }, { path: 'src/b.mjs', lines: 1 }],
      phase: 'generated',
    }));
    const result = await rewindTo('d7', target.id, { root: s.root, home: s.home });
    assert.equal(result.ok, true, result.summary);
    assert.equal(await readFile(path.join(s.root, 'src/a.mjs'), 'utf8'), 'A0\n');
    assert.equal(await readFile(path.join(s.root, 'src/b.mjs'), 'utf8'), 'B-LANDED\n');
    const kept = result.kept.find((k) => k.path === 'src/b.mjs');
    assert.ok(kept, 'landed module from a later checkpoint must be reported');
    assert.match(kept.reason, /landed module from a later checkpoint/);
    assert.ok(kept.checkpoints.includes(later.id));
    assert.deepEqual(result.deleted, []);
    const preview = formatRewindPreview({ ...result, dryRun: true });
    assert.match(preview, /left src\/b\.mjs — landed module from a later checkpoint/);
  } finally { await s.done(); }
});

test('D7 rewind reconciles build state and a resumed run continues at the right next module', async () => {
  const s = await sandbox();
  try {
    const prompt = 'Finish the three-module project: src/a.mjs, src/b.mjs, src/c.mjs.';
    const plan = ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'];
    await mkdir(path.join(s.root, 'src'), { recursive: true });
    await writeFile(path.join(s.root, 'src/a.mjs'), 'export const a = "landed-before-target";\n');
    // Target checkpoint is the pre-image before b lands (b does not exist yet).
    const target = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 'd7resume', tool: 'write_file', args: { path: 'src/b.mjs' },
      turn: 1, module: 'src/b.mjs', stepId: 'step-b',
    });
    await writeFile(path.join(s.root, 'src/b.mjs'), 'export const b = "will be rewound";\n');
    // Later checkpoint before c lands; c is a landed module from a later checkpoint.
    const later = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 'd7resume', tool: 'write_file', args: { path: 'src/c.mjs' },
      turn: 2, module: 'src/c.mjs', stepId: 'step-c',
    });
    await writeFile(path.join(s.root, 'src/c.mjs'), 'export const c = "kept-later-landed";\n');
    const fullBuild = makeBuildState({
      prompt, plan,
      landed: [{ path: 'src/a.mjs', lines: 1 }, { path: 'src/b.mjs', lines: 1 }, { path: 'src/c.mjs', lines: 1 }],
      phase: 'planned',
    });
    await writeBuildState(s.root, fullBuild);
    await writeTaskCheckpoint(s.root, checkpointSnapshot(progress(), {
      prompt, stopReason: 'interrupted', sessionId: null, plan,
      modules: fullBuild.landed, changedFiles: plan, completionState: 'partial', buildState: fullBuild,
    }));
    const result = await rewindTo('d7resume', target.id, { root: s.root, home: s.home });
    assert.equal(result.ok, true, result.summary);
    // Target b is undone; later landed c is kept; a was never touched at/after target.
    await assert.rejects(access(path.join(s.root, 'src/b.mjs')));
    assert.match(await readFile(path.join(s.root, 'src/c.mjs'), 'utf8'), /kept-later-landed/);
    assert.match(await readFile(path.join(s.root, 'src/a.mjs'), 'utf8'), /landed-before-target/);
    const build = await readBuildState(s.root);
    assert.deepEqual((build.landed || []).map((m) => m.path).sort(), ['src/a.mjs', 'src/c.mjs']);
    assert.equal(build.next, 'src/b.mjs');
    assert.equal(result.completionState, 'partial');
    const checkpoint = await readTaskCheckpoint(s.root, null);
    assert.equal(checkpoint.completionState, 'partial');
    assert.equal(checkpoint.buildState.next, 'src/b.mjs');
    assert.match(checkpoint.unverified.reason, /rewound to checkpoint/);

    // Resume: the model tries a landed module (held), then writes b; only b lands.
    let replies = 0;
    const writes = [];
    const metrics = {};
    const realLog = console.log;
    const lines = [];
    console.log = (...args) => lines.push(args.join(' '));
    try {
      await turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
        null, s.root,
        async () => {
          replies += 1;
          if (replies === 1) return call('write_file', { path: 'src/a.mjs', content: 'OVERWRITE' });
          if (replies === 2) return call('write_file', { path: 'src/b.mjs', content: 'export const b = "resumed";\n' });
          return plain('All modules are done.');
        },
        {},
        {
          metrics, maxSteps: 8, autoContinue: false, qualityGates: false, verify: { enabled: false },
          toolRunner: (name, args, ctx) => {
            if (['write_file', 'append_file', 'edit_file'].includes(name)) writes.push(args.path);
            return runTool(name, args, { ...ctx, approve: async () => true });
          },
        },
      );
    } finally { console.log = realLog; }
    const screen = lines.join('\n');
    assert.match(screen, /Next unfinished module(?: is|:) src\/b\.mjs/);
    assert.match(screen, /Held src\/a\.mjs; already landed; write src\/b\.mjs next\./);
    assert.ok(writes.includes('src/b.mjs'));
    assert.ok(!writes.includes('src/a.mjs'));
    assert.ok(!writes.includes('src/c.mjs'));
    assert.match(await readFile(path.join(s.root, 'src/a.mjs'), 'utf8'), /landed-before-target/);
    assert.match(await readFile(path.join(s.root, 'src/c.mjs'), 'utf8'), /kept-later-landed/);
    assert.match(await readFile(path.join(s.root, 'src/b.mjs'), 'utf8'), /resumed/);
    assert.ok(later.id);
  } finally { await s.done(); }
});

test('D7 rewind of a partial SIGTERM run yields partial, never verified', async () => {
  const s = await sandbox();
  try {
    const prompt = 'Continue this task after a SIGTERM stop.';
    await writeFile(path.join(s.root, 'work.txt'), 'before\n');
    const target = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 'd7sig', tool: 'write_file', args: { path: 'work.txt' },
      turn: 1, module: 'work.txt', stepId: 'step-work',
    });
    await writeFile(path.join(s.root, 'work.txt'), 'partial edit before SIGTERM\n');
    const build = makeBuildState({
      prompt, plan: ['work.txt'], landed: [{ path: 'work.txt', lines: 1 }], phase: 'planned',
    });
    await writeBuildState(s.root, build);
    await writeTaskCheckpoint(s.root, checkpointSnapshot(progress(), {
      prompt, stopReason: 'cancelled', sessionId: 'd7sig', plan: ['work.txt'],
      modules: [{ path: 'work.txt', lines: 1 }], changedFiles: ['work.txt'],
      completionState: 'partial', buildState: build, externalEffects: ['sent request: https://example.com/publish'],
    }));
    const result = await rewindTo('d7sig', target.id, { root: s.root, home: s.home });
    assert.equal(result.ok, true, result.summary);
    assert.equal(result.completionState, 'partial');
    assert.notEqual(result.completionState, 'verified');
    const record = await readTaskCheckpoint(s.root, 'd7sig');
    assert.equal(record.completionState, 'partial');
    assert.equal(record.stopReason, 'rewound');
    assert.match(record.unverified.reason, /rewound/);
    assert.match(result.outsideEffectsWarning, /sent request: https:\/\/example\.com\/publish/);
    assert.equal(await readFile(path.join(s.root, 'work.txt'), 'utf8'), 'before\n');
  } finally { await s.done(); }
});
