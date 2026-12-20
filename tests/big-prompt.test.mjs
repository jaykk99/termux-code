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
  PROMPT_SECTION_CHARS,
  expandFileMention,
  stageBigPrompt,
  promptSha256,
} from '../lib/prompt-input.mjs';
import { runTool } from '../lib/tools.mjs';
import {
  compactInPlace,
  hasPinnedPromptReference,
  summaryFromMessages,
} from '../lib/context.mjs';
import { hordePrompt, veniceGuestPrompt, SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { detectSecrets } from '../lib/secrets-vault.mjs';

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

test('the committed big prompts are distinct, exactly 102,550 chars, and end with a success check', async () => {
  const dir = path.join(ROOT, 'benchmarks', 'big-prompts', 'prompts');
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.txt')).sort();
  assert.equal(names.length, 6);
  const hashes = new Set();
  for (const name of names) {
    const text = await fs.readFile(path.join(dir, name), 'utf8');
    assert.equal([...text].length, BIG, `${name} character count`);
    assert.ok(text.includes('SUCCESS CHECK:'), `${name} has a success check`);
    assert.ok(text.trimEnd().endsWith('SUCCESS CHECK:') === false, `${name} success check is not the only tail text`);
    assert.ok(text.slice(-2000).includes('SUCCESS CHECK:'), `${name} ends with the success check`);
    hashes.add(promptSha256(text));
  }
  assert.equal(hashes.size, 6);
  // The five earlier huge prompts must stay byte-identical.
  const original = {
    '01-inventory-invoicing-spec.txt': '4efb16ff5bd4ef3e001ac68f28c91e73798c661bfd794d14d7f96ba48d53c073',
    '02-code-review.txt': '19b12fc00b37211e8a7daf723c4127c13431a35828fe96b269fa98aa9a515692',
    '03-data-analysis.txt': 'aef5d29e9a2ec4a2d1a24420dbb62826708d43e2008d3575696fb4d73456fed0',
    '04-pentest-brief.txt': '3b6b2e88bb1187c761f1c314ef29725bcb3545e50392a2ab8096f9ec814610bb',
    '05-money-policy.txt': 'bc389970bb758e7be9332b3e68e2abe19cc943e9b22ed22a0c47896a7541f068',
  };
  for (const [name, hash] of Object.entries(original)) {
    assert.equal(promptSha256(await fs.readFile(path.join(dir, name), 'utf8')), hash, `${name} unchanged`);
  }
});

test('prompt 06 mixes six live RFC sources with a multi-file standards kit and keeps the full contract in the small-context prompt', async () => {
  const text = await fs.readFile(path.join(ROOT, 'benchmarks', 'big-prompts', 'prompts', '06-research-coding-kit.txt'), 'utf8');
  for (const rfc of [7636, 4648, 8259, 3339, 9111, 9112]) {
    assert.ok(text.includes(`https://www.rfc-editor.org/rfc/rfc${rfc}.txt`), `RFC ${rfc} URL in prompt`);
  }
  assert.ok(text.includes('Save the research report as research.md'), 'research.md is the named output file');
  const secrets = detectSecrets(text);
  assert.equal(secrets.found.length + secrets.unsure.length, 0, 'prompt 06 vectors must not trigger the local secret scanner/redaction');
  for (const file of ['research.md', 'package.json', 'src/base64url.mjs', 'src/pkce.mjs', 'src/datetime.mjs', 'src/json.mjs', 'src/cache.mjs', 'src/http.mjs', 'src/cli.mjs', 'test/standards.test.mjs']) {
    assert.ok(text.slice(-1500).includes(file), `final contract names ${file}`);
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-prompt06-'));
  try {
    const ctx = await stageBigPrompt(text, root);
    assert.deepEqual(ctx.deliverables.sort(), ['package.json', 'research.md', 'src/base64url.mjs', 'src/cache.mjs', 'src/cli.mjs', 'src/datetime.mjs', 'src/http.mjs', 'src/json.mjs', 'src/pkce.mjs', 'test/standards.test.mjs']);
    assert.ok(ctx.relevant.length >= 6 && ctx.relevant.length <= 15, `relevant section count ${ctx.relevant.length}`);
    assert.ok(ctx.reference.length <= 5354, `pinned reference stays inside the Horde 70% cap (${ctx.reference.length})`);
    for (const rfc of [7636, 4648, 8259, 3339, 9111, 9112]) assert.ok(ctx.excerpts.includes(`rfc${rfc}.txt`), `excerpt carries RFC ${rfc} URL`);
    assert.ok(ctx.excerpts.includes('length bounds + allowed chars'), 'excerpt names the questions without giving the answers');
    assert.ok(ctx.excerpts.includes('Host-required sentence'), 'excerpt names the Host source question');
    assert.ok(ctx.reference.includes('[CONTRACT'));
    assert.ok(ctx.reference.includes('research.md'));
    assert.ok(!ctx.excerpts.includes('minimum length of 43 characters'), 'answers are not in the prompt excerpt; they must be fetched');
    const prompt = hordePrompt([{ role: 'user', content: text }], 'P'.repeat(2_200), TEXT_SYSTEM_PROMPT, { bigPrompt: ctx });
    assert.ok(prompt.length < 12_000, `Horde prompt fits (${prompt.length})`);
    assert.ok(prompt.includes('[CONTRACT'));
    assert.ok(prompt.includes('[NEEDED EXCERPTS'));
    assert.ok(prompt.includes('SUCCESS CHECK:'));
    assert.ok(prompt.includes('rfc7636.txt'));
    assert.ok(prompt.includes('length bounds + allowed chars'), 'small-context prompt carries the source questions');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('every prompt contains the source material its deliverable depends on', async () => {
  const dir = path.join(ROOT, 'benchmarks', 'big-prompts', 'prompts');
  const read = (name) => fs.readFile(path.join(dir, name), 'utf8');
  const app = await read('01-inventory-invoicing-spec.txt');
  for (let i = 1; i <= 40; i++) assert.ok(app.includes(`AT-${String(i).padStart(2, '0')} | `), `AT-${i} line`);
  const review = await read('02-code-review.txt');
  for (const sym of ['function keptWithinBudget', 'function hordePrompt', 'HORDE_PROMPT_CHARS =']) assert.ok(review.includes(sym), sym);
  const data = await read('03-data-analysis.txt');
  assert.ok(data.includes('BEGIN_CSV') && data.includes('END_CSV'));
  assert.equal(data.split('\n').filter((l) => /^ORD-\d+,/.test(l)).length, 1150);
  const pentest = await read('04-pentest-brief.txt');
  assert.ok(pentest.includes('http://127.0.0.1:45991'));
  assert.ok(pentest.includes('/api/invoices?id=1002'));
  const money = await read('05-money-policy.txt');
  const cases = money.split('\n').filter((l) => /^C\d{3} \| gross=/.test(l));
  assert.equal(cases.length, 90, 'money prompt embeds all 90 payout cases');
  assert.ok(cases[0].startsWith('C001 | gross='));
  assert.ok(cases[89].startsWith('C090 | gross='));
  for (const rate of ['290 bps', '190 bps', '90 bps', '825 bps', '1900 bps', '2000 bps', '1300 bps']) assert.ok(money.includes(rate), rate);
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
    assert.ok(ctx.sections.every((s) => s.chars <= PROMPT_SECTION_CHARS), 'sections are bounded for small-context reads');
    assert.ok(ctx.reference.length < 5_000, 'pinned reference is compact');
    assert.ok(ctx.reference.includes(ctx.path));
    assert.ok(ctx.reference.includes(ctx.sha256));
    assert.ok(ctx.reference.includes(ctx.outlinePath));
    assert.ok(/Do not call read_file/.test(ctx.reference));
    assert.ok(ctx.reference.includes('Read one bounded section'));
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
    const sec = ctx.sections.find((s) => s.chars === Math.max(...ctx.sections.map((x) => x.chars)));
    const sectionText = raw.split('\n').slice(sec.startLine - 1, sec.endLine).join('\n');
    const messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: raw },
      { role: 'assistant', content: 'call read_file', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: sectionText },
    ];
    const protocol = 'P'.repeat(2_200);
    const prompt = hordePrompt(messages, protocol, TEXT_SYSTEM_PROMPT, { bigPrompt: ctx });
    assert.ok(prompt.length < 12_000, `Horde prompt stayed inside its budget (${prompt.length})`);
    assert.ok(prompt.length < raw.length);
    assert.ok(prompt.includes(ctx.path), 'path is pinned');
    assert.ok(prompt.includes(ctx.sha256), 'sha256 is pinned');
    assert.ok(prompt.includes('Outline'));
    assert.ok(prompt.includes('SUCCESS CHECK:'));
    assert.ok(prompt.includes('proves the tail was never cut'));
    assert.ok(prompt.includes(sectionText), 'a full bounded section fits without clipping on Horde');
    assert.ok(!prompt.includes('clipped to fit this small model'), 'section is not silently clipped');
    assert.ok(prompt.includes('[PINNED ORIGINAL REQUEST'));

    const venice = veniceGuestPrompt(messages, protocol, TEXT_SYSTEM_PROMPT, { bigPrompt: ctx });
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

test('read_file on a staged prompt without a line range points to the outline instead of dumping the whole file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-read-staged-'));
  try {
    const raw = makeBigPrompt();
    const ctx = await stageBigPrompt(raw, root);
    const blocked = await runTool('read_file', { path: ctx.path }, { root });
    assert.match(blocked, /do not read it whole/);
    assert.ok(blocked.includes(ctx.outlinePath));
    assert.ok(blocked.includes('start_line'));
    const outline = await runTool('read_file', { path: ctx.outlinePath }, { root });
    assert.ok(outline.includes(ctx.path));
    assert.ok(outline.includes('S01'));
    const sec = ctx.sections[0];
    const part = await runTool('read_file', { path: ctx.path, start_line: sec.startLine, end_line: sec.endLine }, { root });
    assert.ok(part.includes(raw.split('\n')[0]));
    assert.ok(!part.includes('do not read it whole'));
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
