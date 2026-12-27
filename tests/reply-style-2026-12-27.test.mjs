import test from 'node:test';
import assert from 'node:assert/strict';
import { didLine, snagLine, createNarrationDeduper, plainReason } from '../lib/clean-screen.mjs';
import { formatFinalReply } from '../lib/reply-guard.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { plainCloseReason, crashNoticeLine } from '../lib/session-guard.mjs';

const BANNED = /escalation ladder|honest partial|checkpoint kept|phase blocked|gate on disk|stub\/placeholder|SIGTERM|\bsignal\b|\bgate\b/i;

test('progress lines read like a person, not an error wall', () => {
  assert.equal(didLine({ name: 'write_file', args: { path: 'server.mjs' } }), 'writing server.mjs');
  assert.equal(didLine({ name: 'run_tests', args: {} }, { ok: true, result: 'exit 0\nok' }), 'test passed');
  assert.equal(didLine({ name: 'run_tests', args: {} }, { ok: false, result: 'exit 1\nAssertionError: expected 1 got 2' }),
    'test failed, fixing it (AssertionError: expected 1 got 2).');
  assert.match(snagLine({ name: 'run_tests', args: { command: 'npm test' } }, { result: 'AssertionError x', attempt: 2, cap: 3 }),
    /^test failed, fixing it .*attempt 2\/3/);
  assert.equal(snagLine({ name: 'edit_file' }), 'that edit did not save, trying another way.');
  assert.equal(snagLine({ name: 'read_file' }), 'could not read that, trying another way.');
  assert.equal(snagLine({ name: 'unknown_tool' }), 'that step failed, trying another way.');
});

test('clean-screen, overflow and stop lines contain no banned jargon', () => {
  const d = createNarrationDeduper();
  const lines = [];
  for (let i = 0; i < 10; i += 1) lines.push(d.note(`snag|${i}`, `test failed, fixing it (${i}).`));
  lines.push(d.note('snag|extra', 'test failed, fixing it (extra).'));
  lines.push(snagLine({ name: 'edit_file' }), didLine({ name: 'write_file', args: { path: 'server.mjs' } }));
  lines.push(plainReason('phase blocked: 5 step(s) failed; honest partial, checkpoint kept; gate on disk failed: x is a stub/placeholder'));
  lines.push(plainReason('escalation ladder exhausted: honest partial, checkpoint kept; stopped by SIGTERM'));
  const record = { kind: 'SIGTERM', reason: plainCloseReason('SIGTERM'), at: '2026-12-27T12:00:00Z' };
  lines.push(crashNoticeLine(record), crashNoticeLine(record, { resuming: true }));
  for (const line of lines.filter(Boolean)) assert.doesNotMatch(String(line), BANNED, String(line));
});

test('every stop reason is plain, names the next action and avoids jargon', () => {
  const seen = [];
  const base = {
    stopReason: 'verification_failed', verification: 'failed',
    summaryFiles: [{ path: 'a.mjs', lines: 10 }],
    summaryChecks: [{ command: 'npm test', status: 'failed' }],
    remainingDeliverables: ['verify: npm test'],
    unverified: { check: 'npm test', reason: 'check failed', nextStep: 'fix it' },
    lastCheckFailure: { command: 'npm test', exit: 1, outputTail: 'AssertionError: expected 3 got 4' },
  };
  const blocked = autoContinueDecision({ ...base, phaseBlocked: { failed: [{ phase: 'build' }], nextAction: '' } }, { continuations: 1 });
  assert.equal(blocked.action, 'stop');
  assert.match(blocked.reason, /I saved the work; type \/resume/);
  seen.push(blocked.reason);
  const budget = autoContinueDecision({ ...base, stagedBudgetSpent: true }, { continuations: 1 });
  assert.equal(budget.action, 'stop');
  assert.match(budget.reason, /\/resume/);
  seen.push(budget.reason);
  let lastFingerprint = null; let lastSignature = null; let escalationLevel = 0;
  for (let slice = 0; slice < 10; slice += 1) {
    const dec = autoContinueDecision(base, { continuations: slice, lastSignature, lastFingerprint, escalationLevel });
    if (dec.action === 'stop') { seen.push(dec.reason); break; }
    lastFingerprint = dec.fingerprint; lastSignature = dec.signature; escalationLevel = dec.escalationLevel;
  }
  assert.ok(seen.length >= 2);
  for (const reason of seen) {
    assert.doesNotMatch(reason, BANNED, reason);
    assert.match(reason, /\/resume/, reason);
  }
});

test('a five-name list and a three-line haiku survive the final reply whole', () => {
  const list = 'Here are five names:\n- Ada\n- Ben\n- Cy\n- Di\n- Eli';
  const listOut = formatFinalReply(list, { task: false });
  const names = listOut.split('\n');
  assert.ok(names.length >= 5, listOut);
  for (const name of ['Ada', 'Ben', 'Cy', 'Di', 'Eli']) assert.ok(names.includes(name), `${name} missing: ${listOut}`);
  const haiku = 'Soft rain on the roof\nquiet river in the dark\nmorning light comes through';
  assert.equal(formatFinalReply(haiku, { task: false }), haiku);
  assert.deepEqual(formatFinalReply(haiku, { task: false }).split('\n').length, 3);
});

test('plain answers strip headings, bold and fences, and keep code only when asked', () => {
  const answer = '## Answer\n**Rain falls softly**\n```\nquiet on the roof\n```';
  const plain = formatFinalReply(answer, { task: false });
  assert.equal(plain, 'Rain falls softly\nquiet on the roof');
  assert.doesNotMatch(plain, /#|\*\*|```/);
  const code = 'Run this:\n```js\nconst x = 1;\n```';
  assert.doesNotMatch(formatFinalReply(code, { task: false }), /```/);
  assert.match(formatFinalReply(code, { task: false }), /const x = 1;/);
  assert.match(formatFinalReply(code, { task: false, codeRequested: true }), /```js\nconst x = 1;\n```/);
});

test('no bare Done or success claim without a passed check', () => {
  assert.equal(formatFinalReply('Done.', { task: true, verified: false, missing: ['run node --test'] }),
    'Still missing: run node --test');
  const reply = formatFinalReply('Done. All tests pass and it works.', {
    task: true, verified: false, missing: ['run node --test'],
  });
  assert.doesNotMatch(reply, /^Done|all tests pass|it works/i);
  assert.match(reply, /^Still missing: run node --test/);
  assert.match(formatFinalReply('Done.', { task: true, verified: true, missing: [] }), /Done/);
});
