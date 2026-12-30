import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROVIDERS, directModels, catalogueModels } from '../lib/models.mjs';
import { complete, normalizeRouteReplyText } from '../lib/agent.mjs';
import { completeWithFailover, isBlankReply } from '../lib/failover.mjs';
import { FREE_ROUTE_ORDER_LINE, modelInfoLines } from '../lib/model-info.mjs';
import {
  NO_SIGNUP_ROUTES,
  noSignupCapsSnapshot,
  resetNoSignupCaps,
} from '../lib/no-signup-routes.mjs';

async function withCapsFile(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-uncensored-'));
  const file = path.join(dir, 'caps.json');
  const prev = process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = file;
  try {
    await resetNoSignupCaps({ env: { ...process.env, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: file } }).catch(() => {});
    return await fn({ env: { ...process.env, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: file } });
  } finally {
    if (prev === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
    else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = prev;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function routeModels() {
  const all = directModels({});
  const abDeep = all.find((m) => m.provider === 'abliteratedai' && m.id === 'deepseek-v4.1-flash-abliterated');
  const abGlm = all.find((m) => m.provider === 'abliteratedai' && m.id === 'glm-5.3-flash-abliterated');
  const af = all.find((m) => m.provider === 'apiaifree');
  const gx = all.find((m) => m.provider === 'grexlabs' && m.id === 'zhipu/glm-5.3:free');
  const ov = all.find((m) => m.provider === 'ovh' && m.id === 'DeepSeek-V4.1-Flash-1017');
  assert.ok(abDeep && abGlm && af && gx && ov);
  return { abDeep, abGlm, af, gx, ov };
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

const okJson = (message = { content: 'ok' }) => JSON.stringify({
  choices: [{ message, finish_reason: 'stop' }],
  usage: { total_tokens: 4 },
});

test('reasoning-only reply counts as a real reply for uncensored DeepSeek/GLM (stream and non-stream)', async () => {
  await withCapsFile(async ({ env }) => {
    const { abDeep, abGlm } = routeModels();
    const bodies = [];
    await withServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        bodies.push(JSON.parse(body || '{}'));
        if (bodies.at(-1)?.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Reasoning only stream answer' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(okJson({ content: '', reasoning_content: 'Reasoning only answer' }));
      });
    }, async (url) => {
      const nonStream = await complete({ ...abDeep, url }, [{ role: 'user', content: 'hi' }], env, [], { stream: false });
      assert.equal(nonStream.text, 'Reasoning only answer');
      assert.equal(isBlankReply(nonStream), false, 'reasoning-only is not a blank reply');
      const streamed = await complete({ ...abGlm, url }, [{ role: 'user', content: 'hi' }], env, [], { stream: true });
      assert.equal(streamed.text, 'Reasoning only stream answer');
      assert.equal(isBlankReply(streamed), false, 'streamed reasoning-only is not a blank reply');
    });
    assert.equal(bodies[0].model, 'deepseek-v4.1-flash-abliterated');
    assert.equal(bodies[1].model, 'glm-5.3-flash-abliterated');
  });
});

test('empty reply retries once on the same route before any failover', async () => {
  await withCapsFile(async ({ env }) => {
    const { abDeep, abGlm, af } = routeModels();
    const calls = [];
    const out = await completeWithFailover([abDeep, abGlm, af], [{ role: 'user', content: 'hi' }], async (m) => {
      calls.push(m.provider);
      if (m.provider === 'abliteratedai' && calls.filter((p) => p === 'abliteratedai').length === 1) {
        return { text: '   ', toolCalls: [] };
      }
      return { text: 'real answer', toolCalls: [] };
    }, null, { seatFirst: abDeep, noSignupEnv: env });
    assert.deepEqual(calls, ['abliteratedai', 'abliteratedai'], 'same route retried exactly once; no failover');
    assert.equal(out.model.provider, 'abliteratedai');
    assert.equal(out.reply.text, 'real answer');

    // If both asks are blank, it then walks to the next route.
    await resetNoSignupCaps({ env });
    const calls2 = [];
    const out2 = await completeWithFailover([abDeep, af], [{ role: 'user', content: 'hi' }], async (m) => {
      calls2.push(m.provider);
      if (m.provider === 'abliteratedai') return { text: '', toolCalls: [] };
      return { text: 'from fallback', toolCalls: [] };
    }, null, { seatFirst: abDeep, noSignupEnv: env });
    assert.deepEqual(calls2, ['abliteratedai', 'abliteratedai', 'apiaifree']);
    assert.equal(out2.model.provider, 'apiaifree');
    assert.equal(out2.reply.text, 'from fallback');
  });
});

test('a 429 gives a short cooldown using Retry-After and fails over, never a day cap', async () => {
  await withCapsFile(async ({ env }) => {
    const { abDeep, af } = routeModels();
    let abHits = 0;
    let afHits = 0;
    await withServer((req, res) => {
      abHits += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '2' });
        res.end(JSON.stringify({ error: { message: 'quota rate limit, try again shortly' } }));
      });
    }, async (abUrl) => {
      await withServer((req, res) => {
        afHits += 1;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(okJson({ content: 'fallback answered' }));
        });
      }, async (afUrl) => {
        const out = await completeWithFailover(
          [{ ...abDeep, url: abUrl }, { ...af, url: afUrl }],
          [{ role: 'user', content: 'hi' }],
          (m, msgs) => complete(m, msgs, env, [], { stream: false }),
          null,
          { seatFirst: abDeep, noSignupEnv: env },
        );
        assert.equal(abHits, 1, '429 is not retried on the same free route');
        assert.equal(afHits, 1, 'failover route answered');
        assert.equal(out.model.provider, 'apiaifree');
        assert.equal(out.reply.text, 'fallback answered');
      });
    });
    if (abHits !== 1 || afHits !== 1) return;
    const row = (await noSignupCapsSnapshot({ env })).find((r) => r.provider === 'abliteratedai');
    assert.equal(row.capped, false, 'plain 429/quota reply never rests the day');
    assert.equal(row.coolingDown, true, 'short cooldown applied');
    assert.doesNotMatch(String(row.reason || ''), /daily limit|free uncensored pool is out/i);
    assert.match(String(row.reason || ''), /rate-limited|try again shortly/i);

    // A clear daily cap says plainly that the free uncensored pool is out until 00:00 UTC.
    await resetNoSignupCaps({ env });
    const capOut = await completeWithFailover([abDeep], [{ role: 'user', content: 'hi' }], async () => {
      const err = new Error('AbliteratedAI 429: daily limit reached (20 requests per UTC day)');
      err.status = 429;
      throw err;
    }, null, { seatFirst: abDeep, noSignupEnv: env }).catch((err) => err);
    assert.ok(capOut instanceof Error);
    assert.match(capOut.message, /free uncensored pool is out for now/i);
    assert.match(capOut.message, /00:00 UTC/);
  });
});

