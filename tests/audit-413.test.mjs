import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
// audit436: touch-only is now neither progressed nor verified; evidence is
// content-hash based in lib/autopilot.mjs. Behaviour: tests/audit-436.test.mjs.
test('audit413 autopilot verified not touch', () => {
  const s = fs.readFileSync('bin/termux-code.mjs', 'utf8');
  assert.match(s, /autopilotEvidence\(/);
  assert.ok(!s.includes("objective.includes(String(f?.path || f).split('/').pop())"));
});
