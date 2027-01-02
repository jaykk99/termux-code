import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { recordVeniceGuestState, readVeniceGuestState, veniceGuestRemaining, isVeniceGuestModelCapped, veniceGuestStatusLine } from '../lib/venice-guest.mjs';
import { directModels } from '../lib/models.mjs';

test('Venice guest usage is counted independently per exact model id', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-venice-state-'));
  const env = { VENICE_GUEST_STATE_FILE: path.join(home, 'state.json') };
  const now = Date.UTC(2026, 11, 29, 12);
  try {
    recordVeniceGuestState({ model: 'deepseek-v4-1-flash-uncensored' }, { env, now });
    recordVeniceGuestState({ model: 'deepseek-v4-1-flash-uncensored' }, { env, now: now + 1 });
    recordVeniceGuestState({ model: 'olafangensan-glm-4.7-flash-heretic' }, { env, now: now + 2 });
    const state = readVeniceGuestState({ env });
    assert.equal(veniceGuestRemaining('deepseek-v4-1-flash-uncensored', state, now), 5);
    assert.equal(veniceGuestRemaining('olafangensan-glm-4.7-flash-heretic', state, now), 5);
    assert.equal(isVeniceGuestModelCapped('deepseek-v4-1-flash-uncensored', state, now), false);
    assert.match(veniceGuestStatusLine(state, now), /5\/8 remaining/);
    assert.match(veniceGuestStatusLine(state, now), /deepseek-v4-1-flash-uncensored: 2 used/);
    assert.match(veniceGuestStatusLine(state, now), /olafangensan-glm-4.7-flash-heretic: 1 used/);
    const persisted = JSON.parse(await readFile(env.VENICE_GUEST_STATE_FILE, 'utf8'));
    assert.deepEqual(Object.keys(persisted.models).sort(), ['deepseek-v4-1-flash-uncensored', 'olafangensan-glm-4.7-flash-heretic']);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('the shared daily cap applies to both Venice guest model ids', () => {
  const state = { date: '2026-12-29', count: 8, capped: true, cappedUntil: Date.UTC(2026, 11, 29, 12, 15), resetAt: Date.UTC(2026, 11, 30), models: {
    'deepseek-v4-1-flash-uncensored': { date: '2026-12-29', count: 6 },
    'olafangensan-glm-4.7-flash-heretic': { date: '2026-12-29', count: 2 },
  }};
  assert.equal(isVeniceGuestModelCapped('deepseek-v4-1-flash-uncensored', state, Date.UTC(2026, 11, 29, 12)), true);
  assert.equal(isVeniceGuestModelCapped('olafangensan-glm-4.7-flash-heretic', state, Date.UTC(2026, 11, 29, 12)), true);
});

test('the catalogue stays visible after the shared guest cap; state reports no budget', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-venice-shared-cap-'));
  const env = { VENICE_GUEST_STATE_FILE: path.join(home, 'state.json') };
  const now = Date.UTC(2026, 11, 29, 12);
  try {
    for (let i = 0; i < 8; i += 1) {
      recordVeniceGuestState({ model: i % 2 ? 'deepseek-v4-1-flash-uncensored' : 'olafangensan-glm-4.7-flash-heretic' }, { env, now: now + i });
    }
    const state = readVeniceGuestState({ env });
    assert.equal(veniceGuestRemaining(null, state, now), 0);
    assert.equal(directModels(env).filter((m) => m.provider === 'venice-guest').length, 3);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
