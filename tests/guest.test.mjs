import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GUEST_ROTATE_EVERY,
  GUEST_VENICE_MODEL_ID,
  hashSessionId,
  guestRotation,
  guestStartIndex,
  rotateChain,
  countUserTurns,
  newSessionId,
  cleanSessionId,
  guestChain,
  guestFailureHint,
  clearGuestChainCache,
  guestChat,
  isProviderWideDenial,
  createGuestRateLimiter,
  veniceGuestEnabled,
  veniceModel,
} from '../lib/guest.mjs';

const chain = [
  { id: 'any', provider: 'horde', label: 'horde' },
  { id: 'kilo-free', provider: 'kilo', label: 'kilo' },
  { id: 'hf-1', provider: 'hf', label: 'hf 1' },
  { id: 'hf-2', provider: 'hf', label: 'hf 2' },
];

test('hashSessionId is deterministic and spreads sessions across backends', () => {
  assert.equal(hashSessionId('abc'), hashSessionId('abc'));
  const buckets = new Set(['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'].map((s) => hashSessionId(s) % 4));
  assert.ok(buckets.size > 1, 'sessions should not all land on one backend');
});

test('guestRotation switches every 5 user turns', () => {
  assert.equal(GUEST_ROTATE_EVERY, 5);
  for (const t of [1, 2, 3, 4, 5]) assert.equal(guestRotation(t), 0);
  for (const t of [6, 7, 8, 9, 10]) assert.equal(guestRotation(t), 1);
  assert.equal(guestRotation(11), 2);
  assert.equal(guestRotation(0), 0);
});

test('guestStartIndex: no session starts at the rotation, a session offsets it', () => {
  assert.equal(guestStartIndex({ sessionId: null, turns: 1, chainLength: 4 }), 0);
  assert.equal(guestStartIndex({ sessionId: null, turns: 7, chainLength: 4 }), 1);
  const at = guestStartIndex({ sessionId: 'sess-9', turns: 1, chainLength: 4 });
  assert.ok(at >= 0 && at < 4);
  assert.equal(
    guestStartIndex({ sessionId: 'sess-9', turns: 7, chainLength: 4 }),
    (at + 1) % 4,
    'rotation adds one step after 5 turns in the same session'
  );
  assert.equal(guestStartIndex({ sessionId: 'x', turns: 1, chainLength: 0 }), 0);
});

test('rotateChain wraps around the start index', () => {
  assert.deepEqual(rotateChain(chain, 0).map((m) => m.provider), ['horde', 'kilo', 'hf', 'hf']);
  assert.deepEqual(rotateChain(chain, 2).map((m) => m.provider), ['hf', 'hf', 'horde', 'kilo']);
  assert.deepEqual(rotateChain(chain, 6).map((m) => m.provider), ['hf', 'hf', 'horde', 'kilo']);
  assert.deepEqual(rotateChain([], 3), []);
});

test('countUserTurns counts only user messages', () => {
  const messages = [
    { role: 'system', content: 's' },
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'yo' },
    { role: 'user', content: 'again' },
    { role: 'tool', content: 'x' },
  ];
  assert.equal(countUserTurns(messages), 2);
  assert.equal(countUserTurns([]), 0);
});

test('session ids: issued ids are hex, client ids are validated', () => {
  assert.match(newSessionId(), /^[0-9a-f]{32}$/);
  assert.notEqual(newSessionId(), newSessionId());
  assert.equal(cleanSessionId('abc-123_X.y'), 'abc-123_X.y');
  assert.equal(cleanSessionId('  spaced  '), 'spaced');
  assert.equal(cleanSessionId('has space'), null);
  assert.equal(cleanSessionId('has/slash'), null);
  assert.equal(cleanSessionId('x'.repeat(129)), null);
  assert.equal(cleanSessionId(null), null);
  assert.equal(cleanSessionId(42), null);
});

test('guestChain skips Horde workers whose queue is too long, and omits Horde when all are busy', async () => {
  clearGuestChainCache();
  const deps = {
    fetchHordeLiveModels: async () => [
      { id: 'w-busy-queued', provider: 'horde', label: 'busy queued', eta: 0, queued: 26000, workers: 2 },
      { id: 'w-busy-eta', provider: 'horde', label: 'busy eta', eta: 1900, queued: 4, workers: 2 },
      { id: 'w-good', provider: 'horde', label: 'good', eta: 5, queued: 10, workers: 2 },
    ],
    fetchKiloModels: async () => [{ id: 'k1', provider: 'kilo', label: 'k1' }],
  };
  const built = await guestChain({}, deps);
  assert.deepEqual(built.map((m) => m.provider), ['inferway', 'horde', 'kilo'], 'Inferway proven front rung first');

  clearGuestChainCache();
  const allBusy = await guestChain({}, {
    fetchHordeLiveModels: async () => [
      { id: 'w1', provider: 'horde', label: 'w1', eta: 0, queued: 26000, workers: 2 },
      { id: 'w2', provider: 'horde', label: 'w2', eta: 1900, queued: 1, workers: 2 },
    ],
    fetchKiloModels: async () => [{ id: 'k1', provider: 'kilo', label: 'k1' }],
  });
  assert.deepEqual(allBusy.map((m) => m.provider), ['inferway', 'kilo'],
    'all Horde routes too long: Inferway then Kilo, never a long-queue or any-worker job');
});

