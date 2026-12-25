/**
 * Compaction replaces old turns with a summary. The task plan is the state a
 * resumed model cannot re-derive from a tail of tool results, so the digest
 * must carry the latest todo board and the current request must stay verbatim.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compactInPlace, digest, SUMMARY_MARK } from '../lib/context.mjs';

function planMessages() {
  const messages = [
    { role: 'system', content: 'system prompt' },
    { role: 'user', content: 'Build the parser and keep the plan updated.' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{
        id: 'p1',
        type: 'function',
        function: { name: 'todo', arguments: JSON.stringify({ action: 'write', items: ['Read the parser', 'Write failing tests', 'Fix the parser', 'Run the suite'] }) },
      }],
    },
    { role: 'tool', tool_call_id: 'p1', name: 'todo', content: '0/4 done\n[ ] 1. Read the parser\n[ ] 2. Write failing tests' },
  ];
  for (let i = 0; i < 20; i++) {
    messages.push({ role: 'user', content: `step ${i} ` + 'x'.repeat(600) });
    messages.push({ role: 'assistant', content: `did step ${i} ` + 'y'.repeat(600) });
  }
  messages.push({ role: 'user', content: 'Current request: finish the failing tests.' });
  return messages;
}

describe('compaction keeps task state', () => {
  it('digest includes the latest todo plan', () => {
    const text = digest(planMessages());
    assert.match(text, /Task plan \(latest todo board\)/);
    assert.match(text, /Write failing tests/);
    assert.match(text, /Run the suite/);
  });

  it('compacting leaves the plan in the summary and the current request in the tail', async () => {
    const messages = planMessages();
    const res = await compactInPlace(messages, {
      force: true,
      keepChars: 2_000,
      summarize: async () => '## What was asked\nBuild the parser.\n## Decisions\nThe parser work is half done.\n## Files touched\nNo files named.\n## What is left\nTests are the open item.',
    });
    assert.ok(res, 'compaction ran');
    const joined = messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
    assert.match(joined, new RegExp(SUMMARY_MARK.replace(/[[\]]/g, '\\$&')));
    assert.match(joined, /Write failing tests/);
    assert.match(joined, /Current request: finish the failing tests/);
    assert.match(joined, /The parser work is half done/);
  });

  it('does not lose the model summary when the todo lived in the dropped part', async () => {
    const messages = planMessages();
    await compactInPlace(messages, { force: true, keepChars: 1_500, summarize: async () => '## What was asked\nBuild the parser.\n## Decisions\nThe summary from the model.\n## Files touched\nNo files named.\n## What is left\nFinish the tests.' });
    const joined = messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    assert.match(joined, /summary from the model/);
    assert.match(joined, /Task plan/);
  });
});
