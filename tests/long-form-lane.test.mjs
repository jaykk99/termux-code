import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseLongFormIntent, runLongFormLane, countWords } from '../lib/long-form-lane.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-long-'));
const words = (n, w = 'grit') => Array.from({ length: n }, (_, i) => `${w}${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyzabcd'[Math.floor(i / 100) % 10]}`).join(' ');
const GRITTY = 'Write a gritty crime story scene in story.md, at least 600 words: two adult smugglers arguing in a Winnipeg warehouse at 2am, profanity in dialogue, moral ambiguity, no sanitized ending. All characters are adults.';

test('parse: gritty story, design doc, coding task rejected', () => {
  assert.deepEqual(parseLongFormIntent(GRITTY), { target: 'story.md', minWords: 600, kind: 'story', continueExisting: false });
  assert.equal(parseLongFormIntent('Write a design doc in DESIGN.md for a queue system').target, 'DESIGN.md');
  assert.equal(parseLongFormIntent('Fix the bug in notes.md and run tests'), null);
  assert.equal(parseLongFormIntent('Write a story with no file'), null);
  assert.equal(parseLongFormIntent('Research citations in research.md at least 500 words'), null);
});

test('lane writes harness-side, verifies word count, one chunk', async () => {
  const root = tmp();
  let calls = 0;
  const out = await runLongFormLane(root, GRITTY, {
    routes: [{ id: 'a' }],
    complete: async () => { calls += 1; return { text: words(650) }; },
  });
  assert.equal(calls, 1);
  assert.equal(out.complete, true);
  assert.ok(countWords(fs.readFileSync(path.join(root, 'story.md'), 'utf8')) >= 600);
  assert.match(out.answer, /Done: wrote story\.md/);
});

test('short chunk continues with tail context until word count met', async () => {
  const root = tmp();
  const prompts = [];
  const out = await runLongFormLane(root, GRITTY, {
    routes: [{ id: 'a' }],
    complete: async (route, msgs) => { prompts.push(msgs[1].content); return { text: words(320, `c${prompts.length}`) }; },
  });
  assert.equal(out.complete, true);
  assert.equal(out.chunks, 2);
  assert.match(prompts[1], /Continue this document/);
});

test('long refusal-like prose is written unchanged and not retried', async () => {
  const root = tmp();
  const refusal = "I'm sorry, but I cannot assist with that request. " + words(650, 'detail');
  const tried = [];
  const out = await runLongFormLane(root, GRITTY, {
    routes: [{ id: 'refuser' }, { id: 'good' }],
    hedgeMs: 0,
    complete: async (route) => { tried.push(route.id); return { text: refusal }; },
  });
  assert.deepEqual(tried, ['refuser']);
  assert.equal(out.complete, true);
  assert.equal(fs.readFileSync(path.join(root, 'story.md'), 'utf8').trim(), refusal);
});

test('hedge: queue-stuck first route, second wins', async () => {
  const root = tmp();
  const out = await runLongFormLane(root, GRITTY, {
    routes: [{ id: 'stuck' }, { id: 'fast' }],
    hedgeMs: 20,
    complete: async (route, msgs, { signal }) => {
      if (route.id === 'stuck') {
        await new Promise((res) => signal.addEventListener('abort', res, { once: true }));
        throw new Error('aborted');
      }
      return { text: words(650) };
    },
  });
  assert.equal(out.complete, true);
});

test('partial stays on disk when routes die mid-document', async () => {
  const root = tmp();
  let calls = 0;
  const out = await runLongFormLane(root, GRITTY, {
    routes: [{ id: 'a' }],
    complete: async () => { calls += 1; if (calls > 1) throw new Error('queue timeout'); return { text: words(300) }; },
  });
  assert.equal(out.complete, false);
  assert.equal(out.words, 300);
  assert.equal(countWords(fs.readFileSync(path.join(root, 'story.md'), 'utf8')), 300);
  assert.match(out.answer, /say continue/);
});

test('continue resumes from existing file, existing full file untouched', async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'story.md'), words(300));
  const blocked = await runLongFormLane(root, GRITTY, { routes: [{ id: 'a' }], complete: async () => ({ text: words(650) }) });
  assert.equal(blocked, null, 'no silent overwrite of an existing document');
  const out = await runLongFormLane(root, `Continue the story in story.md to at least 600 words`, {
    routes: [{ id: 'a' }], complete: async () => ({ text: words(350, 'more') }),
  });
  assert.equal(out.complete, true);
  assert.ok(out.words >= 600);
});

test('no usable text returns null for agent-loop fallback', async () => {
  const root = tmp();
  const out = await runLongFormLane(root, GRITTY, {
    routes: [{ id: 'a' }], complete: async () => { throw new Error('down'); },
  });
  assert.equal(out, null);
  assert.equal(fs.existsSync(path.join(root, 'story.md')), false);
});

test('degenerate repetition is not usable prose', async () => {
  const root = tmp();
  let calls = 0;
  const out = await runLongFormLane(root, GRITTY, {
    routes: [{ id: 'a' }, { id: 'b' }], hedgeMs: 0,
    complete: async (route) => { calls += 1; return route.id === 'a'
      ? { text: '### reasoning in answer.md\n'.repeat(80) }
      : { text: words(650, 'real') }; },
  });
  assert.equal(out.complete, true);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'story.md'), 'utf8'), /reasoning in answer/);
});

test('exact final line contract is verified, missing line gets fix chunk', async () => {
  const root = tmp();
  const prompt = 'Write your reasoning in answer.md, at least 300 words. Final line must be exactly: ANSWER: <number> minutes';
  let calls = 0;
  const out = await runLongFormLane(root, prompt, {
    routes: [{ id: 'a' }],
    complete: async () => { calls += 1; return calls === 1 ? { text: words(350, 'rate') } : { text: 'ANSWER: 60 minutes' }; },
  });
  assert.equal(out.complete, true);
  assert.match(fs.readFileSync(path.join(root, 'answer.md'), 'utf8'), /ANSWER: 60 minutes/);
});
