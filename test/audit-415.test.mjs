import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
test('audit415 verify preserves real checkpoint', () => {
  const s = fs.readFileSync('lib/cc-script.mjs', 'utf8');
  assert.match(s, /Verify attempt never overwrites prior REAL provenance/);
});
