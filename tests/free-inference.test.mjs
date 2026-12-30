import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freeInferenceModels } from '../bin/termux-code.mjs';

test('free-only mode excludes paid, unknown and opaque broker routes', () => {
  const models = [{id:'free',provider:'kilo',free:true},{id:'paid',free:false},{id:'unknown'},{id:'string',free:'true'},{id:'broker',provider:'bro',free:true}];
  assert.deepEqual(freeInferenceModels(models,true), [models[0]]);
  assert.deepEqual(freeInferenceModels(models,false), models);
  assert.deepEqual(freeInferenceModels(null,true), []);
  assert.deepEqual(freeInferenceModels(models.slice(1),true), []);
});

test('free picker hides paid, missing key, disabled, unavailable and unknown-cost entries', async () => {
  const { visibleFreePickerModels } = await import('../bin/termux-code.mjs');
  const ready = { id: 'ready', provider: 'kilo', free: true };
  const keyed = { id: 'configured-key', provider: 'llm7', free: true, available: true };
  const models = [ready, keyed, {id:'paid',free:false}, {id:'unknown'},
    {id:'missing',free:true,missingKey:'MISSING_KEY'}, {id:'disabled',free:true,disabled:true},
    {id:'unavailable',free:true,available:false}, {id:'opaque',provider:'bro',free:true}];
  assert.deepEqual(visibleFreePickerModels(models), [ready, keyed]);
  assert.deepEqual(visibleFreePickerModels([]), []);
});
