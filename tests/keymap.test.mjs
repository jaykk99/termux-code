import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEYMAP, keymapRows, formatKeymap } from '../lib/keymap.mjs';

test('lists every implemented editor and picker shortcut', () => {
  const all = KEYMAP.map((r) => `${r.context}:${r.keys}`).join('\n');
  for (const expected of [
    'Enter', 'Shift+Enter', 'Option+Enter', 'trailing \\',
    '↑', '↓', '←', '→', 'Ctrl-A', 'Ctrl-E', 'Ctrl-K', 'Ctrl-U',
    'Ctrl-D', 'Ctrl-C', 'Tab', 'paste', 'Backspace',
    'j', 'k', 'Esc',
  ]) {
    assert.match(all, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `missing ${expected}`);
  }
});

test('has no duplicate rows and gives each a context and action', () => {
  const seen = new Set();
  for (const row of KEYMAP) {
    assert.ok(row.context && row.keys && row.action);
    const key = JSON.stringify(row);
    assert.ok(!seen.has(key), `duplicate row: ${key}`);
    seen.add(key);
  }
  assert.deepEqual(keymapRows(), KEYMAP);
  assert.match(formatKeymap(), /Ctrl-A.*start or end/);
});
