/**
 * The real-model quality controls, exercised through the actual turn loop
 * with real local tools and a scripted completion sequence. No provider.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { turn } from '../bin/termux-code.mjs';

const MODEL = { id: 'mock', provider: 'mock', auth: 'none' };
const RL = { closed: false, question: (_q, cb) => cb('y') };
const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-quality-'));

function call(id, name, args) {
  return {
    text: '',
    toolCalls: [{ id, name, args }],
    assistantMessage: {
      role: 'assistant', content: null,
      tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    },
  };
}
const done = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const plan = (items) => call('p', 'todo', { action: 'write', items });

async function drive(root, prompt, replies) {
  const messages = [
    { role: 'system', content: 's' },
    { role: 'user', content: prompt },
  ];
  let i = 0;
  const log = console.log;
  console.log = () => {};
  let answer;
  try {
    answer = await turn(MODEL, messages, RL, root, async () => replies[i++] ?? done('fallback'), {}, {
      verify: { enabled: false },
      qualityGates: true,
      // These quality tests script a fixed reply list; cap continuation slices
      // so the new hard-ceiling-only auto-continue rule cannot flood context.
      maxAutoContinuations: 2,
      maxAutoContinuationsHard: 2,
    });
  } finally {
    console.log = log;
  }
  return { answer, messages };
}

const toolText = (messages) => messages.filter((m) => m.role === 'tool').map((m) => String(m.content));

test('a first change without a todo plan runs and carries the plan nudge', async () => {
  const root = await tmp();
  try {
    const { answer, messages } = await drive(root, 'create a script file app.js that fixes the parser', [
      call('w1', 'write_file', { path: 'app.js', content: 'console.log(1);\n' }),
      plan(['Inspect the parser', 'Write app.js', 'Run it']),
      call('w2', 'write_file', { path: 'app.js', content: 'console.log(2);\n' }),
      done('done'),
      done('done final'),
    ]);
    // Syntax-only is not verification: the open plan/check keeps the turn
    // from concluding verified even after the final reply.
    assert.equal(answer, null);
    const contents = toolText(messages);
    assert.ok(contents.some((c) => /\[Plan\] Before changing anything/.test(c)), 'the nudge rides on the write result');
    assert.equal(await readFile(path.join(root, 'app.js'), 'utf8'), 'console.log(2);\n', 'writes run; the gate no longer confiscates the first change');
    assert.ok(messages.some((m) => m.role === 'user' && /no verification has passed/.test(String(m.content))), 'artifact finish required a check');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a final claim after a failed tool gets the real error back and a different-approach instruction', async () => {
  const root = await tmp();
  try {
    const { messages } = await drive(root, 'create a script file app.js that fixes the parser', [
      plan(['Reproduce the failure', 'Fix it', 'Verify it']),
      call('b1', 'bash', { command: `node -e "console.error('BOOM');process.exit(3)"` }),
      done('Everything works now.'),
      call('w1', 'write_file', { path: 'app.js', content: 'console.log(1);\n' }),
      done('done'),
      done('done final'),
    ]);
    const retry = messages.filter((m) => m.role === 'user' && /failed and you have not recovered/.test(String(m.content)));
    assert.equal(retry.length, 1);
    assert.match(String(retry[0].content), /BOOM/);
    assert.match(String(retry[0].content), /different approach/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('feeds the model a specific recovery step after a rejected shell flag', async () => {
  const root = await tmp();
  try {
    // Audit 452: lone unknown shell on a read ask is held; ask to run it.
    const { messages } = await drive(root, 'Run the command and inspect the output', [
      call('b1', 'bash', {command: `node -e "console.error('unknown flag: --asset');process.exit(2)"`}),
      done('Everything works now.'),
      done('The command did not accept the flag.'),
    ]);
    const nudge = messages.find(m => m.role === 'user' && /failed and you have not recovered/.test(String(m.content)));
    assert.match(nudge?.content ?? '', /check the exact subcommand.*--help/i);
    assert.match(nudge.content, /remove or replace --asset/i);
  } finally { await rm(root, {recursive:true,force:true}); }
});

test('the same file read twice carries a you-have-already-seen-this note', async () => {
  const root = await tmp();
  try {
    await import('node:fs/promises').then((fs) => fs.writeFile(path.join(root, 'a.txt'), 'alpha\n'));
    const { messages } = await drive(root, 'inspect the notes and tell me what they say', [
      call('r1', 'read_file', { path: 'a.txt' }),
      call('r2', 'read_file', { path: 'a.txt' }),
      done('alpha'),
    ]);
    const reads = toolText(messages).filter((c) => c.includes('alpha'));
    assert.equal(reads.length, 2);
    assert.match(reads[1], /already seen this file/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('editing another file does not clear the already-read note', async () => {
  const root = await tmp();
  try {
    const fs = await import('node:fs/promises');
    await fs.writeFile(path.join(root, 'a.txt'), 'alpha\n');
    await fs.writeFile(path.join(root, 'b.txt'), 'beta\n');
    const { messages } = await drive(root, 'inspect the notes and update b', [
      call('r1', 'read_file', { path: 'a.txt' }),
      call('w1', 'write_file', { path: 'b.txt', content: 'beta2\n' }),
      call('r2', 'read_file', { path: 'a.txt' }),
      done('alpha'),
    ]);
    const reads = toolText(messages).filter((c) => c.includes('alpha'));
    assert.match(reads[1], /already seen this file/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('three one-file reads trigger the parallel-reads nudge once', async () => {
  const root = await tmp();
  try {
    const fs = await import('node:fs/promises');
    for (const n of ['a.txt', 'b.txt', 'c.txt']) await fs.writeFile(path.join(root, n), n + '\n');
    const { messages } = await drive(root, 'inspect these notes and summarize them', [
      call('r1', 'read_file', { path: 'a.txt' }),
      call('r2', 'read_file', { path: 'b.txt' }),
      call('r3', 'read_file', { path: 'c.txt' }),
      done('a, b, c'),
    ]);
    const joined = toolText(messages).join('\n');
    assert.equal((joined.match(/Several independent files are being read/g) || []).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a single huge write is refused before disk; a chunked write then succeeds', async () => {
  const root = await tmp();
  try {
    const body = 'x'.repeat(30_000);
    const { messages } = await drive(root, 'create a script file big.txt and fill it', [
      plan(['Write a skeleton', 'Add the rest in chunks', 'Verify the file']),
      call('w1', 'write_file', { path: 'big.txt', content: body }),
      call('w2', 'write_file', { path: 'big.txt', content: 'skeleton\n' }),
      done('saved'),
      done('saved final'),
    ]);
    const contents = toolText(messages).join('\n');
    assert.match(contents, /Large write refused: 30000 characters/);
    assert.match(contents, /append_file each next chunk/);
    assert.equal(await readFile(path.join(root, 'big.txt'), 'utf8'), 'skeleton\n', 'the oversized write never reached disk');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the plan gate lets the first write run and rides the nudge on its result', async () => {
  const root = await tmp();
  try {
    const { messages } = await drive(root, 'create a script file app.js that fixes the parser', [
      call('w1', 'write_file', { path: 'app.js', content: 'console.log(1);\n' }),
      plan(['Inspect', 'Write app.js', 'Run it']),
      call('w2', 'write_file', { path: 'app.js', content: 'console.log(2);\n' }),
      done('done'),
      done('done final'),
    ]);
    const notRun = toolText(messages).filter((c) => /^Not run: record a plan/.test(c));
    assert.equal(notRun.length, 0, 'no call is confiscated by the plan gate');
    assert.ok(toolText(messages).some((c) => /\[Plan\] Before changing anything/.test(c)),
      'the plan nudge rides on the write result');
    assert.equal(await readFile(path.join(root, 'app.js'), 'utf8'), 'console.log(2);\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a write after earlier reads still needs a plan', async () => {
  const root = await tmp();
  try {
    const fs = await import('node:fs/promises');
    await fs.writeFile(path.join(root, 'a.txt'), 'alpha\n');
    const { messages } = await drive(root, 'create a script file app.js that fixes the parser', [
      call('r1', 'read_file', { path: 'a.txt' }),
      call('w1', 'write_file', { path: 'app.js', content: 'console.log(1);\n' }),
      plan(['Read a.txt', 'Write app.js', 'Run it']),
      call('w2', 'write_file', { path: 'app.js', content: 'console.log(2);\n' }),
      done('done'),
      done('done final'),
    ]);
    assert.equal(await readFile(path.join(root, 'app.js'), 'utf8'), 'console.log(2);\n');
    assert.ok(toolText(messages).some((c) => /\[Plan\] Before changing anything/.test(c)),
      'plan nudge delivered with the write result, write not dropped');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a policy refusal does not trigger the different-approach retry nudge', async () => {
  const root = await tmp();
  try {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'run a shell command' }];
    const replies = [call('b1', 'bash', { command: 'echo nope' }), done('could not run it')];
    let i = 0;
    const log = console.log;
    console.log = () => {};
    try {
      await turn(MODEL, messages, RL, root, async () => replies[i++] ?? done('fallback'), {}, {
        verify: { enabled: false },
        qualityGates: true,
        allowedTools: ['read_file'],
        agentName: 'reviewer',
      });
    } finally { console.log = log; }
    assert.ok(toolText(messages).some((c) => /not available to subagent/.test(c)));
    assert.equal(messages.filter((m) => m.role === 'user' && /failed and you have not recovered/.test(String(m.content))).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('missing dependency recovery requests only a verified package through normal approval', async () => {
  const {retryDifferentApproach} = await import('../lib/turn-quality.mjs');
  const note = binary => retryDifferentApproach({
    name: 'bash', result: `exit 127\n/data/data/com.termux/files/usr/bin/sh: 1: ${binary}: not found`,
  });
  assert.match(note('rg'), /run `pkg install -y ripgrep` yourself/);
  assert.match(note('rg'), /command -v rg.*again/);
  assert.match(note('solana-keygen'), /do not guess a package or installer/);
  assert.doesNotMatch(note('solana-keygen'), /pkg install/);
  assert.doesNotMatch(note('unknown-app'), /pkg install/);
});

describe('retryDifferentApproach() — escalating nudge (Claude-parity audit gap 3)', () => {
  const missingFile = {
    name: 'edit_file',
    args: { path: 'src/missing.js', old_string: 'x', new_string: 'y' },
    result: 'src/missing.js does not exist. Use write_file to create it.',
  };

  test('attempt 1 renders the original generic nudge, unchanged', async () => {
    const { retryDifferentApproach, MAX_RETRY_NUDGES } = await import('../lib/turn-quality.mjs');
    assert.equal(MAX_RETRY_NUDGES, 3);
    const note = retryDifferentApproach(missingFile);
    assert.match(note, /failed and you have not recovered/);
    assert.match(note, /different approach/);
    assert.doesNotMatch(note, /The failing call was/);
    assert.doesNotMatch(note, /Most likely fix/);
    assert.equal(note, retryDifferentApproach(missingFile, { attempt: 1 }), 'attempt 1 is the default rendering');
  });

  test('attempt 2 names the exact failing call and suggests the fix', async () => {
    const { retryDifferentApproach } = await import('../lib/turn-quality.mjs');
    const note = retryDifferentApproach(missingFile, { attempt: 2 });
    assert.match(note, /The failing call was edit_file\("src\/missing\.js"\)/);
    assert.match(note, /Most likely fix: Try write_file instead/);
    assert.match(note, /different approach/);
  });

  test('attempt 2 diagnoses a grep with no results', async () => {
    const { retryDifferentApproach } = await import('../lib/turn-quality.mjs');
    const note = retryDifferentApproach(
      { name: 'grep', args: { pattern: 'zzz' }, result: 'No matches.' },
      { attempt: 2 },
    );
    assert.match(note, /The failing call was grep\("zzz"\)/);
    assert.match(note, /Most likely fix: Try glob/);
  });

  test('attempt 3 says not to repeat a failed approach', async () => {
    const { retryDifferentApproach } = await import('../lib/turn-quality.mjs');
    const note = retryDifferentApproach(missingFile, { attempt: 3 });
    assert.match(note, /This is attempt 3 on the same failure/);
    assert.match(note, /Do not repeat any approach that already failed/);
    assert.match(note, /Most likely fix: Try write_file instead/);
  });

  test('an unclassifiable failure escalates without inventing a fix', async () => {
    const { retryDifferentApproach } = await import('../lib/turn-quality.mjs');
    const note = retryDifferentApproach(
      { name: 'bash', args: { command: 'make' }, result: 'exit 2' },
      { attempt: 2 },
    );
    assert.match(note, /The failing call was bash\("make"\)/);
    assert.doesNotMatch(note, /Most likely fix/);
  });
});
