/**
 * Tests for lib/context.mjs — automatic compaction for long conversations.
 * Run: node --test tests/context.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  COMPACT_AT_CHARS,
  COMPACT_AT_MESSAGES,
  KEEP_RECENT_CHARS,
  SUMMARY_MARK,
  SUMMARY_SYSTEM,
  messageChars,
  contextChars,
  needsCompaction,
  compactionBudget,
  digest,
  chooseCut,
  microCompact,
  compactInPlace,
} from '../lib/context.mjs';
import { failureMessage } from '../lib/verify.mjs';

const u = (content) => ({ role: 'user', content });
const a = (content, tool_calls) => ({ role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) });
const tool = (content, name = 'read_file', tool_call_id) => ({ role: 'tool', name, content, tool_call_id });
const call = (name, args, id) => ({ id, function: { name, arguments: JSON.stringify(args) } });

describe('messageChars / contextChars', () => {
  it('counts string content plus tool-call JSON', () => {
    assert.equal(messageChars(u('hello')), 5);
    assert.equal(messageChars(a('hi', [call('read_file', { path: 'x.js' })])), 2 + JSON.stringify([call('read_file', { path: 'x.js' })]).length);
    assert.equal(messageChars(null), 0);
    assert.equal(messageChars(a(['block'])), JSON.stringify(['block']).length);
  });

  it('sums a whole history', () => {
    assert.equal(contextChars([u('ab'), u('cde')]), 5);
    assert.equal(contextChars([]), 0);
    assert.equal(contextChars(null), 0);
  });
});

describe('needsCompaction', () => {
  it('fires past the char budget', () => {
    assert.equal(needsCompaction([u('x'.repeat(COMPACT_AT_CHARS + 1))]), true);
    assert.equal(needsCompaction([u('short')]), false);
  });

  it('fires past the message budget', () => {
    const many = Array.from({ length: COMPACT_AT_MESSAGES + 1 }, () => u('hi'));
    assert.equal(needsCompaction(many), true);
    assert.equal(needsCompaction(Array.from({ length: COMPACT_AT_MESSAGES }, () => u('hi'))), false);
  });

  it('accepts custom budgets', () => {
    assert.equal(needsCompaction([u('12345')], { maxChars: 4 }), true);
    assert.equal(needsCompaction([u('1'), u('2')], { maxMessages: 1 }), true);
  });
});

describe('digest', () => {
  it('lists user requests oldest first', () => {
    const d = digest([u('first task'), a('ok'), u('second task')]);
    assert.match(d, /User requests, oldest first:/);
    assert.ok(d.indexOf('first task') < d.indexOf('second task'));
  });

  it('excludes a previous summary message from requests', () => {
    const d = digest([u(`${SUMMARY_MARK}\nold stuff`), u('real request')]);
    assert.doesNotMatch(d, /old stuff/);
    assert.match(d, /real request/);
  });

  it('records file tool attempts without claiming the calls succeeded', () => {
    const d = digest([
      a('', [call('read_file', { path: 'a.js' })]),
      a('', [call('write_file', { path: 'b.js' })]),
      a('', [call('edit_file', { path: 'c.js' })]),
      a('', [call('multi_edit', { path: 'd.js' })]),
    ]);
    assert.match(d, /File write attempts: b\.js \(wrote\), c\.js \(edited\), d\.js \(edited\)/);
    assert.match(d, /File read attempts: a\.js/);
  });

  it('pulls patched files out of apply_patch diffs', () => {
    const patch = '--- a/old.js\n+++ b/new.js\n@@ -1 +1 @@\n-old\n+new\n';
    const d = digest([a('', [call('apply_patch', { patch })])]);
    assert.match(d, /File write attempts: new\.js \(patched\)/);
    assert.doesNotMatch(d, /\/dev\/null/);
  });

  it('matches each command with its own result and only trusts the exit header', () => {
    const d = digest([
      a('', [
        call('bash', { command: 'npm test' }, 'tests'),
        call('read_file', { path: 'status.txt' }, 'read'),
        call('bash', { command: 'make build' }, 'build'),
        call('run_tests', {}, 'auto'),
      ]),
      tool('exit 0\noutput', 'bash', 'tests'),
      tool('exit 123\nfile content', 'read_file', 'read'),
      tool('boom\nexit 2', 'bash', 'build'),
      tool('exit 7\noutput', 'run_tests', 'auto'),
    ]);
    assert.match(d, /Commands run \(exit code\):/);
    assert.match(d, /npm test → 0/);
    assert.match(d, /make build → \?/);
    assert.match(d, /project check \(run_tests\) → 7/);
    assert.doesNotMatch(d, /→ 123/);
  });

  it('pairs Anthropic result blocks and ordered text-tool results with their calls', () => {
    const d = digest([
      a([{ type: 'tool_use', id: 'test', name: 'run_tests', input: { command: 'make test' } }]),
      u([{ type: 'tool_result', tool_use_id: 'test', content: 'exit 3\ncheck failed' }]),
      a('<tool_call>{"name":"bash","args":{"command":"echo first"}}</tool_call>\n<tool_call>{"name":"bash","args":{"command":"echo second"}}</tool_call>'),
      u('<tool_result name="bash">\nexit 0\nfirst\n</tool_result>\n\n<tool_result name="bash">\nexit 6\nsecond\n</tool_result>'),
    ]);
    assert.match(d, /make test → 3/);
    assert.match(d, /echo first → 0/);
    assert.match(d, /echo second → 6/);
  });

  it('keeps a clipped native exit status and leaves clipped text-tool results out of user requests', () => {
    const messages = [
      a('', [call('bash', { command: 'make test' }, 'test')]),
      tool('exit 4\n' + 'x'.repeat(200), 'bash', 'test'),
      a('<tool_call>{"name":"bash","args":{"command":"npm test"}}</tool_call>'),
      u('<tool_result name="bash">\nexit 6\n' + 'x'.repeat(200) + '\n</tool_result>'),
    ];
    assert.equal(microCompact(messages, { maxChars: 100, excerptChars: 48, tailChars: 30 }).changed, 2);
    const d = digest(messages);
    assert.match(d, /make test → 4/);
    assert.match(d, /npm test → \?/);
    assert.doesNotMatch(d, /User requests|micro-compacted tool result/);
  });

  it('retains a bounded diagnostic tail from the automatic verifier', async () => {
    const output = 'exit 1\n' + 'very long test output\n'.repeat(400) + '\nTestParser failed: expected one item';
    const messages = [
      u('Fix the parser'),
      a('Implementing the parser change.'),
      u(failureMessage('npm test', output, 1, 3, new Set(['parser.js']))),
      u('Keep going'),
    ];
    const compacted = await compactInPlace(messages, { force: true, keepChars: 10 });
    assert.ok(compacted);
    const summary = messages[0].content;
    assert.match(summary, /Fix the parser/);
    assert.match(summary, /Automatic verification failures:/);
    assert.match(summary, /npm test` failed \(exit 1\)/);
    assert.match(summary, /TestParser failed: expected one item/);
    assert.match(summary, /\[Current\]\nKeep going$/);
    assert.ok(summary.length < 1000);
  });

  it('leaves unknown exit codes as ?', () => {
    const d = digest([a('', [call('bash', { command: 'sleep 1' })])]);
    assert.match(d, /sleep 1 → \?/);
  });

  it('elides the middle when there are many requests', () => {
    const msgs = Array.from({ length: 15 }, (_, i) => u(`request ${i}`));
    const d = digest(msgs);
    assert.match(d, /\(3 more\)/);
    assert.match(d, /request 0/);
    assert.match(d, /request 14/);
    // The last 10 requests survive; requests 2-4 are the elided middle.
    assert.match(d, /request 7/);
    assert.doesNotMatch(d, /request 3/);
  });

  it('returns an empty string for an empty history', () => {
    assert.equal(digest([]), '');
  });

  it('clips very long request lines', () => {
    const d = digest([u('x'.repeat(500))]);
    assert.ok(d.length < 500);
    assert.match(d, /…/);
  });
});

describe('chooseCut', () => {
  const msgs = [
    u('first user turn, a fairly long request about the project'),
    a('first assistant answer, also fairly long with some detail'),
    u('second user turn with more work to do here'),
    a('second assistant answer'),
    u('latest question'),
  ];

  it('returns -1 when the whole history fits in keepChars', () => {
    assert.equal(chooseCut(msgs, 0, 10_000), -1);
  });

  it('cuts on a plain user message inside the keep window', () => {
    const cut = chooseCut(msgs, 0, 40);
    assert.ok(cut > 0);
    assert.equal(msgs[cut].role, 'user');
    assert.equal(msgs[cut].content, 'latest question');
  });

  it('never returns the start index', () => {
    assert.equal(chooseCut([u('only one')], 0, 1), -1);
  });

  it('falls back to an assistant message when no user message is in range', () => {
    const onlyAssistant = [a('one'), a('two'), a('three')];
    const cut = chooseCut(onlyAssistant, 0, 5);
    assert.ok(cut > 0);
    assert.equal(onlyAssistant[cut].role, 'assistant');
  });

  it('skips an orphaned assistant start', () => {
    // An assistant message whose tool_calls point at a result that was
    // already cut must not become the new head of the history.
    const orphaned = { role: 'assistant', content: '', tool_calls: [call('read_file', { path: 'x' })] };
    const cut = chooseCut([orphaned, a('plain answer')], 0, 5);
    assert.equal(cut, 1);
  });
});

describe('compactInPlace', () => {
  function bigHistory() {
    return [
      { role: 'system', content: 'You are a coding agent.' },
      u('build me a widget that shows the weather'),
      a('Sure, here is the plan.'),
      a('', [call('write_file', { path: 'widget.js' })]),
      tool('Wrote widget.js'),
      u('now add a settings page for it'),
      a('Done, settings are in settings.js.'),
      u('and make the widget refresh every minute'),
      a('Refreshing every minute now.'),
    ];
  }

  it('returns null when nothing exceeds the budget', async () => {
    const msgs = [u('hi')];
    assert.equal(await compactInPlace(msgs), null);
    assert.equal(msgs.length, 1);
  });

  it('compacts with force, keeps the system prompt, shrinks the history', async () => {
    // A long history: several 500-char assistant replies that the digest
    // (bounded, requests clipped at 300 chars) is far smaller than.
    const msgs = [
      { role: 'system', content: 'You are a coding agent.' },
      ...Array.from({ length: 6 }, (_, i) => [
        u(`request ${i}: please refactor the widget module`),
        a(`answer ${i}: ` + 'x'.repeat(500)),
      ]).flat(),
      u('final question about the widget'),
      a('final answer'),
    ];
    const before = contextChars(msgs);
    const res = await compactInPlace(msgs, { force: true, keepChars: 60 });
    assert.ok(res);
    assert.equal(res.before, before);
    assert.ok(res.after < before, `after ${res.after} should be < before ${before}`);
    assert.ok(res.dropped > 0);
    assert.equal(res.usedModel, false);
    assert.equal(msgs[0].role, 'system');
    assert.equal(msgs[0].content, 'You are a coding agent.');
    const joined = msgs.map((m) => String(m.content)).join('\n');
    assert.match(joined, new RegExp(SUMMARY_MARK.replace(/[[\]]/g, (c) => `\\${c}`)));
    assert.match(joined, /request 0/);
  });

  it('folds the summary into the first kept user message', async () => {
    const msgs = bigHistory();
    // keepChars 75 keeps the last user turn plus the final answer verbatim,
    // so the summary folds into that user message with a [Current] marker.
    await compactInPlace(msgs, { force: true, keepChars: 75 });
    const firstUser = msgs.find((m) => m.role === 'user');
    assert.ok(firstUser.content.startsWith(SUMMARY_MARK));
    assert.match(firstUser.content, /\[Current\]/);
    assert.match(firstUser.content, /and make the widget refresh every minute/);
  });

  it('uses the model summary when the summarizer answers', async () => {
    const msgs = bigHistory();
    const res = await compactInPlace(msgs, {
      force: true,
      keepChars: 60,
      summarize: async (prompt) => {
        assert.match(prompt, /Transcript to compress/);
        return '## What was asked\nModel summary: widget built, settings added.\n## Decisions\nSettings page added.\n## Files touched\nwidget.js and settings.js\n## What is left\nRefresh the widget every minute.';
      },
    });
    assert.equal(res.usedModel, true);
    assert.match(msgs.map((m) => String(m.content)).join('\n'), /Model summary: widget built/);
  });

  it('falls back to the digest when the summarizer times out', async () => {
    const msgs = bigHistory();
    const res = await compactInPlace(msgs, {
      force: true,
      keepChars: 60,
      timeoutMs: 10,
      summarize: () => new Promise(() => {}),
    });
    assert.equal(res.usedModel, false);
    assert.match(msgs.map((m) => String(m.content)).join('\n'), /User requests/);
  });

  it('falls back to the digest when the summarizer throws', async () => {
    const msgs = bigHistory();
    const res = await compactInPlace(msgs, {
      force: true,
      keepChars: 60,
      summarize: async () => {
        throw new Error('provider down');
      },
    });
    assert.equal(res.usedModel, false);
    assert.ok(res.dropped > 0);
  });

  it('keeps the user request previously folded into a summary', async () => {
    const msgs = bigHistory();
    await compactInPlace(msgs, { force: true, keepChars: 75 });
    msgs.push(u('write a README for the widget'), a('I will explain setup.'));
    await compactInPlace(msgs, {
      force: true, keepChars: 70, summarize: async () => '## What was asked\nBuild the widget.\n## Decisions\nWidget work continued.\n## Files touched\nwidget.js\n## What is left\nWrite the README next.',
    });
    const summary = msgs.find(m => m.role === 'user').content;
    assert.match(summary, /and make the widget refresh every minute/);
    assert.match(summary, /write a README for the widget/);
  });

  it('does not keep the CLI process alive after a fast summary', () => {
    const moduleUrl = new URL('../lib/context.mjs', import.meta.url).href;
    const script = `import { compactInPlace } from ${JSON.stringify(moduleUrl)};
      const messages = [{role:'user',content:'start'},{role:'assistant',content:'work'},{role:'user',content:'finish'}];
      const result = await compactInPlace(messages, {force:true,keepChars:10,timeoutMs:8000,summarize:async()=>'## What was asked\\nStart.\\n## Decisions\\nWork.\\n## Files touched\\nNo files named.\\n## What is left\\nFinish.'});
      if (!result?.usedModel) process.exitCode = 1;`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 1500, encoding: 'utf8' });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
  });

  it('folds a previous summary in instead of stacking summaries', async () => {
    const msgs = bigHistory();
    await compactInPlace(msgs, { force: true, keepChars: 60, summarize: async () => '## What was asked\nFirst summary marker.\n## Decisions\nWidget work continued.\n## Files touched\nwidget.js\n## What is left\nRefresh the widget.' });
    // Grow it again and compact a second time.
    msgs.push(u('one more change please'), a('done that too'));
    await compactInPlace(msgs, { force: true, keepChars: 60, summarize: async () => '## What was asked\nSecond summary marker.\n## Decisions\nWidget work continued.\n## Files touched\nNo files named.\n## What is left\nRefresh the widget.' });
    const joined = msgs.map((m) => String(m.content)).join('\n');
    assert.equal(joined.split(SUMMARY_MARK).length - 1, 1, 'exactly one summary marker');
    assert.match(joined, /Second summary marker/);
  });

  it('returns null when no clean cut exists', async () => {
    const msgs = [u('x')];
    assert.equal(await compactInPlace(msgs, { force: true, keepChars: 1 }), null);
  });

  it('SUMMARY_SYSTEM asks for a terse plain-text summary', () => {
    assert.match(SUMMARY_SYSTEM, /250 words/);
    assert.match(SUMMARY_SYSTEM, /No preamble/);
    assert.equal(KEEP_RECENT_CHARS, 18_000);
  });
});

describe('compactionBudget', () => {
  const keys = ['TERMUX_CODE_COMPACT_AT_CHARS', 'TERMUX_CODE_COMPACT_AT_MESSAGES', 'TERMUX_CODE_KEEP_RECENT_CHARS'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const restore = () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };

  it('defaults to the constants when nothing is set', () => {
    for (const k of keys) delete process.env[k];
    try {
      assert.deepEqual(compactionBudget(), { maxChars: COMPACT_AT_CHARS, maxMessages: COMPACT_AT_MESSAGES, keepChars: KEEP_RECENT_CHARS });
    } finally { restore(); }
  });

  it('honours valid overrides and falls back on junk', () => {
    process.env.TERMUX_CODE_COMPACT_AT_CHARS = '200000';
    process.env.TERMUX_CODE_COMPACT_AT_MESSAGES = '200';
    process.env.TERMUX_CODE_KEEP_RECENT_CHARS = '50000';
    try {
      assert.deepEqual(compactionBudget(), { maxChars: 200_000, maxMessages: 200, keepChars: 50_000 });
    } finally { restore(); }
    process.env.TERMUX_CODE_COMPACT_AT_CHARS = 'not a number';
    process.env.TERMUX_CODE_COMPACT_AT_MESSAGES = '0';
    process.env.TERMUX_CODE_KEEP_RECENT_CHARS = '-5';
    try {
      assert.deepEqual(compactionBudget(), { maxChars: COMPACT_AT_CHARS, maxMessages: COMPACT_AT_MESSAGES, keepChars: KEEP_RECENT_CHARS });
    } finally { restore(); }
  });

  it('needsCompaction respects an overridden budget', () => {
    const msgs = [u('x'.repeat(70_000))];
    assert.equal(needsCompaction(msgs), true);
    assert.equal(needsCompaction(msgs, { maxChars: 200_000 }), false);
  });
});
