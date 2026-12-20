import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm, chmod, stat, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHooks, runPostHooksResult } from '../lib/hooks.mjs';
import { turn } from '../bin/termux-code.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS = path.join(ROOT, '.termux-code', 'hooks');
const tmp = (prefix = 'tc-termux-hooks-') => mkdtemp(path.join(os.tmpdir(), prefix));

async function installHook(root, name) {
  await mkdir(path.join(root, '.termux-code', 'hooks'), { recursive: true });
  const dest = path.join(root, '.termux-code', 'hooks', name);
  await copyFile(path.join(HOOKS, name), dest);
  await chmod(dest, 0o755);
  return dest;
}

function runHookScript(root, name, input = '') {
  return spawnSync('bash', [`.termux-code/hooks/${name}`], { cwd: root, input, encoding: 'utf8' });
}

function git(root, ...args) {
  return spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: root, encoding: 'utf8',
  });
}

async function writeAcceptance(root, config) {
  await writeFile(path.join(root, '.termux-code', 'acceptance.json'), JSON.stringify(config, null, 2) + '\n');
}

test('repo templates register the acceptance Stop hook and redaction PostToolUse hook', async () => {
  const acceptance = JSON.parse(await readFile(path.join(ROOT, '.termux-code', 'acceptance.json'), 'utf8'));
  assert.deepEqual(acceptance, {
    tree: 'MANIFEST.txt',
    expect_count: 108,
    run: [
      'bash bin/verify_manifest.sh',
      'bash bin/verify_fixtures.sh',
      'bash bin/verify_selectors.sh',
      'bash bin/verify_money.sh',
      'bash bin/verify_desk.sh',
      'for s in bin/*.sh; do bash -n "$s" || exit 1; done',
    ],
    isolate: false,
    max_cycles: 2,
  });
  const rules = JSON.parse(await readFile(path.join(ROOT, '.termux-code', 'redact.json'), 'utf8'));
  assert.deepEqual(rules, [
    { pattern: '\\b([0-9]{6})[0-9]{9,12}([0-9]{4})\\b', replace: '\\1******\\2' },
    { pattern: '(sk_live_)[A-Za-z0-9]{8,}', replace: '\\1[redacted]' },
  ]);
  const settings = JSON.parse(await readFile(path.join(ROOT, '.termux-code', 'settings.json'), 'utf8'));
  assert.equal(settings.hooks.Stop[0].matcher, '*');
  assert.equal(settings.hooks.Stop[0].command, 'bash .termux-code/hooks/accept.sh');
  assert.equal(settings.hooks.Stop[0].timeoutMs, 120000);
  assert.equal(settings.hooks.PostToolUse[0].matcher, 'bash|read_file|grep');
  assert.equal(settings.hooks.PostToolUse[0].command, 'bash .termux-code/hooks/redact.sh');

  const home = await tmp('tc-home-');
  try {
    const hooks = await loadHooks(ROOT, { home, policy: { hookMs: 2_000, hookMaxMs: 120_000 } });
    assert.equal(hooks.Stop.length, 1);
    assert.equal(hooks.Stop[0].timeoutMs, 120_000);
    assert.equal(hooks.PostToolUse.length, 1);
    assert.equal(hooks.PostToolUse[0].matcher, 'bash|read_file|grep');
  } finally { await rm(home, { recursive: true, force: true }); }
  for (const name of ['accept.sh', 'redact.sh']) {
    const mode = (await stat(path.join(HOOKS, name))).mode;
    assert.ok((mode & 0o111) !== 0, `${name} must be executable`);
  }
});

