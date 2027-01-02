/**
 * Round 48 stage 1 guard: bin/termux-code.mjs must not grow back after the
 * first split. If a real change needs more lines, update this guard and note
 * the new line count in the round report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const POST_SPLIT_LINE_COUNT = 22198;

test('round48: bin/termux-code.mjs stays at or below its post-split line count', () => {
  const text = readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  assert.ok(
    lines <= POST_SPLIT_LINE_COUNT,
    `bin/termux-code.mjs grew to ${lines} lines (post-split guard ${POST_SPLIT_LINE_COUNT}). Move new helpers to lib/ or update this guard and note the new count in the round report.`,
  );
});
