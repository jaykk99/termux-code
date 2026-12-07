import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readProjectMemory, projectInstructions, applyProjectInstructions, workspaceMarkers } from '../lib/project-context.mjs';
import { selectChatContinuity, shouldUseChatContinuity, withChatContinuity } from '../lib/chat-continuity.mjs';

describe('project-scoped instructions', () => {
  it('keeps memory separate for two repositories', async () => {
    const a = await mkdtemp(path.join(os.tmpdir(), 'tc-proj-a-'));
    const b = await mkdtemp(path.join(os.tmpdir(), 'tc-proj-b-'));
    try {
      await writeFile(path.join(a, 'MEMORY.md'), 'Project A uses Python.');
      await writeFile(path.join(b, 'MEMORY.md'), 'Project B uses JavaScript.');
      assert.match(await projectInstructions(a), /Project A uses Python/);
      assert.doesNotMatch(await projectInstructions(b), /Project A uses Python/);
      assert.match(await projectInstructions(b), /Project B uses JavaScript/);
    } finally { await rm(a, { recursive: true, force: true }); await rm(b, { recursive: true, force: true }); }
  });
  it('does not fail for an absent memory file', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tc-no-memory-'));
    try { assert.equal(await readProjectMemory(d), ''); } finally { await rm(d, { recursive: true, force: true }); }
  });
  it('replaces stale session context instead of duplicating it', () => {
    const msgs = [{ role: 'system', content: 'Old project data' }, { role: 'user', content: 'continue' }];
    applyProjectInstructions(msgs, 'Base', '\nNew project data');
    assert.equal(msgs.length, 2);
    assert.equal(msgs[0].content, 'Base\nNew project data');
    applyProjectInstructions(msgs, 'Base', '\nNew project data');
    assert.equal(msgs.length, 2);
  });
  it('reads an AGENTS.md or CLAUDE.md brief automatically', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tc-brief-'));
    try {
      await writeFile(path.join(d, 'AGENTS.md'), 'Use pnpm and the src/ layout.');
      assert.match(await projectInstructions(d), /Use pnpm and the src\/ layout/);
      assert.match(await projectInstructions(d), /Project brief AGENTS.md/);
      await writeFile(path.join(d, 'CLAUDE.md'), 'CLAUDE brief should not shadow AGENTS.');
      assert.doesNotMatch(await projectInstructions(d), /CLAUDE brief should not shadow/);
    } finally { await rm(d, { recursive: true, force: true }); }
  });

  it('falls back to CLAUDE.md when there is no AGENTS.md', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tc-claude-brief-'));
    try {
      await writeFile(path.join(d, 'CLAUDE.md'), 'Run the suite with node --test.');
      assert.match(await projectInstructions(d), /Run the suite with node --test/);
      assert.match(await projectInstructions(d), /Project brief CLAUDE.md/);
    } finally { await rm(d, { recursive: true, force: true }); }
  });

  it('truncates memory before injection', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tc-big-memory-'));
    try {
      await writeFile(path.join(d, 'MEMORY.md'), 'x'.repeat(17000));
      assert.equal((await readProjectMemory(d)).length, 12000);
    } finally { await rm(d, { recursive: true, force: true }); }
  });
});

describe('bounded workspace inventory', () => {
  it('detects conventional markers without reading contents or arbitrary names', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tc-markers-'));
    try {
      await writeFile(path.join(d, 'package.json'), 'PRIVATE_MANIFEST_CONTENT');
      await mkdir(path.join(d, 'tests'));
      await writeFile(path.join(d, '.env'), 'PRIVATE_ENV_CONTENT');
      await symlink(path.join(d, '.env'), path.join(d, 'README.md'));
      assert.deepEqual(await workspaceMarkers(d), ['package.json', 'tests']);
      const instructions = await projectInstructions(d);
      assert.match(instructions, /presence only, not verified contents/);
      assert.match(instructions, /package\.json, tests/);
      assert.doesNotMatch(instructions, /PRIVATE_|\.env|README\.md/);
    } finally { await rm(d, { recursive: true, force: true }); }
  });
  it('reports a workspace without markers without inventing its type', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tc-empty-'));
    try {
      assert.deepEqual(await workspaceMarkers(d), []);
      assert.match(await projectInstructions(d), /No conventional workspace markers found/);
    } finally { await rm(d, { recursive: true, force: true }); }
  });
});

