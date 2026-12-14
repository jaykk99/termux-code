import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SMART_RULE, SMART_RULE_SHORT, bugFixNeed, bugFixNote, critiqueNudge,
  strategySwitchNote, relatedTestCandidates, relatedTestNote, escalatedRoute,
} from '../lib/smarter.mjs';
import { SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';

test('bugFixNeed detects bug fixes, skips trivial text fixes', () => {
  assert.equal(bugFixNeed('fix the crash when saving').needed, true);
  assert.equal(bugFixNeed('debug why the tests are failing').needed, true);
  assert.equal(bugFixNeed('there is a bug in the parser when input is empty').needed, true);
  assert.equal(bugFixNeed('fix the typo in the README').needed, false);
  assert.equal(bugFixNeed('rename the helper function').needed, false);
  assert.equal(bugFixNeed('build a budget tracker app').needed, false);
  assert.equal(bugFixNeed('').needed, false);
});

test('bugFixNote demands reproduce-first, null otherwise', () => {
  assert.match(bugFixNote('fix the crash on startup'), /Reproduce first/);
  assert.match(bugFixNote('fix the crash on startup'), /rerun that exact case/);
  assert.equal(bugFixNote('write a hello world script'), null);
});

test('critiqueNudge fires for multi-file and bug-fix, not trivial or build', () => {
  assert.match(critiqueNudge({ changed: ['a.mjs', 'b.mjs'] }), /\[Critique\]/);
  assert.match(critiqueNudge({ changed: ['a.mjs'], bugFix: true }), /exact failing case/);
  assert.equal(critiqueNudge({ changed: ['a.mjs'] }), '');
  assert.equal(critiqueNudge({ changed: ['a.mjs', 'tests/a.test.mjs'] }), '');
  assert.equal(critiqueNudge({ changed: ['a.mjs', 'b.mjs'], buildTask: true }), '');
  assert.equal(critiqueNudge({ changed: [] }), '');
});

test('strategySwitchNote gives the switch menu with the count', () => {
  const note = strategySwitchNote(3);
  assert.match(note, /failed identically 3 times/);
  assert.match(note, /Switch strategy/);
  assert.match(note, /research the error/);
  assert.match(note, /simplify/);
});

test('relatedTestCandidates follows naming conventions', () => {
  const c = relatedTestCandidates('lib/agent.mjs');
  assert.ok(c.includes('lib/agent.test.mjs'));
  assert.ok(c.includes('tests/agent.test.mjs'));
  assert.deepEqual(relatedTestCandidates('tests/agent.test.mjs'), []);
  assert.deepEqual(relatedTestCandidates('README.md'), []);
  assert.ok(relatedTestCandidates('app.py').includes('tests/test_app.py'));
});

test('relatedTestNote names unread covering tests only', () => {
  const exists = (p) => p.endsWith('tests/agent.test.mjs');
  assert.match(relatedTestNote('/root', 'lib/agent.mjs', { exists }), /tests\/agent\.test\.mjs/);
  assert.equal(relatedTestNote('/root', 'lib/agent.mjs', { exists, readPaths: ['tests/agent.test.mjs'] }), '');
  assert.equal(relatedTestNote('/root', 'lib/agent.mjs', { exists: () => false }), '');
});

test('escalatedRoute upgrades to heavy once', () => {
  assert.deepEqual(escalatedRoute({ routeClass: 'fast', reason: 'x' }),
    { routeClass: 'heavy', reason: 'escalated after repeated failure' });
  assert.equal(escalatedRoute({ routeClass: 'heavy' }), null);
  assert.equal(escalatedRoute(null), null);
});

test('smart rules are in both system prompts', () => {
  assert.ok(SYSTEM_PROMPT.includes(SMART_RULE));
  assert.ok(TEXT_SYSTEM_PROMPT.includes(SMART_RULE_SHORT));
  assert.match(SMART_RULE, /reproduce first/i);
  assert.match(SMART_RULE, /switch strategy/i);
  assert.match(SMART_RULE, /remember/);
});
