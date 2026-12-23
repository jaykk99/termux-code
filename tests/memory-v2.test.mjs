/**
 * Memory v2: auto memory under ~/.termux-code/projects/<repo>/memory,
 * 200-line / 25 KB cap, topics on demand, on/off switch, rules files,
 * CLAUDE.local.md, bounded @path imports, and survival across compaction.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  autoMemoryDir, autoMemoryFile, projectKey, appendAutoMemory, readAutoMemory,
  isAutoMemoryEnabled, setAutoMemoryEnabled, listMemoryTopics, readMemoryTopic,
  loadRulesFiles, readClaudeLocal, loadMemoryV2, expandMemoryImports,
  autoMemoryStatusLines, AUTO_MEMORY_MAX_LINES, AUTO_MEMORY_MAX_BYTES,
} from '../lib/auto-memory.mjs';
import { projectInstructions, applyProjectInstructions } from '../lib/project-context.mjs';
import { compactInPlace } from '../lib/context.mjs';
import { turn } from '../bin/termux-code.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-memv2-'));

test('auto memory path is per project under the home state dir', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    const dir = autoMemoryDir(root, { home });
    assert.equal(dir, path.join(home, '.termux-code', 'projects', projectKey(root), 'memory'));
    assert.equal(autoMemoryFile(root, { home }), path.join(dir, 'MEMORY.md'));
    const res = await appendAutoMemory(root, 'Prefer tabs over spaces', { home });
    assert.equal(res.ok, true);
    assert.equal(res.path, path.join(dir, 'MEMORY.md'));
    const text = await readFile(res.path, 'utf8');
    assert.match(text, /Prefer tabs over spaces/);
    const mem = await readAutoMemory(root, { home, env: {} });
    assert.equal(mem.enabled, true);
    assert.equal(mem.exists, true);
    assert.match(mem.text, /Prefer tabs over spaces/);
    assert.equal(mem.lines, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('MEMORY.md is capped at 200 lines and 25 KB', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    const file = autoMemoryFile(root, { home });
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, Array.from({ length: 320 }, (_, i) => `line ${i + 1}`).join('\n'));
    const byLines = await readAutoMemory(root, { home, env: {} });
    assert.equal(byLines.lines, AUTO_MEMORY_MAX_LINES);
    assert.equal(byLines.truncated, true);
    assert.match(byLines.text, /line 200/);
    assert.doesNotMatch(byLines.text, /line 201/);
    assert.ok(byLines.notes.some((n) => /200 lines/.test(n)));

    await writeFile(file, Array.from({ length: 60 }, () => 'x'.repeat(1000)).join('\n'));
    const byBytes = await readAutoMemory(root, { home, env: {} });
    assert.ok(Buffer.byteLength(byBytes.text, 'utf8') <= AUTO_MEMORY_MAX_BYTES);
    assert.equal(byBytes.truncated, true);
    assert.ok(byBytes.notes.some((n) => /25/.test(n)));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('auto memory on/off switch uses config and env override', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    const file = autoMemoryFile(root, { home });
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '- remember this\n');
    assert.equal(await isAutoMemoryEnabled(root, { home, env: {} }), true);
    await setAutoMemoryEnabled(root, false, { home });
    assert.equal(await isAutoMemoryEnabled(root, { home, env: {} }), false);
    const off = await readAutoMemory(root, { home, env: {} });
    assert.equal(off.enabled, false);
    assert.equal(off.text, '');
    assert.equal((await loadMemoryV2(root, { home, env: {} })).auto.enabled, false);
    assert.equal(await isAutoMemoryEnabled(root, { home, env: { TERMUX_CODE_AUTO_MEMORY: 'on' } }), true);
    await setAutoMemoryEnabled(root, true, { home });
    assert.equal(await isAutoMemoryEnabled(root, { home, env: {} }), true);
    assert.equal(await isAutoMemoryEnabled(root, { home, env: { TERMUX_CODE_AUTO_MEMORY: 'off' } }), false);
    assert.match(autoMemoryStatusLines(off)[0], /off/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('topic files are listed and read on demand, not loaded at start', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    const file = autoMemoryFile(root, { home });
    const dir = path.dirname(file);
    await mkdir(dir, { recursive: true });
    await writeFile(file, '- top preference\n');
    await writeFile(path.join(dir, 'deploy.md'), 'Deploy uses make ship.\n');
    await writeFile(path.join(dir, 'style.md'), 'No semicolons.\n');
    const mem = await readAutoMemory(root, { home, env: {} });
    assert.deepEqual(mem.topics, ['deploy', 'style']);
    assert.doesNotMatch(mem.text, /make ship/, 'topic bodies load on demand only');
    assert.deepEqual(await listMemoryTopics(root, { home }), ['deploy', 'style']);
    const topic = await readMemoryTopic(root, 'deploy', { home });
    assert.equal(topic.ok, true);
    assert.match(topic.text, /make ship/);
    const bad = await readMemoryTopic(root, '../secrets', { home });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /invalid memory topic/);
    const missing = await readMemoryTopic(root, 'nope', { home });
    assert.equal(missing.ok, false);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('rules files, CLAUDE.local.md and bounded @path imports load into project instructions', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    const file = autoMemoryFile(root, { home });
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '- use pnpm\n@docs/conventions.md\n@docs/missing.md\n@../outside.md\n');
    await mkdir(path.join(root, 'docs'), { recursive: true });
    await writeFile(path.join(root, 'docs', 'conventions.md'), 'Conventions: tests before commit.\n');
    await mkdir(path.join(root, '.termux-code', 'rules'), { recursive: true });
    await writeFile(path.join(root, '.termux-code', 'rules', '01-style.md'), 'Rule one: keep functions small.\n');
    await writeFile(path.join(root, '.termux-code', 'rules', '02-tests.md'), 'Rule two: no skipped tests.\n');
    await writeFile(path.join(root, '.termux-code', 'rules', 'ignore.txt'), 'Not a rule.\n');
    await writeFile(path.join(root, 'CLAUDE.local.md'), 'Local: my machine uses port 3000.\n');
    // A symlink import pointing outside root must not be followed.
    await writeFile(path.join(home, 'secret.txt'), 'TOP SECRET\n');
    await symlink(path.join(home, 'secret.txt'), path.join(root, 'docs', 'secret.md'));

    const rules = await loadRulesFiles(root);
    assert.equal(rules.files.length, 2);
    assert.match(rules.text, /keep functions small/);
    assert.match(rules.text, /no skipped tests/);
    const local = await readClaudeLocal(root);
    assert.match(local.text, /port 3000/);
    const expanded = await expandMemoryImports('- @docs/conventions.md\n- @docs/secret.md\n- @../outside.md\n', { root });
    assert.match(expanded.text, /tests before commit/);
    assert.doesNotMatch(expanded.text, /TOP SECRET/);
    assert.ok(expanded.notes.some((n) => /unsafe.*docs\/secret\.md/.test(n)));
    assert.ok(expanded.notes.some((n) => /unsafe.*outside\.md/.test(n)));
    const mem = await loadMemoryV2(root, { home, env: {} });
    assert.match(mem.text, /use pnpm/);
    assert.match(mem.text, /tests before commit/);
    assert.match(mem.text, /keep functions small/);
    assert.match(mem.text, /port 3000/);
    assert.doesNotMatch(mem.text, /TOP SECRET/);
    const note = await projectInstructions(root, { home, env: {} });
    assert.match(note, /Auto memory/);
    assert.match(note, /use pnpm/);
    assert.match(note, /Project rules/);
    assert.match(note, /CLAUDE\.local\.md/);
    assert.doesNotMatch(note, /Not a rule/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('@path imports are bounded by count and bytes and skip cycles', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'a.md'), '@b.md\nA body\n');
    await writeFile(path.join(root, 'b.md'), '@a.md\nB body\n');
    const cycle = await expandMemoryImports('@a.md\n', { root });
    assert.match(cycle.text, /A body/);
    assert.match(cycle.text, /B body/);
    assert.ok(cycle.notes.some((n) => /cycle skipped/.test(n)));

    const lines = [];
    for (let i = 0; i < 15; i++) {
      await writeFile(path.join(root, `f${i}.md`), `file ${i}\n`);
      lines.push(`@f${i}.md`);
    }
    const limited = await expandMemoryImports(lines.join('\n'), { root, maxImports: 10, maxBytes: 120 });
    assert.ok(limited.imports <= 10);
    assert.ok(Buffer.byteLength(limited.text, 'utf8') <= 120 + 4000);
    assert.ok(limited.notes.some((n) => /import cap|byte cap|truncated/.test(n)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('memory survives compaction and is re-read after it', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    await appendAutoMemory(root, 'Always answer with a one-line summary first.', { home });
    const projectNote = await projectInstructions(root, { home, env: {} });
    const messages = [
      { role: 'system', content: 'SYS' },
      { role: 'user', content: 'old message ' + 'x'.repeat(4000) },
      { role: 'assistant', content: 'old answer ' + 'y'.repeat(4000) },
      { role: 'user', content: 'new request' },
    ];
    applyProjectInstructions(messages, 'SYS', projectNote);
    assert.match(messages[0].content, /one-line summary first/);
    let compacted = null;
    const res = await compactInPlace(messages, {
      summarize: async () => 'digest of earlier turns',
      maxChars: 2500, keepChars: 1500, keepTurns: 1,
    });
    compacted = res;
    assert.ok(compacted, 'compaction should run');
    // Re-read after compaction (what the CLI onContextCompacted callback does).
    const again = await projectInstructions(root, { home, env: {} });
    assert.match(again, /one-line summary first/);
    applyProjectInstructions(messages, 'SYS', again);
    assert.match(messages[0].content, /one-line summary first/);
    assert.doesNotMatch(JSON.stringify(messages.slice(1)), /x{3000}/, 'the raw old message body is compacted away');
    assert.ok(JSON.stringify(messages).length < 6000, 'history shrinks after compaction');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('turn calls onContextCompacted when it compacts', async () => {
  const root = await tmp();
  try {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'old ' + 'a'.repeat(9000) },
      { role: 'assistant', content: 'old ' + 'b'.repeat(9000) },
      { role: 'user', content: 'new request' },
    ];
    let compacted = 0;
    const log = console.log;
    console.log = () => {};
    const prev = {
      chars: process.env.TERMUX_CODE_COMPACT_AT_CHARS,
      keep: process.env.TERMUX_CODE_KEEP_RECENT_CHARS,
      turns: process.env.TERMUX_CODE_KEEP_RECENT_TURNS,
    };
    process.env.TERMUX_CODE_COMPACT_AT_CHARS = '2000';
    process.env.TERMUX_CODE_KEEP_RECENT_CHARS = '1000';
    process.env.TERMUX_CODE_KEEP_RECENT_TURNS = '1';
    try {
      await turn({ id: 'mock', provider: 'mock', auth: 'none' }, messages, { closed: false }, root,
        async () => ({ text: 'done', toolCalls: [], assistantMessage: { role: 'assistant', content: 'done' } }),
        {}, {
          verify: { enabled: false },
          summarize: async () => 'digest',
          onContextCompacted: async () => { compacted += 1; },
        });
    } finally {
      console.log = log;
      for (const [k, v] of [['TERMUX_CODE_COMPACT_AT_CHARS', prev.chars], ['TERMUX_CODE_KEEP_RECENT_CHARS', prev.keep], ['TERMUX_CODE_KEEP_RECENT_TURNS', prev.turns]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
    assert.ok(compacted >= 1, 'onContextCompacted must fire after compaction');
  } finally { await rm(root, { recursive: true, force: true }); }
});
