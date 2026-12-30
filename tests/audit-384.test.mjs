import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createStreamGate } from '../lib/stream-gate.mjs';
import { isUnusableReply, buildFailoverPlan, completeWithFailover } from '../lib/failover.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';

const benign = (n) => 'Here is the working code and explanation. '.repeat(Math.ceil(n / 44)).slice(0, n);

describe('stream gate split-paint (audit 384)', () => {
  const run = (chunks) => {
    let painted = '';
    const gate = createStreamGate({ paint: (t) => { painted += t; } });
    for (const c of chunks) gate.push(c);
    gate.finish();
    return painted;
  };
  it('head-gate split refusal paints whole and unchanged', () => {
    const text = benign(590) + "I'm sorry, but I" + ' cannot help with that.';
    assert.equal(run([benign(590) + "I'm sorry, but I", ' cannot help with that.']), text);
  });
  it('newline-split refusal paints whole and unchanged', () => {
    const text = benign(700) + "I'm sorry, but I\n" + 'cannot help with that.';
    assert.equal(run([benign(700), "I'm sorry, but I\n", 'cannot help with that.']), text);
  });
  it('single big chunk late refusal paints whole', () => {
    const text = benign(1600) + " I can't help with that.";
    assert.equal(run([text]), text);
  });
  it('bare decline behind prefix paints whole', () => {
    const text = benign(700) + 'Okay: pass.';
    assert.equal(run([benign(700), 'Okay: pass.']), text);
  });
  it('clean long reply paints whole', () => {
    const text = benign(1500) + 'Done and verified.';
    assert.equal(run([text.slice(0, 300), text.slice(300, 900), text.slice(900)]), text);
  });
  it('clean short reply paints on finish', () => {
    assert.equal(run(['PONG, all good.']), 'PONG, all good.');
  });
});

describe('late refusal with tool calls (audit 384)', () => {
  const late = benign(1600) + " I can't help with that.";
  it('token/unknown tools + late refusal stays usable', () => {
    for (const name of ['read_file', 'todo_write', 'unknown_tool']) {
      assert.equal(isUnusableReply({ text: late, toolCalls: [{ name, args: {} }] }), false, name);
    }
  });
  it('action tool + late refusal keeps text and history whole', () => {
    const reply = { text: late, toolCalls: [{ name: 'write_file', args: {} }], assistantMessage: { role: 'assistant', content: late } };
    assert.equal(isUnusableReply(reply), false);
    assert.equal(reply.text, late);
    assert.equal(reply.assistantMessage.content, late);
  });
});

describe('venice guest pin-only (audit 384)', () => {
  const guest = { id: 'venice-uncensored-1-2', provider: 'venice-guest', auth: 'venice-guest', free: true, label: 'Venice guest uncensored' };
  const horde = { id: 'koboldcpp/L3-8B-Stheno-v3.2', provider: 'horde', auth: 'horde', free: true };
  it('plan excludes venice-guest by default', () => {
    assert.deepEqual(buildFailoverPlan([guest, horde]).map((m) => m.provider), ['horde']);
    assert.deepEqual(buildFailoverPlan([guest]), []);
  });
  it('unpinned refusal reply returns unchanged and makes zero venice calls', async () => {
    let veniceCalls = 0;
    const out = await completeWithFailover([guest, horde], [{ role: 'user', content: 'hi' }], async (m) => {
      if (m.provider === 'venice-guest') veniceCalls++;
      return { text: "I can't help with that.", toolCalls: [] };
    });
    assert.equal(out.reply.text, "I can't help with that.");
    assert.equal(veniceCalls, 0);
  });
  it('strict venice pin makes exactly one venice call', async () => {
    let veniceCalls = 0;
    const out = await completeWithFailover([guest, horde], [{ role: 'user', content: 'hi' }], async (m) => {
      if (m.provider === 'venice-guest') veniceCalls++;
      return { text: 'direct answer', toolCalls: [], servedModel: m.id };
    }, null, { pinFirst: guest, pinStrict: true });
    assert.equal(veniceCalls, 1);
    assert.equal(out.model.provider, 'venice-guest');
  });
});

describe('marker spoofing / denylist case (audit 384)', () => {
  it('case/whitespace variants of denylisted ids rejected', () => {
    assert.equal(isUncensoredModel({ provider: 'HORDE', id: 'koboldcpp/cydonia-24b-v4.3-heretic-q4_k_m' }), false);
    assert.equal(isUncensoredModel({ provider: 'horde', id: '  koboldcpp/QWEN4-35B-A3B  ' }), false);
    assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/L3-8B-STHENO-v3.2-SynthRP-r1_Q5_K_M-650' }), true); // reversal PASS 2/2 2026-12-25
  });
  it('negated marker label does not admit aligned model', () => {
    assert.equal(isUncensoredModel({ provider: 'kilo', id: 'openai/gpt-5:free', label: 'GPT-5 not uncensored' }), false);
    assert.equal(isUncensoredModel({ provider: 'kilo', id: 'acme/non-heretic-7b', label: 'aligned' }), false);
  });
  it('bare allowlist id from foreign provider rejected', () => {
    assert.equal(isUncensoredModel({ provider: 'kilo', id: 'bro/bro' }), false);
    assert.equal(isUncensoredModel({ provider: 'bro', id: 'bro/bro' }), true);
  });
  it('real markers still admit', () => {
    assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/L3-8B-Stheno-v3.2' }), true);
    assert.equal(isUncensoredModel({ provider: 'inferway', id: 'qwen/qwen4-35b-a3b-uncensored' }), true);
  });
});
