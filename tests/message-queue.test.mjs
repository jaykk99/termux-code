/**
 * Message queue while a task runs (J, 2026-12-17): type "continue" (or any
 * next message) during a running task and it sends, in order, when the task
 * finishes. /queue sees/removes/clears queued messages while running or at
 * the prompt; Ctrl-C stops the task and holds the queue instead of eating
 * it or auto-sending it.
 *
 * Unit + editor tests pin the mechanics; the PTY tests drive the real CLI
 * in a real terminal against a stub gateway (no provider, no network), so
 * the queue capture, output gate and turn ordering are proven end to end.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MessageQueue, parseQueueCommand, applyQueueCommand, formatQueueLines, queuedLine,
} from '../lib/message-queue.mjs';
import { LineEditor } from '../lib/line-editor.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');

/* ---------- queue storage + /queue language ---------- */

test('queued messages send in order, exactly as typed', () => {
  const q = new MessageQueue();
  assert.equal(q.push('continue'), 1);
  assert.equal(q.push('manifest.txt\nrule one\nrule two'), 2);
  assert.equal(q.push('   '), null);
  assert.equal(q.next(), 'continue');
  assert.equal(q.next(), 'manifest.txt\nrule one\nrule two');
  assert.equal(q.next(), null);
});

test('a held queue (ctrl-c) keeps messages but does not auto-send', () => {
  const q = new MessageQueue();
  q.push('continue');
  q.held = true;
  assert.equal(q.next(), null);
  assert.equal(q.size, 1);
  assert.match(applyQueueCommand(q, parseQueueCommand('/queue send'))[0], /released/);
  assert.equal(q.next(), 'continue');
});

test('/queue controls: list, remove-last, remove n, clear, usage', () => {
  const q = new MessageQueue();
  q.push('first');
  q.push('second');
  q.push('third');
  assert.deepEqual(parseQueueCommand('/queue'), { action: 'list' });
  assert.deepEqual(parseQueueCommand('/queue clear'), { action: 'clear' });
  assert.deepEqual(parseQueueCommand('/queue remove-last'), { action: 'remove-last' });
  assert.deepEqual(parseQueueCommand('/queue remove 2'), { action: 'remove', position: 2 });
  assert.equal(parseQueueCommand('/queuex'), null);
  assert.equal(parseQueueCommand('continue'), null);
  assert.equal(parseQueueCommand('/model'), null);

  const list = formatQueueLines(q, { running: true }).join('\n');
  assert.match(list, /queued \(3\)/);
  assert.match(list, /1\. first/);
  assert.match(list, /sends in order when this task finishes/);

  assert.match(applyQueueCommand(q, parseQueueCommand('/queue remove-last'))[0], /removed last.*third.*2 left/);
  assert.match(applyQueueCommand(q, parseQueueCommand('/queue remove 1'))[0], /removed queued message 1: first/);
  assert.match(applyQueueCommand(q, parseQueueCommand('/queue bogus'))[0], /usage: \/queue/);
  assert.match(applyQueueCommand(q, parseQueueCommand('/queue clear'))[0], /dropped 1/);
  assert.match(applyQueueCommand(q, parseQueueCommand('/queue clear'))[0], /already empty/);
  assert.match(queuedLine(q, 'continue'), /queued \(0\): continue/);
});

/* ---------- line editor queue capture ---------- */

function harness() {
  const input = new EventEmitter();
  input.isTTY = true;
  input.setRawMode = () => {};
  input.resume = () => {};
  input.pause = () => {};
  const output = new EventEmitter();
  output.isTTY = true;
  output.columns = 80;
  output.rows = 24;
  output.chunks = [];
  output.write = (s) => { output.chunks.push(String(s)); return true; };
  return { input, output };
}

function type(input, text) {
  input.emit('data', Buffer.from(text));
}