test('accept.sh skips a missing manifest and missing sample verifier scripts', async () => {
  const root = await tmp();
  try {
    await installHook(root, 'accept.sh');
    await copyFile(path.join(ROOT, '.termux-code', 'acceptance.json'), path.join(root, '.termux-code', 'acceptance.json'));
    const res = runHookScript(root, 'accept.sh');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    assert.equal((await readFile(path.join(root, '.termux-code', 'run', '.accept-cycles'), 'utf8')).trim(), '0');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('accept.sh blocks red with cycle counting, prints the diff on budget release, and resets on green', async () => {
  const root = await tmp();
  try {
    await installHook(root, 'accept.sh');
    await writeAcceptance(root, {
      tree: 'MANIFEST.txt',
      expect_count: 2,
      run: ['bash bin/check.sh'],
      isolate: true,
      max_cycles: 2,
    });
    await mkdir(path.join(root, 'bin'), { recursive: true });
    await writeFile(path.join(root, 'MANIFEST.txt'), 'a.txt\nb.txt\n');
    await writeFile(path.join(root, 'a.txt'), 'one\n');
    await writeFile(path.join(root, 'b.txt'), 'two\n');
    await writeFile(path.join(root, 'bin', 'check.sh'), '#!/usr/bin/env bash\necho boom >&2\nexit 1\n');
    assert.equal(git(root, 'init', '-q').status, 0);
    assert.equal(git(root, 'add', '.').status, 0);
    assert.equal(git(root, 'commit', '-q', '-m', 'init').status, 0);

    await mkdir(path.join(root, '.termux-code', 'run'), { recursive: true });
    await writeFile(path.join(root, '.termux-code', 'run', 'one.json'), '{"x":1}\n');
    await writeFile(path.join(root, '.termux-code', 'run', 'keep.txt'), 'stay\n');
    await writeFile(path.join(root, 'b.txt'), 'changed\n');

    const first = runHookScript(root, 'accept.sh');
    assert.equal(first.status, 2);
    assert.match(first.stderr, /ACCEPTANCE RED \(cycle 1\/2\)/);
    assert.match(first.stderr, /run failed: bash bin\/check\.sh/);
    assert.match(first.stderr, /boom/);
    assert.equal((await readFile(path.join(root, '.termux-code', 'run', '.accept-cycles'), 'utf8')).trim(), '1');
    assert.ok(existsSync(path.join(root, '.termux-code', 'run', 'prev', 'one.json')));
    assert.ok(!existsSync(path.join(root, '.termux-code', 'run', 'one.json')));
    assert.ok(existsSync(path.join(root, '.termux-code', 'run', 'keep.txt')));

    const second = runHookScript(root, 'accept.sh');
    assert.equal(second.status, 2);
    assert.match(second.stderr, /ACCEPTANCE RED \(cycle 2\/2\)/);
    assert.equal((await readFile(path.join(root, '.termux-code', 'run', '.accept-cycles'), 'utf8')).trim(), '2');

    const third = runHookScript(root, 'accept.sh');
    assert.equal(third.status, 0, third.stderr);
    assert.match(third.stderr, /Acceptance cycle budget spent \(2\/2\)/);
    assert.match(third.stderr, /b\.txt/);
    assert.match(third.stderr, /file changed/);
    assert.equal((await readFile(path.join(root, '.termux-code', 'run', '.accept-cycles'), 'utf8')).trim(), '0');

    await writeFile(path.join(root, 'bin', 'check.sh'), '#!/usr/bin/env bash\nexit 0\n');
    await writeFile(path.join(root, '.termux-code', 'run', '.accept-cycles'), '1\n');
    const green = runHookScript(root, 'accept.sh');
    assert.equal(green.status, 0, green.stderr);
    assert.equal(green.stderr, '');
    assert.equal((await readFile(path.join(root, '.termux-code', 'run', '.accept-cycles'), 'utf8')).trim(), '0');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('accept.sh reports missing tree entries and total vs expect_count', async () => {
  const root = await tmp();
  try {
    await installHook(root, 'accept.sh');
    await writeAcceptance(root, {
      tree: 'MANIFEST.txt',
      expect_count: 4,
      run: [
        'bash bin/verify_manifest.sh',
        'for s in bin/*.sh; do bash -n "$s" || exit 1; done',
      ],
      isolate: false,
      max_cycles: 2,
    });
    await writeFile(path.join(root, 'MANIFEST.txt'), 'present.txt\nmissing.txt\nalso-missing.txt\n');
    await writeFile(path.join(root, 'present.txt'), 'here\n');
    const res = runHookScript(root, 'accept.sh');
    assert.equal(res.status, 2);
    assert.match(res.stderr, /ACCEPTANCE RED \(cycle 1\/2\)/);
    assert.match(res.stderr, /tree MANIFEST\.txt: 2 missing \(first missing: missing\.txt\); total 3 vs expect 4/);
    assert.doesNotMatch(res.stderr, /run failed/);
    assert.equal((await readFile(path.join(root, '.termux-code', 'run', '.accept-cycles'), 'utf8')).trim(), '1');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('redact.sh replaces changed bodies with exit 2 and leaves clean bodies and missing config untouched', async () => {
  const root = await tmp();
  try {
    await installHook(root, 'redact.sh');
    await copyFile(path.join(ROOT, '.termux-code', 'redact.json'), path.join(root, '.termux-code', 'redact.json'));
    const dirty = runHookScript(root, 'redact.sh', JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_response: 'account 1234567890123456789 card sk_live_ABCDEFGH123 ok',
    }));
    assert.equal(dirty.status, 2);
    assert.equal(dirty.stdout, '');
    assert.equal(dirty.stderr, 'account 123456******6789 card sk_live_[redacted] ok');

    const clean = runHookScript(root, 'redact.sh', JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_response: 'clean body\n',
    }));
    assert.equal(clean.status, 0);
    assert.equal(clean.stdout, '');
    assert.equal(clean.stderr, '');

    await unlink(path.join(root, '.termux-code', 'redact.json'));
    const noConfig = runHookScript(root, 'redact.sh', JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_response: 'sk_live_ABCDEFGH123',
    }));
    assert.equal(noConfig.status, 0);
    assert.equal(noConfig.stderr, '');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('PostToolUse redaction replaces the result inside runPostHooksResult and turn()', async () => {
  const root = await tmp();
  try {
    await installHook(root, 'redact.sh');
    await copyFile(path.join(ROOT, '.termux-code', 'redact.json'), path.join(root, '.termux-code', 'redact.json'));
    await writeFile(path.join(root, '.termux-code', 'settings.json'), JSON.stringify({
      hooks: {
        PostToolUse: [{ matcher: 'bash|read_file|grep', command: 'bash .termux-code/hooks/redact.sh' }],
      },
    }));
    const home = await tmp('tc-home-');
    try {
      const policy = { hookMs: 5_000, hookMaxMs: 15_000 };
      const hooks = await loadHooks(root, { home, policy });
      const replaced = await runPostHooksResult(hooks, {
        root, tool: 'bash', args: { command: 'show' }, policy,
        result: 'card 1234567890123456789 key sk_live_ABCDEFGH123',
      });
      assert.equal(replaced.replaced, true);
      assert.equal(replaced.result, 'card 123456******6789 key sk_live_[redacted]');
      const untouched = await runPostHooksResult(hooks, {
        root, tool: 'edit_file', args: {}, policy, result: 'sk_live_ABCDEFGH123',
      });
      assert.equal(untouched.replaced, false);
      assert.equal(untouched.result, 'sk_live_ABCDEFGH123');
    } finally { await rm(home, { recursive: true, force: true }); }

    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'run a shell command' }];
    const replies = [
      {
        text: '',
        toolCalls: [{ id: 'c1', name: 'bash', args: { command: 'echo secret' } }],
        assistantMessage: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: '{"command":"echo secret"}' } }] },
      },
      { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
    ];
    let i = 0;
    const log = console.log;
    console.log = () => {};
    try {
      await turn(
        { id: 't', provider: 'mock', auth: 'none' }, messages,
        { closed: false, question: (_q, cb) => cb('y') }, root,
        async () => replies[i++] ?? replies[1], {},
        {
          verify: { enabled: false },
          toolRunner: async () => 'card 1234567890123456789 key sk_live_ABCDEFGH123',
        },
      );
    } finally { console.log = log; }
    const tool = messages.find((m) => m.role === 'tool' && /redacted|\*\*\*\*\*\*/.test(String(m.content)));
    assert.ok(tool, JSON.stringify(messages));
    assert.match(String(tool.content), /card 123456\*{6}6789 key sk_live_\[redacted\]/);
    assert.doesNotMatch(String(tool.content), /ABCDEFGH123/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
