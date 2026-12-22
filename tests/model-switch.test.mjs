/**
 * /model must switch the model mid-session, not only at startup: the next
 * turn has to go out with the newly picked id, and the choice has to survive
 * in the config. A stub gateway serves two models so no provider is called.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');

let home;
let project;
let stub;

function startStub() {
  const chats = [];
  const models = [
    { id: 'alpha-uncensored', label: 'Alpha Uncensored', provider: 'venice', providerLabel: 'Venice', source: 'gateway', free: false },
    { id: 'beta-uncensored', label: 'Beta Uncensored', provider: 'venice', providerLabel: 'Venice', source: 'gateway', free: true },
  ];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models }));
        return;
      }
      if (req.url === '/api/chat') {
        chats.push(JSON.parse(raw || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          text: 'answered by the stub',
          toolCalls: [],
          assistantMessage: { role: 'assistant', content: 'answered by the stub' },
        }));
        return;
      }
      res.writeHead(404).end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, chats, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

before(async () => {
  stub = await startStub();
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-model-switch-'));
  project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(
    path.join(home, '.termux-code', 'config.json'),
    JSON.stringify({ gateway: stub.url, modelId: 'alpha-uncensored', modelSource: 'gateway', modelProvider: 'venice' }),
  );
});

after(async () => {
  await new Promise((r) => stub.server.close(r));
  await fs.rm(home, { recursive: true, force: true });
});

// The REPL reads a piped stdin as a one-shot prompt, so interactive commands
// need a terminal. `script` provides a PTY while still accepting our writes.
const HAS_SCRIPT = (() => {
  try { execFileSync('which', ['script'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

function runInteractive() {
  return new Promise((resolve) => {
    const command = `HOME=${home} TERMUX_CODE_NO_UPDATE=1 ${process.execPath} ${BIN}`;
    const child = spawn('script', ['-qec', command, '/dev/null'], {
      cwd: project,
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 50_000);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      // Wait until the actual interactive prompt is displayed.
      for (let i = 0; i < 150 && !stdout.includes('❯'); i++) await wait(100);
      child.stdin.write('/models\n');
      for (let i = 0; i < 50 && !stdout.includes('configured free models'); i++) await wait(100);
      child.stdin.write('/model beta\n');
      // Await the actual selection confirmation rather than racing a fixed delay.
      for (let i = 0; i < 50 && !stdout.includes('venice/beta-uncensored'); i++) await wait(100);
      child.stdin.write('please fix the failing test\n');
      await wait(3000);
      child.stdin.write('/exit\n');
    })();
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe('/model switching', () => {
  it('switches mid-session and sends the new id on the next turn', { skip: !HAS_SCRIPT ? 'needs a PTY helper (script)' : false }, async () => {
    const run = await runInteractive();
    assert.equal(run.code, 0, run.stderr);
    const sent = stub.chats.map((c) => (typeof c.model === 'string' ? c.model : c.model?.id));
    assert.ok(sent.includes('beta-uncensored'), `chat models were ${JSON.stringify(sent)}; stdout:\n${run.stdout.slice(-2000)}`);
    const saved = JSON.parse(await fs.readFile(path.join(home, '.termux-code', 'config.json'), 'utf8'));
    assert.equal(saved.modelId, 'beta-uncensored');
    assert.match(run.stdout, /Beta Uncensored/);
    const pickerStart = run.stdout.indexOf('configured free models');
    assert.notEqual(pickerStart, -1, run.stdout.slice(0, 8000));
    const picker = run.stdout.slice(pickerStart, run.stdout.indexOf('╰', pickerStart));
    assert.match(picker, /Beta Uncensored/);
    assert.doesNotMatch(picker, /Alpha Uncensored/);
  });
});
