import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hordePrompt, veniceGuestPrompt, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { workspacePreflight, wrapPreflightNote } from '../lib/workspace-preflight.mjs';

// Audit P0 2026-12-23: preflight note injected as a system message was
// dropped by Horde/Venice prompt compaction (preservedSystemContext
// kept only anchor/runtime/thinking/project), so the model started
// blind and re-spent queue steps on glob/read.
function messagesWithPreflight() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-preflight-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(root, 'discount.mjs'), 'export const discounted=(price,pct)=>price-(price*pct);\n');
  fs.writeFileSync(path.join(root, 'discount.test.mjs'),
    "import {test} from 'node:test';import assert from 'node:assert';import {discounted} from './discount.mjs';test('d',()=>assert.equal(discounted(100,10),90));\n");
  const pre = workspacePreflight(root, { prompt: 'Fix discounted in discount.mjs, test failing', runTests: true });
  assert.ok(pre?.note.includes('termux-code:preflight:start'), 'note is marker-wrapped');
  return [
    { role: 'system', content: 'GENERIC SYSTEM '.repeat(200) },
    { role: 'user', content: 'Fix discounted in discount.mjs, test failing' },
    { role: 'system', content: pre.note },
  ];
}

test('hordePrompt compaction keeps the preflight bodies and test result', () => {
  const prompt = hordePrompt(messagesWithPreflight(), 'PROTOCOL', TEXT_SYSTEM_PROMPT);
  assert.match(prompt, /Local preflight/);
  assert.match(prompt, /discounted=\(price,pct\)/);
  assert.match(prompt, /already run locally/);
  assert.ok(prompt.length <= 12_500, `prompt ${prompt.length} chars`);
});

test('veniceGuestPrompt compaction keeps the preflight', () => {
  const prompt = veniceGuestPrompt(messagesWithPreflight(), 'PROTOCOL', TEXT_SYSTEM_PROMPT);
  assert.match(prompt, /Local preflight/);
  assert.match(prompt, /discounted=\(price,pct\)/);
  assert.ok(prompt.length <= 12_500, `prompt ${prompt.length} chars`);
});

test('legacy unwrapped preflight system note is still preserved', () => {
  const msgs = [
    { role: 'system', content: 'GENERIC' },
    { role: 'user', content: 'fix it' },
    { role: 'system', content: '[Local preflight, already done]\n--- a.mjs ---\nexport const CANARY_PREFLIGHT=1;' },
  ];
  assert.match(hordePrompt(msgs, 'P', TEXT_SYSTEM_PROMPT), /CANARY_PREFLIGHT/);
});

test('wrapPreflightNote is idempotent', () => {
  const once = wrapPreflightNote('[Local preflight] x');
  assert.equal(wrapPreflightNote(once), once);
});

import { withWorkspacePreflight, stripWorkspacePreflight } from '../lib/workspace-preflight.mjs';

test('fold replaces stale block, exactly one survives', () => {
  const once = withWorkspacePreflight('BASE', '[Local preflight] OLD_BODY');
  const twice = withWorkspacePreflight(once, '[Local preflight] NEW_BODY');
  assert.equal((twice.match(/preflight:start/g) || []).length, 1);
  assert.match(twice, /NEW_BODY/);
  assert.doesNotMatch(twice, /OLD_BODY/);
  assert.doesNotMatch(stripWorkspacePreflight(twice), /NEW_BODY/);
  assert.match(stripWorkspacePreflight(twice), /BASE/);
});

test('small horde budget still keeps ask and preflight head', () => {
  const msgs = [
    { role: 'system', content: withWorkspacePreflight('BASE', `[Local preflight] HEAD_SENTINEL ${'x'.repeat(7000)} TAIL_SENTINEL`) },
    { role: 'user', content: 'Fix the discount bug please' },
  ];
  const prompt = hordePrompt(msgs, 'PROTOCOL', TEXT_SYSTEM_PROMPT, { maxPromptChars: 3584 });
  assert.match(prompt, /HEAD_SENTINEL/);
  assert.match(prompt, /Fix the discount bug/);
});
