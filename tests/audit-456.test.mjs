/**
 * Audit 456 — provider park persistence. A 429 park survives restart
 * and is visible to a second process without any network probe; the
 * Inferway alias is the same backend (park covers both, depth counts
 * it once, race hedge is a distinct backend). No venice, no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProviderParks, updateProviderPark, attachProviderParks } from '../lib/route-health-store.mjs';
import { FailureTracker, completeWithFailover } from '../lib/failover.mjs';
import { backendKeyOf, distinctBackendCount, directModels } from '../lib/models.mjs';
import { preflightRoutes } from '../lib/queue-race.mjs';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tc-456-')), 'provider-parks.json');
const inferway = { id: 'qwen/qwen4-35b-a3b-uncensored', provider: 'inferway', auth: 'none', free: true, label: 'Qwen4 35B A3B Uncensored (Inferway guest)' };
const alias = { id: 'inferway/qwen3.8-27b-uncensored', provider: 'inferway', auth: 'none', free: true, label: 'Qwen3.8 27B Uncensored (Inferway guest, Qwen4 backend)' };
const horde = { id: 'idle-heretic-35B', provider: 'horde', auth: 'horde', free: true, label: 'idle uncensored', eta: 0, queued: 0, workers: 4, params: 35 };
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });

test('park persists across reload; second instance sees it with no network', () => {
  const file = tmpFile();
  const t1 = attachProviderParks(new FailureTracker(), file);
  t1.recordQuota('inferway', { status: 429, retryAfterSeconds: 120 });
  assert.ok(t1.isQuotaBlocked('inferway'));
  // Fresh tracker = restarted / parallel process.
  const t2 = attachProviderParks(new FailureTracker(), file);
  assert.ok(t2.isQuotaBlocked('inferway'), 'park visible after reload');
  assert.ok(t2.quotaRemainingMs('inferway') > 60_000);
  // Store holds provider->expiry only, no secrets/error text.
  const raw = fs.readFileSync(file, 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(raw)), ['parks']);
  assert.ok(!/key|token|secret|429|error/i.test(raw));
});

test('merge keeps latest expiry per provider and other providers', () => {
  const file = tmpFile();
  const now = Date.now();
  updateProviderPark(file, 'inferway', now + 60_000, now);
  updateProviderPark(file, 'horde', now + 90_000, now);
  updateProviderPark(file, 'inferway', now + 30_000, now); // shorter: must not shrink
  const parks = loadProviderParks(file, now);
  assert.equal(parks.get('inferway'), now + 60_000);
  assert.equal(parks.get('horde'), now + 90_000);
  assert.equal(fs.existsSync(`${file}.lock`), false, 'lock released');
});

test('corrupt store is a cold start, next write replaces it', () => {
  const file = tmpFile();
  fs.writeFileSync(file, '{not json!!');
  assert.equal(loadProviderParks(file).size, 0);
  const t = attachProviderParks(new FailureTracker(), file);
  assert.equal(t.isQuotaBlocked('inferway'), false);
  t.parkProvider('inferway', 60_000);
  assert.ok(loadProviderParks(file).get('inferway') > Date.now());
});

test('expired park is cleared and the route resumes', () => {
  const file = tmpFile();
  let now = 1_000_000;
  const clock = () => now;
  const t1 = attachProviderParks(new FailureTracker({ now: clock }), file);
  t1.parkProvider('inferway', 60_000);
  assert.ok(t1.isQuotaBlocked('inferway'));
  now += 61_000;
  const t2 = attachProviderParks(new FailureTracker({ now: clock }), file);
  assert.equal(t2.isQuotaBlocked('inferway'), false, 'expired park does not block');
  assert.equal(loadProviderParks(file, now).size, 0);
});

test('alias shares the backend: park covers both, depth counts once', () => {
  assert.equal(backendKeyOf(inferway), backendKeyOf(alias));
  assert.equal(distinctBackendCount([inferway, alias]), 1);
  assert.equal(distinctBackendCount([inferway, alias, horde]), 2);
  const registered = directModels({}).filter((m) => m.provider === 'inferway');
  assert.equal(registered.length, 2);
  assert.equal(distinctBackendCount(registered), 1, 'registry alias is one backend');
  const file = tmpFile();
  const t = attachProviderParks(new FailureTracker(), file);
  t.recordQuota('inferway', { status: 429, retryAfterSeconds: 120 });
  const { eligible, skipped } = preflightRoutes([inferway, alias, horde], { tracker: t });
  assert.deepEqual(eligible.map((m) => m.provider), ['horde']);
  assert.equal(skipped.filter((s) => s.model.provider === 'inferway').length, 2, 'both alias ids parked');
});

test('race pair skips parked Inferway (loaded from store) to Horde', async () => {
  const file = tmpFile();
  // Process A earns the 429; process B starts after, never probes.
  attachProviderParks(new FailureTracker(), file)
    .recordQuota('inferway', { status: 429, retryAfterSeconds: 180 });
  const trackerB = attachProviderParks(new FailureTracker(), file);
  const horde2 = { ...horde, id: 'idle2-heretic-31B', label: 'idle2 uncensored' };
  const tried = [];
  const out = await completeWithFailover(
    [inferway, alias, horde, horde2],
    [{ role: 'user', content: 'hi' }],
    async (m) => { tried.push(`${m.provider}/${m.id}`); return reply('ok from horde'); },
    trackerB,
    { queueRace: { maxConcurrent: 2, hedgeDelayMs: 0 }, maxRetryDelayMs: 0 },
  );
  assert.equal(out.reply.text, 'ok from horde');
  assert.ok(tried.length >= 1 && tried.every((k) => k.startsWith('horde/')), `no Inferway submit, got ${tried}`);
});
