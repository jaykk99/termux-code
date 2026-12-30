import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { ownerStatus } from '../lib/owner-status.mjs';
import { visible } from '../lib/tui.mjs';
import { checkpointSnapshot, clearTaskCheckpoint, writeTaskCheckpoint } from '../lib/task-checkpoint.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-status-'));
  await fs.mkdir(path.join(root, '.termux-code'), { recursive: true });
  return root;
}

test('owner status reports build, node, writability, checkpoint, routes and last run in plain words', async () => {
  const root = await workspace();
  try {
    const result = await ownerStatus({
      root,
      env: {},
      home: root,
      commit: 'abc1234def5678',
      nodeVersion: 'v22.1.0',
      workspaceWritable: true,
      probeRoutes: () => ({
        horde: { healthy: true, detail: 'HTTP 200' },
        'venice-guest': { healthy: false, detail: 'timeout' },
      }),
    });
    const text = result.lines.join('\n');
    assert.match(text, /^termux-code status/);
    assert.match(text, /Build: abc1234def5678/);
    assert.match(text, /Node: v22\.1\.0/);
    assert.match(text, /Workspace: .* · writable/);
    assert.match(text, /Checkpoint: none/);
    assert.match(text, /Routes configured: [\s\S]*horde/);
    assert.match(text, /- horde: healthy \(HTTP 200\)/);
        assert.match(text, /Routes healthy now: horde/);
    assert.match(text, /Last run: none recorded yet/);
    assert.equal(result.data.buildSha, 'abc1234def5678');
    assert.equal(result.data.workspaceWritable, true);
    assert.equal(result.data.routes.find((r) => r.name === 'horde').healthyNow, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('owner status shows checkpoint step/state and last run verified or partial', async () => {
  const root = await workspace();
  try {
    await writeTaskCheckpoint(root, checkpointSnapshot({
      coding: true, inspected: true, changed: true, tested: false, blocked: false, urls: [], visitedUrls: new Set(),
    }, {
      prompt: 'Build the report',
      stopReason: 'interrupted',
      plan: [{ text: 'Write the file', done: true }, { text: 'Run the check', done: false }],
      completionState: 'partial',
      unverified: { check: 'node --test', reason: 'stopped before finishing', nextStep: 'resume from the checkpoint; run the check' },
    }));
    const partial = await ownerStatus({
      root, env: {}, home: root, commit: 'deadbeef', workspaceWritable: true,
      probeRoutes: () => ({ freeai: { healthy: true, detail: 'HTTP 200' } }),
    });
    const partialText = partial.lines.join('\n');
    assert.match(partialText, /Checkpoint: at step 2\/2 \(state partial\) · next: Run the check/);
    assert.match(partialText, /Last run: partial \(checkpoint open; resume with \/resume\)/);

    await clearTaskCheckpoint(root);
    await fs.writeFile(path.join(root, '.termux-code', 'last-report.md'),
      '## Total\n\n- Completion state: verified — independent check passed: node --test\n', 'utf8');
    const verified = await ownerStatus({
      root, env: {}, home: root, commit: 'deadbeef', workspaceWritable: false,
      probeRoutes: () => ({ freeai: { healthy: false, detail: 'timeout' } }),
    });
    const verifiedText = verified.lines.join('\n');
    assert.match(verifiedText, /Checkpoint: none/);
    assert.match(verifiedText, /Workspace: .* · not writable/);
    assert.match(verifiedText, /Last run: verified/);

    await fs.writeFile(path.join(root, '.termux-code', 'last-report.md'),
      '## Total\n\n- Completion state: partial — unmet: check\n', 'utf8');
    const lastPartial = await ownerStatus({
      root, env: {}, home: root, commit: 'deadbeef', workspaceWritable: true,
      probeRoutes: () => ({}),
    });
    assert.match(lastPartial.lines.join('\n'), /Last run: partial/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('owner status at 40 columns wraps cleanly and never prints secrets', async () => {
  const root = await workspace();
  try {
    const secret = 'sk-supersecretvalue123456';
    await fs.writeFile(path.join(root, '.termux-code', 'config.json'), JSON.stringify({
      gateway: 'https://gateway.example.test', apiKey: secret,
    }), 'utf8');
    const result = await ownerStatus({
      root,
      env: { OPENROUTER_API_KEY: secret, HOME: root },
      home: root,
      commit: '1234567890abcdef',
      nodeVersion: 'v22.1.0',
      cols: 40,
      workspaceWritable: true,
      probeRoutes: () => ({
        freeai: { healthy: false, detail: `HTTP 500 ${secret}` },
        gateway: { healthy: true, detail: 'HTTP 200' },
      }),
    });
    const text = result.lines.join('\n');
    assert.doesNotMatch(text, /supersecret|sk-super|Authorization|Bearer/);
    assert.doesNotMatch(text, /\x1b(?!\[[0-9;]*m)/);
    assert.doesNotMatch(text, /[\x00-\x08\x0b-\x1f\x7f]/);
    for (const line of result.lines) assert.ok(visible(line) <= 40, `line over 40 cols: ${JSON.stringify(line)}`);
    assert.match(result.lines.join(' '), /Routes configured:/);
    assert.match(result.lines.join(' '), /gateway/);
    assert.match(result.lines.join(' '), /Last run:/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('CLI status command prints plain output with healthy routes and no prompts', { timeout: 30_000 }, async () => {
  const root = await workspace();
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-status-home-'));
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/horde' || req.url === '/inferway') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"data":[]}');
    } else if (req.url === '/guest') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('ok');
    } else {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end('{}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete env[key];
  Object.assign(env, {
    HOME: home,
    TERMUX_CODE_NO_UPDATE: '1',
    TERMUX_CODE_STATUS_PROBE_TIMEOUT_MS: '2000',
    HORDE_STATUS_URL: `${base}/horde`,
    INFERWAY_MODELS_URL: `${base}/inferway`,
    VENICE_GUEST_ENDPOINT: `${base}/guest`,
  });
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [BIN, 'status', root], {
        cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
      child.on('error', reject);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
    assert.equal(out.code, 0, out.stderr);
    assert.match(out.stdout, /termux-code status/);
    assert.match(out.stdout, /Build: [0-9a-f]{7,40}|Build: unknown/);
    assert.match(out.stdout, new RegExp(`Node: ${process.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(out.stdout, /Workspace: .* · writable/);
    assert.match(out.stdout, /Checkpoint: none/);
    assert.match(out.stdout, /Routes configured: [\s\S]*horde/);
    assert.match(out.stdout, /- horde: healthy \(HTTP 200\)/);
    assert.match(out.stdout, /- venice-guest: healthy \(HTTP 200\)/);
    // External providers are live network probes: a transient 5xx (for example
    // vireonix HTTP 502) is not a regression in our status logic. Require the
    // mocked healthy routes, tolerate external 5xx/timeout lines, and still
    // reject malformed status lines for the configured external routes.
    const healthySection = /\nRoutes healthy now: ([\s\S]*?)\nLast run:/.exec(out.stdout)?.[1] || '';
    assert.match(healthySection, /\bhorde\b/);
    assert.match(healthySection, /\bvenice-guest\b/);
    assert.doesNotMatch(healthySection, /\bfreeseek\b/);
    for (const provider of ['abliteratedai', 'grexlabs', 'vireonix', 'ovh', 'inferway', 'flm', 'apisfreellm', 'apiaifree', 'kilo', 'blockrun']) {
      assert.match(out.stdout, new RegExp(`- ${provider}: (?:healthy \\(HTTP 200\\)|not healthy \\((?:HTTP 5\\d\\d|timeout|unreachable|no answer)\\))`));
    }
    assert.match(out.stdout, /- freeseek: not healthy \(no health endpoint configured\)/);
    assert.match(out.stdout, /Last run: none recorded yet/);
    assert.ok(hits.includes('/horde') && hits.includes('/guest'));
    assert.doesNotMatch(out.stdout, /sk-|Bearer|Authorization/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(home, { recursive: true, force: true });
  }
});