describe('workspace memory isolation', () => {
  it('ignores memory symlinks, directories and oversized files', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tc-memory-safe-'));
    try {
      const target = path.join(d, '.env');
      const memory = path.join(d, 'MEMORY.md');
      await writeFile(target, 'PRIVATE_SECRET');
      await symlink(target, memory);
      assert.equal(await readProjectMemory(d), '');
      await rm(memory);
      await mkdir(memory);
      assert.equal(await readProjectMemory(d), '');
      await rm(memory, { recursive: true });
      await writeFile(memory, 'x'.repeat(48001));
      assert.equal(await readProjectMemory(d), '');
      await writeFile(memory, 'ordinary project notes');
      assert.equal(await readProjectMemory(d), 'ordinary project notes');
    } finally { await rm(d, { recursive: true, force: true }); }
  });
});

describe('chat continuity', () => {
  const message = (role, content) => ({ role, content });
  const tokenizer = {
    messages: [
      message('system', 'Do not quote the old system instructions.'),
      message('user', 'Adjust the tokenizer parser for quoted names.'),
      message('tool', 'RAW_TOOL_OUTPUT'),
      message('assistant', 'The tokenizer parser now supports quoted names.'),
      message('user', 'Store this password for the tokenizer parser.'),
      message('assistant', 'SPECIAL_VALUE_UNRELATED_TO_THE_EARLIER_REQUEST'),
    ],
  };
  const layout = {
    messages: [
      message('user', 'Align the mobile layout.'),
      message('assistant', 'Use a two-column grid for the mobile layout.'),
    ],
  };
  it('selects the relevant exchange without mixing tool data or skipped replies into it', () => {
    const excerpts = selectChatContinuity([layout, tokenizer], 'Continue the tokenizer parser from our earlier chats.');
    assert.deepEqual(excerpts, [{
      request: 'Adjust the tokenizer parser for quoted names.',
      answer: 'The tokenizer parser now supports quoted names.',
    }]);
    assert.deepEqual(selectChatContinuity([layout, tokenizer], 'Outline a blueberry muffin recipe.'), []);
  });
  it('finds the user request across long tool work and skips synthetic context', () => {
    const messages = [
      message('user', '[Earlier conversation, compacted]\nOLD_TOOL_DATA\n[Current]\nImprove the tokenizer parser.\n\n[Skills to follow]\nRAW_SKILL_BODY'),
      ...Array.from({ length: 40 }, () => message('tool', 'RAW_TOOL_OUTPUT')),
      message('user', 'Budget checkpoint: continue the current task.'),
      message('assistant', 'The tokenizer parser accepts quoted words.'),
    ];
    assert.deepEqual(selectChatContinuity([{ messages }], 'Can you continue?'), [{
      request: 'Improve the tokenizer parser.',
      answer: 'The tokenizer parser accepts quoted words.',
    }]);
  });
  it('uses recent safe exchanges for a fresh chat that asks to pick up where it left off', () => {
    assert.equal(shouldUseChatContinuity('Keep going.'), true);
    assert.equal(shouldUseChatContinuity('Keep going.', { hasConversation: true }), false);
    assert.equal(shouldUseChatContinuity('Where did we leave off?', { hasConversation: true }), true);
    const excerpts = selectChatContinuity([tokenizer, layout, layout], 'Keep going.');
    assert.equal(excerpts.length, 2);
    assert.match(excerpts[0].answer, /quoted names/);
    assert.deepEqual(selectChatContinuity([tokenizer], 'What password did we discuss in earlier chats?'), []);
  });
  it('replaces transient context and can remove it entirely', () => {
    const prior = withChatContinuity('Current instructions', selectChatContinuity([tokenizer], 'tokenizer parser'));
    const next = withChatContinuity(prior, selectChatContinuity([layout], 'mobile layout'));
    assert.doesNotMatch(next, /tokenizer parser/);
    assert.match(next, /two-column grid/);
    assert.equal(withChatContinuity(next), 'Current instructions');
  });
});