test('model list shows both uncensored DeepSeek and GLM routes first, clearly marked', () => {
  const all = directModels({});
  const ab = all.filter((m) => m.provider === 'abliteratedai');
  assert.deepEqual(ab.map((m) => m.id), ['deepseek-v4.1-flash-abliterated', 'glm-5.3-flash-abliterated']);
  assert.ok(all.slice(0, 2).every((m) => m.provider === 'abliteratedai'), 'tried early in the model list');
  assert.match(ab[0].label, /DeepSeek.*Uncensored/i);
  assert.match(ab[1].label, /GLM.*Uncensored/i);
  for (const m of ab) {
    assert.equal(m.noSignup, true);
    assert.equal(m.tools, false);
    assert.match(m.label, /Uncensored/);
  }
  const catalog = catalogueModels({});
  assert.ok(catalog.find((m) => m.provider === 'abliteratedai' && m.id === 'deepseek-v4.1-flash-abliterated')?.available);
  assert.ok(catalog.find((m) => m.provider === 'abliteratedai' && m.id === 'glm-5.3-flash-abliterated')?.available);
  const info = modelInfoLines(ab[0]).join('\n');
  assert.match(info, /AbliteratedAI uncensored DeepSeek\/GLM/);
  assert.match(info, /AI Horde uncensored/);
  assert.match(info, /OVH AI Endpoints standard \(last fallback\)/);
  assert.match(FREE_ROUTE_ORDER_LINE, /GrexLabs standard/);
});

