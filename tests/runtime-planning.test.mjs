import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimePlanning, withRuntimePlanning } from '../lib/runtime-planning.mjs';
const base = { prompt: 'fix this project', mode: 'adaptive', effort: 'fast' };
test('responds to observed local changes and check failure', () => {
  assert.equal(runtimePlanning(base), null);
  assert.equal(runtimePlanning({...base, changedFiles:1}).effort, 'balanced');
  assert.equal(runtimePlanning({...base, changedFiles:2}).phase, 'integrate');
  assert.equal(runtimePlanning({...base, changedFiles:2, checkFailed:true}).phase, 'diagnose');
});
test('does not activate for blocked, explicit, external or sensitive tasks', () => {
  for (const input of [{blocked:true},{mode:'fast'},{mode:'deep'},{prompt:'fix the app'},{prompt:'fix this project at https://example.com'},{prompt:'fix this project to bypass security'},{prompt:'hack this project'},{prompt:'fix this project to scan targets'},{prompt:'tell me about this project'}]) {
    assert.equal(runtimePlanning({...base, changedFiles:2, checkFailed:true,...input}),null);
  }
});
test('does not replace other instructions or accumulate notes', () => {
  const original='Existing system instructions';
  const p=runtimePlanning({...base,changedFiles:2});
  const note=withRuntimePlanning(original,p);
  assert.equal(withRuntimePlanning(note,p),note);
  assert.equal(withRuntimePlanning(note,null),original);
  assert.match(note,/Local planning effort: deep/);
  assert.match(note,/Existing system instructions/);
});
