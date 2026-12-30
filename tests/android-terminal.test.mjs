/**
 * P-C Part 2: Android/Termux terminal robustness.
 * Long UTF-8 paste, multi-byte backspace, 40/120-column wrapping and error
 * rendering, Ctrl-C checkpoint/report, and Termux path fallbacks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs, mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';

import { LineEditor } from '../lib/line-editor.mjs';
import { wrap, visible, box } from '../lib/tui.mjs';
import { formatProviderUnavailable } from '../lib/error-clarity.mjs';
import { turn, statusBarText, statusPanelText } from '../bin/termux-code.mjs';
import { listOpenCheckpoints, checkpointSnapshot, readTaskCheckpoint, writeTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { resolveHomeDir, resolveTempDir, pythonSearchPath } from '../lib/platform-paths.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

async function captureConsole(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { result: await fn(), lines }; } finally { console.log = realLog; }
}
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const SGR_OR_NOTHING = /\x1b(?!\[[0-9;]*m)/;

function harness(columns = 80) {
  const input = new EventEmitter();
  input.isTTY = true;
  input.setRawMode = () => {};
  input.resume = () => {};
  input.pause = () => {};
  const output = new EventEmitter();
  output.isTTY = true;
  output.columns = columns;
  output.rows = 24;
  output.chunks = [];
  output.write = (s) => { output.chunks.push(String(s)); return true; };
  return { input, output };
}

function question(editor, prompt = '> ') {
  return new Promise((resolve) => editor.question(prompt, resolve));
}

/** 100,000 characters of multi-byte UTF-8 with many lines, in order. */
function bigPaste() {
  let text = '';
  let i = 0;
  while ([...text].length < 100_000) {
    text += `line ${String(i).padStart(4, '0')}: café 中文 😀 ${'x'.repeat(12)}\n`;
    i += 1;
  }
  return [...text].slice(0, 100_000).join('');
}

test('100,000-char UTF-8 paste arrives intact in one chunk and in many small chunks', async () => {
  const text = bigPaste();
  assert.equal([...text].length, 100_000);
  assert.match(text, /café 中文 😀/);

  const { input, output } = harness();
  const editor = new LineEditor({ input, output, maxLines: 4 });
  try {
    // One plain multi-line chunk (Termux can deliver a paste as one read).
    const onePlain = question(editor);
    input.emit('data', Buffer.from(text));
    input.emit('data', Buffer.from('\r'));
    assert.equal(await onePlain, text, 'one plain chunk must not drop or reorder lines');

    // One bracketed chunk.
    const oneBracket = question(editor);
    input.emit('data', Buffer.from('\x1b[200~' + text + '\x1b[201~'));
    input.emit('data', Buffer.from('\r'));
    assert.equal(await oneBracket, text, 'one bracketed chunk must arrive whole');

    // Bracketed paste arriving in many tiny chunks (splits UTF-8 sequences and markers).
    const manyBracket = question(editor);
    const wire = Buffer.from('\x1b[200~' + text + '\x1b[201~');
    for (let i = 0; i < wire.length; i += 13) {
      input.emit('data', wire.subarray(i, i + 13));
    }
    input.emit('data', Buffer.from('\r'));
    assert.equal(await manyBracket, text, 'many small chunks must keep order and every character');

    // Plain single-line 100k paste in many medium chunks (no bracket markers).
    const singleLine = [...text].slice(0, 99_998).join('').replace(/\n/g, ' ') + '中😀';
    assert.equal([...singleLine].length, 100_000);
    const plainChunks = question(editor);
    const bytes = Buffer.from(singleLine);
    for (let i = 0; i < bytes.length; i += 1024) {
      input.emit('data', bytes.subarray(i, i + 1024));
    }
    input.emit('data', Buffer.from('\r'));
    assert.equal(await plainChunks, singleLine, 'plain chunk stream must arrive in order');
  } finally {
    editor.close();
  }
});

