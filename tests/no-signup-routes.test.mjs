import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROVIDERS, directModels, catalogueModels } from '../lib/models.mjs';
import { complete } from '../lib/agent.mjs';
import { buildFailoverPlan, completeWithFailover, chainFailureLines } from '../lib/failover.mjs';
import {
  NO_SIGNUP_ROUTES,
  isNoSignupProvider,
  reserveNoSignupCall,
  markNoSignupCapped,
  markNoSignupCooldown,
  shouldRestNoSignupOnError,
  isNoSignupTransientRateLimit,
  providerRestReason,
  resetNoSignupCaps,
  noSignupCapsSnapshot,
  isCloudflareChallenge,
} from '../lib/no-signup-routes.mjs';

async function withCapsFile(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-nosignup-'));
  const file = path.join(dir, 'caps.json');
  const prev = process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = file;
  try {
    return await fn({ file, env: { ...process.env, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: file } });
  } finally {
    if (prev === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
    else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = prev;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function routeModels() {
  const all = directModels(process.env);
  const ab = all.find((m) => m.provider === 'abliteratedai' && m.id === 'deepseek-v4.1-flash-abliterated');
  const af = all.find((m) => m.provider === 'apiaifree');
  const gx = all.find((m) => m.provider === 'grexlabs' && m.id === 'zhipu/glm-5.3:free');
  const ov = all.find((m) => m.provider === 'ovh' && m.id === 'DeepSeek-V4.1-Flash-1017');
  assert.ok(ab && af && gx && ov, 'all four no-signup routes are in directModels');
  return { ab, af, gx, ov };
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}/v1/chat/completions`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('no-signup routes are registered, keyless and ordered main/bonus/fallback', () => {
  for (const provider of ['abliteratedai', 'apiaifree', 'grexlabs', 'ovh']) {
    assert.ok(PROVIDERS[provider], `${provider} provider exists`);
    assert.ok(isNoSignupProvider(provider));
  }
  assert.equal(PROVIDERS.abliteratedai.publicBearer, 'sk-public-abliterated-trial');
  assert.equal(PROVIDERS.abliteratedai.envKey, null);
  assert.equal(PROVIDERS.apiaifree.url, 'https://api.apiaifree.com/v1/chat/completions');
  assert.equal(PROVIDERS.apiaifree.altUrl, undefined, 'apisfreellm.com is a separate provider, not an apiaifree alternate');
  assert.equal(PROVIDERS.apisfreellm.url, 'https://api.apisfreellm.com/v1/chat/completions');
  assert.equal(PROVIDERS.apiaifree.envKey, null);
  assert.equal(PROVIDERS.grexlabs.fallbackOnly, true);
  assert.equal(PROVIDERS.grexlabs.envKey, null);
  assert.equal(PROVIDERS.ovh.baseUrl, 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1');
  assert.equal(PROVIDERS.ovh.url, 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions');
  assert.equal(PROVIDERS.ovh.auth, 'none');
  assert.equal(PROVIDERS.ovh.envKey, null);
  assert.equal(PROVIDERS.ovh.fallbackOnly, true);
  assert.deepEqual(PROVIDERS.ovh.models.map((m) => m.id), [
    'DeepSeek-V4.1-Flash-1017', 'Qwen3.5-397B-A17B', 'Qwen3.5-9B', 'gpt-oss-120b', 'Meta-Llama-3_3-70B-Instruct',
  ]);
  assert.deepEqual(PROVIDERS.abliteratedai.models.map((m) => m.id), [
    'deepseek-v4.1-flash-abliterated', 'glm-5.3-flash-abliterated',
  ]);
  assert.deepEqual(PROVIDERS.apiaifree.models.map((m) => m.id), ['free-ai']);
  assert.deepEqual(PROVIDERS.grexlabs.models.map((m) => m.id), [
    'zhipu/glm-5.3:free', 'deepseek/deepseek-v4:free', 'auto:free',
  ]);
  assert.equal(NO_SIGNUP_ROUTES.abliteratedai.dailyRequests, 20);
  assert.equal(NO_SIGNUP_ROUTES.apiaifree.dailyRequests, 10_000);
  assert.equal(NO_SIGNUP_ROUTES.apiaifree.dailyTokens, 10_000_000);
  assert.equal(NO_SIGNUP_ROUTES.grexlabs.dailyRequests, 100);
  assert.equal(NO_SIGNUP_ROUTES.grexlabs.perMinute, 60);
  assert.equal(NO_SIGNUP_ROUTES.ovh.dailyRequests, null);
  assert.equal(NO_SIGNUP_ROUTES.ovh.perMinute, 2);
  assert.equal(NO_SIGNUP_ROUTES.ovh.maxPayloadBytes, 2 * 1024 * 1024);

  const models = directModels({});
  for (const id of ['deepseek-v4.1-flash-abliterated', 'glm-5.3-flash-abliterated', 'free-ai', 'zhipu/glm-5.3:free', 'deepseek/deepseek-v4:free', 'auto:free', 'DeepSeek-V4.1-Flash-1017', 'Qwen3.5-397B-A17B', 'Qwen3.5-9B', 'gpt-oss-120b', 'Meta-Llama-3_3-70B-Instruct']) {
    assert.ok(models.some((m) => m.id === id), `directModels has ${id}`);
  }
  const catalog = catalogueModels({});
  assert.ok(catalog.find((m) => m.provider === 'abliteratedai')?.available);
  assert.ok(catalog.find((m) => m.provider === 'apiaifree')?.available);
  assert.ok(catalog.find((m) => m.provider === 'grexlabs')?.available);
  assert.ok(catalog.find((m) => m.provider === 'ovh')?.available);

  const { ab, af, gx, ov } = routeModels();
  assert.deepEqual(buildFailoverPlan([gx, ab, af]).map((m) => m.provider), ['abliteratedai', 'grexlabs', 'apiaifree']);
  assert.deepEqual(buildFailoverPlan([ov, gx, ab, af]).map((m) => m.provider), ['abliteratedai', 'grexlabs', 'ovh', 'apiaifree']);
});

test('AbliteratedAI sends the fixed public trial bearer; APIsFreeLLM sends no auth', async () => {
  await withCapsFile(async ({ env }) => {
    const { ab, af } = routeModels();
    const seen = [];
    await withServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        seen.push({ url: req.url, auth: req.headers.authorization || null, body: JSON.parse(body || '{}') });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { total_tokens: 3 } }));
      });
    }, async (url) => {
      const envNoKeys = { ...env, ABLITERATEDAI_API_KEY: 'user-should-not-be-used' };
      const r1 = await complete({ ...ab, url }, [{ role: 'user', content: 'hi' }], envNoKeys, [], { stream: false });
      assert.equal(r1.text, 'ok');
      const r2 = await complete({ ...af, url }, [{ role: 'user', content: 'hi' }], envNoKeys, [], { stream: false });
      assert.equal(r2.text, 'ok');
    });
    assert.equal(seen[0].body.model, 'deepseek-v4.1-flash-abliterated');
    assert.equal(seen[0].auth, 'Bearer sk-public-abliterated-trial');
    assert.equal(seen[1].body.model, 'free-ai');
    assert.equal(seen[1].auth, null);
  });
});

test('GrexLabs Cloudflare challenge page is a clear route failure, not a crash', async () => {
  await withCapsFile(async ({ env }) => {
    const { gx } = routeModels();
    assert.equal(isCloudflareChallenge(403, '<!doctype html><title>Just a moment...</title><div id="cf-chl-widget"></div>'), true);
    assert.equal(isCloudflareChallenge(200, '<html><body>Attention Required! | Cloudflare</body></html>'), true);
    assert.equal(isCloudflareChallenge(200, '{"choices":[]}'), false);
    await withServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(403, { 'content-type': 'text/html' });
        res.end('<!doctype html><html><head><title>Just a moment...</title></head><body>cf-chl-widget</body></html>');
      });
    }, async (url) => {
      await assert.rejects(
        () => complete({ ...gx, url }, [{ role: 'user', content: 'hi' }], env, [], { stream: false }),
        (err) => {
          assert.equal(err.code, 'CLOUDFLARE_CHALLENGE');
          assert.match(err.message, /Cloudflare challenge page/i);
          return true;
        },
      );
    });
    await withServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><html><head><title>Just a moment...</title></head><body>cf-chl-widget</body></html>');
      });
    }, async (url) => {
      await assert.rejects(
        () => complete({ ...gx, url }, [{ role: 'user', content: 'hi' }], env, [], { stream: false }),
        /Cloudflare challenge page/i,
      );
    });
  });
});

test('AbliteratedAI daily cap counts 20 requests then rests and fails over; reset at UTC midnight', async () => {
  await withCapsFile(async () => {
    const { ab, af } = routeModels();
    let abCalls = 0;
    let afCalls = 0;
    for (let i = 0; i < 20; i++) {
      const out = await completeWithFailover([ab, af], [{ role: 'user', content: 'hi' }], async (m) => {
        if (m.provider === 'abliteratedai') { abCalls += 1; return { text: 'from ab', toolCalls: [] }; }
        afCalls += 1;
        return { text: 'from af', toolCalls: [] };
      }, null, { seatFirst: ab });
      assert.equal(out.model.provider, 'abliteratedai');
    }
    assert.equal(abCalls, 20);
    assert.equal(afCalls, 0);
    const out21 = await completeWithFailover([ab, af], [{ role: 'user', content: 'hi' }], async (m) => {
      if (m.provider === 'abliteratedai') { abCalls += 1; return { text: 'from ab', toolCalls: [] }; }
      afCalls += 1;
      return { text: 'from af', toolCalls: [] };
    }, null, { seatFirst: ab });
    assert.equal(out21.model.provider, 'apiaifree');
    assert.equal(abCalls, 20, 'capped route was not called on request 21');
    assert.equal(afCalls, 1);
    const snap = await noSignupCapsSnapshot({ env: process.env });
    const row = snap.find((r) => r.provider === 'abliteratedai');
    assert.equal(row.requests, 20);
    assert.equal(row.capped, true);

    // Next UTC day resets the counter and allows the bonus route again.
    const now = new Date();
    const tomorrow = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 5);
    const nextDay = await reserveNoSignupCall('abliteratedai', { env: process.env, now: tomorrow });
    assert.equal(nextDay.ok, true);
    assert.equal(nextDay.requests, 1);
  });
});

test('GrexLabs daily and 60/minute caps count without one request over the limit', async () => {
  await withCapsFile(async () => {
    const start = Date.UTC(2026, 11, 27, 12, 0, 0);
    let allowed = 0;
    for (let i = 0; i < 100; i++) {
      // 2s spacing keeps every minute window under 60 while exercising the 100/day cap.
      const r = await reserveNoSignupCall('grexlabs', { env: process.env, now: start + i * 2000 });
      if (r.ok) allowed += 1;
      assert.equal(r.ok, true, `request ${i + 1} allowed`);
    }
    assert.equal(allowed, 100);
    const capped = await reserveNoSignupCall('grexlabs', { env: process.env, now: start + 100 * 2000 });
    assert.equal(capped.ok, false);
    assert.equal(capped.capped, true);
    assert.match(capped.reason, /daily limit reached/i);
    assert.match(capped.reason, /00:00 UTC/);

    // The 60/minute window is separate and does not spend the daily count.
    await withCapsFile(async () => {
      const t = Date.UTC(2026, 11, 27, 8, 0, 0);
      for (let i = 0; i < 60; i++) {
        const r = await reserveNoSignupCall('grexlabs', { env: process.env, now: t + i });
        assert.equal(r.ok, true);
      }
      const pace = await reserveNoSignupCall('grexlabs', { env: process.env, now: t + 100 });
      assert.equal(pace.ok, false);
      assert.equal(pace.rateLimited, true);
      assert.equal(pace.capped, false);
      const afterMinute = await reserveNoSignupCall('grexlabs', { env: process.env, now: t + 61_000 });
      assert.equal(afterMinute.ok, true);
    });
  });
});

test('provider 429/verification rests the route for the day; failover moves to the next route', async () => {
  await withCapsFile(async () => {
    const { ab, af } = routeModels();
    const calls = [];
    const out = await completeWithFailover([ab, af], [{ role: 'user', content: 'hi' }], async (m) => {
      calls.push(m.provider);
      if (m.provider === 'abliteratedai') {
        const err = new Error('AbliteratedAI 429: verification required');
        err.status = 429;
        throw err;
      }
      return { text: 'af answer', toolCalls: [] };
    }, null, { seatFirst: ab });
    assert.deepEqual(calls, ['abliteratedai', 'apiaifree']);
    assert.equal(out.model.provider, 'apiaifree');
    const snap = await noSignupCapsSnapshot({ env: process.env });
    assert.equal(snap.find((r) => r.provider === 'abliteratedai').capped, true);

    // A later walk skips the rested route entirely.
    const calls2 = [];
    const out2 = await completeWithFailover([ab, af], [{ role: 'user', content: 'hi' }], async (m) => {
      calls2.push(m.provider);
      return { text: 'af answer', toolCalls: [] };
    }, null, { seatFirst: ab });
    assert.deepEqual(calls2, ['apiaifree']);
    assert.equal(out2.model.provider, 'apiaifree');
  });
});

test('Cloudflare challenge on GrexLabs fails over to another route and leaves it uncapped for retry', async () => {
  await withCapsFile(async () => {
    const { ab, gx } = routeModels();
    const calls = [];
    const out = await completeWithFailover([gx, ab], [{ role: 'user', content: 'hi' }], async (m) => {
      calls.push(m.provider);
      if (m.provider === 'grexlabs') {
        const err = new Error('GrexLabs returned a Cloudflare challenge page (HTTP 403) instead of a model answer.');
        err.status = 403;
        err.cloudflareChallenge = true;
        err.code = 'CLOUDFLARE_CHALLENGE';
        throw err;
      }
      return { text: 'ab answer', toolCalls: [] };
    }, null, { seatFirst: gx });
    assert.deepEqual(calls, ['grexlabs', 'abliteratedai']);
    assert.equal(out.model.provider, 'abliteratedai');
    const snap = await noSignupCapsSnapshot({ env: process.env });
    assert.equal(snap.find((r) => r.provider === 'grexlabs').capped, false);
  });
});

test('plain-language line names every route tried and why when every route is out', async () => {
  await withCapsFile(async () => {
    const { ab, af, gx } = routeModels();
    const calls = [];
    let caught = null;
    try {
      await completeWithFailover([ab, af, gx], [{ role: 'user', content: 'hi' }], async (m) => {
        calls.push(m.provider);
        if (m.provider === 'abliteratedai') {
          const err = new Error('AbliteratedAI 429: rate limit'); err.status = 429; throw err;
        }
        if (m.provider === 'apiaifree') {
          const err = new Error('APIsFreeLLM 429: too many requests'); err.status = 429; throw err;
        }
        const err = new Error('GrexLabs returned a Cloudflare challenge page (HTTP 403) instead of a model answer.');
        err.status = 403; err.cloudflareChallenge = true; throw err;
      });
    } catch (err) { caught = err; }
    assert.ok(caught);
    assert.deepEqual(calls, ['abliteratedai', 'grexlabs', 'apiaifree'], 'each route tried once, no transient retry');
    const text = chainFailureLines(caught).join('\n');
    assert.match(text, /All free routes are out right now/);
    assert.match(text, /APIsFreeLLM/);
    assert.match(text, /AbliteratedAI/);
    assert.match(text, /GrexLabs/);
    assert.match(text, /rate-limited/);
    assert.match(text, /Cloudflare challenge page/);
    assert.doesNotMatch(text, /daily limit reached/);
    assert.doesNotMatch(text, /00:00 UTC/);
  });
});

test('transient 429 rests a no-signup route for a short cooldown, not the UTC day', async () => {
  await withCapsFile(async ({ env }) => {
    const { af, ab } = routeModels();
    assert.equal(shouldRestNoSignupOnError('apiaifree', { status: 429, message: '429 too many requests' }), false);
    assert.equal(shouldRestNoSignupOnError('apiaifree', { status: 429, message: 'daily limit reached (HTTP 429)' }), true);
    assert.equal(shouldRestNoSignupOnError('abliteratedai', { status: 429, message: 'verification required' }), true);
    assert.equal(isNoSignupTransientRateLimit('apiaifree', { status: 429, message: '429 too many requests' }), true);
    assert.equal(isNoSignupTransientRateLimit('apiaifree', { status: 429, message: 'daily limit reached' }), false);
    assert.match(providerRestReason('apiaifree', { status: 429, message: '429 too many requests' }), /rate-limited.*try again shortly/);
    assert.match(providerRestReason('apiaifree', { status: 429, message: 'daily limit reached' }), /daily limit reached/);
    const calls = [];
    const out = await completeWithFailover([af, ab], [{ role: 'user', content: 'hi' }], async (m) => {
      calls.push(m.provider);
      if (m.provider === 'apiaifree') {
        const err = new Error('APIsFreeLLM 429: too many requests');
        err.status = 429;
        throw err;
      }
      return { text: 'from ab', toolCalls: [] };
    }, null, { seatFirst: af, noSignupEnv: env });
    assert.deepEqual(calls, ['apiaifree', 'abliteratedai']);
    assert.equal(out.model.provider, 'abliteratedai');
    const snap = await noSignupCapsSnapshot({ env });
    const row = snap.find((r) => r.provider === 'apiaifree');
    assert.equal(row.requests, 1);
    assert.equal(row.capped, false, 'transient 429 never sets the daily cap');
    assert.equal(row.coolingDown, true);
    assert.doesNotMatch(String(row.reason || ''), /daily/i);
    const parked = await reserveNoSignupCall('apiaifree', { env });
    assert.equal(parked.ok, false);
    assert.equal(parked.capped, false);
    assert.equal(parked.rateLimited, true);
    const after = await reserveNoSignupCall('apiaifree', { env, now: Date.now() + 120_000 });
    assert.equal(after.ok, true, 'route reopens after the short cooldown');
  });
});

test('OVH AI Endpoints is keyless, last fallback, 2/min with 2 MB payload and short 429 cooldown', async () => {
  await withCapsFile(async ({ env }) => {
    const { ab, ov } = routeModels();
    // No auth header even when a stray env key exists; plain chat works.
    const seen = [];
    await withServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        seen.push({ auth: req.headers.authorization || null, body: JSON.parse(body || '{}') });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { total_tokens: 3 } }));
      });
    }, async (url) => {
      const inline = await complete({ ...ov, url }, [{ role: 'user', content: 'hi' }],
        { ...env, OVH_API_KEY: 'user-should-not-be-used' }, [], { stream: false });
      assert.equal(inline.text, 'ok');
    });
    assert.equal(seen[0].auth, null, 'no auth header on OVH');
    assert.equal(seen[0].body.model, 'DeepSeek-V4.1-Flash-1017');

    // 2 requests/minute per IP; the third is a short rate limit, not a day cap.
    await withCapsFile(async () => {
      const t = Date.UTC(2026, 11, 28, 12, 0, 0);
      assert.equal((await reserveNoSignupCall('ovh', { env: process.env, now: t })).ok, true);
      assert.equal((await reserveNoSignupCall('ovh', { env: process.env, now: t + 1000 })).ok, true);
      const third = await reserveNoSignupCall('ovh', { env: process.env, now: t + 2000 });
      assert.equal(third.ok, false);
      assert.equal(third.rateLimited, true);
      assert.equal(third.capped, false);
      assert.equal((await reserveNoSignupCall('ovh', { env: process.env, now: t + 60_500 })).ok, true);
      // 2 MB payload limit throws before any request leaves.
      let hits = 0;
      await withServer((req, res) => {
        hits += 1;
        req.resume();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
      }, async (url) => {
        await assert.rejects(
          () => complete({ ...ov, url }, [{ role: 'user', content: 'x'.repeat(2.2 * 1024 * 1024) }], process.env, [], { stream: false }),
          /2 MB payload limit/,
        );
      });
      assert.equal(hits, 0, 'oversize OVH payload never sent');
    });

    // A 429 puts OVH in a short cooldown and failover moves on, not a day cap.
    // Pacing itself is covered in the round-2 test; avoid a real 31s wait here.
    env.TERMUX_CODE_OVH_PACE_MS = '0';
    const calls = [];
    const out = await completeWithFailover([ov, ab], [{ role: 'user', content: 'hi' }], async (m) => {
      calls.push(m.provider);
      if (m.provider === 'ovh') {
        const err = new Error('OVH AI Endpoints 429: Too Many Requests');
        err.status = 429;
        throw err;
      }
      return { text: 'from ab', toolCalls: [] };
    }, null, { seatFirst: ov, noSignupEnv: env });
    assert.deepEqual(calls, ['ovh', 'abliteratedai']);
    assert.equal(out.model.provider, 'abliteratedai');
    const row = (await noSignupCapsSnapshot({ env })).find((r) => r.provider === 'ovh');
    assert.equal(row.capped, false, 'OVH 429 never sets a daily cap');
    assert.equal(row.coolingDown, true);
    assert.doesNotMatch(String(row.reason || ''), /daily/i);
  });
});

test('all routes at their local daily caps say all free routes are out without calling any provider', async () => {
  await withCapsFile(async () => {
    const { ab, af, gx } = routeModels();
    await markNoSignupCapped('abliteratedai', { reason: 'daily limit reached (20 requests per UTC day; resets 00:00 UTC)' });
    await markNoSignupCapped('apiaifree', { reason: 'daily token limit reached (10,000,000 tokens per UTC day; resets 00:00 UTC)' });
    await markNoSignupCapped('grexlabs', { reason: 'daily limit reached (100 requests per UTC day; resets 00:00 UTC)' });
    let called = 0;
    let caught = null;
    try {
      await completeWithFailover([ab, af, gx], [{ role: 'user', content: 'hi' }], async () => {
        called += 1;
        return { text: 'should not happen', toolCalls: [] };
      });
    } catch (err) { caught = err; }
    assert.ok(caught);
    assert.equal(called, 0);
    const text = chainFailureLines(caught).join('\n');
    assert.match(text, /All free routes are out right now/);
    assert.match(text, /APIsFreeLLM/);
    assert.match(text, /token limit reached/);
    assert.match(text, /GrexLabs/);
    assert.match(text, /AbliteratedAI/);
  });
});
