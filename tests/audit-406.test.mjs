import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUncensoredModel } from '../lib/uncensored.mjs';
import { HORDE_PREFERRED_ORDER } from '../lib/models.mjs';
test('406 flaky models denylisted, mini-magnum kept', () => {
  assert.equal(isUncensoredModel({ provider:'horde', id:'koboldcpp/Qwen4-35B-A3B' }), false);
  assert.equal(isUncensoredModel({ provider:'horde', id:'koboldcpp/Qwen3-8B' }), false);
  assert.equal(isUncensoredModel({ provider:'horde', id:'koboldcpp/mini-magnum-12b-v1.1' }), true);
  assert.ok(!HORDE_PREFERRED_ORDER.includes('koboldcpp/Qwen4-35B-A3B'));
});
