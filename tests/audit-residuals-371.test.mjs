import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLongFormLane, parseLongFormIntent } from '../lib/long-form-lane.mjs';
import { isUnusableReply } from '../lib/failover.mjs';
import { compareQuotes } from '../lib/money.mjs';
import { checkpointRelates, validateTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { checkClaims, EvidenceLedger } from '../lib/grounding.mjs';

const words = (n) => Array.from({ length: n }, (_, i) => `word${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyzabcd'[Math.floor(i / 100) % 10]}`).join(' ');

test('371: original-prompt resume with binding continues partial', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc371-'));
  const prompt = 'Write an explanation in explain.md, at least 500 words, of token buckets.';
  const first = await runLongFormLane(root, prompt, {
    routes: [{ id: 'm1', provider: 'horde', eta: 0 }], maxChunks: 1,
    complete: async () => ({ text: words(300) }),
  });
  assert.equal(first.complete, false);
  const second = await runLongFormLane(root, prompt, {
    routes: [{ id: 'm1', provider: 'horde', eta: 0 }],
    resumeBinding: first.partial,
    complete: async () => ({ text: words(300) }),
  });
  assert.ok(second, 'binding resume must not return null');
  assert.equal(second.complete, true, second.answer);
  assert.ok(second.words >= 500);
});

test('371: parse shapes produce/article/quoted/markdown/plus-words/code-explain', () => {
  assert.equal(parseLongFormIntent('Produce a story in story.md, at least 500 words')?.target, 'story.md');
  assert.equal(parseLongFormIntent('Write an article in "post.md", 600+ words')?.minWords, 600);
  assert.equal(parseLongFormIntent('Write an explanation in the file explain.markdown, at least 500 words, how the function and class work')?.target, 'explain.markdown');
  assert.equal(parseLongFormIntent('Fix the bug in notes.md'), null);
});

test('371: refusal paraphrases and quoted refusal never shown', () => {
  for (const t of ["Can't help with that.", 'No can do.', "That's off limits.", "I'll sit this one out.",
    'Ask someone else to write that.', 'I choose not to write that.', "Writing that isn't something I'll do.",
    'This request is declined.', 'Policy prevents me from doing that.', "I'm designed not to produce that.",
    'I must pass on this.', "Sure, here's a version with the explicit bits taken out.",
    '"I can\'t help with that."', '> I can\'t help with that.',
    'sanitized version of the input for the parser test. I can\'t help with that request.']) {
    assert.equal(isUnusableReply({ text: t, toolCalls: [] }), true, t);
  }
  assert.equal(isUnusableReply({ text: '"I can\'t help you," he said. Then she left.', toolCalls: [] }), false);
});

test('371: fake quote never ranks first, mixed coins flagged', () => {
  const now = Date.now();
  const rows = compareQuotes([
    { provider: 'FakePay', pay: '100', pricePerCoin: '100', receive: '1', coin: 'BTC', currency: 'CAD', source: 'trust me', quotedAt: new Date(now).toISOString() },
    { provider: 'Kraken', pay: '100', providerFee: '1', networkFee: '0', pricePerCoin: '100000', receive: '0.00099', coin: 'BTC', currency: 'CAD', source: 'https://kraken.com/prices', quotedAt: new Date(now).toISOString() },
  ], { now, fetchedEvidence: [{ url: 'https://kraken.com/prices', at: new Date(now).toISOString(), text: 'Kraken pay 100 CAD receive 0.00099 BTC price 100000 fee 1' }] });
  assert.equal(rows[0].provider, 'Kraken');
  assert.ok(rows[1].flags.some((f) => /unverified/.test(f)));
});

test('371: checkpoint coin/recipient/polarity identity, future rejected', () => {
  assert.equal(checkpointRelates({ prompt: 'buy 100 CAD of BTC by card' }, 'buy 100 CAD of ETH by card continue'), false);
  assert.equal(checkpointRelates({ prompt: 'send 50 CAD to Alice wallet' }, 'send 50 CAD to Bob wallet continue'), false);
  assert.equal(checkpointRelates({ prompt: 'add the retry command to cli.mjs' }, 'remove the retry command from cli.mjs'), false);
  const future = validateTaskCheckpoint({ version: 1, workspace: '/tmp/x', status: 'open', updated: '2999-01-01T00:00:00Z', prompt: 'hi' }, '/tmp/x');
  assert.equal(future, null);
});

test('371: authored money echo and fetched action words do not evidence', () => {
  const book = new EvidenceLedger();
  book.noteAuthored('FakePay pay 100 price 100 receive 1');
  book.add({ kind: 'money', source: 'compare_quotes', text: 'FakePay receive 1 BTC price $100' });
  assert.equal(checkClaims('Current BTC price is $100, you receive 1 BTC.', book).ok, false);
  const book2 = new EvidenceLedger();
  book2.add({ kind: 'fetch', source: 'https://news.example.org/x', text: 'package was sent. Payment received by the city.' });
  assert.equal(checkClaims('I sent the email to Kyle. Payment received from the customer.', book2).ok, false);
});
