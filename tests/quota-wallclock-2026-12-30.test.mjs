import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTimeouts, withProviderWaitLimit, TIMEOUT_DEFAULTS } from '../lib/timeouts.mjs';
import { repairWriteTargets } from '../lib/finish-repair.mjs';
import { createVeniceGuestCore } from '../workers/venice-guest/src/core.js';

test('hard caps: no silent 600s wait defaults or overrides', () => {
  assert.ok(TIMEOUT_DEFAULTS.responseIdleMs <= 60_000);
  assert.ok(TIMEOUT_DEFAULTS.providerWaitMs <= 120_000);
  assert.ok(TIMEOUT_DEFAULTS.stepCeilingMs <= 180_000);
  const p = resolveTimeouts({ TERMUX_CODE_PROVIDER_WAIT_MS:'3600000', TERMUX_CODE_RESPONSE_TIMEOUT_MS:'3600000', TERMUX_CODE_HEARTBEAT_MS:'300000' }, {}, 3600, 3600, 3600);
  assert.ok(p.providerWaitMs <= 120_000 && p.responseIdleMs <= 60_000 && p.firstTokenMs <= 60_000);
  assert.ok(p.heartbeatMs >= 5_000 && p.heartbeatMs <= 30_000);
  assert.ok(p.outageWaitMs <= 600_000);
});

test('hanging provider: heartbeat fires, abort at cap', async () => {
  const beats = [];
  const t0 = Date.now();
  await assert.rejects(withProviderWaitLimit(
    (signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(signal.reason))),
    { ms: 180, heartbeatMs: 50, onHeartbeat: (b) => beats.push(b.elapsedMs) },
  ), /Provider wait limit/);
  assert.ok(Date.now() - t0 < 1000);
  assert.ok(beats.length >= 2, `heartbeats ${beats}`);
});

test('venice browser quota 600 exhausted parks immediately, no launch', async () => {
  let launched = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => { launched++; throw new Error('must not launch'); },
    browserLimits: async () => ({ usedBrowserTimeSeconds: 604.673 }),
    now: () => Date.UTC(2026, 11, 30, 12),
  });
  const res = await core.fetch(new Request('https://x/', { method:'POST', body: JSON.stringify({ model:'deepseek-v4-1-flash-uncensored', prompt:'hi' }) }), {});
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.quotaExhausted, true);
  assert.match(body.error, /600 browser-seconds/);
  assert.match(body.error, /2026-12-31T00:00:00/);
  assert.equal(launched, 0);
});

test('repair cannot weaken tests or package.json', () => {
  assert.equal(repairWriteTargets({ name:'write_file', args:{ path:'tests/a.test.mjs' } }, '/tmp/ws').ok, false);
  assert.equal(repairWriteTargets({ name:'write_file', args:{ path:'package.json' } }, '/tmp/ws').ok, false);
  assert.equal(repairWriteTargets({ name:'edit_file', args:{ path:'src/a.mjs' } }, '/tmp/ws').ok, true);
});
