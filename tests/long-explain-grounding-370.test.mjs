import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkClaims, EvidenceLedger, scanDeliverableContents } from '../lib/grounding.mjs';
import { runLongFormLane } from '../lib/long-form-lane.mjs';

test('harness-labelled unverified lines are not shown invented; laundering still flags', () => {
  const labelled = 'The refill rate is 1.67 tokens per second. (unverified)\nSet b = 10 for strict adherence. (unverified)';
  assert.equal(checkClaims(labelled, new EvidenceLedger()).ok, true);
  assert.deepEqual(scanDeliverableContents({ 'explain.md': labelled }, new EvidenceLedger(), { prompt: 'explanation' }), []);
  const laundered = 'Your balance is $500 today. (unverified)';
  assert.equal(checkClaims(laundered, new EvidenceLedger()).ok, false);
});

test('explanation soft numeric claims complete labelled, not auto-continue loop', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc370-'));
  const para = Array.from({ length: 260 }, (_, i) => `word${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyzabcd'[Math.floor(i / 100) % 10]}`).join(' ');
  const out = await runLongFormLane(root,
    'Write an explanation in explain.md, at least 200 words, tune for 100 requests per minute. Include a worked numeric example.', {
    routes: [{ id: 'm1', provider: 'horde', eta: 0 }],
    complete: async () => ({ text: `${para}\nThe refill rate is 1.67 tokens per second and bucket b = 10 is strict.` }),
  });
  assert.equal(out.complete, true, out.answer);
  assert.match(out.answer, /labelled unverified/);
  assert.match(fs.readFileSync(path.join(root, 'explain.md'), 'utf8'), /\(unverified\)/);
});
