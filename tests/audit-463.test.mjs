/**
 * Audit 463 (rank3+4): secret fragments must not survive redactValues,
 * and the token estimate must not undercount script/symbol-dense text.
 * Fake values only, built at runtime.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactValues } from '../lib/secrets-vault.mjs';
import {
  estimateTokens, messageTokens, contextTokens, contextBudgetFor,
  needsCompaction, calibrateTokenFactor, MESSAGE_OVERHEAD_TOKENS,
} from '../lib/context.mjs';

const FAKE_KEY = 'sk-' + 'Q7xK2mP9vR4tY8wZ3nB6cD1fG5hJ0sL';
const FAKE_SEED = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const FAKE_PASS = 'Sunshine-FAKE-9876-zqx';
const PAIRS = [
  { name: 'openai-key', value: FAKE_KEY },
  { name: 'seed-phrase', value: FAKE_SEED },
  { name: 'wifi-pass', value: FAKE_PASS },
];
const u = (content) => ({ role: 'user', content });

test('audit463: truncated and middle fragments of a fake key are redacted', () => {
  const truncated = redactValues(`echo ${FAKE_KEY.slice(0, 24)} done`, PAIRS);
  assert.ok(!truncated.includes(FAKE_KEY.slice(0, 24)), truncated);
  assert.match(truncated, /\[secret: openai-key\]/);
  assert.match(truncated, /echo .* done/);
  const middle = FAKE_KEY.slice(10, 22);
  const out = redactValues(`leak ${middle} end`, PAIRS);
  assert.ok(!out.includes(middle), out);
});

test('audit463: a token sharing only an 8-char substring is redacted whole', () => {
  const shared = FAKE_KEY.slice(5, 13);
  const out = redactValues(`tok zz${shared}zz end`, PAIRS);
  assert.ok(!out.includes(shared), out);
  assert.ok(!out.includes('zz'), out);
});

test('audit463: wrapped/chunked echoes are normalized and redacted', () => {
  const chunked = FAKE_KEY.match(/.{1,4}/g).join(' ');
  const out = redactValues(`key:\n${chunked}\nend`, PAIRS);
  assert.ok(!out.includes('Q7xK'), out);
  assert.ok(!out.includes('2mP9'), out);
  const wrapped = `${FAKE_KEY.slice(0, 14)}\n  ${FAKE_KEY.slice(14)}`;
  const out2 = redactValues(`key ${wrapped} end`, PAIRS);
  assert.ok(!out2.includes(FAKE_KEY.slice(14)), out2);
  const hyphen = FAKE_KEY.match(/.{1,6}/g).join('-');
  const out3 = redactValues(`key ${hyphen} end`, PAIRS);
  assert.ok(!out3.includes('Q7xK2m'), out3);
});

test('audit463: partial seed phrases redact at 3+ consecutive words', () => {
  const eight = FAKE_SEED.split(' ').slice(0, 8).join(' ');
  const out = redactValues(`seed: ${eight} (rest missing)`, PAIRS);
  assert.ok(!out.includes('sausage'), out);
  assert.ok(!out.includes('legal winner'), out);
  const three = redactValues('words wave sausage worth here', PAIRS);
  assert.ok(!three.includes('sausage'), three);
  const wrappedSeed = redactValues('legal winner\nthank year', PAIRS);
  assert.ok(!wrappedSeed.includes('legal'), wrappedSeed);
});

test('audit463: normal text and common words are kept', () => {
  const normal = 'the legal winner thanked everyone; sunshine today, the password is wrong, correct horse battery';
  assert.equal(redactValues(normal, PAIRS), normal);
  const two = 'a legal winner and a sausage sandwich';
  assert.equal(redactValues(two, PAIRS), two);
  const plain = 'deploy finished, 42 tests passed, see https://example.com/docs for details';
  assert.equal(redactValues(plain, PAIRS), plain);
});

test('audit463: ASCII estimate unchanged, CJK/non-ASCII ~1 per char', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  const prose = 'the quick brown fox jumps over the lazy dog again today';
  assert.ok(Math.abs(estimateTokens(prose) - Math.ceil(prose.length / 4)) <= 2);
  assert.equal(estimateTokens('漢字漢字漢字漢字'), 8);
  assert.equal(estimateTokens('あ'.repeat(40)), 40);
  assert.equal(estimateTokens('한'.repeat(40)), 40);
  assert.equal(estimateTokens('é'.repeat(40)), 40);
  assert.ok(estimateTokens('漢'.repeat(1600)) > 1600 / 4 * 3);
});

test('audit463: symbol/emoji dense text is not chars/4', () => {
  assert.equal(estimateTokens('!!!!'), 1); // ASCII unchanged ~4 chars/token
  assert.equal(estimateTokens('★'.repeat(100)), 50);
  assert.equal(estimateTokens('😀'.repeat(50)), 50); // emoji ~1 each
  assert.ok(estimateTokens('★★★★★★★★') > Math.ceil(8 / 4));
});

test('audit463: per-message overhead and Horde 4k compaction timing', () => {
  assert.equal(MESSAGE_OVERHEAD_TOKENS, 4);
  assert.equal(messageTokens(u('abcd')), 1 + 4);
  assert.equal(contextTokens([u('abcd'), u('efgh')]), 10);
  const budget = contextBudgetFor({ provider: 'horde', auth: 'horde' });
  assert.equal(budget.contextWindow, 4096);
  // 1600 CJK chars: chars/4 said 400 tokens (no compaction); script-aware
  // says ~1600, past the 38% compact point of a 4k window.
  assert.equal(needsCompaction([u('漢'.repeat(1600))], budget), true);
  assert.equal(needsCompaction([u('x'.repeat(1600))], budget), false);
});

test('audit463: provider usage calibrates the estimate, bounded', () => {
  assert.equal(calibrateTokenFactor(1000, null), 1);
  assert.equal(calibrateTokenFactor(1000, {}), 1);
  assert.equal(calibrateTokenFactor(10, { prompt_tokens: 5000 }), 1); // too small to trust
  const up = calibrateTokenFactor(1000, { prompt_tokens: 2000 });
  assert.ok(up > 1 && up <= 2, String(up));
  const capped = calibrateTokenFactor(1000, { prompt_tokens: 100000 }, 4);
  assert.ok(capped <= 4, String(capped));
  const floored = calibrateTokenFactor(1000, { prompt_tokens: 10 }, 0.85);
  assert.ok(floored >= 0.85, String(floored));
  assert.ok(contextTokens([u('x'.repeat(4000))], up) > contextTokens([u('x'.repeat(4000))]));
});
