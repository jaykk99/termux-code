import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../lib/cli-args.mjs';
import { HELP } from '../bin/termux-code.mjs';

test('parses --doctor and --no-update-check', () => {
  const opts = parseArgs(['--doctor', '--no-update-check']);
  assert.ok(opts.error === undefined || opts.error === null);
  assert.equal(opts.doctor, true);
  assert.equal(opts.noUpdateCheck, true);
});

test('advertises the new attachment, keymap and cost commands', () => {
  const commands = HELP.map(([cmd]) => cmd);
  assert.ok(commands.includes('/images'));
  assert.ok(commands.includes('/keymap'));
  assert.ok(commands.some((cmd) => cmd.startsWith('/cost')));
});
