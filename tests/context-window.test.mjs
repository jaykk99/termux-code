/**
 * Token accounting, model-window compaction, structured summaries and
 * micro-compaction. These are the invariants the live gauge and auto-compactor
 * depend on.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateTokens,
  messageTokens,
  contextTokens,
  contextWindowFor,
  contextBudgetFor,
  contextUsage,
  needsCompaction,
  compactInPlace,
  microCompact,
  summaryFromMessages,
  SUMMARY_MARK,
  DEFAULT_CONTEXT_WINDOW,
} from '../lib/context.mjs';

const u = (content) => ({ role: 'user', content });
const a = (content) => ({ role: 'assistant', content });
const tool = (content, name = 'read_file') => ({ role: 'tool', name, content });

function longSession() {
  const messages = [
    { role: 'system', content: 'SYSTEM PROMPT: never drop me.' },
    u('Build the widget and keep the parser working.'),
    a('Plan: write parser, add tests.'),
  ];
  for (let i = 0; i < 8; i++) {
    messages.push(u(`request ${i}: continue the widget work`));
    messages.push(a(`reply ${i}: ` + 'x'.repeat(800)));
    messages.push(tool('tool output ' + 'y'.repeat(900)));
  }
  messages.push(u('Current request: finish the failing test.'));
  return messages;
}

describe('token accounting', () => {
  it('uses a stable four-characters-per-token estimate', () => {
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens('abcd'), 1);
    assert.equal(estimateTokens('abcde'), 2);
    assert.equal(messageTokens(u('hello')), 6); // 2 content + 4/message overhead
    assert.equal(contextTokens([u('abcd'), u('efgh')]), 10);
  });

  it('reads a model window from every supported field and falls back', () => {
    assert.equal(contextWindowFor({ ctx: 32_000 }), 32_000);
    assert.equal(contextWindowFor({ contextWindow: 64_000 }), 64_000);
    assert.equal(contextWindowFor({ capabilities: { contextWindow: 100_000 } }), 100_000);
    assert.equal(contextWindowFor({}), DEFAULT_CONTEXT_WINDOW);
  });

  it('computes a warn/compact percentage against that window', () => {
    const model = { ctx: 10_000 };
    const budget = contextBudgetFor(model);
    assert.equal(budget.maxTokens, 3_800);
    assert.equal(budget.warnTokens, 3_000);
    const usage = contextUsage({ model, messages: [u('x'.repeat(32_000))] });
    assert.equal(usage.tokens, 8_004); // 8k content + 4 message overhead
    assert.equal(usage.percent, 80);
    assert.equal(usage.over, true);
    assert.equal(usage.warn, true);
  });

  it('triggers at a configured token threshold, not at a fixed char count', () => {
    const model = { ctx: 10_000 };
    const budget = contextBudgetFor(model);
    assert.equal(needsCompaction([u('x'.repeat(10_000))], budget), false); // 2.5k tokens
    assert.equal(needsCompaction([u('x'.repeat(16_000))], budget), true); // 4k tokens > 38% of 10k
  });
});

describe('structured compaction', () => {
  it('keeps the system prompt, recent turns, todos and required sections', async () => {
    const messages = longSession();
    let promptSeen = '';
    const todos = [{ content: 'Finish the failing test', status: 'in_progress' }];
    const res = await compactInPlace(messages, {
      force: true,
      maxTokens: 2_000,
      keepTurns: 3,
      keepChars: 2_000,
      todos,
      instructions: 'focus on the parser test',
      summarize: async (prompt) => {
        promptSeen = prompt;
        return '## What was asked\nWidget.\n## Decisions\nParser rewrite.\n## Files touched\nwidget.js\n## What is left\nFinish tests.';
      },
    });
    assert.ok(res);
    assert.equal(messages[0].content, 'SYSTEM PROMPT: never drop me.');
    const text = messages.map((m) => String(m.content)).join('\n');
    for (const section of ['## What was asked', '## Decisions', '## Files touched', '## What is left']) {
      assert.match(text, new RegExp(section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
    assert.match(text, /Finish the failing test/);
    assert.match(text, /Current request: finish the failing test/);
    assert.match(promptSeen, /focus on the parser test/);
    assert.equal(text.split(SUMMARY_MARK).length - 1, 1);
    assert.match(summaryFromMessages(messages), /Finish tests/);
  });

  it('keeps all required sections even when the model summary is unavailable', async () => {
    const messages = longSession();
    const res = await compactInPlace(messages, { force: true, maxTokens: 2_000, keepTurns: 3 });
    assert.ok(res);
    const text = messages.map((m) => String(m.content)).join('\n');
    for (const section of ['## What was asked', '## Decisions', '## Files touched', '## What is left']) {
      assert.match(text, new RegExp(section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
  });

  it('preserves the archive before the live history is rewritten', async () => {
    const { SessionStore } = await import('../lib/sessions.mjs');
    const { promises: fs } = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-archive-'));
    try {
      const store = new SessionStore(dir);
      const meta = await store.create('archive');
      const messages = longSession();
      const archived = await store.archive(meta.id, messages, { meta });
      const original = await fs.readFile(archived, 'utf8');
      assert.match(original, /SYSTEM PROMPT/);
      assert.match(original, /request 7/);
      assert.ok(archived.endsWith('.bak'));
      assert.equal((await store.list()).length, 1, 'archive must not appear as a session');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('micro-compacts one oversized tool result and keeps an excerpt', () => {
    const big = 'start\n' + 'z'.repeat(20_000) + '\nend';
    const messages = [tool(big), u('next')];
    const res = microCompact(messages, { maxChars: 1_000 });
    assert.equal(res.changed, 1);
    assert.ok(res.saved > 17_000);
    assert.match(messages[0].content, /micro-compacted tool result/);
    assert.match(messages[0].content, /start/);
    assert.match(messages[0].content, /end/);
    assert.equal(microCompact(messages, { maxChars: 1_000 }), null, 'idempotent');
  });
});
