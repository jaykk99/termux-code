/**
 * Read/write miss pile + edit_file INVALID_ARGS dead end.
 * Live 2026-12-17 (J): "a bunch of read file not found errors and
 * write errors", then "Big error INVALID_ARGS: edit_file: still
 * invalid after one correction" with a route-escalation line.
 * Run: node --test tests/read-write-misses.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runTool } from '../lib/tools.mjs';
import { isToolErrorResult } from '../lib/errors.mjs';
import { PathMissTracker, classifyPathMiss } from '../lib/repeat-guard.mjs';
import { validateToolArgs, repairWriteCall } from '../lib/tool-schema.mjs';
import { turn } from '../bin/termux-code.mjs';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-miss-'));
  await mkdir(path.join(root, 'lib'));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'lib/app.mjs'), 'export const x = 1;\n');
  await writeFile(path.join(root, 'src/util.mjs'), 'export const y = 2;\n');
  return { root, ctx: { root, approve: async () => true } };
}

describe('path repair: one unambiguous real file, never a guess between several', () => {
  it('repairs wrong folder and wrong extension reads, naming the real path', async () => {
    const { root, ctx } = await fixture();
    try {
      const wrongDir = await runTool('read_file', { path: 'src/app.mjs' }, ctx);
      assert.match(String(wrongDir), /\[Path repaired: asked src\/app\.mjs, read lib\/app\.mjs/);
      assert.match(String(wrongDir), /export const x = 1/);
      assert.equal(isToolErrorResult(wrongDir), false);
      const wrongExt = await runTool('read_file', { path: 'lib/app.js' }, ctx);
      assert.match(String(wrongExt), /read lib\/app\.mjs/);
      const batch = await runTool('read_files', { paths: ['src/app.mjs', 'missing.txt'] }, ctx);
      assert.match(String(batch), /--- lib\/app\.mjs \(asked src\/app\.mjs\) ---/);
      assert.equal(isToolErrorResult(batch), false, 'partial success stays success');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('ambiguous matches are named, not guessed; missing parent gets a real listing', async () => {
    const { root, ctx } = await fixture();
    try {
      await writeFile(path.join(root, 'src/app.mjs'), 'export const z = 3;\n');
      const ambiguous = await runTool('read_file', { path: 'app.mjs' }, ctx);
      assert.match(String(ambiguous), /Closest real paths: lib\/app\.mjs, src\/app\.mjs/);
      assert.equal(isToolErrorResult(ambiguous), true);
      const missing = await runTool('read_file', { path: 'nope/deep.txt' }, ctx);
      assert.match(String(missing), /The folder nope does not exist either; \. contains: lib\/, src\//);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('repair never crosses the excluded/deny guard or a symlink', async () => {
    const { root, ctx } = await fixture();
    try {
      const guarded = await runTool('read_file', { path: 'src/app.mjs' }, {
        ...ctx,
        guardPath: (p) => (p === 'lib/app.mjs' ? 'lib/app.mjs is excluded by .termux-code/config (excluded_paths).' : null),
      });
      assert.doesNotMatch(String(guarded), /export const x/);
      assert.equal(isToolErrorResult(guarded), true);
      await symlink(path.join(root, 'lib/app.mjs'), path.join(root, 'link.mjs'));
      const viaLink = await runTool('read_file', { path: 'src/link.mjs' }, ctx);
      assert.doesNotMatch(String(viaLink), /Path repaired/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('spelling variants of a real path read instead of erroring', async () => {
    const { root, ctx } = await fixture();
    const oldHome = process.env.HOME;
    try {
      assert.match(String(await runTool('read_file', { path: 'lib\\app.mjs' }, ctx)), /export const x/);
      assert.match(String(await runTool('read_file', { path: path.join(root, 'lib/app.mjs') }, ctx)), /export const x/);
      process.env.HOME = path.dirname(root);
      assert.match(String(await runTool('read_file', { path: `~/${path.basename(root)}/lib/app.mjs` }, ctx)), /export const x/);
    } finally {
      process.env.HOME = oldHome;
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('write error classes get one plain next step', () => {
  it('read-only, invalid name, storage, parent-is-a-file', async () => {
    const { root, ctx } = await fixture();
    try {
      await writeFile(path.join(root, 'ro.txt'), 'hi\n');
      await chmod(path.join(root, 'ro.txt'), 0o444);
      const ro = await runTool('write_file', { path: 'ro.txt', content: 'bye' }, ctx);
      assert.match(String(ro), /That file is read-only: ro\.txt\. Nothing was written\. Next:.*chmod u\+w ro\.txt/);
      assert.equal(await readFile(path.join(root, 'ro.txt'), 'utf8'), 'hi\n');
      await chmod(path.join(root, 'ro.txt'), 0o644);

      const nul = await runTool('write_file', { path: 'bad\0name.txt', content: 'x' }, ctx);
      assert.match(String(nul), /Invalid path: the path contains a NUL/);
      assert.doesNotMatch(String(nul), /node:internal|ERR_INVALID/);

      const storage = await runTool('write_file', { path: '/sdcard/Download/x.txt', content: 'x' }, ctx);
      assert.match(String(storage), /Shared storage outside the workspace cannot be reached/);

      const parentFile = await runTool('write_file', { path: 'lib/app.mjs/sub.txt', content: 'x' }, ctx);
      assert.match(String(parentFile), /lib\/app\.mjs is a file, not a folder/);
      assert.doesNotMatch(String(parentFile), /does not exist either/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('edit is never repaired onto another file; CRLF anchors land; anchor miss feeds context', async () => {
    const { root, ctx } = await fixture();
    try {
      const missing = await runTool('edit_file', { path: 'src/app.mjs', old_string: 'x = 1', new_string: 'x = 9' }, ctx);
      assert.match(String(missing), /Did you mean: lib\/app\.mjs\?/);
      assert.equal(await readFile(path.join(root, 'lib/app.mjs'), 'utf8'), 'export const x = 1;\n', 'not auto-edited');

      await writeFile(path.join(root, 'crlf.txt'), 'one\r\ntwo\r\nthree\r\n');
      const crlf = await runTool('edit_file', { path: 'crlf.txt', old_string: 'one\ntwo', new_string: 'one\nTWO' }, ctx);
      assert.match(String(crlf), /^Edited crlf\.txt/);
      assert.equal(await readFile(path.join(root, 'crlf.txt'), 'utf8'), 'one\r\nTWO\r\nthree\r\n');

      const anchor = await runTool('edit_file', { path: 'lib/app.mjs', old_string: 'export const x = 99;', new_string: 'export const x = 2;' }, ctx);
      assert.match(String(anchor), /Actual content around it: 1: export const x = 1;/);
      assert.match(String(anchor), /fall back to write_file with the full corrected content/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('error shapes that counted as success are failures now', async () => {
    const { root, ctx } = await fixture();
    try {
      const batch = await runTool('read_files', { paths: ['missing1.txt', 'missing2.txt'] }, ctx);
      assert.equal(isToolErrorResult(batch), true, 'read_files all-missing');
      const grep = await runTool('grep', { pattern: 'x', path: 'missing-dir' }, ctx);
      assert.equal(isToolErrorResult(grep), true, 'grep missing path');
      assert.equal(isToolErrorResult('src/app.mjs does not exist. Did you mean: lib/app.mjs? If the task needs'), true, 'frontier hinted miss');
      assert.equal(isToolErrorResult('exit 1\nfoo: File not found'), false, 'shell output is debugging');
      assert.equal(isToolErrorResult('    1\tconst s = "x does not exist.";'), false, 'file content is content');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('PathMissTracker', () => {
  it('coalesces the screen, escalates at 3, records each miss once', () => {
    const t = new PathMissTracker();
    const miss = (p) => t.record({ name: 'read_file', args: { path: p } },
      `read_file: File not found (ENOENT): ${p}. Next: list what is there.`, { ok: false });
    const first = miss('a.txt');
    assert.match(first.screenLine, /a\.txt isn't there; checking what exists/);
    assert.equal(miss('b.txt').screenLine, null, 'second miss in the streak stays quiet');
    const third = miss('c.txt');
    assert.equal(third.escalate, true);
    assert.match(third.note, /\[Path misses\] That is 3 read\/write misses in a row \(a\.txt, b\.txt, c\.txt\)/);
    miss('a.txt');
    const snap = t.snapshot();
    assert.equal(snap.count, 4);
    assert.equal(snap.misses.length, 3, 'each miss recorded once');
    assert.equal(snap.misses.find((m) => m.path === 'a.txt').count, 2);
    assert.ok(snap.misses[0].cause.includes('File not found'));
    assert.ok(snap.misses[0].next.includes('list what is there'));
    const recovered = t.record({ name: 'write_file', args: { path: 'a.txt' } }, 'Wrote 1 lines to a.txt.', { ok: true });
    assert.equal(recovered.streak, 0);
    assert.deepEqual(classifyPathMiss({ name: 'read_file', args: { path: 'x' } }, 'x is excluded by .termux-code/config (excluded_paths).'), []);
  });
});

describe('edit_file argument repair ladder', () => {
  it('shape variants validate without a correction round-trip', () => {
    for (const args of [
      { file: 'app.mjs', old: 'a', new: 'b' },
      { file_path: 'app.mjs', old_str: 'a', new_str: 'b' },
      { path: 'app.mjs', edits: [{ old_string: 'a', new_string: 'b' }] },
      { edit: { path: 'app.mjs', old_string: 'a', new_string: 'b' } },
      { path: ['app.mjs'], old_string: ['a', 'b'], new_string: { text: 'c' } },
    ]) {
      const got = validateToolArgs('edit_file', args);
      assert.equal(got.ok, true, JSON.stringify(args) + ' ' + got.errors.join(';'));
      assert.equal(got.value.path, 'app.mjs');
    }
    assert.equal(validateToolArgs('multi_edit', { path: 'app.mjs', old_string: 'a', new_string: 'b' }).ok, true);
    assert.deepEqual(
      repairWriteCall({ name: 'edit_file', args: { path: 'app.mjs', content: 'full text' } }),
      { name: 'write_file', args: { path: 'app.mjs', content: 'full text' } });
    assert.equal(repairWriteCall({ name: 'edit_file', args: { path: 'app.mjs', edits: [{}, {}] } }).name, 'multi_edit');
    // Wrong edit argument names are not silently converted to a full-file write.
    assert.equal(repairWriteCall({ name: 'edit_file', args: { path: 'greeting.txt', old_content: 'hi', new_content: 'bye' } }), null);
    const wrongNames = validateToolArgs('edit_file', { path: 'greeting.txt', old_content: 'hi', new_content: 'bye' });
    assert.equal(wrongNames.ok, false);
    assert.match(wrongNames.instruction, /old_string is required \(string\)/);
    assert.match(wrongNames.instruction, /new_string is required \(string\)/);
    const bad = validateToolArgs('edit_file', { path: 'app.mjs', new_string: 'b' });
    assert.equal(bad.ok, false);
    assert.match(bad.instruction, /old_string is required \(string\)/);
    assert.match(bad.instruction, /You sent: \{"path":"app\.mjs","new_string":"b"\}/);
    assert.match(bad.instruction, /Exact schema: \{ path: string \(required\), old_string: string \(required\), new_string: string \(required\)/);
  });
});

describe('turn loop: miss pile and malformed edits recover on a quiet screen', () => {
  const model = { id: 'x', provider: 'horde', auth: 'none', free: true, source: 'direct', label: 'x uncensored' };
  const messages = (text) => [
    { role: 'system', content: 'sys' },
    { role: 'user', content: text },
  ];
  async function capture(fn) {
    const lines = [];
    const real = console.log;
    console.log = (...a) => lines.push(a.join(' '));
    try { return { out: await fn(), lines }; } finally { console.log = real; }
  }
  const scripted = (script) => {
    let calls = 0;
    return async () => {
      calls++;
      const c = script[calls - 1];
      return c
        ? { text: '', toolCalls: [structuredClone(c)], assistantMessage: { role: 'assistant', content: '' } }
        : { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } };
    };
  };

  it('3 nonexistent reads then a nested write finishes verified, no raw error pile', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-miss-turn-'));
    const metrics = {};
    let escalations = 0;
    try {
      const { lines } = await capture(() => turn(model,
        messages('Create deep/nested/app.mjs exporting x = 1, then read it back.'), null, root,
        scripted([
          { name: 'read_file', args: { path: 'nope.txt' } },
          { name: 'read_file', args: { path: 'src/nope.mjs' } },
          { name: 'read_file', args: { path: 'deep/missing.mjs' } },
          { name: 'write_file', args: { path: 'deep/nested/app.mjs', content: 'export const x = 1;\n' } },
          { name: 'read_file', args: { path: 'deep/nested/app.mjs' } },
        ]),
        {}, { maxSteps: 12, autoContinue: false, verify: { enabled: false }, metrics, escalateRoute: () => { escalations++; return true; } }));
      const screen = lines.join('\n');
      assert.doesNotMatch(screen, /File not found|ENOENT|INVALID_ARGS|still invalid/);
      assert.equal(lines.filter((l) => l.includes("isn't there; checking what exists")).length, 1, 'one narration line for the streak');
      assert.equal(await readFile(path.join(root, 'deep/nested/app.mjs'), 'utf8'), 'export const x = 1;\n');
      assert.equal(metrics.pathMissCount, 3);
      assert.equal(metrics.pathMisses.length, 3, 'misses recorded once each');
      assert.deepEqual(metrics.pathMisses.map((m) => m.path), ['nope.txt', 'src/nope.mjs', 'deep/missing.mjs']);
      assert.ok(escalations >= 1, 'route escalated at 3 misses');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('malformed edit_file twice, different ways, still lands the edit verified', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-edit-turn-'));
    await writeFile(path.join(root, 'app.mjs'), 'const answer = 42;\n');
    const metrics = {};
    const transcript = messages('Change the answer in app.mjs to 43.');
    try {
      const { lines } = await capture(() => turn(model, transcript, null, root,
        scripted([
          { name: 'edit_file', args: { path: 'app.mjs', new_string: 'const answer = 43;' } },
          { name: 'edit_file', args: { file: 'app.mjs', old: 'const answer = 42;', new: 'const answer = 43;' } },
          { name: 'read_file', args: { path: 'app.mjs' } },
        ]),
        {}, { maxSteps: 12, autoContinue: false, verify: { enabled: false }, metrics }));
      const screen = lines.join('\n');
      const routeLines = screen.split('\n').filter((line) => /\[route\] step \d+:/.test(line));
      assert.equal(routeLines.length, 4, 'one route line per step');
      const quietScreen = screen.split('\n').filter((line) => !/\[route\] step \d+:/.test(line)).join('\n');
      assert.doesNotMatch(quietScreen, /INVALID_ARGS|still invalid/);
      assert.match(screen, /Fixing that edit/);
      assert.equal(await readFile(path.join(root, 'app.mjs'), 'utf8'), 'const answer = 43;\n');
      assert.equal(metrics.argRepairs.length, 1, 'recorded once for the report');
      assert.equal(metrics.argRepairs[0].recovered, true);
      assert.ok(transcript.some((m) => String(m.content).includes('old_string is required')
        && String(m.content).includes('Exact schema')), 'model got field error + exact schema');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('second malformed attempt carries actual content; third falls back to write_file', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-edit-turn2-'));
    await writeFile(path.join(root, 'app.mjs'), 'const answer = 42;\nconsole.log(answer);\n');
    const metrics = {};
    const transcript = messages('Change the answer in app.mjs to 43.');
    try {
      const { lines } = await capture(() => turn(model, transcript, null, root,
        scripted([
          { name: 'edit_file', args: { path: 'app.mjs', new_string: 'const answer = 43;' } },
          { name: 'edit_file', args: { path: 'app.mjs', old_string: 'const answer = 42;' } },
          { name: 'edit_file', args: { path: 'app.mjs', content: 'const answer = 43;\nconsole.log(answer);\n' } },
          { name: 'read_file', args: { path: 'app.mjs' } },
        ]),
        {}, { maxSteps: 12, autoContinue: false, verify: { enabled: false }, metrics, escalateRoute: () => true }));
      assert.doesNotMatch(lines.join('\n'), /INVALID_ARGS|still invalid/);
      assert.ok(transcript.some((m) => String(m.content).includes('Actual content of app.mjs')
        && String(m.content).includes('1: const answer = 42;')), 'attempt 2 fed actual content');
      assert.equal(await readFile(path.join(root, 'app.mjs'), 'utf8'), 'const answer = 43;\nconsole.log(answer);\n');
      assert.ok(metrics.argRepairs.every((r) => r.recovered));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
