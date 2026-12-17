/**
 * Error hardening (Rocket, 2026-12-12): a model-invented value or a
 * routine failure must never be a dead end. It coerces to a safe
 * default, suggests the closest valid value, or returns an error that
 * names the next step. These tests pin that class across validation,
 * permission classification, path suggestions and tool error wording.
 *
 * Run: node --test tests/error-hardening.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validateToolArgs, validateCall } from '../lib/tool-schema.mjs';
import { runTool } from '../lib/tools.mjs';
import { isReadOnlyTool, evaluatePermission } from '../lib/permission-modes.mjs';
import { planModeBlock } from '../lib/plan-mode.mjs';
import { normalizeHttpUrl, ddgSearch } from '../lib/web.mjs';
import { validateTodos } from '../lib/todo.mjs';
import { missingPathHint } from '../lib/path-suggest.mjs';

describe('validation repairs instead of bouncing', () => {
  it('parses arguments sent as a JSON string', () => {
    const got = validateToolArgs('read_file', '{"path":"a.mjs"}');
    assert.equal(got.ok, true, got.errors.join('; '));
    assert.equal(got.value.path, 'a.mjs');
  });

  it('renames obvious argument aliases onto the canonical key', () => {
    assert.equal(validateToolArgs('read_file', { file_path: 'a.mjs' }).value.path, 'a.mjs');
    assert.equal(validateToolArgs('bash', { cmd: 'ls' }).value.command, 'ls');
    assert.equal(validateToolArgs('web_search', { q: 'news' }).value.query, 'news');
    assert.equal(validateToolArgs('fetch_url', { uri: 'https://example.com' }).value.url, 'https://example.com');
    const edit = validateToolArgs('edit_file', { path: 'a.mjs', old_str: 'x', new_str: 'y' });
    assert.equal(edit.ok, true, edit.errors.join('; '));
    assert.equal(edit.value.old_string, 'x');
    assert.equal(edit.value.new_string, 'y');
    // A declared property is never rewritten: todo text stays text.
    const todo = validateToolArgs('todo', { action: 'add', text: 'ship it' });
    assert.equal(todo.ok, true, todo.errors.join('; '));
    assert.equal(todo.value.text, 'ship it');
    assert.equal(todo.value.content, undefined);
  });

  it('names the near-miss key when a required argument is missing', () => {
    const got = validateToolArgs('read_file', { pth: 'a.mjs' });
    assert.equal(got.ok, false);
    assert.match(got.errors[0], /path is required/);
    assert.match(got.errors[0], /you sent "pth"/);
  });

  it('an empty string is present: empty file and delete-text edits validate', () => {
    assert.equal(validateToolArgs('write_file', { path: 'empty.txt', content: '' }).ok, true);
    assert.equal(
      validateToolArgs('edit_file', { path: 'a.mjs', old_string: 'x', new_string: '' }).ok,
      true,
    );
  });

  it('enum spelling differences coerce, invented values still error with a suggestion', () => {
    assert.equal(validateToolArgs('todo', { action: 'READ' }).value.action, 'read');
    assert.equal(validateToolArgs('phone', { action: 'send-sms' }).value.action, 'send_sms');
    assert.equal(validateToolArgs('browser', { action: 'Open' }).value.action, 'open');
    const bad = validateToolArgs('todo', { action: 'writ' });
    assert.equal(bad.ok, false);
    assert.match(bad.errors[0], /did you mean "write"\?/);
  });

  it('proxy and session_command aliases resolve before the enum check', () => {
    assert.equal(validateToolArgs('proxy', { action: 'show' }).value.action, 'list');
    assert.equal(validateToolArgs('proxy', { action: 'set', url: 'http://p:8080' }).value.action, 'use');
    assert.equal(validateToolArgs('session_command', { command: '/context' }).value.command, 'context');
    const bad = validateToolArgs('proxy', { action: 'explode' });
    assert.equal(bad.ok, false);
    assert.match(bad.errors[0], /action must be one of "list"/);
  });

  it('nested edit items coerce and report missing fields by path', () => {
    const one = validateToolArgs('multi_edit', {
      path: 'a.mjs',
      edits: { old_str: 'x', new_str: 'y', replace_all: 'true' },
    });
    assert.equal(one.ok, true, one.errors.join('; '));
    assert.deepEqual(one.value.edits, [{ old_string: 'x', new_string: 'y', replace_all: true }]);

    const missing = validateToolArgs('multi_edit', { path: 'a.mjs', edits: [{ old_string: 'x' }] });
    assert.equal(missing.ok, false);
    assert.match(missing.errors.join(' '), /edits\[0\]\.new_string is required/);
  });

  it('an object argument sent as a JSON string parses', () => {
    const got = validateToolArgs('http_request', {
      url: 'https://api.example.com',
      headers: '{"X-Test":"1"}',
    });
    assert.equal(got.ok, true, got.errors.join('; '));
    assert.deepEqual(got.value.headers, { 'X-Test': '1' });
  });

  it('unknown tool suggests the closest real name', () => {
    const got = validateToolArgs('readfile', {});
    assert.equal(got.ok, false);
    assert.match(got.instruction, /Did you mean: read_file/);
  });

  it('structured content and argv commands coerce to text', () => {
    const write = validateToolArgs('write_file', { path: 'data.json', content: { ok: true } });
    assert.equal(write.ok, true, write.errors.join('; '));
    assert.match(write.value.content, /"ok": true/);
    const bash = validateToolArgs('bash', { command: ['node', '--version'] });
    assert.equal(bash.ok, true, bash.errors.join('; '));
    assert.equal(bash.value.command, 'node --version');
  });

  it('validateCall carries the repaired value through', () => {
    const got = validateCall({ name: 'grep', args: { query: 'needle', literal: 'yes' } });
    assert.equal(got.ok, true, got.errors.join('; '));
    assert.equal(got.value.pattern, 'needle');
    assert.equal(got.value.literal, true);
  });
});

describe('read-only calls never ask', () => {
  it('git and read_image are read-only', () => {
    assert.equal(isReadOnlyTool('git', { subcommand: 'status' }), true);
    assert.equal(isReadOnlyTool('read_image', { path: 'shot.png' }), true);
  });

  it('argument-aware splits match each tool contract', () => {
    for (const action of ['open', 'read', 'screenshot', 'scroll']) {
      assert.equal(isReadOnlyTool('browser', { action }), true, action);
    }
    for (const action of ['click', 'type']) {
      assert.equal(isReadOnlyTool('browser', { action }), false, action);
    }
    assert.equal(isReadOnlyTool('phone', { action: 'status' }), true);
    assert.equal(isReadOnlyTool('phone', { action: 'send_sms' }), false);
    assert.equal(isReadOnlyTool('phone', { action: 'own_number' }), false);
    for (const action of ['status', 'battery', 'camera_info', 'sensor_list', 'volume_get']) {
      assert.equal(isReadOnlyTool('device', { action }), true, action);
    }
    // Sensitive reads and changes keep asking: a privacy gate, kept.
    for (const action of ['contacts', 'sms_read', 'location', 'clipboard_read', 'call', 'torch']) {
      assert.equal(isReadOnlyTool('device', { action }), false, action);
    }
    assert.equal(isReadOnlyTool('http_request', { url: 'https://x.example' }), true);
    assert.equal(isReadOnlyTool('http_request', { url: 'https://x.example', method: 'get' }), true);
    assert.equal(isReadOnlyTool('http_request', { url: 'https://x.example', method: 'POST' }), false);
    assert.equal(isReadOnlyTool('process', { action: 'list' }), true);
    assert.equal(isReadOnlyTool('process', { action: 'logs' }), true);
    assert.equal(isReadOnlyTool('process', { action: 'start' }), false);
    assert.equal(isReadOnlyTool('process', { action: 'stop' }), false);
    assert.equal(isReadOnlyTool('remember', { action: 'list' }), true);
    // Internal notes only, like todo_write: add does not ask, clear does.
    assert.equal(isReadOnlyTool('remember', { action: 'add' }), true);
    assert.equal(isReadOnlyTool('remember', { action: 'clear' }), false);
  });

  it('default mode allows the reads and still asks for the writes', () => {
    const decide = (name, args) =>
      evaluatePermission({ mode: 'default', name, args, isTTY: true }).decision;
    assert.equal(decide('git', { subcommand: 'log' }), 'allow');
    assert.equal(decide('browser', { action: 'read' }), 'allow');
    assert.equal(decide('http_request', { url: 'https://x.example' }), 'allow');
    assert.equal(decide('browser', { action: 'click' }), 'ask');
    assert.equal(decide('http_request', { url: 'https://x.example', method: 'DELETE' }), 'ask');
    assert.equal(decide('write_file', { path: 'a.txt', content: 'x' }), 'ask');
  });

  it('plan mode allows read_image and still refuses mutations', () => {
    assert.equal(planModeBlock('read_image'), null);
    assert.match(planModeBlock('write_file'), /Plan mode is on/);
    assert.match(planModeBlock('bash'), /Plan mode is on/);
  });
});

describe('tool errors name the next step', () => {
  let root;
  const approve = async () => true;
  const ctx = (overrides = {}) => ({ root, approve, ...overrides });

  before(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hardening-test-'));
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.writeFile(path.join(root, 'src', 'app.mjs'), 'const answer = 42;\nconsole.log(answer);\n');
    await fs.writeFile(path.join(root, 'big.txt'), 'x'.repeat(130_000));
  });
  after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('a missing path suggests the closest real file', async () => {
    // One unambiguous match is repaired and read, naming the real
    // path, instead of an error answered by another guess.
    const out = await runTool('read_file', { path: 'src/app.js' }, ctx());
    assert.match(out, /\[Path repaired: asked src\/app\.js, read src\/app\.mjs/);
    assert.match(out, /const answer/);
    const range = await runTool('read_range', { path: 'src/ap.mjs' }, ctx());
    assert.match(range, /does not exist\. Did you mean: src\/app\.mjs\?/);
    const hint = await missingPathHint(root, 'nope/deep.txt');
    assert.match(hint, /folder nope does not exist/);
  });

  it('a swapped or fractional line range reads instead of erroring', async () => {
    const out = await runTool('read_file', { path: 'src/app.mjs', start_line: 2.9, end_line: 1 }, ctx());
    assert.match(out, /const answer/);
    const range = await runTool('read_range', { path: 'src/app.mjs', start: 0, end: '1' }, ctx());
    assert.match(range, /const answer/);
  });

  it('an oversized file points at read_range', async () => {
    const out = await runTool('read_file', { path: 'big.txt' }, ctx());
    assert.match(out, /read_range/);
  });

  it('grep on a missing path suggests, glob with no match hints', async () => {
    const grep = await runTool('grep', { pattern: 'answer', path: 'src/ap.mjs' }, ctx());
    assert.match(grep, /not found\. Did you mean: src\/app\.mjs\?/);
    const glob = await runTool('glob', { pattern: '**/*.rs' }, ctx());
    assert.match(glob, /No files match/);
    assert.match(glob, /list_dir/);
  });

  it('a malformed patch explains the shape and the simpler tool', async () => {
    const out = await runTool('apply_patch', { patch: 'not a diff at all' }, ctx());
    assert.match(out, /Could not parse the patch/);
    assert.match(out, /edit_file is simpler/);
    assert.match(out, /Nothing was written/);
  });

  it('edit on a missing file suggests the real path', async () => {
    const out = await runTool('edit_file', {
      path: 'src/app.js', old_string: '42', new_string: '43',
    }, ctx());
    assert.match(out, /does not exist/);
    assert.match(out, /Did you mean: src\/app\.mjs\?/);
  });

  it('edit with a near-miss old_string names the closest line', async () => {
    const out = await runTool('edit_file', {
      path: 'src/app.mjs',
      old_string: 'const answer = 43;\nconsole.log(answer);',
      new_string: 'const answer = 44;',
    }, ctx());
    assert.match(out, /old_string was not found/);
    assert.match(out, /closest line is 1/);
  });

  it('an edit that already matches is a no-op success', async () => {
    const out = await runTool('edit_file', {
      path: 'src/app.mjs', old_string: 'const answer = 42;', new_string: 'const answer = 42;',
    }, ctx());
    assert.doesNotMatch(out, /not found|identical/);
  });

  it('run_tests with no project check says how to pass one', async () => {
    const out = await runTool('run_tests', {}, ctx());
    assert.match(out, /No test command found/);
    assert.match(out, /pass the check explicitly/i);
  });

  it('an unknown tool names real tools instead of a bare rejection', async () => {
    const out = await runTool('frobnicate', {}, ctx());
    assert.match(out, /Unknown tool: frobnicate/);
    assert.match(out, /read_file/);
  });

  it('git accepts "status --short" and uppercase subcommands', async () => {
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-q'], { cwd: root });
    const out = await runTool('git', { subcommand: 'STATUS --short' }, ctx());
    assert.match(out, /git status: exit 0/);
    const write = await runTool('git', { subcommand: 'commit' }, ctx());
    assert.match(write, /not read-only/);
    assert.match(write, /Read-only subcommands:/);
  });

  it('a scheme-less URL gets the obvious scheme', () => {
    assert.equal(normalizeHttpUrl('example.com/page'), 'https://example.com/page');
    assert.equal(normalizeHttpUrl('localhost:8000/health'), 'http://localhost:8000/health');
    assert.equal(normalizeHttpUrl('127.0.0.1:8898/v1'), 'http://127.0.0.1:8898/v1');
    assert.equal(normalizeHttpUrl('https://example.com'), 'https://example.com');
    assert.equal(normalizeHttpUrl('not a url'), 'not a url');
  });

  it('a failed web_search names the fallback', async () => {
    const out = await ddgSearch('anything', {
      fetchImpl: async () => { throw new Error('socket hang up'); },
    });
    assert.match(out, /web_search failed/);
    assert.match(out, /fetch_url/);
  });

  it('todo statuses and content aliases coerce', () => {
    const got = validateTodos([
      { text: 'first', status: 'done' },
      { title: 'second', status: 'in-progress' },
      { content: 'third', status: 'todo' },
    ]);
    assert.equal(got.ok, true, got.error);
    assert.deepEqual(got.items.map((i) => i.status), ['completed', 'in_progress', 'pending']);
    assert.equal(validateTodos([{ content: 'x', status: 'nope' }]).ok, false);
  });
});