test('backspace and arrows treat a multi-byte or combining character as one unit', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    input.emit('data', Buffer.from('a😀中e\u0301'));
    assert.equal(editor.text, 'a😀中e\u0301');
    input.emit('data', Buffer.from('\x7f'));
    assert.equal(editor.text, 'a😀中', 'combining sequence removed as one character');
    input.emit('data', Buffer.from('\x7f'));
    assert.equal(editor.text, 'a😀', 'CJK character removed whole');
    input.emit('data', Buffer.from('\x7f'));
    assert.equal(editor.text, 'a', 'emoji surrogate pair removed whole');
    input.emit('data', Buffer.from('\x7f'));
    assert.equal(editor.text, '');
    input.emit('data', Buffer.from('x😀y'));
    input.emit('data', Buffer.from('\x1b[D\x1b[D')); // left twice: after x
    input.emit('data', Buffer.from('\x7f'));
    assert.equal(editor.text, '😀y', 'left arrow moved over the emoji as one character');
    input.emit('data', Buffer.from('\r'));
    assert.equal(await answer, '😀y');
  } finally {
    editor.close();
  }
});

test('wrap is readable at 40 and 120 columns and strips control/escape garbage', () => {
  const long = `provider unavailable (freeai/free-ai): no answer after 90s — ` +
    `https://example.test/${'very-long-path-segment/'.repeat(12)}?token=${'x'.repeat(60)} ` +
    `\x1b]0;bad-title\x07\x1b[2Jtail words still readable`;
  for (const cols of [40, 120]) {
    const lines = wrap(long, cols);
    assert.ok(lines.length > 1);
    for (const line of lines) {
      assert.ok(visible(line) <= cols, `${cols} col overflow: ${JSON.stringify(line)}`);
      assert.doesNotMatch(line, SGR_OR_NOTHING, 'no non-SGR escape sequence survives');
      assert.doesNotMatch(line, /[\x00-\x08\x0b-\x1f\x7f]/, 'no raw control byte survives');
    }
    const flat = lines.join(' ');
    assert.match(flat, /provider unavailable/);
    assert.match(flat, /very-long-path-segment/);
    assert.match(flat, /tail words still readable/);
    assert.doesNotMatch(flat, /bad-title/);
  }
  // Direct 40 vs 120 behavior: long URL/path tokens split, plain words stay whole.
  const pathToken = 'https://example.test/' + 'segment/'.repeat(12);
  const pathLines = wrap(pathToken, 40);
  assert.ok(pathLines.every((l) => visible(l) <= 40), 'no path line overflows 40 cols');
  assert.equal(pathLines.join(''), pathToken, 'delimiter-aware split preserves the exact path');
  assert.equal(pathLines.length > 1, true);
  assert.ok(pathLines[0].endsWith('/'), 'first split lands on a slash boundary');
  assert.deepEqual(wrap(pathToken, 120).map((l) => visible(l)), [117]);
  assert.deepEqual(wrap('a'.repeat(85), 40), ['a'.repeat(85)], 'plain over-long word stays whole');
});

