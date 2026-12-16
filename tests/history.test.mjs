import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanMessages, cleanToolCalls, repairToolPairing, trimForGateway } from '../lib/history.mjs';

test('cleanMessages drops null, undefined, and non-object entries', () => {
  const out = cleanMessages([
    { role: 'user', content: 'hi' },
    null,
    undefined,
    'junk',
    42,
    { role: 'assistant', content: 'hello' },
  ]);
  assert.deepEqual(out, [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello' },
  ]);
});

test('cleanMessages drops bad roles and bad content, keeps answered tool fields', () => {
  const out = cleanMessages([
    { role: 'bogus', content: 'x' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', content: 'ok', tool_call_id: 'c1', name: 'read' },
    { role: 'user', content: 123 },
  ]);
  assert.deepEqual(out, [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', content: 'ok', tool_call_id: 'c1', name: 'read' },
  ]);
});

const call = (id) => ({ id, type: 'function', function: { name: 'bash', arguments: '{}' } });

test('repairToolPairing prunes calls a mid-batch interruption left unanswered', () => {
  const out = repairToolPairing([
    { role: 'user', content: 'fix it' },
    { role: 'assistant', content: null, tool_calls: [call('c1'), call('c2')] },
    { role: 'tool', tool_call_id: 'c1', name: 'bash', content: 'ok' },
    { role: 'user', content: 'continue' },
  ]);
  assert.deepEqual(out[1].tool_calls.map((c) => c.id), ['c1']);
  assert.equal(out.length, 4);
});

test('repairToolPairing drops a dangling batch at end of history, keeps its text', () => {
  const bare = repairToolPairing([
    { role: 'user', content: 'fix it' },
    { role: 'assistant', content: null, tool_calls: [call('c1')] },
  ]);
  assert.deepEqual(bare, [{ role: 'user', content: 'fix it' }]);
  const withText = repairToolPairing([
    { role: 'assistant', content: 'running it', tool_calls: [call('c1')] },
    { role: 'user', content: 'continue' },
  ]);
  assert.deepEqual(withText[0], { role: 'assistant', content: 'running it' });
});

test('repairToolPairing drops orphan and duplicate tool results', () => {
  const out = repairToolPairing([
    { role: 'tool', tool_call_id: 'ghost', content: 'x' },
    { role: 'assistant', content: null, tool_calls: [call('c1')] },
    { role: 'tool', tool_call_id: 'c1', content: 'ok' },
    { role: 'tool', tool_call_id: 'c1', content: 'again' },
    { role: 'assistant', content: 'done' },
  ]);
  assert.deepEqual(out.map((m) => m.role), ['assistant', 'tool', 'assistant']);
  assert.equal(out[1].content, 'ok');
});

test('repairToolPairing handles Anthropic tool_use/tool_result blocks', () => {
  const out = repairToolPairing([
    { role: 'assistant', content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', id: 't1', name: 'bash', input: {} }, { type: 'tool_use', id: 't2', name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ghost', content: 'x' }] },
    { role: 'user', content: 'continue' },
  ]);
  assert.deepEqual(out[0].content.map((b) => b.type), ['text', 'tool_use']);
  assert.equal(out[0].content[1].id, 't1');
  assert.equal(out.length, 3);
});

test('repairToolPairing leaves a valid history untouched in shape', () => {
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: null, tool_calls: [call('c1'), call('c2')] },
    { role: 'tool', tool_call_id: 'c2', content: 'b' },
    { role: 'tool', tool_call_id: 'c1', content: 'a' },
    { role: 'assistant', content: 'done' },
  ];
  assert.deepEqual(repairToolPairing(msgs), msgs);
});

