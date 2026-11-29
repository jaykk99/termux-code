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
