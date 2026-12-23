import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hotUpdateTarget, hotUpdateLine, hotReexecArgs } from '../lib/hot-update.mjs';

describe('hot update (2026-12-18)', () => {
  it('detects a new build stamp, ignores same/unusable', () => {
    const stamp = JSON.stringify({ commit: 'abcdef1234567890', installedAt: '2026-12-18T00:00:00Z' });
    assert.equal(hotUpdateTarget('1111111', stamp), 'abcdef1234567890');
    assert.equal(hotUpdateTarget('abcdef1', stamp), null);
    assert.equal(hotUpdateTarget('1111111', 'not json'), null);
    assert.equal(hotUpdateTarget(null, stamp), null);
  });
  it('one-shot re-exec resumes with continue, REPL queues resume', () => {
    assert.deepEqual(hotReexecArgs(['-p', 'build the app']),
      { args: ['-p', 'continue'], queuedResume: null });
    assert.deepEqual(hotReexecArgs(['--prompt=build']),
      { args: ['--prompt=continue'], queuedResume: null });
    assert.deepEqual(hotReexecArgs([]),
      { args: [], queuedResume: 'continue' });
  });
  it('narration names the build', () => {
    assert.match(hotUpdateLine('abcdef1234'), /Updated to abcdef1, continuing/);
  });
});
