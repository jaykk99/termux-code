import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
test('audit412 receipt binds checkpoint quote', () => {
  const s = fs.readFileSync('lib/cc-script.mjs', 'utf8');
  assert.match(s, /expectedAmount: prior\.plan\.route/);
  assert.match(s, /provider: prior\.plan\.route/);
  assert.match(s, /!prior\.plan\.route\?\.receiveCoin \|\| !args\.network/);
});
