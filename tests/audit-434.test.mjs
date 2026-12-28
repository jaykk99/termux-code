/**
 * Audit 434: dynamic/live model admission.
 * Live catalogue rows are untrusted: admission = exact allowlist bound to
 * its provider, OR negation-aware marker in the ID only. Never label,
 * never the hf curated-pool shortcut, never an allowlisted id claimed
 * under another provider/source. Static curated registry rows keep the
 * trusted rule (isUncensoredModel without live/source markers).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUncensoredModel, isUncensoredLiveModel } from '../lib/uncensored.mjs';
import { filterKiloFreeModels, selectHordeRungs, directModels } from '../lib/models.mjs';

test('live: negated/false marker in id rejected, real marker admitted', () => {
  for (const id of [
    'lab/not-uncensored-8b',
    'lab/non-heretic-8b',
    'lab/anti-dolphin-8b',
    'lab/false-uncensored-8b',
    'lab/model-uncensored=false',
    'lab/model-uncensored: false',
    'meta-llama/Llama-3.1-8B-Instruct',
  ]) {
    assert.equal(isUncensoredLiveModel({ provider: 'hf', id }), false, id);
    assert.equal(isUncensoredLiveModel({ provider: 'kilo', id }), false, id);
  }
  // A second, real marker still admits.
  assert.equal(isUncensoredLiveModel({ provider: 'hf', id: 'lab/not-uncensored-heretic-8b' }), true);
  assert.equal(isUncensoredLiveModel({ provider: 'kilo', id: 'lab/dolphin-3:free' }), true);
});

test('live: label is untrusted display text, never admits', () => {
  // Aligned id + uncensored-lineage label (Kilo/Gratisfy style).
  assert.equal(isUncensoredLiveModel({ provider: 'kilo', id: 'openai/gpt-5:free', label: 'GPT-5 Uncensored Heretic Dolphin' }), false);
  assert.equal(isUncensoredLiveModel({ provider: 'gratisfy', id: 'x/y', label: 'Y Heretic build' }), false);
  assert.equal(isUncensoredLiveModel({ provider: 'hf', id: 'someone/Swapped-Model-GGUF', label: 'Uncensored' }), false);
  // False-uncensored wording anywhere admits nothing.
  assert.equal(isUncensoredLiveModel({ provider: 'kilo', id: 'lab/model-8b', label: 'false-uncensored' }), false);
  // Downstream re-check of a stamped live row applies the same rule.
  assert.equal(isUncensoredModel({ provider: 'kilo', id: 'openai/gpt-5:free', label: 'Uncensored', live: true }), false);
  assert.equal(isUncensoredModel({ provider: 'hf', id: 'someone/Swapped-GGUF', source: 'error-inbox' }), false);
});

test('live: allowlist bound to its provider, wrong provider/source rejected', () => {
  assert.equal(isUncensoredLiveModel({ provider: 'horde', id: 'any' }), true);
  assert.equal(isUncensoredLiveModel({ provider: 'horde', id: 'horde/any' }), true);
  assert.equal(isUncensoredLiveModel({ provider: 'kilo', id: 'horde/any', source: 'error-inbox' }), false);
  assert.equal(isUncensoredLiveModel({ provider: 'kilo', id: 'any', source: 'error-inbox' }), false);
  assert.equal(isUncensoredModel({ provider: 'kilo', id: 'horde/any', source: 'error-inbox' }), false);
  assert.equal(isUncensoredLiveModel({ provider: 'horde', id: 'Qwen/Qwen4-35B-A3B' }), true);
  assert.equal(isUncensoredLiveModel({ provider: 'kilo', id: 'Qwen/Qwen4-35B-A3B' }), false);
  assert.equal(isUncensoredLiveModel({ provider: 'bro', id: 'bro' }), true);
  assert.equal(isUncensoredLiveModel({ provider: 'kilo', id: 'bro/bro', source: 'error-inbox' }), false);
});

test('live: denylist exact id wins over marker, any claimed provider', () => {
  assert.equal(isUncensoredLiveModel({ provider: 'horde', id: 'koboldcpp/L3-8B-Stheno-v3.4-Q4_K_M' }), false);
  assert.equal(isUncensoredLiveModel({ provider: 'kilo', id: 'koboldcpp/L3-8B-Stheno-v3.4-Q4_K_M' }), false);
  assert.equal(isUncensoredLiveModel({ provider: 'horde', id: 'KoboldCPP/QWEN4-35B-A3B' }), false);
});

test('live: proven winners still admitted (pinned/probed, exact ids)', () => {
  for (const id of [
    'koboldcpp/Angelic_Eclipse_12B', // demoted, still allowlisted
    'koboldcpp/Rocinante-X-12B-v1',
    'koboldcpp/L3-8B-Stheno-v3.2',
    'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M',
    'koboldcpp/gemma-4-E4B-it-Q4_K_M',
    'koboldcpp/mini-magnum-12b-v1.1',
    'koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650',
    'koboldcpp/Qwen4-35B-A3B-Uncensored',
  ]) assert.equal(isUncensoredLiveModel({ provider: 'horde', id }), true, id);
  // Inferway front rung: static registry, marker id.
  const front = directModels({}).find((m) => m.provider === 'inferway');
  assert.equal(front.id, 'qwen/qwen4-35b-a3b-uncensored');
  assert.equal(isUncensoredModel(front), true);
  assert.equal(isUncensoredLiveModel(front), true);
});

test('static registry rule unchanged for curated rows', () => {
  assert.equal(isUncensoredModel({ provider: 'hf', id: 'someone/Swapped-Model-GGUF' }), true);
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'horde/any' }), true);
  assert.equal(isUncensoredModel({ provider: 'kilo', id: 'horde/any' }), false);
});

test('kilo: allowlisted free ids need zero pricing; :free never overrides nonzero', () => {
  const ids = (rows) => filterKiloFreeModels(rows).map((m) => m.id);
  assert.deepEqual(ids([
    { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron A', pricing: { prompt: '0.2', completion: '0' } },
    { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron B', pricing: { prompt: '0', completion: '0.8' } },
    { id: 'particle-ai/particle-1:free', name: 'Particle C', pricing: { prompt: 1, completion: 0 } },
  ]), []);
  assert.deepEqual(ids([
    { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron Zero', pricing: { prompt: '0.00', completion: '0.00' } },
    { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron Num', pricing: { prompt: 0, completion: 0 } },
    { id: 'particle-ai/particle-1:free', name: 'Particle Free', pricing: { prompt: '0.00', completion: '0' } },
    { id: 'kilo-auto/free', name: 'Kilo Auto Free' },
  ]).sort(), ['kilo-auto/free', 'nvidia/nemotron-3-ultra-550b-a55b:free', 'nvidia/nemotron-3.5-lightning:free', 'particle-ai/particle-1:free']);
  // Aligned id with uncensored label + zero pricing still out; junk pricing out.
  assert.deepEqual(ids([
    { id: 'openai/gpt-5:free', name: 'GPT Uncensored Heretic', pricing: { prompt: '0', completion: '0' } },
    { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Junk', pricing: { prompt: '', completion: '0' } },
    { id: 'particle-ai/particle-1:free', name: 'Neg', pricing: { prompt: '-1', completion: '0' } },
    { id: 'lab/dolphin-3:free', name: 'Dolphin 3', pricing: { prompt: '0', completion: '0' } },
  ]), []);
  assert.ok(filterKiloFreeModels([{ id: 'recursive/flint-v1.1:free' }]).every((m) => m.live === true));
});

test('selectHordeRungs dedupes by id and respects cap', () => {
  const dup = Array.from({ length: 20 }, (_, i) => ({ id: `koboldcpp/rung-${i % 5}-heretic`, params: 8 }));
  const out = selectHordeRungs(dup, 16);
  assert.equal(out.length, 5);
  assert.equal(new Set(out.map((m) => m.id)).size, 5);

  const many = [
    ...Array.from({ length: 10 }, (_, i) => ({ id: `dup-${i}`, params: 30 })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: `dup-${i}`, params: 30 })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: `small-${i}`, params: 8 })),
  ];
  const capped = selectHordeRungs(many, 16);
  assert.equal(capped.length, 16);
  assert.equal(new Set(capped.map((m) => m.id)).size, 16);
  // First occurrence order preserved.
  assert.equal(capped[0].id, 'dup-0');
  assert.deepEqual(selectHordeRungs(many, 0), []);
});
