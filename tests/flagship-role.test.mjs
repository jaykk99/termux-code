import test from 'node:test';
import assert from 'node:assert/strict';
import { isIdleFlagship, selectIdleFlagship, selectWorkhorseReviewer, shouldPlanWithFlagship, parseReview, reviewNote } from '../lib/flagship-role.mjs';
import { reorderPlanByHealth } from '../lib/failover.mjs';
import { preflightRoutes } from '../lib/queue-race.mjs';
import { isBigFlagship } from '../lib/task-routing.mjs';
import { SwarmHealth } from '../lib/provider-swarm.mjs';

const glm = (eta, workers = 1) => ({ id: 'GLM-Steam-320B-A18B', provider: 'horde', auth: 'horde', params: 320, eta, workers });
const qwen = { id: 'Qwen/Qwen4-35B-A3B', provider: 'horde', auth: 'horde', params: 35, eta: 0, workers: 5 };

test('idle flagship gate: eta known <=15, workers do not bypass, venice/manual excluded', () => {
  assert.equal(isIdleFlagship(glm(0)), true);
  assert.equal(isIdleFlagship(glm(15)), true);
  assert.equal(isIdleFlagship(glm(16)), false);
  assert.equal(isIdleFlagship(glm(900, 5)), false);
  assert.equal(isIdleFlagship(glm(null)), false);
  assert.equal(isIdleFlagship(glm(0), { manualPin: true }), false);
  assert.equal(isIdleFlagship({ ...glm(0), provider: 'venice-guest' }), false);
  assert.equal(selectIdleFlagship([qwen, glm(5)]).id, glm(5).id);
  assert.equal(selectIdleFlagship([qwen, glm(60)]), null);
});

test('workhorse reviewer fallback, planner gate narrow', () => {
  assert.equal(selectWorkhorseReviewer([glm(0), qwen]).id, qwen.id);
  assert.equal(selectWorkhorseReviewer([qwen], { manualPin: true }), null);
  assert.equal(shouldPlanWithFlagship({ prompt: 'Refactor the auth layer across the codebase, split session handling into its own module and update every caller', routeClass: 'heavy' }), true);
  assert.equal(shouldPlanWithFlagship({ prompt: 'Fix the bug in a.mjs', routeClass: 'heavy' }), false);
  assert.equal(shouldPlanWithFlagship({ prompt: 'Refactor everything across the codebase please now ok', routeClass: 'balanced' }), false);
  assert.equal(shouldPlanWithFlagship({ prompt: 'Refactor the auth layer across the codebase, split session handling into its own module and update every caller', routeClass: 'heavy', hasPlan: true }), false);
});

test('review parse validates files against changed set', () => {
  const r = parseReview('{"cause":"off by one","fix":"use <=","files":["a.mjs","evil.mjs"]}', ['a.mjs']);
  assert.deepEqual(r.files, ['a.mjs']);
  assert.match(reviewNote(r), /Reviewer diagnosis/);
  assert.equal(parseReview('no json', []), null);
  assert.equal(parseReview('{"cause":"","fix":"x"}', []), null);
});

test('driver protection: health, swarm, race never promote flagship on heavy', () => {
  const health = {
    hasEvidence: () => true,
    compositeScore: (route) => (route.includes('GLM') ? 1 : 0),
  };
  const ordered = reorderPlanByHealth([glm(5), qwen], health, { routeClass: 'heavy' });
  assert.equal(ordered[0].id, qwen.id);
  const swarm = new SwarmHealth();
  swarm.recordSuccess?.(glm(5));
  const sw = swarm.order([glm(5), qwen], { routeClass: 'heavy', isBig: isBigFlagship });
  assert.equal(sw[0].id, qwen.id);
  const { eligible, skipped } = preflightRoutes([glm(5), qwen], { excludeBigFlagship: isBigFlagship });
  assert.deepEqual(eligible.map((m) => m.id), [qwen.id]);
  assert.match(skipped[0].reason, /planner\/reviewer only/);
});
