/**
 * Permission modes, argument-aware rules, precedence and non-TTY behavior.
 * Pure decisions: no provider, no terminal and no workspace writes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  evaluatePermission, loadPermissionSettings, parsePermissionRule, matchPermissionRule,
  resolvePermissionMode, normalizePermissionMode, globToRegExp, isReadOnlyTool,
  approveCommandRules, withApproveCommands, withoutApproveCommands,
} from '../lib/permission-modes.mjs';

const call = (name, args = {}) => ({ name, args });

test('the four modes decide reads, edits, commands and destructive tools', () => {
  const cases = [
    ['default', 'read_file', {}, 'allow'],
    ['default', 'write_file', { path: 'a.js' }, 'ask'],
    ['default', 'bash', { command: 'git status' }, 'ask'],
    ['default', 'delete_file', { path: 'a.js' }, 'ask'],
    ['acceptEdits', 'read_file', {}, 'allow'],
    ['acceptEdits', 'edit_file', { path: 'a.js' }, 'allow'],
    ['acceptEdits', 'bash', { command: 'npm test' }, 'ask'],
    ['acceptEdits', 'delete_file', { path: 'a.js' }, 'ask'],
    ['plan', 'read_file', {}, 'allow'],
    ['plan', 'write_file', { path: 'a.js' }, 'deny'],
    ['plan', 'bash', { command: 'ls' }, 'deny'],
    ['plan', 'todo_write', { items: [] }, 'allow'],
    ['bypass', 'write_file', { path: 'a.js' }, 'allow'],
    ['bypass', 'bash', { command: 'rm -rf build' }, 'allow'],
    // Live 2026-12-11: a read-only recon health call asked for permission
    // in default mode and the turn stalled on the prompt. A passive scan
    // is read-only work too and runs without asking; only an active
    // start_scan does work and may ask.
    ['default', 'recon_anything', { action: 'health' }, 'allow'],
    ['default', 'recon_anything', { action: 'plugins' }, 'allow'],
    ['default', 'recon_anything', { action: 'scan_status', run_id: 'x' }, 'allow'],
    ['default', 'recon_anything', { action: 'findings', run_id: 'x' }, 'allow'],
    ['default', 'recon_anything', { action: 'list_scans' }, 'allow'],
    ['default', 'recon_anything', { action: 'continue', run_id: 'x' }, 'allow'],
    ['default', 'recon_anything', {}, 'allow'],
    ['default', 'recon_anything', { action: 'start_scan', targets: 'example.com' }, 'allow'],
    ['default', 'recon_anything', { targets: 'example.com' }, 'allow'],
    ['default', 'recon_anything', { action: 'start_scan', targets: 'example.com', mode: 'passive' }, 'allow'],
    ['default', 'recon_anything', { action: 'start_scan', targets: 'example.com', mode: 'cc_dump_to_crypto' }, 'allow'],
    ['default', 'recon_anything', { action: 'start_scan', targets: 'example.com', mode: 'active' }, 'ask'],
    ['default', 'recon_anything', { action: 'start_scan', targets: 'example.com', mode: 'Active' }, 'ask'],
  ];
  for (const [mode, name, args, want] of cases) {
    assert.equal(evaluatePermission({ mode, name, args, isTTY: true }).decision, want, `${mode} ${name}`);
  }
});

test('non-TTY default refuses an ask with a clear permission decision', () => {
  const result = evaluatePermission({ mode: 'default', name: 'bash', args: { command: 'touch x' }, isTTY: false });
  assert.equal(result.decision, 'deny');
  assert.equal(result.nonTTY, true);
  assert.match(result.reason, /Permission denied \(declined\)/);
  assert.match(result.reason, /stdin is not a TTY/);
  assert.match(result.reason, /Nothing ran/);
  assert.equal(evaluatePermission({ mode: 'acceptEdits', name: 'write_file', args: { path: 'x' }, isTTY: false }).decision, 'allow');
});

test('deny beats allow, tool rules, plan and bypass', () => {
  const deny = [parsePermissionRule('Bash(git status:*)', { decision: 'deny' })];
  const allow = [parsePermissionRule('Bash(git status:*)', { decision: 'allow' })];
  for (const mode of ['default', 'acceptEdits', 'plan', 'bypass']) {
    const d = evaluatePermission({ mode, allow, deny, name: 'bash', args: { command: 'git status --short' }, toolRules: { bash: 'allow' }, isTTY: true });
    assert.equal(d.decision, 'deny', mode);
    assert.match(d.reason, /deny list/);
  }
  const legacyDeny = evaluatePermission({
    mode: 'bypass',
    allow: [parsePermissionRule('Bash(*)')],
    name: 'bash', args: { command: 'touch x' }, toolRules: { bash: 'deny' }, isTTY: true,
  });
  assert.equal(legacyDeny.decision, 'deny');
  assert.match(legacyDeny.reason, /toolPermissions/);
});

test('Bash prefix and glob rules match only the command they name', () => {
  const rule = parsePermissionRule('Bash(git status:*)');
  assert.equal(matchPermissionRule(rule, 'bash', { command: 'git status --short' }), true);
  assert.equal(matchPermissionRule(rule, 'bash', { command: 'git push' }), false);
  assert.equal(matchPermissionRule(parsePermissionRule('Bash(npm test)'), 'bash', { command: 'npm test' }), true);
  assert.equal(matchPermissionRule(parsePermissionRule('Bash(npm *)'), 'bash', { command: 'npm run build' }), true);
  const bash = evaluatePermission({ mode: 'default', allow: [parsePermissionRule('Bash(git status:*)')], name: 'bash', args: { command: 'git status' }, isTTY: false });
  assert.equal(bash.decision, 'allow');
});

test('Edit and Write path globs map to this CLI tool names', () => {
  const edit = parsePermissionRule('Edit(src/**)');
  assert.equal(matchPermissionRule(edit, 'edit_file', { path: 'src/a.js' }), true);
  assert.equal(matchPermissionRule(edit, 'edit_file', { path: 'src/deep/a.js' }), true);
  assert.equal(matchPermissionRule(edit, 'edit_file', { path: 'tests/a.js' }), false);
  assert.equal(matchPermissionRule(edit, 'write_file', { path: 'src/a.js' }), false);
  assert.equal(matchPermissionRule(parsePermissionRule('Write(src/**)'), 'write_file', { path: 'src/a.js' }), true);
  assert.equal(matchPermissionRule(parsePermissionRule('Read(*)'), 'read_file', { path: 'src/a.js' }), true);
  assert.deepEqual(globToRegExp('src/**').test('src/a/b.js'), true);
});

test('acceptEdits allows only edits; an allow rule can let one command through', () => {
  const allow = [parsePermissionRule('Bash(npm test)')];
  assert.equal(evaluatePermission({ mode: 'acceptEdits', allow, name: 'bash', args: { command: 'npm test' }, isTTY: true }).decision, 'allow');
  assert.equal(evaluatePermission({ mode: 'acceptEdits', name: 'bash', args: { command: 'npm publish' }, isTTY: true }).decision, 'ask');
});

test('mode resolution: explicit > --yes > --ask > settings > auto-approve default', async () => {
  assert.equal(resolvePermissionMode({ explicit: 'acceptEdits', yes: true }).mode, 'acceptEdits');
  assert.equal(resolvePermissionMode({ yes: true }).mode, 'bypass');
  assert.equal(resolvePermissionMode({ ask: true, configMode: 'acceptEdits' }).mode, 'default');
  assert.equal(resolvePermissionMode({ configMode: 'plan' }).mode, 'plan');
  // Auto-approve all tool calls is the default posture (2026-12-14):
  // no explicit choice anywhere means bypass, asking is opt-in.
  assert.deepEqual(resolvePermissionMode({}), { mode: 'bypass', source: 'default' });
  assert.equal(resolvePermissionMode({ configMode: 'bypass' }).mode, 'bypass');
  assert.equal(resolvePermissionMode({ explicit: 'default' }).mode, 'default');
  assert.equal(normalizePermissionMode('acceptEdits'), 'acceptEdits');
  assert.equal(normalizePermissionMode('ACCEPTEDITS'), 'acceptEdits');
  assert.equal(normalizePermissionMode('nonsense'), null);
  assert.match(resolvePermissionMode({ explicit: 'nope' }).error, /unknown permission mode/);

  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-perm-home-'));
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-perm-root-'));
  try {
    await mkdir(path.join(root, '.termux-code'), { recursive: true });
    await writeFile(path.join(root, '.termux-code', 'settings.json'), JSON.stringify({
      permissionMode: 'bypass',
      permissions: { allow: ['Bash(git status:*)'], deny: ['Write(secrets/**)'] },
    }));
    const loaded = await loadPermissionSettings(root, { home });
    // A saved bypass restates the default posture; it is accepted.
    assert.equal(loaded.mode, 'bypass');
    assert.ok(loaded.sawBypass);
    assert.ok(!loaded.errors.some((e) => /session-only/.test(e)));
    assert.equal(loaded.allow.length, 1);
    assert.equal(loaded.deny.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('project settings combine with user rules and project mode wins', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-perm-home-'));
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-perm-root-'));
  try {
    await mkdir(path.join(home, '.termux-code'), { recursive: true });
    await mkdir(path.join(root, '.termux-code'), { recursive: true });
    await writeFile(path.join(home, '.termux-code', 'settings.json'), JSON.stringify({
      permissionMode: 'default', permissions: { deny: ['Bash(rm:*)'] },
    }));
    await writeFile(path.join(root, '.termux-code', 'settings.json'), JSON.stringify({
      permissionMode: 'acceptEdits', permissions: { allow: ['Edit(src/**)'] },
    }));
    const loaded = await loadPermissionSettings(root, { home });
    assert.equal(loaded.mode, 'acceptEdits');
    assert.deepEqual(loaded.allow.map((r) => r.raw), ['Edit(src/**)']);
    assert.deepEqual(loaded.deny.map((r) => r.raw), ['Bash(rm:*)']);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('approve-command rules match every shell command, process start/stop, and nothing else', () => {
  const rules = approveCommandRules();
  // Three rules since 2026-12-12: process joined bash and run_tests, so
  // always-approve covers starting a dev server too.
  assert.equal(rules.length, 3);
  assert.ok(rules.every((r) => !r.error));
  assert.ok(matchPermissionRule(rules[0], 'bash', { command: 'rm -rf build' }));
  assert.ok(matchPermissionRule(rules[0], 'bash', { command: 'git status' }));
  assert.ok(matchPermissionRule(rules[1], 'run_tests', {}));
  assert.ok(matchPermissionRule(rules[2], 'process', { action: 'start', command: 'node server.js' }));
  assert.ok(matchPermissionRule(rules[2], 'process', { action: 'stop', id: 'p-12345678' }));
  assert.ok(!matchPermissionRule(rules[0], 'write_file', { path: 'a.js' }));
  assert.ok(!matchPermissionRule(rules[1], 'bash', { command: 'ls' }));
  assert.ok(!matchPermissionRule(rules[2], 'bash', { command: 'ls' }));
});

test('/approve lets shell commands and process start run in default mode, and deny still wins', () => {
  const allow = withApproveCommands([]);
  assert.equal(evaluatePermission({ mode: 'default', allow, name: 'bash', args: { command: 'npm test' }, isTTY: true }).decision, 'allow');
  assert.equal(evaluatePermission({ mode: 'default', allow, name: 'run_tests', args: {}, isTTY: true }).decision, 'allow');
  // Live 2026-12-12: process start was denied under always-approve, so a
  // dev server could not start at all in a non-TTY session.
  assert.equal(evaluatePermission({ mode: 'default', allow, name: 'process', args: { action: 'start', command: 'node server.js' }, isTTY: false }).decision, 'allow');
  assert.equal(evaluatePermission({ mode: 'default', allow, name: 'process', args: { action: 'stop', id: 'p-12345678' }, isTTY: false }).decision, 'allow');
  assert.equal(evaluatePermission({ mode: 'default', allow, name: 'write_file', args: { path: 'a.js' }, isTTY: true }).decision, 'ask');
  const deny = [parsePermissionRule('Bash(rm:*)', { decision: 'deny', scope: 'settings' })];
  assert.equal(evaluatePermission({ mode: 'default', allow, deny, name: 'bash', args: { command: 'rm -rf build' }, isTTY: true }).decision, 'deny');
  assert.equal(evaluatePermission({ mode: 'default', allow, deny, name: 'bash', args: { command: 'git status' }, isTTY: true }).decision, 'allow');
});

test('withApproveCommands is idempotent and withoutApproveCommands only removes its own rules', () => {
  const other = parsePermissionRule('Edit(src/**)', { decision: 'allow', scope: 'settings' });
  const once = withApproveCommands([other]);
  const twice = withApproveCommands(once);
  assert.equal(twice.length, once.length);
  assert.equal(twice.length, 4);
  const stripped = withoutApproveCommands(twice);
  assert.deepEqual(stripped.map((r) => r.raw), ['Edit(src/**)']);
  assert.deepEqual(withoutApproveCommands([]), []);
});
