/**
 * Custom slash commands: loading/scoping and prompt expansion.
 * Hermetic: temp directories, command files are shell-free, no network.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  loadCommands,
  parseCommandFile,
  expandCommand,
  tokenizeArgs,
  commandClashNote,
} from '../lib/commands.mjs';

let tmp;
let home;
let root;

async function write(dir, rel, content, mode) {
  const file = path.join(dir, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, 'utf8');
  if (mode !== undefined) await fs.chmod(file, mode);
  return file;
}

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-commands-'));
  home = path.join(tmp, 'home');
  root = path.join(tmp, 'project');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(root, { recursive: true });
});

after(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('tokenizeArgs()', () => {
  it('keeps quoted phrases together and honours escaped quotes', () => {
    assert.deepEqual(tokenizeArgs('one "two words" \'three four\' five'), ['one', 'two words', 'three four', 'five']);
    assert.deepEqual(tokenizeArgs('a\\ b "c\\"d"'), ['a b', 'c"d']);
    assert.deepEqual(tokenizeArgs('   '), []);
    assert.deepEqual(tokenizeArgs('"" x'), ['', 'x']);
  });
});

describe('parseCommandFile()', () => {
  it('reads description, argument-hint and allowed-tools, and strips the block', () => {
    const parsed = parseCommandFile([
      '---',
      'description: Review: the current diff',
      'argument-hint: <path>',
      'allowed-tools: read_file, grep bash',
      '---',
      '',
      'Body line',
    ].join('\n'));
    assert.equal(parsed.description, 'Review: the current diff');
    assert.equal(parsed.argumentHint, '<path>');
    assert.deepEqual(parsed.allowedTools, ['read_file', 'grep', 'bash']);
    assert.equal(parsed.body, 'Body line');
    assert.equal(parsed.error, undefined);
  });

  it('accepts a YAML list and a body without front matter', () => {
    const list = parseCommandFile('---\nallowed-tools:\n  - read_file\n  - grep\n---\nHi\n');
    assert.deepEqual(list.allowedTools, ['read_file', 'grep']);
    const plain = parseCommandFile('Just a prompt\n');
    assert.equal(plain.body, 'Just a prompt');
    assert.deepEqual(plain.allowedTools, []);
  });

  it('reports an unclosed front matter block instead of guessing', () => {
    assert.match(parseCommandFile('---\ndescription: x\nbody').error, /closing/);
  });
});

describe('loadCommands()', () => {
  it('loads user commands, lets a project command override, and parses metadata', async () => {
    const h = path.join(tmp, 'load-home');
    const r = path.join(tmp, 'load-project');
    await write(h, '.termux-code/commands/review.md', '---\ndescription: user review\n---\nUSER\n');
    await write(h, '.termux-code/commands/user-only.md', '---\ndescription: only user\nallowed-tools: read_file\n---\nU\n');
    await write(r, '.termux-code/commands/review.md', '---\ndescription: project review\nargument-hint: <dir>\n---\nPROJECT\n');

    const { commands, rejected } = await loadCommands(r, { home: h });
    const byName = Object.fromEntries(commands.map((c) => [c.name, c]));
    assert.equal(byName.review.scope, 'project');
    assert.equal(byName.review.description, 'project review');
    assert.equal(byName.review.argumentHint, '<dir>');
    assert.equal(byName.review.body, 'PROJECT');
    assert.equal(byName['user-only'].scope, 'user');
    assert.deepEqual(byName['user-only'].allowedTools, ['read_file']);
    assert.deepEqual(rejected, []);
  });

  it('rejects a built-in name, an invalid filename, bad front matter and an unreadable file', async (t) => {
    // Root bypasses file permissions, so a 0o000 file is still readable
    // and the 'unreadable' case cannot be exercised as root.
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      t.skip('running as root: 0o000 files stay readable');
      return;
    }
    const h = path.join(tmp, 'reject-home');
    const r = path.join(tmp, 'reject-project');
    await write(r, '.termux-code/commands/help.md', '---\ndescription: no\n---\nX\n');
    await write(r, '.termux-code/commands/Bad Name.md', 'X\n');
    await write(r, '.termux-code/commands/broken.md', '---\ndescription: x\nno end\n');
    await write(r, '.termux-code/commands/secret.md', 'SECRET\n', 0o000);

    const { commands, rejected } = await loadCommands(r, { home: h, reserved: ['/help', 'doctor'] });
    assert.deepEqual(commands.map((c) => c.name), []);
    const reasons = Object.fromEntries(rejected.map((x) => [x.name, x.reason]));
    assert.equal(reasons.help, 'built-in');
    assert.equal(reasons['Bad Name'], 'invalid-name');
    assert.equal(reasons.broken, 'front-matter');
    assert.equal(reasons.secret, 'unreadable');
  });

  it('returns empty lists when neither folder exists', async () => {
    const { commands, rejected } = await loadCommands(path.join(tmp, 'nowhere'), { home: path.join(tmp, 'nohome') });
    assert.deepEqual(commands, []);
    assert.deepEqual(rejected, []);
  });
});

describe('expandCommand()', () => {
  const command = {
    body: 'Argv: $ARGUMENTS\nFirst: $1\nSecond: $2\nMissing: $9',
    allowedTools: ['read_file'],
  };

  it('substitutes $ARGUMENTS and $1..$9 with quote-aware tokens', async () => {
    const { prompt, allowedTools } = await expandCommand(command, '"two words" second', { root });
    assert.match(prompt, /Argv: "two words" second/);
    assert.match(prompt, /First: two words/);
    assert.match(prompt, /Second: second/);
    assert.match(prompt, /Missing:/);
    assert.doesNotMatch(prompt, /Missing: \$9/);
    assert.deepEqual(allowedTools, ['read_file']);
  });

  it('keeps ! lines literal and never executes a shell line', async () => {
    const marker = path.join(root, 'shell-ran.txt');
    let runCalls = 0;
    const out = await expandCommand(
      { body: `before\n  !touch ${marker}\n!echo $1 after` },
      'X',
      { root, run: async () => { runCalls += 1; return { code: 0, stdout: 'SHOULD-NOT-RUN', stderr: '' }; } }
    );
    assert.equal(runCalls, 0);
    await assert.rejects(fs.access(marker));
    assert.equal(out.prompt, `before\n  !touch ${marker}\n!echo X after`);
    assert.doesNotMatch(out.prompt, /SHOULD-NOT-RUN/);
  });

  it('treats an argument that looks like a shell line as text too', async () => {
    const marker = path.join(root, 'arg-shell.txt');
    const out = await expandCommand({ body: '!touch $1' }, marker, { root });
    await assert.rejects(fs.access(marker));
    assert.equal(out.prompt, `!touch ${marker}`);
  });

  it('explains a built-in clash and a plugin shadowing clearly', () => {
    assert.match(commandClashNote('plan', { reason: 'built-in', file: '/tmp/plan.md' }), /\/plan is reserved by a built-in command.*Rename \/tmp\/plan\.md/);
    assert.match(commandClashNote('review', { reason: 'shadowed', file: '/tmp/p.md' }), /was skipped because a user command/);
  });

  it('rejects /plan, /resume, /rewind and /status command files so built-ins win', async () => {
    const r = path.join(tmp, 'builtin-project');
    for (const name of ['plan', 'resume', 'rewind', 'status']) {
      await write(r, `.termux-code/commands/${name}.md`, `custom ${name} $ARGUMENTS\n`);
    }
    const { commands, rejected } = await loadCommands(r, { home: path.join(tmp, 'builtin-home'), reserved: ['plan', 'resume', 'rewind', 'status'] });
    assert.deepEqual(commands, []);
    assert.deepEqual(rejected.map((x) => [x.name, x.reason]).sort(), [
      ['plan', 'built-in'], ['resume', 'built-in'], ['rewind', 'built-in'], ['status', 'built-in'],
    ]);
    for (const x of rejected) assert.match(commandClashNote(x.name, x), /reserved by a built-in command/);
  });

  it('includes @files, refuses escapes, and marks missing files', async () => {
    await write(root, 'notes.txt', 'included body\n');
    await write(tmp, 'secret.txt', 'TOP SECRET\n');
    const out = await expandCommand(
      { body: 'Start\n@notes.txt\nmissing @nope.txt\nbad @../secret.txt\nabs @' + path.join(tmp, 'secret.txt') },
      '',
      { root }
    );
    assert.match(out.prompt, /included body/);
    assert.match(out.prompt, /missing \[missing file: nope\.txt\]/);
    assert.match(out.prompt, /bad \[blocked path: \.\.\/secret\.txt\]/);
    assert.match(out.prompt, /abs \[blocked path: /);
    assert.doesNotMatch(out.prompt, /TOP SECRET/);
  });

  it('caps a large included file and keeps going', async () => {
    await write(root, 'big.txt', 'x'.repeat(150 * 1024));
    const out = await expandCommand({ body: '@big.txt' }, '', { root });
    assert.match(out.prompt, /\[truncated: big\.txt\]/);
    assert.ok(out.prompt.length < 110 * 1024, `prompt length ${out.prompt.length}`);
  });

  it('never falls back to a real shell when no run function is injected', async () => {
    const marker = path.join(root, 'real-shell.txt');
    const out = await expandCommand({ body: `!touch ${marker}\nliteral $ARGUMENTS` }, 'ok', { root });
    await assert.rejects(fs.access(marker));
    assert.equal(out.prompt, `!touch ${marker}\nliteral ok`);
  });
});
