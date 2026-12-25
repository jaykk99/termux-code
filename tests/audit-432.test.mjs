import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
test('audit432 nonempty',()=>{assert.match(fs.readFileSync('bin/termux-code.mjs','utf8'),/isFile\(\) && statSync.*size > 0/);});
