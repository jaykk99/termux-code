import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
test('audit417 prior network',()=>{assert.match(fs.readFileSync('lib/cc-script.mjs','utf8'),/network: args\.network \|\| prior\.plan\.network/);});
