import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HORDE_PREFERRED_ORDER, HORDE_MODEL_SETTINGS } from '../lib/models.mjs';
import { RepeatedEditGuard } from '../lib/loop-breaker.mjs';
import { autoContinueDecision, progressSignature } from '../lib/not-done.mjs';

describe('models live-probed 2026-12-24 (audit 385)', () => {
  it('Super-Nova and Gemma E4B Ultra pinned as depth, settings exact', () => {
    assert.ok(HORDE_PREFERRED_ORDER.includes('koboldcpp/L3-Super-Nova-RP-8B'));
    assert.ok(!HORDE_PREFERRED_ORDER.some((id) => /E4B/.test(id)), 'weak E4B dynamic only, not pinned');
    assert.equal(HORDE_MODEL_SETTINGS['koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic'].maxTokens, 512);
  });
});

describe('append farming (audit 385)', () => {
  it('appends past 4 count toward file thrash', () => {
    const g = new RepeatedEditGuard();
    let replan = false;
    for (let i = 0; i < 10; i++) {
      const r = g.record({ name: 'append_file', args: { path: 'src/store.mjs', chunk: `x${i}` } });
      if (r.replan) replan = true;
    }
    assert.ok(replan, 'endless appends earn a re-plan');
    assert.ok(g.shouldHold({ name: 'append_file', args: { path: 'src/store.mjs', chunk: 'y' } }), 'held after thrash cap');
  });
  it('check pass clears append count', () => {
    const g = new RepeatedEditGuard();
    for (let i = 0; i < 6; i++) g.record({ name: 'append_file', args: { path: 'a.mjs', chunk: `${i}` } });
    g.noteCheckPassed();
    assert.equal(g.shouldHold({ name: 'append_file', args: { path: 'a.mjs', chunk: 'z' } }), null);
  });
});

describe('failed-slice farming (audit 385)', () => {
  const metrics = (stopReason) => ({
    stopReason,
    verification: 'failed',
    summaryFiles: [{ path: 'app.mjs', lines: 101 }],
    summaryPlan: [{ done: true }, { done: true }, { done: true }],
    summaryChecks: [],
    deliverables: ['app.mjs'],
    reportPrompt: 'build app.mjs',
  });
  it('trivial growth at failedSlices=6 stops for any stopReason', () => {
    for (const stopReason of ['loop_detected', 'steps_without_writing', 'todos_open', 'step_budget']) {
      const m = metrics(stopReason);
      const d = autoContinueDecision(m, {
        continuations: 7, failedSlices: 6, prevRemainingCount: 1,
        lastSignature: progressSignature(m) - 1,
      });
      assert.equal(d.action, 'stop', stopReason);
    }
  });
  it('todo ticks capped in signature', () => {
    const base = metrics('step_budget');
    const many = { ...base, summaryPlan: Array.from({ length: 10 }, () => ({ done: true })) };
    assert.ok(progressSignature(many) - progressSignature(base) <= 0, 'ticks past cap earn nothing');
  });
});
