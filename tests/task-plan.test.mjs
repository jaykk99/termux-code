/**
 * The live plan board, checkpointed plan, per-step verification and closing
 * report.
 *
 * The ten long benchmark prompts exposed three gaps the old loop had: the
 * todo tool's plan was printed once as raw tool output with no progress, a
 * killed run kept only booleans (never the plan), and a plan step marked done
 * was not checked until the whole turn ended. These tests pin the fixes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseTodoBoard, planKey, planLines, planRecord, pendingPlanText, taskReport, interruptedTaskReport,
} from '../lib/task-plan.mjs';
import {
  checkpointPath, checkpointSnapshot, readTaskCheckpoint, recoveryInstruction, writeTaskCheckpoint,
} from '../lib/task-checkpoint.mjs';
import { turn } from '../bin/termux-code.mjs';

const model = { id: 'plan', provider: 'mock', auth: 'none' };
const reply = (text = '', calls = []) => ({
  text,
  toolCalls: calls,
  assistantMessage: {
    role: 'assistant',
    content: text || null,
    ...(calls.length
      ? { tool_calls: calls.map((c, i) => ({ id: c.id || `c${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) }
      : {}),
  },
});
const call = (name, args) => ({ name, args });
const todoText = (items) =>
  `${items.filter((i) => i.done).length}/${items.length} done\n` +
  items.map((i, n) => `${i.done ? '[x]' : '[ ]'} ${n + 1}. ${i.text}`).join('\n');

test('parses the todo tool output and marks the current step', () => {
  const steps = parseTodoBoard('Saved the task list.\n1/3 done\n[x] 1. read\n[ ] 2. write tests\n[ ] 3. run them');
  assert.deepEqual(steps, [
    { text: 'read', done: true },
    { text: 'write tests', done: false },
    { text: 'run them', done: false },
  ]);
  const lines = planLines(steps).join('\n');
  assert.match(lines, /✓ read/);
  assert.match(lines, /▸ 2\. write tests/);
  assert.match(lines, /1\/3 steps marked done/);
  assert.equal(pendingPlanText(steps), 'write tests; run them');
  assert.equal(planKey(steps), planKey(parseTodoBoard(todoText(steps))));
  assert.deepEqual(planRecord(steps), steps);
});

test('the closing report names changed files, the check and the plan state', () => {
  const lines = taskReport({
    changed: ['src/a.mjs', 'src/b.mjs'],
    plan: [{ text: 'one', done: true }, { text: 'two', done: false }],
    verification: 'passed',
    command: 'npm test',
  }).join('\n');
  assert.match(lines, /changed 2 files: src\/a\.mjs, src\/b\.mjs/);
  assert.match(lines, /checks passed \(npm test\)/);
  assert.match(lines, /plan 1\/2 done · still open: two/);
  assert.match(taskReport({ changed: [], verification: 'failed', command: 'npm test' }).join('\n'), /checks failed \(npm test\) — fix that failure, then rerun it/);
});

test('a plan survives the checkpoint and is named when the task resumes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-plan-'));
  try {
    const plan = [{ text: 'map the routes', done: true }, { text: 'write five tests', done: false }];
    await writeTaskCheckpoint(root, checkpointSnapshot(
      { coding: true, inspected: true },
      { prompt: 'map the legacy repository and add tests', stopReason: 'interrupted', plan },
    ));
    const record = await readTaskCheckpoint(root);
    assert.ok(record, 'checkpoint must be readable');
    assert.deepEqual(record.plan, plan);
    const note = recoveryInstruction(record);
    assert.match(note, /Recorded plan: 1\/2 done/);
    assert.match(note, /Still open: write five tests/);
    assert.match(note, /not proof/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the plan is rendered as it changes, before the final answer, and checkpointed mid-run', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-plan-'));
  const logs = [];
  const metrics = {};
  const realLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    const replies = [
      reply('', [call('todo', { action: 'write', items: ['inspect the repo', 'write the map'] })]),
      reply('', [call('todo', { action: 'done', index: 1 })]),
      reply('Mapped it.'),
    ];
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'map this repository' },
    ];
    let sawCheckpointMidRun = null;
    const result = await turn(
      model, messages,
      { closed: false, question: (_q, cb) => cb('y') },
      root,
      async () => replies.shift() || reply('Mapped it.'),
      {},
      {
        verify: { enabled: false },
        metrics,
        // The session checkpoint hook runs after each tool call, after the
        // task checkpoint is saved: observe the plan on disk mid-run, while
        // the turn is still going.
        checkpoint: async () => {
          try {
            const saved = JSON.parse(await readFile(checkpointPath(root), 'utf8'));
            if (saved.plan?.length === 2) sawCheckpointMidRun = saved;
          } catch { /* not saved yet */ }
        },
        toolRunner: async (name, args) => {
          if (name === 'todo') {
            const items = args.items
              ? args.items.map((t) => ({ text: t, done: false }))
              : [{ text: 'inspect the repo', done: args.index === 1 }, { text: 'write the map', done: false }];
            return todoText(items);
          }
          return 'Inspected.';
        },
      },
    );
    assert.equal(result, 'Mapped it.');
    const firstPlan = logs.findIndex((l) => /plan 0\/2/.test(l));
    const secondPlan = logs.findIndex((l) => /plan 1\/2/.test(l));
    const answer = logs.findIndex((l) => /Mapped it\./.test(l));
    assert.ok(firstPlan >= 0, 'the initial plan is shown');
    assert.ok(secondPlan > firstPlan, 'a completed step updates the board as it happens');
    assert.ok(answer > secondPlan, 'the plan streams before the final answer');
    assert.equal(metrics.plan.length, 2);
    // The plan was checkpointed mid-run, so a killed run could resume it
    // from disk; the concluded answer clears it, so a later related prompt
    // does not resume a finished task.
    assert.ok(sawCheckpointMidRun, 'the plan was on disk mid-run');
    assert.equal(sawCheckpointMidRun.plan.length, 2);
    assert.equal(sawCheckpointMidRun.plan[0].done, true);
    await assert.rejects(access(checkpointPath(root)), { code: 'ENOENT' },
      'a concluded run clears its checkpoint');
  } finally {
    console.log = realLog;
    await rm(root, { recursive: true, force: true });
  }
});

