import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PARALLEL_READ_TOOLS, parallelReadCalls, runReadsTogether, selectPrefetchCalls, selectMixedPrefetchCalls } from '../lib/parallel-tools.mjs';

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

  it('prefetch selection drops gated calls instead of running them ahead of their gate', () => {
    const ok1 = call('read_file', { path: 'a.txt' });
    const gated = call('read_file', { path: 'secrets/key.txt' });
    const ok2 = call('grep', { pattern: 'x' });
    const clear = (c) => !String(c.args.path ?? '').startsWith('secrets/');
    // The gated call stays sequential; the clear pair still prefetches.
    assert.deepEqual(selectPrefetchCalls([ok1, gated, ok2], clear), [ok1, ok2]);
    // One clear call is not worth prefetching: whole batch sequential.
    assert.deepEqual(selectPrefetchCalls([ok1, gated], clear), []);
    // A gate that throws clears nothing.
    assert.deepEqual(selectPrefetchCalls([ok1, ok2], () => { throw new Error('gate'); }), []);
    // Non-read batches never prefetch, whatever the gate says.
    assert.deepEqual(selectPrefetchCalls([ok1, call('write_file', { path: 'b' })], () => true), []);
    assert.deepEqual(selectPrefetchCalls([ok1, ok2], null), []);
  });

  it('prefetches only clear read calls from a mixed reply, leaving writes sequential', () => {
    const readA = call('read_file', { path: 'a.txt' });
    const write = call('write_file', { path: 'b.txt' });
    const readGated = call('read_file', { path: 'secrets/key.txt' });
    const readB = call('grep', { pattern: 'x' });
    const clear = (c) => !String(c.args.path ?? '').startsWith('secrets/');
    assert.deepEqual(selectMixedPrefetchCalls([readA, write, readGated, readB], clear), [readA, readB]);
    // One clear read still starts ahead of the sequential write.
    assert.deepEqual(selectMixedPrefetchCalls([readA, write, readGated], clear), [readA]);
    assert.deepEqual(selectMixedPrefetchCalls([write, readGated], clear), []);
    assert.deepEqual(selectMixedPrefetchCalls([readA, write], () => { throw new Error('gate'); }), []);
    assert.deepEqual(selectMixedPrefetchCalls([readA, write], null), []);
    // A check run after a write stays sequential: prefetching it would run
    // the tests before the file they cover exists.
    assert.deepEqual(selectMixedPrefetchCalls([write, call('run_tests', { command: 'node --test' })], clear), []);
    // Ordering of the prefetched result map follows the read subset.
    const order = [readA, write, readB];
    const selected = selectMixedPrefetchCalls(order, () => true);
    assert.deepEqual(selected, [readA, readB]);
  });
});

describe('parallel network reads are rate-limited inside the batch', () => {
  it('dedupes identical calls and serializes web_search/fetch_url', async () => {
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    const calls = [
      call('web_search', { query: 'same' }),
      call('web_search', { query: 'same' }),
      call('fetch_url', { url: 'https://example.com/a' }),
      call('fetch_url', { url: 'https://example.com/b' }),
    ];
    const results = await runReadsTogether(calls, async (c) => {
      runs++;
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      return c.name + ':' + (c.args.query || c.args.url);
    });
    assert.equal(runs, 3, 'identical search executed once');
    assert.equal(maxActive, 1, 'network reads never overlap');
    assert.equal(results.get(calls[0]), results.get(calls[1]));
  });
});