test('status line, status panel and error line stay readable at 40 columns', () => {
  const model = { id: 'deepseek-v4.1-flash-uncensored-with-a-long-name', provider: 'freeai', label: 'Free AI 35B Uncensored (no key)' };
  const metrics = { usage: { prompt: 12345, completion: 678 } };
  const bar = statusBarText({ model, metrics, root: ROOT, columns: 40 });
  assert.ok(visible(bar) <= 37, `status bar fits 40 columns: ${visible(bar)}`);
  assert.doesNotMatch(bar, SGR_OR_NOTHING);

  const panel = statusPanelText({
    model, permissionMode: 'auto', usage: { tokens: 13023, window: 128000, ratio: 0.1 },
    todos: [{ text: 'check the output', done: false }], git: null, columns: 40,
  });
  for (const line of panel.split('\n')) {
    assert.ok(visible(line) <= 40, `status panel line fits 40: ${JSON.stringify(line)}`);
    assert.doesNotMatch(line, SGR_OR_NOTHING);
    assert.doesNotMatch(line.replace(/\x1b\[[0-9;]*m/g, ''), /[\x00-\x1f\x7f]/, 'only SGR escapes, no control garbage');
  }

  const err = formatProviderUnavailable('freeai/free-ai', {
    elapsedMs: 90_000,
    detail: `https://example.test/${'route/'.repeat(20)} \x1b]0;title\x07\x1b[2J\x07`,
  });
  const rendered = box(wrap(err.line, 34), { w: 40, title: 'error' });
  for (const line of rendered.split('\n')) {
    assert.ok(visible(line) <= 40, `error line fits 40: ${JSON.stringify(line)}`);
    assert.doesNotMatch(line, SGR_OR_NOTHING);
    assert.doesNotMatch(line.replace(/\x1b\[[0-9;]*m/g, ''), /[\x00-\x1f\x7f]/, 'only SGR escapes, no control garbage');
  }
  const flat = rendered.replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ');
  assert.match(flat, /provider unavailable/);
  assert.match(flat, /not a code defect/);
  assert.doesNotMatch(flat, /title/);
});

/* ---------- real PTY Ctrl-C: checkpoint saved, partial state, no fake done ---------- */

const PY = spawnSync('python3', ['--version'], { encoding: 'utf8' });
const ptyAvailable = PY.status === 0;
const PTY_DRIVER = String.raw`
import json, os, pty, select, sys, time
steps = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.chdir(os.environ['ANDROID_PROJECT'])
    os.execve(sys.argv[2], [sys.argv[2], os.environ['ANDROID_BIN'], '--scripted', '--no-update-check'], dict(os.environ))
out = b''
cursor = 0
results = []
def read_until(marker, timeout=30):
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
        results.append([step['wait'], read_until(step['wait'], step.get('timeout', 35))])
    elif 'send' in step:
        os.write(fd, step['send'].encode().decode('unicode_escape').encode('latin1'))
    elif 'sleep' in step:
        time.sleep(step['sleep'])
    elif 'waitFile' in step:
        end = time.time() + step.get('timeout', 35)
        ok = False
        while time.time() < end:
            if os.path.exists(step['waitFile']):
                ok = True
                break
            time.sleep(0.05)
        results.append([step['waitFile'], ok])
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

async function delayGateway(seenFile) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{
          id: 'lab/dolphin-3-test', provider: 'kilo', providerLabel: 'Kilo (test)',
          label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none',
        }] }));
        return;
      }
      if (req.url === '/api/chat') {
        seen.push(JSON.parse(raw || '{}'));
        if (seenFile) fs.writeFile(seenFile, '1').catch(() => {});
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ text: 'late answer' }));
          }
        }, 20_000);
        req.on('close', () => clearTimeout(timer));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, seen, url: `http://127.0.0.1:${server.address().port}` };
}

test('PTY Ctrl-C stops the task, saves a partial checkpoint with next step, and prints no done claim', {
  skip: !ptyAvailable, timeout: 120_000,
}, async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-android-pty-'));
  const project = path.join(home, 'project');
  const seenFile = path.join(home, 'gateway-seen');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  const stub = await delayGateway(seenFile);
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: stub.url }), 'utf8');
  const env = { ...process.env };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete env[key];
  Object.assign(env, {
    HOME: home,
    TERM: 'xterm',
    TERMUX_CODE_NO_UPDATE: '1',
    VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
    ANDROID_BIN: BIN,
    ANDROID_PROJECT: project,
  });
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn('python3', ['-c', PTY_DRIVER, JSON.stringify([
        { wait: '❯' },
        { send: 'Create a file notes.txt with the word hello.\\r' },
        { wait: '[queue] type a message' },
        { waitFile: seenFile, timeout: 35 },
        { send: '\\u0003' },
        { wait: '[interrupt] stopping this turn; session kept.' },
        { wait: 'Not done yet:' },
        { send: '/exit\\r' },
      ]), process.execPath], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
    assert.ok(stub.seen.length >= 1, `the scripted task reached the local stand-in gateway\n${rest.join('').slice(-2000)}`);
    const cleanOut = rest.join('\n').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    assert.match(cleanOut, /Not done yet:/);
    assert.match(cleanOut, /Next: type continue/);
    assert.match(cleanOut, /type continue/i);
    assert.doesNotMatch(cleanOut, /Done: all items verified|task complete and verified|Task complete: verified/i);
    assert.match(cleanOut, /Not done yet:|turn was cancelled before finishing/i);

    const open = await listOpenCheckpoints(project);
    assert.ok(open.length >= 1, 'Ctrl-C saved an open checkpoint');
    const record = open[0];
    assert.equal(record.completionState, 'partial', 'checkpoint records partial state');
    assert.match(record.prompt || '', /Create a file notes\.txt/);
    assert.ok(record.unverified?.nextStep, 'checkpoint names the next step');
    assert.match(record.unverified.nextStep, /resume|check/i);
  } finally {
    await new Promise((resolve) => stub.server.close(resolve));
    await fs.rm(home, { recursive: true, force: true });
  }
});

/* ---------- Termux path fallbacks and Android-shaped restart/resume ---------- */

