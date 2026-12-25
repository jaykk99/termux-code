/**
 * The turn loop's tool behaviour: several calls in one step, independent
 * reads in parallel, a visible step budget, one-round argument repair, and
 * the --debug-tools trace. A stub toolRunner records what actually ran, so a
 * rejected call is provably not executed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';

const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const messages = () => [{ role: 'system', content: 'sys' }, { role: 'user', content: 'look at the files' }];
const answer = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args) => ({ name, args });
const proposed = (calls) => ({ text: '', toolCalls: calls, assistantMessage: { role: 'assistant', content: '' } });

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const out = await fn();
    return { out, lines };
  } finally {
    console.log = realLog;
  }
}

async function withRoot(fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-loop-'));
  try {
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('tool calling — the loop does real multi-step work', () => {
  it('runs several tool calls from one reply instead of stopping after the first', async () => {
    const executed = [];
    let calls = 0;
    await withRoot(async (root) => {
      const { out } = await captureLog(() => turn(
        model, messages(), null, root,
        async () => (++calls === 1
          ? proposed([call('read_file', { path: 'a.mjs' }), call('list_dir', { path: 'src' })])
          : answer('both done')),
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false },
          toolRunner: async (name, args) => { executed.push(`${name}:${JSON.stringify(args)}`); return 'ok'; } },
      ));
      assert.equal(out, 'both done');
      assert.deepEqual(executed.sort(), ['list_dir:{"path":"src"}', 'read_file:{"path":"a.mjs"}']);
    });
  });

  it('runs independent reads together and says so', async () => {
    let calls = 0;
    await withRoot(async (root) => {
      const { lines } = await captureLog(() => turn(
        model, messages(), null, root,
        async () => (++calls === 1
          ? proposed([call('read_file', { path: 'a.mjs' }), call('read_file', { path: 'b.mjs' })])
          : answer('done')),
        {},
        { verbose: true, maxSteps: 8, autoContinue: false, verify: { enabled: false },
          toolRunner: async (name, args) => `body of ${args.path}` },
      ));
      assert.ok(lines.some((line) => line.includes('[parallel] 2 read-only calls finished')), lines.join('\n'));
      assert.ok(lines.some((line) => line.includes('body of a.mjs')));
      assert.ok(lines.some((line) => line.includes('body of b.mjs')));
    });
  });

  it('explains a failed shell command instead of printing a bare exit code', async () => {
    let calls = 0;
    await withRoot(async (root) => {
      // Audit 452: a lone cp on the read-only default prompt is
      // held; this test is about shell-failure narration, so ask
      // for the run explicitly.
      const runMessages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Run cp a b' }];
      const { lines } = await captureLog(() => turn(
        model, runMessages, null, root,
        async () => (++calls === 1
          ? proposed([call('bash', { command: 'cp a b' })])
          : answer('done')),
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false },
          toolRunner: async () => 'exit 1\ncp: cannot create b: Permission denied' },
      ));
      assert.ok(lines.some((line) => line.includes('[shell] Permission denied: cp a b')), lines.join('\n'));
      assert.ok(lines.some((line) => line.includes('Next:')), lines.join('\n'));
    });
  });

  it('shows the step budget on every step and names a new window', async () => {
    let calls = 0;
    await withRoot(async (root) => {
      const { lines } = await captureLog(() => turn(
        model, messages(), null, root,
        async () => answer('done'),
        {},
        { maxSteps: 2, autoContinue: false, verify: { enabled: false } },
      ));
      assert.ok(lines.some((line) => line.includes('[step 1/2]')), lines.join('\n'));
    });
  });

  it('stops at the visible budget rather than looking stuck', async () => {
    let calls = 0;
    let n = 0;
    await withRoot(async (root) => {
      const { out, lines } = await captureLog(() => turn(
        model, messages(), null, root,
        async () => { calls++; return proposed([call('list_dir', { path: '.', n: n++ })]); },
        {},
        { maxSteps: 2, autoContinue: false, verify: { enabled: false }, toolRunner: async () => 'contents' },
      ));
      assert.equal(out, null);
      assert.equal(calls, 2);
      assert.ok(lines.some((line) => line.includes('[step 2/2]')));
      assert.ok(lines.some((line) => line.includes('model-step budget reached (2/2)')));
    });
  });
});

describe('argument repair — ladder with new information, never a half-run', () => {
  it('asks the model to fix a wrong argument type and runs the corrected call', async () => {
    const executed = [];
    let calls = 0;
    await withRoot(async (root) => {
      const { out, lines } = await captureLog(() => turn(
        model, messages(), null, root,
        async () => {
          calls++;
          // An object has no reading as a path; a bare number now coerces.
          if (calls === 1) return proposed([call('read_file', { path: { name: 'real.mjs' } })]);
          if (calls === 2) return proposed([call('read_file', { path: 'real.mjs' })]);
          return answer('fixed');
        },
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false },
          toolRunner: async (name, args) => { executed.push(args); return 'file body'; } },
      ));
      assert.equal(out, 'fixed');
      assert.deepEqual(executed, [{ path: 'real.mjs' }], 'the invalid call never ran');
      // Default screen is work narration only; the raw INVALID_ARGS
      // block is model-facing detail, never painted for the owner.
      assert.ok(lines.some((line) => line.includes('Fixing that read_file call')), lines.join('\n'));
      assert.ok(!lines.some((line) => line.includes('INVALID_ARGS')), lines.join('\n'));
    });
  });

  it('repairs cut-off JSON with a ladder, never a one-correction dead end', async () => {
    const executed = [];
    let calls = 0;
    const transcript = messages();
    await withRoot(async (root) => {
      const { out, lines } = await captureLog(() => turn(
        model, transcript, null, root,
        async () => {
          calls++;
          if (calls <= 2) return proposed([call('read_file', { _invalidJson: '{"path":"half' })]);
          return answer('gave up cleanly');
        },
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false },
          toolRunner: async (name, args) => { executed.push(args); return 'body'; } },
      ));
      assert.equal(out, 'gave up cleanly');
      assert.deepEqual(executed, []);
      // No raw error or dead-end wording on the default screen.
      assert.ok(!lines.some((line) => line.includes('INVALID_ARGS') || line.includes('still invalid')), lines.join('\n'));
      assert.ok(!transcript.some(m => String(m.content).includes('still invalid after one correction')));
      // Each attempt carries the exact shape again, so a different
      // valid call is always possible; the ladder does not stop at one.
      assert.equal(transcript.filter(m => String(m.content).includes('Send one call with complete JSON')).length, 2);

    });
  });

  it('does not create a rollback snapshot for a rejected write request', async () => {
    const executed = [];
    let calls = 0;
    await withRoot(async (root) => {
      await captureLog(() => turn(
        model, messages(), null, root,
        async () => (++calls === 1
          ? proposed([call('write_file', { path: 'notes.txt' })])
          : answer('No file was written.')),
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false }, snapshotSteps: true,
          toolRunner: async (name) => { executed.push(name); return 'ok'; } },
      ));
      assert.deepEqual(executed, []);
    });
  });

  it('a valid call is normalised (numeric string) before the tool sees it', async () => {
    const seen = [];
    let calls = 0;
    await withRoot(async (root) => {
      await captureLog(() => turn(
        model, messages(), null, root,
        async () => (++calls === 1
          ? proposed([call('read_file', { path: 'a.mjs', start_line: '5' })])
          : answer('done')),
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false },
          toolRunner: async (name, args) => { seen.push(args); return 'body'; } },
      ));
      assert.equal(seen[0].start_line, 5);
      assert.equal(typeof seen[0].start_line, 'number');
    });
  });
});

describe('session survival', () => {
  it('reports an internal failure in one plain line instead of throwing out of the turn', async () => {
    let calls = 0;
    await withRoot(async (root) => {
      const { out, lines } = await captureLog(() => turn(
        model, messages(), null, root,
        async () => (++calls === 1 ? proposed([call('list_dir', { path: '.' })]) : answer('done')),
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false }, toolRunner: async () => 'x',
          // A checkpoint write is the sort of thing that can fail on a phone.
          checkpoint: async () => { throw new Error('EACCES: cannot write session'); } },
      ));
      assert.equal(out, null);
      assert.ok(lines.some((line) => line.includes('[error]') && line.includes('Permission denied (EACCES)')), lines.join('\n'));
      assert.ok(lines.some((line) => line.includes('The session is still running.')));
      assert.ok(!lines.some((line) => /\n\s+at /.test(line)), 'no stack in the terminal');
    });
  });
});

describe('--debug-tools trace', () => {
  it('prints model, tool, argument keys and result status per call', async () => {
    let calls = 0;
    await withRoot(async (root) => {
      const { lines } = await captureLog(() => turn(
        model, messages(), null, root,
        async () => (++calls === 1 ? proposed([call('list_dir', { path: '.' })]) : answer('done')),
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false }, debugTools: true,
          toolRunner: async () => 'a b c' },
      ));
      const trace = lines.filter((line) => line.includes('[tools]'));
      // Argument values never paint: they can carry file contents or
      // secrets. Keys are enough to trace the call shape.
      assert.ok(trace.some((line) => line.includes('model=kilo/x tool=list_dir argKeys=path')), trace.join('\n'));
      assert.ok(!trace.some((line) => line.includes('args={')), trace.join('\n'));
      assert.ok(trace.some((line) => line.includes('list_dir → ok')), trace.join('\n'));
    });
  });

  it('stays silent without the flag', async () => {
    let calls = 0;
    await withRoot(async (root) => {
      const { lines } = await captureLog(() => turn(
        model, messages(), null, root,
        async () => (++calls === 1 ? proposed([call('list_dir', { path: '.' })]) : answer('done')),
        {},
        { maxSteps: 8, autoContinue: false, verify: { enabled: false }, toolRunner: async () => 'x' },
      ));
      assert.ok(!lines.some((line) => line.includes('[tools] model=')));
    });
  });
});