test('queue capture submits each message and reopens an empty prompt', () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const sent = [];
    assert.equal(editor.startQueueCapture({ onSubmit: (t) => sent.push(t), prompt: 'queue ❯ ' }), true);
    type(input, 'continue\r');
    type(input, 'second task\r');
    assert.deepEqual(sent, ['continue', 'second task']);
    assert.equal(editor.queueCapturing, true);
    assert.equal(editor.text, '');
    assert.deepEqual(editor.history, ['second task', 'continue']);
    editor.stopQueueCapture();
    assert.equal(editor.queueCapturing, false);
  } finally {
    editor.close();
  }
});

test('a half-typed draft survives stop/start and the next idle prompt', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    editor.startQueueCapture({ onSubmit: () => {}, prompt: 'queue ❯ ' });
    type(input, 'half typed');
    editor.stopQueueCapture();
    // Next task: the draft is back in the queue prompt.
    editor.startQueueCapture({ onSubmit: () => {}, prompt: 'queue ❯ ' });
    assert.equal(editor.text, 'half typed');
    editor.stopQueueCapture();
    // Idle prompt with restoreDraft: same draft, submittable.
    const answer = new Promise((resolve) => editor.question('❯ ', resolve, { restoreDraft: true }));
    assert.equal(editor.text, 'half typed');
    type(input, ' message\r');
    assert.equal(await answer, 'half typed message');
  } finally {
    editor.close();
  }
});

test('Ctrl-C in queue capture interrupts the task, keeps draft and capture', () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    let interrupts = 0;
    const sent = [];
    editor.startQueueCapture({
      onSubmit: (t) => sent.push(t),
      onInterrupt: () => { interrupts += 1; },
      prompt: 'queue ❯ ',
    });
    type(input, 'draft');
    type(input, '\x03'); // Ctrl-C
    assert.equal(interrupts, 1);
    assert.equal(editor.queueCapturing, true);
    assert.equal(editor.text, 'draft');
    type(input, '\x04'); // Ctrl-D must not end the session mid-task
    assert.equal(editor.queueCapturing, true);
    type(input, '\r');
    assert.deepEqual(sent, ['draft']);
    editor.stopQueueCapture();
  } finally {
    editor.close();
  }
});

test('a permission question suspends queue capture and restores the draft', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const sent = [];
    editor.startQueueCapture({ onSubmit: (t) => sent.push(t), prompt: 'queue ❯ ' });
    type(input, 'queued draft');
    const answer = new Promise((resolve) => editor.question('allow? ', resolve));
    assert.equal(editor.queueCapturing, false);
    type(input, 'y\r');
    assert.equal(await answer, 'y');
    assert.equal(editor.queueCapturing, true);
    assert.equal(editor.text, 'queued draft');
    type(input, '\r');
    assert.deepEqual(sent, ['queued draft']);
    editor.stopQueueCapture();
  } finally {
    editor.close();
  }
});

test('output gate: task output goes above the queue prompt, narration is its status row', () => {
  const { input, output } = harness();
  const err = new EventEmitter();
  err.isTTY = true;
  err.columns = 80;
  err.chunks = [];
  err.write = (s) => { err.chunks.push(String(s)); return true; };
  const editor = new LineEditor({ input, output, gateStreams: [output, err] });
  try {
    editor.startQueueCapture({ onSubmit: () => {}, prompt: 'queue ❯ ' });
    type(input, 'abc');
    output.chunks.length = 0;
    output.write('tool output line\n');
    const printed = output.chunks.join('');
    assert.match(printed, /tool output line\n/);
    assert.ok(printed.indexOf('tool output line') < printed.lastIndexOf('queue ❯ abc'),
      'queue prompt repaints below task output');
    // Narration status redraw: becomes the footer status row, not a write
    // fighting the prompt for the same line.
    output.chunks.length = 0;
    err.write('\r\x1b[2K⠋ Thinking · 3s');
    assert.equal(err.chunks.length, 0, 'status redraw is not written raw');
    assert.match(output.chunks.join(''), /Thinking · 3s\r\nqueue ❯ abc/);
    // Narration stop clears the status row.
    output.chunks.length = 0;
    err.write('\r\x1b[2K');
    assert.doesNotMatch(output.chunks.join(''), /Thinking/);
    editor.stopQueueCapture();
    // Gate is inert outside queue capture.
    output.chunks.length = 0;
    output.write('plain\n');
    assert.deepEqual(output.chunks, ['plain\n']);
  } finally {
    editor.close();
  }
});

