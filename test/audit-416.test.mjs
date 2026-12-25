import test from 'node:test'; import assert from 'node:assert/strict';
import { autopilotContinuation } from '../lib/autopilot.mjs';
test('audit416 anchor carries objective', () => {
  assert.match(autopilotContinuation({ cycle: 2, remainingMs: 60000, objective: 'Fix login timeout in auth.mjs' }), /Objective: Fix login timeout in auth\.mjs/);
});
