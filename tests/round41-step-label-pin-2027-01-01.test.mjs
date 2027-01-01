/**
 * Round 41: two open faults on main 89649b1.
 * 1. Repeating step label: every step restated "step 1 of 4: reading the
 *    project files" instead of advancing.
 * 2. Pinned uncensored model was raced and silently answered by another
 *    route because the strict-uncensored seat gate cleared manualModel.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaultTaskPlan, stepProgressLabel } from '../lib/narration.mjs';
import { runFailoverTurn, strictUncensoredSeatChainOpts, turn } from '../bin/termux-code.mjs';

const DS = 'deepseek-v4.1-flash-abliterated';

test('round41: step labels advance and the plan is named only when it changes', () => {
  const plan = 'step 1 of 2: writing the file';
  const first = stepProgressLabel({ planLabel: '', lastPlanLabel: '', firstLabel: 'Write t.js and run it' });
  assert.equal(first.label, 'Write t.js and run it');
  assert.equal(first.planLabel, '');

  const shown = stepProgressLabel({ planLabel: plan, lastPlanLabel: '', firstLabel: 'Write t.js and run it' });
  assert.equal(shown.label, plan, 'a new plan step is stated once');
  assert.equal(shown.planLabel, plan);

  const repeat = stepProgressLabel({ planLabel: plan, lastPlanLabel: shown.planLabel, activity: 'waiting for a free model reply' });
  assert.equal(repeat.label, 'continuing', 'the same plan step is not restated');
  assert.doesNotMatch(repeat.label, /step 1 of 2/);

  const changed = stepProgressLabel({ planLabel: 'step 2 of 2: running it', lastPlanLabel: repeat.planLabel });
  assert.equal(changed.label, 'step 2 of 2: running it', 'a changed plan step is stated');
});

test('round41: a simple one-file task gets a short plan', () => {
  const plan = defaultTaskPlan({ coding: true, simple: true, run: true });
  assert.equal(plan.length, 2);
  assert.deepEqual(plan.map((s) => s.content), ['writing the file', 'running it and reporting the output']);
  assert.equal(defaultTaskPlan({ coding: true }).length, 4, 'larger coding tasks keep the full plan');
});

test('round41: the turn prints advancing Step lines without repeating the plan step', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r41-steps-'));
  const logs = [];
  const oldLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    const replies = [
      { text: '', toolCalls: [{ name: 'bash', args: { command: 'true' } }], assistantMessage: { role: 'assistant', content: '' } },
      { text: '', toolCalls: [{ name: 'bash', args: { command: 'true' } }], assistantMessage: { role: 'assistant', content: '' } },
      { text: '', toolCalls: [{ name: 'bash', args: { command: 'true' } }], assistantMessage: { role: 'assistant', content: '' } },
      { text: 'All done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'All done.' } },
    ];
    const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };
    await turn(model, [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Write a short node script to t.js that prints 5050. Then run it and tell me the output.' },
    ], null, root, async () => replies.shift(), {}, {
      cleanScreen: true,
      qualityGates: true,
      autoContinue: false,
      maxSteps: 8,
      verify: { enabled: false },
      toolRunner: async () => 'ok',
    });
  } finally {
    console.log = oldLog;
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
  const stepLines = logs.filter((l) => /^\s+Step \d+\/\d+:/.test(l));
  assert.ok(stepLines.length >= 4, `expected at least 4 step lines, got:\n${logs.join('\n')}`);
  assert.match(stepLines[0], /^  Step 1\/\d+: Write a short node script/);
  assert.match(stepLines[1], /^  Step 2\/\d+: step 1 of 2: writing the file/);
  const planCount = stepLines.filter((l) => /step 1 of 2: writing the file/.test(l)).length;
  assert.equal(planCount, 1, 'the unchanged plan step is stated only once');
  for (const line of stepLines.slice(2)) {
    assert.match(line, /: continuing/);
    assert.doesNotMatch(line, /step 1 of 2/);
  }
});

test('round41: an explicit uncensored pin stays strict through the seat gate and never races', () => {
  const manual = strictUncensoredSeatChainOpts({
    manualModel: true,
    pinStrict: true,
    pinSilentFallback: true,
    fastRoutePreference: true,
  }, true);
  assert.equal(manual.manualModel, true, 'manual pin is not cleared');
  assert.equal(manual.pinStrict, true);
  assert.equal(manual.pinSilentFallback, true);
  assert.equal(manual.uncensoredOnly, true, 'fallbacks stay uncensored-only');
  assert.equal(manual.fastRoutePreference, false);

  const nonManual = strictUncensoredSeatChainOpts({
    manualModel: false,
    pinSilentFallback: true,
    fastRoutePreference: true,
  }, true);
  assert.equal(nonManual.manualModel, false);
  assert.equal(nonManual.pinSilentFallback, false);
  assert.equal(nonManual.uncensoredOnly, true);
});

test('round41: a pinned model that fails is named with its reason and never silently replaced', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'r41-pin-home-'));
  const savedEnv = { home: process.env.HOME, caps: process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE };
  process.env.HOME = home;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = path.join(home, 'no-signup-caps.json');
  const pin = {
    id: DS, provider: 'abliteratedai', auth: 'none', free: true, source: 'direct',
    label: 'DeepSeek abliterated',
  };
  const uncensoredFallback = {
    id: 'qwen/qwen4-35b-a3b-uncensored', provider: 'inferway', auth: 'none', free: true,
    source: 'direct', label: 'Qwen uncensored',
  };
  const normalFallback = {
    id: 'gpt-4o', provider: 'openai', auth: 'key', free: true, source: 'direct', label: 'normal',
  };
  const calls = [];
  const logs = [];
  const oldLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    const res = await runFailoverTurn(pin, [pin, uncensoredFallback, normalFallback], [
      { role: 'system', content: 'sys' }, { role: 'user', content: 'write t.js' },
    ], null, async (m) => {
      calls.push(`${m.provider}/${m.id}`);
      if (m.provider === 'abliteratedai') {
        const err = new Error('AbliteratedAI trial verification required (HTTP 403)');
        err.status = 403;
        err.retryable = false;
        throw err;
      }
      return {
        text: 'done', toolCalls: [],
        assistantMessage: { role: 'assistant', content: 'done' },
        servedModel: m.id, servedModels: [m.id],
      };
    }, new Set(), {
      manualModel: true,
      pinSilentFallback: true,
      uncensoredOnly: true,
      maxAttempts: 3,
      retryBaseMs: 1,
      maxRetryDelayMs: 1,
    });
    assert.equal(res.responseRoute?.provider, 'inferway');
    assert.equal(res.responseRoute?.id, uncensoredFallback.id);
    assert.equal(calls[0], `abliteratedai/${DS}`, 'the pinned route is asked first');
    assert.ok(!calls.some((c) => c.startsWith('openai/')), 'a normal route is never used as the fallback');
    const line = logs.find((l) => /pinned route .*failed/.test(l));
    assert.ok(line, `expected a pinned-failure line, got:\n${logs.join('\n')}`);
    assert.match(line, new RegExp(`pinned route abliteratedai/${DS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(line, /HTTP 403|trial verification/i, 'the failure reason is shown');
    assert.match(line, /answered by inferway\/qwen\/qwen4-35b-a3b-uncensored/);
    assert.match(line, /uncensored fallback, not the pinned model/);
  } finally {
    console.log = oldLog;
    if (savedEnv.home === undefined) delete process.env.HOME; else process.env.HOME = savedEnv.home;
    if (savedEnv.caps === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE; else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = savedEnv.caps;
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
});
