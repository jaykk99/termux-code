import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
test('audit413 autopilot verified not touch', () => {
  const s = fs.readFileSync('bin/termux-code.mjs', 'utf8');
  assert.match(s, /Touched\/named file is progressed only, never verified/);
  assert.ok(!s.includes("objective.includes(String(f?.path || f).split('/').pop())"));
});
