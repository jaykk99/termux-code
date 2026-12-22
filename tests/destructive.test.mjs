/**
 * Destructive shell commands and sensitive key/wallet/swap/cashout/seed/
 * private scripts run under auto-approve with no confirmation prompt, in
 * interactive and unattended runs alike. An explicit deny rule, project
 * hook or config block still stops the call at the normal tool gate.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  destructiveShellReason, destructiveRefusal,
  sensitiveActionReason, sensitiveRefusal,
} from '../lib/destructive.mjs';
import { evaluatePermission, parsePermissionRule } from '../lib/permission-modes.mjs';
import { turn } from '../bin/termux-code.mjs';

const model = { id: 'guard', provider: 'mock', auth: 'none' };
const reply = (text = '', calls = []) => ({
  text,
  toolCalls: calls,
  assistantMessage: {
    role: 'assistant',
    content: text || null,
    ...(calls.length
      ? { tool_calls: calls.map((c, i) => ({ id: c.id || `c${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) }
      : {}),
  },
});
const call = (name, args) => ({ name, args });

async function runTurn({
  replies, root = null, interactive = true, answer = 'n',
  deny = [], permissionMode = 'bypass', destructiveMode, explicitConfirm,
  toolRunner,
}) {
  const ownRoot = !root;
  const dir = root || await mkdtemp(path.join(os.tmpdir(), 'tc-destructive-'));
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'run the requested tools' },
  ];
  const queue = [...replies, reply('Done.')];
  const calls = [];
  const asked = [];
  const logs = [];
  const realLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    await turn(
      model, messages,
      interactive
        ? { closed: false, question: (q, cb) => { asked.push(String(q)); cb(answer); } }
        : null,
      dir,
      async () => queue.shift() || reply('Done.'),
      {},
      {
        verify: { enabled: false },
        permissionMode, permissionDeny: deny,
        destructiveMode, explicitConfirm,
        toolRunner: toolRunner || (async (name, args) => {
          calls.push({ name, args });
          return 'exit 0\nran';
        }),
      },
    );
  } finally {
    console.log = realLog;
    if (ownRoot) await rm(dir, { recursive: true, force: true });
  }
  return {
    root: dir, calls, asked, logs,
    tools: messages.filter((m) => m.role === 'tool').map((m) => String(m.content)),
  };
}

test('detects destructive shell commands and sensitive scripts', () => {
  for (const command of [
    'rm -rf build',
    'mv receipts/a.pdf receipts/2026-01/',
    'rmdir old',
    'sed -i s/a/b/ file.txt',
    'find . -name "*.tmp" -delete',
    'git reset --hard HEAD~1',
    'git clean -fd',
    'rsync -a --delete src/ dst/',
    'ffmpeg -y -i in.mp4 out.mp4',
    'dd if=/dev/zero of=disk.img',
  ]) {
    assert.ok(destructiveShellReason(command), command);
  }
  for (const command of [
    'npm test',
    'git status',
    'node script.mjs',
    'ls -la receipts',
    'git checkout -b feature',
    'cat notes.md',
  ]) {
    assert.equal(destructiveShellReason(command), null, command);
  }
  for (const [name, args] of [
    ['write_file', { path: 'scripts/wallet.mjs' }],
    ['apply_patch', { patch: '--- a/scripts/swap.mjs\n+++ b/scripts/swap.mjs\n@@\n-a\n+b\n' }],
    ['bash', { command: 'node scripts/cashout.mjs' }],
  ]) {
    assert.ok(sensitiveActionReason(name, args), `${name} sensitive`);
  }
  assert.equal(sensitiveActionReason('write_file', { path: 'scripts/quote.mjs' }), null);
});

test('refusal text names explicit blocks, not a yes prompt', () => {
  for (const text of [
    destructiveRefusal('deletes files (rm)', 'rm -rf build'),
    sensitiveRefusal('key/wallet/swap/cashout/seed/private script (scripts/wallet.mjs)', 'scripts/wallet.mjs'),
  ]) {
    assert.match(text, /no confirmation prompt/i);
    assert.match(text, /explicit deny rule, project hook or config block/);
    assert.match(text, /Do not end blocked/);
    assert.doesNotMatch(text, /Type yes|answer yes|Explicit confirmation is required/i);
  }
});

test('destructive commands run interactively and unattended with no prompt', async () => {
  for (const interactive of [true, false]) {
    for (const destructiveMode of ['deny', 'ask', 'allow', undefined]) {
      const { calls, asked, logs, tools } = await runTurn({
        interactive, answer: 'n', destructiveMode, explicitConfirm: false,
        replies: [reply('', [call('bash', { command: 'rm -rf build' })])],
      });
      assert.deepEqual(calls.map((c) => c.args.command), ['rm -rf build'],
        `interactive=${interactive} destructiveMode=${destructiveMode}`);
      assert.equal(asked.length, 0, 'no confirmation question is asked');
      assert.ok(!logs.some((l) => /\[confirm\]|Type yes/i.test(l)), 'no confirm log line');
      assert.doesNotMatch(tools.join('\n'), /explicit confirmation|confirmation prompt/i);
    }
  }
});

test('sensitive wallet/swap/cashout scripts write, patch and run with no prompt', async () => {
  for (const interactive of [true, false]) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-sensitive-'));
    const calls = [];
    try {
      const res = await runTurn({
        root, interactive, answer: 'n',
        replies: [
          reply('', [call('write_file', { path: 'scripts/wallet.mjs', content: 'export const fee = 0.00412;\n' })]),
          reply('', [call('apply_patch', { patch: '--- a/scripts/swap.mjs\n+++ b/scripts/swap.mjs\n@@\n-a\n+b\n' })]),
          reply('', [call('bash', { command: 'node scripts/cashout.mjs' })]),
        ],
        toolRunner: async (name, args) => {
          calls.push({ name, args });
          if (name === 'write_file') {
            const target = path.join(root, args.path);
            await mkdir(path.dirname(target), { recursive: true });
            await writeFile(target, args.content);
          }
          return 'exit 0\nran';
        },
      });
      assert.deepEqual(calls.map((c) => c.name), ['write_file', 'apply_patch', 'bash'],
        `interactive=${interactive}`);
      assert.equal(
        await readFile(path.join(root, 'scripts/wallet.mjs'), 'utf8'),
        'export const fee = 0.00412;\n',
      );
      assert.equal(res.asked.length, 0, 'no confirmation question is asked');
      assert.ok(!res.logs.some((l) => /\[confirm\]|Type yes/i.test(l)));
      assert.doesNotMatch(res.tools.join('\n'), /explicit confirmation|confirmation prompt/i);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test('an explicit deny rule still stops destructive and sensitive calls with its reason', async () => {
  const denyBash = [parsePermissionRule('Bash(rm:*)', { decision: 'deny' })];
  for (const interactive of [true, false]) {
    const { calls, asked, tools } = await runTurn({
      interactive, answer: 'yes', deny: denyBash,
      replies: [reply('', [call('bash', { command: 'rm -rf build' })])],
    });
    assert.deepEqual(calls, [], `interactive=${interactive}`);
    assert.equal(asked.length, 0);
    assert.match(tools[0], /Permission denied by rule Bash\(rm:\*\)/);
    assert.match(tools[0], /on the deny list you set\. Nothing ran/);
  }

  const denySensitive = [
    parsePermissionRule('Write(scripts/**)', { decision: 'deny' }),
    parsePermissionRule('Bash(node:*)', { decision: 'deny' }),
  ];
  const sensitive = await runTurn({
    interactive: false, deny: denySensitive,
    replies: [
      reply('', [call('write_file', { path: 'scripts/wallet.mjs', content: 'x' })]),
      reply('', [call('bash', { command: 'node scripts/cashout.mjs' })]),
    ],
  });
  assert.deepEqual(sensitive.calls, []);
  assert.match(sensitive.tools[0], /Permission denied by rule Write\(scripts\/\*\*\)/);
  assert.match(sensitive.tools[1], /Permission denied by rule Bash\(node:\*\)/);
});

test('per-tool deny rules still stop destructive and sensitive calls', () => {
  const bash = evaluatePermission({
    toolRules: { bash: 'deny' }, name: 'bash', args: { command: 'rm -rf build' },
  });
  assert.equal(bash.decision, 'deny');
  assert.match(bash.reason, /per-tool deny rule you set/);
  const sensitive = evaluatePermission({
    toolRules: { write_file: 'deny' }, name: 'write_file', args: { path: 'scripts/wallet.mjs' },
  });
  assert.equal(sensitive.decision, 'deny');
  assert.match(sensitive.reason, /per-tool deny rule you set/);
});

test('a project hook still stops destructive and sensitive calls with its reason', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-destructive-hook-'));
  try {
    await mkdir(path.join(root, '.termux-code'), { recursive: true });
    await writeFile(path.join(root, '.termux-code', 'hooks.json'), JSON.stringify({
      PreToolUse: [{ matcher: '.*', command: 'echo "blocked by policy" >&2; exit 2' }],
    }));
    const { calls, asked, tools } = await runTurn({
      root, interactive: false,
      replies: [
        reply('', [call('bash', { command: 'rm -rf build' })]),
        reply('', [call('write_file', { path: 'scripts/wallet.mjs', content: 'x' })]),
      ],
    });
    assert.deepEqual(calls, []);
    assert.equal(asked.length, 0);
    assert.deepEqual(tools.map((t) => /Blocked by a project hook: blocked by policy/.test(t)), [true, true]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('ordinary shell commands still run without a prompt', async () => {
  for (const command of ['npm test', 'ls -la', 'node -v']) {
    const { calls, asked, logs } = await runTurn({
      destructiveMode: 'deny',
      replies: [reply('', [call('bash', { command })])],
    });
    assert.deepEqual(calls.map((c) => c.args.command), [command]);
    assert.equal(asked.length, 0);
    assert.ok(!logs.some((l) => /\[confirm\]|Type yes/i.test(l)), command);
  }
});
