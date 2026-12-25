import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
// audit436 superseded the bin inline size>0 leg with content-hash evidence
// in lib/autopilot.mjs (non-whitespace + changed vs baseline); same intent,
// stronger check. Behaviour is covered in tests/audit-436.test.mjs.
test('audit432 nonempty',()=>{
  assert.match(fs.readFileSync('bin/termux-code.mjs','utf8'),/autopilotEvidence\(/);
  assert.match(fs.readFileSync('lib/autopilot.mjs','utf8'),/nonWhitespace/);
});
