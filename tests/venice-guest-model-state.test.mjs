import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  recordVeniceGuestState,
  readVeniceGuestState,
  veniceGuestRemaining,
  isVeniceGuestModelCapped,
  veniceGuestStatusLine,
} from '../lib/venice-guest.mjs';

test('Venice guest usage is counted independently per exact model id', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-venice-state-'));
  const env = { VENICE_GUEST_STATE_FILE: path.join(home, 'state.json') };
  const now = Date.UTC(2026, 11, 29, 12);
  try {
    recordVeniceGuestState({ model: 'deepseek-v4-1-flash-uncensored' }, { env, now });
    recordVeniceGuestState({ model: 'deepseek-v4-1-flash-uncensored' }, { env, now: now + 1 });
    recordVeniceGuestState({ model: 'olafangensan-glm-4.7-flash-heretic' }, { env, now: now + 2 });
    const state = readVeniceGuestState({ env });
    assert.equal(veniceGuestRemaining('deepseek-v4-1-flash-uncensored', state, now), 198);
    assert.equal(veniceGuestRemaining('olafangensan-glm-4.7-flash-heretic', state, now), 199);
    assert.equal(isVeniceGuestModelCapped('deepseek-v4-1-flash-uncensored', state, now), false);
    assert.match(veniceGuestStatusLine(state, now), /deepseek-v4-1-flash-uncensored: 198\/200/);
    assert.match(veniceGuestStatusLine(state, now), /olafangensan-glm-4.7-flash-heretic: 199\/200/);
    const persisted = JSON.parse(await readFile(env.VENICE_GUEST_STATE_FILE, 'utf8'));
    assert.deepEqual(Object.keys(persisted.models).sort(), [
      'deepseek-v4-1-flash-uncensored',
      'olafangensan-glm-4.7-flash-heretic',
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a cap marks only the model that reached its own budget', () => {
  const env = { VENICE_GUEST_STATE_FILE: 'off' };
  const state = {
    models: {
      'deepseek-v4-1-flash-uncensored': { date: '2026-12-29', count: 200, capped: true },
      'olafangensan-glm-4.7-flash-heretic': { date: '2026-12-29', count: 12, capped: false },
    },
  };
  assert.equal(isVeniceGuestModelCapped('deepseek-v4-1-flash-uncensored', state, Date.UTC(2026, 11, 29)), true);
  assert.equal(isVeniceGuestModelCapped('olafangensan-glm-4.7-flash-heretic', state, Date.UTC(2026, 11, 29)), false);
});
