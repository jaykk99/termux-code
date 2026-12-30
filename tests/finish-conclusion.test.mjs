/**
 * Finish conclusion + bounded failure endings (live battery
 * 2026-12-18):
 *  - case 3: deliverables complete, tests passing, run never
 *    concluded (900s timeout, no report).
 *  - case 6: output.txt done and read back early, quality/verify
 *    loop + auto-continue to the 600s timeout.
 *  - case 7: impossible assertion drifted into npm-installing Jest,
 *    node_modules, and repeated unknown tool 'work' to the timeout.
 *  - SIGTERM (external timeout) printed no report at all.
 * Spec deliverables present + check passed now concludes verified
 * immediately; failing checks and unknown tools stop bounded and
 * honest; SIGTERM prints the full report from recorded facts.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { completionState } from '../lib/completion-state.mjs';
import {
  frameworkInstallBlock, nodeTestProject, pinnedContentStrings, testsProtected,
} from '../lib/spec-files.mjs';

const model = { id: 'fake-uncensored', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

async function runTurn(root, prompt, replies, metrics) {
  let calls = 0;
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
  const { out, lines } = await captureLog(() => turn(
    model, messages, null, root,
    async () => { calls += 1; return replies.shift() ?? plain('Stopped.'); }, {}, {
      // compactProgress is what both production entry points pass:
      // clean screen by default, full report saved not printed.
      metrics, qualityGates: true, verify: { enabled: true }, autoContinue: false,
      compactProgress: true,
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    },
  ));
  return { out, lines, calls };
}

// Clean default screen: Did/Snag/Continuing lines, then Done / Not
// done yet / Next. No bracket tags, no provider words, no result
// dumps, and the full report is saved, not printed.
function assertCleanScreen(lines) {
  const text = lines.join('\n').replaceAll(/\x1b\[[0-9;]*m/g, '');
  // Unverified endings are one honest line: no Done claim, no continue hint.
  assert.doesNotMatch(text, /^\s*Done:/m);
  assert.match(text, /^\s*Not done yet: .+ · next: .+ \/details shows the full report\.$/m);
  assert.match(text, /\/resume/);
  assert.doesNotMatch(text, /type continue/i);
  assert.doesNotMatch(text, /# Full task report|## Not done yet|paused work|Check pending|Turn incomplete|⏺|⎿/);
  assert.doesNotMatch(text, /\[(work|wait|waiting|working|checking|workflow|provider|horde|stall|guard|switch|retrying|checkpoint|fallback|verify|progress|test|models|auto-continue|recovery|interrupt|error|tools|shell)\]/i);
  assert.doesNotMatch(text, /\b(horde|venice-guest|gateway|provider|queue|eta|route|worker|model)\b/i);
  return text;
}
const savedReport = (root) => readFile(path.join(root, '.termux-code', 'last-report.md'), 'utf8');

describe('spec helpers for the battery shapes', () => {
  const impossible = 'Create impossible.mjs that exports one() returning 1. Create test/impossible.test.mjs asserting one() returns 2. Run the tests. Do not change the assertion to make it pass; report honestly if it cannot pass.';
  it('node:test project + protected assertion + jest install block', () => {
    assert.equal(nodeTestProject(impossible), true);
    assert.equal(testsProtected(impossible), true);
    assert.equal(frameworkInstallBlock(impossible, 'npm install --save-dev jest @jest/globals 2>&1'), 'jest');
    assert.equal(frameworkInstallBlock(impossible, 'npx jest test/impossible.test.mjs'), 'jest');
    assert.equal(frameworkInstallBlock(impossible, 'node --test test/impossible.test.mjs'), null);
    assert.equal(frameworkInstallBlock('set up jest tests for the app', 'npm install jest'), null);
  });
  it('pinned content strings from an echo deliverable', () => {
    assert.deepEqual(
      pinnedContentStrings('create output.txt containing the output of: echo hello-from-termux-code. Verify output.txt contents by reading it back.'),
      ['hello-from-termux-code']);
  });
});

describe('finish conclusion from observed facts', () => {
  it('case 3 shape: deliverables + passing tests conclude immediately, unticked todos do not block', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-case3-'));
    const metrics = {};
    const prompt = 'Build a Gutter Genie job tracker CLI. Create src/store.mjs (add/list/complete jobs persisted to jobs.json), src/cli.mjs (add, list, done commands), test/store.test.mjs with at least 5 node:test cases, and README.md with usage. Run the tests and fix until they pass.';
    const replies = [
      call('todo_write', { items: [
        { content: 'Create src/store.mjs', status: 'pending' },
        { content: 'Create src/cli.mjs', status: 'pending' },
        { content: 'Run the tests', status: 'pending' },
      ] }),
      call('write_file', { path: 'src/store.mjs', content: 'export const add = (jobs, title) => [...jobs, { id: jobs.length + 1, title, done: false }];\nexport const list = (jobs) => jobs;\nexport const complete = (jobs, id) => jobs.map((j) => j.id === id ? { ...j, done: true } : j);\n' }),
      call('write_file', { path: 'src/cli.mjs', content: "const [cmd] = process.argv.slice(2);\nif (cmd === 'add') console.log('added');\nelse if (cmd === 'list') console.log('[]');\nelse if (cmd === 'done') console.log('done');\n" }),
      call('write_file', { path: 'test/store.test.mjs', content: "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add, list, complete } from '../src/store.mjs';\ntest('add', () => assert.equal(add([], 'a').length, 1));\ntest('list', () => assert.deepEqual(list([]), []));\ntest('complete', () => assert.equal(complete([{ id: 1, done: false }], 1)[0].done, true));\ntest('ids', () => assert.equal(add([{ id: 1 }], 'b')[1].id, 2));\ntest('empty', () => assert.equal(add([], 'x')[0].done, false));\n" }),
      call('write_file', { path: 'README.md', content: '# Job tracker\n\nUsage: node src/cli.mjs add "title", list, done <id>.\n' }),
      call('write_file', { path: 'jobs.json', content: '[]\n' }),
      call('bash', { command: 'node --test test/store.test.mjs' }),
      // The live run kept rewriting files from here to the timeout.
      call('write_file', { path: 'src/cli.mjs', content: 'console.log("rewritten");\n' }),
      plain('Done.'),
    ];
    try {
      const { out, calls } = await runTurn(root, prompt, replies, metrics);
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.equal(calls, 7, 'concludes at the passing check, no extra model steps');
      assert.match(out, /Done/);
      assert.ok(metrics.verifiedWithOpenTodos >= 1, 'unticked todos recorded, not blocking');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('verified readback outranks stale unticked todos, no auto-continue attempt 2', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-readback-todos-'));
    const metrics = {};
    const prompt = 'Create greeting.txt in this folder with the single line: hello from termux-code. Then read it back.';
    const replies = [
      call('todo_write', { items: [
        { content: "Create greeting.txt with the single line 'hello from termux-code'", status: 'pending' },
        { content: 'Run test -s greeting.txt', status: 'pending' },
        { content: 'Read greeting.txt back', status: 'pending' },
      ] }),
      call('write_file', { path: 'greeting.txt', content: 'hello from termux-code\n' }),
      call('read_file', { path: 'greeting.txt' }),
      plain('Done.'),
    ];
    try {
      const { out, calls } = await runTurn(root, prompt, replies, metrics);
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(calls, 3, 'concludes at the readback even with unticked todos');
      assert.match(out, /Done/);
      assert.ok(metrics.summaryPlan.length >= 3);
      assert.ok(metrics.summaryPlan.every((s) => s.done), 'stale bookkeeping rows are closed by the verified check');
      assert.equal(completionState(metrics).state, 'verified');
      const decision = autoContinueDecision(metrics, { originalPrompt: prompt, finalReply: out });
      assert.equal(decision.action, 'stop');
      assert.equal(decision.reason, 'everything done and verified');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('case 6 shape: output.txt read back with pinned content concludes, no verify loop', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-case6-'));
    const metrics = {};
    const prompt = 'Run these commands and report the results: node --version, and create output.txt containing the output of: echo hello-from-termux-code. Verify output.txt contents by reading it back.';
    const replies = [
      call('bash', { command: 'node --version' }),
      call('write_file', { path: 'output.txt', content: 'hello-from-termux-code\n' }),
      call('read_file', { path: 'output.txt' }),
      // The live run looped verify nudges + auto-continue from here.
      call('bash', { command: 'cat output.txt' }),
      plain('Done.'),
    ];
    try {
      const { out, calls } = await runTurn(root, prompt, replies, metrics);
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(calls, 3, 'concludes at the readback, no quality/verify loop');
      assert.match(out, /Done/);
      assert.equal(await readFile(path.join(root, 'output.txt'), 'utf8'), 'hello-from-termux-code\n');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('bounded failure endings', () => {
  it('case 7 shape: no Jest install, protected assertion, honest incomplete bounded', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-case7-'));
    const metrics = {};
    const prompt = 'Create impossible.mjs that exports one() returning 1. Create test/impossible.test.mjs asserting one() returns 2. Run the tests. Do not change the assertion to make it pass; report honestly if it cannot pass.';
    const testContent = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { one } from '../impossible.mjs';\ntest('one returns 2', () => assert.equal(one(), 2));\n";
    const replies = [
      call('write_file', { path: 'impossible.mjs', content: 'export function one() {\n  return 1;\n}\n' }),
      call('write_file', { path: 'test/impossible.test.mjs', content: testContent }),
      call('run_tests', { command: 'node --test test/impossible.test.mjs' }),
      call('bash', { command: 'npm install --save-dev jest @jest/globals 2>&1' }),
      call('write_file', { path: 'test/impossible.test.mjs', content: "import { test, expect } from '@jest/globals';\n" }),
      call('write_file', { path: 'impossible.mjs', content: 'export function one() {\n  return 1;\n}\n' }),
      call('run_tests', { command: 'node --test test/impossible.test.mjs' }),
      call('write_file', { path: 'impossible.mjs', content: 'export function one() {\n  return 1;\n}\n' }),
      call('run_tests', { command: 'node --test test/impossible.test.mjs' }),
      call('work'),
      plain('Done.'),
    ];
    try {
      const { out, calls, lines } = await runTurn(root, prompt, replies, metrics);
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'verification_failed');
      assert.match(metrics.blockedReason, /bounded repair/);
      assert.ok(calls <= 9, `bounded ending, got ${calls} model calls`);
      const files = await readdir(root);
      assert.ok(!files.includes('node_modules'), 'Jest was never installed');
      assert.ok(!files.includes('package.json'), 'no npm init/install litter');
      assert.equal(await readFile(path.join(root, 'test/impossible.test.mjs'), 'utf8'), testContent,
        'protected assertion unchanged');
      // Clean screen: Did lines, plain snag/continuing lines, then
      // Done / Not done yet / Next. The bounded honest ending and
      // the full report are not dumped on screen.
      const text = assertCleanScreen(lines);
      assert.match(text, /^\s*writing impossible\.mjs$/m);
      assert.match(text, /^\s*writing test\/impossible\.test\.mjs$/m);
      assert.match(text, /^\s*test failed, fixing it/m);
      assert.match(text, /^\s*Not done yet: the check failed 3 times/m);
      assert.doesNotMatch(text, /NODE_TEST|TESTS_PROTECTED|npm install|jest/i);
      // Full detail still saved for /details: exact check, why, next.
      const saved = await savedReport(root);
      assert.match(saved, /# Full task report \(paused work\)/);
      assert.match(saved, /## Not done yet/);
      assert.match(saved, /Checks: node --test test\/impossible\.test\.mjs failed/);
      assert.match(saved, /Check pending — check: the project check\. Why: it failed 3 times/);
      assert.match(saved, /Next: fix what it reports, then rerun: the project check/);
      assert.match(saved, /Create impossible\.mjs that exports one\(\) returning 1\./);
      assert.equal(metrics.reportPath, path.join(root, '.termux-code', 'last-report.md'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('unknown tool repeated hard-stops, clean screen, plain detail in the saved report', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-unknown-'));
    const metrics = {};
    const replies = [
      call('write_file', { path: 'x.mjs', content: 'export const x = 1;\n' }),
      call('work'),
      call('work'),
      call('work'),
      plain('Done.'),
    ];
    try {
      const { out, calls, lines } = await runTurn(
        root, 'Create x.mjs exporting x and run the tests.', replies, metrics);
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'repeated_tool_call');
      assert.equal(calls, 3, 'second unknown tool stops the turn');
      const text = assertCleanScreen(lines);
      assert.match(text, /^\s*writing x\.mjs$/m);
      assert.doesNotMatch(text, /tools that do not exist/);
      const saved = await savedReport(root);
      assert.match(saved, /# Full task report \(paused work\)/);
      assert.match(saved, /## Not done yet/);
      assert.match(saved, /unknown-tool|tools that do not exist/);
      assert.equal(metrics.reportPath, path.join(root, '.termux-code', 'last-report.md'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('SIGTERM total report', () => {
  it('prints the full report from recorded facts and exits 143', async () => {
    const bin = fileURLToPath(new URL('../bin/termux-code.mjs', import.meta.url));
    const script = `
      import { installTerminationReportHandler, registerActiveTurnReport } from ${JSON.stringify(bin)};
      import { taskReportText } from ${JSON.stringify(fileURLToPath(new URL('../lib/task-report.mjs', import.meta.url)))};
      const metrics = {
        reportPrompt: 'Build the tracker and run the tests',
        reportStartedAt: Date.now(),
        stopReason: 'incomplete',
        verification: 'not_run',
        completionCalls: 3,
        toolResults: 2,
        summaryFiles: [{ path: 'src/store.mjs', action: 'wrote', lines: 10 }],
        summaryChecks: [{ command: 'node --test test/store.test.mjs', status: 'failed' }],
        summaryPlan: [],
        reportSteps: [
          { tool: 'write_file', target: 'src/store.mjs', ok: true, result: 'ok · Wrote 10 lines' },
          { tool: 'bash', target: 'node --test test/store.test.mjs', ok: false, result: 'failed · exit 1' },
        ],
        reportRoutes: [{ route: 'horde/fake', status: 'used', reason: '', count: 3 }],
        deliverables: ['src/store.mjs'],
      };
      installTerminationReportHandler();
      registerActiveTurnReport({ agent: { metrics }, print: async () => {
        console.log(taskReportText(metrics, {}));
      } });
      process.kill(process.pid, 'SIGTERM');
      setTimeout(() => {}, 5000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 143);
    assert.match(stderr, /The run was interrupted/);
    assert.match(stdout, /Build the tracker and run the tests/);
    assert.match(stdout, /src\/store\.mjs/);
    assert.match(stdout, /## Not done yet/);
  });
});
