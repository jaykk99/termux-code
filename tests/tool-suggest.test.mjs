/**
 * Tests for lib/tool-suggest.mjs — did-you-mean for tool names.
 * Run: node --test tests/tool-suggest.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestToolNames } from '../lib/tool-suggest.mjs';

const NAMES = [
  'read_file', 'write_file', 'edit_file', 'multi_edit', 'apply_patch',
  'fetch_url', 'web_search', 'list_dir', 'bash', 'run_tests', 'grep',
  'todo', 'todo_write', 'checkpoint', 'browser', 'recon_anything',
];

test('separator-blind matches: readfile finds read_file', () => {
  assert.deepEqual(suggestToolNames('readfile', NAMES), ['read_file']);
  assert.deepEqual(suggestToolNames('fetchurl', NAMES), ['fetch_url']);
  assert.deepEqual(suggestToolNames('websearch', NAMES), ['web_search']);
  assert.deepEqual(suggestToolNames('listdir', NAMES), ['list_dir']);
  assert.deepEqual(suggestToolNames('run-tests', NAMES), ['run_tests']);
});

test('one-letter typos still match', () => {
  assert.deepEqual(suggestToolNames('writ_file', NAMES), ['write_file']);
  assert.deepEqual(suggestToolNames('editfile', NAMES), ['edit_file']);
  const tod = suggestToolNames('tod', NAMES);
  assert.equal(tod[0], 'todo');
});

test('gibberish with no close tool returns no suggestions', () => {
  assert.deepEqual(suggestToolNames('not_a_tool', NAMES), []);
  assert.deepEqual(suggestToolNames('zzzzqqq', NAMES), []);
  assert.deepEqual(suggestToolNames('', NAMES), []);
});

test('suggestions are capped and best-first', () => {
  const out = suggestToolNames('edit', NAMES, 2);
  assert.ok(out.length <= 2);
  assert.ok(out.includes('edit_file'));
  // Exact squashed match is never suggested: the name already exists.
  assert.deepEqual(suggestToolNames('bash', NAMES), []);
});

test('generic execution words are not guesses for a specialized tool', () => {
  assert.deepEqual(suggestToolNames('run', NAMES), []);
  assert.deepEqual(suggestToolNames('run-tets', NAMES), ['run_tests']);
  assert.deepEqual(suggestToolNames('execute', ['execute_query', 'execute_test']), []);
});
