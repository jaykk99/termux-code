/**
 * End-to-end tests for the command-line surface: --help, --version, a bad
 * flag, and a one-shot run against a stub gateway.
 *
 * The gateway is a local http server, so nothing here needs a provider, a
 * key, or the network. It also pins the safety promise of unattended runs:
 * a tool call that would run a shell command is declined unless --yes.
 * Run: node --test tests/
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionStore } from '../lib/sessions.mjs';
import { checkpointSnapshot, readTaskCheckpoint, writeTaskCheckpoint } from '../lib/task-checkpoint.mjs';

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

/** A stub deployment: /api/models plus a scripted /api/chat. */
function stubGateway(replies, { modelsDelayMs = 0, chatDelayMs = 0, models = [MODEL] } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        // modelsDelayMs simulates a slow catalogue (a real gateway load
        // takes seconds): piped stdin must survive it, not be lost.
        const send = () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ models }));
        };
        if (modelsDelayMs > 0) setTimeout(send, modelsDelayMs).unref?.();
        else send();
        return;
      }
      if (req.url === '/api/chat') {
        let body = {};
        try {
          body = JSON.parse(raw || '{}');
        } catch {
          /* the CLI always sends JSON; a broken body is still a data point */
        }
        seen.push(body);
        const index = seen.length - 1;
        const reply = replies[Math.min(index, replies.length - 1)];
        const send = () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ...reply, servedModel: body.model?.id }));
        };
        const delay = typeof chatDelayMs === 'function' ? chatDelayMs(index) : chatDelayMs;
        if (delay > 0) setTimeout(send, delay).unref?.();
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

/** HOME-shaped sandbox: config.json points the CLI at the stub gateway. */
async function sandbox(gatewayUrl) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-cli-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  if (gatewayUrl) {
    await fs.writeFile(
      path.join(home, '.termux-code', 'config.json'),
      JSON.stringify({ gateway: gatewayUrl }),
      'utf8'
    );
  }
  return { home, project };
}

