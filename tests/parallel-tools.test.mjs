import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PARALLEL_READ_TOOLS, parallelReadCalls, runReadsTogether } from '../lib/parallel-tools.mjs';

const call = (name, args = {}) => ({ name, args });
const reply = (text) => new Promise((r) => setTimeout(() => r(text), 60));

describe('parallel read-only tools', () => {
  it('accepts a batch made only of read-only tools', () => {
    assert.equal(parallelReadCalls([call('read_file', { path: 'a' }), call('grep', { pattern: 'x' })]), true);
    assert.equal(parallelReadCalls([call('read_file', { path: 'a' }), call('write_file', { path: 'b' })]), false);
    assert.equal(parallelReadCalls([call('bash', { command: 'ls' }), call('read_file', { path: 'a' })]), false);
    assert.equal(parallelReadCalls([call('read_file', { path: 'a' })]), false);
    for (const name of ['read_file', 'grep', 'list_dir', 'glob', 'read_files']) assert.ok(PARALLEL_READ_TOOLS.has(name), name);
  });

  it('runs the calls together and returns results in the model order', async () => {
    const calls = [call('read_file', { path: 'a' }), call('read_file', { path: 'b' }), call('read_file', { path: 'c' })];
    const started = Date.now();
    const results = await runReadsTogether(calls, (c) => reply(`contents of ${c.args.path}`));
    const elapsed = Date.now() - started;
    assert.deepEqual(calls.map((c) => results.get(c)), ['contents of a', 'contents of b', 'contents of c']);
    assert.ok(elapsed < 150, `three 60ms reads took ${elapsed}ms; they did not run together`);
  });

  it('keeps a failure scoped to its own call', async () => {
    const calls = [call('read_file', { path: 'ok' }), call('read_file', { path: 'missing' })];
    const results = await runReadsTogether(calls, async (c) => {
      if (c.args.path === 'missing') throw new Error('ENOENT');
      return 'fine';
    });
    assert.equal(results.get(calls[0]), 'fine');
    // One failed read keeps its own result and explains itself in plain words.
    assert.match(results.get(calls[1]), /^Error: File not found \(ENOENT\): missing/);
    assert.match(results.get(calls[1]), /Next: /);
  });
});
