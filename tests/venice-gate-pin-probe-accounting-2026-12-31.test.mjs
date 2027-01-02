import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { veniceTwoGateLease } from '../lib/venice-two.mjs';
import { gateCandidateAllowed } from '../lib/route-precheck.mjs';
import { gateRoutePriority } from '../lib/slices.mjs';
import { recordProbeResult } from '../scripts/venice-probe.mjs';
import { readVeniceGuestState, veniceGuestRemaining } from '../lib/venice-guest.mjs';

const ds = { provider: 'venice-guest', id: 'deepseek-v4-1-flash-uncensored', tools: false };
const glm = { provider: 'venice-guest', id: 'olafangensan-glm-4.7-flash-heretic', tools: false };
const venice = { provider: 'venice-guest', id: 'venice-uncensored-1-2', tools: false };
const other = { provider: 'inferway', id: 'qwen/qwen4-35b-a3b-uncensored', tools: false };

test('venice-two gate lease is exactly the three guest models, no substitute, no probe burn', () => {
  const lease = veniceTwoGateLease([other, glm, ds, venice, { provider: 'kilo', id: 'kilo-auto/free' }], {});
  assert.equal(lease.ok, true);
  assert.equal(lease.venicePinned, true);
  assert.deepEqual(lease.passers.map((r) => r.name).sort(), [
    'venice-guest/deepseek-v4-1-flash-uncensored',
    'venice-guest/olafangensan-glm-4.7-flash-heretic',
    'venice-guest/venice-uncensored-1-2',
  ]);
  assert.ok(lease.routes.every((r) => r.ms === 0 && /not burned on gate/.test(r.status)));
});

test('venice-two gate lease empty when guest routes missing', () => {
  const lease = veniceTwoGateLease([other], {});
  assert.equal(lease.ok, false);
  assert.equal(lease.passers.length, 0);
});

test('Inferway uncensored winner is a gate candidate, seated ahead of generic routes', () => {
  assert.equal(gateCandidateAllowed(other), true);
  assert.ok(gateRoutePriority(other) < gateRoutePriority({ provider: 'kilo', id: 'x' }));
  assert.ok(gateRoutePriority({ provider: 'horde', id: 'gemma-4-31B-heretic' })
    < gateRoutePriority({ provider: 'kilo', id: 'x' }));
});

test('probe accounting records submitted spend, ignores pre-submit launch failure', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-venice-probe-'));
  const env = { VENICE_GUEST_STATE_FILE: path.join(dir, 'venice-guest.json') };
  const pre = recordProbeResult(
    { model: ds.id, ok: false, deltas: 0, capped: false, rateLimited: true, statuses: [{ status: 'launching' }], error: 'launch 429' },
    { env },
  );
  assert.equal(pre.recorded, false);
  assert.equal(pre.remaining, 8);
  const ok = recordProbeResult(
    { model: ds.id, ok: true, deltas: 1, statuses: [{ status: 'submitting' }] },
    { env },
  );
  assert.equal(ok.recorded, true);
  assert.equal(ok.remaining, 7);
  const state = readVeniceGuestState({ env });
  assert.equal(state.count, 1);
  assert.equal(state.models[ds.id].count, 1);
  assert.equal(veniceGuestRemaining(null, state), 7);
  const raw = JSON.parse(await readFile(env.VENICE_GUEST_STATE_FILE, 'utf8'));
  assert.equal(raw.count, 1);
});

test('probe accounting marks cap', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-venice-probe-cap-'));
  const env = { VENICE_GUEST_STATE_FILE: path.join(dir, 'venice-guest.json') };
  const out = recordProbeResult(
    { model: glm.id, ok: false, deltas: 0, capped: true, statuses: [{ status: 'submitting' }], error: 'daily limit' },
    { env },
  );
  assert.equal(out.recorded, true);
  assert.equal(out.remaining, 0);
  assert.equal(readVeniceGuestState({ env }).capped, true);
});
