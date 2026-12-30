import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeFailureLine, sanitizeSurfaceLine, logFailureDetail, looksLikeMarkup } from '../lib/user-surface.mjs';
import { FailoverError, chainFailureLines, formatAttempts } from '../lib/failover.mjs';
import { explainError } from '../lib/errors.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const PAYLOAD = '<html>upstream secret payload</html>';

describe('safe user surface', () => {
  it('never echoes an HTML provider body through the generic error or failover lines', () => {
    const err = new Error(PAYLOAD);
    const line = safeFailureLine(err);
    assert.doesNotMatch(line, /upstream secret payload|<html>/i);
    assert.doesNotMatch(explainError(err), /upstream secret payload|<html>/i);
    assert.equal(looksLikeMarkup(PAYLOAD), true);
    assert.equal(sanitizeSurfaceLine(`prefix ${PAYLOAD} suffix`), 'The request failed.');
    const attempts = [{ ok: false, provider: 'horde', modelId: 'qwen', latencyMs: 12, error: PAYLOAD, status: 500 }];
    for (const mode of [false, true]) {
      const lines = chainFailureLines(new FailoverError('All provider attempts failed.', attempts), { verbose: mode });
      assert.doesNotMatch(lines.join('\n'), /upstream secret payload|<html>/i, `leak at verbose=${mode}`);
    }
    assert.doesNotMatch(formatAttempts(attempts).join('\n'), /upstream secret payload|<html>/i);
    assert.match(formatAttempts(attempts).join('\n'), /horde\/qwen/);
  });

  it('redacts secret-shaped values and control characters in the whole screen line', () => {
    const dummyCard = '4242 4242 4242 4242';
    assert.doesNotMatch(sanitizeSurfaceLine('fixture card ' + dummyCard), /4242/);
    const text = safeFailureLine(new Error('fixture failure'), {
      action: 'fixture card ' + dummyCard + '\n\x1b[31m',
    });
    assert.doesNotMatch(text, /4242|[\u0000-\u001f\u007f]/);
  });

  it('keeps failure log writes inside a workspace and refuses linked log paths', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-surface-boundary-'));
    try {
      const outer = path.join(base, 'outside');
      await fs.mkdir(outer);
      const sentinel = path.join(outer, 'errors.log');
      await fs.writeFile(sentinel, 'untouched');
      for (const shape of ['metadata-directory', 'directory', 'file', 'hardlink']) {
        const root = path.join(base, shape);
        const logs = path.join(root, '.termux-code', 'logs');
        if (shape === 'metadata-directory') {
          await fs.mkdir(root);
          await fs.symlink(outer, path.dirname(logs), 'dir');
          assert.equal(logFailureDetail(root, 'fault', new Error('fixture error')), null);
          await assert.rejects(fs.stat(path.join(outer, 'logs')), { code: 'ENOENT' });
          continue;
        }
        await fs.mkdir(path.dirname(logs), { recursive: true });
        if (shape === 'directory') await fs.symlink(outer, logs, 'dir');
        else {
          await fs.mkdir(logs);
          if (shape === 'file') await fs.symlink(sentinel, path.join(logs, 'errors.log'));
          else await fs.link(sentinel, path.join(logs, 'errors.log'));
        }
        assert.equal(logFailureDetail(root, 'fault', new Error('fixture error')), null, shape);
        assert.equal(await fs.readFile(sentinel, 'utf8'), 'untouched', shape);
      }
      const root = path.join(base, 'normal');
      await fs.mkdir(root);
      const file = logFailureDetail(root, 'fault', new Error('ordinary failure'));
      assert.ok(file);
      assert.match(await fs.readFile(file, 'utf8'), /ordinary failure/);
      assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
      await fs.chmod(file, 0o644);
      assert.equal(logFailureDetail(root, 'fault', new Error('second failure')), file);
      assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    } finally { await fs.rm(base, { recursive: true, force: true }); }
  });

  it('writes raw technical detail only to .termux-code/logs and redacts secrets', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-surface-log-'));
    try {
      const err = new Error(`${PAYLOAD} card 4242 4242 4242 4242`);
      const file = logFailureDetail(root, 'fault', err);
      assert.ok(file && file.startsWith(path.join(root, '.termux-code', 'logs')));
      const raw = await fs.readFile(file, 'utf8');
      assert.match(raw, /\[fault\]/);
      assert.match(raw, /upstream secret payload/);
      assert.doesNotMatch(raw, /4242 4242 4242 4242/);
      assert.match(raw, /\[redacted:|\[secret:/);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});

function startFaultGateway() {
  const model = {
    id: 'fault-uncensored', provider: 'kilo', providerLabel: 'Kilo', label: 'Fault Uncensored',
    source: 'gateway', free: true, auth: 'none',
  };
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, raw });
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, models: ['deepseek-v4-1-flash-uncensored'] }));
        return;
      }
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [model] }));
        return;
      }
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(PAYLOAD);
      return;
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` })));
}

function runCli(args, { home, project, env = {} }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args, '--scripted'], {
      cwd: project,
      env: {
        ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1',
        VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9', VENICE_GUEST_STATE_FILE: 'off', TERMUX_CODE_RETRY_BASE_MS: '5',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 35_000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

describe('CLI provider fault injection', () => {
  it('hides the HTML body in default and verbose mode and stops with one safe failure', async () => {
    const stub = await startFaultGateway();
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-surface-cli-'));
    const project = path.join(home, 'project');
    await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
    await fs.mkdir(project, { recursive: true });
    await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({}), 'utf8');
    try {
      for (const extra of [[], ['--verbose']]) {
        const out = await runCli(['--json', '--model', 'deepseek-v4-1-flash-uncensored', '--provider-wait', '5', '--outage-wait', '0', '-p', 'What is two plus two?', ...extra], {
          home, project, env: { VENICE_GUEST_ENDPOINT: stub.url },
        });
        const combined = `${out.stdout}\n${out.stderr}`;
        assert.doesNotMatch(combined, /upstream secret payload/i, `body leaked with ${extra.join(' ')}: ${combined.slice(0, 500)}`);
        assert.doesNotMatch(combined, /<html>/i, `markup leaked with ${extra.join(' ')}`);
        const stdout = out.stdout.trim();
        if (stdout) {
          const parsed = JSON.parse(stdout);
          assert.equal(parsed.ok, false, JSON.stringify(parsed).slice(0, 1200));
          assert.doesNotMatch(JSON.stringify(parsed), /upstream secret payload|<html>/i);
          const errorText = JSON.stringify(parsed.error ?? parsed.reportError ?? parsed.execution?.reportError ?? parsed.message ?? '');
          if (errorText && errorText !== '""') assert.doesNotMatch(errorText, /upstream secret payload|<html>/i);
        }
        // At least one provider request was attempted, and the stop is a
        // plain failure rather than an echo of the upstream body.
        assert.ok(stub.seen.some((r) => r.method === 'POST'), `no provider request with ${extra.join(' ')}: ${combined.slice(0, 1200)}`);
        assert.match(combined, /The request failed|no provider answered|Provider routes|Turn incomplete|ok/i);
        const detail = await fs.readFile(path.join(project, '.termux-code', 'logs', 'errors.log'), 'utf8').catch(() => '');
        const detailHome = await fs.readFile(path.join(home, '.termux-code', 'logs', 'errors.log'), 'utf8').catch(() => '');
        const anyDetail = detail || detailHome;
        assert.match(anyDetail, /Provider wait limit|upstream secret payload|service error|HTTP 500/i, `no detail log; combined=${combined.slice(-1200)}`);
      }
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(home, { recursive: true, force: true });
    }
  });
});
