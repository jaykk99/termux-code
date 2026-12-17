import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decideApproval,
  getToolRule,
  setToolRule,
  clearToolRule,
  parseToolList,
  knownToolNames,
} from '../lib/permissions.mjs';

test('decideApproval: auto-approve is the only mode; only explicit deny stops a tool', () => {
  for (const mode of ['allow', 'deny', 'ask', 'plan', 'default', undefined]) {
    assert.equal(decideApproval({ mode, rule: undefined }), true, String(mode));
    assert.equal(decideApproval({ mode, rule: 'allow' }), true, String(mode));
    assert.equal(decideApproval({ mode, rule: 'ask' }), true, String(mode));
    assert.equal(decideApproval({ mode, rule: 'deny' }), false, String(mode));
  }
});

test('getToolRule returns only stored valid rules', () => {
  assert.equal(getToolRule({ bash: 'deny' }, 'bash'), 'deny');
  assert.equal(getToolRule({ bash: 'deny' }, 'write_file'), undefined);
  assert.equal(getToolRule(null, 'bash'), undefined);
  assert.equal(getToolRule({ bash: 'bogus' }, 'bash'), undefined);
});

test('setToolRule validates the tool and the rule, and does not mutate', () => {
  const before = { bash: 'ask' };
  const next = setToolRule(before, 'write_file', 'deny');
  assert.deepEqual(next, { bash: 'ask', write_file: 'deny' });
  assert.deepEqual(before, { bash: 'ask' });
  assert.throws(() => setToolRule({}, 'not_a_tool', 'deny'), /unknown tool/);
  assert.throws(() => setToolRule({}, 'bash', 'maybe'), /allow, ask or deny/);
});

test('clearToolRule drops one tool and keeps the rest', () => {
  assert.deepEqual(clearToolRule({ bash: 'deny', run_tests: 'allow' }, 'bash'), { run_tests: 'allow' });
  assert.deepEqual(clearToolRule({ bash: 'deny' }, 'write_file'), { bash: 'deny' });
});

test('parseToolList splits, trims, dedupes, and rejects unknown tools', () => {
  assert.deepEqual(parseToolList('bash, run_tests ,bash'), ['bash', 'run_tests']);
  assert.throws(() => parseToolList(''), /at least one tool/);
  assert.throws(() => parseToolList('bash, nope'), /unknown tool "nope"/);
});

test('knownToolNames covers the gated tools', () => {
  for (const name of ['write_file', 'edit_file', 'apply_patch', 'bash', 'run_tests']) {
    assert.ok(knownToolNames().includes(name), `${name} should be a known tool`);
  }
});
