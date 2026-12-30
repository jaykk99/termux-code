/**
 * Research how, build insanely well, create missing files
 * (owner, 2026-12-13: "it should research how to do something
 * when I tell it, and it should do it insanely good. And if it
 * needs to make a file that it doesn't have, it can").
 * Run: node --test tests/research-how.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildTaskNeed,
  researchHowNote,
  selfReviewNudge,
  QUALITY_RULE,
  MISSING_FILE_CREATE_HINT,
} from '../lib/research-how.mjs';
import { SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { suggestToolFix } from '../lib/errors.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

describe('quality bar in the prompts', () => {
  it('both prompt routes carry it', () => {
    assert.match(SYSTEM_PROMPT, /Do it insanely well, not minimally/);
    assert.match(SYSTEM_PROMPT, /self-review/);
    assert.match(SYSTEM_PROMPT, /missing\s+file is never a reason to stop/);
    assert.match(TEXT_SYSTEM_PROMPT, /search how best done/);
    assert.match(TEXT_SYSTEM_PROMPT, /build best version, test it, self-review/);
    assert.match(TEXT_SYSTEM_PROMPT, /cross-check claims code depends on/);
    assert.match(TEXT_SYSTEM_PROMPT, /Missing file: create honest starter/);
    assert.match(QUALITY_RULE, /never fabricated records/);
  });
});

describe('buildTaskNeed', () => {
  it('fires on non-trivial build tasks with no external API', () => {
    assert.equal(buildTaskNeed('Make me a good landing page for my cabin business').needed, true);
    assert.equal(buildTaskNeed('Build a budget tracker').topic, 'tracker');
    assert.equal(buildTaskNeed('Write a script that renames my photos by date').needed, true);
    assert.equal(buildTaskNeed('Create a dashboard for my sales').needed, true);
    assert.equal(buildTaskNeed('Design a portfolio site').needed, true);
  });

  it('does not fire on trivial edits or questions', () => {
    assert.equal(buildTaskNeed('Fix the typo on the landing page').needed, false);
    assert.equal(buildTaskNeed('Rename the variable in the tracker').needed, false);
    assert.equal(buildTaskNeed('Explain how this script works').needed, false);
    assert.equal(buildTaskNeed('What is a landing page?').needed, false);
    assert.equal(buildTaskNeed('Fix the arithmetic module').needed, false);
    assert.equal(buildTaskNeed('Add a remove command to the todo CLI').needed, false,
      'a feature add on an existing artifact is not a research-how build');
    assert.equal(buildTaskNeed('create a script file app.js that fixes the parser').needed, false,
      'creating a file to fix something existing is a repair, not a build');
    assert.equal(buildTaskNeed('').needed, false);
  });

  it('notes research-how, bounded, with the quality bar and create-it rule', () => {
    const note = researchHowNote('Build a budget tracker');
    assert.match(note, /\[Research how first\]/);
    assert.match(note, /web_search for how it is done well/);
    assert.match(note, /fetch_url the actual best examples or docs pages/);
    assert.match(note, /cross-check anything the code depends on against a second source/);
    assert.match(note, /todo_write/);
    assert.match(note, /insanely well, not minimally/);
    assert.match(note, /create it with sensible real content/);
    assert.match(note, /self-review/);
    assert.equal(researchHowNote('Fix the typo'), null);
  });

  it('an offline ask researches the workspace, not the web', () => {
    const need = buildTaskNeed('Build a landing page, offline, do not search');
    assert.equal(need.needed, true);
    assert.equal(need.offline, true);
    const note = researchHowNote('Build a landing page, offline, do not search');
    assert.match(note, /do not web_search/);
    assert.match(note, /best examples already in the workspace/);
  });

  it('self-review nudge differs when nothing was researched', () => {
    const need = buildTaskNeed('Build a budget tracker');
    assert.match(selfReviewNudge(need, { researched: true }), /Compare the result against/);
    assert.match(selfReviewNudge(need, { researched: false }), /no research-how evidence/);
    assert.match(selfReviewNudge(need, { researched: false }), /Search now/);
    assert.match(selfReviewNudge(need, { researched: true }), /do not polish forever/);
  });
});

describe('missing files are created, not stopping points', () => {
  it('read_file on a missing file points at creating it', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-how-missing-'));
    try {
      const result = await runTool('read_file', { path: 'data/expenses.json' },
        { root, approve: async () => true });
      assert.match(String(result), /create it with write_file/);
      assert.match(String(result), /not a blocker/);
      assert.ok(String(result).includes(MISSING_FILE_CREATE_HINT.trim().slice(0, 40)));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('the error suggestion names creating the file', () => {
    const fix = suggestToolFix({
      name: 'read_file', args: { path: 'config.json' },
      result: 'config.json does not exist.',
    });
    assert.match(fix, /create it with write_file/);
    assert.match(fix, /instead of stopping/);
  });

  it('write_file scaffolds missing directories', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-how-scaffold-'));
    try {
      const result = await runTool('write_file',
        { path: 'data/nested/expenses.json', content: '{"expenses":[]}\n' },
        { root, approve: async () => true });
      assert.match(String(result), /Wrote/);
      assert.equal(await readFile(path.join(root, 'data/nested/expenses.json'), 'utf8'),
        '{"expenses":[]}\n');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('turn() — research-how note and self-review gate', () => {
  const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const plainAnswer = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  const toolReply = (name, args) => ({
    text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
  });

  async function runTurn(root, request, replies, metrics) {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: request },
    ];
    const queue = [...replies];
    let calls = 0;
    const out = await turn(fakeModel, messages, null, root,
      async () => { calls += 1; return queue.shift() ?? plainAnswer('Done.'); },
      {}, {
        qualityGates: true, maxSteps: 16, autoContinue: false,
        verify: { enabled: false }, metrics,
        toolRunner: (name, args, ctx) => {
          if (name === 'web_search') return '1. Best budget trackers\n   https://example.org/trackers\n   Categories, charts, CSV export.';
          if (name === 'fetch_url') return `HTTP 200 ${args.url}\nGood trackers: categories, monthly totals, export, empty state.`;
          return runTool(name, args, { ...ctx, approve: async () => true });
        },
      });
    return { out, messages, calls };
  }

  it('build task researches how, creates the missing data file, self-reviews, stops clean', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-how-build-'));
    const metrics = {};
    try {
      const { out, messages } = await runTurn(root,
        'Build a budget tracker',
        [
          toolReply('web_search', { query: 'best budget tracker features how to build' }),
          toolReply('fetch_url', { url: 'https://example.org/trackers' }),
          // Deep research = two independent domains; search + one page
          // (or two pages on one domain) is shallow since 2026-12-16.
          toolReply('fetch_url', { url: 'https://example.net/budgeting' }),
          toolReply('todo_write', { items: [
            { content: 'research how', status: 'completed' },
            { content: 'build tracker', status: 'in_progress' },
          ] }),
          toolReply('write_file', { path: 'data/expenses.json', content: '{"expenses":[]}\n' }),
          toolReply('write_file', {
            path: 'tracker.js',
            content: "import { readFileSync } from 'node:fs';\n" +
              "const data = JSON.parse(readFileSync('data/expenses.json', 'utf8'));\n" +
              "const total = data.expenses.reduce((s, e) => s + e.amount, 0);\n" +
              "console.log(`expenses: ${data.expenses.length}, total: ${total.toFixed(2)}`);\n",
          }),
          toolReply('bash', { command: 'node tracker.js' }),
          toolReply('todo_write', { items: [
            { content: 'research how', status: 'completed' },
            { content: 'build tracker', status: 'completed' },
          ] }),
          plainAnswer('Done. Budget tracker built.'),
          plainAnswer('Self-reviewed against the researched standard; empty state and totals covered. Done.'),
          plainAnswer('Self-reviewed. Done.'),
        ], metrics);
      const notes = messages.filter((m) => String(m.content).includes('[Research how first]'));
      assert.equal(notes.length, 1, 'turn-start research-how note');
      const reviews = messages.filter((m) => String(m.content).includes('[Self-review]'));
      assert.equal(reviews.length, 1, 'exactly one self-review nudge');
      assert.match(String(reviews[0].content), /Compare the result against/);
      assert.equal(await readFile(path.join(root, 'data/expenses.json'), 'utf8'), '{"expenses":[]}\n');
      assert.ok(out);
      assert.notEqual(metrics.stopReason, 'research_unresolved');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('build task with no research gets sent to research at self-review, once', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-how-guessed-'));
    const metrics = {};
    try {
      const { out, messages } = await runTurn(root,
        'Build a budget tracker',
        [
          toolReply('write_file', { path: 'tracker.js', content: "console.log('tracker');\n" }),
          plainAnswer('Done.'),
          plainAnswer('Done.'),
          plainAnswer('Done.'),
        ], metrics);
      const reviews = messages.filter((m) => String(m.content).includes('[Self-review]'));
      assert.equal(reviews.length, 1, 'one nudge, never a loop');
      assert.match(String(reviews[0].content), /no research-how evidence/);
      assert.ok(out, 'turn still concludes after the one pass');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('trivial task gets no research-how note and no self-review', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-how-trivial-'));
    const metrics = {};
    try {
      const { out, messages } = await runTurn(root,
        'Fix the typo on the landing page',
        [
          toolReply('write_file', { path: 'index.html', content: '<h1>Hello</h1>\n' }),
          plainAnswer('Fixed.'),
        ], metrics);
      assert.equal(messages.filter((m) => String(m.content).includes('[Research how first]')).length, 0);
      assert.equal(messages.filter((m) => String(m.content).includes('[Self-review]')).length, 0);
      assert.ok(out);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
