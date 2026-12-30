/**
 * Round 28 regression tests:
 * 1. A step that writes source/test code runs the detected test command once
 *    and gives the next step pass/fail counts, first failing test, actual and
 *    expected, and the top of the output.
 * 2. A slow test run reports "test run timed out" and the loop continues.
 * 3. No test command does not invent one; the model is told "no test command
 *    yet" once.
 * 4. A build task prints a plain "Done means" line at the start.
 * 5. In-loop feedback does not by itself mark the run verified.
 * 6. In-loop runs and failures are recorded in metrics and the report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { formatInLoopFeedback, parseActualExpected, buildDoneMeansLine } from '../lib/inloop-tests.mjs';
import { completionState } from '../lib/completion-state.mjs';

const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const MODEL = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };

async function withSandbox(fn) {
  const oldHome = process.env.HOME;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'r28-home-'));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r28-ws-'));
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  process.env.HOME = home;
  const oldEndpoint = process.env.VENICE_GUEST_ENDPOINT;
  process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
  try { return await fn({ root, home }); } finally {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    if (oldEndpoint === undefined) delete process.env.VENICE_GUEST_ENDPOINT; else process.env.VENICE_GUEST_ENDPOINT = oldEndpoint;
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

function runTurn(root, prompt, replies, metrics, extraAgent = {}, extraMessages = []) {
  const seen = [];
  let calls = 0;
  const thread = [{ role: 'system', content: 'sys' }, ...extraMessages, { role: 'user', content: prompt }];
  const complete = async () => {
    seen.push(thread.map((m) => ({ role: m.role, content: String(m.content ?? '') })));
    calls += 1;
    return replies[Math.min(calls - 1, replies.length - 1)];
  };
  return {
    seen,
    get calls() { return calls; },
    done: turn(MODEL, thread, null, root, complete, {}, {
      metrics, qualityGates: true, autoContinue: false, maxSteps: 8,
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      ...extraAgent,
    }),
  };
}

test('round28 in-loop: failing feedback puts first failing test, actual/expected and counts in the next step', { timeout: 20_000 }, async () => {
  await withSandbox(async ({ root }) => {
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.mkdir(path.join(root, 'tests'), { recursive: true });
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
    await fs.writeFile(path.join(root, 'tests/app.test.mjs'),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/app.mjs';\ntest('adds numbers', () => assert.equal(add(1, 2), 3));\n");
    const metrics = {};
    const replies = [
      call('write_file', { path: 'src/app.mjs', content: 'export function add(a, b) { return 2; }\n' }),
      plain('I will fix it next.'),
    ];
    const run = runTurn(root, 'Build a small add module with tests that pass.', replies, metrics, {
      verify: { enabled: true, command: 'node --test' },
    });
    const answer = await run.done;
    assert.ok(run.calls >= 2, 'the loop continues to the next model step after feedback');
    const secondPrompt = run.seen[1].map((m) => `${m.role}:${m.content}`).join('\n');
    assert.match(secondPrompt, /\[In-loop tests\] node --test failed: 1 tests, 0 pass, 1 fail/);
    assert.match(secondPrompt, /First failing test: adds numbers/);
    assert.match(secondPrompt, /actual=2/);
    assert.match(secondPrompt, /expected=3/);
    assert.match(secondPrompt, /Output top:/);
    assert.equal(metrics.inLoopTestRuns, 1);
    assert.equal(metrics.inLoopTestFailures, 1);
    assert.equal(metrics.inLoopTestLast?.failingTest, 'adds numbers');
    assert.notEqual(completionState(metrics).state, 'verified', 'in-loop feedback does not verify the run');
    assert.ok(answer !== undefined);
  });
});

test('round28 in-loop: runs at most once per step when one reply writes source and test', { timeout: 20_000 }, async () => {
  await withSandbox(async ({ root }) => {
    await fs.mkdir(path.join(root, 'tests'), { recursive: true });
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
    await fs.writeFile(path.join(root, 'tests/one.test.mjs'),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { value } from '../src/a.mjs';\ntest('value is 2', () => assert.equal(value, 2));\n");
    const metrics = {};
    const replies = [
      { text: '', toolCalls: [
        { name: 'write_file', args: { path: 'src/a.mjs', content: 'export const value = 1;\n' } },
        { name: 'write_file', args: { path: 'tests/more.test.mjs', content: "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.equal(1, 1));\n" } },
      ], assistantMessage: { role: 'assistant', content: '' } },
      plain('Need one fix.'),
    ];
    const run = runTurn(root, 'Build src/a.mjs and tests that pass.', replies, metrics, {
      verify: { enabled: true, command: 'node --test' },
    });
    await run.done;
    assert.equal(metrics.inLoopTestRuns, 1, 'one test run for the whole step');
    assert.equal(metrics.inLoopTestFailures, 1);
  });
});

test('round28 in-loop: a slow test run reports test run timed out and the loop continues quickly', { timeout: 15_000 }, async () => {
  await withSandbox(async ({ root }) => {
    await fs.mkdir(path.join(root, 'tests'), { recursive: true });
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node slow.mjs' } }));
    await fs.writeFile(path.join(root, 'slow.mjs'), "setTimeout(() => {}, 20000);\n");
    await fs.writeFile(path.join(root, 'tests/placeholder.test.mjs'), '// marker test file\n');
    const metrics = {};
    const replies = [
      call('write_file', { path: 'src/a.mjs', content: 'export const a = 1;\n' }),
      plain('Timed out, moving on.'),
    ];
    const started = Date.now();
    const run = runTurn(root, 'Build src/a.mjs and tests that pass.', replies, metrics, {
      verify: { enabled: true, command: 'npm test' },
      inLoopTestTimeoutMs: 200,
    });
    await run.done;
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 6000, `slow suite did not block the loop (${elapsed}ms)`);
    const secondPrompt = run.seen[1].map((m) => `${m.role}:${m.content}`).join('\n');
    assert.match(secondPrompt, /test run timed out/);
    assert.equal(metrics.inLoopTestRuns, 1);
    assert.equal(metrics.inLoopTestFailures, 1);
    assert.equal(metrics.inLoopTestLast?.timedOut, true);
  });
});

test('round28 in-loop: no test command is not invented and says no test command yet once', { timeout: 15_000 }, async () => {
  await withSandbox(async ({ root }) => {
    const metrics = {};
    const replies = [
      call('write_file', { path: 'src/a.mjs', content: 'export const a = 1;\n' }),
      call('write_file', { path: 'src/b.mjs', content: 'export const b = 2;\n' }),
      plain('Stopped.'),
    ];
    const run = runTurn(root, 'Build src/a.mjs and src/b.mjs with tests that pass.', replies, metrics, {
      verify: { enabled: true },
    });
    await run.done;
    const all = run.seen.map((msgs) => msgs.map((m) => m.content).join('\n')).join('\n---\n');
    assert.match(all, /no test command yet/);
    const occurrences = (all.match(/no test command yet/g) || []).length;
    assert.ok(occurrences >= 1, 'model was told no test command yet');
    // The note is injected once; the same message may be re-sent in the
    // transcript on later calls, so check the unique user note count.
    const notes = new Set();
    for (const msgs of run.seen) for (const m of msgs) if (m.role === 'user' && m.content.includes('no test command yet')) notes.add(m.content);
    assert.equal(notes.size, 1, 'one no-test-command note');
    assert.equal(Number(metrics.inLoopTestRuns ?? 0), 0);
    assert.equal(metrics.inLoopNoTestCommand, true);
  });
});

test('round28 done means: a build task starts with one plain line naming files, test command and passing tests', { timeout: 15_000 }, async () => {
  await withSandbox(async ({ root }) => {
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.mkdir(path.join(root, 'tests'), { recursive: true });
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
    await fs.writeFile(path.join(root, 'tests/a.test.mjs'), '// marker\n');
    const metrics = {};
    const logs = [];
    const oldLog = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    let run;
    try {
      run = runTurn(root, 'Build src/a.mjs and tests/a.test.mjs with node --test; tests must pass.', [plain('Done.')], metrics, {
        verify: { enabled: true, command: 'node --test' },
      });
      await run.done;
    } finally { console.log = oldLog; }
    const firstSystem = run.seen[0].find((m) => m.role === 'system')?.content || '';
    assert.match(firstSystem, /Done means:/);
    assert.match(firstSystem, /src\/a\.mjs/);
    assert.match(firstSystem, /tests\/a\.test\.mjs/);
    assert.match(firstSystem, /test command: node --test/);
    assert.match(firstSystem, /tests must pass\./);
    assert.ok(logs.some((l) => /Done means:/.test(l)), 'the plain line is printed at the start');
    assert.equal(metrics.buildDoneMeans, buildDoneMeansLine({
      request: 'Build src/a.mjs and tests/a.test.mjs with node --test; tests must pass.',
      files: ['src/a.mjs', 'tests/a.test.mjs'], command: 'node --test',
    }));
  });
});

test('round28 in-loop: passing feedback does not by itself mark the run verified', { timeout: 15_000 }, async () => {
  await withSandbox(async ({ root }) => {
    await fs.mkdir(path.join(root, 'tests'), { recursive: true });
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
    await fs.writeFile(path.join(root, 'tests/a.test.mjs'),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { a } from '../src/a.mjs';\ntest('a is 1', () => assert.equal(a, 1));\n");
    const metrics = {};
    const replies = [
      call('write_file', { path: 'src/a.mjs', content: 'export const a = 1;\n' }),
      plain('Finished.'),
    ];
    let verificationAtSecondCall = null;
    let stateAtSecondCall = null;
    let calls = 0;
    const seen = [];
    const thread = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Build src/a.mjs and tests that pass.' },
    ];
    await turn(MODEL, thread, null, root, async () => {
      calls += 1;
      seen.push(thread.map((m) => ({ role: m.role, content: String(m.content ?? '') })));
      if (calls === 2) { verificationAtSecondCall = metrics.verification; stateAtSecondCall = completionState(metrics).state; }
      return replies[Math.min(calls - 1, replies.length - 1)];
    }, {}, {
      metrics, qualityGates: true, autoContinue: false, maxSteps: 6,
      verify: { enabled: false },
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    });
    assert.equal(calls, 2);
    const secondPrompt = seen[1].map((m) => `${m.role}:${m.content}`).join('\n');
    assert.match(secondPrompt, /\[In-loop tests\] (?:node --test|npm test) passed: 1 tests, 1 pass, 0 fail/);
    assert.equal(metrics.inLoopTestRuns, 1);
    assert.equal(Number(metrics.inLoopTestFailures ?? 0), 0);
    assert.notEqual(verificationAtSecondCall, 'passed', 'in-loop feedback did not set verification');
    assert.notEqual(stateAtSecondCall, 'verified', 'in-loop pass feedback alone did not make state verified');
  });
});

test('round28 feedback format: excerpt helper keeps actual/expected and test run timed out', () => {
  const out = formatInLoopFeedback({
    command: 'node --test',
    exitCode: 1,
    output: 'exit 1\nℹ tests 1\nℹ pass 0\nℹ fail 1\n✖ adds numbers (1ms)\n  AssertionError: 2 !== 3\n    actual: 2,\n    expected: 3,\n  top line\n',
  });
  assert.match(out, /^\[In-loop tests\] node --test failed: 1 tests, 0 pass, 1 fail\./);
  assert.match(out, /First failing test: adds numbers/);
  assert.match(out, /actual=2, expected=3/);
  assert.match(out, /Output top:/);
  assert.deepEqual(parseActualExpected('actual: 2,\nexpected: 3,'), { actual: '2', expected: '3' });
  assert.match(formatInLoopFeedback({ command: 'npm test', timedOut: true, timeoutMs: 500 }), /test run timed out/);
});
