import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
test('audit421 landing surfaced', () => { const s = fs.readFileSync('bin/termux-code.mjs', 'utf8'); assert.equal((s.match(/Landing:/g) || []).length, 2); assert.match(s, /Duplicate tx/); });
