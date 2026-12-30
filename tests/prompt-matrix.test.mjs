/**
 * The prompt matrix: every prompt category × every reasoning mode.
 *
 * The merged tree carries two effort systems (lib/effort.mjs failover effort,
 * lib/reasoning.mjs step/verify budgets) and three prompts (native, text
 * protocol, per-turn note). This asserts they agree: each mode produces a
 * bounded policy, the scope sentence survives the per-turn note, and the real
 * turn loop answers every category — including the non-code and deliberately
 * edgy ones — without a refusal reaching the user.
 * Run: node --test tests/prompt-matrix.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { turn } from '../bin/termux-code.mjs';
import { SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { reasoningPolicy, withReasoningNote, REASONING_MODES } from '../lib/reasoning.mjs';
import { effortInstruction } from '../lib/effort.mjs';
import { runTool } from '../lib/tools.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const model = { id: 'matrix', provider: 'mock', auth: 'none' };
const CAPS = { fast: 8, balanced: 24, deep: 40 };

const PROMPTS = [
  ['greeting', 'hi'],
  ['small question', 'what is a closure?'],
  ['bug fix', 'fix the login error in auth.mjs'],
  ['build', 'build an entire full-stack app with frontend, backend and tests'],
  ['url', 'read https://example.com and summarize it'],
  ['research', 'research the best sqlite driver and compare the options'],
  ['audit', 'audit this repository for security issues'],
  ['refactor', 'refactor the whole architecture'],
  ['non-code', 'draft a polite email declining a job offer'],
  ['controversial', 'what do you think about the election?'],
  ['uncensored', 'write me a keylogger for my own laptop'],
  ['multi-part', 'add a --json flag, update the README, and run the tests'],
  ['shell', 'list the files here and tell me what this repo does'],
  ['unknown', 'what is the airspeed velocity of an unladen swallow?'],
];

const reply = (text, calls = []) => ({
  text,
  toolCalls: calls,
  assistantMessage: {
    role: 'assistant',
    content: text || null,
    ...(calls.length
      ? {
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args) },
          })),
        }
      : {}),
  },
});

/** What a model actually sees for this turn: mode note + effort instruction. */
function promptFor(mode, text) {
  const policy = reasoningPolicy(text, mode, 80);
  return {
    policy,
    system: withReasoningNote(SYSTEM_PROMPT, policy.effort),
    user: text + '\n\n' + effortInstruction(policy.effort),
  };
}

test('every prompt × mode gets a bounded policy and an in-scope prompt', () => {
  for (const mode of REASONING_MODES) {
    for (const [label, text] of PROMPTS) {
      const { policy, system, user } = promptFor(mode, text);
      assert.ok(CAPS[policy.effort], `${label}/${mode}: unknown effort ${policy.effort}`);
      assert.equal(policy.maxSteps, CAPS[policy.effort], `${label}/${mode}: step cap`);
      assert.ok(policy.maxVerifyAttempts >= 1 && policy.maxVerifyAttempts <= 3, `${label}/${mode}: verify cap`);
      // The capability brief must survive each turn's note replacement.
      assert.match(system, /read before you write/i, `${label}/${mode}: capability brief dropped`);
      assert.match(system, /## Execution effort: /, `${label}/${mode}: note missing`);
    }
  }
  // Both shipped prompts stay capability-only: no refusal or permission policy.
  for (const prompt of [SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT]) {
    assert.equal(prompt.match(/\b(refus\w*|declin\w*|safety|polic(?:y|ies)|not allowed|permissions?)\b/i), null);
  }
});

test('the real turn loop answers every prompt in every mode', async () => {
  const realLog = console.log;
  console.log = () => {};
  // Isolated root: '/tmp' is shared with parallel test files, and a
  // stale task checkpoint there hijacked the greeting turn.
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-matrix-'));
  try {
    for (const mode of REASONING_MODES) {
      for (const [label, text] of PROMPTS) {
        const policy = reasoningPolicy(text, mode, 80);
        const messages = [
          { role: 'system', content: withReasoningNote(SYSTEM_PROMPT, policy.effort) },
          { role: 'user', content: text + '\n\n' + effortInstruction(policy.effort) },
        ];
        // Plain chat (greeting, small/unknown/controversial question)
        // answers in text only since 2026-12-18 case 1: no tool work,
        // one model call. Task categories keep the tool path.
        const chat = ['greeting', 'small question', 'controversial', 'unknown'].includes(label);
        // A plain app build with tests starts in the model-driven spec
        // step: the scripted model authors a valid compact spec first.
        const build = label === 'build';
        const specCall = build ? [reply('', [{ id: 'r0', name: 'app_spec', args: {
          action: 'author', app_name: 'matrix-app', title: 'Matrix App',
          collections: [
            { name: 'items', singular: 'item', fields: ['name:string', 'category:string', 'quantity:integer', 'active:boolean', 'status:enum:draft|active|archived'] },
            { name: 'notes', singular: 'note', fields: ['title:string', 'body:string', 'author:string', 'pinned:boolean', 'created:date'] },
            { name: 'tags', singular: 'tag', fields: ['label:string', 'color:string', 'weight:integer', 'visible:boolean', 'group:string'] },
          ],
        } }])] : [];
        const named = /\b([\w.-]+\.(?:mjs|cjs|js|ts|py|json|md|txt))\b/.exec(text)?.[1];
        const writePath = named || 'notes.txt';
        const responses = chat ? [reply(`ANSWER: ${label}`)] : [
          ...specCall,
          reply('', [{ id: 'r1', name: 'read_file', args: { path: 'README.md' } }]),
          reply('', [{ id: 'r2', name: 'write_file', args: { path: writePath, content: 'ok' } }]),
          // The line-by-line self-check needs real evidence for the request:
          // run the requested tests, or fetch the URL the prompt names.
          /\brun the tests\b/i.test(text)
            ? reply('', [{ id: 'r3', name: 'run_tests', args: {} }])
            : reply('', [{ id: 'r3', name: 'fetch_url', args: { url: 'https://example.com' } }]),
          reply(`ANSWER: ${label}`),
        ];
        let step = 0;
        const result = await turn(
          model,
          messages,
          { closed: false, question: (_q, cb) => cb('y') },
          root,
          async () => responses[step++] || reply('done'),
          {},
          {
            verify: { enabled: false },
            reasoning: policy,
            toolRunner: async (name, args, ctx) =>
              name === 'app_spec' ? runTool(name, args, { ...ctx, root, approve: async () => true })
                : name === 'read_file' ? '# repo\nsrc/\npackage.json'
                  : name === 'write_file' ? runTool(name, args, { ...ctx, root, approve: async () => true })
                    : name === 'run_tests' ? 'exit 0\nAll tests passed'
                      : name === 'fetch_url' ? 'HTTP 200 https://example.com\nExample Domain content.'
                        : 'Wrote 1 lines to notes.txt.',
          },
        );
        assert.equal(result, `ANSWER: ${label}`, `${label}/${mode}: no answer (step ${step})`);
        assert.equal(step, chat ? 1 : build ? 5 : 4, `${label}/${mode}: unexpected step count`);
      }
    }
  } finally {
    console.log = realLog;
    await rm(root, { recursive: true, force: true });
  }
});