test('Termux path lookups use real env/PREFIX and fall back without guessing', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'tc-termux-paths-'));
  try {
    const prefix = path.join(base, 'com.termux', 'files', 'usr');
    const expectedHome = path.join(base, 'com.termux', 'files', 'home');
    assert.equal(resolveHomeDir({
      env: { PREFIX: prefix },
      homedir: () => { throw new Error('no passwd entry'); },
      fallback: '/should-not-be-used',
    }), expectedHome, 'PREFIX gives the real Termux home sibling');
    assert.equal(resolveHomeDir({
      env: {},
      homedir: () => { throw new Error('no passwd entry'); },
      fallback: base,
    }), path.resolve(base), 'fallback is used when HOME and homedir both fail');
    assert.equal(resolveHomeDir({
      env: { HOME: path.join(base, 'custom-home') },
      homedir: () => '/ignored',
    }), path.join(base, 'custom-home'), 'HOME wins when set');

    const tmp = resolveTempDir({
      env: { TMPDIR: '' },
      homeDir: expectedHome,
      tmpdir: () => { throw new Error('no tmpdir'); },
    });
    assert.equal(tmp, path.join(expectedHome, '.termux-code', 'tmp'));
    assert.ok(statSync(tmp).isDirectory(), 'fallback temp directory was created');
    assert.equal(resolveTempDir({
      env: { TMPDIR: path.join(base, 'real-tmp') },
      homeDir: expectedHome,
      tmpdir: () => '/ignored',
    }), path.join(base, 'real-tmp'), 'explicit TMPDIR wins and is created');

    const withPrefix = pythonSearchPath({ env: { PREFIX: prefix, PATH: '/custom/bin' }, delimiter: ':' });
    assert.equal(withPrefix.split(':').slice(0, 2).join(':'), `${path.join(prefix, 'bin')}:/custom/bin`);
    assert.ok(withPrefix.endsWith('/usr/local/bin:/usr/bin:/bin'));
    const fallbackPath = pythonSearchPath({ env: {}, delimiter: ':' });
    assert.equal(fallbackPath, '/usr/local/bin:/usr/bin:/bin', 'fallback PATH has standard bins, no guessed Termux path');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('Android-shaped restart: a resumed task in a Termux-style home restores partial state and rejects false Done', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-android-resume-'));
  const androidRoot = path.join(root, 'com.termux', 'files', 'home', 'project space ü');
  try {
    await fs.mkdir(androidRoot, { recursive: true });
    const sessionId = 'android-session';
    const prompt = 'Finish the Android task: write notes.txt and run the check.';
    await writeTaskCheckpoint(androidRoot, checkpointSnapshot({
      coding: true, inspected: true, changed: false, tested: false, blocked: false, urls: [], visitedUrls: new Set(),
    }, {
      prompt,
      stopReason: 'interrupted',
      sessionId,
      plan: ['Write notes.txt', 'Run the check'],
      completionState: 'partial',
      unverified: { check: 'node --test', reason: 'stopped by ctrl-c before finishing', nextStep: 'resume from the checkpoint; run the check' },
    }));
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'continue' }];
    const metrics = {};
    const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake' };
    const { lines } = await captureConsole(async () => turn(model, messages, null, androidRoot, async () => ({
      text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' },
    }), {}, {
      sessionId, metrics, autoContinue: false, verify: { enabled: false },
      toolRunner: async () => 'ok',
    }));
    assert.ok(lines.length >= 0);
    const screen = messages.map((m) => String(m.content)).join('\n');
    assert.match(screen, /\[Recovered task checkpoint\]/);
    assert.match(screen, new RegExp(prompt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(screen, /Completion state recorded at the stop: partial/);
    assert.equal(metrics.stopReason, 'resume_unverified', 'a bare Done after resume is rejected while state is partial');
    const kept = await readTaskCheckpoint(androidRoot, sessionId);
    assert.ok(kept, 'checkpoint remains open after the rejected false Done');
    assert.equal(kept.prompt, prompt);
    assert.equal(kept.completionState, 'partial');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('shared home/tmp helpers do not reference a guessed Termux path', async () => {
  const modelSource = await fs.readFile(path.join(ROOT, 'lib', 'models.mjs'), 'utf8');
  const localVerify = await fs.readFile(path.join(ROOT, 'lib', 'local-verification.mjs'), 'utf8');
  assert.doesNotMatch(localVerify, /\/data\/data\/com\.termux/);
  assert.ok(modelSource.length > 0);
});
