import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
test('audit412 receipt binds checkpoint quote', () => {
  const s = fs.readFileSync('lib/cc-script.mjs', 'utf8');
  assert.match(s, /const quoted = priorEligible \? Number\(prior\.plan\.route\.receiveCoin\)/);
  assert.match(s, /expectedAmount: verifyTx \? quoted \* 0\.01/); // dust floor; partial legs accumulate to 90% of checkpoint quote (audit439)
  assert.match(s, /provider: prior\.plan\.route/);
  assert.match(s, /Number\(prior\.plan\.route\.receiveCoin\) > 0/);
});
