import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolCallDeltaStatus } from '../lib/agent.mjs';

test('partial tool arguments are waiting, not an error', () => {
  const partial = toolCallDeltaStatus({ name: 'read_file', rawArguments: '{"path":"src/a', complete: false });
  assert.equal(partial.status, 'waiting');
  assert.equal(partial.waiting, true);
  assert.match(partial.reason, /waiting for arguments/);
  assert.deepEqual(partial.errors, []);
});

test('valid complete arguments are ready', () => {
  const ready = toolCallDeltaStatus({ name: 'read_file', rawArguments: '{"path":"src/a.mjs"}', complete: false });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.ok, true);
  assert.deepEqual(ready.parsed, { path: 'src/a.mjs' });
});

test('schema-invalid but streaming arguments stay waiting', () => {
  const waiting = toolCallDeltaStatus({ name: 'read_file', rawArguments: '{}', complete: false });
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.ok, false);
  assert.match(waiting.reason, /required arguments/);
});

test('a completed malformed call becomes invalid', () => {
  const invalid = toolCallDeltaStatus({ name: 'read_file', rawArguments: '{"path":', complete: true });
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.waiting, false);
  assert.ok(invalid.errors.length > 0);
});

test('a completed schema mismatch is invalid, never executed', () => {
  const invalid = toolCallDeltaStatus({ name: 'read_file', rawArguments: '{}', complete: true });
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((e) => /required/.test(e)));
});
