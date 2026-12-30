/**
 * Full end-of-task report: verbatim prompt, every step in order,
 * files with line counts, exact checks, routes, verified vs remains
 * — and an unverified ending that names the exact check, reason and
 * next step instead of a vague "not verified".
 * Run: node --test tests/task-report.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import {
  recordReportStep, recordReportRoute, recordReportSideWork, taskReportText, hasTaskReport,
} from '../lib/task-report.mjs';
import { unverifiedDetail } from '../lib/task-summary.mjs';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'termux-code.mjs');
const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const out = await fn();
    return { out, lines, text: lines.join('\n') };
  } finally {
    console.log = realLog;
  }
}

test('report carries verbatim long prompt, all steps in order, files, checks, routes', () => {
  const prompt = 'Build the whole thing exactly like this. ' + 'Detail that must survive word for word. '.repeat(60) + 'END-OF-PROMPT';
  const steps = [];
  recordReportStep(steps, { name: 'read_file', args: { path: 'src/app.mjs' } }, 'secret-ish file body', true);
  recordReportStep(steps, { name: 'write_file', args: { path: 'src/app.mjs', content: 'x' } }, 'Wrote 42 lines (900 characters) to src/app.mjs.', true);
  recordReportStep(steps, { name: 'bash', args: { command: 'node --test tests/app.test.mjs' } }, 'exit 0\npass 4', true);
  const routes = [];
  recordReportRoute(routes, 'horde/model-a', 'parked', 'quota/rate limit — parked for this walk');
  recordReportRoute(routes, 'kilo/x', 'used');
  const text = taskReportText({
    stopReason: 'verified_answer',
    verification: 'passed',
    completionCalls: 3,
    reportPrompt: prompt,
    reportSteps: steps,
    reportRoutes: routes,
    reportStartedAt: 1000,
    summaryFiles: [{ path: 'src/app.mjs', action: 'edited', detail: '', lines: 42 }],
    summaryChecks: [{ command: 'node --test tests/app.test.mjs', status: 'passed' }],
    summaryPlan: [{ text: 'write it', done: true }, { text: 'test it', done: true }],
  }, { reportPath: '/tmp/proj/.termux-code/last-report.md', now: 66_000 });
  assert.ok(text.includes(prompt), 'prompt verbatim, untruncated');
  const order = ['1. read_file — src/app.mjs', '2. write_file — src/app.mjs', '3. bash — node --test tests/app.test.mjs'];
  let at = -1;
  for (const needle of order) {
    const next = text.indexOf(needle);
    assert.ok(next > at, `step in order: ${needle}`);
    at = next;
  }
  assert.match(text, /edited: src\/app\.mjs \(42 lines now\)/);
  assert.match(text, /- node --test tests\/app\.test\.mjs — passed/);
  assert.match(text, /horde\/model-a — parked: quota\/rate limit/);
  assert.match(text, /kilo\/x — used/);
  assert.match(text, /Time: 1m05s · Steps: 3 tool calls · Model calls: 3/);
  assert.match(text, /Verified: node --test tests\/app\.test\.mjs passed/);
  assert.match(text, /Saved to \/tmp\/proj\/\.termux-code\/last-report\.md — \/report reprints this\./);
  assert.doesNotMatch(text, /secret-ish file body/, 'read results report size, not content');
});

test('step targets and results redact secrets', () => {
  const steps = [];
  recordReportStep(steps,
    { name: 'bash', args: { command: 'curl -H "Authorization: Bearer abcdefgh12345678" https://x.test/?token=supersecretvalue' } },
    'exit 1\napi_key=supersecretvalue failed', false);
  const text = JSON.stringify(steps);
  assert.doesNotMatch(text, /supersecretvalue|abcdefgh12345678/);
  assert.match(text, /redacted/);
});

test('stale check ending is exact: command, edit-after-pass reason, rerun next step', () => {
  const metrics = {
    stopReason: 'local_check_stale',
    verification: 'stale',
    summaryChecks: [{ command: 'npm test', status: 'stale' }],
    summaryFiles: [{ path: 'a.js', action: 'edited', detail: '' }],
    reportPrompt: 'fix a.js',
    reportSteps: [{ tool: 'edit_file', target: 'a.js', ok: true, result: 'ok · Edited a.js' }],
    reportRoutes: [],
  };
  const detail = unverifiedDetail(metrics);
  assert.equal(detail.check, 'npm test');
  assert.match(detail.reason, /edit landed after it/);
  assert.match(detail.next, /rerun it on the final files: npm test/);
  const text = taskReportText(metrics);
  assert.match(text, /- npm test — check pending — it passed, then an edit landed after it/);
  assert.match(text, /Check pending — check: npm test\. Why: .*edit landed after it.* Next: rerun it on the final files: npm test/);
  assert.doesNotMatch(text, /Task is not verified\./);
});

test('unverified with no check found names that exact reason and next step', () => {
  const detail = unverifiedDetail({
    stopReason: 'unverified_changes',
    verification: 'not_run',
    summaryChecks: [],
    verifyBlocker: {
      check: 'no check was found for the changed files',
      reason: 'no local check command exists for these files, so nothing ran to prove them',
      next: 'name a check and run it (run_tests with a command, or bash)',
    },
  });
  assert.match(detail.check, /no check was found/);
  assert.match(detail.reason, /nothing ran to prove them/);
  assert.match(detail.next, /name a check and run it/);
});

test('plain chat with no work has no report; a file-only task does', () => {
  assert.equal(hasTaskReport({ stopReason: 'model_answer' }), false);
  assert.equal(hasTaskReport({
    stopReason: 'unverified_changes',
    summaryFiles: [{ path: 'note.txt', action: 'created', detail: '2 lines' }],
  }), true);
});

test('scripted multi-step task prints clean screen and saves the full report', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-report-'));
  const prompt = 'Create greet.mjs that exports greet(name) returning hello plus the name, ' +
    'then create greet.test.mjs with node:test cases for a normal name and an empty name, ' +
    'run the tests, and do not stop until they pass. ' + 'Keep it dependency free. '.repeat(20);
  const replies = [
    {
      text: '', assistantMessage: { role: 'assistant', content: '' },
      toolCalls: [
        { name: 'todo_write', args: { items: [
          { content: 'write greet.mjs', status: 'in_progress' },
          { content: 'write and run tests', status: 'pending' },
        ] } },
        { name: 'write_file', args: { path: 'greet.mjs', content: 'export const greet = (n) => `hello ${n || "world"}`;\n' } },
      ],
    },
    {
      text: '', assistantMessage: { role: 'assistant', content: '' },
      toolCalls: [
        { name: 'write_file', args: { path: 'greet.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from './greet.mjs';\ntest('greets', () => assert.equal(greet('J'), 'hello J'));\ntest('empty', () => assert.equal(greet(''), 'hello world'));\n" } },
        { name: 'run_tests', args: { command: 'node --test greet.test.mjs' } },
      ],
    },
    {
      text: '', assistantMessage: { role: 'assistant', content: '' },
      toolCalls: [{ name: 'todo_write', args: { items: [
        { content: 'write greet.mjs', status: 'completed' },
        { content: 'write and run tests', status: 'completed' },
      ] } }],
    },
    { text: 'Done, tests pass.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done, tests pass.' } },
  ];
  const metrics = {};
  try {
    const { text } = await captureLog(() => turn(
      fakeModel,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
      null, root,
      async () => replies.shift() ?? { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
      {},
      {
        metrics, maxSteps: 8, autoContinue: false, compactProgress: true,
        verify: { enabled: true, command: 'node --test greet.test.mjs', approved: true },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      },
    ));
    // Clean screen is the default: a verified run finishes cleanly at the
    // passing check; stale unticked plan rows must not print Still missing or
    // Not done yet (finding 1). No full-report dump or route plumbing.
    assert.ok(!text.includes('# Full task report'), 'clean screen: full report not dumped by default');
    assert.ok(!text.includes(prompt), 'verbatim prompt stays in the saved report, not on screen');
    assert.match(text, /writing greet\.mjs/);
    assert.match(text, /test passed/);
    assert.doesNotMatch(text, /Still missing:|Not done yet:/);
    assert.match(text, /Done: everything asked for, tests passed\./);
    assert.match(text, /Next: nothing\. \/details shows the full report\./);
    assert.doesNotMatch(text, /1\. todo_write|write_file —|run_tests —|kilo\/x|⏺|⎿|\[step \d+\/\d+\]/);
    // The full report is still saved whole for /details (or /verbose):
    // verbatim prompt, every step, files, checks, routes, verdict.
    const saved = await readFile(path.join(root, '.termux-code', 'last-report.md'), 'utf8');
    assert.ok(saved.includes(prompt), 'saved report carries verbatim prompt');
    assert.ok(saved.includes('# Full task report'));
    assert.match(saved, /1\. todo_write/);
    assert.match(saved, /write_file — greet\.mjs — ok/);
    assert.match(saved, /run_tests — node --test greet\.test\.mjs — ok · exit 0/);
    assert.match(saved, /greet\.mjs \(\d+ lines? now\)/);
    assert.match(saved, /- node --test greet\.test\.mjs — passed/);
    assert.match(saved, /kilo\/x — used/);
    // The passing check outranks the stale open plan row: the saved report
    // carries the verified verdict, not Partly verified / Not done.
    assert.match(saved, /Verified: node --test greet\.test\.mjs passed\./);
    assert.doesNotMatch(saved, /Partly verified:/);
    assert.match(saved, /Done: all items verified/);
    assert.doesNotMatch(saved, /Not done: missing/);
    assert.equal(metrics.reportPath, path.join(root, '.termux-code', 'last-report.md'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('unverified scripted ending reports exact check, reason and next step', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-report-unverified-'));
  const replies = [
    {
      text: '', assistantMessage: { role: 'assistant', content: '' },
      toolCalls: [{ name: 'write_file', args: { path: 'note.txt', content: 'hello\n' } }],
    },
    { text: 'Wrote it.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Wrote it.' } },
  ];
  try {
    const { text } = await captureLog(() => turn(
      fakeModel,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write note.txt saying hello' }],
      null, root,
      async () => replies.shift() ?? { text: 'Wrote it.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Wrote it.' } },
      {},
      {
        maxSteps: 8, autoContinue: false, compactProgress: true, verify: { enabled: false },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      },
    ));
    // Clean screen: Did + an honest not-done ending, no report dump,
    // tool headers or bracket tags. The exact check/reason/next step
    // detail lives in the saved report /details shows.
    assert.doesNotMatch(text, /# Full task report/);
    assert.match(text, /writing note\.txt/);
    assert.match(text, /Done: what landed is saved\./);
    assert.match(text, /Not done yet: /);
    assert.match(text, /Next: type continue and it picks up where it left off\. \/details shows the full report\./);
    assert.doesNotMatch(text, /⏺|⎿|\[step \d+\/\d+\]|\[verify\]|\[recovery\]|Check pending — check:/);
    assert.doesNotMatch(text, /Task is not verified\./);
    const saved = await readFile(path.join(root, '.termux-code', 'last-report.md'), 'utf8');
    assert.match(saved, /# Full task report/);
    assert.match(saved, /Write note\.txt saying hello/);
    assert.match(saved, /Check pending — check: .*\. Why: .* Next: .*\./);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('/report reprints the saved full report in the REPL', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-report-repl-'));
  const project = path.join(home, 'project');
  await mkdir(path.join(home, '.termux-code'), { recursive: true });
  await mkdir(path.join(project, '.termux-code'), { recursive: true });
  const model = {
    id: 'lab/dolphin-3-test', provider: 'kilo', providerLabel: 'Kilo (test)',
    label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none',
  };
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(req.url === '/api/models' ? { models: [model] } : { text: 'hi', toolCalls: [] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await writeFile(path.join(home, '.termux-code', 'config.json'),
      JSON.stringify({ gateway: `http://127.0.0.1:${server.address().port}` }), 'utf8');
    await writeFile(path.join(project, '.termux-code', 'last-report.md'),
      '# Full task report (summary)\n\n## Your prompt (verbatim)\n\nthe exact original ask\n', 'utf8');
    // Piped stdin is a one-shot prompt by design; the REPL needs a
    // PTY (same approach as tests/model-switch.test.mjs).
    const out = await new Promise((resolve) => {
      const command = `HOME=${home} TERMUX_CODE_NO_UPDATE=1 VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 ${process.execPath} ${BIN} --scripted`;
      const child = spawn('script', ['-qec', command, '/dev/null'], {
        cwd: project,
        env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (needle, ms = 30_000) => {
        const deadline = Date.now() + ms;
        while (Date.now() < deadline && !(stdout + stderr).includes(needle)) await wait(100);
      };
      (async () => {
        await until('❯'); // PTY start + catalogue load + first prompt
        await wait(500);
        child.stdin.write('/report\n');
        await until('the exact original ask');
        child.stdin.write('/exit\n');
      })();
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
    assert.match(out.stdout + out.stderr, /# Full task report \(summary\)/);
    assert.match(out.stdout + out.stderr, /the exact original ask/);
  } finally {
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('goal line at top, side work listed separately from deliverables', () => {
  const sideWork = [];
  recordReportSideWork(sideWork, 'Reformatted unrelated utils.mjs', 'model wandered off-task');
  const text = taskReportText({
    stopReason: 'verified_answer',
    verification: 'passed',
    reportPrompt: 'Add a remove command to the todo CLI.\nAlso keep the existing tests green and update the README with the new command.',
    reportSteps: [{ tool: 'write_file', target: 'todo.mjs', ok: true, result: 'ok · Wrote 9 lines' }],
    reportRoutes: [],
    reportSideWork: sideWork,
    summaryFiles: [{ path: 'todo.mjs', action: 'edited', detail: '', lines: 40 }],
    summaryChecks: [{ command: 'npm test', status: 'passed' }],
    summaryPlan: [{ text: 'add remove command', done: true }],
  });
  const lines = text.split('\n');
  assert.equal(lines[0], '# Full task report (summary)');
  assert.equal(lines[2], 'Goal: Add a remove command to the todo CLI.');
  const filesAt = text.indexOf('## Files created / changed / deleted');
  const sideAt = text.indexOf('## Side work (not part of your task)');
  const checksAt = text.indexOf('## Checks run');
  assert.ok(filesAt < sideAt && sideAt < checksAt, 'side work is its own section');
  assert.match(text, /- Reformatted unrelated utils\.mjs — why: model wandered off-task/);
  assert.doesNotMatch(text.slice(filesAt, sideAt), /utils\.mjs/, 'side work not mixed into deliverables');
});

test('no side-work data says none; alternate metric shapes are read', () => {
  const base = {
    stopReason: 'model_answer',
    reportPrompt: 'do the thing',
    reportSteps: [{ tool: 'list_dir', target: '.', ok: true, result: 'ok' }],
    reportRoutes: [],
  };
  assert.match(taskReportText(base), /## Side work \(not part of your task\)\n\nNone recorded\./);
  const drift = taskReportText({ ...base, sideWork: [{ text: 'Installed a linter', reason: 'not asked for' }, 'Renamed a folder'] });
  assert.match(drift, /- Installed a linter — why: not asked for/);
  assert.match(drift, /- Renamed a folder/);
});

test('paused ending replaces the glimpse box with the full report', () => {
  // Live 2026-12-17 ending shape: paused work / completion was not
  // verified / Wrote fs_utils.mjs (73 lines) / syntax check passed /
  // Plan 4/4 done — no prompt, no steps, no remaining deliverables.
  const prompt = 'Build the job CLI: src/store.mjs, src/cli.mjs, README.md, tests for add, list, done, total, ids never reused, and a README section.';
  const text = taskReportText({
    stopReason: 'spec_drift_unresolved',
    verification: 'passed',
    completionCalls: 25,
    reportPrompt: prompt,
    reportSteps: [
      { tool: 'write_file', target: 'fs_utils.mjs', ok: true, result: 'ok · Wrote 73 lines to fs_utils.mjs.' },
      { tool: 'read_file', target: 'fs_utils.mjs', ok: true, result: 'ok · 2100 chars returned' },
      { tool: 'list_dir', target: '.', ok: true, result: 'ok · fs_utils.mjs' },
    ],
    reportRoutes: [
      { route: 'horde/koboldcpp/MeroMero-26B', status: 'failed', reason: 'timeout', count: 1 },
      { route: 'horde/koboldcpp/gemma-4-31B-it-heretic', status: 'used', reason: '', count: 3 },
    ],
    summaryFiles: [{ path: 'fs_utils.mjs', action: 'wrote', detail: '73 lines', lines: 73 }],
    summaryChecks: [{ command: 'syntax check', status: 'passed' }],
    summaryPlan: [
      { text: 'store', done: true }, { text: 'cli', done: true },
      { text: 'tests', done: true }, { text: 'readme', done: true },
    ],
    remainingDeliverables: [
      'named deliverable files not written: src/store.mjs, src/cli.mjs, README.md',
      'test cases short by 6',
    ],
    verifyBlocker: {
      check: 'syntax check',
      reason: 'a check passed, but spec gaps remain after two re-anchor nudges',
      next: 'finish the remaining deliverables above, then rerun the check',
    },
  }, { reportPath: '/tmp/work/.termux-code/last-report.md' });
  assert.match(text, /^# Full task report \(paused work\)/);
  assert.match(text, /Goal: Build the job CLI/);
  assert.ok(text.includes(prompt), 'verbatim prompt');
  assert.match(text, /1\. write_file — fs_utils\.mjs/);
  assert.match(text, /3\. list_dir/);
  assert.match(text, /wrote: fs_utils\.mjs \(73 lines now\)/);
  assert.match(text, /- syntax check — passed/);
  assert.match(text, /horde\/koboldcpp\/MeroMero-26B — failed: timeout/);
  assert.match(text, /Remaining deliverables: named deliverable files not written: src\/store\.mjs, src\/cli\.mjs, README\.md; test cases short by 6\./);
  assert.match(text, /Next step: finish the remaining deliverables above/);
  assert.doesNotMatch(text, /say "continue"/i);
  assert.doesNotMatch(text, /completion was not verified\s*$/m);
});
