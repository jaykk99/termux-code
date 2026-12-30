/**
 * Command/tool failure recovery (2026-12-21): a failed call feeds the real
 * error plus concrete fix guidance back to the model and the turn keeps
 * going, on every provider route (the feed is in the shared tool loop).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { toolFailureGuidance } from '../lib/turn-quality.mjs';

const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
async function captureLog(fn) {
  const lines = [];
  const real = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = real; }
}

describe('toolFailureGuidance', () => {
  it('names wrong options, missing binaries, paths, permissions, syntax and timeouts', () => {
    const wrongFlag = toolFailureGuidance({
      name: 'bash', args: { command: 'ls --bogus-flag' },
      result: "exit 2\nls: unrecognized option '--bogus-flag'\nTry 'ls --help' for more information.\n",
    });
    assert.match(wrongFlag.trimStart(), /^\[Recovery\]/);
    assert.match(wrongFlag, /Wrong option --bogus-flag/);
    assert.match(wrongFlag, /--help/);

    const missing = toolFailureGuidance({
      name: 'bash', args: { command: 'ffmpeg -i in.mp4 out.mp4' }, env: {},
      result: 'exit 127\nbash: ffmpeg: command not found\n',
    });
    assert.match(missing, /command -v ffmpeg/);
    assert.match(missing, /pkg install -y/);

    const termuxKnown = toolFailureGuidance({
      name: 'bash', args: { command: 'ffmpeg -i in.mp4 out.mp4' }, env: {},
      result: 'exit 127\nbash: ffmpeg: command not found\n',
    });
    assert.match(termuxKnown, /pkg install/);

    const missingPath = toolFailureGuidance({
      name: 'bash', args: { command: 'node ./src/nope.mjs' },
      result: "exit 1\nError: Cannot find module './src/nope.mjs'\n",
    });
    assert.match(missingPath, /Wrong path|Cannot find|list_dir/);

    const permission = toolFailureGuidance({
      name: 'bash', args: { command: 'cat /etc/shadow' },
      result: 'exit 1\ncat: /etc/shadow: Permission denied\n',
    });
    assert.match(permission, /Permission denied/);

    const syntax = toolFailureGuidance({
      name: 'bash', args: { command: 'node --check app.mjs' },
      result: "exit 1\napp.mjs:3\nSyntaxError: Unexpected token '}'\n",
    });
    assert.match(syntax, /Syntax error/);

    const timeout = toolFailureGuidance({
      name: 'bash', args: { command: 'sleep 300' },
      result: 'Command timed out after 120s.\n',
    });
    assert.match(timeout, /Timeout/);
    assert.match(timeout, /do not rerun it unchanged/);
  });

  it('never recommends hiding a policy refusal or an approval block', () => {
    const refusal = toolFailureGuidance({
      name: 'bash', args: { command: 'rm -rf /' },
      result: 'Refused: destructive command is not allowed in this workspace.',
    });
    assert.doesNotMatch(refusal, /rm -rf|bypass/i);
  });
});

describe('failed commands feed guidance back and the turn keeps going', () => {
  it('a failing shell command is returned with [Recovery] and the next call fixes it', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-tool-recover-'));
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'List ok.txt in the workspace and report what is there.' },
    ];
    const seen = [];
    const replies = [
      call('bash', { command: 'ls --definitely-not-a-flag' }),
      call('bash', { command: 'ls ok.txt' }),
      plain('Fixed the command.'),
    ];
    try {
      await writeFile(path.join(root, 'ok.txt'), 'ok\n');
      const { out, lines } = await captureLog(() => turn(
        model, messages, null, root,
        async () => { seen.push(JSON.stringify(messages)); return replies.shift() ?? plain('Done.'); },
        {},
        {
          maxSteps: 6, autoContinue: false, verify: { enabled: false },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.ok(out, lines.join('\n'));
      assert.equal(replies.length, 0, 'the turn kept going after the failed command');
      assert.equal(seen.length, 3, 'the model was asked again after the failed command');
      assert.match(seen[1], /definitely-not-a-flag/);
      assert.match(seen[1], /\[Recovery\]/);
      assert.match(seen[1], /Wrong option --definitely-not-a-flag/);
      assert.doesNotMatch(seen[1], /Turn incomplete/i);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('the model message carries the real error and guidance after a failed command', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-tool-recover-msg-'));
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Read target.txt and report what is in it.' },
    ];
    const seen = [];
    let n = 0;
    try {
      await writeFile(path.join(root, 'target.txt'), 'real\n');
      const { lines } = await captureLog(() => turn(
        model, messages, null, root,
        async () => {
          seen.push(JSON.stringify(messages));
          n += 1;
          if (n === 1) return call('bash', { command: 'cat missing-dir/target.txt' });
          if (n === 2) return call('read_file', { path: 'target.txt' });
          return plain('The file contains real.');
        },
        {},
        {
          maxSteps: 6, autoContinue: false, verify: { enabled: false },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(n, 3);
      const afterFail = seen[1] || '';
      assert.match(afterFail, /missing-dir\/target\.txt/);
      assert.match(afterFail, /\[Recovery\]/);
      assert.match(afterFail, /Wrong path|list_dir/i);
      assert.ok(lines.some((l) => l.includes('read_file')), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
