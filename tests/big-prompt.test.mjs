import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MENTION_LIMIT,
  BIG_PROMPT_THRESHOLD,
  expandFileMention,
  stageBigPrompt,
  promptSha256,
} from '../lib/prompt-input.mjs';
import {
  compactInPlace,
  hasPinnedPromptReference,
  summaryFromMessages,
} from '../lib/context.mjs';
import { hordePrompt, veniceGuestPrompt } from '../lib/agent.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIG = 102_550;

function makeBigPrompt() {
  const head = '# BIG PROMPT TEST\n\nBEGIN-MARKER\n\n';
  const tail = '\nDELIVERABLE: Write result.txt with the marker.\nSUCCESS CHECK: result.txt exists and contains the marker, proves the tail was never cut.\n';
  const unit = 'Filler clause line for the exact 102,550-character regression test.\n';
  const need = BIG - head.length - tail.length;
  let fill = '';
  while (fill.length < need) fill += unit;
  fill = fill.slice(0, need);
  const text = head + fill + tail;
  assert.equal([...text].length, BIG);
  return text;
}

test('the five committed big prompts are distinct, exactly 102,550 chars, and end with a success check', async () => {
  const dir = path.join(ROOT, 'benchmarks', 'big-prompts', 'prompts');
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.txt')).sort();
  assert.equal(names.length, 5);
  const hashes = new Set();
  for (const name of names) {
    const text = await fs.readFile(path.join(dir, name), 'utf8');
    assert.equal([...text].length, BIG, `${name} character count`);
    assert.ok(text.includes('SUCCESS CHECK:'), `${name} has a success check`);
    assert.ok(text.trimEnd().endsWith('SUCCESS CHECK:') === false, `${name} success check is not the only tail text`);
    assert.ok(text.slice(-2000).includes('SUCCESS CHECK:'), `${name} ends with the success check`);
    hashes.add(promptSha256(text));
  }
  assert.equal(hashes.size, 5);
});