test('a completed plan step is verified immediately, with one repair retry', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-plan-'));
  const checks = [];
  const logs = [];
  const metrics = {};
  const realLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    const items = (done) => [
      { text: 'write the parser', done: true },
      { text: 'test the parser', done },
    ];
    const replies = [
      reply('', [call('write_file', { path: 'a.txt', content: 'x' })]),
      reply('', [call('todo', { action: 'write', items: items(false) })]),
      reply('', [call('todo', { action: 'write', items: items(true) })]),
      reply('Parser written and tested.'),
    ];
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'write the parser for this project' },
    ];
    const result = await turn(
      model, messages,
      { closed: false, question: (_q, cb) => cb('y') },
      root,
      async () => replies.shift() || reply('Parser written and tested.'),
      {},
      {
        metrics,
        verify: { enabled: true, command: 'npm test', approved: true },
        verifyRunner: async () => {
          checks.push(Date.now());
          return checks.length === 1 ? 'exit 1\nparser test failed' : 'exit 0\n1 passed';
        },
        toolRunner: async (name, args) => {
          if (name === 'todo') return todoText(args.items || items(true));
          return 'Wrote 1 lines to a.txt.';
        },
      },
    );
    assert.equal(typeof result, 'string', 'the turn still finishes');
    assert.ok(checks.length >= 2, 'the failed step was checked again after the repair');
    assert.ok(logs.some((l) => /verify-step[^\n]*npm test/.test(l)), 'the step check is streamed: ' + logs.slice(-8).join(' | '));
    assert.ok(messages.some((m) => m.role === 'user' && /\[verify\].*failed/.test(String(m.content))), 'the failure goes back to the model');
    assert.ok(logs.some((l) => /Checks passed|checks passed/.test(l)) || metrics.verification === 'passed');
  } finally {
    console.log = realLog;
    await rm(root, { recursive: true, force: true });
  }
});

