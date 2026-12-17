/**
 * Destructive shell steps need an explicit yes.
 *
 * Benchmark case 4 (receipts) issued `mv receipts/scan-a.pdf receipts/2026-01/…`
 * and the old default auto-approval ran it immediately, before any plan or
 * confirmation reached the user. These tests pin the guard at the tool gate,
 * where the command actually runs, not in a prompt the model may ignore.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { destructiveShellReason, destructiveRefusal } from '../lib/destructive.mjs';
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

async function runBash({ command, destructiveMode, answer = 'n' }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-destructive-'));
  const ran = [];
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'run a shell command' },
  ];
  const replies = [reply('', [call('bash', { command })]), reply('Done.')];
  const logs = [];
  const realLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    await turn(
      model, messages,
      { closed: false, question: (_q, cb) => cb(answer) },
      root,
      async () => replies.shift() || reply('Done.'),
      {},
      {
        verify: { enabled: false },
        destructiveMode,
        toolRunner: async (_name, args) => { ran.push(args.command); return 'exit 0\nran'; },
      },
    );
  } finally {
    console.log = realLog;
    await rm(root, { recursive: true, force: true });
  }
  return { ran, messages, logs };
}

test('detects commands that delete, move, rename or overwrite files', () => {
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
  assert.match(destructiveRefusal('deletes files (rm)', 'rm -rf build'), /Destructive step not run: deletes files \(rm\)/);
  assert.match(destructiveRefusal('deletes files (rm)', 'rm -rf build'), /--yes/);
});

test('unattended one-shot runs refuse a destructive command and never execute it', async () => {
  const { ran, messages, logs } = await runBash({ command: 'rm -rf build', destructiveMode: 'deny' });
  assert.deepEqual(ran, [], 'the shell command must not start');
  const tool = messages.find((m) => m.role === 'tool');
  assert.match(String(tool?.content), /Destructive step not run/);
  assert.match(String(tool?.content), /show the exact plan/i);
  assert.ok(logs.some((l) => /refused a destructive step unattended/.test(l)), 'the refusal is visible to the user');
});

test('--yes (allow) is the explicit approval for destructive steps', async () => {
  const { ran } = await runBash({ command: 'mv a b', destructiveMode: 'allow' });
  assert.deepEqual(ran, ['mv a b']);
});

test('the interactive REPL asks, and a no answer refuses the command', async () => {
  const yes = await runBash({ command: 'rm -rf build', destructiveMode: 'ask', answer: 'y' });
  assert.deepEqual(yes.ran, ['rm -rf build']);
  assert.ok(yes.logs.some((l) => /destructive step/.test(l)), 'the command is shown before it runs');

  const no = await runBash({ command: 'rm -rf build', destructiveMode: 'ask', answer: 'n' });
  assert.deepEqual(no.ran, [], 'a declined destructive command must not run');
  assert.match(String(no.messages.find((m) => m.role === 'tool')?.content), /Destructive step not run/);
});

test('ordinary shell commands still run without a prompt', async () => {
  for (const command of ['npm test', 'ls -la', 'node -v']) {
    const { ran, logs } = await runBash({ command, destructiveMode: 'deny' });
    assert.deepEqual(ran, [command], command);
    // The full report's saved path contains this tmpdir's name; the
    // guard prompt is what must not appear outside that report block.
    assert.ok(!logs.some((l) => !l.includes('# Full task report') && /destructive/.test(l)), command);
  }
});
