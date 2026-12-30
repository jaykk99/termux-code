/**
 * Deterministic P7 self-check for a local staged build (HookWatch).
 *
 * Starts the real CLI server on a free loopback port, checks the dashboard
 * HTML, captures one POST /hook/demo, reads GET /events, stops the server
 * group, then runs the generated test file under a hard timeout. Every
 * command is real; nothing is simulated. The runner's own smoke check still
 * runs independently at the end of the benchmark.
 */
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { trackChildProcess, sweepProcessGroup } from './child-cleanup.mjs';
import { runWithHardTimeout, tailOutput } from './phase-checkpoint.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

function cleanEnv() {
  const env = { ...process.env, HOOKWATCH_ALLOW_PRIVATE: '', CI: '1' };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

/**
 * Run the real server + HTTP checks + generated tests.
 * Returns { ok, reason, commands, checks }.
 */
export async function runHookwatchSelfCheck(root, baseDir = 'hookwatch', { testTimeoutMs = 20_000 } = {}) {
  const app = path.join(root, baseDir);
  const checks = [];
  const commands = [];
  const binRel = path.join(baseDir, 'bin', 'hookwatch.js');
  const testRel = path.join(baseDir, 'test', 'hookwatch.test.mjs');
  for (const rel of [binRel, testRel]) {
    try { await fs.access(path.join(root, rel)); }
    catch { return { ok: false, reason: `${rel} is missing`, commands, checks }; }
  }
  let port = 0;
  try { port = await freePort(); }
  catch (err) { return { ok: false, reason: `could not reserve a loopback port: ${err.message}`, commands, checks }; }
  const env = cleanEnv();
  let child = null;
  let stdout = '';
  let stderr = '';
  try {
    child = spawn(process.execPath, ['bin/hookwatch.js', 'serve', '--host', '127.0.0.1', '--port', String(port)], {
      cwd: app, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    trackChildProcess(child, 'p7-selfcheck-server');
    child.stdout?.on('data', (d) => { stdout += String(d); });
    child.stderr?.on('data', (d) => { stderr += String(d); });
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && child.exitCode === null) {
      try {
        const res = await fetch(`${base}/`, { redirect: 'error', signal: AbortSignal.timeout(400) });
        const body = await res.text();
        if (res.ok && /<html[\s>]/i.test(body) && body.length >= 80) {
          ready = true;
          checks.push(`GET / -> ${res.status} real HTML (${body.length} chars)`);
          break;
        }
      } catch { /* server still starting */ }
      await sleep(100);
    }
    if (!ready) {
      const why = child.exitCode !== null
        ? `bin/hookwatch.js serve exited ${child.exitCode}: ${(stderr || stdout).trim().slice(-300) || 'no output'}`
        : `server did not serve real HTML on ${base}/ within 5s`;
      return { ok: false, reason: why, commands, checks };
    }
    const captureRes = await fetch(`${base}/hook/demo`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }), signal: AbortSignal.timeout(4000),
    });
    const captureText = await captureRes.text();
    let capture = null;
    try { capture = JSON.parse(captureText); } catch { /* checked below */ }
    if (captureRes.status !== 201 || !capture || capture.source !== 'demo') {
      return { ok: false, reason: `POST /hook/demo did not return 201 source demo: HTTP ${captureRes.status} ${captureText.slice(0, 200)}`, commands, checks };
    }
    checks.push('POST /hook/demo -> 201 source demo');
    const eventsRes = await fetch(`${base}/events`, { signal: AbortSignal.timeout(4000) });
    const eventsText = await eventsRes.text();
    let events = null;
    try { events = JSON.parse(eventsText); } catch { /* checked below */ }
    if (eventsRes.status !== 200 || !events || !Array.isArray(events.events) || !events.events.length) {
      return { ok: false, reason: `GET /events did not return 200 with the captured event: HTTP ${eventsRes.status} ${eventsText.slice(0, 200)}`, commands, checks };
    }
    checks.push(`GET /events -> 200 (${events.events.length} event(s))`);
    commands.push({
      command: `node ${baseDir}/bin/hookwatch.js serve --host 127.0.0.1 --port ${port} (real HTTP self-check: GET / -> HTML 200, POST /hook/demo -> 201, GET /events -> 200)`,
      exitCode: 0, at: new Date().toISOString(),
    });
  } catch (err) {
    return { ok: false, reason: `HTTP self-check failed: ${String(err?.message || err).slice(0, 300)}`, commands, checks };
  } finally {
    if (child) {
      const pid = child.pid;
      try { if (pid) sweepProcessGroup(pid, { graceMs: 250 }); } catch { /* already gone */ }
      try { child.stdout?.destroy(); child.stderr?.destroy(); } catch { /* already closed */ }
      child = null;
    }
  }
  // Run the generated test file with a hard timeout and its own process group.
  const appRel = path.relative(app, path.join(app, 'test', 'hookwatch.test.mjs'));
  const run = await runWithHardTimeout(process.execPath, ['--test', appRel], {
    cwd: app, env: cleanEnv(), timeoutMs: testTimeoutMs,
  });
  if (run.timedOut) {
    return { ok: false, reason: `test/hookwatch.test.mjs hung: node --test did not exit within ${testTimeoutMs}ms; killed process group; last output: ${run.pendingOutput || 'no output'}`, commands, checks };
  }
  if (run.status !== 0 || run.error) {
    // tailOutput, not a tail slice: a Node 20 TAP stack pushes the
    // exact error line out of a plain last-500-chars window.
    const tail = tailOutput(run.stdout, run.stderr, 500);
    return { ok: false, reason: `test/hookwatch.test.mjs exited ${run.status ?? run.signal ?? 'error'}: ${tail || 'no output'}`, commands, checks };
  }
  checks.push('test/hookwatch.test.mjs exited 0 on its own');
  commands.push({ command: `node --test ${path.posix.join(baseDir, 'test', 'hookwatch.test.mjs')}`, exitCode: 0, at: new Date().toISOString() });
  return { ok: true, reason: '', commands, checks };
}