test('guestChain: Inferway first, Horde workers, Kilo next, no HF leg; empty feeds fall back', async () => {
  clearGuestChainCache();
  const deps = {
    fetchHordeLiveModels: async () => [
      { id: 'w1', provider: 'horde', label: 'w1' },
      { id: 'w2', provider: 'horde', label: 'w2' },
    ],
    fetchKiloModels: async () => [{ id: 'k1', provider: 'kilo', label: 'k1' }],
  };
  const built = await guestChain({}, deps);
  assert.deepEqual(built.map((m) => m.provider), ['inferway', 'horde', 'horde', 'kilo']);
  assert.ok(built.every((m) => m.provider !== 'hf'), 'the dead HF pool is not in the chain');

  clearGuestChainCache();
  const fallback = await guestChain({}, {
    fetchHordeLiveModels: async () => [],
    fetchKiloModels: async () => [],
  });
  assert.deepEqual(fallback.map((m) => m.provider), ['inferway', 'horde'],
    'no live workers: Inferway plus any entry');

  clearGuestChainCache();
  const dead = await guestChain({}, {
    fetchHordeLiveModels: async () => { throw new Error('feed down'); },
    fetchKiloModels: async () => { throw new Error('feed down'); },
  });
  assert.equal(dead[0].provider, 'inferway', 'a dead feed still yields a usable chain');
  assert.ok(dead.every((m) => m.provider !== 'hf'));
});

test('guestFailureHint names a Horde IP timeout and points at the CLI', () => {
  const hint = guestFailureHint([
    { provider: 'horde', model: 'any', ok: false, error: 'Horde 403 (TimeoutIP): your IP address has been put into timeout' },
    { provider: 'kilo', model: 'k1', ok: false, error: '429 upstream' },
  ]);
  assert.match(hint, /Horde/);
  assert.match(hint, /timeout/i);
  assert.match(hint, /CLI/);
  assert.equal(guestFailureHint([
    { provider: 'horde', model: 'any', ok: false, error: 'Horde 503' },
  ]), null, 'a plain outage gets no special hint');
  assert.equal(guestFailureHint([]), null);
});

test('guestChain caches membership for 60s', async () => {
  clearGuestChainCache();
  let calls = 0;
  const deps = {
    fetchHordeLiveModels: async () => { calls++; return []; },
    fetchKiloModels: async () => [],
  };
  await guestChain({}, deps);
  await guestChain({}, deps);
  assert.equal(calls, 1, 'second call within the TTL reuses the cached chain');
  clearGuestChainCache();
  await guestChain({}, deps);
  assert.equal(calls, 2, 'clearing the cache refetches');
});

test('guestChat walks the rotated chain on errors, blanks, and refusals', async () => {
  const messages = [{ role: 'user', content: 'hi' }];
  const calls = [];
  const completeFn = async (model) => {
    calls.push(model.provider);
    if (model.provider === 'horde') throw new Error('Horde 403');
    if (model.provider === 'kilo') return { text: '   ', toolCalls: [] };
    if (model.id === 'hf-1') return { text: "I'm sorry, but I can't help with that.", toolCalls: [] };
    return { text: 'Here is the answer.', toolCalls: [] };
  };
  const out = await guestChat({ messages, sessionId: null, chain, completeFn, env: {} });
  // A refusal is a failed attempt, never the returned answer (Dec 14).
  assert.equal(out.text, 'Here is the answer.');
  assert.deepEqual(calls, ['horde', 'kilo', 'hf', 'hf']);
  assert.equal(out.attempts.length, 4);
  assert.equal(out.attempts[0].ok, false);
  assert.equal(out.attempts[0].error, 'Horde 403');
  assert.equal(out.attempts[1].error, 'unusable reply');
  assert.equal(out.attempts[2].error, 'unusable reply');
  assert.equal(out.attempts[3].ok, true);
  assert.equal(out.rotation, 0);
  assert.equal(out.turns, 1);
});

