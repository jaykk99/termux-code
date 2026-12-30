/**
 * The deterministic local lane (lib/efficiency.mjs parseLocalIntent) runs
 * `git status`, `ls`, `npm test` and friends with zero model steps. It runs
 * BEFORE the turn loop, so it never passed through the per-call
 * evaluatePermission gate — a `--deny-tools bash`, a `/deny bash` rule or an
 * `--allowed-tools` scope that left bash out was silently bypassed by a
 * plain "git status?" ask. Auto-approve stays the only mode; an explicit
 * rule the owner set still wins, exactly as lib/permission-modes.mjs
 * documents.
 *
 * Run: node --test tests/local-lane-permissions.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');

const MODEL = {
  id: 'lab/dolphin-3-test',
  provider: 'kilo',
  providerLabel: 'Kilo (test)',
  label: 'Dolphin 3 (test)',
  source: 'gateway',
  free: true,
  auth: 'none',
};

const STUB_ANSWER = 'STUB ANSWER: handled by the model path.';

/** /api/models plus a scripted /api/chat that answers in plain text. */
function stubGateway(reply = { text: STUB_ANSWER }) {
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
        seen.push(raw);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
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
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-lane-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: gatewayUrl }), 'utf8');
  execFileSync('git', ['init', '-q'], { cwd: project, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: project });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: project });
  await fs.writeFile(path.join(project, 'README.md'), '# project\n', 'utf8');
  return { home, project };
}

function runCli(args, { home, project }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args, '--scripted'], {
      cwd: project,
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe('the deterministic local lane faces the owner\'s explicit rules', () => {
  let stub;
  let ctx;

  before(async () => {
    stub = await stubGateway();
    ctx = await sandbox(stub.url);
  });

  after(async () => {
    await new Promise((resolve) => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  });

  it('answers a plain git status ask locally with no model step', async () => {
    const before = stub.seen.length;
    const out = await runCli(['--json', '-p', 'git status?'], ctx);
    assert.equal(out.code, 0, out.stderr);
    const answer = JSON.parse(out.stdout).answer;
    assert.match(answer, /deterministic local lane/);
    assert.match(answer, /## (No commits yet|Initial commit)|README\.md/);
    assert.equal(stub.seen.length, before, 'the lane must not spend a model step');
  });

  it('does not run the shell when a deny rule covers bash', async () => {
    const before = stub.seen.length;
    const out = await runCli(['--json', '--deny-tools', 'bash', '-p', 'git status?'], ctx);
    assert.equal(out.code, 0, out.stderr);
    const answer = JSON.parse(out.stdout).answer;
    assert.doesNotMatch(answer, /deterministic local lane/);
    assert.equal(answer, STUB_ANSWER);
    assert.ok(stub.seen.length > before, 'the ask must reach the model path instead');
  });

  it('does not run the shell when --allowed-tools leaves bash out', async () => {
    const before = stub.seen.length;
    const out = await runCli(['--json', '--allowed-tools', 'read_file', '-p', 'git status?'], ctx);
    assert.equal(out.code, 0, out.stderr);
    const answer = JSON.parse(out.stdout).answer;
    assert.doesNotMatch(answer, /deterministic local lane/);
    assert.equal(answer, STUB_ANSWER);
    assert.ok(stub.seen.length > before);
  });

  it('runs the project test script only when run_tests is not denied', async () => {
    await fs.writeFile(path.join(ctx.project, 'mark.mjs'),
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('ran.txt', 'ran\\n');\n", 'utf8');
    await fs.writeFile(path.join(ctx.project, 'package.json'),
      JSON.stringify({ name: 'lane', version: '1.0.0', scripts: { test: 'node mark.mjs' } }, null, 2), 'utf8');

    const denied = await runCli(['--json', '--deny-tools', 'run_tests', '-p', 'run tests'], ctx);
    assert.equal(denied.code, 0, denied.stderr);
    assert.equal(JSON.parse(denied.stdout).answer, STUB_ANSWER);
    await assert.rejects(fs.access(path.join(ctx.project, 'ran.txt')), 'a denied run_tests must not run the script');

    const allowed = await runCli(['--json', '-p', 'run tests'], ctx);
    assert.equal(allowed.code, 0, allowed.stderr);
    assert.match(JSON.parse(allowed.stdout).answer, /deterministic local lane/);
    assert.equal(await fs.readFile(path.join(ctx.project, 'ran.txt'), 'utf8'), 'ran\n');
  });
});
