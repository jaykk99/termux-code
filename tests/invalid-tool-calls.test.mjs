/**
 * Invalid tool calls: repair, correction retry, chain walk — never a stop
 * while untried models remain. Live 2026-12-12: three invalid replies
 * from one small model stopped the run ("Model returned invalid tool
 * calls", plan 1/1 done, no files changed, not verified).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseTextToolCalls, parseToolArgs, repairToolName } from '../lib/text-tools.mjs';
import { validateCall } from '../lib/tool-schema.mjs';
import {
  completeWithFailover, FailoverError, isInvalidToolCallReply, protocolCorrection,
} from '../lib/failover.mjs';
import { taskSummaryLines } from '../lib/task-summary.mjs';
import { todosToPlan } from '../lib/todo.mjs';
import { normalizeToolCall, applyTextProtocol } from '../lib/agent.mjs';

const M = (id, provider) => ({ id, provider, auth: 'none', free: false, disabled: false, source: 'direct', label: `${id} uncensored` });
const invalidReply = (tool = 'read_file') => ({
  text: 'Working on it.',
  toolCalls: [],
  textProtocolErrors: ['{oops not json}'],
  textProtocolIntendedTool: tool,
  assistantMessage: { role: 'assistant', content: 'x' },
});
const validReply = (id) => ({
  text: '',
  toolCalls: [{ id: '1', name: 'read_file', args: { path: 'a.js' } }],
  assistantMessage: { role: 'assistant', content: `from ${id}` },
});

describe('parser repairs the dialects small models emit', () => {
  const shapes = {
    singleQuotes: `<tool_call>{'name': 'read_file', 'args': {'path': 'a.js'}}</tool_call>`,
    unquotedKeys: `<tool_call>{name: "read_file", args: {path: "a.js"}}</tool_call>`,
    pythonLiterals: `<tool_call>{"name": "bash", "args": {"command": "ls", "background": True}}</tool_call>`,
    jsonComments: `<tool_call>{"name": "read_file", /* read it */ "args": {"path": "a.js"}}</tool_call>`,
    smartQuotes: `<tool_call>{“name”: “read_file”, “args”: {“path”: “a.js”}}</tool_call>`,
    attrName: `<tool_call name="read_file">{"path": "a.js"}</tool_call>`,
    kwargsCall: `<tool_call>read_file(path="a.js")</tool_call>`,
    equalsArgs: `<tool_call>read_file path=a.js</tool_call>`,
    yamlish: `<tool_call>\nname: read_file\nargs:\n  path: a.js\n</tool_call>`,
  };
  for (const [shape, text] of Object.entries(shapes)) {
    it(`parses ${shape}`, () => {
      const r = parseTextToolCalls(text);
      assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
      assert.equal(r.calls.length, 1);
      assert.equal(r.calls[0].args.path ?? r.calls[0].args.command, shape === 'pythonLiterals' ? 'ls' : 'a.js');
    });
  }

  it('repairs namespaced, cased and separator-variant tool names', () => {
    for (const name of ['functions.read_file', 'Read_File', 'readfile', 'read-file']) {
      const r = parseTextToolCalls(`<tool_call>{"name": "${name}", "args": {"path": "a.js"}}</tool_call>`);
      assert.equal(r.calls[0].name, 'read_file', name);
    }
    assert.equal(repairToolName('definitely_not_a_tool'), null);
    assert.equal(repairToolName(''), null);
  });

  it('runs several call objects crammed into one block', () => {
    const r = parseTextToolCalls(
      '<tool_call>{"name": "read_file", "args": {"path": "a.js"}}{"name": "read_file", "args": {"path": "b.js"}}</tool_call>');
    assert.equal(r.calls.length, 2);
    assert.equal(r.errors.length, 0);
  });

  it('flags a JSON body cut off mid-value as truncated, not a format error', () => {
    const r = parseTextToolCalls('<tool_call>{"name": "write_file", "args": {"path": "a.js", "content": "hello wor');
    assert.equal(r.calls.length, 0);
    assert.equal(r.truncated, true);
  });

  it('keeps string contents intact through the lenient dialect', () => {
    const obj = parseToolArgs(`{'name': 'bash', 'args': {'command': 'echo True // not a comment'}}`);
    assert.equal(obj.args.command, 'echo True // not a comment');
  });

  it('positional args survive parsing and map onto required arguments', () => {
    const r = parseTextToolCalls('<tool_call>read_file("a.js")</tool_call>');
    assert.deepEqual(r.calls[0].args, ['a.js']);
    const verdict = validateCall(r.calls[0]);
    assert.equal(verdict.ok, true);
    assert.equal(verdict.value.path, 'a.js');

    const bare = parseTextToolCalls('<tool_call>{"name": "read_file", "args": "a.js"}</tool_call>');
    assert.equal(validateCall(bare.calls[0]).value.path, 'a.js');
  });

  it('gateway-shaped unparseable string args keep the invalid marker', () => {
    const call = normalizeToolCall({ id: '1', name: 'read_file', args: '{"path":' });
    assert.equal(typeof call.args._invalidJson, 'string');
    assert.equal(validateCall(call).ok, false);
  });

  it('shared repair layer fixes prose-wrapped calls, name variants and arg aliases', () => {
    const text = 'searching now <tool_call>{"name":"WebSearch","args":{"search_term":"hookwatch"}}</tool_call> done';
    const r = applyTextProtocol({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
    assert.equal(r.toolCalls.length, 1);
    assert.equal(r.toolCalls[0].name, 'web_search');
    assert.equal(r.toolCalls[0].args.query, 'hookwatch');
    assert.equal(isInvalidToolCallReply(r), false);
  });

  it('shared repair layer keeps two calls in one block and repairs JSON damage', () => {
    const text = '<tool_call>{"name":"read_file","args":{"file_path":"a.js",}}</tool_call>' +
      '<tool_call>{"name":"search",args:{q:"x"}}</tool_call>';
    const r = applyTextProtocol({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
    assert.equal(r.toolCalls.length, 2);
    assert.deepEqual(r.toolCalls[0].args, { path: 'a.js' });
    assert.equal(r.toolCalls[1].name, 'web_search');
    assert.equal(r.toolCalls[1].args.query, 'x');
  });

  it('a reply cut off mid-call gets a short format retry and then recovers', async () => {
    const cut = '<tool_call>{"name":"read_file","args":{"path":"a.js","content":"half';
    const good = { text: '', toolCalls: [{ id: '1', name: 'read_file', args: { path: 'a.js' } }], assistantMessage: { role: 'assistant', content: 'ok' } };
    let calls = 0;
    let hint = '';
    const { model, reply } = await completeWithFailover(
      [M('small', 'kilo')],
      [{ role: 'user', content: 'read a.js' }],
      async (m, messages) => {
        calls += 1;
        hint = String(messages[messages.length - 1]?.content || '');
        return calls === 1 ? { text: cut, toolCalls: [], assistantMessage: { role: 'assistant', content: cut } } : good;
      },
      null,
      {},
    );
    assert.equal(model.id, 'small');
    assert.equal(reply.toolCalls.length, 1);
    assert.equal(calls, 2);
    assert.match(hint, /Format retry/);
    assert.match(hint, /ONE line only/);
  });

  it('a garbled reply is treated as unusable and retried on the short hint', async () => {
    let calls = 0;
    let hint = '';
    const { reply } = await completeWithFailover(
      [M('small', 'kilo')],
      [{ role: 'user', content: 'answer' }],
      async (m, messages) => {
        calls += 1;
        hint = String(messages[messages.length - 1]?.content || '');
        return calls === 1
          ? { text: 'garbage \u0000\u0001\u0002\u0003\u0004\u0005', toolCalls: [], assistantMessage: { role: 'assistant', content: 'bad' } }
          : { text: 'clean answer', toolCalls: [], assistantMessage: { role: 'assistant', content: 'clean answer' } };
      },
      null,
      {},
    );
    assert.equal(calls, 2);
    assert.equal(reply.text, 'clean answer');
    assert.match(hint, /Format retry/);
  });
});

describe('chain recovery ladder', () => {
  it('isInvalidToolCallReply only fires when no call survived', () => {
    assert.equal(isInvalidToolCallReply(invalidReply()), true);
    assert.equal(isInvalidToolCallReply(validReply('a')), false);
    assert.equal(isInvalidToolCallReply({ ...invalidReply(), truncated: true }), false);
    assert.equal(isInvalidToolCallReply({ text: 'answer', toolCalls: [] }), false);
  });

  it('correction names the intended tool and exact shape, never raw text', () => {
    const note = protocolCorrection(invalidReply('write_file'));
    assert.match(note, /write_file/);
    assert.match(note, /<tool_call>\{"name":"write_file"/);
    assert.doesNotMatch(note, /oops/);
  });

  it('hands the correction back on the same route and recovers there', async () => {
    let calls = 0;
    const { model, reply } = await completeWithFailover(
      [M('small', 'kilo'), M('backup', 'llm7')],
      [{ role: 'user', content: 'read a.js' }],
      async (m, messages) => {
        calls++;
        const last = String(messages[messages.length - 1]?.content ?? '');
        if (last.includes('invalid tool request')) return validReply(m.id);
        return invalidReply();
      },
      null,
      {},
    );
    assert.equal(model.id, 'small');
    assert.equal(reply.toolCalls[0].name, 'read_file');
    assert.equal(calls, 2);
  });

  it('walks to the next model when the first keeps emitting invalid calls', async () => {
    const seen = [];
    const { model, reply, attempts } = await completeWithFailover(
      [M('small', 'kilo'), M('backup', 'llm7')],
      [{ role: 'user', content: 'read a.js' }],
      async (m) => {
        seen.push(m.id);
        return m.id === 'small' ? invalidReply() : validReply(m.id);
      },
      null,
      {},
    );
    assert.equal(model.id, 'backup');
    assert.equal(reply.toolCalls.length, 1);
    // small tried, correction retry on small, then the walk reached backup.
    assert.deepEqual(seen, ['small', 'small', 'backup']);
    assert.equal(attempts[0].error, 'invalid tool calls');
  });

  it('only stops when every route is exhausted, blocker named', async () => {
    await assert.rejects(
      () => completeWithFailover(
        [M('a', 'kilo'), M('b', 'llm7')],
        [{ role: 'user', content: 'read a.js' }],
        async () => invalidReply(),
        null,
        {},
      ),
      (err) => err instanceof FailoverError &&
        err.attempts.every((a) => a.error === 'invalid tool calls' || /unusable/.test(a.error)),
    );
  });
});

describe('summary plan truth', () => {
  it('a plan marked done with no work observed does not read as done', () => {
    const lines = taskSummaryLines({
      stopReason: 'tool_protocol_error',
      verification: 'not_run',
      summaryFiles: [],
      summaryChecks: [],
      summaryPlan: [{ text: 'Do the thing', done: true }],
    });
    assert.ok(lines.some((l) => l.includes('marked done (no work observed, not counted as done)')), lines.join('\n'));
    assert.ok(!lines.some((l) => /Plan: 1\/1 done/.test(l)));
  });

  it('blocked todos are not done', () => {
    const plan = todosToPlan([
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'blocked' },
    ]);
    assert.equal(plan[0].done, true);
    assert.equal(plan[1].done, false);
    assert.equal(plan[1].blocked, true);
    const lines = taskSummaryLines({
      stopReason: 'task_blocked',
      verification: 'not_run',
      summaryFiles: [{ path: 'a.js', action: 'wrote' }],
      summaryChecks: [],
      summaryPlan: plan,
    });
    assert.ok(lines.some((l) => l.includes('Plan: 1/2 done') && l.includes('blocked: b')), lines.join('\n'));
  });
});