/* ---------- real PTY, stub gateway ---------- */

const PY = spawnSync('python3', ['--version'], { encoding: 'utf8' });
const ptyAvailable = PY.status === 0;

const DRIVER = String.raw`
import json, os, pty, select, sys, time
steps = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    if os.environ.get('MQ_STDOUT_FILE'):
        out_fd = os.open(os.environ['MQ_STDOUT_FILE'], os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
        os.dup2(out_fd, 1)
    os.chdir(os.environ['MQ_PROJECT'])
    os.execve(sys.argv[2], [sys.argv[2], os.environ['MQ_BIN'], '--scripted', '--no-update-check'], dict(os.environ))
out = b''
cursor = 0
results = []
def read_until(marker, timeout=30):
    global out, cursor
    needle = marker.encode()
    end = time.time() + timeout
    while time.time() < end:
        if os.environ.get('MQ_STDOUT_FILE'):
            try:
                with open(os.environ['MQ_STDOUT_FILE'], 'rb') as fh:
                    out = fh.read()
            except OSError:
                pass
        idx = out.find(needle, cursor)
        if idx >= 0:
            cursor = idx + len(needle)
            return True
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            out += chunk
    return False
for step in steps:
    if 'wait' in step:
        results.append([step['wait'], read_until(step['wait'], step.get('timeout', 30))])
    elif 'send' in step:
        os.write(fd, step['send'].encode().decode('unicode_escape').encode('latin1'))
    elif 'sleep' in step:
        time.sleep(step['sleep'])
time.sleep(0.8)
try:
    while True:
        r, _, _ = select.select([fd], [], [], 0.2)
        if not r:
            break
        chunk = os.read(fd, 65536)
        if not chunk:
            break
        out += chunk
except OSError:
    pass
try:
    os.close(fd)
except OSError:
    pass
print(json.dumps(results))
sys.stdout.write(out.decode('utf-8', 'replace'))
`;

function stubGateway() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          models: [{
            id: 'lab/dolphin-3-test', provider: 'kilo', providerLabel: 'Kilo (test)',
            label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none',
          }],
        }));
        return;
      }
      if (req.url === '/api/chat') {
        seen.push(JSON.parse(raw || '{}'));
        const n = seen.length;
        // The first task is long: queue typing happens while it runs.
        const delay = n === 1 ? 2_500 : 200;
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ text: `ANSWER ${n}: done.` }));
        }, delay);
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

async function runPty(steps, { stdoutFile = false } = {}) {
  const stub = await stubGateway();
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-mq-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(
    path.join(home, '.termux-code', 'config.json'),
    JSON.stringify({ gateway: stub.url }),
    'utf8',
  );
  const env = { ...process.env };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
    delete env[key];
  }
  Object.assign(env, {
    HOME: home,
    TERM: 'xterm',
    TERMUX_CODE_NO_UPDATE: '1',
    VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
    MQ_BIN: BIN,
    MQ_PROJECT: project,
  });
  if (stdoutFile) env.MQ_STDOUT_FILE = path.join(home, 'stdout.txt');
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn('python3', ['-c', DRIVER, JSON.stringify(steps), process.execPath], {
        cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
      child.on('error', reject);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
    assert.equal(out.code, 0, out.stderr);
    const [firstLine, ...rest] = out.stdout.split('\n');
    const results = JSON.parse(firstLine);
    for (const [marker, ok] of results) assert.equal(ok, true, `never saw: ${marker}`);
    const clean = rest.join('\n').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    const prompts = stub.seen.map((body) => {
      const users = (body.messages || []).filter((m) => m?.role === 'user');
      return users.at(-1)?.content;
    });
    return { clean, prompts };
  } finally {
    await new Promise((resolve) => stub.server.close(resolve));
    await fs.rm(home, { recursive: true, force: true });
  }
}