test('no user key is asked or used for AbliteratedAI; fixed public trial bearer only', async () => {
  await withCapsFile(async ({ env }) => {
    const { abDeep, abGlm } = routeModels();
    assert.equal(PROVIDERS.abliteratedai.publicBearer, 'sk-public-abliterated-trial');
    assert.equal(PROVIDERS.abliteratedai.envKey, null);
    assert.equal(NO_SIGNUP_ROUTES.abliteratedai.publicBearer, 'sk-public-abliterated-trial');
    assert.equal(NO_SIGNUP_ROUTES.abliteratedai.publicTrial, true);
    assert.equal(PROVIDERS.abliteratedai.envKey, null);
    const auths = [];
    await withServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        auths.push(req.headers.authorization || null);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(okJson({ content: 'ok' }));
      });
    }, async (url) => {
      const envWithUserKey = { ...env, ABLITERATEDAI_API_KEY: 'user-key-must-not-be-used' };
      await complete({ ...abDeep, url }, [{ role: 'user', content: 'hi' }], envWithUserKey, [], { stream: false });
      await complete({ ...abGlm, url }, [{ role: 'user', content: 'hi' }], envWithUserKey, [], { stream: false });
    });
    assert.deepEqual(auths, ['Bearer sk-public-abliterated-trial', 'Bearer sk-public-abliterated-trial']);
  });
});

test('free DeepSeek/GLM routes retry one 5xx or network drop with short backoff, and use a bounded connect timeout', async () => {
  await withCapsFile(async ({ env }) => {
    const { abDeep, abGlm, gx, ov } = routeModels();
    // 500 then 200 on the same route.
    let hits = 0;
    await withServer((req, res) => {
      hits += 1;
      req.resume();
      req.on('end', () => {
        if (hits === 1) {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end('temporary overload');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(okJson({ content: 'after retry' }));
      });
    }, async (url) => {
      const out = await complete({ ...abDeep, url }, [{ role: 'user', content: 'hi' }], env, [], { stream: false });
      assert.equal(out.text, 'after retry');
    });
    assert.equal(hits, 2, '5xx retried exactly once');

    // Dropped socket then 200 on the same route.
    let drops = 0;
    await withServer((req, res) => {
      drops += 1;
      req.resume();
      req.on('end', () => {
        if (drops === 1) {
          req.socket.destroy();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(okJson({ content: 'after drop retry' }));
      });
    }, async (url) => {
      const out = await complete({ ...abGlm, url }, [{ role: 'user', content: 'hi' }], env, [], { stream: false });
      assert.equal(out.text, 'after drop retry');
    });
    assert.equal(drops, 2, 'network drop retried exactly once');

    // Connect timeout is short (never the 90s default) and still bounded.
    let silentHits = 0;
    const sockets = new Set();
    const server = http.createServer((req) => { silentHits += 1; req.resume(); });
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const timeoutEnv = { ...env, TERMUX_CODE_CONNECT_TIMEOUT_MS: '200', TERMUX_CODE_RETRY_BASE_MS: '10', TERMUX_CODE_RETRY_MAX_MS: '50' };
    try {
      const started = Date.now();
      for (const model of [{ ...gx, url: `http://127.0.0.1:${port}/v1/chat/completions` }, { ...ov, url: `http://127.0.0.1:${port}/v1/chat/completions` }]) {
        await assert.rejects(
          () => complete(model, [{ role: 'user', content: 'hi' }], timeoutEnv, [], { stream: false }),
          /timed out/i,
        );
      }
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 1500, `short connect timeout bounded each route (elapsed ${elapsed}ms)`);
      assert.equal(silentHits, 4, 'each timeout retried once (2 attempts per route)');
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

test('tolerant parsing trims stray outer fences, leading model name and extra blank lines without cutting tasks', () => {
  const model = { id: 'deepseek-v4.1-flash-abliterated', provider: 'abliteratedai' };
  const fenced = '```markdown\n\n\nAnswer line\n\n\n- item one\n- item two\n```';
  assert.equal(normalizeRouteReplyText(fenced, model), 'Answer line\n\n- item one\n- item two');
  assert.equal(
    normalizeRouteReplyText('deepseek-v4.1-flash-abliterated: Here is the fix', model),
    'Here is the fix',
  );
  const taskReply = 'Steps:\n\n```js\nexport const x = 1;\n```\n\n- keep this list\n- and this item\n\n```bash\nnpm test\n```';
  assert.equal(normalizeRouteReplyText(taskReply, model), taskReply, 'task reply with lists/code blocks is not cut');
});
