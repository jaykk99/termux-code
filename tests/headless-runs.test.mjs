/**
 * D6 headless and background v2.
 * A local stub gateway proves the CLI plumbing; no live route is used.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTaskCheckpoint, listOpenCheckpoints, recoveryInstruction } from '../lib/task-checkpoint.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');

const MODEL = {
  id: 'lab/dolphin-3-test', provider: 'kilo', providerLabel: 'Kilo (test)',
  label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none',
};

function stubGateway(replies, { chatDelayMs = 0 } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [MODEL] }));
        return;
      }
      if (req.url === '/api/chat') {
        try { seen.push(JSON.parse(raw || '{}')); } catch { seen.push({}); }
        const index = seen.length - 1;
        const reply = replies[Math.min(index, replies.length - 1)];
        const delay = typeof chatDelayMs === 'function' ? chatDelayMs(index) : chatDelayMs;
        const send = () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply));
        };
        if (delay > 0) setTimeout(send, delay);
        else send();
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function sandbox(gatewayUrl) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-d6-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  if (gatewayUrl) {
    await fs.writeFile(
      path.join(home, '.termux-code', 'config.json'),
      JSON.stringify({ gateway: gatewayUrl }), 'utf8',
    );
  }
  return { home, project };
}

function runCli(args, { home, project }, { timeoutMs = 60_000, extraEnv = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args, '--scripted'], {
      cwd: project,
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function runDirs(project) {
  const dir = path.join(project, '.termux-code', 'runs');
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory() && e.name.startsWith('run-')).map((e) => path.join(dir, e.name));
}

async function writePackage(project) {
  await fs.writeFile(path.join(project, 'package.json'),
    JSON.stringify({ name: 'fixture', private: true, scripts: { test: 'node -e "require(\'assert\'); process.exit(0)"' } }), 'utf8');
}

describe('D6 headless and background runs', () => {
  it('headless verified run exits 0, streams parseable JSONL with phases, tools, waits, step done and result last', async () => {
    const tool = {
      text: 'Writing the fixture.',
      toolCalls: [{ name: 'write_file', args: { path: 'fix.js', content: 'export const fixed = true;\n' } }],
      assistantMessage: { role: 'assistant', content: 'Writing the fixture.' },
    };
    const runTest = {
      text: '',
      toolCalls: [{ name: 'bash', args: { command: 'npm test' } }],
      assistantMessage: { role: 'assistant', content: '' },
    };
    const final = { text: 'The fixture is fixed and the project test passed.' };
    const stub = await stubGateway([tool, runTest, final]);
    const ctx = await sandbox(stub.url);
    try {
      await writePackage(ctx.project);
      const out = await runCli(['run', 'Fix the fixture and run the project tests', '--headless', '--session', 'd6-ok'], ctx);
      assert.equal(out.code, 0, out.stderr);
      const events = out.stdout.trim().split('\n').map((line) => JSON.parse(line));
      // stdout is pure JSONL: every line parsed above.
      const last = events.at(-1);
      assert.equal(last.type, 'result');
      assert.equal(last.completionState, 'verified');
      assert.equal(last.completion.state, 'verified');
      assert.equal(last.completion.verified, true);
      assert.equal(events[0].type, 'system');
      assert.equal(events[0].subtype, 'init');
      assert.ok(events.some((e) => e.type === 'phase' && e.phase === 'working'));
      assert.ok(events.some((e) => e.type === 'provider_wait' && e.state === 'waiting'));
      assert.ok(events.some((e) => e.type === 'provider_wait' && e.state === 'resolved'));
      assert.ok(events.some((e) => e.type === 'tool_use' && e.name === 'write_file'));
      assert.ok(events.some((e) => e.type === 'tool_result' && e.ok === true));
      assert.ok(events.some((e) => e.type === 'step_done' && e.step >= 1));
      assert.ok(events.some((e) => e.type === 'phase' && e.phase === 'finalizing'));
      // Run state lives under .termux-code/runs/<runId>/.
      const dirs = await runDirs(ctx.project);
      assert.equal(dirs.length, 1);
      const record = JSON.parse(await fs.readFile(path.join(dirs[0], 'run.json'), 'utf8'));
      const finalJson = JSON.parse(await fs.readFile(path.join(dirs[0], 'final.json'), 'utf8'));
      assert.equal(record.state, 'completed');
      assert.equal(record.completionState, 'verified');
      assert.equal(record.exitCode, 0);
      assert.equal(finalJson.completionState, 'verified');
      assert.match(await fs.readFile(path.join(dirs[0], 'report.md'), 'utf8'), /Completion state: verified/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('partial headless run exits non-zero and its last stream line carries partial', async () => {
    const write = {
      text: '',
      toolCalls: [{ name: 'write_file', args: { path: 'partial.txt', content: 'work in progress\n' } }],
      assistantMessage: { role: 'assistant', content: '' },
    };
    const final = { text: 'I wrote partial.txt but did not run any check.' };
    const stub = await stubGateway([write, final]);
    const ctx = await sandbox(stub.url);
    try {
      // No package.json/test command exists, so no independent check can pass.
      const out = await runCli(['run', 'Write partial.txt without a check command', '--headless'], ctx);
      assert.notEqual(out.code, 0, 'a partial run must exit non-zero');
      const events = out.stdout.trim().split('\n').map((line) => JSON.parse(line));
      const last = events.at(-1);
      assert.equal(last.type, 'result');
      assert.equal(last.completionState, 'partial');
      assert.equal(last.completion.verified, false);
      const dirs = await runDirs(ctx.project);
      assert.ok(dirs.length >= 1);
      const record = JSON.parse(await fs.readFile(path.join(dirs[0], 'run.json'), 'utf8'));
      assert.equal(record.state, 'completed');
      assert.equal(record.completionState, 'partial');
      assert.notEqual(record.exitCode, 0);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('detached start returns a run id and the run is found by status/wait/tasks after the parent exits', async () => {
    const write = {
      text: '',
      toolCalls: [{ name: 'write_file', args: { path: 'detached.txt', content: 'background work\n' } }],
      assistantMessage: { role: 'assistant', content: '' },
    };
    const final = { text: 'Detached work wrote detached.txt.' };
    const stub = await stubGateway([write, final]);
    const ctx = await sandbox(stub.url);
    try {
      const started = Date.now();
      const parent = await runCli(['run', 'Write detached.txt in the background', '--headless', '--detach'], ctx);
      const elapsed = Date.now() - started;
      assert.equal(parent.code, 0, parent.stderr);
      const info = JSON.parse(parent.stdout.trim());
      assert.match(info.runId, /^run-/);
      assert.equal(info.state, 'running');
      assert.ok(elapsed < 10_000, 'detached start must return at once');
      // The parent process is gone; the detached child keeps running and writes state.
      const runDir = path.join(ctx.project, '.termux-code', 'runs', info.runId);
      assert.ok(await fs.stat(runDir).then((s) => s.isDirectory()));
      const waited = await runCli(['wait', info.runId], ctx, { timeoutMs: 30_000 });
      assert.notEqual(waited.code, 0, 'this partial run has no passing check');
      const finalJson = JSON.parse(waited.stdout.trim().split('\n').at(-1));
      assert.equal(finalJson.runId, info.runId);
      assert.equal(finalJson.completionState, 'partial');
      const status = await runCli(['status', info.runId], ctx);
      assert.equal(status.code, 0, status.stderr);
      assert.match(status.stdout, new RegExp(`run: ${info.runId}`));
      assert.match(status.stdout, /state: completed/);
      const tasks = await runCli(['tasks'], ctx);
      assert.equal(tasks.code, 0, tasks.stderr);
      assert.match(tasks.stdout, new RegExp(info.runId));
      const record = JSON.parse(await fs.readFile(path.join(runDir, 'run.json'), 'utf8'));
      assert.equal(record.state, 'completed');
      assert.match(await fs.readFile(path.join(runDir, 'stream.jsonl'), 'utf8'), /"type":"result"/);
      assert.ok(await fs.stat(path.join(runDir, 'report.md')));
      assert.equal(await fs.readFile(path.join(ctx.project, 'detached.txt'), 'utf8'), 'background work\n');
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('stop by run id saves a partial SIGTERM checkpoint and final JSON/report that resume can restore', async () => {
    const write = {
      text: '',
      toolCalls: [{ name: 'write_file', args: { path: 'stopped.txt', content: 'partial before stop\n' } }],
      assistantMessage: { role: 'assistant', content: '' },
    };
    const stub = await stubGateway([write, { text: 'late reply that should be stopped' }], {
      chatDelayMs: (index) => index === 0 ? 0 : 12_000,
    });
    const ctx = await sandbox(stub.url);
    try {
      const parent = await runCli([
        'run', 'Write stopped.txt and then wait on the provider', '--headless', '--detach',
        '--session', 'd6-stop', '--outage-wait', '0', '--provider-wait', '30',
      ], ctx);
      assert.equal(parent.code, 0, parent.stderr);
      const { runId } = JSON.parse(parent.stdout.trim());
      const target = path.join(ctx.project, 'stopped.txt');
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        try { await fs.access(target); break; } catch { /* waiting for first step */ }
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(await fs.readFile(target, 'utf8'), 'partial before stop\n');
      const stopped = await runCli(['stop', runId], ctx, { timeoutMs: 30_000 });
      assert.equal(stopped.code, 0, stopped.stderr);
      const stopInfo = JSON.parse(stopped.stdout.trim());
      assert.equal(stopInfo.state, 'stopped');
      assert.equal(stopInfo.completionState, 'partial');
      assert.equal(stopInfo.exitCode, 143);

      const runDir = path.join(ctx.project, '.termux-code', 'runs', runId);
      const record = JSON.parse(await fs.readFile(path.join(runDir, 'run.json'), 'utf8'));
      const finalJson = JSON.parse(await fs.readFile(path.join(runDir, 'final.json'), 'utf8'));
      assert.equal(record.state, 'stopped');
      assert.equal(record.completionState, 'partial');
      assert.equal(finalJson.completionState, 'partial');
      assert.equal(finalJson.interruptedBy, 'SIGTERM');
      const report = await fs.readFile(path.join(runDir, 'report.md'), 'utf8');
      assert.match(report, /Completion state: partial/);
      const streamLines = (await fs.readFile(path.join(runDir, 'stream.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      const lastStream = streamLines.at(-1);
      assert.equal(lastStream.type, 'result');
      assert.equal(lastStream.completionState, 'partial');
      assert.equal(lastStream.interruptedBy, 'SIGTERM');

      // The checkpoint survives and /resume's open-checkpoint path can restore it.
      const checkpoint = await readTaskCheckpoint(ctx.project, 'd6-stop');
      assert.ok(checkpoint, 'stop must leave an open task checkpoint');
      assert.equal(checkpoint.completionState, 'partial');
      assert.match(checkpoint.prompt, /Write stopped\.txt/);
      assert.match(checkpoint.stopReason, /cancelled|interrupted|SIGTERM/);
      const open = await listOpenCheckpoints(ctx.project);
      assert.ok(open.some((r) => r.sessionId === 'd6-stop'));
      const note = recoveryInstruction(checkpoint);
      assert.match(note, /Recovered task checkpoint/);
      assert.match(note, /Write stopped\.txt/);
      assert.match(note, /Completion state recorded at the stop: partial/);
      assert.match(note, /does not undo outside effects/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });
});
