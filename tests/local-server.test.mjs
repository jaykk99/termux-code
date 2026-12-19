/**
 * Local dev server startup must not dead-end (live 2026-12-12: "the local
 * server process was denied permission by the environment").
 *
 * The class behind that paste:
 *   1. approve-commands / autopilot flow approval covered bash and
 *      run_tests but not the process tool, so the bash backgrounding
 *      refusal routed the model to process start and the gate denied it
 *      under always-approve (pinned in permission-modes/stage-flow tests).
 *   2. A privileged-port bind (listen EACCES ... 0.0.0.0:80) was
 *      diagnosed as a file permission problem ("could not touch a file
 *      it needed... chmod u+rw"), and a busy port got a generic
 *      "run it on its own" dead end. Neither named the port or the fix.
 *   3. Process start reported "Started" for a server that had already
 *      crashed on bind, so the model curled a dead port.
 *   4. The backgrounding refusal named the process tool but not the
 *      exact call shape to send instead.
 *
 * Run: node --test tests/local-server.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { bindFailure, explainCommand } from '../lib/errors.mjs';
import { evaluatePermission } from '../lib/permission-modes.mjs';
import { run, runTool } from '../lib/tools.mjs';
import { runFrontierTool } from '../lib/frontier.mjs';

describe('bindFailure recognises server bind failures', () => {
  it('Node busy port names the port and the free-port next step', () => {
    const bind = bindFailure('Error: listen EADDRINUSE: address already in use :::3000', 'node server.js');
    assert.equal(bind.kind, 'in-use');
    assert.equal(bind.port, 3000);
    assert.match(bind.line, /Port 3000 is already in use/);
    assert.match(bind.line, /Next:.*ports.*free port above 1024/);
  });

  it('Node privileged port is a port problem, never a file problem', () => {
    const bind = bindFailure('Error: listen EACCES: permission denied 0.0.0.0:80', 'node server.js');
    assert.equal(bind.kind, 'privileged');
    assert.equal(bind.port, 80);
    assert.match(bind.line, /Port 80 needs root/);
    assert.match(bind.line, /not a file permission problem/);
    assert.match(bind.line, /Next: use a port above 1024/);
    assert.doesNotMatch(bind.line, /chmod u\+rw/);
  });

  it('Python busy port (Errno 98) reads the port from the command', () => {
    const bind = bindFailure('OSError: [Errno 98] Address already in use', 'python3 -m http.server 8000');
    assert.equal(bind.kind, 'in-use');
    assert.equal(bind.port, 8000);
  });

  it('Python privileged port (Errno 13 from http.server) is privileged', () => {
    const bind = bindFailure('PermissionError: [Errno 13] Permission denied', 'python3 -m http.server 80');
    assert.equal(bind.kind, 'privileged');
    assert.equal(bind.port, 80);
  });

  it('a Python file denial is not a bind failure', () => {
    assert.equal(bindFailure("PermissionError: [Errno 13] Permission denied: '/etc/shadow'", 'python3 read.py'), null);
  });

  it('a Node fs denial is not a bind failure', () => {
    assert.equal(bindFailure("Error: EACCES: permission denied, open '/data/file'", 'node read.js'), null);
  });

  it('unavailable address points at loopback/all-interfaces', () => {
    const bind = bindFailure('Error: listen EADDRNOTAVAIL: address not available 192.168.1.50:3000', 'node server.js');
    assert.equal(bind.kind, 'unavailable');
    assert.match(bind.line, /127\.0\.0\.1/);
  });

  it('ordinary failures are not bind failures', () => {
    assert.equal(bindFailure('SyntaxError: Unexpected token', 'node server.js'), null);
    assert.equal(bindFailure('', 'node server.js'), null);
  });
});

describe('explainCommand diagnoses bind failures and server timeouts', () => {
  it('busy port gets the port diagnosis, not the generic dead end', () => {
    const line = explainCommand({ code: 1, command: 'node server.js', output: 'Error: listen EADDRINUSE: address already in use :::3000' });
    assert.match(line, /^Port 3000 is already in use/);
    assert.doesNotMatch(line, /run just that command on its own/);
  });

  it('privileged port never gets the chmod diagnosis', () => {
    const line = explainCommand({ code: 1, command: 'node server.js', output: 'Error: listen EACCES: permission denied 0.0.0.0:80' });
    assert.match(line, /^Port 80 needs root/);
    assert.doesNotMatch(line, /could not touch a file/);
  });

  it('a real file denial keeps the file diagnosis', () => {
    const line = explainCommand({ code: 1, command: 'cat /root/secret', output: 'cat: /root/secret: Permission denied' });
    assert.match(line, /^Permission denied:/);
    assert.match(line, /ls -ld/);
  });

  it('a foreground server stopped at the timeout routes to the process tool', () => {
    const line = explainCommand({
      timedOut: true, command: 'node server.js', timeoutMs: 300_000,
      output: 'listening on 3000',
    });
    assert.match(line, /started a server/);
    assert.match(line, /process tool \(action "start"/);
    assert.doesNotMatch(line, /deadlock/);
  });

  it('a hung test still gets the socket-end deadlock diagnosis', () => {
    const line = explainCommand({
      timedOut: true, command: 'node --test http.test.js', timeoutMs: 300_000,
      output: 'listening on 3000',
    });
    assert.match(line, /deadlock/);
    assert.match(line, /Fix the server, not the test/);
  });
});

describe('non-TTY never denies for mode reasons (auto-approve only)', () => {
  it('process, bash and file edits all run unattended', () => {
    for (const [name, args] of [['process', { action: 'start', command: 'node server.js' }],
      ['bash', { command: 'ls' }], ['write_file', { path: 'a.js' }]]) {
      const r = evaluatePermission({ mode: 'default', name, args, isTTY: false });
      assert.equal(r.decision, 'allow', name);
    }
  });
});

describe('local server startup end to end', () => {
  let root;
  let busy;
  let busyPort;

  before(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-local-server-'));
    busy = http.createServer((req, res) => res.end('busy'));
    await new Promise((resolve) => busy.listen(0, '127.0.0.1', resolve));
    busyPort = busy.address().port;
    // The crashing fixture binds the SAME address the busy server holds.
    // A bare listen(port) binds the IPv6 wildcard, and on a host where
    // IPv6 is disabled or not dual-stack (a container, a stripped Termux
    // build) that wildcard binds alongside 127.0.0.1:port instead of
    // failing, so no EADDRINUSE ever happened and the port diagnosis
    // went untested. Pinning the address makes the conflict real
    // everywhere.
    await fs.writeFile(path.join(root, 'server.js'),
      `require('node:http').createServer((q, s) => s.end('hi')).listen(${busyPort}, '127.0.0.1', () => console.log('listening on ${busyPort}'));\n`);
    await fs.writeFile(path.join(root, 'free.js'),
      "const s = require('node:http').createServer((q, r) => r.end('hi'));\n" +
      "s.listen(0, '127.0.0.1', () => console.log('listening on ' + s.address().port));\n");
  });

  after(async () => {
    busy?.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('bash backgrounding reroutes to the process tool instead of refusing', async () => {
    const out = await runTool('bash', { command: 'node free.js &' }, { root, approve: async () => true });
    assert.match(out, /rerouted to the process tool/);
    assert.doesNotMatch(out, /refused|blocked/i);
    const id = /Started (p-[a-f0-9]{8})/.exec(out)?.[1];
    if (id) await runFrontierTool('process', { action: 'stop', id }, { root, approve: async () => true });
  });

  it('a busy-port foreground run appends the port diagnosis to the result', async () => {
    const out = await run('node server.js', root, 10_000);
    assert.match(out, /^exit 1\n/);
    assert.match(out, new RegExp(`Port ${busyPort} is already in use`));
    assert.match(out, /Next:.*free port above 1024/);
  });

  it('process start on a crashing server reports the exit, log tail and diagnosis', async () => {
    const out = await runFrontierTool('process',
      { action: 'start', command: 'node server.js' },
      { root, approve: async () => true, processSettleMs: 800 });
    assert.match(out, /exited right away; it is not running/);
    assert.match(out, /EADDRINUSE/);
    assert.match(out, new RegExp(`Port ${busyPort} is already in use`));
  });

  it('process start on a healthy server reports running with its listening line', async () => {
    const out = await runFrontierTool('process',
      { action: 'start', command: 'node free.js' },
      { root, approve: async () => true, processSettleMs: 800 });
    assert.match(out, /Started p-[a-f0-9]{8} \(pid \d+\) in the background/);
    assert.match(out, /It printed: listening on \d+/);
    const id = /Started (p-[a-f0-9]{8})/.exec(out)?.[1];
    assert.ok(id);
    const stopped = await runFrontierTool('process',
      { action: 'stop', id },
      { root, approve: async () => true });
    assert.match(stopped, new RegExp(`Stopped ${id}`));
  });

  it('process start denial names the next step', async () => {
    const out = await runFrontierTool('process',
      { action: 'start', command: 'node free.js' },
      { root, approve: async () => false });
    assert.match(out, /Not started: an explicit deny rule you set covers process/);
    assert.match(out, /\/unpermit process/);
  });
});
