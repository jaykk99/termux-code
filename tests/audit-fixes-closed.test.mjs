/**
 * Regression tests for the 2026-12-25 audit-fix pass.
 * Covers the remaining Horde context budget item and the friendly-chat reply
 * shape + first progress line timing before the first model call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hordePrompt, hordePromptBudgetChars } from '../lib/agent.mjs';
import { formatFinalReply, hasDoneClaim, isPromiseLine } from '../lib/reply-guard.mjs';
import { createNarration } from '../lib/narration.mjs';
import { turn } from '../bin/termux-code.mjs';

test('Horde uses the real worker context budget instead of a fixed 12k cap', () => {
  const unknown = { id: 'unknown-ctx', provider: 'horde', auth: 'horde' };
  assert.ok(hordePromptBudgetChars(unknown) <= 12_000, 'unknown context keeps the safe fallback');
  const big = { id: 'big-worker', provider: 'horde', auth: 'horde', settings: { contextTokens: 8192, maxTokens: 1024 } };
  const budget = hordePromptBudgetChars(big);
  assert.ok(budget > 12_000, `8192-token worker should get more than 12k chars, got ${budget}`);
  const ask = 'Keep the full ask: ' + 'word '.repeat(2800);
  assert.ok(ask.length > 12_000);
  const prompt = hordePrompt(
    [{ role: 'system', content: 'sys' }, { role: 'user', content: ask }],
    'WORKER CONTRACT',
    null,
    { maxPromptChars: budget },
  );
  assert.ok(prompt.length > 12_000, `prompt should use the larger budget, got ${prompt.length}`);
  assert.ok(prompt.includes('Keep the full ask:'), 'the ask is kept whole or head+tail when it fits the real budget');
  assert.ok(prompt.includes('WORKER CONTRACT'));
});

test('chat reply is one or two short plain lines, answer first, no headings or promises', () => {
  const raw = [
    '## Summary',
    'Sure!',
    'I fixed the parser and ran the tests.',
    'This will definitely work now.',
    'Let me know if you need anything else.',
  ].join('\n');
  const out = formatFinalReply(raw, { verified: true, missing: [], task: true });
  const lines = out.split('\n');
  assert.ok(lines.length >= 1 && lines.length <= 2, `lines=${lines.length}: ${out}`);
  assert.equal(lines[0], 'I fixed the parser and ran the tests.', 'answer is first');
  assert.equal(out.length <= 240, true);
  assert.doesNotMatch(out, /#|\*\*|`|sure!|let me know|will definitely work/i);
  assert.equal(isPromiseLine(out), false);
});

test('chat reply stays honest: no Done claim without a passed check, still missing is named', () => {
  const out = formatFinalReply(
    '## Answer\nI updated parser.mjs.\nAll tests pass and it works.',
    { verified: false, missing: ['run node --test'], task: true },
  );
  const lines = out.split('\n');
  assert.equal(lines[0], 'I updated parser.mjs.');
  assert.match(lines[1], /^Still missing: run node --test/);
  assert.ok(lines.length <= 2, out);
  assert.equal(hasDoneClaim(out), false);
  assert.doesNotMatch(out, /#|all tests pass|it works/i);
});

test('first plain progress line prints before the first model call', async () => {
  let streamText = '';
  const stream = { isTTY: false, columns: 80, write(chunk) { streamText += chunk; } };
  const narration = createNarration({ stream, isTTY: false, heartbeatMs: 15_000, enabled: true });
  narration.setClean(true);
  let seenBeforeModel = null;
  narration.start('Planning', 'checking the task and context', { immediate: true });
  const fakeModelCall = async () => {
    seenBeforeModel = streamText;
    return 'ok';
  };
  await fakeModelCall();
  assert.ok(seenBeforeModel, 'a progress line must exist before the first model call');
  assert.match(seenBeforeModel, /Working on it\.\.\./);
  assert.doesNotMatch(seenBeforeModel, /\[wait\]|planning|provider|model/i);
  assert.equal(narration.hasPrinted(), true);
  narration.stop();
});

test('the turn loop itself prints a plain line before its first model call', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-first-line-'));
  const realLog = console.log;
  const realErr = console.error;
  console.log = () => {};
  console.error = () => {};
  let streamText = '';
  const stream = { isTTY: false, columns: 80, write(chunk) { streamText += chunk; } };
  const narration = createNarration({ stream, isTTY: false, heartbeatMs: 15_000, enabled: true });
  try {
    const metrics = {};
    let seenBeforeModel = '';
    await turn(
      { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' },
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'say hi in one line' }],
      null, root,
      async () => {
        seenBeforeModel = streamText;
        return { text: 'hi there', toolCalls: [], assistantMessage: { role: 'assistant', content: 'hi there' } };
      },
      {},
      {
        metrics, maxSteps: 2, autoContinue: false, verify: { enabled: false }, qualityGates: false,
        narration: true, narrationController: narration, compactProgress: true,
        toolRunner: (name, args, ctx) => ctx,
      },
    );
    assert.match(seenBeforeModel, /Working on it\.\.\./, 'plain progress line must precede the first complete() call');
    assert.doesNotMatch(seenBeforeModel, /\[wait\]|provider|model/);
  } finally {
    console.log = realLog;
    console.error = realErr;
    await fs.rm(root, { recursive: true, force: true });
  }
});
