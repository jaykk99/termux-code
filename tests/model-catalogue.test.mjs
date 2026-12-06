import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { catalogueModels, directModels, resolveModel, capabilities } from '../lib/models.mjs';
import { complete } from '../lib/agent.mjs';

const FREE_DEEPSEEK = 'dealignai-deepseek-v4.1-flash-uncensored-fp8:free';

describe('DeepSeek V4.1 model catalogue', () => {
  it('registers the free DeepSeek entry with its free endpoint and capabilities', () => {
    const m = catalogueModels({}).find((x) => x.id === FREE_DEEPSEEK);
    assert.ok(m, 'free DeepSeek entry is registered');
    assert.equal(m.url, 'https://api.oneaiapikey.com/v1/chat/completions');
    assert.equal(m.free, true);
    assert.equal(m.ctx, 1_000_000);
    assert.equal(m.tools, true);
    assert.deepEqual(m.reasoning, ['low', 'medium', 'high']);
    assert.equal(m.envKey, 'ONEAI_API_KEY');
    assert.equal(m.available, false);
    assert.equal(m.missingKey, 'ONEAI_API_KEY');
    assert.match(m.quota, /100 requests/);
  });

  it('marks the entry ready only when its own key is set', () => {
    const off = catalogueModels({}).find((x) => x.id === FREE_DEEPSEEK);
    const on = catalogueModels({ ONEAI_API_KEY: 'k' }).find((x) => x.id === FREE_DEEPSEEK);
    assert.equal(off.available, false);
    assert.equal(on.available, true);
    assert.equal(on.missingKey, null);
  });

  it('registers the Chutes and OpenUncensored alternates, including stock 1017', () => {
    const cat = catalogueModels({ CHUTES_API_KEY: 'k', OPENUNCENSORED_API_KEY: 'k' }, { includeStock: true });
    const chutes = cat.find((m) => m.provider === 'chutes' && m.id === 'dealignai/DeepSeek-V4.1-Flash-1017-UNCENSORED-TEE');
    const stock = cat.find((m) => m.provider === 'chutes' && m.id === 'deepseek-ai/DeepSeek-V4.1-Flash-1017');
    const open = cat.find((m) => m.provider === 'openuncensored' && m.id === 'deepseek-v4.1-flash-1017-uncensored');
    assert.equal(chutes.url, 'https://llm.chutes.ai/v1/chat/completions');
    assert.equal(chutes.images, true);
    assert.equal(stock.available, true);
    assert.deepEqual(stock.reasoning, ['low', 'medium', 'high']);
    assert.equal(open.url, 'https://api.openuncensored.com/v1/chat/completions');
  });

  it('gates the paid providers until their key is present', () => {
    const bare = directModels({});
    const keyed = directModels({ ONEAI_API_KEY: 'a', CHUTES_API_KEY: 'b', OPENUNCENSORED_API_KEY: 'c' });
    assert.ok(!bare.some((m) => m.provider === 'oneai'));
    assert.ok(keyed.some((m) => m.id === FREE_DEEPSEEK));
    assert.ok(keyed.some((m) => m.provider === 'chutes'));
    assert.ok(keyed.some((m) => m.provider === 'openuncensored'));
  });

  it('resolves the stock entry to its base URL and rejects an aligned model', async () => {
    const stock = await resolveModel(
      { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', provider: 'chutes', source: 'direct' },
      { CHUTES_API_KEY: 'k' },
      { includeStock: true },
    );
    assert.equal(stock.url, 'https://llm.chutes.ai/v1/chat/completions');
    assert.equal(stock.tools, true);
    assert.equal(await resolveModel({ id: 'gpt-4o', provider: 'openai', source: 'direct' }, {}), null);
  });

  it('reports capability metadata honestly', () => {
    const caps = capabilities({ auth: 'bearer', tools: false, reasoning: ['low'], images: true, ctx: 1_000_000 });
    assert.deepEqual(caps, { chat: true, tools: false, reasoning: ['low'], images: true, contextWindow: 1_000_000 });
  });

  it('sends the provider base URL, bearer key, model id and reasoning_effort', async () => {
    const original = globalThis.fetch;
    const seen = {};
    globalThis.fetch = async (url, opts) => {
      seen.url = url;
      seen.headers = opts.headers;
      seen.body = JSON.parse(opts.body);
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 7, completion_tokens: 2 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
      const model = catalogueModels({ ONEAI_API_KEY: 'secret' }).find((m) => m.id === FREE_DEEPSEEK);
      const reply = await complete(model, [{ role: 'user', content: 'hi' }], { ONEAI_API_KEY: 'secret' }, [], { reasoningEffort: 'high' });
      assert.equal(seen.url, 'https://api.oneaiapikey.com/v1/chat/completions');
      assert.equal(seen.headers.Authorization, 'Bearer secret');
      assert.equal(seen.body.model, FREE_DEEPSEEK);
      assert.equal(seen.body.reasoning_effort, 'high');
      assert.deepEqual(reply.usage, { prompt_tokens: 7, completion_tokens: 2 });
    } finally {
      globalThis.fetch = original;
    }
  });

  it('omits reasoning_effort for a model that does not advertise tiers', async () => {
    const original = globalThis.fetch;
    let body = null;
    globalThis.fetch = async (_url, opts) => {
      body = JSON.parse(opts.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    };
    try {
      const model = {
        id: 'plain-uncensored', label: 'plain', provider: 'venice', auth: 'bearer',
        url: 'https://example.test/v1/chat/completions', source: 'direct',
      };
      await complete(model, [{ role: 'user', content: 'hi' }], { VENICE_API_KEY: 'k' }, [], { reasoningEffort: 'high' });
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(body && 'reasoning_effort' in body, false);
  });
});
