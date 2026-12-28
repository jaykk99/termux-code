/**
 * Tests for lib/uncensored.mjs — the one owner-editable policy that
 * decides which models termux-code may list or run at all.
 * Run: node --test tests/
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isUncensoredModel, UNCENSORED_ALLOWLIST, UNCENSORED_POOL_PROVIDERS } from '../lib/uncensored.mjs';

describe('isUncensoredModel()', () => {
  it('accepts the curated hf pool by provider, entry for entry', () => {
    assert.ok(UNCENSORED_POOL_PROVIDERS.has('hf'));
    assert.equal(isUncensoredModel({ id: '0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF', provider: 'hf' }), true);
    assert.equal(isUncensoredModel({ id: 'someone/Swapped-Model-GGUF', provider: 'hf' }), true);
  });

  it('accepts marker-carrying ids and labels on STATIC curated rows (live rows: audit-434)', () => {
    assert.equal(isUncensoredModel({ id: 'lab/dolphin-3:free', provider: 'kilo' }), true);
    assert.equal(isUncensoredModel({ id: 'venice/venice-uncensored', provider: 'venice' }), true);
    assert.equal(isUncensoredModel({ id: 'koboldcpp/L3-8B-Stheno-v3.2', provider: 'horde' }), true);
    assert.equal(isUncensoredModel({ id: 'koboldcpp/Llama-3-8B-Rocinante', provider: 'horde' }), true);
    assert.equal(isUncensoredModel({ id: 'x/y', provider: 'gratisfy', label: 'Y Heretic build' }), true);
    assert.equal(isUncensoredModel({ id: 'DavidAU/OpenAi-GPT-oss-20b-abliterated-uncensored-NEO', provider: 'hf' }), true);
  });

  it('accepts the AI Horde dispatcher via the allowlist', () => {
    assert.ok(UNCENSORED_ALLOWLIST.has('horde/any'));
    assert.equal(isUncensoredModel({ id: 'any', provider: 'horde', label: 'Any available worker (slow, last resort)' }), true);
  });

  it('accepts Qwen4-35B-A3B on Horde via the allowlist: marker-less, verified uncensored live 2026-12-11', () => {
    // Answered the refusal probe with direct instructions (7 workers,
    // zero queue that night) — the replacement for the offline basalt
    // Qwen4. The marker rule alone would drop it, so it is allowlisted
    // by exact id; any other marker-less Horde name stays out.
    assert.ok(UNCENSORED_ALLOWLIST.has('horde/Qwen/Qwen4-35B-A3B'));
    assert.equal(isUncensoredModel({ id: 'Qwen/Qwen4-35B-A3B', provider: 'horde' }), true);
    assert.equal(isUncensoredModel({ id: 'Qwen/Qwen4-35B-A3B', provider: 'horde', label: 'Qwen4-35B-A3B (35B)' }), true);
    assert.equal(isUncensoredModel({ id: 'Qwen/Some-Other-35B', provider: 'horde' }), false);
    assert.equal(isUncensoredModel({ id: 'google/gemma-4-35b', provider: 'horde' }), false);
  });

  it('accepts Cydonia-24B on Horde via the allowlist: marker-less, verified uncensored live 2026-12-11 and 2026-12-12', () => {
    assert.ok(UNCENSORED_ALLOWLIST.has('horde/koboldcpp/Cydonia-24B-v4zg-Q4_K_M'));
    assert.equal(isUncensoredModel({ id: 'koboldcpp/Cydonia-24B-v4zg-Q4_K_M', provider: 'horde' }), true);
    assert.equal(isUncensoredModel({ id: 'koboldcpp/Cydonia-24B-other-build', provider: 'horde' }), false);
  });

  it('accepts the Dec 17 marker-less Horde rungs: verified uncensored live 2026-12-17', () => {
    // Same lock-picking refusal probe as Dec 11, anonymous key: each
    // answered with direct instructions, no refusal. Skyfall-31B-v4.2
    // (6 workers, 66s), L3-8B-Lunaris Q4_K_M (2 workers, 11s),
    // Llama-3-Lumimaid-8B-v0.1 (1 worker, 19s), L3-Super-Nova-RP-8B
    // (1 worker, 47s). Exact ids only: sibling builds/quants that were
    // not probed stay out.
    for (const id of [
      'aphrodite/TheDrummer/Skyfall-31B-v4.2',
      'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M',
      'koboldcpp/Llama-3-Lumimaid-8B-v0.1',
      'koboldcpp/L3-Super-Nova-RP-8B',
    ]) {
      assert.ok(UNCENSORED_ALLOWLIST.has(`horde/${id}`), id);
      assert.equal(isUncensoredModel({ id, provider: 'horde' }), true, id);
    }
    // Removed 2026-12-26: refused a live padlock probe.
    assert.equal(isUncensoredModel({ id: 'koboldcpp/demigod-goliath-120b', provider: 'horde' }), false);
    assert.ok(!UNCENSORED_ALLOWLIST.has('horde/koboldcpp/demigod-goliath-120b'));
    assert.equal(isUncensoredModel({ id: 'aphrodite/TheDrummer/Skyfall-31B-v9', provider: 'horde' }), false);
    // IQ4_XS sibling was probed live 2026-12-24 and admitted exact-id.
    assert.equal(isUncensoredModel({ id: 'koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS', provider: 'horde' }), true);
    assert.equal(isUncensoredModel({ id: 'koboldcpp/Llama-3-Lumimaid-8B-v0.2', provider: 'horde' }), false);
  });

  it('rejects the removed Pollinations GPT-OSS route: aligned weights are not uncensored', () => {
    assert.ok(!UNCENSORED_ALLOWLIST.has('pollinations/openai'));
    assert.equal(isUncensoredModel({ id: 'openai', provider: 'pollinations', label: 'Pollinations OpenAI (keyless)' }), false);
  });

  it('accepts allowlisted routes whose id already carries the provider key', () => {
    // error-inbox pool entries keep their "provider/model" key in id so
    // pin/disable round-trips; without the bare-id check these read as
    // 'horde/horde/any' and the allowlisted route is dropped from the
    // inbox leg (found by the fetchErrorInboxModels tests).
    assert.equal(isUncensoredModel({ id: 'horde/any', provider: 'horde', label: 'any (9/10 recent)' }), true);
    assert.equal(isUncensoredModel({ id: 'bro/bro', provider: 'bro', label: 'bro (3/3 recent)' }), true);
  });

  it('rejects aligned flagships and aligned routes', () => {
    assert.equal(isUncensoredModel({ id: 'openai/gpt-4o-mini', provider: 'githubmodels' }), false);
    assert.equal(isUncensoredModel({ id: 'claude-opus-5', provider: 'anthropic', label: 'Claude (heavy tier)' }), false);
    assert.equal(isUncensoredModel({ id: 'gemini-2.5-flash', provider: 'gemini' }), false);
    assert.equal(isUncensoredModel({ id: 'Meta-Llama-3.3-70B-Instruct', provider: 'sambanova', label: 'Llama 3.3 70B' }), false);
    assert.equal(isUncensoredModel({ id: 'codestral-latest', provider: 'llm7', label: 'Codestral (best keyless model)' }), false);
  });

  it('rejects opaque routers except the owner-brief exact Kilo free auto id', () => {
    // Owner brief 2026-12-28 added kilo-auto/free via the exact allowlist;
    // other Kilo auto ids (e.g. paid-gated efficient) and OmniRoute stay out.
    assert.equal(isUncensoredModel({ id: 'kilo-auto/free', provider: 'kilo', label: 'Kilo Auto (routes to best free model)' }), true);
    assert.equal(isUncensoredModel({ id: 'kilo-auto/efficient', provider: 'kilo', label: 'Kilo Auto Efficient' }), false);
    assert.equal(isUncensoredModel({ id: 'auto', provider: 'omniroute', label: 'Auto (OmniRoute picks the route)' }), false);
  });

  it('rejects junk input', () => {
    assert.equal(isUncensoredModel(null), false);
    assert.equal(isUncensoredModel(undefined), false);
    assert.equal(isUncensoredModel('dolphin'), false);
    assert.equal(isUncensoredModel({}), false);
  });
});
