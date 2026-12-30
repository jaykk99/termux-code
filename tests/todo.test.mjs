/**
 * Structured todos: validation, one-in-progress, session persistence,
 * multi-step detection and the finish gate in the real turn loop.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  validateTodos, restoreTodos, renderTodos, todoStatus, todosToPlan,
  todoFinishGate, todoFinishNudge, completeOpenTodos, todoWriteError, requestNeedsTodos, TODO_FIRST_NUDGE,
} from '../lib/todo.mjs';
import { SessionStore } from '../lib/sessions.mjs';
import { runTool } from '../lib/tools.mjs';
import { turn } from '../bin/termux-code.mjs';

const items = [
  { content: 'Read the test', status: 'in_progress' },
  { content: 'Fix the handler', status: 'pending' },
];

function toolReply(id, name, args) {
  return {
    text: '',
    toolCalls: [{ id, name, args }],
    assistantMessage: {
      role: 'assistant', content: null,
      tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    },
  };
}
const answer = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });

async function runTurn(replies, { prompt = 'build the thing and check it', todos = [] } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-todo-turn-'));
  const messages = [{ role: 'system', content: 's' }, { role: 'user', content: prompt }];
  let i = 0;
  const log = console.log;
  let output = null;
  console.log = () => {};
  try {
    output = await turn({ id: 'm', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
      async () => replies[i++] ?? answer('done'), {}, {
        verify: { enabled: false }, todos, autoContinue: false, maxSteps: 10,
      });
  } finally { console.log = log; }
  await rm(root, { recursive: true, force: true });
  return { output, messages };
}

test('validates statuses and allows exactly one in_progress', () => {
  const ok = validateTodos(items);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.items, items);
  assert.equal(validateTodos([...items, { content: 'x', status: 'in_progress' }]).ok, false);
  assert.equal(validateTodos([{ content: '', status: 'pending' }]).ok, false);
  assert.equal(validateTodos([{ content: 'x', status: 'nope' }]).ok, false);
  assert.equal(validateTodos('not a list').ok, false);
  assert.deepEqual(restoreTodos(ok.items), items);
  assert.deepEqual(restoreTodos('bad'), []);
});

// Live 2026-12-10: two stress-test runs burned a full Horde round-trip on
// INVALID_ARGS because the model sent todo_write items as plain strings.
// Strings coerce to pending items instead of failing the whole call.
// Live 2026-12-10: a resumed debug run marked all four todo items done
// by writing "✓ ..." into the text while leaving every status pending,
// then died `todos_open` even though a local check had passed. The text
// is the model's own claim that the step is done, so a leading done
// marker on a pending item normalises to completed, marker stripped.
test('validateTodos accepts a boolean done field and reports it in errors', () => {
  const got = validateTodos([
    { content: 'Write greeting.txt', done: true },
    { content: 'Read it back', done: false },
    { content: 'Run tests', status: 'in_progress', done: true },
    { content: 'Blocked step', done: 'maybe' },
  ]);
  assert.equal(got.ok, false);
  assert.match(got.error, /got "maybe"/);
  const parsed = validateTodos([
    { content: 'Write greeting.txt', done: true },
    { content: 'Read it back', done: false },
    { content: 'Run tests', status: 'in_progress', done: true },
    { content: 'Finish docs', status: 'pending', done: true },
  ]);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.items, [
    { content: 'Write greeting.txt', status: 'completed' },
    { content: 'Read it back', status: 'pending' },
    { content: 'Run tests', status: 'in_progress' },
    { content: 'Finish docs', status: 'completed' },
  ]);
  assert.equal(todoFinishGate([parsed.items[0], parsed.items[3]]), null);
  assert.ok(todoFinishGate(parsed.items), 'one pending/in-progress item still blocks');
});

test('a leading done marker on a pending item normalises to completed', () => {
  const marked = validateTodos([
    { content: '✓ Run the test suite', status: 'pending' },
    { content: '[x] Fix the handler', status: 'pending' },
    { content: '✔ Check the output', status: 'pending' },
    { content: 'Write the report', status: 'pending' },
  ]);
  assert.equal(marked.ok, true);
  assert.deepEqual(marked.items, [
    { content: 'Run the test suite', status: 'completed' },
    { content: 'Fix the handler', status: 'completed' },
    { content: 'Check the output', status: 'completed' },
    { content: 'Write the report', status: 'pending' },
  ]);
  // A marker mid-text is not a verdict; an explicit in_progress or
  // blocked status is left alone; a bare marker with nothing after it
  // stays pending so it never becomes an empty item.
  const kept = validateTodos([
    { content: 'Run ✓ the tests', status: 'pending' },
    { content: '✓ Fix the handler', status: 'in_progress' },
    { content: '✓', status: 'pending' },
  ]);
  assert.deepEqual(kept.items, [
    { content: 'Run ✓ the tests', status: 'pending' },
    { content: '✓ Fix the handler', status: 'in_progress' },
    { content: '✓', status: 'pending' },
  ]);
  // A plain-string item marked done in the text normalises the same way.
  const strings = validateTodos(['✓ Read the test', 'Fix it']);
  assert.deepEqual(strings.items, [
    { content: 'Read the test', status: 'completed' },
    { content: 'Fix it', status: 'pending' },
  ]);
  // The finish gate now sees a fully marked list as done.
  assert.equal(todoFinishGate(marked.items.slice(0, 3)), null);
});

test('a final answer is accepted when todos were marked done in the text', async () => {
  const replies = [
    toolReply('a', 'todo_write', { items: [
      { content: '✓ Read the test', status: 'pending' },
      { content: '✓ Fix the handler', status: 'pending' },
    ] }),
    answer('All done'),
  ];
  const { output } = await runTurn(replies);
  assert.equal(output, 'All done');
});

test('string items coerce to pending; empty strings still fail', () => {
  const coerced = validateTodos(['Read the test', { content: 'Fix it', status: 'pending' }]);
  assert.equal(coerced.ok, true);
  assert.deepEqual(coerced.items, [
    { content: 'Read the test', status: 'pending' },
    { content: 'Fix it', status: 'pending' },
  ]);
  assert.equal(validateTodos(['  ']).ok, false);
  assert.equal(validateTodos([42]).ok, false);
});

// Live 2026-12-10: a checklist run and an LRU run wrote the todo list,
// then stalled on read/list calls and died todos_open with zero edits.
// The finish nudge must name the next concrete action, not just the list.
// Live 2026-12-10: a model re-sent the unchanged todo list twice
// believing that completes the work, then died with the todos open.
// An identical re-send must say so and spell out how completion works.
test('re-sending the unchanged list says nothing was marked done', async () => {
  const replies = [
    toolReply('a', 'todo_write', { items }),
    answer('done'),
  ];
  const { messages } = await runTurn(replies, { todos: items });
  const results = messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  assert.ok(results.some((r) => /identical to the current one/.test(r)), results.join('\n'));
  assert.ok(results.some((r) => /status set to "completed"/.test(r)), results.join('\n'));
});

test('todoFinishNudge names the first open item as the next step', () => {
  const nudge = todoFinishNudge([
    { content: 'Create index.html', status: 'pending' },
    { content: 'Verify it', status: 'pending' },
  ]);
  assert.match(nudge, /Next step: "Create index\.html"/);
  assert.match(nudge, /write_file, edit_file, or bash/);
});

test('renders a compact board and status line', () => {
  const board = renderTodos(items);
  assert.match(board, /\[~\] 1\. Read the test/);
  assert.match(board, /\[ \] 2\. Fix the handler/);
  assert.match(board, /0\/2 completed · 1 in progress · 1 pending/);
  assert.match(renderTodos([{ content: 'blocked thing', status: 'blocked' }]), /\[!\]/);
  assert.equal(todoStatus(items), 'todos 0/2 · Read the test');
  assert.deepEqual(todosToPlan([{ content: 'a', status: 'completed' }]).map((s) => s.done), [true]);
});

test('finish gate: an absent list never blocks the final answer; open items do', () => {
  assert.equal(todoFinishGate([]), null);
  assert.deepEqual(todoFinishGate(items), { needed: false, open: items });
  assert.equal(todoFinishGate([
    { content: 'a', status: 'completed' },
    { content: 'b', status: 'blocked' },
  ]), null);
  assert.equal(requestNeedsTodos('fix the parser and add a test'), true);
  assert.equal(requestNeedsTodos('what is this function?'), false);
});

// Live 2026-12-10: a run died todos_open because its todo_write updates
// kept failing validation (an item with status but no content). The error
// must state the contract — full list, content on every item — or the
// model loops on the same failure.
test('todoWriteError tells the model to resend the full list with content', () => {
  const msg = todoWriteError('item 1 needs non-empty content.');
  assert.match(msg, /todo_write needs a valid list: item 1 needs non-empty content\./);
  assert.match(msg, /Send the full list again/);
  assert.match(msg, /\{"content": "\.\.\.", "status": "pending"\|"in_progress"\|"completed"\|"blocked"\}/);
  assert.match(msg, /content is required on every item/);
});

test('session store persists todos across load (the --resume path)', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-todo-session-'));
  try {
    const store = new SessionStore(dir);
    const meta = await store.create('todo session');
    await store.save(meta.id, [{ role: 'user', content: 'hi' }], { todos: items });
    const loaded = await store.load(meta.id);
    assert.deepEqual(loaded.meta.todos, items);
    await store.save(meta.id, loaded.messages, { todos: [] });
    assert.deepEqual((await store.load(meta.id)).meta.todos, []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the tool accepts a list through the tool runner and rejects two in-progress items', async () => {
  let saved = null;
  const ctx = { root: process.cwd(), todoWrite: (args) => {
    const parsed = validateTodos(args.items);
    if (!parsed.ok) return `todo_write needs a valid list: ${parsed.error}`;
    saved = parsed.items;
    return renderTodos(parsed.items);
  } };
  const ok = await runTool('todo_write', { items }, ctx);
  assert.match(ok, /Read the test/);
  assert.deepEqual(saved, items);
  const bad = await runTool('todo_write', { items: [...items, { content: 'x', status: 'in_progress' }] }, ctx);
  assert.match(bad, /Only one item/);
});

test('a final answer with open todos is refused, then accepted after completion', async () => {
  const replies = [
    toolReply('a', 'todo_write', { items }),
    answer('I am done'),
    toolReply('b', 'todo_write', { items: [
      { content: 'Read the test', status: 'completed' },
      { content: 'Fix the handler', status: 'completed' },
    ] }),
    answer('All done'),
  ];
  const { output, messages } = await runTurn(replies);
  assert.equal(output, 'All done');
  assert.ok(messages.some((m) => String(m.content).includes('You cannot finish yet') || String(m.content).includes(TODO_FIRST_NUDGE)));
  assert.ok(messages.some((m) => String(m.content).includes('All done')));
});

test('a multi-step turn that never records todos is refused', async () => {
  const replies = [answer('Everything is complete')];
  const { output, messages } = await runTurn(replies, { prompt: 'build the site and add a test' });
  // No tool result yet, so the evidence gate wins; add a real tool action first.
  assert.equal(output, null);
  assert.ok(messages.length >= 2);
});

test('completeOpenTodos completes open items and leaves blocked blocked', () => {
  assert.deepEqual(completeOpenTodos([
    { content: 'a', status: 'pending' },
    { content: 'b', status: 'in_progress' },
    { content: 'c', status: 'blocked' },
    { content: 'd', status: 'completed' },
  ]), [
    { content: 'a', status: 'completed' },
    { content: 'b', status: 'completed' },
    { content: 'c', status: 'blocked' },
    { content: 'd', status: 'completed' },
  ]);
});

// Live shape 2026-12-16: a verified run whose model never ticked its
// todos left them pending in the session, the summary contradicted
// itself ("Done" over "Plan: 0/2 done · still open"), and the next
// plain-chat turn died todos_open with no answer. The verified
// conclusion syncs the session list; an inherited list neither gates
// nor summarises a fresh plain-chat turn.
test('verified finish syncs unticked todos; inherited list does not trap plain chat', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-todo-sync-'));
  const metrics = {};
  const onTodosCalls = [];
  const call = (name, args = {}) => ({
    text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
  });
  const replies = [
    call('todo_write', { items: [
      { content: 'Create api.test.js', status: 'pending' },
      { content: 'Run the tests', status: 'pending' },
    ] }),
    call('write_file', { path: 'api.test.js', content: "console.log('All tests passed!');\n" }),
    call('bash', { command: 'node api.test.js' }),
    answer('Done.'),
  ];
  const log = console.log;
  console.log = () => {};
  try {
    const out = await turn({ id: 'm', provider: 'mock', auth: 'none' },
      [{ role: 'system', content: 's' }, { role: 'user', content: 'Create api.test.js and run it' }],
      null, root, async () => replies.shift() ?? answer('Stopped.'), {}, {
        maxSteps: 6, autoContinue: false, metrics, verify: { enabled: false },
        onTodos: (next) => onTodosCalls.push(JSON.parse(JSON.stringify(next))),
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
    // Finish conclusion (2026-12-18): recorded-facts summary.
    assert.match(out, /^Done\. A project check passed/);
    assert.equal(metrics.stopReason, 'verified_answer');
    assert.deepEqual(onTodosCalls.at(-1), [
      { content: 'Create api.test.js', status: 'completed' },
      { content: 'Run the tests', status: 'completed' },
    ]);

    // The stale-list trap itself: open items inherited from an earlier
    // task must not gate or summarise a fresh plain-chat turn.
    const chatMetrics = {};
    const chatOut = await turn({ id: 'm', provider: 'mock', auth: 'none' },
      [{ role: 'system', content: 's' }, { role: 'user', content: 'what is 2+2?' }],
      null, root, async () => answer('4'), {}, {
        maxSteps: 3, autoContinue: false, metrics: chatMetrics, verify: { enabled: false },
        todos: items,
      });
    assert.equal(chatOut, '4');
    assert.equal(chatMetrics.stopReason, 'model_answer');
    assert.deepEqual(chatMetrics.summaryPlan, []);
  } finally {
    console.log = log;
    await rm(root, { recursive: true, force: true });
  }
});

test('numbered done markers normalise to completed', () => {
  // Live 2026-12-16: "1. [x] Fetch ..." items, all done-marked, died
  // todos_open because the marker was not at position zero.
  const marked = validateTodos([
    { content: '1. [x] Fetch the release info', status: 'pending' },
    { content: '2) ✓ Parse it', status: 'pending' },
    '3. [x] Write answer.md',
  ]);
  assert.deepEqual(marked.items, [
    { content: 'Fetch the release info', status: 'completed' },
    { content: 'Parse it', status: 'completed' },
    { content: 'Write answer.md', status: 'completed' },
  ]);
  assert.equal(todoFinishGate(marked.items), null);
});
