/**
 * Round 24 job 2: /split together scoping.
 * A team session is gated only on its own plan step(s). The shared brief and
 * full plan stay visible in the prompt, but another session's files must not
 * enter this seat's task anchor / auto-continue deliverables.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planStepsForBrief, teamTaskFor, teamBriefFor, teamPathOwners, teamPathAllowed, teamOtherOwnedPaths } from '../lib/split.mjs';
import { taskAnchor } from '../lib/task-drift.mjs';

const BRIEF = 'Session 1 writes only src/math.mjs and tests/math.test.js and replies done: src/math.mjs and tests/math.test.js; Session 2 reruns node --test, writes tests/handoff.test.js with 2 node:test tests importing the existing math module from src, replies done: tests/handoff.test.js.';

test('round24 split: teamTaskFor scopes each seat to its own plan step and keeps shared brief visible', () => {
  const plan = planStepsForBrief(BRIEF, [1, 2]);
  assert.equal(plan.length, 2);
  assert.deepEqual(plan.map((s) => s.owner), [1, 2]);
  const team = { id: 'team-test', brief: BRIEF, plan };
  const mainTask = teamTaskFor(team, 1);
  const childTask = teamTaskFor(team, 2);
  assert.match(mainTask, /src\/math\.mjs/);
  assert.match(mainTask, /tests\/math\.test\.js/);
  assert.ok(!mainTask.includes('tests/handoff.test.js'), 'main seat must not own the child file');
  assert.ok(!mainTask.includes('../src'), 'import path from another step must not become a deliverable');
  assert.match(childTask, /tests\/handoff\.test\.js/);
  assert.ok(!childTask.includes('tests/math.test.js'), 'child seat must not own the main files');
  assert.ok(!childTask.includes('../src'));
  // Shared brief / plan / notes still show both seats in the team prompt.
  const shared = teamBriefFor(team, 1);
  assert.match(shared, /Shared brief: Session 1 writes only src\/math\.mjs/);
  assert.match(shared, /tests\/handoff\.test\.js/);
  assert.match(shared, /Your step\(s\): Session 1 writes only/);
  assert.equal(teamTaskFor({ brief: 'fallback brief' }, 9), 'fallback brief');
  assert.equal(teamTaskFor(null, 1), '');
});

test('round24 split: a seat cannot write a file another seat owns in the shared plan', () => {
  const plan = planStepsForBrief(BRIEF, [1, 2]);
  const team = { id: 'team-test', brief: BRIEF, plan };
  assert.deepEqual(teamPathOwners(team, 'tests/math.test.js'), [1]);
  assert.deepEqual(teamPathOwners(team, './src/math.mjs'), [1]);
  assert.deepEqual(teamPathOwners(team, 'tests/handoff.test.js'), [2]);
  assert.equal(teamPathAllowed(team, 1, 'src/math.mjs').allowed, true);
  assert.equal(teamPathAllowed(team, 1, 'tests/math.test.js').allowed, true);
  assert.equal(teamPathAllowed(team, 1, 'tests/handoff.test.js').allowed, false);
  assert.equal(teamPathAllowed(team, 2, 'tests/handoff.test.js').allowed, true);
  assert.equal(teamPathAllowed(team, 2, 'src/math.mjs').allowed, false);
  assert.equal(teamPathAllowed(team, 1, 'notes/other.txt').allowed, true, 'unowned files stay allowed');
  assert.deepEqual(teamOtherOwnedPaths(team, 1), ['tests/handoff.test.js']);
  assert.deepEqual(teamOtherOwnedPaths(team, 2).sort(), ['src/math.mjs', 'tests/math.test.js']);
});

test('round24 split: task anchor for a seat lists only that seat deliverables', () => {
  const team = { id: 'team-test', brief: BRIEF, plan: planStepsForBrief(BRIEF, [1, 2]) };
  const mainAnchor = taskAnchor(teamTaskFor(team, 1));
  assert.deepEqual(mainAnchor.deliverables.sort(), ['src/math.mjs', 'tests/math.test.js']);
  const childAnchor = taskAnchor(teamTaskFor(team, 2));
  assert.deepEqual(childAnchor.deliverables, ['tests/handoff.test.js']);
});
