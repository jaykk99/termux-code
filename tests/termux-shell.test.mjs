import test from 'node:test';
import assert from 'node:assert/strict';
import { executionShell } from '../lib/tools.mjs';
import { SYSTEM_PROMPT } from '../lib/agent.mjs';

test('Termux resolves its actual shell', () => {
  assert.equal(executionShell({ PREFIX: '/data/data/com.termux/files/usr', SHELL: '/data/data/com.termux/files/usr/bin/bash' }), '/data/data/com.termux/files/usr/bin/sh');
});
test('Linux uses its available shell', () => {
  assert.equal(executionShell({ SHELL: '/bin/bash' }), '/bin/bash');
  assert.equal(executionShell({}), '/bin/sh');
});
test('agent is directed to install missing dependencies', () => {
  assert.match(SYSTEM_PROMPT, /pkg install -y/);
  assert.match(SYSTEM_PROMPT, /Do not merely tell the owner/);
});
