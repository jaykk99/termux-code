import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freeInferenceModels } from '../bin/termux-code.mjs';

test('explicit free-only mode excludes paid and unknown price routes', () => {
  const models = [{id:'free',free:true},{id:'paid',free:false},{id:'unknown'},{id:'string',free:'true'}];
  assert.deepEqual(freeInferenceModels(models,true), [models[0]]);
  assert.deepEqual(freeInferenceModels(models,false), models);
  assert.deepEqual(freeInferenceModels(null,true), []);
  assert.deepEqual(freeInferenceModels([{id:'paid',free:false}],true), []);
});
