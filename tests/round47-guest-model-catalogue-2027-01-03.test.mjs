/**
 * Round 47: one source of truth for the Venice guest model catalogue.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  VENICE_GUEST_MODEL_DEFS,
  VENICE_GUEST_DEFAULT_MODEL,
  VENICE_GUEST_MODEL_IDS,
  VENICE_GUEST_UNRESTRICTED_MODEL,
  VENICE_GUEST_DEEPSEEK_MODEL,
  canonicalVeniceGuestModelId,
} from '../lib/venice-guest-models.mjs';
import { VENICE_GUEST_DEFAULT_MODEL as AGENT_DEFAULT } from '../lib/agent.mjs';
import { directModels, catalogueModels } from '../lib/models.mjs';
import { VENICE_TWO_DEFS } from '../lib/venice-two.mjs';
import { GUEST_VENICE_MODEL_ID } from '../lib/guest.mjs';
import {
  TARGET_UNCENSORED_MODEL,
  poolProviders,
  normalizeModelId,
} from '../src/providers.js';

test('round47: guest catalogue lists GLM, Venice Unrestricted 1.2 and DeepSeek with GLM as default', () => {
  assert.equal(VENICE_GUEST_DEFAULT_MODEL, 'olafangensan-glm-4.7-flash-heretic');
  assert.equal(VENICE_GUEST_DEFAULT_MODEL, VENICE_GUEST_MODEL_DEFS[0].id);
  assert.deepEqual(VENICE_GUEST_MODEL_IDS, [
    'olafangensan-glm-4.7-flash-heretic',
    'venice-uncensored-1-2',
    'deepseek-v4-1-flash-uncensored',
  ]);
  assert.equal(VENICE_GUEST_UNRESTRICTED_MODEL, 'venice-uncensored-1-2');
  assert.equal(VENICE_GUEST_DEEPSEEK_MODEL, 'deepseek-v4-1-flash-uncensored');
  assert.equal(canonicalVeniceGuestModelId('DeepSeek-V4.1-Flash-Uncensored'), 'deepseek-v4-1-flash-uncensored');
  assert.equal(canonicalVeniceGuestModelId('some-other-model'), 'some-other-model');
});

test('round47: models.mjs, venice-two, agent, guest, pool client and help agree with the one guest list', () => {
  const guest = directModels({}).filter((m) => m.provider === 'venice-guest');
  assert.deepEqual(guest.map((m) => m.id), [...VENICE_GUEST_MODEL_IDS]);
  assert.deepEqual(guest.map((m) => m.label), VENICE_GUEST_MODEL_DEFS.map((d) => d.label));
  assert.deepEqual(
    catalogueModels({}).filter((m) => m.provider === 'venice-guest').map((m) => m.id),
    [...VENICE_GUEST_MODEL_IDS],
  );

  assert.deepEqual(
    VENICE_TWO_DEFS.map((d) => [d.family, d.id, d.label]),
    [...VENICE_GUEST_MODEL_DEFS]
      .sort((a, b) => ['glm', 'deepseek', 'venice'].indexOf(a.family) - ['glm', 'deepseek', 'venice'].indexOf(b.family))
      .map((d) => [d.family, d.id, d.label]),
  );
  assert.equal(VENICE_TWO_DEFS[0].id, VENICE_GUEST_DEFAULT_MODEL);
  assert.equal(AGENT_DEFAULT, VENICE_GUEST_DEFAULT_MODEL);
  assert.equal(TARGET_UNCENSORED_MODEL, VENICE_GUEST_DEFAULT_MODEL);
  assert.equal(GUEST_VENICE_MODEL_ID, VENICE_GUEST_UNRESTRICTED_MODEL);
  assert.ok(VENICE_GUEST_MODEL_IDS.includes(GUEST_VENICE_MODEL_ID));
  assert.equal(normalizeModelId('deepseek-v4.1-flash-uncensored'), VENICE_GUEST_DEEPSEEK_MODEL);

  const prev = process.env.VENICE_MODEL;
  delete process.env.VENICE_MODEL;
  try {
    assert.equal(poolProviders()[0].defaultModel, VENICE_GUEST_DEFAULT_MODEL);
  } finally {
    if (prev === undefined) delete process.env.VENICE_MODEL;
    else process.env.VENICE_MODEL = prev;
  }

  const legacyHelp = readFileSync(new URL('../bin/termux-code.js', import.meta.url), 'utf8');
  assert.match(legacyHelp, /model <id>\s+Model id \(e\.g\. \$\{VENICE_GUEST_DEFAULT_MODEL\}\)/);
  const runner = readFileSync(new URL('../runner/venice-local.mjs', import.meta.url), 'utf8');
  assert.match(runner, /VENICE_GUEST_MODEL_DEFS/);
  for (const id of VENICE_GUEST_MODEL_IDS) {
    assert.ok(!runner.includes(`'${id}'`), `runner fallback list must not hardcode guest id ${id}`);
  }
});