test('a killed run leaves its plan on disk, and the next run shows the open steps', async () => {
  const { spawn } = await import('node:child_process');
  const http = await import('node:http');
  const { fileURLToPath } = await import('node:url');
  const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'termux-code.mjs');
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-plan-kill-'));
  const project = path.join(home, 'project');
  await mkdir(path.join(home, '.termux-code'), { recursive: true });
  await mkdir(project, { recursive: true });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ id: 'lab/kill', provider: 'kilo', label: 'Kill', source: 'gateway', auth: 'none' }] }));
        return;
      }
      if (req.url === '/api/chat') {
        // First reply: write the plan. Then hold, as a slow provider would,
        // until the harness kills the process.
        if (!server.replied) {
          server.replied = true;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            text: '',
            toolCalls: [{ name: 'todo', args: { action: 'write', items: ['read the repository', 'write the map', 'run the check'] } }],
            assistantMessage: { role: 'assistant', content: null },
          }));
        }
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const gateway = `http://127.0.0.1:${server.address().port}`;
  await writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway }), 'utf8');
  try {
    const child = spawn(process.execPath, [BIN, '-C', project, '--session', 'kill-plan', '-p', 'map this repository'], {
      cwd: project,
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let seen = '';
    let killed = false;
    const timer = setTimeout(() => { if (!killed) { killed = true; child.kill('SIGKILL'); } }, 12_000);
    await new Promise((resolve) => {
      const check = (chunk) => {
        seen += chunk.toString();
        if (/plan 0\/3/.test(seen.replace(/\x1b\[[0-9;]*m/g, ''))) {
          killed = true;
          clearTimeout(timer);
          child.kill('SIGKILL');
          resolve();
        }
      };
      child.stdout.on('data', check);
      child.stderr.on('data', check);
      child.on('close', resolve);
    });
    assert.ok(killed, 'the plan was shown before the kill');
    const saved = JSON.parse(await readFile(checkpointPath(project, 'kill-plan'), 'utf8'));
    assert.equal(saved.plan.length, 3, 'the plan survived the process being killed');
    assert.equal(saved.plan[0].done, false);
    assert.equal(saved.status, 'open');

    // The next process in the same workspace sees the recorded plan and
    // names the remaining steps to the model.
    const logs = [];
    const realLog = console.log;
    console.log = (...a) => logs.push(a.join(' '));
    const messages = [{ role: 'user', content: 'continue' }]; // explicit continuation resumes (audit #437: empty prompt relates to nothing)
    try {
      await turn(
        model, messages,
        { closed: false, question: (_q, cb) => cb('y') },
        project,
        async () => reply('Continuing the map.'),
        {},
        { verify: { enabled: false }, sessionId: 'kill-plan', toolRunner: async () => 'Inspected.' },
      );
    } finally { console.log = realLog; }
    assert.ok(logs.some((l) => /resuming plan/.test(l)), 'the board is shown on resume');
    const recovery = messages.find((m) => m.role === 'user' && /Recovered task checkpoint/.test(String(m.content)));
    assert.match(String(recovery?.content), /Still open: read the repository; write the map/);
  } finally {
    await new Promise((r) => server.close(r));
    await rm(home, { recursive: true, force: true });
  }
});

test('an interrupted report bounds paths, strips terminal controls, and never declares completion', () => {
  assert.deepEqual(interruptedTaskReport(), []);
  const report = interruptedTaskReport({
    changed: ['src/\x1b[31ma.mjs', 'b.mjs', 'c.mjs', 'd.mjs', 'e.mjs'],
    plan: [{ text: 'inspect', done: true }, { text: 'write\nunit tests', done: false }],
    verification: 'passed',
  }).join('\n');
  assert.match(report, /Edits recorded this turn: 5/);
  assert.match(report, /src\/a\.mjs/);
  assert.match(report, /\+ 1 more/);
  assert.doesNotMatch(report, /\x1b|e\.mjs/);
  assert.match(report, /A project check passed during this turn/);
  assert.match(report, /Open plan item: write unit tests/);
  assert.match(report, /Check pending — check: the project check\. Why: a check passed, but the turn was interrupted/);
  assert.match(report, /Next: rerun the project check on the final files/);
  assert.doesNotMatch(report, /Task is not verified\./);
});
