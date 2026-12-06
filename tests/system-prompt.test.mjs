import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { PLAN_NOTE, DEEP_NOTE, withPlanNote, withDeepNote } from '../lib/cli-args.mjs';

/**
 * The app may describe the environment and the tools. It may not tell the
 * model what it is allowed to answer, inject a refusal policy, or hedge a
 * request. This is the regression gate for that rule.
 */
const POLICY_LANGUAGE =
  /\b(refus(?:e|es|ed|al|ing)|declin(?:e|es|ed|ing)|censor(?:ed|ing|ship)?|guardrails?|harmless|harmful|unsafe|not allowed|may not|must not|permissions?|polic(?:y|ies)|guidelines?|ethic(?:s|al)|safety|disclaimers?|moralis(?:e|ing)|lectures?)\b/i;

describe('capability-only system prompt', () => {
  it('describes tools without refusal or permission policy', () => {
    for (const text of [SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT]) {
      const hit = text.match(POLICY_LANGUAGE);
      assert.equal(hit, null, `prompt contains ${hit?.[0]}`);
    }
  });

  it('keeps the optional plan/deep notes capability-only too', () => {
    const assembled = [withPlanNote(SYSTEM_PROMPT, true), withDeepNote(SYSTEM_PROMPT, true)].join('\n');
    const hit = assembled.match(POLICY_LANGUAGE);
    assert.equal(hit, null, `assembled prompt contains ${hit?.[0]}`);
    assert.ok(assembled.includes(PLAN_NOTE.trim().split('\n')[0]));
    assert.ok(assembled.includes(DEEP_NOTE.trim().split('\n')[0]));
  });

  it('still tells the model how to use the tools', () => {
    assert.match(SYSTEM_PROMPT, /read before you write/i);
    assert.match(SYSTEM_PROMPT, /edit_file/);
    assert.match(SYSTEM_PROMPT, /checkpoint/);
  });
});
