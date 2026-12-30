/**
 * Audit 460 (audit-455 rank5 + update smoke): big-task spec fidelity
 * and hot-update smoke depth.
 * 1. Negated archetype mentions won detection ("not a game engine,
 *    build an expense tracker" built the game); named extraction
 *    missed Dockerfile/Makefile/uppercase/source extensions;
 *    mismatch missed Go-the-language/SQLite3/SvelteKit/Next.js/
 *    CSharp aliases; feature requirements beyond the template
 *    (footnotes, multiplayer, charts, notifications...) answered
 *    Done for a different spec. Now negated mentions are excluded,
 *    aliases normalize, named deliverables expand, and bounded
 *    per-archetype unsupported features partial to the model path.
 *    Legit archetypes still Done at 100% named coverage.
 * 2. Hot-update smoke was --version only: a build that booted but
 *    broke tool parsing/dispatch switched in. Now the pre-switch
 *    smoke also runs an offline deterministic stub-provider turn
 *    (exact tool-call parse + read_file dispatch in a temp dir,
 *    local lane check), bounded, no network/Venice; failure rolls
 *    back like a version-smoke failure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  detectBigTaskArchetype, missingNamedFiles, coversNamed,
  bigTaskSpecMismatch, bigTaskUnsupportedFeatures, runBigTaskLane,
} from '../lib/big-task-lane.mjs';
import { runUpdateSmoke, UPDATE_SMOKE_FLAG, UPDATE_SMOKE_OK } from '../lib/update-smoke.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-audit460-'));
const BIN = fileURLToPath(new URL('../bin/termux-code.mjs', import.meta.url));

test('460 negated archetype mention does not win; affirmative does', () => {
  assert.equal(detectBigTaskArchetype('Build an expense tracker, not a game engine'), 'expense-tracker');
  assert.equal(detectBigTaskArchetype('Do not build a markdown parser; build a CLI expense tracker'), 'expense-tracker');
  assert.equal(detectBigTaskArchetype('Build a roguelike game engine, no expense tracker'), 'game-engine');
  assert.equal(detectBigTaskArchetype('Instead of a game engine, build a markdown parser'), 'markdown-parser');
  assert.equal(detectBigTaskArchetype('A game engine is not needed; build an expense tracker'), 'expense-tracker');
  assert.equal(detectBigTaskArchetype("Don't add library reservations and fines; build an expense tracker"), 'expense-tracker');
  assert.equal(detectBigTaskArchetype('Build an expense tracker without a markdown parser'), 'expense-tracker');
  // Negated-only asks fire nothing.
  assert.equal(detectBigTaskArchetype('Do not build a game engine'), null);
  assert.equal(detectBigTaskArchetype('Build something, not a markdown parser'), null);
  // Legit unchanged.
  assert.equal(detectBigTaskArchetype('Build a terminal roguelike game engine with tests'), 'game-engine');
  assert.equal(detectBigTaskArchetype('Add reservations and fines to this library app'), 'library-feature');
});

test('460 named deliverables: extensionless, uppercase, source exts', () => {
  const files = { 'src/cli.mjs': '', 'README.md': '' };
  assert.deepEqual(
    missingNamedFiles('Build it: src/cli.mjs, README.md, Dockerfile, Makefile, LICENSE', files),
    ['Dockerfile', 'Makefile', 'LICENSE']);
  assert.deepEqual(
    missingNamedFiles('Build it: SRC/CLI.MJS, Readme.MD, src/main.CPP, src/lib.H, app.cs, main.go, index.html', files),
    ['SRC/CLI.MJS', 'Readme.MD', 'src/main.CPP', 'src/lib.H', 'app.cs', 'main.go', 'index.html']
      .filter((f) => !['SRC/CLI.MJS', 'Readme.MD'].includes(f)),
    'case-insensitive coverage for generated names, exact list for the rest');
  assert.equal(coversNamed('Build it: src/cli.mjs, README.md', files), true);
  assert.equal(coversNamed('Build it: Dockerfile', { Dockerfile: '' }), true);
  // Prose words are not deliverables.
  assert.deepEqual(missingNamedFiles('Build a CLI expense tracker with tests and a license note', files), []);
});

test('460 mismatch aliases: Go language, SQLite3, SvelteKit, Next.js, CSharp', () => {
  assert.ok(bigTaskSpecMismatch('Build an expense tracker in Go').includes('Go'));
  assert.ok(bigTaskSpecMismatch('Build an expense tracker, Go language, with tests').includes('Go'));
  assert.ok(bigTaskSpecMismatch('Build a markdown parser with SQLite3 storage').includes('sqlite'));
  assert.ok(bigTaskSpecMismatch('Build an expense tracker with SvelteKit').includes('frontend framework'));
  assert.ok(bigTaskSpecMismatch('Build an expense tracker with Next.js').includes('frontend framework'));
  assert.ok(bigTaskSpecMismatch('Build an expense tracker in CSharp').includes('C++/C#/.NET'));
  assert.ok(bigTaskSpecMismatch('Build an expense tracker in C#').includes('C++/C#/.NET'));
  assert.ok(bigTaskSpecMismatch('Build an expense tracker with Nuxt and Remix').includes('frontend framework'));
  // Negated / incidental mentions stay clean.
  assert.deepEqual(bigTaskSpecMismatch('Build a CLI expense tracker, no GUI, without sqlite'), []);
  assert.deepEqual(bigTaskSpecMismatch('Build a CLI expense tracker that can go fast'), []);
  assert.deepEqual(bigTaskSpecMismatch('Build a markdown parser, not Next.js, plain Node'), []);
});

test('460 unsupported features partial per archetype; supported stay Done', async () => {
  assert.ok(bigTaskUnsupportedFeatures('markdown-parser', 'Build a markdown parser with footnotes').length);
  assert.ok(bigTaskUnsupportedFeatures('markdown-parser', 'Build a markdown parser with GFM task lists and math').length >= 2);
  assert.deepEqual(bigTaskUnsupportedFeatures('markdown-parser', 'Build a markdown parser with tables and strikethrough'), [],
    'tables/strikethrough are implemented');
  assert.ok(bigTaskUnsupportedFeatures('game-engine', 'Build a roguelike game engine with multiplayer and 3D graphics').length >= 2);
  assert.deepEqual(bigTaskUnsupportedFeatures('game-engine', 'Build a roguelike game engine, no multiplayer, ASCII only'), []);
  assert.ok(bigTaskUnsupportedFeatures('expense-tracker', 'Build an expense tracker with charts and bank sync').length >= 2);
  assert.ok(bigTaskUnsupportedFeatures('library-feature', 'Add reservations and fines with email notifications to the library').length);
  assert.deepEqual(bigTaskUnsupportedFeatures('expense-tracker', 'Build a CLI expense tracker with categories and monthly totals'), []);

  const root = tmp();
  try {
    const out = await runBigTaskLane(root,
      'Build a markdown parser with footnotes and task lists: src/lexer.mjs, src/parser.mjs, src/render.mjs, src/cli.mjs, README.md');
    assert.ok(out);
    assert.equal(out.partial, true);
    assert.ok(out.unsupported.length >= 2, JSON.stringify(out));
    assert.match(out.answer, /Not done yet:/);
    assert.doesNotMatch(out.answer, /^Done:/m);
    assert.equal(fs.existsSync(path.join(root, 'src', 'parser.mjs')), false, 'nothing written on feature partial');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }

  // Legit archetype, supported features, 100% named: still Done.
  const root2 = tmp();
  try {
    const out = await runBigTaskLane(root2,
      'Build a small CLI expense tracker with categories and monthly totals, no charts: src/storage.mjs, src/expenses.mjs, src/cli.mjs, test/expenses.test.mjs, README.md. Run the tests.');
    assert.ok(out);
    assert.notEqual(out.partial, true);
    assert.ok(out.passCount > 0);
    assert.match(out.answer, /Done:/);
    assert.match(out.answer, /Not done yet: nothing\./);
  } finally { fs.rmSync(root2, { recursive: true, force: true }); }
});

test('460 update smoke: offline stub turn, exact parse + temp read, bounded', async () => {
  const started = Date.now();
  const out = await runUpdateSmoke({ timeoutMs: 10_000 });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.tool, 'read_file');
  assert.ok(Date.now() - started < 10_000, 'bounded');
  // A stub that emits the wrong call fails the smoke, never passes.
  const bad = await runUpdateSmoke({
    timeoutMs: 10_000,
    stubProvider: async () => '<tool_call>{"name":"bash","args":{"command":"echo hi"}}</tool_call>',
  });
  assert.equal(bad.ok, false);
  const garbage = await runUpdateSmoke({ timeoutMs: 10_000, stubProvider: async () => 'no tools here' });
  assert.equal(garbage.ok, false);
});

test('460 bin smoke flag prints version identity + smoke ok, exit 0', () => {
  const env = { ...process.env, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9', TERMUX_CODE_NO_HOT_UPDATE: '1' };
  const out = spawnSync(process.execPath, [BIN, UPDATE_SMOKE_FLAG], { encoding: 'utf8', timeout: 30_000, env });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /termux-code/);
  assert.ok(out.stdout.includes(UPDATE_SMOKE_OK), out.stdout);
});
