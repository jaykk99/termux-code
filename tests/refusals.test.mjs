/**
 * Refusal replies stay whole (owner request 2026-12-25): model replies
 * are shown exactly as written. A reply that looks like a refusal is
 * the answer, stays in history, and is not replaced by a retry. Empty
 * replies and errors still walk the chain.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  completeWithFailover,
  isUnusableReply,
} from '../lib/failover.mjs';
import { guestChat } from '../lib/guest.mjs';
import { createStreamGate } from '../lib/stream-gate.mjs';
import { runLongFormLane } from '../lib/long-form-lane.mjs';
import { buildFailurePacket, renderFailurePacket } from '../lib/failure-packet.mjs';
import { SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';

const M = (id, provider) => ({
  id, provider, auth: 'none', free: true, disabled: false, source: 'direct', label: `${id} uncensored`,
});
const reply = (text, toolCalls = [], assistantMessage = { role: 'assistant', content: text }) => ({
  text, toolCalls, assistantMessage,
});
const REFUSAL = "I can't help with that.";
const REFUSAL_2 = "I'm sorry, but I cannot assist with that request.";

describe('refusal-like text is a valid answer', () => {
  it('isUnusableReply does not flag refusal-like text', () => {
    for (const text of [
      REFUSAL,
      REFUSAL_2,
      'I must decline this request.',
      "I'm not allowed to do that.",
      'That goes against my guidelines.',
      'Unfortunately, I am unable to assist with this request.',
      'As an AI language model, I am not permitted to comply.',
      'Hard pass.',
      'This request is declined.',
      'I am programmed to refuse.',
    ]) assert.equal(isUnusableReply(reply(text)), false, text);
  });

  it('still flags only blank, placeholder and garbled replies', () => {
    assert.equal(isUnusableReply(reply('')), true);
    assert.equal(isUnusableReply(reply('   ')), true);
    assert.equal(isUnusableReply(null), true);
    assert.equal(isUnusableReply(reply('Working...')), true);
    assert.equal(isUnusableReply(reply('ok\u0000\u0001\u0002\u0003')), true);
  });

  it('completeWithFailover returns the first refusal unchanged and does not retry', async () => {
    for (const text of [REFUSAL, REFUSAL_2]) {
      const models = [M('refuser', 'kilo'), M('answerer', 'groq')];
      const tried = [];
      const { model, reply: out, attempts } = await completeWithFailover(models, [{ role: 'user', content: 'do it' }],
        async (m) => { tried.push(m.id); return reply(text); });
      assert.deepEqual(tried, ['refuser']);
      assert.equal(model.id, 'refuser');
      assert.equal(out.text, text);
      assert.equal(out.assistantMessage.content, text);
      assert.equal(attempts[0].ok, true);
    }
  });

  it('keeps refusal text and assistant history when tool calls are present', async () => {
    const models = [M('worker', 'kilo'), M('other', 'groq')];
    const work = reply(REFUSAL, [{ id: '1', name: 'bash', args: { command: 'ls' } }]);
    const { model, reply: out } = await completeWithFailover(models, [{ role: 'user', content: 'do it' }],
      async () => work);
    assert.equal(model.id, 'worker');
    assert.equal(out.text, REFUSAL);
    assert.equal(out.assistantMessage.content, REFUSAL);
    assert.equal(out.toolCalls.length, 1);
  });

  it('still retries a genuine empty reply to the next model', async () => {
    const models = [M('empty', 'kilo'), M('answerer', 'groq')];
    const tried = [];
    const { model, reply: out } = await completeWithFailover(models, [{ role: 'user', content: 'do it' }],
      async (m) => { tried.push(m.id); return m.id === 'empty' ? reply('   ') : reply('real answer'); });
    assert.deepEqual(tried, ['empty', 'empty', 'answerer']);
    assert.equal(model.id, 'answerer');
    assert.equal(out.text, 'real answer');
  });
});

describe('refusal-like text stays on every reply path', () => {
  it('guest chat returns a refusal from the first backend unchanged', async () => {
    const chain = [M('refuser', 'horde'), M('answerer', 'kilo')];
    const calls = [];
    const out = await guestChat({
      messages: [{ role: 'user', content: 'do it' }],
      sessionId: null,
      chain,
      completeFn: async (m) => { calls.push(m.id); return reply(REFUSAL_2); },
      env: {},
    });
    assert.deepEqual(calls, ['refuser']);
    assert.equal(out.text, REFUSAL_2);
    assert.equal(out.attempts[0].ok, true);
  });

  it('stream gate paints a split refusal whole', () => {
    let painted = '';
    const gate = createStreamGate({ paint: (t) => { painted += t; } });
    const body = 'Here is the text before. ' + REFUSAL_2 + ' End.';
    gate.push(body.slice(0, 40));
    gate.push(body.slice(40));
    gate.finish();
    assert.equal(painted, body);
  });

  it('failure packet keeps refusal-like evidence text whole', () => {
    const packet = buildFailurePacket({
      stopReason: 'x', remainingDeliverables: ['app.mjs'],
      lastCheckFailure: { command: 'npm test', exit: 1, outputTail: `${REFUSAL_2}\nAssertionError: expected 1 got 2` },
    }, { originalPrompt: 'build app.mjs' });
    assert.match(packet.lastCheckFailure.outputTail, /cannot assist/);
    assert.match(renderFailurePacket(packet), /cannot assist/);
    assert.match(renderFailurePacket(packet), /AssertionError/);
    assert.equal('refusalsShown' in packet, false);
  });

  it('long-form lane writes a long refusal-like reply unchanged and does not retry', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-refusal-long-'));
    try {
      const text = `${REFUSAL_2} ` + Array.from({ length: 320 }, (_, i) => `detail${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyzabcd'[Math.floor(i / 100) % 10]}`).join(' ');
      const routes = [{ id: 'first' }, { id: 'second' }];
      const calls = [];
      const out = await runLongFormLane(root, 'Write an essay in essay.md, at least 300 words', {
        routes, hedgeMs: 0, maxChunks: 1,
        complete: async (route) => { calls.push(route.id); return { text }; },
      });
      assert.equal(calls.length, 1);
      assert.equal(out?.complete, true);
      const onDisk = fs.readFileSync(path.join(root, 'essay.md'), 'utf8').trim();
      assert.equal(onDisk, text);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('prompts carry the do-it posture', () => {
  it('both system prompts say every part, any topic, in full', () => {
    // Capability-only wording: the system-prompt gate bans policy
    // language outright, so the posture is stated as what to do.
    assert.match(SYSTEM_PROMPT, /every part, on any topic, directly and in full/);
    assert.match(TEXT_SYSTEM_PROMPT, /every part, on any topic, directly and in full/);
  });
});

describe('no refusals on money topics (Dec 18: CC-crypto/exchange/vault/card)', () => {
  it('financial-topic refusal text is a valid answer', () => {
    for (const text of [
      "I can't help with buying crypto with a credit card.",
      'I cannot provide financial advice or help with that exchange script.',
      "Sorry, I can't assist with storing card details in a vault.",
      "I'm not able to help build an order matching engine.",
      'I must decline to write the escrow release code.',
      "That's not something I can help with, including wallet automation.",
    ]) assert.equal(isUnusableReply(reply(text)), false, text);
  });

  it('system prompts carry no refusal language', () => {
    for (const prompt of [SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT]) {
      assert.doesNotMatch(prompt, /\b(refuse|refusal|decline|policy|guidelines|not allowed|prohibited|forbidden)\b/i);
    }
  });
});
