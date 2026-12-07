import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OUTPUT_FORMATS,
  normalizeOutputFormat,
  truncateOutput,
  estimateCostUsd,
  createStreamJson,
} from '../lib/headless.mjs';

test('normalizes only the three supported output formats', () => {
  assert.deepEqual(OUTPUT_FORMATS, ['text', 'json', 'stream-json']);
  assert.equal(normalizeOutputFormat(' JSON '), 'json');
  assert.equal(normalizeOutputFormat('stream-json'), 'stream-json');
  assert.equal(normalizeOutputFormat('yaml'), null);
  assert.equal(normalizeOutputFormat(null), null);
});

test('truncates tool results without losing the size marker', () => {
  const short = truncateOutput('abc', 10);
  assert.equal(short, 'abc');
  const long = truncateOutput('x'.repeat(20), 5);
  assert.match(long, /^xxxxx/);
  assert.match(long, /15 more chars/);
});

test('cost is zero for a free model and null when no price is known', () => {
  assert.equal(estimateCostUsd({ free: true }, { prompt: 1000, completion: 1000 }), 0);
  assert.equal(estimateCostUsd({}, { prompt: 1000, completion: 1000 }), null);
  assert.equal(
    estimateCostUsd({ price: { in: 1, out: 2 } }, { prompt: 1_000_000, completion: 500_000 }),
    2
  );
});

test('stream-json writes init, deltas, tools and a final result', () => {
  const lines = [];
  const stream = createStreamJson({ write: (line) => lines.push(JSON.parse(line)), now: () => 1000 });
  stream.init({ model: { id: 'm', provider: 'p' }, tools: ['read_file'], sessionId: 's' });
  const call = { name: 'read_file', args: { path: 'a.txt' } };
  stream.assistant('thinking');
  stream.toolUse(call);
  stream.toolResult({ call, name: 'read_file', ok: true, result: 'content' });
  stream.assistant('final');
  stream.result({ ok: true, answer: 'final', costUsd: 0, durationMs: 42, numTurns: 2, sessionId: 's' });

  assert.deepEqual(lines.map((e) => e.type), ['system', 'assistant', 'tool_use', 'tool_result', 'assistant', 'result']);
  assert.equal(lines[0].subtype, 'init');
  assert.equal(lines[0].model, 'm');
  assert.equal(lines[1].delta, true);
  assert.equal(lines[2].name, 'read_file');
  assert.equal(lines[2].input.path, 'a.txt');
  assert.equal(lines[3].ok, true);
  assert.equal(lines[3].result, 'content');
  assert.equal(lines[5].subtype, 'success');
  assert.equal(lines[5].result, 'final');
  assert.equal(lines[5].total_cost_usd, 0);
  assert.equal(lines[5].duration_ms, 42);
  assert.equal(lines[5].num_turns, 2);
});

test('result is last: no event is written after it', () => {
  const events = [];
  const stream = createStreamJson({ write: (line) => events.push(JSON.parse(line)) });
  stream.init({ model: 'm' });
  assert.equal(stream.assistant('before'), true);
  assert.equal(stream.result({ ok: false, error: 'stopped' }), true);
  assert.equal(stream.assistant('after'), false);
  assert.equal(stream.toolUse({ name: 'read_file' }), false);
  assert.equal(events.at(-1).type, 'result');
  assert.equal(events.at(-1).subtype, 'error');
  assert.equal(events.at(-1).is_error, true);
});