test('PTY: continue + a second prompt queued mid-task run in order after it', {
  skip: !ptyAvailable, timeout: 120_000,
}, async () => {
  const { clean, prompts } = await runPty([
    { wait: '❯' },
    { send: 'first task please\r' },
    { wait: '[queue] type a message' },
    { send: 'continue\r' },
    { wait: 'queued (1): continue' },
    { send: 'second task please\r' },
    { wait: 'queued (2): second task' },
    { send: '/queue\r' },
    { wait: 'queued (2) · sends in order when this task finishes' },
    { wait: 'ANSWER 3', timeout: 60 },
    { send: '/exit\r' },
  ]);
  assert.deepEqual(prompts, ['first task please', 'continue', 'second task please']);
  // Each task's answer/report lands before the next queued task starts.
  const order = [
    'ANSWER 1', 'sending queued message (1 left): continue',
    'ANSWER 2', 'sending queued message (0 left): second task',
    'ANSWER 3',
  ].map((marker) => clean.indexOf(marker));
  assert.ok(order.every((i) => i >= 0), clean.slice(-2000));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test('PTY: /queue remove-last + clear while running; ctrl-c holds, /queue send releases', {
  skip: !ptyAvailable, timeout: 120_000,
}, async () => {
  const { clean, prompts } = await runPty([
    { wait: '❯' },
    { send: 'long first task\r' },
    { wait: '[queue] type a message' },
    { send: 'drop me\r' },
    { wait: 'queued (1): drop me' },
    { send: 'keep me\r' },
    { wait: 'queued (2): keep me' },
    { send: '/queue remove-last\r' },
    { wait: 'removed last queued message: keep me' },
    { send: 'also drop\r' },
    { wait: 'queued (2): also drop' },
    { send: '/queue clear\r' },
    { wait: 'queue cleared: dropped 2' },
    { send: 'held one\r' },
    { wait: 'queued (1): held one' },
    { send: '\\u0003' },
    { wait: 'held after ctrl-c' },
    { wait: 'Not done yet:', timeout: 60 },
    { send: '/queue\r' },
    { wait: 'held after ctrl-c, not auto-sending' },
    { send: '/queue send\r' },
    { wait: 'sending queued message (0 left): held one' },
    { wait: 'ANSWER', timeout: 60 },
    { send: '/exit\r' },
  ]);
  // Cleared/removed messages never reached the model; the held one did,
  // only after /queue send.
  assert.deepEqual(prompts, ['held one']);
  assert.match(clean, /\[interrupt\] stopping this turn; session kept\./);
});


test('PTY readline path (stdout not a TTY): typed lines queue during the task', {
  skip: !ptyAvailable, timeout: 120_000,
}, async () => {
  const { prompts } = await runPty([
    { wait: '❯' },
    { send: 'first task please\r' },
    { wait: '[queue] type a message' },
    { send: 'continue\r' },
    { wait: 'queued (1): continue' },
    { send: 'second task please\r' },
    { wait: 'queued (2): second task' },
    { wait: 'ANSWER 3', timeout: 60 },
    { send: '/exit\r' },
  ], { stdoutFile: true });
  assert.deepEqual(prompts, ['first task please', 'continue', 'second task please']);
});

test('PTY: /status mid-task prints the live snapshot and is not queued', {
  skip: !ptyAvailable, timeout: 120_000,
}, async () => {
  const { clean, prompts } = await runPty([
    { wait: '❯' },
    { send: 'first task please\r' },
    { wait: '[queue] type a message' },
    { send: 'continue\r' },
    { wait: 'queued (1): continue' },
    { send: '/status\r' },
    { wait: '[status] [' },
    { wait: 'queued follow-ups 1' },
    { wait: 'ANSWER 2', timeout: 60 },
    { send: '/exit\r' },
  ]);
  assert.deepEqual(prompts, ['first task please', 'continue'],
    '/status answered locally, never sent to the model');
  assert.match(clean, /\[status\] \[(waiting|working|stalled|retrying)\] step \d+(\/\d+)? · step \d+s · total \d+s/);
  assert.match(clean, /\[status\] now: .* · last progress \d+s ago:/);
  const beforeStatus = clean.split('[status] ')[0];
  assert.doesNotMatch(beforeStatus, /last progress \d+s ago:|switches route if no progress|\[step \d+\/\d+\]/);
});
