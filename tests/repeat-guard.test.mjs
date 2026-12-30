/**
 * Repeating failing tool calls + read/write error shapes.
 * Live 2026-12-17 (J): "tool calls kept repeating error and read and
 * write errors as well", then Stopped. Reproduced before the fix: a
 * stubbed model repeating read_file on a missing file, read_file on
 * a directory, or write_file on a directory burned all 12 steps.
 * Run: node --test tests/repeat-guard.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RepeatGuard, callSignature, targetSignature, repeatHoldNote } from '../lib/repeat-guard.mjs';
import { isToolErrorResult } from '../lib/errors.mjs';
import { runTool } from '../lib/tools.mjs';
import { turn, isNoWorkToolResult } from '../bin/termux-code.mjs';

const read = (p, extra = {}) => ({ name: 'read_file', args: { path: p, ...extra } });

describe('RepeatGuard', () => {
  it('holds the third identical failing call, warns on the second', () => {
    const g = new RepeatGuard();
    assert.deepEqual(g.record(read('nope.txt'), 'read_file: File not found', { ok: false }), { count: 1, warn: false });
    assert.equal(g.shouldHold(read('nope.txt')), null);
    assert.deepEqual(g.record(read('nope.txt'), 'read_file: File not found', { ok: false }), { count: 2, warn: true });
    const held = g.shouldHold(read('nope.txt'));
    assert.equal(held.count, 2);
    assert.match(repeatHoldNote(read('nope.txt'), held), /^REPEAT_ERROR: read_file on nope\.txt already failed 2 times/);
  });

  it('varied args on the same target still count', () => {
    const g = new RepeatGuard();
    g.record(read('nope.txt'), 'err', { ok: false });
    g.record(read('nope.txt', { start_line: 9 }), 'err', { ok: false });
    assert.ok(g.shouldHold(read('nope.txt', { start_line: 20 })));
    assert.notEqual(callSignature(read('a.txt')), callSignature(read('a.txt', { start_line: 2 })));
    assert.equal(targetSignature(read('a.txt')), targetSignature(read('a.txt', { start_line: 2 })));
  });

  it('a landed write clears every record; a success clears its call', () => {
    const g = new RepeatGuard();
    g.record(read('nope.txt'), 'err', { ok: false });
    g.record(read('nope.txt'), 'err', { ok: false });
    g.noteWrite();
    assert.equal(g.shouldHold(read('nope.txt')), null);
    g.record(read('nope.txt'), 'err', { ok: false });
    g.record(read('nope.txt'), 'err', { ok: false });
    g.record(read('nope.txt'), 'contents', { ok: true });
    assert.equal(g.shouldHold(read('nope.txt')), null);
  });

  it('reading a path clears write failures on it (read-then-retry recovery)', () => {
    const g = new RepeatGuard();
    const write = { name: 'write_file', args: { path: 'app.mjs', content: 'x' } };
    g.record(write, 'Refusing to edit app.mjs: it has not been read', { ok: false });
    g.record(write, 'Refusing to edit app.mjs: it has not been read', { ok: false });
    assert.ok(g.shouldHold(write));
    g.record(read('app.mjs'), 'contents', { ok: true });
    assert.equal(g.shouldHold(write), null);
  });

  it('bash and recon polling are exempt', () => {
    const g = new RepeatGuard();
    for (let i = 0; i < 3; i++) g.record({ name: 'bash', args: { command: 'npm test' } }, 'exit 1', { ok: false });
    assert.equal(g.shouldHold({ name: 'bash', args: { command: 'npm test' } }), null);
    assert.equal(g.shouldHold({ name: 'recon_anything', args: { action: 'status' } }), null);
  });
});

describe('read/write error shapes are failures, not work', () => {
  it('isToolErrorResult and isNoWorkToolResult cover the repeating shapes', () => {
    for (const text of [
      'read_file: this is a directory: adir. Next: call list_dir',
      'read_file: binary file: bin.dat.',
      'write_file: That is a folder, not a file: adir. Nothing was written.',
      'content must be a string. You sent 42.',
      'old_string was not found. Read the file again and retry. Nothing was written.',
      'Refusing to edit app.mjs: it has not been read in this session.',
      'REPEAT_ERROR: read_file on nope.txt already failed 2 times',
    ]) {
      assert.equal(isToolErrorResult(text), true, text);
      assert.equal(isNoWorkToolResult(text), true, text);
    }
    assert.equal(isNoWorkToolResult('exit 1\n3 failed'), false, 'failing tests are debugging');
    assert.equal(isNoWorkToolResult('Syntax check failed:\napp.mjs:1'), false, 'a landed write with a syntax error is debugging');
    assert.equal(isToolErrorResult('Wrote 2 lines to app.mjs.'), false);
  });
});

describe('runTool read/write errors', () => {
  async function fixture() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-rw-'));
    await mkdir(path.join(root, 'adir'));
    await writeFile(path.join(root, 'afile.txt'), 'hello\n');
    await writeFile(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 0, 255]));
    return { root, ctx: { root, approve: async () => true } };
  }

  it('every shape returns one plain next-step line and never throws', async () => {
    const { root, ctx } = await fixture();
    try {
      const cases = [
        ['read_file', { path: 'adir' }, /this is a directory: adir\. Next: call list_dir/],
        ['read_file', { path: 'bin.dat' }, /binary file: bin\.dat/],
        ['read_file', { path: '../outside.txt' }, /Path is outside the workspace/],
        ['read_file', { path: 'missing.txt' }, /File not found \(ENOENT\): missing\.txt/],
        ['write_file', { path: 'adir', content: 'hi' }, /That is a folder, not a file: adir\. Nothing was written/],
        ['write_file', { path: 'afile.txt/sub.txt', content: 'hi' }, /Not a folder \(ENOTDIR\)/],
        ['write_file', { path: 'x.txt', content: 42 }, /content must be a string\. You sent 42/],
        ['edit_file', { path: 'adir', old_string: 'a', new_string: 'b' }, /That is a folder, not a file: adir/],
        ['edit_file', { path: 'afile.txt', old_string: 'zzz', new_string: 'y' }, /old_string was not found\..*Next: copy one exact line/s],
        ['list_dir', { path: 'missing-dir' }, /directory not found/],
      ];
      for (const [name, args, want] of cases) {
        const out = await runTool(name, args, ctx);
        assert.match(String(out), want, `${name} ${args.path}`);
        assert.doesNotMatch(String(out), /lstat|at async|node:internal/, `${name} leaks internals`);
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('nested write creates parent folders and readback verifies', async () => {
    const { root, ctx } = await fixture();
    try {
      const out = await runTool('write_file', { path: 'deep/nested/app.mjs', content: 'export const x = 1;\n' }, ctx);
      assert.match(String(out), /^Wrote 1 lines/); // trailing newline is not a second line
      assert.equal(await readFile(path.join(root, 'deep/nested/app.mjs'), 'utf8'), 'export const x = 1;\n');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('turn loop repeat breaker', () => {
  const model = { id: 'x', provider: 'horde', auth: 'none', free: true, source: 'direct', label: 'x uncensored' };
  const messages = () => [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Fix the code in app.mjs and run the tests.' },
  ];
  async function capture(fn) {
    const lines = [];
    const real = console.log;
    console.log = (...a) => lines.push(a.join(' '));
    try { return { out: await fn(), lines }; } finally { console.log = real; }
  }

  it('identical failing read stops at 3 model calls, not the budget', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-loop-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await capture(() => turn(model, messages(), null, root,
        async () => { calls++; return { text: '', toolCalls: [read('nope.txt')], assistantMessage: { role: 'assistant', content: '' } }; },
        {}, { maxSteps: 12, autoContinue: false, verify: { enabled: false }, metrics }));
      assert.equal(calls, 3, 'fail, fail with warning, held repeat stops');
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'repeated_tool_call');
      assert.ok(!lines.some((l) => l.includes('File not found') || l.includes('REPEAT_ERROR')), 'default screen stays narration-only');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('model that changes approach after the warning finishes the work', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-loop2-'));
    const metrics = {};
    const script = [
      read('deep/nested/app.mjs'),
      read('deep/nested/app.mjs', { start_line: 5 }),
      { name: 'write_file', args: { path: 'deep/nested/app.mjs', content: 'export const x = 1;\n' } },
      read('deep/nested/app.mjs'),
    ];
    let calls = 0;
    try {
      const { out } = await capture(() => turn(model, messages(), null, root,
        async () => {
          calls++;
          const c = script[calls - 1];
          return c
            ? { text: '', toolCalls: [structuredClone(c)], assistantMessage: { role: 'assistant', content: '' } }
            : { text: 'Done, created and read back.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done, created and read back.' } };
        },
        {}, { maxSteps: 12, autoContinue: false, verify: { enabled: false }, metrics }));
      assert.notEqual(metrics.stopReason, 'repeated_tool_call', 'recovery is not a repeat stop');
      assert.ok(calls <= 8, `bounded recovery, got ${calls} calls`);
      assert.equal(await readFile(path.join(root, 'deep/nested/app.mjs'), 'utf8'), 'export const x = 1;\n');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
