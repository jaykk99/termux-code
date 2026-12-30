/**
 * Round 12 whole-app fixes 2026-12-29:
 * - piped command scripts with /help, /hooks, /secret stay in the REPL
 * - skipped route reasons stay plain and provider-specific (cap, 403, queue)
 * - capped routes show one clear cooldown line with the reset time
 * - --json exposes providerRoutes/providerFailures for no-answer runs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeSkipReportReason } from '../lib/task-report.mjs';
import { formatRouteCooldown } from '../lib/error-clarity.mjs';
import { noSignupCapError } from '../lib/no-signup-routes.mjs';
import { providerFailureKind, safeFailureLabel } from '../lib/provider-diagnostics.mjs';
import { plainRouteReason } from '../lib/clean-screen.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');

function runPiped(input, { home, project }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN], {
      cwd: project,
      env: {
        ...process.env,
        HOME: home,
        TERMUX_CODE_NO_UPDATE: '1',
        VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
        VENICE_GUEST_STATE_FILE: 'off',
        TERMUX_CODE_RETRY_BASE_MS: '5',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input);
  });
}

async function tempHome() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-round12-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), '{}', 'utf8');
  return { home, project };
}

test('round12 skipped route reasons are plain and never mislabeled as Horde queue', () => {
  assert.equal(routeSkipReportReason({ reason: 'daily-cap', reasonText: 'capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground or use a personal key; route rests until 00:00 UTC' }),
    'capped — AbliteratedAI trial verification required (HTTP 403); verify in the Playground or use a personal key; route rests until 00:00 UTC');
  assert.equal(routeSkipReportReason({ reason: 'quota' }), 'quota/rate limit — parked for this walk');
  assert.equal(routeSkipReportReason({ reason: 'horde-queue-too-long', reasonText: 'queued 300, eta 900s' }),
    'queue too long — skipped before submit — queued 300, eta 900s');
  assert.equal(routeSkipReportReason({ reason: 'blocked', reasonText: 'blocked from this IP' }), 'blocked by the provider — blocked from this IP');
  assert.equal(routeSkipReportReason({ reason: 'rate-limit', reasonText: 'rate-limited: retry shortly' }), 'rate-limited — try again shortly — rate-limited: retry shortly');
  assert.equal(routeSkipReportReason({ reason: 'pool-empty' }), 'pool out of credit — resets 00:00 UTC');
  const daily = routeSkipReportReason({ reason: 'daily-cap', reasonText: 'capped: AbliteratedAI trial verification required (HTTP 403)' });
  assert.doesNotMatch(daily, /Horde queue congested/i);
  assert.match(daily, /trial verification required \(HTTP 403\)/);
});

test('round12 capped route line names the reset deadline once and keeps HTTP 403', () => {
  const cap = noSignupCapError('abliteratedai', {
    capped: true,
    reason: 'trial verification required (HTTP 403); verify in the Playground or use a personal key; route rests until 00:00 UTC',
  });
  assert.equal(cap.status, 403, 'trial verification gate keeps its HTTP 403 status');
  assert.equal(noSignupCapError('abliteratedai', { capped: true, reason: 'daily limit reached; resets 00:00 UTC' }).status, 429);
  const cooldown = formatRouteCooldown('abliteratedai/glm-5.3-flash-abliterated', { reason: cap.message });
  assert.match(cooldown.plain, /trial verification required \(HTTP 403\)/);
  assert.match(cooldown.plain, /route rests until 00:00 UTC/);
  assert.equal((cooldown.plain.match(/00:00 UTC/g) || []).length, 1, cooldown.plain);
  assert.match(formatRouteCooldown('abliteratedai/x', { reason: 'capped: daily cap reached' }).plain, /on cooldown until 00:00 UTC/);
});

test('round12 caps are shown as cap reached, not auth/access or quota-only', () => {
  const attempt = {
    provider: 'abliteratedai', modelId: 'glm-5.3-flash-abliterated', status: 403, capped: true,
    error: 'capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground or use a personal key; route rests until 00:00 UTC',
  };
  assert.equal(safeFailureLabel(attempt), 'abliteratedai: trial verification required (HTTP 403)');
  assert.equal(plainRouteReason(providerFailureKind(attempt.error), attempt.error), 'trial verification required (403)');
});

test('round12 piped /help, /cwd with a path and /update --check stay commands', async () => {
  const ctx = await tempHome();
  try {
    const help = await runPiped('/help\n/exit\n', ctx);
    assert.equal(help.code, 0, help.stderr);
    assert.match(help.stdout, /\/model \[search\]/);
    assert.doesNotMatch(help.stdout + help.stderr, /Unknown command/);
    const usage = await fs.readFile(path.join(ctx.home, '.termux-code', 'usage.jsonl'), 'utf8').catch(() => '');
    assert.equal(usage, '', 'piped /help must not start a model turn');

    const cwd = await runPiped('/cwd /definitely/no/such/path\n/exit\n', ctx);
    assert.equal(cwd.code, 0, cwd.stderr);
    assert.match(cwd.stdout, /\/cwd only shows the workspace root/);
    assert.doesNotMatch(cwd.stdout + cwd.stderr, /Unknown command/);

    const version = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).version;
    await fs.writeFile(path.join(ctx.home, '.termux-code', 'update-check.json'), JSON.stringify({
      latest: version, latestCommit: null, current: version, checkedAt: Date.now(),
    }), 'utf8');
    const update = await runPiped('/update --check\n/exit\n', ctx);
    assert.equal(update.code, 0, update.stderr);
    assert.match(update.stdout, /up to date|Update available/i);
    assert.doesNotMatch(update.stdout + update.stderr, /Unknown command/);
  } finally {
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

test('round12 --json exposes provider routes and failure reasons when no model answers', async () => {
  const model = {
    id: 'fault-uncensored', provider: 'kilo', providerLabel: 'Kilo', label: 'Fault Uncensored',
    source: 'gateway', free: true, auth: 'none',
  };
  const server = http.createServer((req, res) => {
    if (req.url === '/api/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [model] }));
      return;
    }
    res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html>upstream secret payload</html>');
  });
  const stub = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  const ctx = await tempHome();
  try {
    await fs.writeFile(path.join(ctx.home, '.termux-code', 'config.json'), JSON.stringify({ gateway: stub }), 'utf8');
    const out = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, '--json', '--model', 'fault-uncensored', '--provider-wait', '5',
        '--outage-wait', '0', '--max-turns', '1', '--scripted', '-p', 'Reply with OK only.'], {
        cwd: ctx.project,
        env: { ...process.env, HOME: ctx.home, TERMUX_CODE_NO_UPDATE: '1', VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9', VENICE_GUEST_STATE_FILE: 'off' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => { stdout += c; });
      child.stderr.on('data', (c) => { stderr += c; });
      const timer = setTimeout(() => child.kill('SIGKILL'), 25_000);
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
    const parsed = JSON.parse(out.stdout.trim());
    assert.equal(parsed.ok, false, out.stderr);
    assert.ok(Array.isArray(parsed.providerRoutes), 'top-level providerRoutes missing');
    assert.ok(Array.isArray(parsed.providerFailures), 'top-level providerFailures missing');
    assert.ok(Array.isArray(parsed.providerAttemptDetails), 'top-level providerAttemptDetails missing');
    assert.ok(parsed.providerRoutes.some((r) => /fault-uncensored|kilo/.test(String(r?.route || ''))),
      JSON.stringify(parsed.providerRoutes));
    assert.ok(parsed.providerFailures.length > 0, 'providerFailures is empty');
    assert.doesNotMatch(JSON.stringify(parsed), /upstream secret payload|<html>/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});
