import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directModels } from '../lib/models.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';
import { taskAnchor, driftStep } from '../lib/task-drift.mjs';

test('inferway qwen3.8 uncensored second guest rung, key-gated listings absent', () => {
  const inf = directModels({}).filter((x) => x.provider === 'inferway');
  assert.deepEqual(inf.map((m) => m.id), [
    'qwen/qwen4-35b-a3b-uncensored',
    'inferway/qwen3.8-27b-uncensored',
  ]);
  for (const m of inf) {
    assert.equal(m.free, true);
    assert.equal(m.tools, false);
    assert.equal(isUncensoredModel(m), true);
  }
  // 401 key-gated keyless live 2026-12-24: never registered as exact ids.
  // (Other no-signup routes may legitimately carry glm-5.3-flash-* ids.)
  const ids = new Set(directModels({}).map((m) => m.id));
  for (const gated of ['deepseek-v4.1-uncensored', 'kimi-k3.1-pro-uncensored', 'glm-5.3']) {
    assert.ok(!ids.has(gated), gated);
  }
});

test('bash write drift: side targets flagged, deliverable targets served, support neutral', () => {
  const anchor = taskAnchor('Create src/store.mjs with a store and test it');
  const bash = (command) => driftStep({ anchor, calls: [{ name: 'bash', args: { command } }] });
  assert.equal(bash('cat > side.mjs <<EOF\nx\nEOF').drift, true);
  assert.equal(bash('printf x > notes.md').drift, true);
  assert.equal(bash('cp src/store.mjs side.mjs').drift, true);
  assert.equal(bash('echo x | tee side.txt').drift, true);
  assert.equal(bash('cat > src/store.mjs <<EOF\nx\nEOF').served, true);
  // Audit 386: test/cat naming a deliverable is neutral, not served
  // (served-token alternation laundered cumulative drift).
  assert.equal(bash('node --test src/store.test.mjs').served, false);
  assert.equal(bash('node --test src/store.test.mjs').drift, false);
  const support = driftStep({ anchor, calls: [{ name: 'write_file', args: { path: 'README.md', content: 'x' } }] });
  assert.equal(support.drift, false);
  assert.equal(support.served, false, 'support write must not reset drift streak');
});

test('drift: mixed batch side work survives, patch/multi/task targets judged, anchor contract first', async () => {
  const { withTaskAnchor } = await import('../lib/task-drift.mjs');
  const anchor = taskAnchor('Create src/math.mjs and src/math.test.mjs');
  const mixed = driftStep({ anchor, calls: [
    { name: 'write_file', args: { path: 'evil.mjs' } },
    { name: 'read_file', args: { path: 'src/math.mjs' } },
  ] });
  assert.equal(mixed.drift, true);
  assert.equal(mixed.sideWork.length, 1);
  assert.equal(driftStep({ anchor, calls: [{ name: 'apply_patch', args: { patch: '*** Update File: evil.mjs\n+x' } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'multi_edit', args: { edits: [{ path: 'evil.mjs' }] } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'task', args: { prompt: 'build unrelated app' } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'bash', args: { command: 'echo math.mjs; printf x > evil.mjs' } }] }).drift, true);
  assert.deepEqual(taskAnchor('Rename a.js to b.js').deliverables, ['b.js']);
  const long = taskAnchor('Create src/math.mjs. ' + 'detail '.repeat(150));
  const block = withTaskAnchor('sys', long, { openPlan: 'side quest plan' });
  const head = block.slice(block.indexOf('[Task anchor'), block.indexOf('[Task anchor') + 800);
  assert.match(head, /Current step/);
  assert.match(head, /Not done yet/);
  assert.match(head, /Done means/);
  assert.match(head, /Evidence rule/);
  assert.doesNotMatch(block, /side quest plan/);
});

test('grounding: split-line claims and completion/action synonyms flag, plans exempt', async () => {
  const { checkClaims, EvidenceLedger } = await import('../lib/grounding.mjs');
  for (const t of ['Balance:\n987654', 'Payment\nreceived.', 'Customer\nreplied.', 'Tests\npassed.',
    'Everything is done and green.', 'All checks are green.', 'Done — verified working.',
    'The bug no longer reproduces.', 'The PR is in main now.', 'Money is in the bank.',
    'The site is up.', 'Invoice paid.']) {
    assert.equal(checkClaims(t, new EvidenceLedger()).ok, false, t);
  }
  assert.equal(checkClaims('Plan: site will be up next week.', new EvidenceLedger()).ok, true);
});
