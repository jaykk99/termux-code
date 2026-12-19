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

async function runBash({ command, destructiveMode, answer = 'n', interactive = true, explicitConfirm = false }) {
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
      interactive ? { closed: false, question: (_q, cb) => cb(answer) } : null,
      root,
      async () => replies.shift() || reply('Done.'),
      {},
      {
        verify: { enabled: false },
        destructiveMode, explicitConfirm,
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
  assert.match(destructiveRefusal('deletes files (rm)', 'rm -rf build'), /Explicit confirmation is required even with auto-approve on/);
  assert.match(destructiveRefusal('deletes files (rm)', 'rm -rf build'), /Do not end blocked/);
});

test('auto-approve still refuses destructive commands without explicit confirmation', async () => {
  for (const destructiveMode of ['deny', 'ask', 'allow', undefined]) {
    const { ran, logs } = await runBash({ command: 'rm -rf build', destructiveMode, interactive: false });
    assert.deepEqual(ran, [], `unattended destructiveMode=${destructiveMode} must require explicit confirmation`);
    assert.ok(logs.some((l) => /confirm/.test(l)));
  }
  const no = await runBash({ command: 'rm -rf build', answer: 'n' });
  assert.deepEqual(no.ran, []);
  assert.match(no.messages.map((m) => m.content).join('\n'), /explicit confirmation/i);
});

test('explicit yes or explicit per-run flag confirms a destructive step', async () => {
  const yes = await runBash({ command: 'mv a b', answer: 'yes' });
  assert.deepEqual(yes.ran, ['mv a b']);
  const flag = await runBash({ command: 'mv a b', interactive: false, explicitConfirm: true });
  assert.deepEqual(flag.ran, ['mv a b']);
});

test('sensitive wallet/seed/swap scripts need explicit confirmation even with auto-approve', async () => {
  const fs = await import('node:fs/promises');
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-sensitive-'));
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'write and run wallet script' }];
  const replies = [
    reply('', [call('write_file', { path: 'scripts/wallet.mjs', content: 'export const fee = 0.00412;\n' })]),
    reply('', [call('bash', { command: 'node scripts/cashout.mjs' })]),
    reply('Done.'),
  ];
  const logs = []; const realLog = console.log; console.log = (...a) => logs.push(a.join(' '));
  try {
    await turn(model, messages, { closed: false, question: (_q, cb) => cb('n') }, root,
      async () => replies.shift() || reply('Done.'), {},
      { verify: { enabled: false }, toolRunner: (name, args, ctx) => (async () => 'exit 0\nran')() });
    assert.equal(await fs.readFile(path.join(root, 'scripts/wallet.mjs'), 'utf8').catch(() => null), null);
    assert.ok(messages.some((m) => /explicit confirmation is required/i.test(String(m.content))));
  } finally { console.log = realLog; await fs.rm(root, { recursive: true, force: true }); }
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
