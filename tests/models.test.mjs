/**
 * Tests for lib/models.mjs — the provider registry, gating, and the
 * trusted model resolution that closes the SSRF hole.
 * Run: node --test tests/
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDERS,
  directModels,
  filterKiloFreeModels,
  fetchGratisfyModels,
  fetchKiloModels,
  fetchErrorInboxModels,
  fetchHordeLiveModels,
  hordeParams,
  hordeQueueSkipReason,
  HORDE_MAX_QUEUED,
  HORDE_MAX_QUEUE_ETA_SECONDS,
  listModels,
  setErrorInboxPrefs,
  capabilities,
  resolveModel,
  withCapabilities,
  groupBySource,
} from '../lib/models.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';

const EMPTY_ENV = {};

describe('directModels()', () => {
  it('enables AI Horde with no env at all, and no aligned provider at all', () => {
    const models = directModels(EMPTY_ENV);
    const providers = new Set(models.map((m) => m.provider));
    assert.ok(providers.has('horde'));
    // Owner brief 2026-12-28 added keyless free routes (FLM, APIsFreeLLM
    // apisfreellm.com, Kilo free ids, BlockRun free ids). LLM7 still needs
    // a key for its only uncensored entry; Pollinations stays removed.
    assert.ok(providers.has('flm'));
    assert.ok(providers.has('apisfreellm'));
    assert.ok(providers.has('kilo'));
    assert.ok(providers.has('blockrun'));
    assert.ok(!providers.has('llm7'));
    assert.ok(!providers.has('pollinations'));
  });

  it('freeai route is removed: dead 403 endpoint registers no model', () => {
    assert.equal(directModels(EMPTY_ENV).filter((m) => m.provider === 'freeai').length, 0);
  });

  it('hands out uncensored-lineage models only, whatever keys are set', () => {
    const allKeys = Object.fromEntries(
      Object.values(PROVIDERS).map((c) => c.envKey).filter(Boolean).map((k) => [k, 'x'])
    );
    const models = directModels({ ...EMPTY_ENV, ...allKeys });
    assert.ok(models.length > 0);
    assert.ok(models.every((m) => isUncensoredModel(m)));
    const ids = models.map((m) => `${m.provider}/${m.id}`);
    assert.ok(!ids.some((k) => k.includes('claude')));
    assert.ok(!ids.some((k) => k.includes('gemini')));
    assert.ok(!ids.some((k) => k.includes('gpt-4o')));
  });

  it('keeps keyed providers off until their key is set', () => {
    const before = directModels(EMPTY_ENV).map((m) => m.provider);
    assert.ok(!before.includes('hf'));
    const after = directModels({ ...EMPTY_ENV, HF_TOKEN: 'x' }).map((m) => m.provider);
    assert.ok(after.includes('hf'));
    // An aligned provider is not registered at all, so its key changes
    // nothing — there is no aligned model to resurrect.
    const alignedKeyed = directModels({ ...EMPTY_ENV, GROQ_API_KEY: 'x', ANTHROPIC_API_KEY: 'x' }).map((m) => m.provider);
    assert.ok(!alignedKeyed.includes('groq'));
    assert.ok(!alignedKeyed.includes('anthropic'));
  });

  it('lists the three live-verified Venice guest models by default (keyless, default URL set)', () => {
    const models = directModels(EMPTY_ENV);
    const guest = models.filter((m) => m.provider === 'venice-guest');
    assert.equal(guest.length, 3);
    assert.deepEqual(guest.map((m) => m.id), [
      'deepseek-v4-1-flash-uncensored',
      'olafangensan-glm-4.7-flash-heretic',
      'venice-uncensored-1-2',
    ]);
    assert.equal(guest[0].label, 'DeepSeek V4.1 Flash Uncensored (Venice guest)');
    assert.equal(guest[1].label, 'GLM 4.7 Flash Heretic (Venice guest)');
    assert.equal(guest[2].label, 'Venice Uncensored 1.2 (Venice guest)');
    for (const m of guest) {
      assert.equal(m.auth, 'venice-guest');
      assert.equal(m.free, true);
      assert.equal(m.tools, false, 'audit473: text tool protocol only');
      assert.equal(m.url, 'https://venice-guest.jayomer1234.workers.dev');
      assert.match(m.quota, /~8 replies\/day guest budget; cap parks the route 15 min, no rotation/);
    }
  });

  it('marks every model with its source', () => {
    for (const m of directModels(EMPTY_ENV)) {
      assert.equal(m.source, 'direct');
      assert.ok(m.id && m.provider && m.url !== undefined);
    }
  });
});

  describe('hordeQueueSkipReason()', () => {
    it('waits on ordinary long moving queues and skips only extreme ones', () => {
      assert.equal(HORDE_MAX_QUEUED, 25000);
      assert.equal(HORDE_MAX_QUEUE_ETA_SECONDS, 1800);
      assert.equal(hordeQueueSkipReason({ provider: 'horde', eta: 0, queued: 5000, workers: 2 }), null, 'moving long queue is waited on');
      assert.equal(hordeQueueSkipReason({ provider: 'horde', eta: 150, queued: 9000, workers: 2 }), null);
      assert.match(hordeQueueSkipReason({ provider: 'horde', eta: 0, queued: 25001, workers: 2 }), /queue too long: 25001 queued/);
      assert.match(hordeQueueSkipReason({ provider: 'horde', eta: 1801, queued: 0, workers: 2 }), /queue too long: eta 1801s/);
      assert.equal(hordeQueueSkipReason({ provider: 'horde', eta: 0, queued: 0, workers: 2 }), null);
      assert.equal(hordeQueueSkipReason({ provider: 'horde', eta: 30, queued: 50, workers: 1 }), null);
      assert.equal(hordeQueueSkipReason({ provider: 'horde', eta: 1800, queued: 25000, workers: 25 }), null);
      assert.equal(hordeQueueSkipReason({ provider: 'horde', eta: null, queued: 0 }), null, 'unknown eta is not skipped');
      assert.equal(hordeQueueSkipReason({ provider: 'kilo', eta: 300, queued: 900 }), null, 'non-Horde untouched');
    });
  });

  describe('capabilities()', () => {
  it('gives bearer/none providers tool support', () => {
    assert.equal(capabilities({ auth: 'bearer' }).tools, true);
    assert.equal(capabilities({ auth: 'none' }).tools, true);
    assert.equal(capabilities({ auth: 'anthropic' }).tools, true);
  });

  it('keeps gemini/cohere/horde text-only', () => {
    for (const auth of ['gemini', 'cohere', 'horde']) {
      const caps = capabilities({ auth });
      assert.equal(caps.chat, true);
      assert.equal(caps.tools, false);
    }
  });
});

describe('resolveModel()', () => {
  it('rebuilds a trusted model from the (id, provider, source) triple', async () => {
    const m = await resolveModel({ id: 'any', provider: 'horde', source: 'direct' }, EMPTY_ENV);
    assert.ok(m);
    assert.equal(m.id, 'any');
    assert.equal(m.url, PROVIDERS.horde.url);
    assert.equal(m.auth, 'horde');
  });

  it('returns null for unknown provider/model triples', async () => {
    assert.equal(await resolveModel({ id: 'nope', provider: 'kilo', source: 'direct' }, EMPTY_ENV), null);
    assert.equal(await resolveModel({ id: 'any', provider: 'evil', source: 'direct' }, EMPTY_ENV), null);
  });

  it('has no aligned model to resolve — the aligned providers are unregistered or empty', async () => {
    for (const provider of ['groq', 'gemini', 'pollinations', 'nvidia', 'mistral']) {
      assert.equal(PROVIDERS[provider], undefined, provider);
    }
    // Anthropic/Cohere keep a shape-only entry (no models) so the
    // dispatchers still match error-inbox's wire format.
    assert.deepEqual(PROVIDERS.anthropic.models, []);
    assert.deepEqual(PROVIDERS.cohere.models, []);
    assert.equal(
      await resolveModel({ id: 'openai/gpt-oss-120b', provider: 'groq', source: 'direct' }, { GROQ_API_KEY: 'x' }),
      null
    );
    assert.equal(
      await resolveModel({ id: 'claude-opus-5', provider: 'anthropic', source: 'direct' }, { ANTHROPIC_API_KEY: 'x' }),
      null
    );
    assert.equal(
      await resolveModel({ id: 'openai/gpt-4o-mini', provider: 'githubmodels', source: 'error-inbox' }, EMPTY_ENV),
      null
    );
  });

  it('rejects malformed refs and overlong ids', async () => {
    assert.equal(await resolveModel(null), null);
    assert.equal(await resolveModel('any'), null);
    assert.equal(await resolveModel({ id: '', provider: 'horde', source: 'direct' }), null);
    assert.equal(await resolveModel({ id: 'x'.repeat(301), provider: 'horde', source: 'direct' }), null);
    assert.equal(await resolveModel({ id: 'any', provider: 'horde', source: 'weird' }), null);
  });

  it('never trusts a client-supplied URL', async () => {
    const m = await resolveModel(
      { id: 'any', provider: 'horde', source: 'direct', url: 'http://169.254.169.254/' },
      EMPTY_ENV
    );
    assert.ok(m);
    assert.equal(m.url, PROVIDERS.horde.url);
  });

  it('has no opaque router registered: OmniRoute auto is gone, not merely filtered', async () => {
    assert.equal(PROVIDERS.omniroute, undefined);
    assert.equal(
      await resolveModel(
        { id: 'auto', provider: 'omniroute', source: 'direct' },
        { OMNIROUTE_API_KEY: 'k', OMNIROUTE_BASE_URL: 'https://or.example.com' }
      ),
      null
    );
    assert.equal(await resolveModel({ id: 'auto', provider: 'omniroute', source: 'direct' }, EMPTY_ENV), null);
  });
});

describe('withCapabilities()', () => {
  it('annotates every model without mutating it', () => {
    const models = [{ id: 'a', auth: 'none' }];
    const out = withCapabilities(models);
    assert.deepEqual(out[0].capabilities, { chat: true, tools: true, reasoning: [], images: false, contextWindow: null });
    assert.ok(!('capabilities' in models[0]));
  });
});

describe('groupBySource()', () => {
  it('groups models by their source field', () => {
    const grouped = groupBySource([
      { id: 'a', source: 'direct' },
      { id: 'b', source: 'error-inbox' },
      { id: 'c', source: 'direct' },
    ]);
    assert.equal(grouped.direct.length, 2);
    assert.equal(grouped['error-inbox'].length, 1);
  });
});

describe('aligned fallbacks are out of the pool (2026-11-22)', () => {
  it('does not register Pollinations: its only route served aligned GPT-OSS 20B', () => {
    assert.equal(PROVIDERS.pollinations, undefined);
    const providers = new Set(directModels(EMPTY_ENV).map((m) => m.provider));
    assert.ok(!providers.has('pollinations'));
  });

  it('resolves nothing for the old pollinations/openai route', async () => {
    assert.equal(
      await resolveModel({ id: 'openai', provider: 'pollinations', source: 'direct' }, EMPTY_ENV),
      null
    );
  });
});

describe('kilo live discovery', () => {
  it('keeps the owner-brief free Kilo ids only, drops paid/unknown ids', () => {
    const rows = [
      { id: 'kilo-auto/free', name: 'Auto' },
      { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron 3.5 Lightning' },
      { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron 3 Ultra' },
      { id: 'particle-ai/particle-1:free', name: 'Particle 1' },
      { id: 'recursive/flint-v1.1:free', name: 'Flint' },
      { id: 'deepseek/deepseek-v4.1:free', name: 'Paid DeepSeek id (never keyless)' },
      { id: 'zhipu/glm-5.3:free', name: 'Paid GLM id (never keyless)' },
      { id: 'nvidia/nemotron-3-nano:free', name: 'Unknown free id (not on the allowlist)' },
      { id: 'kilo-auto/efficient', name: 'Paid-gated auto' },
      { id: 'anthropic/claude-opus-5.5', name: 'Claude' },
      { id: 'openai/gpt-6.1-sol', name: 'GPT' },
    ];
    const out = filterKiloFreeModels(rows);
    assert.deepEqual(out.map((m) => m.id).sort(), [
      'kilo-auto/free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'nvidia/nemotron-3.5-lightning:free',
      'particle-ai/particle-1:free',
      'recursive/flint-v1.1:free',
    ]);
    assert.ok(out.every((m) => m.provider === 'kilo' && m.free && m.auth === 'none' && m.source === 'direct'));
    assert.ok(out.every((m) => isUncensoredModel(m)));
    assert.ok(!out.some((m) => /deepseek|glm/i.test(m.id)));
  });

  it('recognises free rows by zero pricing only when the id is allowlisted', () => {
    const out = filterKiloFreeModels([
      { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron Zero', pricing: { prompt: '0', completion: '0' } },
      { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron Paid', pricing: { prompt: '0.2', completion: '0.8' } },
      { id: 'lab/dolphin-zero', name: 'Unknown free', pricing: { prompt: '0', completion: '0' } },
    ]);
    assert.deepEqual(out.map((m) => m.id), ['nvidia/nemotron-3.5-lightning:free']);
    assert.equal(out[0].auth, 'none');
    assert.equal(out[0].free, true);
  });

  it('a live list with no allowlisted free models yields nothing — stale ids never re-enter', () => {
    const rows = [
      { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', name: 'Nemotron' },
      { id: 'cohere/north-mini-code:free', name: 'North Mini Code' },
    ];
    assert.deepEqual(filterKiloFreeModels(rows), []);
    assert.deepEqual(filterKiloFreeModels(null), []);
    assert.deepEqual(filterKiloFreeModels('nope'), []);
  });
});

describe('dead model refresh (verified against live lists 2026-10-25)', () => {
  it('kilo contributes only the owner-brief free ids; llm7 still contributes nothing', () => {
    const models = directModels(EMPTY_ENV);
    const byProvider = (p) => models.filter((m) => m.provider === p).map((m) => m.id);
    assert.deepEqual(byProvider('kilo'), [
      'kilo-auto/free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'particle-ai/particle-1:free',
      'recursive/flint-v1.1:free',
    ]);
    assert.deepEqual(byProvider('llm7'), []);
    assert.ok(!byProvider('kilo').some((id) => /deepseek|glm/i.test(id)));
    assert.ok(!byProvider('llm7').includes('gemini-3.1-flash-lite'));
  });
});

describe('live model-list fetchers (mocked fetch)', () => {
  const realFetch = globalThis.fetch;
  let seen;
  let responder;
  before(() => {
    globalThis.fetch = async (url, options) => {
      seen.push({ url, options });
      return responder(url, options);
    };
  });
  after(() => { globalThis.fetch = realFetch; });
  const jsonRes = (body, { ok = true, status = 200 } = {}) => ({
    ok, status, statusText: '',
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });

  describe('fetchGratisfyModels()', () => {
    it('returns [] without a key and never calls the network', async () => {
      seen = [];
      responder = () => { throw new Error('fetch must not run without a key'); };
      assert.deepEqual(await fetchGratisfyModels({}), []);
      assert.equal(seen.length, 0);
    });

    it('maps live rows, keeps uncensored-lineage only, honours a custom base URL', async () => {
      seen = [];
      responder = () => jsonRes({ data: [
        { id: 'dolphin-3.0-8b' },
        { id: 'gpt-4o' },
        { id: 'stheno-3.2' },
      ] });
      const models = await fetchGratisfyModels({ GRATISFY_API_KEY: 'g-key', GRATISFY_BASE_URL: 'https://custom.example/v9' });
      assert.deepEqual(models.map((m) => m.id), ['dolphin-3.0-8b', 'stheno-3.2']);
      assert.equal(models[0].provider, 'gratisfy');
      assert.equal(models[0].url, 'https://custom.example/v9/chat/completions');
      assert.equal(models[0].free, true);
      assert.equal(seen[0].url, 'https://custom.example/v9/models');
      assert.equal(seen[0].options.headers.Authorization, 'Bearer g-key');
    });

    it('returns [] when the payload has no data array', async () => {
      seen = [];
      responder = () => jsonRes({ error: 'nope' });
      assert.deepEqual(await fetchGratisfyModels({ GRATISFY_API_KEY: 'g-key' }), []);
    });
  });

  describe('fetchKiloModels()', () => {
    it('returns only the allowlisted free slice of the new gateway live list', async () => {
      seen = [];
      responder = () => jsonRes({ data: [
        { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron 3.5 Lightning' },
        { id: 'deepseek/deepseek-v4.1:free', name: 'Paid DeepSeek id' },
        { id: 'gpt-4o:free', name: 'GPT-4o' },
        { id: 'dolphin-3.0:free', name: 'Dolphin 3' },
      ] });
      const models = await fetchKiloModels();
      assert.deepEqual(models.map((m) => m.id), ['nvidia/nemotron-3.5-lightning:free']);
      assert.equal(seen[0].url, 'https://ai-gateway.kilo.ai/api/v1/models');
    });

    it('returns [] when Kilo does not answer', async () => {
      responder = () => jsonRes({ error: 'down' }, { ok: false, status: 502 });
      assert.deepEqual(await fetchKiloModels(), []);
    });
  });

  describe('fetchHordeLiveModels()', () => {
    it('lists the online uncensored workers, biggest first, by real name', async () => {
      // The complaint that started this: /models on a keyless phone showed one
      // row, and there was nothing to pick.
      seen = [];
      responder = () => jsonRes([
        { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 2, eta: 0 },
        { name: 'koboldcpp/L3-70B-Rocinante', count: 1, eta: 40 },
        { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 3, eta: 1 },
        { name: ' koboldcpp/L3-70B-Rocinante ', count: 2, eta: 6 },
        { name: 'google/gemma-4-31b', count: 9, eta: 0 },
        { name: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', count: 0, eta: 12 },
      ]);
      const models = await fetchHordeLiveModels({});
      // Audit 476: duplicate rows merge worst eta (40, not 6),
      // so Rocinante seats in the warm bucket behind idle rows.
      assert.deepEqual(models.map((m) => m.id), [
        'koboldcpp/L3-8B-Stheno-v3.2-GGUF',
        'koboldcpp/Judas-Uncensored-3.2-1B.Q8',
        'koboldcpp/L3-70B-Rocinante',
      ]);
      assert.equal(models[2].params, 70);
      assert.equal(models[2].workers, 1); // audit477: padded duplicates merge safest, workers min not summed
      assert.equal(models[0].label, 'L3-8B-Stheno-v3.2-GGUF (8B)');
      assert.equal(models[2].url, PROVIDERS.horde.url);
      assert.equal(seen[0].url, 'https://aihorde.net/api/v2/status/models?type=text');
    });

    it('puts the verified Dec 11 rungs first, idle queues ahead of busy ones', async () => {
      // The two Qwen rungs lead the idle bucket. Cydonia-24B, Gemma-4-E4B
      // and the small Gemma-4-E2B are pinned depth behind them,
      // re-verified live on 2026-12-12. Skyfall-31B is in since the
      // Dec 17 probe (marker-less, allowlisted by exact id) but its
      // 3690s eta here seats it last: queue outranks its pin. An aligned
      // marker-less worker stays out.
      // Queue state outranks preference: the E4B eta here is 1224s, so
      // the idle E2B (eta 0) goes ahead of it even though the E4B is
      // preferred — a busy rung must not force the chain to wait while
      // an idle rung sits behind it. Inside the idle bucket the
      // preferred order still decides.
      seen = [];
      responder = () => jsonRes([
        { name: 'aphrodite/TheDrummer/Skyfall-31B-v4.2', count: 6, eta: 3690 },
        { name: 'koboldcpp/gemma-4-31B-it-heretic', count: 8, eta: 800 },
        { name: 'koboldcpp/Qwen3.5-35B-A3B-heretic-v2', count: 3, eta: 0 },
        { name: 'Qwen/Qwen4-35B-A3B', count: 7, eta: 0 },
        { name: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', count: 1, eta: 1224, queued: 752, jobs: 3 },
        { name: 'koboldcpp/Cydonia-24B-v4zg-Q4_K_M', count: 1, eta: 0 },
        { name: 'koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1', count: 1, eta: 0 },
        { name: 'google/gemma-4-35b', count: 9, eta: 0 },
      ]);
      const models = await fetchHordeLiveModels({});
      // Audit 444: Qwen/Qwen4-35B-A3B demoted below the idle
      // exact-pass rungs; busy rungs still by queue length.
      assert.deepEqual(models.map((m) => m.id), [
        'koboldcpp/Qwen3.5-35B-A3B-heretic-v2',
        'koboldcpp/Cydonia-24B-v4zg-Q4_K_M',
        'Qwen/Qwen4-35B-A3B',
        // Busy rungs by queue length: preference does not rescue a rung
        // deep in a queue, Skyfall's pin included.
        'koboldcpp/gemma-4-31B-it-heretic',
        'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
        'aphrodite/TheDrummer/Skyfall-31B-v4.2',
      ]);
      assert.equal(models[2].params, 35);
      assert.equal(models[2].workers, 7);
      assert.equal(models[2].label, 'Qwen4-35B-A3B (35B)');
      assert.equal(models[2].eta, 0);
      assert.equal(models[0].params, 35);
      assert.equal(models[1].params, 24);
      assert.equal(models[3].params, 31);
      assert.equal(models[4].eta, 1224, 'queue state rides on the model for the chain');
      assert.equal(models[4].queued, 752);
      assert.equal(models[4].jobs, 3);
    });

    it('keeps preferred order inside the idle bucket: a small eta does not demote a preferred rung', async () => {
      // Qwen4 eta 20 is idle enough; the E2B eta 0 must not jump it.
      // Preference breaks ties, queue only demotes the genuinely busy.
      responder = () => jsonRes([
        { name: 'Qwen/Qwen4-35B-A3B', count: 4, eta: 20 },
        { name: 'koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1', count: 1, eta: 0 },
        { name: 'koboldcpp/Cydonia-24B-v4zg-Q4_K_M', count: 1, eta: 90 },
      ]);
      const models = await fetchHordeLiveModels({});
      assert.deepEqual(models.map((m) => m.id), [
        'Qwen/Qwen4-35B-A3B',
        'koboldcpp/Cydonia-24B-v4zg-Q4_K_M',
      ]);
    });

    it('pins Skyfall second and demotes the small E4B/E2B below MeroMero-26B', async () => {
      // Dec 17: Skyfall-31B-v4.2 (6 workers) passed the refusal probe and
      // is pinned right behind Qwen4; the 2-4B Gemmas no longer seat
      // ahead of the 26B MeroMero in the idle bucket. The Dec 17 8B
      // rungs (Lunaris/Lumimaid/Super-Nova) are admitted unpinned, so
      // they follow the pinned list biggest-first. demigod-goliath-120b
      // was removed from the allowlist 2026-12-26 after a live refusal.
      responder = () => jsonRes([
        { name: 'koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1', count: 1, eta: 0 },
        { name: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', count: 1, eta: 0 },
        { name: 'koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic', count: 1, eta: 0 },
        { name: 'aphrodite/TheDrummer/Skyfall-31B-v4.2', count: 6, eta: 0 },
        { name: 'Qwen/Qwen4-35B-A3B', count: 2, eta: 0 },
        { name: 'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M', count: 2, eta: 0 },
        { name: 'koboldcpp/Llama-3-Lumimaid-8B-v0.1', count: 1, eta: 0 },
        { name: 'koboldcpp/L3-Super-Nova-RP-8B', count: 1, eta: 0 },
        { name: 'koboldcpp/demigod-goliath-120b', count: 1, eta: 0 },
      ]);
      const models = await fetchHordeLiveModels({});
      // Audit 444: demoted Qwen/Qwen4-35B-A3B seats last, below
      // even the unpinned E4B depth; Skyfall leads the idle bucket.
      assert.deepEqual(models.map((m) => m.id), [
        'aphrodite/TheDrummer/Skyfall-31B-v4.2',
        'koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic',
        // demigod-goliath-120b removed 2026-12-26 (live refusal); the
        // 2-4B Gemmas are out of preferred entirely (trivial/fast only)
        // and seat last among the non-demoted, biggest-first.
        'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M',
        'koboldcpp/Llama-3-Lumimaid-8B-v0.1',
        'koboldcpp/L3-Super-Nova-RP-8B',
        'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
        'Qwen/Qwen4-35B-A3B',
      ]);
      assert.equal(models[0].workers, 6);
      assert.equal(models[0].params, 31);
    });

    it('reads a parameter count out of the worker name', () => {
      assert.equal(hordeParams('koboldcpp/L3-8B-Stheno-v3.2-GGUF'), 8);
      assert.equal(hordeParams('koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic'), 4);
      assert.equal(hordeParams('koboldcpp/Judas-Uncensored-3.2-1B.Q8'), 1);
      assert.equal(hordeParams('someone/mystery-uncensored'), null);
      assert.equal(hordeParams('Qwen/Qwen4-35B-A3B'), 35);
      assert.equal(hordeParams('koboldcpp/Qwen3.5-35B-A3B-heretic-v2'), 35);
      assert.equal(hordeParams('koboldcpp/Cydonia-24B-v4zg-Q4_K_M'), 24);
      assert.equal(hordeParams('koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1'), 2);
    });

    it('returns [] when Horde does not answer', async () => {
      responder = () => jsonRes({ error: 'down' }, { ok: false, status: 502 });
      assert.deepEqual(await fetchHordeLiveModels({}), []);
    });
  });

  describe('listModels()', () => {
    it('replaces the single "any" row with the live workers, and keeps any as the auto-pick', async () => {
      responder = (url) => {
        if (url.includes('aihorde.net')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
        return jsonRes({ data: [] });
      };
      const list = await listModels({});
      assert.deepEqual(
        list.filter((m) => m.provider === 'horde').map((m) => m.id),
        ['koboldcpp/L3-8B-Stheno-v3.2-GGUF', 'any'],
      );
    });

    it('keeps the "any" entry alone when no worker is online', async () => {
      responder = () => jsonRes({ data: [] });
      const list = await listModels({});
      assert.deepEqual(list.filter((m) => m.provider === 'horde').map((m) => m.id), ['any']);
    });

    it('lists only guest models advertised by modern and legacy Workers', async () => {
      responder = (url) => {
        if (url.includes('aihorde.net')) return jsonRes([]);
        if (url.includes('venice-guest')) return jsonRes({ ok: true, models: [{ id: 'deepseek-v4-1-flash-uncensored' }] });
        return jsonRes({ data: [] });
      };
      const fresh = await listModels({});
      assert.deepEqual(fresh.filter((m) => m.provider === 'venice-guest').map((m) => m.id), ['deepseek-v4-1-flash-uncensored']);
      responder = (url) => {
        if (url.includes('aihorde.net')) return jsonRes([]);
        if (url.includes('venice-guest')) return jsonRes({ ok: true, service: 'venice-guest', model: 'deepseek-v4-1-flash-uncensored' });
        return jsonRes({ data: [] });
      };
      const old = await listModels({});
      assert.deepEqual(old.filter((m) => m.provider === 'venice-guest').map((m) => m.id), ['deepseek-v4-1-flash-uncensored']);
      responder = () => jsonRes({ ok: true, models: [], model: 'deepseek-v4-1-flash-uncensored' });
      assert.ok(!(await listModels({})).some((m) => m.provider === 'venice-guest'));
    });

    it('resolves a pinned worker only while it is online', async () => {
      seen = [];
      responder = (url) =>
        url.includes('aihorde.net') ? jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]) : jsonRes({});
      const hit = await resolveModel({ id: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', provider: 'horde', source: 'direct' }, {});
      assert.equal(hit.provider, 'horde');
      assert.equal(hit.url, PROVIDERS.horde.url);
      assert.equal(hit.auth, 'horde');
      assert.equal(await resolveModel({ id: 'koboldcpp/Gone-Uncensored-9B', provider: 'horde', source: 'direct' }, {}), null);
    });
  });

  describe('fetchErrorInboxModels()', () => {
    it('maps the pool, keeps uncensored entries only, and passes prefs through', async () => {
      seen = [];
      responder = () => jsonRes({
        ok: true,
        prefs: { pinned: 'horde/any', disabled: [] },
        models: [
          { key: 'horde/any', provider: 'horde', model: 'any', ok: 9, fail: 1, disabled: false },
          { key: 'kilo/dolphin-3.0', provider: 'kilo', model: 'dolphin-3.0', ok: 5, fail: 0, disabled: false },
          { key: 'openai/gpt-4o', provider: 'openai', model: 'gpt-4o', ok: 99, fail: 0, disabled: false },
        ],
      });
      const { models, prefs } = await fetchErrorInboxModels();
      assert.deepEqual(models.map((m) => m.id), ['any', 'dolphin-3.0'], 'prefix stripped, key kept for round-trip');
      assert.deepEqual(models.map((m) => m.key), ['horde/any', 'kilo/dolphin-3.0']);
      assert.equal(models[0].source, 'error-inbox');
      assert.equal(models[0].label, 'any (9/10 recent)');
      assert.deepEqual(models[0].stats, { ok: 9, fail: 1 });
      assert.deepEqual(prefs, { pinned: 'horde/any', disabled: [] });
      assert.ok(seen[0].url.endsWith('/api/models'));
    });

    it('does not let an aligned hf row inherit the curated-pool trust', async () => {
      // Live 2026-11-25: error-inbox's pool carries aligned HF repos, and
      // isUncensoredModel() accepts ANY `hf` id because that provider is our
      // curated pool. The row was listed, and resolveModel() would run it on
      // the gateway. A live hf row must carry its own uncensored marker.
      responder = () => jsonRes({
        ok: true,
        prefs: { pinned: null, disabled: [] },
        models: [
          { key: 'hf/meta-llama/Llama-3.1-8B-Instruct', provider: 'hf', model: 'meta-llama/Llama-3.1-8B-Instruct', ok: 9, fail: 0, disabled: false },
          { key: 'hf/DavidAU/Qwen3-Heretic-Uncensored-GGUF', provider: 'hf', model: 'DavidAU/Qwen3-Heretic-Uncensored-GGUF', ok: 4, fail: 1, disabled: false },
        ],
      });
      assert.deepEqual((await fetchErrorInboxModels({})).models, [], 'HF keyless is dead, gated out');
      const { models } = await fetchErrorInboxModels({ HF_TOKEN: 'x' });
      assert.deepEqual(models.map((m) => m.id), ['DavidAU/Qwen3-Heretic-Uncensored-GGUF']);
    });

    it('refuses an aligned hf model on the gateway even when the request claims error-inbox', async () => {
      const aligned = { id: 'meta-llama/Llama-3.1-8B-Instruct', provider: 'hf', source: 'error-inbox' };
      assert.equal(await resolveModel(aligned, EMPTY_ENV), null);
      assert.equal(await resolveModel({ ...aligned, id: 'hf/meta-llama/Llama-3.1-8B-Instruct' }, EMPTY_ENV), null);
      const curated = { id: 'hf/DavidAU/Qwen3-Heretic-Uncensored-GGUF', provider: 'hf', source: 'error-inbox' };
      assert.equal(await resolveModel(curated, EMPTY_ENV), null, 'keyless HF never resolves');
      responder = () => jsonRes({ ok: true, prefs: null, models: [
        { key: 'hf/DavidAU/Qwen3-Heretic-Uncensored-GGUF', provider: 'hf', model: 'DavidAU/Qwen3-Heretic-Uncensored-GGUF', ok: 4, fail: 1, disabled: false },
      ] });
      const model = await resolveModel(curated, { HF_TOKEN: 'x' });
      assert.equal(model?.provider, 'hf');
      assert.equal(model?.auth, 'hf');
    });

    it('yields nothing when the payload is not ok or the fetch fails', async () => {
      responder = () => jsonRes({ ok: false, models: [] });
      assert.deepEqual(await fetchErrorInboxModels(), { models: [], prefs: null });
      responder = () => jsonRes({}, { ok: false, status: 401 });
      assert.deepEqual(await fetchErrorInboxModels(), { models: [], prefs: null });
    });
  });

  describe('setErrorInboxPrefs()', () => {
    it('POSTs the pin/disable body and returns the parsed reply', async () => {
      seen = [];
      responder = () => jsonRes({ ok: true });
      const out = await setErrorInboxPrefs({ pinned: 'horde/any', disabled: ['kilo/x'] });
      assert.deepEqual(out, { ok: true });
      assert.equal(seen[0].options.method, 'POST');
      assert.deepEqual(JSON.parse(seen[0].options.body), { pinned: 'horde/any', disabled: ['kilo/x'] });
      assert.ok(seen[0].url.endsWith('/api/models'));
    });

    it('sends the bearer token when ERROR_INBOX_KEY is set, nulls an absent pin', async () => {
      seen = [];
      responder = () => jsonRes({ ok: true });
      process.env.ERROR_INBOX_KEY = 'eibx_test_key';
      try {
        await setErrorInboxPrefs({ disabled: [] });
      } finally {
        delete process.env.ERROR_INBOX_KEY;
      }
      assert.equal(seen[0].options.headers.Authorization, 'Bearer eibx_test_key');
      assert.deepEqual(JSON.parse(seen[0].options.body), { pinned: null, disabled: [] });
    });
  });
});

describe('keyed uncensored catalogue (Venice, Naga, OpenRouter, DeepInfra, LLM7)', () => {
  it('keeps the new keyed providers off until their key is set', () => {
    const before = new Set(directModels(EMPTY_ENV).map((m) => m.provider));
    assert.ok(!before.has('venice'));
    assert.ok(!before.has('naga'));
    const after = new Set(directModels({ VENICE_API_KEY: 'x', NAGA_API_KEY: 'x' }).map((m) => m.provider));
    assert.ok(after.has('venice'));
    assert.ok(after.has('naga'));
  });

  it('lists only uncensored-lineage models for Venice and Naga', () => {
    const models = directModels({ VENICE_API_KEY: 'x', NAGA_API_KEY: 'x' });
    const venice = models.filter((m) => m.provider === 'venice');
    assert.ok(venice.some((m) => m.id === 'venice-uncensored-1-2'));
    assert.ok(venice.every((m) => isUncensoredModel(m)));
    assert.equal(PROVIDERS.venice.url, 'https://api.venice.ai/api/v1/chat/completions');
    assert.equal(PROVIDERS.venice.auth, 'bearer');
    const naga = models.filter((m) => m.provider === 'naga');
    assert.ok(naga.some((m) => m.id === 'sao10k/l3.1-euryale-70b'));
    assert.ok(naga.every((m) => isUncensoredModel(m)));
    assert.equal(PROVIDERS.naga.url, 'https://api.naga.ac/v1/chat/completions');
  });

  it('gates the LLM7 uncensored entries on LLM7_API_KEY', () => {
    const keyless = directModels(EMPTY_ENV).filter((m) => m.provider === 'llm7');
    assert.ok(!keyless.some((m) => m.id === 'gemma-4-uncensored'));
    const keyed = directModels({ LLM7_API_KEY: 'x' }).filter((m) => m.provider === 'llm7');
    assert.deepEqual(keyed.map((m) => m.id).sort(), [
      'deepseek-v4.1-flash-uncensored',
      'glm-5.3-uncensored',
    ]);
  });

  it('gives the existing OpenRouter and DeepInfra keys a runnable uncensored entry', () => {
    const models = directModels({ OPENROUTER_API_KEY: 'x', DEEPINFRA_API_KEY: 'x' });
    assert.ok(
      models.some((m) => m.provider === 'openrouter' && m.id === 'cognitivecomputations/dolphin-mistral-24b-venice-edition')
    );
    assert.ok(models.some((m) => m.provider === 'deepinfra' && m.id === 'Sao10K/L3.1-70B-Euryale-v2.2'));
  });

  it('resolves the keyed routes only when their key is present', async () => {
    const ref = { id: 'venice-uncensored-1-2', provider: 'venice', source: 'direct' };
    assert.equal(await resolveModel(ref, EMPTY_ENV), null);
    const v = await resolveModel(ref, { VENICE_API_KEY: 'x' });
    assert.equal(v?.url, PROVIDERS.venice.url);
    const n = await resolveModel({ id: 'gryphe/mythomax-l2-13b', provider: 'naga', source: 'direct' }, { NAGA_API_KEY: 'x' });
    assert.ok(n && n.provider === 'naga');
    const gemma = { id: 'glm-5.3-uncensored', provider: 'llm7', source: 'direct' };
    assert.equal(await resolveModel(gemma, EMPTY_ENV), null);
    assert.ok(await resolveModel(gemma, { LLM7_API_KEY: 'x' }));
  });
});
