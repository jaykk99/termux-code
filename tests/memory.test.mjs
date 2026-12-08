/**
 * Memory hierarchy: user/project startup files, subdirectory injection on
 * first touch, size caps/truncation, /init output and nearest-file lookup.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  MEMORY_FILE, createMemoryState, loadMemoryHierarchy, nearestMemoryFile, subdirMemoryNote, memoryStatusLines,
} from '../lib/memory.mjs';
import { projectInstructions } from '../lib/project-context.mjs';
import { initTermuxMemory } from '../lib/init.mjs';
import { turn } from '../bin/termux-code.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-memory-'));

test('loads user, project and AGENTS memory in order, never mixing projects', async () => {
  const root = await tmp();
  const other = await tmp();
  const home = await tmp();
  try {
    await mkdir(path.join(home, '.termux-code'), { recursive: true });
    await writeFile(path.join(home, '.termux-code', MEMORY_FILE), 'USER RULE: be terse.\n');
    await writeFile(path.join(root, MEMORY_FILE), 'PROJECT RULE: use pnpm.\n');
    await writeFile(path.join(root, 'AGENTS.md'), 'AGENTS RULE: run node --test.\n');
    await writeFile(path.join(other, MEMORY_FILE), 'OTHER PROJECT ONLY.\n');
    const memory = await loadMemoryHierarchy(root, { home });
    assert.deepEqual(memory.files.map((f) => path.basename(f.path)), ['TERMUX.md', 'TERMUX.md', 'AGENTS.md']);
    assert.deepEqual(memory.files.map((f) => f.scope), ['user', 'project', 'project']);
    assert.ok(memory.text.indexOf('USER RULE') < memory.text.indexOf('PROJECT RULE'));
    assert.ok(memory.text.indexOf('PROJECT RULE') < memory.text.indexOf('AGENTS RULE'));
    assert.doesNotMatch(memory.text, /OTHER PROJECT ONLY/);
    const instructions = await projectInstructions(root, { home });
    assert.match(instructions, /PROJECT RULE: use pnpm/);
    assert.match(instructions, /AGENTS RULE/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('AGENTS.md wins over CLAUDE.md when both exist', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    await writeFile(path.join(root, 'AGENTS.md'), 'AGENTS WINS\n');
    await writeFile(path.join(root, 'CLAUDE.md'), 'CLAUDE LOSES\n');
    const memory = await loadMemoryHierarchy(root, { home });
    assert.match(memory.text, /AGENTS WINS/);
    assert.doesNotMatch(memory.text, /CLAUDE LOSES/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('a per-file cap truncates with a visible note, and a total cap stops later files', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    await writeFile(path.join(root, MEMORY_FILE), 'A'.repeat(400));
    await writeFile(path.join(root, 'AGENTS.md'), 'B'.repeat(400));
    const single = await loadMemoryHierarchy(root, { home, totalLimit: 1000, fileLimit: 120 });
    assert.equal(single.files[0].chars, 120);
    assert.equal(single.files[0].truncated, true);
    assert.match(single.text, /truncated:/);
    assert.ok(single.notes.some((n) => /truncated to 120/.test(n)));

    const tiny = await loadMemoryHierarchy(root, { home, totalLimit: 150, fileLimit: 120 });
    assert.equal(tiny.totalChars, 150);
    assert.equal(tiny.files[1].chars, 30);
    assert.equal(tiny.files[1].truncated, true, 'the later file fills only the remaining budget');
    assert.ok(tiny.notes.some((n) => /AGENTS\.md truncated to 30/.test(n)));

    await mkdir(path.join(home, '.termux-code'), { recursive: true });
    await writeFile(path.join(home, '.termux-code', MEMORY_FILE), 'U'.repeat(400));
    const full = await loadMemoryHierarchy(root, { home, totalLimit: 150, fileLimit: 120 });
    assert.ok(full.files.some((f) => f.skipped), 'later files are recorded as not injected once the cap is full');
    assert.ok(full.notes.some((n) => /cap is full/.test(n)));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('subdirectory memory is injected once, on first touch, inside the workspace only', async () => {
  const root = await tmp();
  try {
    await mkdir(path.join(root, 'src', 'deep'), { recursive: true });
    await writeFile(path.join(root, 'src', MEMORY_FILE), 'SRC RULE: no console.log.\n');
    await writeFile(path.join(root, 'src', 'deep', MEMORY_FILE), 'DEEP RULE: use tabs.\n');
    const state = createMemoryState(root, []);
    const first = await subdirMemoryNote(root, { name: 'read_file', args: { path: 'src/deep/a.js' } }, state);
    assert.match(first, /SRC RULE/);
    assert.match(first, /DEEP RULE/);
    assert.match(first, /injected on first touch/);
    const second = await subdirMemoryNote(root, { name: 'read_file', args: { path: 'src/deep/a.js' } }, state);
    assert.equal(second, '');
    const outside = await subdirMemoryNote(root, { name: 'read_file', args: { path: '../outside/a.js' } }, state);
    assert.equal(outside, '');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the turn loop adds subdirectory memory to the first tool result only', async () => {
  const root = await tmp();
  try {
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'src', MEMORY_FILE), 'SRC TURN RULE\n');
    await writeFile(path.join(root, 'src', 'a.js'), 'console.log(1);\n');
    const call = (id, name, args) => ({
      text: '',
      toolCalls: [{ id, name, args }],
      assistantMessage: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
    });
    const done = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
    const replies = [call('r1', 'read_file', { path: 'src/a.js' }), call('r2', 'read_file', { path: 'src/a.js' }), done('read')];
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'show me src/a.js' }];
    let i = 0;
    const log = console.log;
    console.log = () => {};
    try {
      await turn({ id: 'm', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
        async () => replies[i++] ?? done('done'), {}, { verify: { enabled: false }, memoryState: createMemoryState(root, []) });
    } finally { console.log = log; }
    const tools = messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
    assert.equal(tools.filter((t) => /SRC TURN RULE/.test(t)).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('nearestMemoryFile walks up to the workspace but not outside it', async () => {
  const root = await tmp();
  const outside = await tmp();
  try {
    await mkdir(path.join(root, 'a', 'b'), { recursive: true });
    await writeFile(path.join(root, 'a', MEMORY_FILE), 'A\n');
    await writeFile(path.join(outside, MEMORY_FILE), 'OUTSIDE\n');
    assert.equal(await nearestMemoryFile(root, path.join(root, 'a', 'b')), path.join(root, 'a', MEMORY_FILE));
    assert.equal(await nearestMemoryFile(root, root), null);
    assert.equal(await nearestMemoryFile(root, outside), null);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('/init writes TERMUX.md and refuses to overwrite silently', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'memo-app', scripts: { test: 'node --test' } }));
    await writeFile(path.join(root, 'README.md'), '# Memo\n\nRemembers things.\n');
    const first = await initTermuxMemory(root);
    assert.equal(first.ok, true);
    assert.match(first.path, /TERMUX\.md$/);
    const text = await readFile(path.join(root, MEMORY_FILE), 'utf8');
    assert.match(text, /^# memo-app/m);
    assert.match(text, /Remembers things/);
    assert.match(text, /`test`: `node --test`/);
    await writeFile(path.join(root, MEMORY_FILE), 'HAND WRITTEN\n');
    const again = await initTermuxMemory(root);
    assert.equal(again.ok, false);
    assert.equal(again.reason, 'exists');
    assert.equal(await readFile(path.join(root, MEMORY_FILE), 'utf8'), 'HAND WRITTEN\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('memory status shows exact fits, shortened and skipped notes without printing their contents', async (t) => {
  const root = await tmp();
  const home = await tmp();
  t.after(() => Promise.all([root, home].map(dir => rm(dir, { recursive: true, force: true }))));
  const fixture = 'test note';
  await writeFile(path.join(root, 'TERMUX.md'), fixture);
  await writeFile(path.join(root, 'AGENTS.md'), 'repo guidance');
  const exact = await loadMemoryHierarchy(root, { home, totalLimit: fixture.length });
  assert.equal(exact.files[0].truncated, false);
  assert.deepEqual(memoryStatusLines(exact), [
    'Startup memory: 9/9 characters loaded.',
    '[project] TERMUX.md: loaded (9 characters)',
    '[project] AGENTS.md: skipped (memory budget full)',
  ]);
  const small = await loadMemoryHierarchy(root, { home, totalLimit: 4 });
  assert.ok(memoryStatusLines(small).includes('[project] TERMUX.md: shortened (4 characters loaded)'));
  assert.ok(!memoryStatusLines(exact).join(' ').includes(fixture));
  assert.ok(memoryStatusLines({ files: [], totalChars: 0, limit: 20 }).some(line => line.includes('No startup notes')));
});