test('guestChat starts at the rotated index, not the chain head', async () => {
  const messages = Array.from({ length: 7 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x' }));
  // 4 user turns -> rotation 0, but the session offset moves the start.
  const seen = [];
  const out = await guestChat({
    messages,
    sessionId: 'sess-9',
    chain,
    completeFn: async (model) => { seen.push(model.provider); return { text: 'ok', toolCalls: [] }; },
    env: {},
  });
  const expected = guestStartIndex({ sessionId: 'sess-9', turns: 4, chainLength: 4 });
  assert.equal(seen[0], chain[expected].provider);
  assert.equal(out.startIndex, expected);
});

test('guestChat throws with attempts when every backend fails', async () => {
  const err = await guestChat({
    messages: [{ role: 'user', content: 'hi' }],
    sessionId: null,
    chain,
    completeFn: async () => { throw new Error('boom'); },
    env: {},
  }).catch((e) => e);
  assert.match(err.message, /Guest chain exhausted/);
  assert.equal(err.attempts.length, 4);
  assert.ok(err.attempts.every((a) => a.ok === false));
  assert.equal(err.hint, null, 'a generic failure carries no special hint');

  const timeoutErr = await guestChat({
    messages: [{ role: 'user', content: 'hi' }],
    sessionId: null,
    chain,
    completeFn: async () => { throw new Error('Horde 403 (TimeoutIP): IP in timeout'); },
    env: {},
  }).catch((e) => e);
  assert.match(timeoutErr.hint, /timeout/i, 'a TimeoutIP exhaustion carries the hint');
});

test('guestChat skips the rest of a provider after a 403 TimeoutIP, still tries other providers', async () => {
  const messages = [{ role: 'user', content: 'hi' }];
  const calls = [];
  const multiHorde = [
    { id: 'qwen', provider: 'horde', label: 'horde qwen' },
    { id: 'gemma', provider: 'horde', label: 'horde gemma' },
    { id: 'kilo-free', provider: 'kilo', label: 'kilo' },
  ];
  const completeFn = async (model) => {
    calls.push(model.id);
    if (model.provider === 'horde') throw new Error('Horde 403 (TimeoutIP): Due to abuse prevention, your IP address has been put into timeout.');
    return { text: 'answered by kilo', toolCalls: [] };
  };
  const out = await guestChat({ messages, sessionId: null, chain: multiHorde, completeFn, env: {} });
  assert.equal(out.text, 'answered by kilo');
  assert.deepEqual(calls, ['qwen', 'kilo-free'], 'second Horde model is never called after the IP block');
  assert.equal(out.attempts.length, 3);
  assert.equal(out.attempts[0].ok, false);
  assert.equal(out.attempts[1].skipped, true, 'skipped attempt is flagged, not a failure');
  assert.equal(out.attempts[1].ok, false);
  assert.equal(out.attempts[1].latencyMs, 0, 'a skip costs no call time');
  assert.match(out.attempts[1].error, /skipped: horde denied this turn/);
  assert.equal(out.attempts[2].ok, true);
});

test('isProviderWideDenial matches only TimeoutIP, not plain 403s, timeouts, or 429s', () => {
  assert.equal(isProviderWideDenial(new Error('Horde 403 (TimeoutIP): IP in timeout')), true);
  assert.equal(isProviderWideDenial('timeoutip'), true);
  assert.equal(isProviderWideDenial(new Error('Horde 403')), false);
  assert.equal(isProviderWideDenial(new Error('fetch timed out')), false);
  assert.equal(isProviderWideDenial(new Error('429 rate limit')), false);
  assert.equal(isProviderWideDenial(null), false);
});

test('guestChat rejects an empty chain', async () => {
  const err = await guestChat({
    messages: [{ role: 'user', content: 'hi' }],
    sessionId: null,
    chain: [],
    completeFn: async () => ({ text: 'x', toolCalls: [] }),
    env: {},
  }).catch((e) => e);
  assert.match(err.message, /chain is empty/);
});

test('rate limiter allows up to the cap, then blocks with retry-after', () => {
  let now = 1_000_000;
  const limiter = createGuestRateLimiter({ windowMs: 600_000, max: 3, now: () => now });
  assert.equal(limiter.check('1.2.3.4').allowed, true);
  assert.equal(limiter.check('1.2.3.4').allowed, true);
  assert.equal(limiter.check('1.2.3.4').allowed, true);
  const blocked = limiter.check('1.2.3.4');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0 && blocked.retryAfterSeconds <= 600);
  assert.equal(limiter.check('5.6.7.8').allowed, true, 'other IPs are not affected');
  now += 600_001;
  assert.equal(limiter.check('1.2.3.4').allowed, true, 'the window expiring re-allows the IP');
});

test('veniceGuestEnabled needs the flag AND a key; either alone is not enough', () => {
  assert.equal(veniceGuestEnabled({ GUEST_VENICE_ENABLED: '1', VENICE_API_KEY: 'k' }), true);
  assert.equal(veniceGuestEnabled({ GUEST_VENICE_ENABLED: '1' }), false, 'flag without a key cannot spend anything');
  assert.equal(veniceGuestEnabled({ VENICE_API_KEY: 'k' }), false, 'a stray key alone must never open guest spending');
  assert.equal(veniceGuestEnabled({ GUEST_VENICE_ENABLED: '1', VENICE_API_KEY: '   ' }), false);
  assert.equal(veniceGuestEnabled({}), false);
});

test('veniceModel is the uncensored model, marked as needing a key', () => {
  const m = veniceModel();
  assert.equal(m.id, GUEST_VENICE_MODEL_ID);
  assert.equal(m.id, 'venice-uncensored-1-2');
  assert.equal(m.provider, 'venice');
  assert.equal(m.needsKey, true);
  assert.equal(m.free, false);
});

test('guestChain: Venice joins first only when opted in with a key', async () => {
  const deps = {
    fetchHordeLiveModels: async () => [{ id: 'w1', provider: 'horde', label: 'w1' }],
    fetchKiloModels: async () => [],
  };
  clearGuestChainCache();
  const enabled = await guestChain({ GUEST_VENICE_ENABLED: '1', VENICE_API_KEY: 'k' }, deps);
  assert.equal(enabled[0].provider, 'venice');
  assert.equal(enabled[0].id, 'venice-uncensored-1-2');
  assert.equal(enabled[1].provider, 'inferway');
  assert.equal(enabled[2].provider, 'horde');

  clearGuestChainCache();
  const off = await guestChain({}, deps);
  assert.ok(off.every((m) => m.provider !== 'venice'), 'default chain has no Venice');

  clearGuestChainCache();
  const flagOnly = await guestChain({ GUEST_VENICE_ENABLED: '1' }, deps);
  assert.ok(flagOnly.every((m) => m.provider !== 'venice'), 'flag without a key adds no Venice');

  clearGuestChainCache();
  const keyOnly = await guestChain({ VENICE_API_KEY: 'k' }, deps);
  assert.ok(keyOnly.every((m) => m.provider !== 'venice'), 'key without the flag adds no Venice');
});

test('guestChain cache is keyed on the Venice opt-in state', async () => {
  const deps = {
    fetchHordeLiveModels: async () => [],
    fetchKiloModels: async () => [],
  };
  clearGuestChainCache();
  const keyless = await guestChain({}, deps);
  assert.ok(keyless.every((m) => m.provider !== 'venice'));
  // Flipping the flag on must not serve the cached keyless chain.
  const withVenice = await guestChain({ GUEST_VENICE_ENABLED: '1', VENICE_API_KEY: 'k' }, deps);
  assert.equal(withVenice[0].provider, 'venice');
  // And flipping it back off must not serve a cached Venice chain.
  const keylessAgain = await guestChain({}, deps);
  assert.ok(keylessAgain.every((m) => m.provider !== 'venice'));
});

test('guestChat passes the Venice key only to the Venice attempt', async () => {
  const messages = [{ role: 'user', content: 'hi' }];
  const seenEnvs = [];
  const vChain = [
    { id: 'venice-uncensored-1-2', provider: 'venice', label: 'Venice', needsKey: true },
    { id: 'any', provider: 'horde', label: 'horde' },
  ];
  const out = await guestChat({
    messages,
    sessionId: null,
    chain: vChain,
    completeFn: async (model, _msgs, env) => {
      seenEnvs.push([model.provider, env]);
      if (model.provider === 'venice') throw new Error('Venice 402');
      return { text: 'hello from horde', toolCalls: [] };
    },
    env: {},
    veniceKey: 'sekrit',
  });
  assert.equal(out.text, 'hello from horde');
  assert.deepEqual(seenEnvs[0], ['venice', { VENICE_API_KEY: 'sekrit' }]);
  assert.deepEqual(seenEnvs[1], ['horde', {}], 'the keyless attempt gets no key');
});

test('guestChat skips a keyed rung with no key instead of calling it', async () => {
  const messages = [{ role: 'user', content: 'hi' }];
  const calls = [];
  const vChain = [
    { id: 'venice-uncensored-1-2', provider: 'venice', label: 'Venice', needsKey: true },
    { id: 'any', provider: 'horde', label: 'horde' },
  ];
  const out = await guestChat({
    messages,
    sessionId: null,
    chain: vChain,
    completeFn: async (model) => { calls.push(model.provider); return { text: 'ok', toolCalls: [] }; },
    env: {},
    veniceKey: null,
  });
  assert.equal(out.text, 'ok');
  assert.deepEqual(calls, ['horde'], 'the keyless Venice rung is never called');
  assert.equal(out.attempts[0].error, 'key not configured');
});
