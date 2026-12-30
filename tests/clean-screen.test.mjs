import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanScreenEnabled, isNoiseLine, cleanNote, didLine, snagLine, plainWaitLine, noAnswerProgressLine, plainRouteReason } from '../lib/clean-screen.mjs';
import { createNarration } from '../lib/narration.mjs';
import { compactWorkStatusLines } from '../lib/work-status.mjs';

describe('clean screen default', () => {
  it('on for compact progress, off when verbose or debug asked', () => {
    assert.equal(cleanScreenEnabled({ compactProgress: true }), true);
    assert.equal(cleanScreenEnabled({ compactProgress: true, verbose: true }), false);
    assert.equal(cleanScreenEnabled({ compactProgress: true, debugTools: true }), false);
    assert.equal(cleanScreenEnabled({}), false);
  });
  it('noise is provider/model/queue/tags/dumps, work words pass', () => {
    for (const line of [
      '[guard] Malformed tool call from horde/gemma-4-31B-heretic',
      'provider busy, waiting on horde/Qwen4-35B; 20s before retrying',
      '[waiting] Waiting for a model',
      '⏺ read_file(slug.mjs)', '⎿ exit 0', 'Goal: fix it', 'Changed: a.mjs',
    ]) assert.equal(isNoiseLine(line), true, line);
    for (const line of ['editing slug.mjs', 'test passed', 'test failed, fixing it.', 'Continuing on fixing it...', 'Done: tests passed']) {
      assert.equal(isNoiseLine(line), false, line);
    }
  });
  it('notes drop present-tense duplicates and plumbing', () => {
    assert.equal(cleanNote('Reading slug.mjs'), null);
    assert.equal(cleanNote('provider busy, waiting on horde/x'), null);
    assert.equal(cleanNote('test failed, fixing it.'), 'test failed, fixing it.');
  });
  it('did/snag lines are plain, one line, no raw error', () => {
    assert.equal(didLine({ name: 'write_file', args: { path: 'store.mjs' } }), 'writing store.mjs');
    assert.equal(didLine({ name: 'run_tests', args: {} }, { ok: true, result: 'exit 0\nok' }), 'test passed');
    assert.equal(didLine({ name: 'run_tests', args: {} }, { ok: false, result: 'exit 1\nAssertionError stack...' }),
      'test failed, fixing it (AssertionError stack...).');
    assert.equal(didLine({ name: 'todo_write', args: {} }), null);
    assert.match(snagLine({ name: 'edit_file' }), /^that edit did not save, trying another way\.$/);
  });
  it('plain route reasons and no-answer line name routes, reasons, step, file and next', () => {
    assert.equal(plainRouteReason('queue timeout'), 'timeout');
    assert.equal(plainRouteReason('empty reply'), 'no reply');
    assert.equal(plainRouteReason('horde-queue-too-long'), 'queue full');
    const line = noAnswerProgressLine({
      routes: [
        { route: 'horde/slow', kind: 'queue timeout' },
        { route: 'kilo/empty', kind: 'empty reply' },
      ],
      step: 'P4 Tests', file: 'test/hookwatch.test.mjs', next: 'trying the next route',
    });
    assert.match(line, /^No answer: tried /);
    assert.match(line, /horde\/slow \(timeout\)/);
    assert.match(line, /kilo\/empty \(no reply\)/);
    assert.match(line, /· step P4 Tests · file test\/hookwatch\.test\.mjs · next: trying the next route$/);
  });
  it('wait line names work, never a model', () => {
    assert.equal(plainWaitLine(''), 'Working on it...');
    assert.equal(plainWaitLine('asking a free model for this step'), 'Working on it...');
    assert.equal(plainWaitLine('Editing slug.mjs'), 'Working on editing slug.mjs...');
  });
  it('compact status is one plain line', () => {
    assert.deepEqual(compactWorkStatusLines({ state: 'waiting', activity: 'asking a free model' }), ['Working on it... (0s)']);
    assert.deepEqual(compactWorkStatusLines({ state: 'working', activity: 'Editing src/app.mjs' }), ['Working on editing src/app.mjs... (0s)']);
    assert.deepEqual(compactWorkStatusLines({ state: 'retrying', activity: 'x' }), ['Continuing... (0s) · switching route']);
    assert.deepEqual(compactWorkStatusLines({ state: 'stalled', activity: 'queued' }), ['Stalled... (0s)']);
  });
  it('narration clean mode drops plumbing, keeps Did, no [work] tag', () => {
    const out = [];
    const n = createNarration({ enabled: true, clean: true, stream: { isTTY: false, write: (t) => out.push(t) } });
    n.note('Reading slug.mjs');
    n.note('provider busy, waiting on horde/Qwen4-35B; 20s');
    n.note('test failed, fixing it.');
    n.note('Continuing on the tests...');
    assert.deepEqual(out, ['  test failed, fixing it.\n', '  Continuing on the tests...\n']);
  });
});
