import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusBarText } from '../bin/termux-code.mjs';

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
