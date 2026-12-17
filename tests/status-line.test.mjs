import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusBarText, statusPanelText, HELP, groupedHelp } from '../bin/termux-code.mjs';

const model = { provider: 'oneai', id: 'dealignai/deepseek', label: 'DeepSeek' };
const context = { tokens: 5000, ratio: 0.5, warn: false };

test('status line includes model, permission mode, gauge, todos and git', () => {
  const line = statusBarText({
    model,
    metrics: { usage: { prompt: 10, completion: 5 } },
    root: '/tmp/project',
    todos: [{ content: 'one', status: 'pending' }, { content: 'two', status: 'completed' }],
    permissionMode: 'acceptEdits',
    context,
    columns: 120,
  });
  assert.match(line, /oneai\/dealignai/);
  assert.match(line, /perm acceptEdits/);
  assert.match(line, /5,?000 tok|5000 tok/);
  assert.match(line, /50%/);
  assert.match(line, /project/);
  assert.match(line, /todo/i);
});

test('narrow status lines truncate instead of wrapping', () => {
  const line = statusBarText({
    model,
    root: '/tmp/a-very-long-project-name',
    todos: Array.from({ length: 4 }, (_, i) => ({ content: `step ${i}`, status: 'pending' })),
    permissionMode: 'bypass',
    context: { tokens: 120000, ratio: 0.9, warn: true },
    columns: 30,
  });
  assert.ok(line.length <= 29, line);
  assert.match(line, /tok/);
});

for (const columns of [24, 38, 72]) {
  test(`status panel shows the provider and exact context count at ${columns} columns`, () => {
    const panel = statusPanelText({
      model: { ...model, label: 'A deliberately long model title '.repeat(4), id: 'long-example-id' },
      permissionMode: 'default',
      usage: { tokens: 123456, window: 128000, ratio: 0.96 },
      todos: [],
      git: null,
      columns,
    }).replaceAll(/\x1b\[[0-9;]*m/g, '');
    assert.match(panel, /oneai/);
    assert.match(panel, /123456\/128000 tok/);
    assert.ok(panel.split('\n').every(line => line.length === columns), panel);
  });
}

test('phone-width status line never clips auto-approve or context', () => {
  for (const columns of [30, 44, 56]) {
    const line = statusBarText({
      model: { provider: 'horde', id: 'koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated' },
      root: '/tmp/project',
      todos: [{ content: 'write', status: 'in_progress' }, { content: 'b', status: 'pending' }],
      permissionMode: 'bypass',
      context: { tokens: 4433, ratio: 0.03 },
      columns,
    });
    assert.ok(line.length <= columns - 3, `${columns}: ${line}`);
    assert.match(line, /auto-approve on/);
    assert.match(line, /tok/);
  }
});

test('grouped help covers every command exactly once', () => {
  const items = groupedHelp().flatMap((g) => g.items);
  assert.equal(items.length, HELP.length);
  assert.deepEqual(items.map(([c]) => c).sort(), HELP.map(([c]) => c).sort());
});
