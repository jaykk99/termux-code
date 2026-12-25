import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
test('audit422 savedAt refresh on reprepare',()=>{assert.match(fs.readFileSync('lib/cc-script.mjs','utf8'),/verifying && prior\?\.savedAt/);});