test('cleanMessages keeps a poisoned session usable', () => {
  const out = cleanMessages([
    { role: 'user', content: 'first' },
    null,
    { role: 'user', content: 'second' },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[1].content, 'second');
});

test('cleanMessages keeps well-formed tool_calls, drops malformed ones', () => {
  const out = cleanMessages([
    { role: 'assistant', content: null, tool_calls: [
      { id: 'c1', type: 'function', function: { name: 'list_dir', arguments: '{}' } },
      { id: '', function: { name: 'x', arguments: '{}' } },
      { id: 'c2', function: { name: 'x' } },
      'junk',
    ] },
    { role: 'tool', tool_call_id: 'c1', name: 'list_dir', content: 'a.txt' },
  ]);
  assert.deepEqual(out[0].tool_calls, [
    { id: 'c1', type: 'function', function: { name: 'list_dir', arguments: '{}' } },
  ]);
});

test('trimForGateway keeps the system prompt plus recent turns under the cap', () => {
  const msgs = [{ role: 'system', content: 'sys' }, ...Array.from({ length: 200 }, (_, i) => ({ role: 'user', content: `m${i}` }))];
  const out = trimForGateway(msgs);
  assert.equal(out[0].role, 'system');
  assert.ok(out.length <= 91);
  assert.equal(out.at(-1).content, 'm199');
  // no tool history was trimmed away, so nothing orphaned
  assert.ok(!out.some((m) => m.role === 'tool'));
});

test('trimForGateway never starts with an orphaned tool result', () => {
  const msgs = [{ role: 'system', content: 'sys' }, ...Array.from({ length: 199 }, (_, i) => ({ role: 'user', content: `u${i}` }))];
  msgs.push({ role: 'assistant', content: null, tool_calls: [{ id: 'c0', type: 'function', function: { name: 'bash', arguments: '{}' } }] });
  msgs.push({ role: 'tool', tool_call_id: 'c0', name: 'bash', content: 'out' });
  for (let i = 0; i < 199; i++) msgs.push({ role: 'user', content: `tail${i}` });
  // force the trim window to start exactly on the orphaned tool message
  const out = trimForGateway(msgs, { maxMessages: 200, maxChars: 1_000_000 });
  assert.notEqual(out[1].role, 'tool');
  assert.ok(out.every((m, i) => i === 0 || m.role !== 'tool' || out[i - 1].tool_calls?.some((c) => c.id === m.tool_call_id)));
});

test('trimForGateway always keeps the newest message, even over the char budget', () => {
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'old' },
    { role: 'user', content: 'x'.repeat(5000) },
  ];
  const out = trimForGateway(msgs, { maxChars: 100 });
  assert.equal(out.at(-1).content, 'x'.repeat(5000));
});

test('trimForGateway keeps tool_calls through the trim', () => {
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', name: 'bash', content: 'out' },
    { role: 'user', content: 'thanks' },
  ];
  const out = trimForGateway(msgs);
  const asst = out.find((m) => m.role === 'assistant');
  assert.equal(asst.tool_calls[0].id, 'c1');
});

test('cleanMessages returns [] for non-arrays', () => {
  assert.deepEqual(cleanMessages(null), []);
  assert.deepEqual(cleanMessages('nope'), []);
});

test('cleanToolCalls keeps well-formed calls and normalises their shape', () => {
  const out = cleanToolCalls([
    { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' }, extra: 'dropped' },
    { id: 'c2', type: 'function', function: { name: 'bash', arguments: '{}' } },
  ]);
  assert.deepEqual(out, [
    { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } },
    { id: 'c2', type: 'function', function: { name: 'bash', arguments: '{}' } },
  ]);
});

test('cleanToolCalls drops malformed calls instead of passing an orphan upstream', () => {
  const out = cleanToolCalls([
    null,
    'junk',
    { id: '', type: 'function', function: { name: 'read_file', arguments: '{}' } },
    { type: 'function', function: { name: 'read_file', arguments: '{}' } },
    { id: 'c3', type: 'function' },
    { id: 'c4', type: 'function', function: { name: '', arguments: '{}' } },
    { id: 'c5', type: 'function', function: { name: 'read_file', arguments: { path: 'a' } } },
    { id: 'c6', type: 'function', function: { name: 'read_file', arguments: '{}' } },
  ]);
  assert.deepEqual(out, [
    { id: 'c6', type: 'function', function: { name: 'read_file', arguments: '{}' } },
  ]);
});

test('cleanToolCalls returns undefined for non-arrays and when nothing survives', () => {
  assert.equal(cleanToolCalls(null), undefined);
  assert.equal(cleanToolCalls('nope'), undefined);
  assert.equal(cleanToolCalls([]), undefined);
  assert.equal(cleanToolCalls([{ id: 'x' }]), undefined);
});
