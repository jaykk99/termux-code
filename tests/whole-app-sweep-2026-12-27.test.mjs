/**
 * Whole-app sweep regressions (2026-12-27):
 *  - SecretsVault.kindOf exists and masks cards; /vault show stays alive.
 *  - /browser is not captured by /bro; bad Bro URLs are refused.
 *  - /stop at idle and /tasks mid-task are known commands (real PTY).
 *  - /bro output has real line breaks, not literal \n.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SecretsVault, maskVaultValue } from '../lib/secrets-vault.mjs';
import { matchSlashCommand, validBroUrl } from '../lib/slash-match.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const PY = spawnSync('python3', ['--version'], { encoding: 'utf8' });
const ptyAvailable = PY.status === 0;

test('SecretsVault.kindOf returns the stored kind and defaults missing names to secret', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-vault-kind-'));
  try {
    const vault = new SecretsVault({ file: path.join(dir, 'secrets.vault.json'), env: {} });
    assert.equal(await vault.open(), true);
    const card = '4242 4242 4242 4242';
    await vault.set('my-card', card, 'card');
    await vault.set('plain-token', 'abc123token', 'secret');
    assert.equal(vault.kindOf('my-card'), 'card');
    assert.equal(vault.kindOf('plain-token'), 'secret');
    assert.equal(vault.kindOf('missing'), 'secret');
    assert.match(maskVaultValue('my-card', vault.get('my-card'), vault.kindOf('my-card')), /card ending 4242/);
    assert.equal(maskVaultValue('plain-token', vault.get('plain-token'), vault.kindOf('plain-token')), 'abc123token');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('/browser is not matched as /bro; Bro URL validation refuses garbage', () => {
  assert.equal(matchSlashCommand('/browser', ['/bro-code', '/bro']), null);
  assert.equal(matchSlashCommand('/browser status', ['/bro-code', '/bro']), null);
  assert.deepEqual(matchSlashCommand('/bro http://127.0.0.1:8898', ['/bro-code', '/bro']),
    { command: '/bro', arg: 'http://127.0.0.1:8898' });
  assert.deepEqual(matchSlashCommand('/bro-code secret', ['/bro-code', '/bro']),
    { command: '/bro-code', arg: 'secret' });
  assert.equal(validBroUrl('wser'), false);
  assert.equal(validBroUrl('not-a-url'), false);
  assert.equal(validBroUrl('ftp://example.com'), false);
  assert.equal(validBroUrl('http://127.0.0.1:8898'), true);
  assert.equal(validBroUrl('https://bro.example.com/path'), true);
});

const PTY_DRIVER = String.raw`
import json, os, pty, select, sys, time
steps = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.chdir(os.environ['PTY_PROJECT'])
    os.execve(sys.argv[2], [sys.argv[2], os.environ['PTY_BIN'], '--scripted', '--no-update-check'], dict(os.environ))
out = b''
cursor = 0
results = []
def read_until(marker, timeout=20):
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
        results.append([step['wait'], read_until(step['wait'], step.get('timeout', 20))])
    elif 'send' in step:
        os.write(fd, step['send'].encode().decode('unicode_escape').encode('latin1'))
    elif 'sleep' in step:
        time.sleep(step['sleep'])
time.sleep(0.4)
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

async function runPty(home, project, steps, envExtra = {}) {
  const env = { ...process.env };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete env[key];
  Object.assign(env, {
    HOME: home,
    TERM: 'xterm',
    TERMUX_CODE_NO_UPDATE: '1',
    VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
    PTY_BIN: BIN,
    PTY_PROJECT: project,
    ...envExtra,
  });
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', PTY_DRIVER, JSON.stringify(steps), process.execPath], {
      cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 45_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function splitPtyOutput(stdout) {
  const [first, ...rest] = stdout.split('\n');
  const results = JSON.parse(first || '[]');
  const text = rest.join('\n').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  return { results, text };
}

test('PTY: vault show works and stays alive; /stop idle, /tasks idle, /bro validation, /browser', {
  skip: !ptyAvailable, timeout: 60_000,
}, async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-sweep-pty-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  try {
    const out = await runPty(home, project, [
      { wait: '❯' },
      { send: '/vault add foo\\r' },
      { wait: 'Value for foo (hidden):' },
      { send: 'secretvalue123\\r' },
      { wait: 'Saved as foo in your vault.' },
      { send: '/vault show foo\\r' },
      { wait: 'secretvalue123' },
      { send: '/vault show missing\\r' },
      { wait: 'No secret named "missing"' },
      { send: '/stop\\r' },
      { wait: 'Nothing is running right now.' },
      { send: '/tasks\\r' },
      { wait: 'No background or in-flight tasks yet.' },
      { send: '/bro not-a-url\\r' },
      { wait: 'Bro URL must be an http:// or https:// URL. Nothing saved.' },
      { send: '/bro\\r' },
      { wait: 'No Bro gateway set.' },
      { send: '/browser\\r' },
      { wait: 'browser access' },
      { send: '/exit\\r' },
    ]);
    assert.equal(out.code, 0, out.stderr);
    const { results, text } = splitPtyOutput(out.stdout);
    for (const [marker, ok] of results) assert.equal(ok, true, `never saw: ${marker}\n${text.slice(-2500)}`);
    assert.doesNotMatch(text, /TypeError|kindOf is not a function|Unknown command|The request failed/);
    assert.match(text, /No secret named "missing"/);
    assert.match(text, /Nothing is running right now\./);
    assert.match(text, /browser access/);
    assert.doesNotMatch(text, /No Bro gateway set\.\\n/);
    assert.doesNotMatch(text, /Saved\. Bro is tried first/);
    let cfgText = '';
    try { cfgText = await fs.readFile(path.join(home, '.termux-code', 'config.json'), 'utf8'); } catch { /* none written */ }
    assert.ok(!cfgText.includes('broBaseUrl') && !cfgText.includes('wser'), cfgText);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

function delayGateway() {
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
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server, seen, url: `http://127.0.0.1:${server.address().port}`,
  })));
}

test('PTY mid-task /tasks lists the running task instead of Unknown command', {
  skip: !ptyAvailable, timeout: 60_000,
}, async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-sweep-pty-task-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  const stub = await delayGateway();
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: stub.url }), 'utf8');
  try {
    const out = await runPty(home, project, [
      { wait: '❯' },
      { send: 'Create a file notes.txt with the word hello.\\r' },
      { wait: '[queue] type a message', timeout: 25 },
      { send: '/tasks\\r' },
      { wait: 'main task: running', timeout: 10 },
      { send: '/stop\\r' },
      { wait: '[interrupt] stopping this turn; session kept.', timeout: 10 },
      { send: '/exit\\r' },
    ]);
    assert.equal(out.code, 0, out.stderr);
    const { results, text } = splitPtyOutput(out.stdout);
    for (const [marker, ok] of results) assert.equal(ok, true, `never saw: ${marker}\n${text.slice(-2500)}`);
    assert.doesNotMatch(text, /Unknown command/);
    assert.match(text, /main task: running/);
  } finally {
    await new Promise((resolve) => stub.server.close(resolve));
    await fs.rm(home, { recursive: true, force: true });
  }
});
