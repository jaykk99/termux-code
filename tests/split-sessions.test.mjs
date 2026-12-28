/**
 * /split sessions and mid-task slash commands (2026-12-27).
 *
 * A slash command typed while a task runs executes at once against the
 * running session (built-ins, custom commands, MCP prompts, /split, /queue,
 * /status, /stop); a plain line queues and sends in order after the task.
 * /split opens extra sessions with their own model, messages, queue and
 * checkpoint; /split together puts sessions on one shared job with a brief,
 * plan, note board, shared file log, overlap warning and one finish check.
 *
 * Unit tests pin the state module; PTY tests drive the real CLI against a
 * stub gateway (no provider, no network).
 */
import { test } from 'node:test';
import { wrap, visible as tuiVisible } from '../lib/tui.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseSplitCommand, readSplitDefault, writeSplitDefault, pickSplitModel,
  createTeam, readTeam, postTeamNote, buildTeamNote, teamBriefFor,
  runTeamFinishCheck, recordSharedFile, formatSplitList, splitModelText,
  newSplitId, writeSplitRecord, listSplitRecords, allocateSplitNumber, splitRecordPath,
} from '../lib/split.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');

const MODELS = [
  { id: 'lab/dolphin-3-test', provider: 'kilo', providerLabel: 'Kilo (test)', label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none' },
  { id: 'lab/dolphin-4-test', provider: 'kilo', providerLabel: 'Kilo (test)', label: 'Dolphin 4 (test)', source: 'gateway', free: true, auth: 'none' },
  { id: 'lab/dolphin-5-test', provider: 'kilo', providerLabel: 'Kilo (test)', label: 'Dolphin 5 (test)', source: 'gateway', free: true, auth: 'none' },
];

/* ---------- unit: command parser + saved default ---------- */

test('/split parser reads open, together, list, switch, close, default and note', () => {
  assert.deepEqual(parseSplitCommand('/split'), { action: 'open', together: null, prompt: '', modelPin: null });
  const plain = parseSplitCommand('/split fix the tests');
  assert.equal(plain.action, 'open');
  assert.equal(plain.together, null);
  assert.equal(plain.prompt, 'fix the tests');
  const pin = parseSplitCommand('/split --model dolphin-4 build the page');
  assert.equal(pin.modelPin, 'dolphin-4');
  assert.equal(pin.prompt, 'build the page');
  const route = parseSplitCommand('/split --route kilo do work');
  assert.equal(route.routePin, 'kilo');
  assert.equal(route.prompt, 'do work');
  for (const line of ['/split together build it', '/split --together build it', '/split team build it']) {
    const p = parseSplitCommand(line);
    assert.equal(p.action, 'open', line);
    assert.equal(p.together, true, line);
    assert.equal(p.prompt, 'build it', line);
  }
  assert.equal(parseSplitCommand('/split together').together, true);
  assert.equal(parseSplitCommand('/split team').together, true);
  assert.equal(parseSplitCommand('/split --separate work').together, false);
  assert.equal(parseSplitCommand('/split list').action, 'list');
  assert.deepEqual(parseSplitCommand('/split switch 3'), { action: 'switch', number: 3 });
  assert.deepEqual(parseSplitCommand('/split close 2'), { action: 'close', number: 2 });
  assert.deepEqual(parseSplitCommand('/split default together'), { action: 'default', together: true });
  assert.deepEqual(parseSplitCommand('/split default separate'), { action: 'default', together: false });
  assert.deepEqual(parseSplitCommand('/split note all done'), { action: 'note', text: 'all done' });
  assert.equal(parseSplitCommand('split'), null);
  assert.equal(parseSplitCommand('/splitty'), null);
});

test('/split default saved to ~/.termux-code/split.json and read back', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-split-home-'));
  try {
    assert.deepEqual(await readSplitDefault(home), { together: false });
    await writeSplitDefault(home, { together: true });
    assert.deepEqual(await readSplitDefault(home), { together: true });
    await writeSplitDefault(home, { together: false });
    assert.deepEqual(await readSplitDefault(home), { together: false });
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

/* ---------- unit: model choice + session records ---------- */

test('pickSplitModel gives each session a different model and honors --model / --route', () => {
  const first = pickSplitModel(MODELS, { used: [{ provider: 'kilo', id: 'lab/dolphin-3-test' }] });
  assert.equal(first.model.id, 'lab/dolphin-4-test');
  const second = pickSplitModel(MODELS, {
    used: [{ provider: 'kilo', id: 'lab/dolphin-3-test' }, { provider: 'kilo', id: 'lab/dolphin-4-test' }],
  });
  assert.equal(second.model.id, 'lab/dolphin-5-test');
  assert.equal(pickSplitModel(MODELS, { pin: 'Dolphin 5' }).model.id, 'lab/dolphin-5-test');
  assert.equal(pickSplitModel(MODELS, { pin: 'kilo' }).model.id, 'lab/dolphin-3-test');
  const missing = pickSplitModel(MODELS, { pin: 'no-such-model-xyz' });
  assert.equal(missing.model, null);
  assert.match(missing.error, /no model or route matches/);
});

test('split records allocate numbers and list model, doing and state', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-split-rec-'));
  try {
    const one = {
      id: newSplitId(), number: 2, state: 'running', modelId: 'lab/dolphin-4-test',
      modelProvider: 'kilo', modelLabel: 'Dolphin 4 (test)', activity: 'fixing the parser',
      backend: 'detached', log: '.termux-code/splits/logs/x.log', sessionId: 'sess-two',
    };
    await writeSplitRecord(root, one);
    assert.equal(await allocateSplitNumber(root), 3);
    const live = await listSplitRecords(root);
    assert.equal(live.length, 1);
    const lines = formatSplitList(live, { number: 1, model: 'Dolphin 3 (test)', state: 'idle', activity: 'waiting for a prompt', sessionId: null });
    const text = lines.join('\n');
    assert.match(text, /session 1 \(main\)/);
    assert.match(text, /2\. session 2 · model Dolphin 4 \(test\) \(kilo · lab\/dolphin-4-test\)/);
    assert.match(text, /state running/);
    assert.match(text, /doing: fixing the parser/);
    assert.match(splitModelText(one), /Dolphin 4 \(test\)/);
    assert.ok(await fs.stat(splitRecordPath(root, one.id)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('/split list wraps on word boundaries at 40 cols without cutting a word', () => {
  const lines = formatSplitList([{
    id: 'x', number: 2, state: 'idle', modelLabel: 'Dolphin 4 (test)', modelProvider: 'kilo',
    modelId: 'lab/dolphin-4-test', activity: 'waiting for a prompt', log: '.termux-code/splits/logs/split-long-name.log',
    sessionId: '9216b458',
  }], { number: 1, model: 'Dolphin 3 (test)', state: 'idle', activity: 'waiting for a prompt', sessionId: null });
  const wrapped = lines.flatMap((line) => wrap(line.trim(), 38).map((part) => '  ' + part));
  for (const line of wrapped) assert.ok(tuiVisible(line) <= 40, `overflow: ${line}`);
  assert.ok(wrapped.length > lines.length, 'long rows actually wrapped');
  const flat = wrapped.join(' ');
  assert.match(flat, /Dolphin 4 \(test\)/);
  assert.match(flat, /waiting for a prompt/);
  assert.match(flat, /lab\/dolphin-4-test/);
  // No mid-word break inside a plain word.
  assert.doesNotMatch(flat, /sessio n|waitin g|prom pt/);
});

/* ---------- unit: team plan, notes, handoff, file log, finish once ---------- */

test('/split together team: shared plan, note board handoff, file log and one finish check', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-split-team-'));
  try {
    await fs.writeFile(path.join(root, 'server.mjs'), 'export const ok = true;\n', 'utf8');
    await fs.writeFile(path.join(root, 'shared.txt'), 'shared\n', 'utf8');
    const team = await createTeam(root, {
      brief: 'write server.mjs and tests',
      seats: [1, 2],
      members: [
        { number: 1, sessionId: 's1', model: 'Dolphin 3 (test)', role: 'main' },
        { number: 2, sessionId: 's2', model: 'Dolphin 4 (test)', role: 'split' },
      ],
    });
    assert.equal(team.brief, 'write server.mjs and tests');
    assert.deepEqual([...new Set(team.plan.map((s) => s.owner))].sort(), [1, 2]);

    // The old server.mjs on disk must be replaced and recorded by this run.
    await fs.writeFile(path.join(root, 'server.mjs'), 'export const ok = "updated";\n', 'utf8');
    await recordSharedFile(root, { from: { number: 1, sessionId: 's1', model: 'main' }, path: 'server.mjs', action: 'wrote', teamId: team.id });

    const first = await postTeamNote(root, team.id, { from: 1, answer: 'done: server.mjs, next is tests' });
    assert.equal(first.stepDone.status, 'done');
    assert.equal(first.stepDone.owner, 1);
    assert.ok(first.handoff, 'handoff recorded');
    assert.equal(first.handoff.from, 1);
    assert.equal(first.handoff.to, 2);
    const handed = first.team.plan.find((s) => s.handoff && s.owner === 2);
    assert.ok(handed, 'a step is owned by session 2 as the handoff');
    assert.equal(handed.status, 'open');

    const afterNote = await readTeam(root, team.id);
    const briefForTwo = teamBriefFor(afterNote, 2);
    assert.match(briefForTwo, /Shared brief: write server\.mjs and tests/);
    assert.match(briefForTwo, /Shared plan:/);
    assert.match(briefForTwo, /\[session 2 · open\].*tests/);
    assert.match(briefForTwo, /handed off by session 1/);
    assert.match(briefForTwo, /Shared note board:/);
    assert.match(briefForTwo, /session 1: done: server\.mjs, next is tests/);

    // The shared file log records who wrote what and warns on an overwrite.
    const childWrite = await recordSharedFile(root, { from: { number: 2, sessionId: 's2', model: 'child' }, path: 'shared.txt', action: 'wrote', teamId: team.id });
    assert.equal(childWrite.overlap, false);
    const mainWrite = await recordSharedFile(root, { from: { number: 1, sessionId: 's1', model: 'main' }, path: 'shared.txt', action: 'wrote', teamId: team.id });
    assert.equal(mainWrite.overlap, true);
    assert.match(mainWrite.message, /session 1 wrote shared\.txt/);
    assert.match(mainWrite.message, /Session 2 already wrote it/);
    const teamAfterWrite = await readTeam(root, team.id);
    const overlapNote = teamAfterWrite.notes.find((n) => n.overlap);
    assert.ok(overlapNote);
    assert.match(overlapNote.text, /file overlap: shared\.txt/);

    const second = await postTeamNote(root, team.id, { from: 2, text: buildTeamNote({ answer: 'done: tests' }) });
    assert.equal(second.note.text, 'done: tests');
    assert.ok(second.team.plan.every((s) => s.status === 'done'));

    const finish = await runTeamFinishCheck(root, team.id, { by: 2 });
    assert.equal(finish.ok, true);
    assert.equal(finish.finish.runs, 1);
    assert.match(finish.finish.report, /Shared finish check passed once/);
    assert.match(finish.finish.report, /session 1/);
    assert.match(finish.finish.report, /session 2/);
    assert.match(finish.finish.report, /tests/);
    const again = await runTeamFinishCheck(root, team.id, { by: 1 });
    assert.equal(again.already, true);
    assert.equal(again.finish.runs, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('finish check waits while a step is still open', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-split-open-'));
  try {
    const team = await createTeam(root, { brief: 'first; second', seats: [1, 2] });
    const pending = await runTeamFinishCheck(root, team.id, { by: 1 });
    assert.equal(pending.ok, false);
    assert.equal(pending.pending, true);
    assert.match(pending.message, /still open/);
    assert.equal((await readTeam(root, team.id)).finish, null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

/* ---------- PTY driver against a stub gateway ---------- */

const PY = spawnSync('python3', ['--version'], { encoding: 'utf8' });
const ptyAvailable = PY.status === 0;
const TMUX = spawnSync('tmux', ['-V'], { encoding: 'utf8' });
const tmuxAvailable = TMUX.status === 0;

const DRIVER = String.raw`
import json, os, pty, select, sys, time
steps = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.chdir(os.environ['SP_PROJECT'])
    os.execve(sys.argv[2], [sys.argv[2], os.environ['SP_BIN'], '--scripted', '--no-update-check'], dict(os.environ))
out = b''
cursor = 0
results = []
def read_until(marker, timeout=45):
    global out, cursor
    needle = marker.encode()
    end = time.time() + timeout
    while time.time() < end:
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
        ok = read_until(step['wait'], step.get('timeout', 45))
        results.append([step['wait'], ok])
        if not ok:
            break
    elif 'send' in step:
        os.write(fd, step['send'].encode().decode('unicode_escape').encode('latin1'))
    elif 'sleep' in step:
        time.sleep(step['sleep'])
time.sleep(0.6)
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

function stubGateway(replyFor) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: MODELS }));
        return;
      }
      if (req.url === '/api/chat') {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
        const users = (body.messages || []).filter((m) => m?.role === 'user');
        const lastUser = String(users.at(-1)?.content ?? '');
        const allText = users.map((m) => String(m.content ?? '')).join('\n');
        const entry = { body, lastUser, allText };
        seen.push(entry);
        const reply = replyFor(entry, seen) || { text: 'ANSWER: done.' };
        entry.reply = reply;
        const send = () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          const payload = { text: reply.text ?? '' };
          if (body.model && typeof body.model === 'object' && body.model.id) payload.servedModel = body.model.id;
          if (reply.toolCalls?.length) {
            payload.toolCalls = reply.toolCalls;
            payload.assistantMessage = { role: 'assistant', content: reply.text ?? '' };
          }
          res.end(JSON.stringify(payload));
        };
        const delay = reply.delay ?? 80;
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

async function runPtyCli({ steps, replyFor, extraEnv = {}, setup = null, timeoutMs = 150_000 }) {
  const stub = await stubGateway(replyFor);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-split-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: stub.url }), 'utf8');
  if (setup) await setup({ home, project });
  const env = { ...process.env };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete env[key];
  Object.assign(env, {
    HOME: home,
    TERM: 'xterm',
    TERMUX_CODE_NO_UPDATE: '1',
    TERMUX_CODE_NO_HOT_UPDATE: '1',
    VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
    TERMUX_CODE_SPLIT_BACKEND: 'detached',
    TERMUX_CODE_SPLIT_WAIT_MS: '40000',
    SP_BIN: BIN,
    SP_PROJECT: project,
    ...extraEnv,
  });
  const cleanup = async () => {
    await new Promise((resolve) => stub.server.close(resolve));
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch(() => {});
  };
  let out;
  try {
    out = await new Promise((resolve, reject) => {
      const child = spawn('python3', ['-c', DRIVER, JSON.stringify(steps), process.execPath], {
        cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      child.on('error', reject);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
  } catch (err) {
    await cleanup();
    throw err;
  }
  if (out.code !== 0) {
    await cleanup();
    throw new Error(`driver exited ${out.code}\nSTDOUT tail:\n${out.stdout.slice(-4000)}\nSTDERR tail:\n${out.stderr.slice(-2000)}`);
  }
  const [firstLine, ...rest] = out.stdout.split('\n');
  assert.doesNotThrow(() => JSON.parse(firstLine), `driver output: ${out.stdout.slice(0, 2000)}`);
  const results = JSON.parse(firstLine);
  const clean = rest.join('\n').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  try {
    for (const [marker, ok] of results) assert.equal(ok, true, `never saw: ${marker}\n--- output tail ---\n${clean.slice(-4500)}`);
  } catch (err) {
    let logs = '';
    try {
      const dir = path.join(project, '.termux-code', 'splits', 'logs');
      for (const f of await fs.readdir(dir)) {
        const body = await fs.readFile(path.join(dir, f), 'utf8');
        logs += `\n--- child log ${f} ---\n${body.slice(-3000)}`;
      }
    } catch { /* no logs */ }
    await cleanup();
    throw new Error(`${err.message}${logs}`);
  }
  return { clean, seen: stub.seen, home, project, cleanup };
}

async function readSessions(home) {
  const dir = path.join(home, '.termux-code', 'sessions');
  let files = [];
  try { files = await fs.readdir(dir); } catch { return []; }
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.jsonl')) continue;
    const text = await fs.readFile(path.join(dir, f), 'utf8');
    const lines = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    out.push({ file: f, id: f.slice(0, -6), text, messages: lines.filter((l) => l.type === 'message' || l.role) });
  }
  return out;
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

/* ---------- PTY: mid-task slash commands ---------- */

test('PTY: a slash command runs at once mid-task, a plain line queues and sends in order', {
  skip: !ptyAvailable, timeout: 150_000,
}, async () => {
  const ctx = await runPtyCli({
    setup: async ({ project }) => {
      await fs.mkdir(path.join(project, '.termux-code', 'commands'), { recursive: true });
      await fs.writeFile(path.join(project, '.termux-code', 'commands', 'ping.md'),
        '---\ndescription: ping test\n---\nSIDE-COMMAND-MARKER say pong\n', 'utf8');
    },
    replyFor: ({ lastUser }) => {
      if (lastUser.includes('SIDE-COMMAND-MARKER')) return { text: 'SIDE ANSWER PONG', delay: 150 };
      if (lastUser.includes('first task please')) return { text: 'ANSWER 1: done.', delay: 4000 };
      return { text: 'ANSWER 2: done.', delay: 100 };
    },
    steps: [
      { wait: '❯' },
      { send: 'first task please\r' },
      { wait: '[queue] type a message' },
      { send: 'queued line please\r' },
      { wait: 'queued (1): queued line' },
      { send: '/split list\r' },
      { wait: 'doing: first task please' },
      { send: '/ping\r' },
      { wait: '[command /ping' },
      { wait: 'SIDE ANSWER PONG' },
      { send: '/clear\r' },
      { wait: "can't do that while a task runs, /stop first" },
      { send: '/xyzzy\r' },
      { wait: 'Unknown command. /help for the list.' },
      { send: '/status\r' },
      { wait: 'queued follow-ups 1' },
      { wait: 'sending queued message (0 left): queued line', timeout: 60 },
      { wait: 'ANSWER 2', timeout: 60 },
      { send: '/exit\r' },
    ],
  });
  try {
    // The mid-task commands appeared before the first task's queued line sent.
    const order = [
      'doing: first task please',
      'SIDE ANSWER PONG',
      "can't do that while a task runs, /stop first",
      'Unknown command. /help for the list.',
      'queued follow-ups 1',
      'sending queued message (0 left): queued line',
      'ANSWER 2',
    ];
    const positions = order.map((m) => ctx.clean.indexOf(m));
    assert.ok(positions.every((i) => i >= 0), ctx.clean.slice(-3000));
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'commands ran in order, before the queued line sent');

    const lastUsers = ctx.seen.map((s) => s.lastUser);
    const idxFirst = lastUsers.findIndex((u) => u.includes('first task please'));
    const idxSide = lastUsers.findIndex((u) => u.includes('SIDE-COMMAND-MARKER'));
    const idxQueued = lastUsers.findIndex((u) => u.includes('queued line please'));
    assert.ok(idxFirst >= 0 && idxSide >= 0 && idxQueued > idxFirst, `main task calls were first and queued came after (first=${idxFirst} side=${idxSide} queued=${idxQueued})`);
    assert.ok(idxQueued > idxSide, 'the side command answered before the plain queued line sent');
    assert.ok(!JSON.stringify(ctx.seen[idxQueued].body.messages).includes('SIDE-COMMAND-MARKER'),
      'mid-task custom command did not enter the running conversation');
    // /clear was refused, so the queued line still sees the first task in its context.
    const queuedCall = ctx.seen[idxQueued];
    assert.ok(JSON.stringify(queuedCall.body.messages).includes('first task please'));
    assert.ok(JSON.stringify(queuedCall.body.messages).includes('ANSWER 1: done.'));
    // The slash commands never became messages sent to the model.
    assert.ok(lastUsers.filter((u) => u.includes('/xyzzy') || u.includes('/clear')).length === 0);
  } finally {
    await ctx.cleanup();
  }
});

/* ---------- PTY: /split twice, own models, no leak, overlap, close, exit ---------- */

test('PTY: /split twice gives 3 sessions with different models; no leak; overlap reported; close and exit leave no processes', {
  skip: !ptyAvailable, timeout: 180_000,
}, async () => {
  const ctx = await runPtyCli({
    replyFor: ({ allText }, seen) => {
      if (allText.includes('write shared.txt')) {
        const isMain = allText.includes('main only task');
        const count = seen.filter((s) => s.allText.includes('write shared.txt') && s.allText.includes('main only task') === isMain).length;
        if (count === 1) {
          return { text: '', toolCalls: [{ name: 'write_file', args: { path: 'shared.txt', content: 'shared content\n' } }], delay: 80 };
        }
        return { text: isMain ? 'ANSWER main: done.' : 'ANSWER child: done.', delay: 80 };
      }
      return { text: 'ANSWER: done.', delay: 80 };
    },
    steps: [
      { wait: '❯' },
      { send: '/split write shared.txt\r' },
      { wait: 'opened session 2', timeout: 45 },
      { sleep: 3 },
      { send: '/split list\r' },
      { wait: '2. session 2 · model Dolphin 4 (test)', timeout: 45 },
      { wait: 'waiting for a prompt', timeout: 35 },
      { send: '/split\r' },
      { wait: 'opened session 3', timeout: 45 },
      { send: '/split list\r' },
      { wait: '3. session 3 · model Dolphin 5 (test)', timeout: 45 },
      { send: 'main only task write shared.txt\r' },
      { wait: 'file overlap: session 1 wrote shared.txt', timeout: 60 },
      { wait: 'Session 2 already wrote it', timeout: 10 },
      { sleep: 2 },
      { send: '/split list\r' },
      { wait: '1. session 1 (main) · model Dolphin 3 (test)', timeout: 25 },
      { send: '/split close 2\r' },
      { wait: 'closed split session 2', timeout: 30 },
      { send: '/split list\r' },
      { wait: 'session 1 (main) · model Dolphin 3 (test)', timeout: 30 },
      { sleep: 1.2 },
      { send: '/exit\r' },
    ],
  });
  try {
    assert.match(ctx.clean, /opened session 2 · model Dolphin 4 \(test\)/);
    assert.match(ctx.clean, /opened session 3 · model Dolphin 5 \(test\)/);
    assert.match(ctx.clean, /file overlap: session 1 wrote shared\.txt\. Session 2 already wrote it; the new content replaces it\./);

    const recs = await listSplitRecords(ctx.project, { includeClosed: true });
    assert.equal(recs.length, 2, 'two split records');
    const byNum = new Map(recs.map((r) => [Number(r.number), r]));
    assert.equal(byNum.get(2).modelId, 'lab/dolphin-4-test');
    assert.equal(byNum.get(3).modelId, 'lab/dolphin-5-test');
    assert.notEqual(byNum.get(2).modelId, byNum.get(3).modelId);
    assert.notEqual(byNum.get(2).sessionId, byNum.get(3).sessionId);
    assert.equal(byNum.get(2).closed, true, 'session 2 closed explicitly');
    assert.equal(byNum.get(3).closed, true, 'session 3 closed when main exited');
    assert.equal(byNum.get(2).state, 'closed');
    assert.equal(byNum.get(3).state, 'closed');
    assert.equal(pidAlive(byNum.get(2).pid), false, 'closed session 2 process is gone');
    assert.equal(pidAlive(byNum.get(3).pid), false, 'session 3 process is gone after main exited');

    // Each session has its own saved messages; the main prompt and slash
    // commands never leaked into the other sessions.
    const sessions = await readSessions(ctx.home);
    assert.ok(sessions.length >= 3, `expected 3 session files, saw ${sessions.length}`);
    const mainSession = sessions.find((s) => s.text.includes('main only task'));
    assert.ok(mainSession, 'main session saved the main prompt');
    const splitTwo = sessions.find((s) => s.id === byNum.get(2).sessionId);
    const splitThree = sessions.find((s) => s.id === byNum.get(3).sessionId);
    assert.ok(splitTwo && splitThree, 'split session files exist under their own ids');
    assert.ok(splitTwo.text.includes('write shared.txt'), 'session 2 kept its own prompt');
    assert.ok(!splitTwo.text.includes('main only task'), 'main prompt did not leak into session 2');
    assert.ok(!splitThree.text.includes('main only task'), 'main prompt did not leak into session 3');
    assert.ok(!splitThree.text.includes('/split'), 'slash command text did not leak into session 3');
    assert.ok(!mainSession.text.includes('SIDE-COMMAND'), 'no side command leak');
    assert.notEqual(mainSession.id, splitTwo.id);
    assert.notEqual(splitTwo.id, splitThree.id);

    // Both sessions wrote shared.txt; the shared file log has both writers.
    const filelog = JSON.parse(await fs.readFile(path.join(ctx.project, '.termux-code', 'splits', 'filelog.json'), 'utf8'));
    const writers = new Set(filelog.files.filter((f) => f.path === 'shared.txt').map((f) => f.number));
    assert.deepEqual([...writers].sort(), [1, 2]);
    assert.ok(await fs.stat(path.join(ctx.project, 'shared.txt')));
  } finally {
    await ctx.cleanup();
  }
});

/* ---------- PTY: /split together team job ---------- */

test('PTY: /split together shares one plan, notes show in both, handoff is picked up and finish passes once', {
  skip: !ptyAvailable, timeout: 180_000,
}, async () => {
  const ctx = await runPtyCli({
    setup: async ({ project }) => {
      await fs.writeFile(path.join(project, 'server.mjs'), 'export const ok = true;\n', 'utf8');
    },
    replyFor: ({ allText }, seen) => {
      if (allText.includes('[Team mode · session 2')) return { text: 'done: tests', delay: 200 };
      if (allText.includes('[Team mode · session 1')) {
        const count = seen.filter((s) => s.allText.includes('[Team mode · session 1')).length;
        if (count === 1) {
          return { text: '', toolCalls: [{ name: 'write_file', args: { path: 'server.mjs', content: 'export const ok = "updated";\n' } }], delay: 150 };
        }
        return { text: 'done: server.mjs, next is tests', delay: 250 };
      }
      return { text: 'ANSWER: done.', delay: 80 };
    },
    steps: [
      { wait: '❯' },
      { send: '/split together write server.mjs and tests\r' },
      { wait: 'opened session 2', timeout: 45 },
      { wait: '[team] session 1 note: done: server.mjs, next is tests', timeout: 60 },
      { wait: '[team] note from session 2: done: tests', timeout: 60 },
      { wait: 'Shared finish check passed once', timeout: 60 },
      { send: '/split list\r' },
      { wait: '2. session 2 · model Dolphin 4 (test) (kilo', timeout: 30 },
      { sleep: 0.4 },
      { send: '/split close 2\r' },
      { wait: 'closed split session 2', timeout: 30 },
      { send: '/exit\r' },
    ],
  });
  try {
    assert.match(ctx.clean, /team team-[a-z0-9-]+ · shared job: write server\.mjs and tests/);
    const finishLines = ctx.clean.split('Shared finish check passed once').length - 1;
    assert.equal(finishLines, 1, 'shared finish check reports once in the main session');

    const teamDir = path.join(ctx.project, '.termux-code', 'splits', 'teams');
    const teamIds = await fs.readdir(teamDir);
    assert.equal(teamIds.length, 1, 'one shared team job');
    const team = await readTeam(ctx.project, teamIds[0]);
    assert.equal(team.brief, 'write server.mjs and tests');
    assert.ok(team.plan.every((s) => s.status === 'done'), 'every shared step is done');
    assert.deepEqual(team.members.map((m) => Number(m.number)).sort(), [1, 2]);
    assert.notEqual(team.members[0].model, team.members[1].model, 'two sessions use different models');
    assert.ok(team.handoffs.some((h) => Number(h.from) === 1 && Number(h.to) === 2), 'handoff from session 1 to 2');
    assert.ok(team.notes.some((n) => Number(n.from) === 1 && /next is tests/.test(n.text)));
    assert.ok(team.notes.some((n) => Number(n.from) === 2 && /done: tests/.test(n.text)));
    assert.equal(team.finish.ok, true);
    assert.equal(team.finish.runs, 1, 'finish check ran once');
    assert.match(team.finish.report, /^Shared finish check passed once: session 1 .*session 2/m);
    assert.match(team.finish.report, /session 1 .*steps:/);
    assert.match(team.finish.report, /session 2 .*tests/);

    const recs = await listSplitRecords(ctx.project, { includeClosed: true });
    assert.equal(recs.length, 1);
    const rec = recs[0];
    assert.equal(rec.mode, 'together');
    assert.equal(rec.teamId, team.id);
    assert.equal(rec.closed, true);
    assert.equal(pidAlive(rec.pid), false, 'split session process is gone');

    // The child session's own transcript carries the shared brief, the note
    // board with session 1's handoff and the step owned by session 2.
    const sessions = await readSessions(ctx.home);
    const childSession = sessions.find((s) => s.id === rec.sessionId);
    assert.ok(childSession, 'child session file exists');
    assert.match(childSession.text, /Shared brief: write server\.mjs and tests/);
    assert.match(childSession.text, /Shared note board:/);
    assert.match(childSession.text, /session 1: done: server\.mjs, next is tests/);
    assert.match(childSession.text, /\[session 2 · open\][^\n]*tests/);
    assert.match(childSession.text, /handed off by session 1/);
    // Main session also carried the shared brief and plan.
    const mainSession = sessions.find((s) => s.id !== rec.sessionId && s.text.includes('write server.mjs and tests'));
    assert.ok(mainSession, 'main session carried the shared prompt');
    assert.match(mainSession.text, /Shared plan:/);

    // Child live log shows the note from the other session and its own work.
    const logText = await fs.readFile(path.join(ctx.project, rec.log), 'utf8');
    assert.match(logText, /\[team\] note from session 1: done: server\.mjs, next is tests/);
    assert.match(logText, /\[team\] session 2 note: done: tests/);
    assert.match(logText, /Shared finish check passed once/);
  } finally {
    await ctx.cleanup();
  }
});

test('PTY: forced together default makes plain /split start as a team', {
  skip: !ptyAvailable, timeout: 150_000,
}, async () => {
  const ctx = await runPtyCli({
    setup: async ({ home }) => {
      await fs.writeFile(path.join(home, '.termux-code', 'split.json'), JSON.stringify({ version: 1, together: true }), 'utf8');
    },
    replyFor: ({ allText }) => {
      if (allText.includes('[Team mode · session 2')) return { text: 'done: child part', delay: 200 };
      if (allText.includes('[Team mode · session 1')) return { text: 'done: main part, next is child part', delay: 400 };
      if (allText.includes('saved mode job')) return { text: 'done: main part, next is child part', delay: 400 };
      return { text: 'ANSWER: done.', delay: 80 };
    },
    steps: [
      { wait: '❯' },
      { send: '/split default\r' },
      { wait: '/split default: together', timeout: 15 },
      { send: '/split saved mode job\r' },
      { wait: 'opened session 2', timeout: 45 },
      { wait: 'together team', timeout: 15 },
      { wait: 'Shared finish check passed once', timeout: 60 },
      { send: '/split close 2\r' },
      { wait: 'closed split session 2', timeout: 30 },
      { send: '/exit\r' },
    ],
  });
  try {
    const recs = await listSplitRecords(ctx.project, { includeClosed: true });
    assert.equal(recs.length, 1);
    assert.equal(recs[0].mode, 'together', 'saved default put plain /split into together mode');
    const teamIds = await fs.readdir(path.join(ctx.project, '.termux-code', 'splits', 'teams'));
    const team = await readTeam(ctx.project, teamIds[0]);
    assert.equal(team.finish.ok, true);
    assert.equal(team.finish.runs, 1);
    assert.ok(team.notes.some((n) => Number(n.from) === 2 && /child part/.test(n.text)));
    assert.ok(team.notes.some((n) => Number(n.from) === 1 && /main part/.test(n.text)));
  } finally {
    await ctx.cleanup();
  }
});

/* ---------- PTY: tmux backend uses a real window and cleans it up ---------- */

test('PTY: tmux backend opens a real tmux window and closing removes the session', {
  skip: !ptyAvailable || !tmuxAvailable, timeout: 150_000,
}, async () => {
  const ctx = await runPtyCli({
    extraEnv: { TERMUX_CODE_SPLIT_BACKEND: 'tmux' },
    replyFor: () => ({ text: 'ANSWER: done.', delay: 80 }),
    steps: [
      { wait: '❯' },
      { send: '/split\r' },
      { wait: 'opened session 2', timeout: 45 },
      { send: '/split list\r' },
      { wait: 'tmux window', timeout: 20 },
      { wait: '2. session 2 · model Dolphin 4 (test)', timeout: 20 },
      { send: '/split close 2\r' },
      { wait: 'closed split session 2', timeout: 30 },
      { send: '/exit\r' },
    ],
  });
  try {
    assert.match(ctx.clean, /opened session 2 · model Dolphin 4 \(test\).*tmux window @\d+/);
    const recs = await listSplitRecords(ctx.project, { includeClosed: true });
    assert.equal(recs.length, 1);
    const rec = recs[0];
    assert.equal(rec.backend, 'tmux');
    assert.equal(rec.closed, true);
    assert.ok(rec.tmuxTarget, 'tmux target recorded');
    const alive = spawnSync('tmux', ['list-panes', '-t', String(rec.tmuxTarget)], { encoding: 'utf8', timeout: 2000 });
    assert.notEqual(alive.status, 0, 'tmux window is gone after close');
    if (rec.tmuxSession) {
      const has = spawnSync('tmux', ['has-session', '-t', String(rec.tmuxSession)], { encoding: 'utf8', timeout: 2000 });
      assert.notEqual(has.status, 0, 'private tmux session is gone');
    }
    assert.ok(await fs.stat(path.join(ctx.project, rec.log)), 'live log file exists');
  } finally {
    await ctx.cleanup();
  }
});
