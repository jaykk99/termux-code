import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorFingerprint, nextEscalationLevel } from '../lib/failure-packet.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { checkFailureKey, createNarrationDeduper } from '../lib/clean-screen.mjs';
import { directModels } from '../lib/models.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';

test('inferway guest wired keyless text-tools, refusing llama denied', () => {
  const m = directModels({}).find((x) => x.provider === 'inferway');
  assert.ok(m);
  assert.equal(m.id, 'qwen/qwen4-35b-a3b-uncensored');
  assert.equal(m.free, true);
  assert.equal(m.tools, false);
  assert.equal(isUncensoredModel(m), true);
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/Llama-3.2-3B-Instruct' }), false);
});

test('snag fingerprint canonical across stopReason/wording/tail shift, history escalates, budget stops', () => {
  const base = { lastCheckFailure: { command: 'npm test', outputTail: 'junk\nAssertionError: expected 1 to equal 2\nmore' } };
  const variant = { stopReason: 'local_check_failed', remaining: ['different wording'],
    lastCheckFailure: { command: 'cd . && node --test | tail', outputTail: 'other\nAssertionError: expected 9 to equal 7' } };
  assert.equal(errorFingerprint(base), errorFingerprint(variant));
  assert.equal(nextEscalationLevel({ level: 2, noProgress: true, providerWait: true }), 3);
  const metrics = { stopReason: 'verification_failed', verification: 'failed',
    summaryFiles: [{ path: 'a.js', lines: 10 }], summaryChecks: [{ command: 'npm test', status: 'failed' }],
    lastCheckFailure: base.lastCheckFailure, deliverables: ['a.js'] };
  const d = autoContinueDecision(metrics, { continuations: 6, failedSlices: 6, escalationLevel: 1,
    fingerprintHistory: [errorFingerprint(base)] });
  assert.equal(d.action, 'stop');
  assert.match(d.reason, /tried 6 times|several ways|I saved the work/);
});

test('visible snag dedupe: varying detail, one print', () => {
  const deduper = createNarrationDeduper();
  const line = 'Snag: that edit did not land. Continuing another way.';
  let prints = 0;
  for (let i = 0; i < 25; i++) {
    if (deduper.note(checkFailureKey('edit_file', `error variant ${i}`, line), line)) prints++;
  }
  assert.equal(prints, 1);
  assert.equal(checkFailureKey('npm test', 'AssertionError x'), checkFailureKey('cd . && node --test | tail -5', 'AssertionError x'));
});