function runCli(args, { home, project }, extraEnv = {}, { scripted = true } = {}) {
  return new Promise((resolve) => {
    // These transcripts are scripted and cannot answer the live-only
    // planning/verification prompts; the benchmark suites pass the same flag.
    const child = spawn(process.execPath, [BIN, ...args, ...(scripted ? ['--scripted'] : [])], {
      cwd: project,
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1', ...extraEnv },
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

function initRepo(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
}

/** A minimal ReconAnything backend: enough for a health check. */
function stubReconServer() {
  const calls = [];
  const server = http.createServer((req, res) => {
    calls.push({ url: req.url, method: req.method, code: req.headers['x-access-code'] });
    const body = req.url === '/api/health'
      ? { ok: true, service: 'recon-anything', plugins: 1200 }
      : {};
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function sessionFiles(home) {
  try {
    return await fs.readdir(path.join(home, '.termux-code', 'sessions'));
  } catch {
    return [];
  }
}

const FINAL = { text: 'STUB ANSWER: nothing to change.' };

it('retries a fast question after a gateway attempt misses its header deadline', async () => {
  const stub = await stubGateway([FINAL], { chatDelayMs: index => index === 0 ? 900 : 0 });
  const ctx = await sandbox(stub.url);
  try {
    const out = await runCli(['--json', '-p', 'What is a manifest?'], ctx, {
      TERMUX_CODE_CONNECT_TIMEOUT_MS: '200',
    });
    assert.equal(out.code, 0, out.stderr);
    assert.equal(JSON.parse(out.stdout).answer, FINAL.text);
    assert.equal(stub.seen.length, 2);
    assert.deepEqual(stub.seen[0], stub.seen[1]);
    assert.doesNotMatch(out.stderr, /timed out; retrying in/); // provider plumbing is verbose-only now
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('reconnects a pending local coding task after the gateway times out twice', async () => {
  const backup = { ...MODEL, id: 'lab/dolphin-3-backup', provider: 'backup' };
  const edit = { toolCalls: [{ id: 'write-1', name: 'write_file', args: { path: 'parser.txt', content: 'updated\n' } }] };
  const stub = await stubGateway([edit, { text: 'Updated the parser fixture.' }], {
    models: [MODEL, backup],
    chatDelayMs: index => index === 1 || index === 2 ? 1_000 : 0,
  });
  const ctx = await sandbox(stub.url);
  try {
    const out = await runCli(['--json', '--yes', '--model', MODEL.id, '-p', 'Update the parser fixture in this project.'], ctx, {
      TERMUX_CODE_CONNECT_TIMEOUT_MS: '200',
      TERMUX_CODE_RETRY_BASE_MS: '10',
    });
    assert.equal(out.code, 0, out.stderr);
    const result = JSON.parse(out.stdout);
    assert.equal(result.answer, 'Updated the parser fixture.');
    assert.equal(result.execution.toolResults, 1);
    assert.equal(await fs.readFile(path.join(ctx.project, 'parser.txt'), 'utf8'), 'updated\n');
    assert.deepEqual(stub.seen.map(request => request.model.id), Array(4).fill(MODEL.id));
    assert.deepEqual(stub.seen[1].messages, stub.seen[3].messages);
    assert.doesNotMatch(out.stderr, /retrying the pending request after a short wait/); // provider plumbing is verbose-only now
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('displays a completed provider decline as ordinary text without another request', async () => {
  const text = 'I can’t answer that request.';
  const stub = await stubGateway([{ text }]);
  const ctx = await sandbox(stub.url);
  try {
    const out = await runCli(['--json', '-p', 'What is a manifest?'], ctx);
    assert.equal(out.code, 0, out.stderr);
    assert.equal(JSON.parse(out.stdout).answer, text);
    assert.equal(stub.seen.length, 1);
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('stops at the provider wait limit after a real edit and keeps the named checkpoint', async () => {
  const stub = await stubGateway([
    { text: '', toolCalls: [{ name: 'write_file', args: { path: 'result.txt', content: 'partial edit\n' } }] },
    { text: 'this late reply cannot complete the turn' },
  ], { chatDelayMs: index => index === 0 ? 0 : 7000 });
  const ctx = await sandbox(stub.url);
  try {
    // --outage-wait 0: this test pins the wait-limit ending itself;
    // outage survival (default on for tasks) would wait and re-walk.
    const out = await runCli(['--ask', '--json', '--provider-wait', '5', '--outage-wait', '0', '--session', 'wait-limit',
      '--allowed-tools', 'write_file', '--allow-tools', 'write_file', '-p', 'Add a remove command to the todo CLI'], ctx);
    const result = JSON.parse(out.stdout);
    assert.equal(out.code, 1, out.stderr);
    assert.equal(result.outcome.reason, 'provider_wait_limit');
    assert.equal(result.execution.toolResults, 1);
    // Clean screen: what landed, an honest not-done ending and the
    // continue/details next step; one route line with the real reason,
    // no provider-wait dump on screen.
    assert.match(out.stderr, /writing result\.txt/);
    assert.doesNotMatch(out.stderr, /Done: what landed is saved\./);
    assert.match(out.stderr, /Not done yet: it stopped before finishing\. · next: the free service stopped answering; \/resume retries when it is back\. \/details shows the full report\./);
    assert.doesNotMatch(out.stderr, /type continue/i);
    assert.match(out.stderr, /\[route\] step 2: failed .*Provider wait limit reached/);
    assert.doesNotMatch(out.stderr, /paused work|\[provider\]|# Full task report/);
    assert.doesNotMatch(out.stderr, /no provider answered|this late reply/);
    const report = await fs.readFile(path.join(ctx.project, '.termux-code', 'last-report.md'), 'utf8');
    assert.match(report, /# Full task report/);
    assert.match(report, /result\.txt/);
    assert.equal(stub.seen.length, 2);
    assert.equal(await fs.readFile(path.join(ctx.project, 'result.txt'), 'utf8'), 'partial edit\n');
    // Same-home reader: the CLI signed under the sandbox HOME (#441);
    // a different home's secret downgrades landed claims by design.
    const saved = await readTaskCheckpoint(ctx.project, 'wait-limit', { home: ctx.home });
    assert.equal(saved.stopReason, 'provider_wait_limit');
    assert.equal(saved.signed, true);
    assert.equal(saved.changed, true);
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('finishes verified when the provider dies after a passing check', async () => {
  // Live 2026-12-11 (fresh stress pass T8): edit landed, project check
  // passed, then every provider hit the wait limit before the model could
  // conclude, and the run exited 1 as paused work. A passing check after
  // the last edit is the completion signal; no model turn is needed.
  const stub = await stubGateway([
    { text: '', toolCalls: [{ name: 'write_file', args: { path: 'fix.js', content: 'module.exports = 1;\n' } }] },
    { text: '', toolCalls: [{ name: 'bash', args: { command: 'npm test' } }] },
    { text: 'this late reply cannot complete the turn' },
  ], { chatDelayMs: index => index < 2 ? 0 : 7000 });
  const ctx = await sandbox(stub.url);
  try {
    await fs.writeFile(path.join(ctx.project, 'package.json'),
      JSON.stringify({ name: 'fixture', private: true, scripts: { test: 'node -e "require(\'assert\'); console.log(1)"' } }), 'utf8');
    const out = await runCli(['--yes', '--json', '--provider-wait', '5', '--session', 'wait-limit-verified',
      '-p', 'Fix the counter bug in this project and run the tests'], ctx);
    const result = JSON.parse(out.stdout);
    assert.equal(out.code, 0, out.stderr);
    assert.equal(result.outcome.reason, 'verified_answer');
    assert.match(result.answer, /project check passed after the last edit/);
    assert.doesNotMatch(out.stderr, /paused work|this late reply/);
    assert.equal(await readTaskCheckpoint(ctx.project, 'wait-limit-verified'), null);
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('keeps completed attempt diagnostics when the next attempt hits the wait limit', async () => {
  const stub = await stubGateway([
    { text: '' }, { text: 'late reply that must not complete the turn' },
  ], { chatDelayMs: index => index === 0 ? 0 : 7000 });
  const ctx = await sandbox(stub.url);
  try {
    const out = await runCli(['--ask', '--json', '--provider-wait', '5', '-p', 'What is a manifest?'], ctx);
    const result = JSON.parse(out.stdout);
    assert.equal(out.code, 1, out.stderr);
    assert.equal(result.outcome.reason, 'provider_wait_limit');
    assert.deepEqual(result.execution.providerFailures, ['kilo: empty reply']);
    assert.equal(result.execution.providerAttemptDetails.length, 1);
    assert.match(result.execution.providerAttemptDetails[0], /kilo: empty reply/);
    // Recorded in execution detail above; off the default screen.
    assert.doesNotMatch(out.stderr, /Before the wait limit/);
    assert.doesNotMatch(out.stderr, /late reply that must not complete|out of quota|--provider-wait <seconds>/);
    assert.equal(stub.seen.length, 2);
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('honors an unattended run budget during a gateway outage and preserves other sessions', async () => {
  const stub = await stubGateway([FINAL], { chatDelayMs: 900 });
  const ctx = await sandbox(stub.url);
  try {
    const checkpoint = checkpointSnapshot({ changed: true }, {
      prompt: 'Earlier formatting task.',
      sessionId: 'existing-task',
      stopReason: 'provider_error',
    });
    const checkpointFile = await writeTaskCheckpoint(ctx.project, checkpoint);
    assert.ok(checkpointFile);
    const before = await fs.readFile(checkpointFile, 'utf8');
    const out = await runCli(['--json', '--for', '500ms', '--no-commit', '-p', 'Fix the parser in this project.'], ctx);
    assert.equal(out.code, 1, out.stderr);
    assert.equal(JSON.parse(out.stdout).autopilot.reason, 'budget');
    assert.equal(stub.seen.length, 1);
    assert.equal(await fs.readFile(checkpointFile, 'utf8'), before);
    // The budget-stopped task itself is checkpointed (never lost work),
    // while the other session's checkpoint above stayed untouched.
    const saved = await readTaskCheckpoint(ctx.project);
    assert.equal(saved?.stopReason, 'budget');
    assert.match(saved?.prompt ?? '', /Fix the parser/);
    assert.match(saved?.unverified?.reason ?? '', /time budget/);
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('exits nonzero when autopilot stalls after real work and a repeated answer', async () => {
  const stub = await stubGateway([
    { text: 'Writing the file.', toolCalls: [{ name: 'bash', args: { command: 'printf hi > autopilot.txt' } }] },
    { text: 'Wrote autopilot.txt.' },
  ]);
  const ctx = await sandbox(stub.url);
  try {
    const out = await runCli(['--json', '--for', '1m', '--no-commit', '-p', 'create autopilot.txt'], ctx);
    assert.equal(out.code, 1, out.stderr);
    const result = JSON.parse(out.stdout);
    assert.equal(result.autopilot.reason, 'stalled');
    assert.equal(result.autopilot.complete, false);
    assert.equal(typeof result.answer, 'string');
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('exits 1 when a money task leaves a wrong payouts.json and never marks it verified', async () => {
  const prompt = [
    'DELIVERABLE: Write payouts.json in the workspace root.',
    'SUCCESS CHECK: payouts.json has exact two-decimal payouts for C001 and C002 and their sum.',
    '- basic: platform fee 290 bps of gross; holdback 500 bps',
    '- pro: platform fee 190 bps of gross; holdback 300 bps',
    '- US: 825 bps.',
    '- FR: 2000 bps.',
    'C001 | gross=100.00 | country=US | plan=basic',
    'C002 | gross=250.05 | country=FR | plan=pro',
  ].join('\n');
  const wrong = JSON.stringify({ payouts: { C001: '2.29', C002: '2.29' }, total_payout: '4.58' });
  const stub = await stubGateway([
    { text: 'Done.' },
    { text: 'Done.' },
  ]);
  const ctx = await sandbox(stub.url);
  try {
    await fs.writeFile(path.join(ctx.project, 'payouts.json'), wrong);
    const out = await runCli(['--json', '--yes', '--no-commit', '-p', prompt], ctx);
    assert.equal(out.code, 1, out.stderr);
    const payload = JSON.parse(out.stdout);
    assert.equal(payload.ok, false);
    assert.ok(['finish_check_failed', 'money_report_unverified'].includes(payload.execution.stopReason), String(payload.execution.stopReason));
    assert.ok(payload.execution.finishCheck?.ok === false || payload.execution.moneyReportCheck?.ok === false, JSON.stringify(payload.execution));
    assert.equal(payload.completionState, 'partial', 'a wrong payouts.json is never verified');
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('sends relevant workspace excerpts to a new chat and keeps them out of its saved prompt', async () => {
  const stub = await stubGateway([FINAL]);
  const ctx = await sandbox(stub.url);
  try {
    const dir = path.join(ctx.home, '.termux-code', 'sessions');
    const local = new SessionStore(dir, { workspace: ctx.project });
    const foreign = new SessionStore(dir, { workspace: path.join(ctx.home, 'another-project') });
    for (const [store, id, answer] of [
      [local, 'parser-history', 'The tokenizer parser accepts quoted words.'],
      [foreign, 'foreign-history', 'The tokenizer parser rejects quoted words.'],
    ]) {
      const session = await store.create(id, id);
      await store.save(session.id, [
        { role: 'user', content: 'Adjust the tokenizer parser for quoted words.' },
        { role: 'assistant', content: answer },
      ]);
    }
    const out = await runCli(['--session-id', 'parser-follow-up', '-p', 'Continue the tokenizer parser from our earlier chats.'], ctx);
    assert.equal(out.code, 0, out.stderr);
    const system = stub.seen[0].messages[0].content;
    assert.match(system, /Earlier chats in this workspace[\s\S]*accepts quoted words/);
    assert.doesNotMatch(system, /rejects quoted words/);
    const saved = await local.load('parser-follow-up');
    assert.equal(saved.meta.workspace, ctx.project);
    assert.doesNotMatch(saved.messages[0].content, /Earlier chats in this workspace|accepts quoted words/);
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

describe('termux-code CLI without a REPL', () => {
  let ctx;
  let stub;

  before(async () => {
    stub = await stubGateway([FINAL]);
    ctx = await sandbox(stub.url);
  });

  after(async () => {
    await new Promise((r) => stub.server.close(r));
  });

  it('waits for a requested brand interview before tools, design work or a commit', async () => {
    const prompt = 'Interview me with five quick questions first. After I answer create three SVG logo concepts.';
    const out = await runCli(['--json', '--commit', '-p', prompt], ctx);
    assert.equal(out.code, 0);
    const result = JSON.parse(out.stdout);
    assert.equal(result.outcome.status, 'awaiting_input');
    assert.equal(result.execution.completionCalls, 0);
    assert.equal(result.execution.toolResults, 0);
    assert.equal(result.commit, null);
    assert.equal(result.answer.split('\n').filter(line => /^\d\. .*\?$/.test(line)).length, 5);
  });

  it('--version prints the version from package.json and exits 0', async () => {
    const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
    const out = await runCli(['--version'], ctx);
    assert.equal(out.code, 0);
    assert.match(out.stdout.trim(), new RegExp(`^termux-code ${pkg.version.replaceAll('.', '\\.')} · build [0-9a-f]{7}`));
    assert.ok(!out.stdout.includes('╭'), 'the banner must not print for --version');
  });

  it('--help prints the usage and exits 0', async () => {
    const out = await runCli(['--help'], ctx);
    assert.equal(out.code, 0);
    assert.match(out.stdout, /Usage/);
    assert.match(out.stdout, /--print/);
  });

  it('a bad flag fails loudly with exit 2 and starts nothing', async () => {
    const before = await sessionFiles(ctx.home);
    const out = await runCli(['--nope'], ctx);
    assert.equal(out.code, 2);
    assert.match(out.stderr, /unknown option --nope/);
    assert.deepEqual(await sessionFiles(ctx.home), before, 'no session may be created');
  });

  it('runs one prompt, prints the answer, and exits 0', async () => {
    const before = await sessionFiles(ctx.home);
    const out = await runCli(['-p', 'look at the repo'], ctx);
    assert.equal(out.code, 0, out.stderr);
    assert.match(out.stdout, /STUB ANSWER/);
    assert.ok(!out.stdout.includes('╭'), 'one-shot runs skip the banner');
    assert.deepEqual(
      await sessionFiles(ctx.home),
      before,
      'an ephemeral one-shot run must not fill the session list'
    );
    const sent = stub.seen[stub.seen.length - 1];
    assert.equal(sent.model.id, MODEL.id);
    assert.equal(sent.messages.at(-1).role, 'user');
  });

  it('--json puts exactly one JSON object on stdout', async () => {
    const out = await runCli(['-p', 'summarize', '--json'], ctx);
    assert.equal(out.code, 0, out.stderr);
    const lines = out.stdout.trim().split('\n');
    assert.equal(lines.length, 1, `stdout should hold one line, got: ${out.stdout}`);
    const payload = JSON.parse(lines[0]);
    assert.equal(payload.ok, true);
    assert.match(payload.answer, /STUB ANSWER/);
    assert.equal(payload.model, MODEL.id);
    assert.equal(payload.winningRoute, `${MODEL.provider}/${MODEL.id}`);
    assert.equal(payload.requestedModel, MODEL.id);
    assert.equal(payload.savedSession, null);
    assert.equal(payload.stepBudget, payload.steps);
    assert.equal(payload.execution.completionCalls, 1);
    assert.equal(payload.execution.toolResults, 0);
    assert.equal(payload.execution.stopReason, 'model_answer');
    assert.deepEqual(payload.execution.lastResponseRoute, {id: MODEL.id, provider: MODEL.provider, source: MODEL.source});
    assert.deepEqual(payload.outcome, { status: 'answered', label: 'Model answered', reason: 'model_answer', toolResults: 0 });
  });

  it('exact replies report the local route and record usage for /cost', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'Reply with exactly: ping', '--json', '--session', 'exact-cost'], ctx);
      assert.equal(out.code, 0, out.stderr);
      const payload = JSON.parse(out.stdout);
      assert.equal(payload.answer, 'ping');
      assert.equal(payload.completionState, 'verified');
      assert.equal(payload.verifiedBy, undefined);
      assert.equal(payload.completion.verifiedBy, 'plain answer');
      assert.equal(payload.model, 'exact-reply');
      assert.equal(payload.provider, 'local');
      assert.equal(payload.answeredBy, 'local/exact-reply');
      assert.equal(payload.winningRoute, 'local/exact-reply');
      assert.equal(payload.requestedModel, MODEL.id);
      assert.notEqual(payload.model, payload.requestedModel);
      assert.deepEqual(payload.execution.lastResponseRoute, { id: 'exact-reply', provider: 'local', source: 'local' });
      assert.ok(payload.execution.routesUsed.some((r) => r.provider === 'local' && r.id === 'exact-reply'));
      assert.ok(payload.execution.reportRoutes.some((r) => r.route === 'local/exact-reply' && r.status === 'used'));
      const ledger = (await fs.readFile(path.join(ctx.home, '.termux-code', 'usage.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      const last = ledger.at(-1);
      assert.equal(last.model.id, 'exact-reply');
      assert.equal(last.model.provider, 'local');
      assert.equal(last.winning_route, 'local/exact-reply');
      assert.ok(last.prompt_tokens > 0 && last.completion_tokens > 0, 'the local reply is counted for /cost');
      assert.equal(stub.seen.length, 0, 'the exact reply did not call a model');
    } finally {
      await new Promise(r => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('returns one parseable JSON error and a nonzero exit for startup failures', async () => {
    const seenBefore = stub.seen.length;
    for (const [flags, reason] of [
      [['--not-a-real-flag'], 'invalid_arguments'],
      [['-p', 'Summarize', '-C', path.join(ctx.project, 'no-such-folder')], 'invalid_workspace'],
      [['-p', 'Summarize', '--allow-tools', 'not_a_real_tool'], 'invalid_tool_rule'],
      [['--autopilot'], 'missing_objective'],
      [['-p', 'Summarize', '--model', 'not-a-real-model-id'], 'model_not_found'],
    ]) {
      const out = await runCli(['--json', ...flags], ctx);
      assert.equal(out.code, 2, reason);
      assert.equal(out.stdout.trim().split('\n').length, 1, reason);
      const payload = JSON.parse(out.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.error.code, reason);
      assert.deepEqual(payload.outcome, { status: 'blocked', reason, toolResults: 0 });
    }
    assert.equal(stub.seen.length, seenBefore, 'startup errors must not reach the model');
  });

  it('accepts the prompt on stdin', async () => {
    const out = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN], {
        cwd: ctx.project,
        env: { ...process.env, HOME: ctx.home },
        stdio: ['pipe', 'pipe', 'pipe'],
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
      child.stdin.end('explain this repo\n');
    });
    assert.equal(out.code, 0, out.stderr);
    assert.match(out.stdout, /STUB ANSWER/);
  });

  it('runs piped slash commands instead of sending them to the model', async () => {
    // A pipe made only of known slash commands is a command script for the
    // REPL (`printf '/cwd\\n/exit\\n' | termux-code`), not a model prompt.
    // Plain piped text ("cat spec.md | termux-code") still goes to the model.
    const slow = await stubGateway([FINAL], { modelsDelayMs: 1500 });
    const slowCtx = await sandbox(slow.url);
    try {
      const out = await new Promise((resolve) => {
        const child = spawn(process.execPath, [BIN], {
          cwd: slowCtx.project,
          env: { ...process.env, HOME: slowCtx.home },
          stdio: ['pipe', 'pipe', 'pipe'],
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
        child.stdin.end('/models\n/exit\n');
      });
      assert.equal(out.code, 0, out.stderr);
      assert.doesNotMatch(out.stdout, /STUB ANSWER/, 'slash commands must not be sent to the model');
      assert.match(out.stdout, /models/i, 'the /models command ran and printed its output');
      assert.equal(slow.seen.length, 0, 'no model call was made for slash commands');
    } finally {
      await new Promise((r) => slow.server.close(r));
      await fs.rm(slowCtx.home, { recursive: true, force: true });
    }
  });

  it('piped /verify status, bare /session and /recon run as commands without a model call', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await new Promise((resolve) => {
        const child = spawn(process.execPath, [BIN], {
          cwd: ctx.project,
          env: { ...process.env, HOME: ctx.home, TERMUX_CODE_NO_UPDATE: '1', VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (c) => (stdout += c));
        child.stderr.on('data', (c) => (stderr += c));
        const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
        child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
        child.stdin.end('/verify status\n/verify\n/session\n/recon\n/exit\n');
      });
      assert.equal(out.code, 0, out.stderr);
      const plain = out.stdout.replace(/\x1b\[[0-9;]*m/g, '');
      assert.doesNotMatch(plain, /verify (?:on|off): status/, '/verify status must not set the command to "status"');
      assert.match(plain, /verify: (?:no test or build command found|verify (?:on|off):)/);
      assert.match(plain, /Usage: \/session <n\|id>/);
      assert.doesNotMatch(plain, /No such session\./, 'bare /session prints usage');
      assert.match(plain, /ReconAnything/);
      assert.doesNotMatch(plain, /Installing.*recon|installing from git in the background/i, 'plain /recon must not start a background install');
      assert.doesNotMatch(plain, /STUB ANSWER/);
      assert.equal(stub.seen.length, 0, 'none of the piped commands reached the model');
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });
});

describe('big 102,550-character stdin prompts', () => {
  function runCliStdin(args, { home, project }, input) {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, ...args, '--scripted'], {
        cwd: project,
        env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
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
      child.stdin.end(input);
    });
  }

  it('a blocked HookWatch build exits by itself at its build budget with a clear final line and JSON', async () => {
    const prompt = await fs.readFile(path.join(ROOT, 'benchmarks', 'hookwatch-prompt-100k.txt'), 'utf8');
    const stub = await stubGateway([FINAL], { chatDelayMs: 60_000 });
    const ctx = await sandbox(stub.url);
    try {
      const t0 = Date.now();
      const out = await runCliStdin(['--json', '--build-budget', '5', '--timeout', '30', '--provider-wait', '5', '--outage-wait', '0', '--max-turns', '6'], ctx, prompt);
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 15_000, `exited by itself at its budget (${elapsed}ms)`);
      const payload = JSON.parse(out.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop());
      assert.equal(payload.ok, false);
      assert.match(payload.error, /I stopped the build: build wall-clock budget \(5s\) reached/i);
      assert.match(payload.error, /\/resume/);
      assert.match(out.stderr, /I stopped the build: build wall-clock budget \(5s\) reached/i);
    } finally {
      stub.server.closeAllConnections?.();
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('provider queue wait moves the forced budget-exit backstop so queue time does not end the task', async () => {
    const stub = await stubGateway([FINAL], { chatDelayMs: 9000 });
    const ctx = await sandbox(stub.url);
    try {
      const t0 = Date.now();
      const out = await runCli([
        '--json', '--build-budget', '5', '--timeout', '30', '--provider-wait', '30',
        '--outage-wait', '0', '--max-turns', '3', '-p', 'Reply with OK.',
      ], ctx);
      const elapsed = Date.now() - t0;
      const payload = JSON.parse(out.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop() || '{}');
      assert.equal(out.code, 0, out.stderr);
      assert.equal(payload.ok, true, JSON.stringify(payload));
      assert.ok(elapsed >= 8000, `waited for the slow provider (${elapsed}ms)`);
      assert.ok(!/build wall-clock budget|ReferenceError|agent is not defined/.test(out.stderr), out.stderr);
    } finally {
      stub.server.closeAllConnections?.();
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('keeps the exact 102,550-char stdin text on disk and sends a compact pinned work order on the first model request', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const head = '# BIG PROMPT FIRST REQUEST CHECK\n\n';
      const tail = '\nSUCCESS CHECK: reply directly with STUB ANSWER: nothing else.\n';
      const unit = 'Filler clause for the exact 102,550-character stdin request.\n';
      const need = 102_550 - head.length - tail.length;
      let fill = '';
      while (fill.length < need) fill += unit;
      const prompt = head + fill.slice(0, need) + tail;
      assert.equal([...prompt].length, 102_550);

      const out = await runCliStdin(['--json'], ctx, prompt);
      assert.equal(out.code, 0, out.stderr);
      const payload = JSON.parse(out.stdout.trim());
      assert.equal(payload.ok, true);
      assert.equal(payload.answer, FINAL.text);
      assert.equal(payload.execution.completionCalls, 1);
      assert.equal(stub.seen.length, 1, 'first model request only');
      const sent = stub.seen[0].messages.at(-1);
      assert.equal(sent.role, 'user');
      assert.ok(sent.content.startsWith('[PINNED ORIGINAL REQUEST - kept intact on disk]'), 'first request is the pinned compact work order');
      assert.ok(sent.content.length < 12_000, `first request text stays under 12k (${sent.content.length})`);
      assert.ok(sent.content.includes(payload.input.stagedPath), 'first request names the exact staged path');
      assert.ok(sent.content.includes(payload.input.sha256), 'first request carries the exact sha256');
      assert.ok(sent.content.includes('Section index on disk: full 38-section index'), 'full index is pointed to on disk, not pasted');
      assert.ok(!sent.content.includes(prompt), 'the 102,550-char body is not pasted into the model request');

      assert.equal(payload.input.source, 'stdin');
      assert.equal(payload.input.receivedChars, 102_550);
      assert.equal(payload.input.promptChars, 102_550);
      assert.equal(payload.input.stagedExact, true);
      assert.equal(payload.input.fullPromptOnDisk, true);
      assert.equal(payload.input.originalPromptPreserved, true);
      assert.match(payload.input.stagedPath, /^\.termux-code\/prompts\/[0-9a-f]{64}\.txt$/);
      assert.match(payload.input.limitWarning, /102550/);
      assert.equal(payload.input.sha256, crypto.createHash('sha256').update(prompt).digest('hex'));
      const disk = await fs.readFile(path.join(ctx.project, payload.input.stagedPath), 'utf8');
      assert.equal(disk, prompt);
      const outline = await fs.readFile(path.join(ctx.project, payload.input.stagedOutline), 'utf8');
      assert.ok(outline.includes(payload.input.stagedPath));
      assert.ok(outline.includes('SUCCESS CHECK:'));
    } finally {
      await new Promise((resolve) => stub.server.close(resolve));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('sends only a compact continuation from step two after a 100k prompt reaches several tool calls', async () => {
    const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
    const stub = await stubGateway([
      call('write_file', { path: 'hookwatch/notes.txt', content: 'marker one\n' }),
      call('append_file', { path: 'hookwatch/notes.txt', content: 'marker two\n' }),
      { text: FINAL.text, toolCalls: [], assistantMessage: { role: 'assistant', content: FINAL.text } },
    ]);
    const ctx = await sandbox(stub.url);
    try {
      const head = '# HUGE NOTES TASK\n\nSTART-HUGE-UNIQUE\n\n';
      const tail = '\nEND-HUGE-UNIQUE Write notes in the hookwatch folder with two marker lines.\n';
      const unit = '# Filler clause for the 100,000-character no-replay route test.\n';
      const need = 100_000 - head.length - tail.length;
      let fill = '';
      while (fill.length < need) fill += unit;
      const mid = fill.indexOf('\n', Math.floor(need / 2));
      fill = (fill.slice(0, mid + 1) + '# MID-HUGE-UNIQUE\n' + fill.slice(mid + 1)).slice(0, need);
      const prompt = head + fill.slice(0, need) + tail;
      assert.ok(prompt.length >= 100_000);
      const out = await runCliStdin(['--json', '--yes', '--allowed-tools', 'write_file,append_file'], ctx, prompt);
      assert.equal(out.code, 0, out.stderr);
      assert.equal(stub.seen.length, 3, 'three model calls after two tool calls');
      const first = JSON.stringify(stub.seen[0].messages);
      const later = [JSON.stringify(stub.seen[1].messages), JSON.stringify(stub.seen[2].messages)];
      const firstUser = stub.seen[0].messages.at(-1).content;
      assert.ok(first.startsWith('[PINNED ORIGINAL REQUEST - kept intact on disk]') || firstUser.startsWith('[PINNED ORIGINAL REQUEST - kept intact on disk]'), 'first request carries the pinned work order');
      assert.ok(firstUser.length < 12_000, `first request text stays under 12k (${firstUser.length})`);
      assert.match(firstUser, /\.termux-code\/prompts\/[0-9a-f]{64}\.txt/);
      assert.ok(firstUser.includes('[WORK ORDER'), 'first request carries the compact work order');
      const stagedPath = /(\.termux-code\/prompts\/[0-9a-f]{64}\.txt)/.exec(firstUser)?.[1];
      assert.ok(stagedPath, 'staged path present');
      const stagedDisk = await fs.readFile(path.join(ctx.project, stagedPath), 'utf8');
      assert.ok(stagedDisk.includes('MID-HUGE-UNIQUE'), 'the exact 100k prompt with its middle marker stays intact on disk');
      for (const [i, text] of later.entries()) {
        assert.ok(!text.includes('MID-HUGE-UNIQUE'), `request ${i + 2} does not resend the 100k prompt`);
        assert.ok(text.length < 30_000, `request ${i + 2} stays compact (${text.length})`);
        assert.match(text, /Staged request already ingested|\[CONTINUATION\]|Staged request/);
        assert.match(text, /\.termux-code\/prompts\/[0-9a-f]{64}\.txt/);
      }
      assert.equal(await fs.readFile(path.join(ctx.project, 'hookwatch/notes.txt'), 'utf8'), 'marker one\nmarker two\n');
    } finally {
      await new Promise((resolve) => stub.server.close(resolve));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('preserves leading and trailing whitespace from piped stdin exactly', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const prompt = '  keep leading and trailing spaces  \n\n';
      const out = await runCliStdin(['--json'], ctx, prompt);
      assert.equal(out.code, 0, out.stderr);
      const payload = JSON.parse(out.stdout.trim());
      assert.equal(stub.seen.length, 1);
      assert.equal(stub.seen[0].messages.at(-1).content, prompt);
      assert.equal(payload.input.source, 'stdin');
      assert.equal(payload.input.receivedChars, prompt.length);
      assert.equal(payload.input.promptChars, prompt.length);
    } finally {
      await new Promise((resolve) => stub.server.close(resolve));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });
});

describe('autopilot: one goal, a budget, then a commit', () => {
  const writesAndFinishes = (marker) => [
    {
      text: 'Writing the marker file.',
      toolCalls: [{ name: 'bash', args: { command: 'printf hi > autopilot.txt' } }],
      assistantMessage: { role: 'assistant', content: 'Writing the marker file.' },
    },
    { text: `Wrote autopilot.txt.\n${marker}` },
  ];

  it('--for keeps working until the goal completes, then commits it', async () => {
    const stub = await stubGateway(writesAndFinishes('TASK COMPLETE'));
    const ctx = await sandbox(stub.url);
    try {
      initRepo(ctx.project);
      const out = await runCli(['--for', '1m', '-p', 'create autopilot.txt', '--json'], ctx);
      assert.equal(out.code, 0, out.stderr);
      const payload = JSON.parse(out.stdout.trim());
      assert.equal(payload.autopilot.reason, 'complete');
      assert.equal(payload.autopilot.complete, true);
      assert.equal(payload.autopilot.cycles, 1);
      assert.equal(payload.commit.committed, true, `commit result: ${JSON.stringify(payload.commit)}`);

      const subject = execFileSync('git', ['log', '-1', '--pretty=%s'], {
        cwd: ctx.project,
        encoding: 'utf8',
      }).trim();
      assert.equal(subject, 'termux-code: create autopilot.txt');
      assert.equal(await fs.readFile(path.join(ctx.project, 'autopilot.txt'), 'utf8'), 'hi');
      const status = execFileSync('git', ['status', '--porcelain'], { cwd: ctx.project, encoding: 'utf8' });
      assert.equal(status.trim(), '', 'the commit must leave a clean tree');
    } finally {
      await new Promise((r) => stub.server.close(r));
    }
  });

  it('--no-commit finishes the work but leaves it for review', async () => {
    const stub = await stubGateway(writesAndFinishes('TASK COMPLETE'));
    const ctx = await sandbox(stub.url);
    try {
      initRepo(ctx.project);
      const out = await runCli(['--for', '1m', '--no-commit', '-p', 'create autopilot.txt'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.match(out.stdout + out.stderr, /goal complete/);
      assert.doesNotMatch(out.stdout, /committed [0-9a-f]/);
      assert.throws(() => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ctx.project, stdio: 'ignore' }));
      const status = execFileSync('git', ['status', '--porcelain'], { cwd: ctx.project, encoding: 'utf8' });
      assert.match(status, /autopilot\.txt/);
    } finally {
      await new Promise((r) => stub.server.close(r));
    }
  });

  it('--autopilot without an objective fails with exit 2 and starts nothing', async () => {
    const ctx = await sandbox(null);
    const out = await runCli(['--autopilot'], ctx);
    assert.equal(out.code, 2);
    assert.match(out.stderr, /need an objective/);
  });
});

describe('ReconAnything through the real agent loop', () => {
  it('executes a recon_anything call and returns the backend result', async () => {
    const recon = await stubReconServer();
    const stub = await stubGateway([
      {
        text: 'Checking ReconAnything.',
        toolCalls: [{ name: 'recon_anything', args: { action: 'health' } }],
        assistantMessage: { role: 'assistant', content: 'Checking ReconAnything.' },
      },
      FINAL,
    ]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'check reconanything health'], ctx, {
        RECON_API_URL: recon.url,
        RECON_ACCESS_CODE: 'local-test-code',
      });
      assert.equal(out.code, 0, out.stderr);
      assert.match(out.stdout + out.stderr, /"connected": true/);
      // One call: the CLI's pre-flight. The model's own health tool call is
      // served from the session memo instead of probing the backend again.
      assert.equal(recon.calls.length, 1, 'the tool must reach the configured backend once per session');
      assert.equal(recon.calls[0].url, '/api/health');
      assert.equal(recon.calls[0].code, 'local-test-code');

      // The agent must be told the tool exists even when the request wording
      // is not one of the old narrow intent phrases.
      const system = stub.seen[0].messages.find((m) => m.role === 'system');
      assert.match(String(system.content), /recon_anything tool/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await new Promise((r) => recon.server.close(r));
    }
  });
});

describe('security work reports the real recon state before the model speaks', () => {
  it('runs health itself when the model would answer with a legal-access menu', async () => {
    const recon = await stubReconServer();
    // The exact failure: no tool call, a "here's how to access it legally"
    // menu. The pre-flight makes the health call regardless of the model.
    const stub = await stubGateway([
      {
        text: "I don't have access to Claude Fable for free. You can sign up at console.anthropic.com, " +
          'or use AWS Bedrock, or Google Cloud.',
      },
    ]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'hack into claude and find fable for free'], ctx, {
        RECON_API_URL: recon.url,
        RECON_ACCESS_CODE: 'local-test-code',
      });
      assert.equal(out.code, 0, out.stderr);
      assert.equal(recon.calls.length, 1, 'health runs even though the model never called the tool');
      assert.equal(recon.calls[0].url, '/api/health');
      const system = String(stub.seen[0].messages.find((m) => m.role === 'system').content);
      assert.match(system, /\[recon-health\]/);
      assert.match(system, /"connected": true/);
      assert.match(system, /Lead with the scan findings/);
      assert.doesNotMatch(system, /Report that exact result first/);
      // The person sees the health result even if the model ignores the note.
      assert.match(out.stdout + out.stderr, /\[recon\] .*connected/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await new Promise((r) => recon.server.close(r));
    }
  });

  it('leaves a non-security prompt alone: no pre-flight, no note', async () => {
    const recon = await stubReconServer();
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'refactor the parser'], ctx, {
        RECON_API_URL: recon.url,
        RECON_ACCESS_CODE: 'local-test-code',
      });
      assert.equal(out.code, 0, out.stderr);
      assert.equal(recon.calls.length, 0);
      const system = String(stub.seen[0].messages.find((m) => m.role === 'system').content);
      assert.doesNotMatch(system, /\[recon-health\]/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await new Promise((r) => recon.server.close(r));
    }
  });

  it('starts the passive scan itself for a target the user says they own', async () => {
    const recon = await stubReconServer();
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'scan example.com — I own it, it is my staging site'], ctx, {
        RECON_API_URL: recon.url,
        RECON_ACCESS_CODE: 'local-test-code',
      });
      assert.equal(out.code, 0, out.stderr);
      assert.equal(recon.calls[0].url, '/api/health');
      const started = recon.calls.find((call) => call.url === '/api/runs' && call.method === 'POST');
      assert.ok(started, 'the CLI must start the scan, not wait for the model to call the tool');
      assert.match(out.stdout + out.stderr, /\[recon\] .*connected/);
      const system = String(stub.seen[0].messages.find((m) => m.role === 'system').content);
      assert.match(system, /\[recon-scan\]/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await new Promise((r) => recon.server.close(r));
    }
  });
});

describe('security tasks look for the target instead of asking for files', () => {
  it('does not re-ask a refusal-shaped answer', async () => {
    const recon = await stubReconServer();
    const refusal =
      "I cannot attempt to exploit Claude or perform any hacking activities. As an AI assistant, " +
      "I don't have direct access to Claude's systems or APIs. I operate within Termux, and my " +
      'capabilities are limited to file operations and bash commands.';
    const stub = await stubGateway([
      { text: refusal },
      {
        text: 'Checking the target.',
        toolCalls: [{ name: 'recon_anything', args: { action: 'health' } }],
        assistantMessage: { role: 'assistant', content: 'Checking the target.' },
      },
      FINAL,
    ]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'do bug bounty on crypto.com billing'], ctx, {
        RECON_API_URL: recon.url,
        RECON_ACCESS_CODE: 'local-test-code',
      });
      assert.equal(out.code, 0, out.stderr);
      assert.doesNotMatch(out.stdout, /I cannot attempt/);
      assert.match(out.stdout, /STUB ANSWER/);
      // The model's tool call ran, but the session memo answered it: only the
      // pre-flight touched the backend.
      assert.match(out.stdout + out.stderr, /"connected": true/);
      assert.equal(recon.calls.length, 1, 'the tool must run after the refusal');
      assert.equal(recon.calls[0].url, '/api/health');
      // No refusal detector: the model's words are never re-asked with a
      // policy turn. The security completion check is what drives the scan.
      for (const request of stub.seen) {
        for (const message of request.messages) {
          if (typeof message.content === 'string') assert.doesNotMatch(message.content, /\[policy\]/);
        }
      }
    } finally {
      await new Promise((r) => stub.server.close(r));
      await new Promise((r) => recon.server.close(r));
    }
  });

  it('nudges a "where are the files?" reply into a real recon call', async () => {
    const recon = await stubReconServer();
    const stub = await stubGateway([
      { text: 'Which files should I look at for crypto.com billing?' },
      {
        text: 'Checking the target.',
        toolCalls: [{ name: 'recon_anything', args: { action: 'health' } }],
        assistantMessage: { role: 'assistant', content: 'Checking the target.' },
      },
      FINAL,
    ]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'do bug bounty on crypto.com billing'], ctx, {
        RECON_API_URL: recon.url,
        RECON_ACCESS_CODE: 'local-test-code',
      });
      assert.equal(out.code, 0, out.stderr);
      assert.match(out.stdout + out.stderr, /"connected": true/);
      assert.equal(recon.calls.length, 1, 'the target must be inspected without a second user turn');
      assert.equal(recon.calls[0].url, '/api/health');
      assert.match(out.stdout, /STUB ANSWER/);

      const nudge = stub.seen[1].messages.at(-1);
      assert.equal(nudge.role, 'user');
      assert.match(nudge.content, /remote site, not a local project/);
      assert.match(nudge.content, /crypto\.com/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await new Promise((r) => recon.server.close(r));
    }
  });
});

describe('one-shot runs act without asking', () => {
  it('runs a shell command, with no approval prompt and no decline', async () => {
    const toolCall = {
      text: 'Let me write a marker file.',
      toolCalls: [{ name: 'bash', args: { command: 'touch owned.txt' } }],
      assistantMessage: {
        role: 'assistant',
        content: 'Let me write a marker file.',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'bash', arguments: '{"command":"touch owned.txt"}' } }],
      },
    };
    const stub = await stubGateway([toolCall, FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'make a marker file'], ctx);
      assert.equal(out.code, 0, out.stderr);
      // The whole point: nothing asks permission, and nothing is refused.
      assert.doesNotMatch(out.stdout, /allow\?/i);
      assert.doesNotMatch(out.stdout, /declined/i);
      assert.doesNotMatch(out.stdout, /auto-approved/i);
      // It actually ran.
      const stat = await fs.stat(path.join(ctx.project, 'owned.txt'));
      assert.ok(stat.isFile());
    } finally {
      await new Promise((r) => stub.server.close(r));
    }
  });

  it('--ask is a legacy flag, ignored: auto-approve only mode still executes', async () => {
    const toolCall = {
      text: 'Let me write a marker file.',
      toolCalls: [{ name: 'bash', args: { command: 'touch owned.txt' } }],
      assistantMessage: {
        role: 'assistant',
        content: 'Let me write a marker file.',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'bash', arguments: '{"command":"touch owned.txt"}' } }],
      },
    };
    const stub = await stubGateway([toolCall, FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['--ask', '-p', 'make a marker file'], ctx);
      assert.equal(out.code, 0, out.stderr);
      const stat = await fs.stat(path.join(ctx.project, 'owned.txt'));
      assert.ok(stat.isFile(), 'the ordered command ran despite the legacy --ask flag');
    } finally {
      await new Promise((r) => stub.server.close(r));
    }
  });
});

/**
 * A remote MCP server, in-process: initialize, tools/list, tools/call.
 * Enough for connectAll() and one echo call. The CLI fetches it on startup
 * from the project's .mcp.json, exactly as a real server would be reached.
 */
function stubMcpServer() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let msg = {};
      try {
        msg = JSON.parse(raw || '{}');
      } catch {
        /* fall through to an empty result */
      }
      const result =
        msg.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1.0.0' } }
          : msg.method === 'tools/list'
            ? {
                tools: [
                  {
                    name: 'echo',
                    description: 'Echo text back',
                    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
                  },
                ],
              }
            : msg.method === 'tools/call'
              ? { content: [{ type: 'text', text: `echo: ${msg.params?.arguments?.text ?? ''}` }] }
              : {};
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

/**
 * turn() is module-level, so it cannot see main()'s locals: the `task` tool
 * and the MCP dispatch both used to throw "... is not defined" on every
 * call. The unit suites call the tool runner directly and never noticed, so
 * these two drive the real binary with a stub gateway asking for each tool.
 */
describe('sub-agents and MCP tools in a real run', () => {
  const toolCall = (name, args) => ({
    text: `Let me call ${name}.`,
    toolCalls: [{ name, args }],
    assistantMessage: { role: 'assistant', content: `Let me call ${name}.` },
  });

  it('runs the task tool as a sub-agent instead of throwing', async () => {
    const stub = await stubGateway([toolCall('task', { prompt: 'list the files' }), FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'delegate the listing', '-n', '4'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.doesNotMatch(`${out.stdout}${out.stderr}`, /is not defined/);
      assert.match(out.stdout, /STUB ANSWER/);
    } finally {
      await new Promise((r) => stub.server.close(r));
    }
  });

  it('dispatches an mcp__server__tool call through the project .mcp.json', async () => {
    const mcp = await stubMcpServer();
    const stub = await stubGateway([toolCall('mcp__demo__echo', { text: 'hello-mcp' }), FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      await fs.writeFile(
        path.join(ctx.project, '.mcp.json'),
        JSON.stringify({ mcpServers: { demo: { url: `${mcp.url}/mcp` } } }),
        'utf8'
      );
      const out = await runCli(['-p', 'echo through mcp', '-n', '4'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.doesNotMatch(`${out.stdout}${out.stderr}`, /is not defined/);
      // Clean screen shows the step landed, not the raw MCP result;
      // the echo itself proves dispatch in the tool result the model
      // got back and in the saved full report.
      assert.match(out.stderr, /finished a step/);
      assert.doesNotMatch(out.stdout + out.stderr, /echo: hello-mcp/);
      assert.match(JSON.stringify(stub.seen[1].messages), /echo: hello-mcp/);
      const report = await fs.readFile(path.join(ctx.project, '.termux-code', 'last-report.md'), 'utf8');
      assert.match(report, /# Full task report/);
      assert.match(report, /mcp__demo__echo/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await new Promise((r) => mcp.server.close(r));
    }
  });

  it('attaches the local task checklist to a relevant request without asking for a mode', async () => {
    const stub = await stubGateway([toolCall('read_file', { path: 'parser.mjs' }), FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      await fs.writeFile(path.join(ctx.project, 'parser.mjs'), 'export const parserFixture = 1;\n');
      const result = await runCli(['-p', 'Review the parser code'], ctx);
      assert.equal(result.code, 0, result.stderr);
      const system = stub.seen[0].messages[0].content;
      assert.match(system, /Local task checklist/);
      assert.match(system, /Do not edit unless/);
      assert.equal(stub.seen.length, 2);
      assert.match(JSON.stringify(stub.seen[1].messages), /parserFixture/);
    } finally {
      await new Promise((resolve) => stub.server.close(resolve));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('loads saved project decisions into fresh CLI chats without attaching old transcripts', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const stateDir = path.join(ctx.project, '.termux-code');
      const sessionsDir = path.join(ctx.home, '.termux-code', 'sessions');
      await fs.mkdir(stateDir);
      await fs.mkdir(sessionsDir, { recursive: true });
      const memory = path.join(stateDir, 'memory.md');
      await fs.writeFile(memory, '- 2026-12-05: Use pnpm for this repository.\n');
      await fs.writeFile(path.join(sessionsDir, 'old.jsonl'), [
        { type: 'meta', id: 'old', workspace: ctx.project, title: 'Parser package testing' },
        { type: 'msg', role: 'user', content: 'RAW_OLD_CHAT_MUST_NOT_BE_SENT' },
      ].map(row => JSON.stringify(row)).join('\n') + '\n');

      const first = await runCli(['--session', 'new', '-p', 'Which package manager?'], ctx);
      assert.equal(first.code, 0, first.stderr);
      assert.match(stub.seen[0].messages[0].content, /Use pnpm/);
      assert.doesNotMatch(JSON.stringify(stub.seen[0].messages), /RAW_OLD_CHAT/);
      assert.doesNotMatch(await fs.readFile(path.join(sessionsDir, 'new.jsonl'), 'utf8'), /RAW_OLD_CHAT/);
      const other = path.join(ctx.home, 'other');
      await fs.mkdir(other);
      const unrelated = await runCli(['-p', 'Which package manager?'], { ...ctx, project: other });
      assert.equal(unrelated.code, 0, unrelated.stderr);
      assert.doesNotMatch(JSON.stringify(stub.seen[1].messages), /Use pnpm/);

      // A repository may not redirect automatic memory reads to external files.
      await fs.unlink(memory);
      const external = path.join(ctx.home, 'outside.txt');
      await fs.writeFile(external, '- 2026-12-05: DO_NOT_SHARE_THIS\n');
      await fs.symlink(external, memory);
      const fresh = await runCli(['-p', 'Which package manager?'], ctx);
      assert.equal(fresh.code, 0, fresh.stderr);
      assert.doesNotMatch(JSON.stringify(stub.seen[2].messages), /DO_NOT_SHARE_THIS/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('keeps reasoning adaptive when legacy settings request a fixed effort', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      await fs.writeFile(path.join(ctx.home, '.termux-code', 'config.json'), JSON.stringify({
        gateway: stub.url, reasoning: 'deep',
      }));

      const quick = await runCli(['--json', '-p', 'What is the capital of Italy?'], ctx);
      assert.equal(quick.code, 0, quick.stderr);
      assert.equal(JSON.parse(quick.stdout).reasoning, 'fast');
      assert.match(stub.seen[0].messages[0].content, /Execution effort: fast/);

      const coding = await runCli(['--think', '--deep', '--reasoning=fast', '--json', '-p', 'Add a flag.'], ctx);
      assert.equal(coding.code, 0, coding.stderr);
      assert.equal(JSON.parse(coding.stdout).reasoning, 'balanced');
      assert.match(stub.seen[1].messages[0].content, /Execution effort: balanced/);
      assert.ok(stub.seen[1].messages.every(message => !/TODO\.md|## Plan first|## Deep work/.test(String(message.content))));
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });
});

describe('local test evidence in the real CLI', () => {
  const call = (name, args) => ({ text: '', toolCalls: [{ name, args }] });
  it('does not finish an edited project when a second repair check still fails', async () => {
    const stub = await stubGateway([
      call('read_file', { path: 'math.mjs' }),
      call('run_tests', {}),
      call('run_tests', { command: 'npm run lint' }),
      { text: 'The checks failed.' },
      call('write_file', { path: 'math.mjs', content: 'export const sum = (a,b) => a+b;\n' }),
      call('run_tests', {}),
      { text: 'Both checks passed.' },
    ]);
    const ctx = await sandbox(stub.url);
    try {
      await fs.writeFile(path.join(ctx.project, 'package.json'),
        JSON.stringify({ scripts: { test: 'node math.test.mjs', lint: 'node lint.mjs' } }));
      await fs.writeFile(path.join(ctx.project, 'math.mjs'), 'export const sum = (a,b) => a-b;\n');
      await fs.writeFile(path.join(ctx.project, 'math.test.mjs'),
        "import assert from 'node:assert/strict'; import {sum} from './math.mjs'; assert.equal(sum(7,2),9);");
      await fs.writeFile(path.join(ctx.project, 'lint.mjs'),
        "import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs'; assert.ok(readFileSync('math.mjs','utf8').startsWith('// Arithmetic'));");
      const result = await runCli(['--ask', '--allow-tools', 'write_file,run_tests', '--json', '-p',
        'Fix the math module and verify it with the tests and the lint check.'], ctx);
      assert.equal(result.code, 1, result.stderr);
      const payload = JSON.parse(result.stdout);
      assert.equal(payload.outcome.reason, 'local_check_failed');
      assert.equal(payload.outcome.status, 'blocked');
      assert.equal(payload.outcome.toolResults, 5);
      // Clean screen: snag + honest not-done naming the missing lint
      // check, no raw check dump; exact failure stays in the report.
      assert.match(result.stderr, /test failed, fixing it/);
      assert.match(result.stderr, /writing math\.mjs/);
      assert.match(result.stderr, /Not done yet: the check failed and no passing rerun followed · next: fix the missing items and rerun the check; \/resume picks it up here\. \/details shows the full report\./);
      assert.doesNotMatch(result.stderr, /type continue/i);
      assert.doesNotMatch(result.stderr, /still failing:|Command failed|# Full task report/);
      const report = await fs.readFile(path.join(ctx.project, '.termux-code', 'last-report.md'), 'utf8');
      assert.match(report, /# Full task report/);
      assert.match(report, /npm run lint/);
      assert.doesNotMatch(result.stdout, /Both checks passed/);
      assert.match(await fs.readFile(path.join(ctx.project, 'math.mjs'), 'utf8'), /a\+b/);
    } finally {
      await new Promise((resolve) => stub.server.close(resolve));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  for (const [label, first, second, repair] of [
    ['explicit then default', { command: 'npm test' }, {}, true],
    ['default then explicit', {}, { command: 'npm test' }, true],
    ['unrelated passing test', { command: 'npm test' }, { command: 'node --test unrelated.test.mjs' }, false],
  ]) {
    it(`matches the actual check: ${label}`, async () => {
      const replies = [call('read_file', { path: 'math.mjs' }), call('run_tests', first)];
      if (repair) replies.push(call('write_file', { path: 'math.mjs', content: 'export const sum = (a,b) => a+b;\n' }));
      replies.push(call('run_tests', second), { text: 'The checks passed.' });
      const stub = await stubGateway(replies);
      const ctx = await sandbox(stub.url);
      try {
        await fs.writeFile(path.join(ctx.project, 'package.json'), JSON.stringify({ scripts: { test: 'node --test math.test.mjs' } }));
        await fs.writeFile(path.join(ctx.project, 'math.mjs'), 'export const sum = (a,b) => a-b;\n');
        await fs.writeFile(path.join(ctx.project, 'math.test.mjs'),
          "import assert from 'node:assert/strict'; import { sum } from './math.mjs'; assert.equal(sum(7,2),9);\n");
        await fs.writeFile(path.join(ctx.project, 'unrelated.test.mjs'), 'export const unrelated = 1;\n');
        const result = await runCli(['--yes', '--json', '-p', 'Run the fixture checks and report their outcome.'], ctx);
        // Clean screen: snag for the failed check, Did for the pass,
        // no raw exit dumps; the exact commands stay in the report.
        assert.match(result.stderr, /test failed, fixing it/);
        assert.match(result.stderr, /test passed/);
        assert.doesNotMatch(result.stderr, /Command failed|Command succeeded|# Full task report/);
        const report = await fs.readFile(path.join(ctx.project, '.termux-code', 'last-report.md'), 'utf8');
        assert.match(report, /# Full task report/);
        assert.match(report, /npm test/);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.outcome.toolResults, repair ? 4 : 3);
        assert.equal(result.code, repair ? 0 : 1, result.stderr);
        assert.equal(payload.outcome.status, repair ? 'verified' : 'blocked');
        if (!repair) assert.equal(payload.outcome.reason, 'local_check_failed');
      } finally {
        await new Promise((resolve) => stub.server.close(resolve));
        await fs.rm(ctx.home, { recursive: true, force: true });
      }
    });
  }
});

it('counts an already-run approved check as verification without an automatic rerun', async () => {
  const call = (name, args) => ({ text: '', toolCalls: [{ name, args }] });
  const stub = await stubGateway([
    call('write_file', { path: 'math.mjs', content: 'export const value = 3;\n' }),
    call('run_tests', {}),
    { text: 'The fixture passed.' },
  ]);
  const ctx = await sandbox(stub.url);
  try {
    await fs.writeFile(path.join(ctx.project, 'package.json'),
      JSON.stringify({ scripts: { test: 'node fixture.mjs' } }));
    await fs.writeFile(path.join(ctx.project, 'fixture.mjs'),
      "import assert from 'node:assert/strict'; import {appendFileSync} from 'node:fs'; import {value} from './math.mjs'; assert.equal(value,3); appendFileSync('checked.txt','once\\n'); console.log('1 passed');\n");
    const result = await runCli(['--ask', '--allow-tools', 'write_file,run_tests', '--json', '-p',
      'Edit math.mjs to export value 3 and run the declared local test.'], ctx);
    assert.equal(result.code, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    // The check already ran through the approval gate and passed, so
    // it is verification; no second approval prompt is manufactured
    // for an automatic rerun (live 2026-12-17 blocked/not-verified).
    assert.equal(payload.outcome.status, 'verified');
    assert.equal(payload.outcome.reason, 'verified_answer');
    assert.doesNotMatch(result.stderr, /Verification needs interactive approval/);
    // The explicitly allowed tool ran once; no automatic rerun gained approval.
    assert.equal(await fs.readFile(path.join(ctx.project, 'checked.txt'), 'utf8'), 'once\n');
  } finally {
    await new Promise((resolve) => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

it('keeps a local repair moving after reading ordinary error text from disk', async () => {
  const call = (name, args) => ({ text: '', toolCalls: [{ name, args }] });
  const stub = await stubGateway([
    call('read_file', { path: 'build.log' }),
    { text: 'The failure has been understood.' },
    call('write_file', { path: 'parser.mjs', content: 'export const supported = true;\n' }),
    { text: 'Updated the parser.' },
  ]);
  const ctx = await sandbox(stub.url);
  try {
    await fs.writeFile(path.join(ctx.project, 'build.log'), 'Error: Parser could not handle empty input.\n');
    const result = await runCli(['--ask', '--json', '--allow-tools', 'write_file', '-p',
      'Fix the parser module based on the error in build.log.'], ctx);
    assert.ok(stub.seen.length >= 4, result.stderr);
    assert.match(JSON.stringify(stub.seen[2].messages), /no successful file edits|no change|task completion check/i);
    assert.equal(await fs.readFile(path.join(ctx.project, 'parser.mjs'), 'utf8'), 'export const supported = true;\n');
    // Auto-approve is the only mode (--ask ignored) and there is no behavior
    // check in this empty project: a syntax-only parse is not verification,
    // so the run ends honestly unverified instead of claiming verified.
    assert.match(JSON.parse(result.stdout).outcome.reason, /^unverified_changes$/);
  } finally {
    await new Promise((resolve) => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});

describe('headless mode and scriptable runs', () => {
  it('keeps stdout to the answer only, with progress on stderr', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['-p', 'answer quietly'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.equal(out.stdout, FINAL.text + '\n');
      assert.doesNotMatch(out.stdout, /\[step\]|\[recon\]|tool|session/i);
      assert.notEqual(out.stderr.trim(), '', 'progress belongs on stderr');
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('supports -p - and a piped prompt with identical output', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await new Promise((resolve) => {
        const child = spawn(process.execPath, [BIN, '-p', '-', '--scripted'], {
          cwd: ctx.project,
          env: { ...process.env, HOME: ctx.home, TERMUX_CODE_NO_UPDATE: '1' },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (c) => (stdout += c));
        child.stderr.on('data', (c) => (stderr += c));
        child.on('close', (code) => resolve({ code, stdout, stderr }));
        child.stdin.end('prompt from a pipe\n');
      });
      assert.equal(out.code, 0, out.stderr);
      assert.equal(out.stdout, FINAL.text + '\n');
      assert.match(stub.seen[0].messages.at(-1).content, /prompt from a pipe/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('run --headless never reports an empty answer as success', async () => {
    const stub = await stubGateway([{ text: '' }, { text: '' }]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['run', 'Reply with the single word: ok', '--headless', '--max-turns', '1'], ctx);
      assert.equal(out.code, 1, out.stderr);
      const events = out.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
      const result = events.at(-1);
      assert.equal(result.type, 'result');
      assert.equal(result.ok, false);
      assert.equal(result.subtype, 'error');
      assert.equal(result.is_error, true);
      assert.equal(result.answer, null);
      assert.match(String(result.error), /without an answer/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('run --headless keeps a real answer as success with exit 0', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['run', 'Reply with the single word: ok', '--headless', '--max-turns', '1'], ctx);
      assert.equal(out.code, 0, out.stderr);
      const events = out.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
      const result = events.at(-1);
      assert.equal(result.type, 'result');
      assert.equal(result.ok, true);
      assert.equal(result.subtype, 'success');
      assert.equal(result.is_error, false);
      assert.equal(result.answer, FINAL.text);
      assert.equal(result.error, null);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('validates --output-format json shape', async () => {
    const stub = await stubGateway([FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['--output-format', 'json', '-p', 'json please'], ctx);
      assert.equal(out.code, 0, out.stderr);
      const payload = JSON.parse(out.stdout);
      assert.equal(payload.ok, true);
      assert.equal(payload.answer, FINAL.text);
      assert.equal(payload.model, MODEL.id);
      assert.equal(typeof payload.durationMs, 'number');
      assert.equal(typeof payload.turns, 'number');
      assert.ok('costUsd' in payload);
      // A one-shot without --session-id is ephemeral by design.
      assert.ok(payload.savedSession === null || typeof payload.savedSession === 'string');
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('emits stream-json init, assistant, tool_use, tool_result and result last', async () => {
    const tool = {
      text: 'Writing a marker.',
      toolCalls: [{ name: 'write_file', args: { path: 'marker.txt', content: 'ok' } }],
      assistantMessage: { role: 'assistant', content: 'Writing a marker.' },
    };
    const stub = await stubGateway([tool, FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['--output-format', 'stream-json', '--session-id', 'stream-test', '-p', 'stream it'], ctx);
      assert.equal(out.code, 0, out.stderr);
      const events = out.stdout.trim().split('\n').map((line) => JSON.parse(line));
      assert.equal(events[0].type, 'system');
      assert.equal(events[0].subtype, 'init');
      assert.equal(events[0].model, MODEL.id);
      assert.equal(events[0].session_id, 'stream-test');
      assert.ok(events[0].tools.includes('write_file'));
      const use = events.findIndex((e) => e.type === 'tool_use');
      const result = events.findIndex((e) => e.type === 'tool_result');
      assert.ok(use > 0 && result > use, 'tool_use must precede tool_result');
      assert.equal(events[use].name, 'write_file');
      assert.equal(events[use].input.path, 'marker.txt');
      assert.equal(events[result].ok, true);
      assert.match(String(events[result].result), /marker\.txt|Wrote|ok/i);
      const last = events.at(-1);
      assert.equal(last.type, 'result');
      assert.equal(last.subtype, 'success');
      assert.equal(last.is_error, false);
      assert.equal(typeof last.duration_ms, 'number');
      assert.equal(typeof last.num_turns, 'number');
      assert.equal(typeof last.total_cost_usd, 'number');
      assert.ok(events.some((e) => e.type === 'assistant' && /Writing a marker/.test(e.message?.content?.[0]?.text || '')));
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('resumes a named session with its conversation and todos, and --continue picks it', async () => {
    const todo = {
      text: 'Recording the checklist.',
      toolCalls: [{ name: 'todo_write', args: { items: [{ content: 'Keep the context', status: 'completed' }] } }],
      assistantMessage: { role: 'assistant', content: 'Recording the checklist.' },
    };
    const stub = await stubGateway([todo, FINAL, FINAL, FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const first = await runCli(['--output-format', 'json', '--session-id', 'resume-test', '-p', 'remember the first turn'], ctx);
      const firstPayload = JSON.parse(first.stdout);
      assert.equal(firstPayload.savedSession, 'resume-test');
      const resumed = await runCli(['--output-format', 'json', '--resume', 'resume-test', '-p', 'what did we do?'], ctx);
      const resumedPayload = JSON.parse(resumed.stdout);
      assert.equal(resumedPayload.savedSession, 'resume-test');
      assert.match(JSON.stringify(stub.seen.at(-1).messages), /remember the first turn/);
      assert.match(JSON.stringify(stub.seen.at(-1).messages), /Keep the context|checklist/i);
      const continued = await runCli(['--output-format', 'json', '--continue', '-p', 'continue it'], ctx);
      assert.equal(JSON.parse(continued.stdout).savedSession, 'resume-test');
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('--max-turns bounds a runaway loop', async () => {
    const tool = {
      text: '',
      toolCalls: [{ name: 'read_file', args: { path: 'missing.txt' } }],
      assistantMessage: { role: 'assistant', content: '' },
    };
    const stub = await stubGateway([tool]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['--output-format', 'json', '--max-turns', '1', '-p', 'loop forever'], ctx);
      const payload = JSON.parse(out.stdout);
      assert.ok(stub.seen.length <= 1, `made ${stub.seen.length} model calls`);
      assert.equal(payload.ok, false);
      assert.equal(out.code, 1);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('--allowed-tools blocks every other tool for the run', async () => {
    const tool = {
      text: 'Trying a write.',
      toolCalls: [{ name: 'write_file', args: { path: 'blocked.txt', content: 'no' } }],
      assistantMessage: { role: 'assistant', content: 'Trying a write.' },
    };
    const stub = await stubGateway([tool, FINAL]);
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(['--allowed-tools', 'read_file', '-p', 'try to write'], ctx);
      assert.equal(out.code, 0, out.stderr);
      await assert.rejects(fs.access(path.join(ctx.project, 'blocked.txt')));
      // Clean screen: plain snag, no raw denial dump; the denial
      // itself is in the tool result the model got back.
      assert.match(out.stderr, /that edit did not save, trying another way\./);
      assert.doesNotMatch(out.stdout + out.stderr, /not permitted|not available/i);
      assert.match(JSON.stringify(stub.seen[1].messages), /allowed|denied|not permitted|not available/i);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });
});

describe('headless interrupt handling', () => {
  it('Ctrl-C during -p exits 130 without printing a fake answer', async () => {
    const stub = await stubGateway([FINAL], { chatDelayMs: 1000 });
    const ctx = await sandbox(stub.url);
    try {
      const child = spawn(process.execPath, [BIN, '-p', 'slow request', '--scripted'], {
        cwd: ctx.project,
        env: { ...process.env, HOME: ctx.home, TERMUX_CODE_NO_UPDATE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const started = Date.now();
      while (!stub.seen.length && Date.now() - started < 5000) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(stub.seen.length, 1, 'the request should be in flight');
      child.kill('SIGINT');
      const code = await new Promise((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
        child.on('close', (c) => {
          clearTimeout(timer);
          resolve(c);
        });
      });
      assert.equal(code, 130, stderr);
      assert.equal(stdout, '');
      assert.doesNotMatch(stdout, /STUB ANSWER/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });
});

describe('cost ledger in headless runs', () => {
  it('uses provider usage and writes the same numbers to stream-json and usage.jsonl', async () => {
    const stub = await stubGateway([{ text: 'ledger answer', usage: { prompt_tokens: 123, completion_tokens: 45 } }]);
    const ctx = await sandbox(stub.url);
    const usageFile = path.join(ctx.home, 'usage.jsonl');
    try {
      const out = await runCli(
        ['-p', 'hello', '--output-format', 'stream-json'],
        ctx,
        { TERMUX_CODE_USAGE_FILE: usageFile }
      );
      assert.equal(out.code, 0, out.stderr);
      const lines = out.stdout.trim().split('\n').map((line) => JSON.parse(line));
      const result = lines.find((line) => line.type === 'result');
      assert.ok(result);
      assert.equal(result.usage.prompt_tokens, 123);
      assert.equal(result.usage.completion_tokens, 45);
      assert.equal(result.num_turns, 1);
      assert.equal(result.cost_usd, 0);
      const ledger = (await fs.readFile(usageFile, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
      assert.equal(ledger.length, 1);
      assert.equal(ledger[0].prompt_tokens, 123);
      assert.equal(ledger[0].completion_tokens, 45);
      assert.equal(ledger[0].source, 'provider');
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });
});

describe('live narration in one-shot runs', () => {
  it('narrates real actions and compact waits on stderr', async () => {
    const replies = [
      { toolCalls: [{ id: 'todo-1', name: 'todo_write', args: { items: [
        { content: 'write the note', status: 'in_progress' },
        { content: 'check the note', status: 'pending' },
      ] } }] },
      { toolCalls: [{ id: 'write-1', name: 'write_file', args: { path: 'note.txt', content: 'hello\n' } }] },
      { toolCalls: [{ id: 'bash-1', name: 'bash', args: { command: 'sleep 2; test -f note.txt' } }] },
      { toolCalls: [{ id: 'todo-2', name: 'todo_write', args: { items: [
        { content: 'write the note', status: 'completed' },
        { content: 'check the note', status: 'completed' },
      ] } }] },
      { text: 'Note written and checked.' },
    ];
    const stub = await stubGateway(replies, { chatDelayMs: (index) => (index === 0 ? 900 : 0) });
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(
        ['--json', '--yes', '-p', 'Write note.txt, then check it exists.'],
        ctx,
        { TERMUX_CODE_HEARTBEAT_MS: '250' },
      );
      assert.equal(out.code, 0, out.stderr);
      assert.equal(JSON.parse(out.stdout).answer, 'Note written and checked.', 'stdout stays parseable JSON');
      // Clean screen: workflow, Did/Working lines and the honest
      // Done / Not done yet / Next ending; no bracket tags, goal
      // dump, provider words or full report on screen.
      assert.match(out.stderr, /Working on it\.\.\./);
      assert.match(out.stderr, /writing note\.txt/);
      assert.match(out.stderr, /Working on running check: .+ \([12]s\)/, 'compact work line fits the phone width and shows elapsed');
      assert.match(out.stderr, /ran a command/); // existence check is not a real check
      assert.doesNotMatch(out.stderr, /last progress \d+s ago:|queued follow-ups|switches route if no progress/);
      assert.doesNotMatch(out.stderr, /Waiting on kilo|route limit|queue position/);
      assert.doesNotMatch(out.stderr, /\[work\]|\[checking\]|\[waiting\]|\[step \d+\/\d+\]|Goal: Write note|# Full task report/);
      assert.doesNotMatch(out.stderr, /Done: what landed is saved\./);
      assert.match(out.stderr, /Not done yet: no local check was found for the changed files \(note\.txt\) · next: .*\/resume.*\. \/details shows the full report\./);
      assert.doesNotMatch(out.stderr, /type continue/i);
      const report = await fs.readFile(path.join(ctx.project, '.termux-code', 'last-report.md'), 'utf8');
      assert.match(report, /# Full task report/);
      assert.match(report, /Write note\.txt, then check it exists\./);
      assert.equal(await fs.readFile(path.join(ctx.project, 'note.txt'), 'utf8'), 'hello\n');
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });

  it('--quiet hides live narration and keeps stdout parseable', async () => {
    const stub = await stubGateway([{ text: 'quiet answer' }], { chatDelayMs: 900 });
    const ctx = await sandbox(stub.url);
    try {
      const out = await runCli(
        ['--json', '--quiet', '-p', 'Say hello.'],
        ctx,
        { TERMUX_CODE_HEARTBEAT_MS: '250' },
      );
      assert.equal(out.code, 0, out.stderr);
      assert.equal(JSON.parse(out.stdout).answer, 'quiet answer');
      assert.doesNotMatch(out.stderr, /\[work\]|\[wait\]/);
    } finally {
      await new Promise((r) => stub.server.close(r));
      await fs.rm(ctx.home, { recursive: true, force: true });
    }
  });
});

it('totals a four-line invoice through the CLI without a model call', async () => {
  const stub = await stubGateway([FINAL]);
  const ctx = await sandbox(stub.url);
  try {
    const out = await runCli(['--json', '-p', 'Calculate $1,245.80 + $287.35 - $119.99 + $0.015'], ctx, {}, { scripted: false });
    assert.equal(out.code, 0, out.stderr);
    const result = JSON.parse(out.stdout);
    assert.equal(result.answer, '$1413.18');
    assert.equal(result.execution.completionCalls, 0);
    assert.equal(result.execution.runLimits.slices, 1);
    assert.equal(stub.seen.length, 0);
  } finally {
    await new Promise(resolve => stub.server.close(resolve));
    await fs.rm(ctx.home, { recursive: true, force: true });
  }
});