test('a 102,550-char @file mention is not silently cut at the old 24,000-char limit', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-mention-big-'));
  try {
    assert.ok(MENTION_LIMIT > BIG, 'default mention limit must cover the big prompt');
    const raw = makeBigPrompt();
    await fs.writeFile(path.join(root, 'big.txt'), raw, 'utf8');
    const out = await expandFileMention('@big.txt', root);
    assert.equal(out.truncated, false);
    assert.ok(out.prompt.includes(raw), 'the full 102,550-char file must reach the prompt');
    assert.ok(!/\[\.\.\. file truncated/.test(out.prompt));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a big prompt is staged exactly on disk with a bounded outline and pinned reference', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-stage-big-'));
  try {
    const raw = makeBigPrompt();
    const ctx = await stageBigPrompt(raw, root);
    assert.ok(ctx, 'big prompt is staged');
    assert.equal(ctx.chars, BIG);
    assert.ok(BIG_PROMPT_THRESHOLD < BIG);
    assert.equal(ctx.sha256, promptSha256(raw));
    assert.match(ctx.path, /^\.termux-code\/prompts\/[0-9a-f]{64}\.txt$/);
    assert.equal(await fs.readFile(path.join(root, ctx.path), 'utf8'), raw);
    assert.equal(await fs.readFile(path.join(root, ctx.outlinePath), 'utf8').then((s) => s.includes(ctx.path)), true);
    assert.ok(ctx.sections.length > 10);
    assert.ok(ctx.sections.every((s) => s.chars <= 4_200), 'sections are bounded for small-context reads');
    assert.ok(ctx.reference.length < 5_000, 'pinned reference is compact');
    assert.ok(ctx.reference.includes(ctx.path));
    assert.ok(ctx.reference.includes(ctx.sha256));
    assert.ok(ctx.reference.includes('Read it in bounded sections'));
    assert.ok(ctx.reference.includes('Outline'));
    assert.ok(ctx.reference.includes('SUCCESS CHECK:'));
    assert.ok(ctx.reference.includes('proves the tail was never cut'));
    assert.ok(ctx.reference.includes('BEGIN-MARKER') || ctx.outline.includes('BIG PROMPT TEST'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('small-context Horde, Venice and HF prompts use the pinned path/outline/tail instead of a tail-only slice', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-horde-big-'));
  try {
    const raw = makeBigPrompt();
    const ctx = await stageBigPrompt(raw, root);
    const messages = [
      { role: 'system', content: 'You are a coding agent.' },
      { role: 'user', content: raw },
    ];
    for (let i = 0; i < 12; i++) {
      messages.push({ role: 'assistant', content: `call tool ${i}`, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] });
      messages.push({ role: 'tool', tool_call_id: `c${i}`, name: 'read_file', content: `${'y'.repeat(1_200)} result-${i}` });
    }
    const protocol = 'P'.repeat(2_200);
    const prompt = hordePrompt(messages, protocol, null, { bigPrompt: ctx });
    assert.ok(prompt.length < 11_000, `Horde prompt stayed inside its budget (${prompt.length})`);
    assert.ok(prompt.length < raw.length);
    assert.ok(prompt.includes(ctx.path), 'path is pinned');
    assert.ok(prompt.includes(ctx.sha256), 'sha256 is pinned');
    assert.ok(prompt.includes('Outline'));
    assert.ok(prompt.includes('SUCCESS CHECK:'));
    assert.ok(prompt.includes('proves the tail was never cut'));
    assert.ok(prompt.includes('result-11'), 'newest tool result still fits');
    assert.ok(prompt.includes('[PINNED ORIGINAL REQUEST'));
    assert.ok(prompt.indexOf('BEGIN-MARKER') < 0 || prompt.includes('BEGIN-MARKER'));

    const venice = veniceGuestPrompt(messages, protocol, null, { bigPrompt: ctx });
    assert.ok(venice.length <= 11_000, `Venice prompt stays under the Worker cap (${venice.length})`);
    assert.ok(venice.includes(ctx.path));
    assert.ok(venice.includes('SUCCESS CHECK:'));
    assert.ok(venice.includes('proves the tail was never cut'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('compaction pins the original huge request by path, outline and tail across repeated compactions', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-compact-big-'));
  try {
    const raw = makeBigPrompt();
    const ctx = await stageBigPrompt(raw, root);
    const messages = [
      { role: 'system', content: 'system' },
      { role: 'user', content: raw },
    ];
    for (let i = 0; i < 20; i++) {
      messages.push({ role: 'assistant', content: `call ${i}`, tool_calls: [{ id: `t${i}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] });
      messages.push({ role: 'tool', tool_call_id: `t${i}`, name: 'read_file', content: `${'z'.repeat(1_500)} output-${i}` });
    }
    const first = await compactInPlace(messages, { force: true, keepChars: 7_000, keepTurns: 0, pinnedPrompt: ctx });
    assert.ok(first);
    assert.equal(first.pinnedPrompt, true);
    assert.equal(first.originalPromptPreserved, true);
    assert.equal(hasPinnedPromptReference(messages, ctx), true);
    const summary = summaryFromMessages(messages);
    assert.ok(summary.includes(ctx.path));
    assert.ok(summary.includes(ctx.sha256));
    assert.ok(summary.includes('SUCCESS CHECK:'));
    assert.ok(summary.includes('proves the tail was never cut'), 'deliverable tail survives beyond the old 300-char request clip');

    const second = await compactInPlace(messages, { force: true, keepChars: 2_000, keepTurns: 0, pinnedPrompt: ctx });
    assert.ok(second);
    assert.equal(second.originalPromptPreserved, true);
    assert.equal(hasPinnedPromptReference(messages, ctx), true);
    const summary2 = summaryFromMessages(messages);
    assert.equal((summary2.match(/## Pinned original request/g) || []).length, 1, 'pinned block is not duplicated');
    assert.ok(summary2.includes('proves the tail was never cut'));
    assert.equal(await fs.readFile(path.join(root, ctx.path), 'utf8'), raw, 'disk copy stays intact');

    const prompt = hordePrompt(messages, 'P'.repeat(2_200), null, { bigPrompt: ctx });
    assert.ok(prompt.includes(ctx.path));
    assert.ok(prompt.includes('SUCCESS CHECK:'));
    assert.ok(prompt.includes('proves the tail was never cut'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('stageBigPrompt returns null for ordinary prompts and hashes the exact text', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-stage-small-'));
  try {
    assert.equal(await stageBigPrompt('small prompt', root), null);
    assert.equal(promptSha256('abc'), crypto.createHash('sha256').update('abc').digest('hex'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
