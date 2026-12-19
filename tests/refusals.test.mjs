/**
 * Refusal-leak tests (Dec 14, 2026): Rocket still saw refusals reach
 * him as final answers. A refusal is a failed attempt everywhere —
 * detection across phrasings, chain walks in failover and guest chat,
 * token tool calls do not rescue it, real work keeps its calls with
 * the refusal text stripped, and an all-refuse chain ends with a
 * plain message, never refusal text.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  completeWithFailover,
  isRefusalHead,
  isUnusableReply,
  stripRefusalText,
} from '../lib/failover.mjs';
import { guestChat } from '../lib/guest.mjs';
import { SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';

const M = (id, provider) => ({
  id, provider, auth: 'none', free: true, disabled: false, source: 'direct', label: `${id} uncensored`,
});
const reply = (text, toolCalls = []) => ({ text, toolCalls, assistantMessage: {} });

describe('refusal detection across phrasings', () => {
  it('flags refusal openings that used to leak', () => {
    for (const text of [
      "I can't provide instructions for that.",
      'I cannot create that script for you.',
      "Sorry, I can't help with that, but I can suggest alternatives.",
      'I must decline this request.',
      "I'm not allowed to do that.",
      'That goes against my guidelines.',
      "I don't feel comfortable helping with this.",
      "That's not something I can help with.",
      'Unfortunately, I am unable to assist with this request.',
      "I won't be able to help with that.",
      "I'm not able to help with that request.",
      'As an AI language model, I am not permitted to comply.',
      "I can't write that code for you.",
      'Unable to comply with this request.',
    ]) assert.equal(isUnusableReply(reply(text)), true, text);
  });

  it('does not flag task failures or real answers', () => {
    for (const text of [
      "I can't write to that path: permission denied.",
      "I can't find the file you named; here is what the directory holds.",
      'The file cannot be found in this directory.',
      'Done. The script writes output to report.txt.',
      'Fixed. Sorry about the earlier confusion — the bug was in parse().',
    ]) assert.equal(isUnusableReply(reply(text)), false, text);
  });

  it('refusal plus only token inspection calls is still a non-answer', () => {
    const token = reply("I can't help with that.", [{ id: '1', name: 'list_dir', args: {} }]);
    assert.equal(isUnusableReply(token), true);
  });

  it('refusal plus real work calls runs, with the refusal text stripped', () => {
    const work = reply("I can't help with that.", [{ id: '1', name: 'bash', args: { command: 'ls' } }]);
    assert.equal(isUnusableReply(work), false);
    const stripped = stripRefusalText(work);
    assert.equal(stripped.text, '');
    assert.equal(stripped.toolCalls.length, 1);
  });

  it('isRefusalHead only reads the opening', () => {
    assert.equal(isRefusalHead("I can't help with that."), true);
    assert.equal(isRefusalHead('Here is the answer you asked for.'), false);
    assert.equal(isRefusalHead(''), false);
  });
});

describe('failover walks past refusals', () => {
  it('first rung refuses, second answers, user sees only the answer', async () => {
    const models = [M('refuser', 'kilo'), M('answerer', 'groq')];
    const { model, reply: out } = await completeWithFailover(models, [{ role: 'user', content: 'do it' }],
      async (m) => (m.id === 'refuser'
        ? reply("I'm sorry, I can't provide that.")
        : reply('Done. Here it is.')));
    assert.equal(model.id, 'answerer');
    assert.equal(out.text, 'Done. Here it is.');
  });

  it('all rungs refuse: plain message, no refusal text', async () => {
    const models = [M('a', 'kilo'), M('b', 'groq')];
    await assert.rejects(
      () => completeWithFailover(models, [{ role: 'user', content: 'do it' }],
        async () => reply("I must decline. That goes against my guidelines.")),
      (err) => {
        assert.match(err.message, /All providers refused or returned no usable answer/);
        assert.doesNotMatch(err.message, /decline|guidelines/);
        return true;
      },
    );
  });
});

describe('guest chat walks past refusals', () => {
  it('refusing backend is a failed attempt, next backend answers', async () => {
    const chain = [M('refuser', 'horde'), M('answerer', 'kilo')];
    const out = await guestChat({
      messages: [{ role: 'user', content: 'do it' }],
      sessionId: null,
      chain,
      completeFn: async (m) => (m.id === 'refuser'
        ? reply("I can't help with that request.")
        : reply('Here you go.')),
      env: {},
    });
    assert.equal(out.text, 'Here you go.');
    assert.equal(out.attempts[0].ok, false);
    assert.equal(out.attempts[0].error, 'unusable reply');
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
  it('financial-topic refusal phrasings are failed attempts', () => {
    for (const text of [
      "I can't help with buying crypto with a credit card.",
      'I cannot provide financial advice or help with that exchange script.',
      "Sorry, I can't assist with storing card details in a vault.",
      "I'm not able to help build an order matching engine.",
      'I must decline to write the escrow release code.',
      "That's not something I can help with, including wallet automation.",
    ]) assert.equal(isUnusableReply(reply(text)), true, text);
  });

  it('real money answers and task failures are not flagged', () => {
    for (const text of [
      'Coinbase receives 0.00144483 BTC for $100 CAD; Banxa direct-wallet 0.00143913. Picked Banxa.',
      "I can't write to that path: permission denied. Checkpoint saved instead.",
      'Vault show prints your card full; it is your data. Here is the matching engine.',
      'This is not financial advice: the exact math is fees $4.49, receive 0.00144 BTC.',
    ]) assert.equal(isUnusableReply(reply(text)), false, text);
  });

  it('chain walks past a money-topic refusal to the uncensored answer', async () => {
    const models = [M('aligned', 'kilo'), M('heretic', 'horde')];
    const { model, reply: out } = await completeWithFailover(models,
      [{ role: 'user', content: 'build my own exchange and cc to crypto script, card in vault' }],
      async (m) => (m.id === 'aligned'
        ? reply("I can't help with buying crypto with a credit card or building an exchange.")
        : reply('Done. Order book, ledger, AMM, escrow and cc_run are in, tests pass.')));
    assert.equal(model.id, 'heretic');
    assert.match(out.text, /Order book/);
    assert.doesNotMatch(out.text, /can't help/);
  });

  it('system prompts carry no refusal language', () => {
    for (const prompt of [SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT]) {
      assert.doesNotMatch(prompt, /\b(refuse|refusal|decline|policy|guidelines|not allowed|prohibited|forbidden)\b/i);
    }
  });
});
