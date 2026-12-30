/**
 * Regression tests for the six issues in the 2026-12-27 full test report:
 * slash prefix collision + Bro URL validation, blocked/budget stop, early
 * finish for small coding tasks + payout harness support, /update truth,
 * /model-info tools honesty, and pinned-model mismatch honesty.
 * Stubbed models only; no provider requests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { matchSlashCommand, validBroUrl } from '../lib/slash-match.mjs';
import { modelToolsLine, modelNativeTools } from '../lib/model-info.mjs';
import { updateResultLine, updateSwappedFromLog } from '../lib/update-run.mjs';
import { PromptPathGuard } from '../lib/prompt-path-guard.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';
import { stageBigPrompt } from '../lib/prompt-input.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { earlyFinishDecision } from '../lib/finish-early.mjs';
import { taskAnchor } from '../lib/task-drift.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { runTool } from '../lib/tools.mjs';
import { turn } from '../bin/termux-code.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'termux-code.mjs');
const HOOK_PROMPT = path.join(ROOT, 'benchmarks', 'hookwatch-prompt-100k.txt');
const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const toolReply = (name, args) => ({
  text: '', toolCalls: [{ name, args }],
  assistantMessage: { role: 'assistant', content: '' },
});
const realTools = (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true });

async function runInteractive(commands, { home, workspace, timeoutMs = 20_000 } = {}) {
  return await new Promise((resolve) => {
    const child = spawn('script', ['-qec', `"${process.execPath}" "${CLI}" --no-update-check -C "${workspace}"`, '/dev/null'], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TERMUX_CODE_SESSIONS_DIR: path.join(home, 'sessions'),
        VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
        TERM: 'xterm-256color',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let sent = false;
    const send = async () => {
      if (sent) return;
      sent = true;
      await sleep(250);
      for (const line of commands) {
        child.stdin.write(`${line}\r`);
        await sleep(150);
      }
      try { child.stdin.end(); } catch {}
    };
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (!sent && /❯/.test(out)) void send();
    });
    child.stderr.on('data', (d) => { err += d.toString(); });
    const boot = setTimeout(() => { void send(); }, 1800);
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      clearTimeout(boot);
      resolve({ code, out, err });
    });
  });
}

test('slash matcher picks the longest command; /browser never touches broBaseUrl; bad Bro URLs refused', async () => {
  assert.equal(matchSlashCommand('/browser status', ['/bro', '/browser', '/bro-code'])?.command, '/browser');
  assert.equal(matchSlashCommand('/bro-code abc', ['/bro', '/bro-code'])?.command, '/bro-code');
  assert.equal(matchSlashCommand('/bro https://bro.example', ['/bro-code', '/bro'])?.command, '/bro');
  assert.equal(matchSlashCommand('/browser', ['/bro']), null);
  assert.equal(validBroUrl('https://bro.example/api'), true);
  assert.equal(validBroUrl('http://127.0.0.1:8898'), true);
  for (const bad of ['wser', 'not-a-url', 'ftp://bro.example', 'https://', 'javascript:alert(1)']) {
    assert.equal(validBroUrl(bad), false, bad);
  }

  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-slash-'));
  const home = path.join(base, 'home');
  const workspace = path.join(base, 'ws');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(workspace, { recursive: true });
  try {
    const res = await runInteractive([
      '/browser',
      '/bro not-a-url',
      '/bro https://bro.example/gw',
      '/browser status',
      '/bro off',
      '/exit',
    ], { home, workspace });
    const cfgFile = path.join(home, '.termux-code', 'config.json');
    const output = `${res.out}\n${res.err}`;
    assert.match(output, /browser access/, 'real /browser diagnostic ran');
    assert.match(output, /Bro URL must be an http:\/\/ or https:\/\/ URL\. Nothing saved\./, 'garbage refused in one plain line');
    assert.match(output, /Saved\. Bro is tried first from the next restart\./, 'valid /bro saved');
    assert.doesNotMatch(output, /Saved\. Bro is tried first from the next restart\.\\\\n/, 'no literal backslash-n output');
    let cfg = {};
    try { cfg = JSON.parse(await fs.readFile(cfgFile, 'utf8')); } catch {}
    assert.equal(Object.hasOwn(cfg, 'broBaseUrl'), false, '/bro off left no broBaseUrl');
    // Re-run without clear to inspect the exact saved URL and /browser non-touch.
    const res2 = await runInteractive(['/browser', '/bro https://bro.example/gw', '/browser status', '/exit'], { home, workspace });
    assert.match(`${res2.out}${res2.err}`, /browser access/);
    cfg = JSON.parse(await fs.readFile(cfgFile, 'utf8'));
    assert.equal(cfg.broBaseUrl, 'https://bro.example/gw');
    const res3 = await runInteractive(['/browser status', '/bro not-a-url', '/exit'], { home, workspace });
    assert.match(`${res3.out}${res3.err}`, /Bro URL must be an http:\/\/ or https:\/\/ URL\. Nothing saved\./);
    cfg = JSON.parse(await fs.readFile(cfgFile, 'utf8'));
    assert.equal(cfg.broBaseUrl, 'https://bro.example/gw', '/browser and garbage never overwrite broBaseUrl');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('a budget-exhausted staged run stops by itself with one plain line and no extra writes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-budget-stop-'));
  try {
    const text = await fs.readFile(HOOK_PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const p4 = ctx.phases.find((p) => p.id === 'P4');
    ctx.phases = [p4];
    const scratch = path.join(root, 'hookwatch', 'scratch.txt');
    const metrics = {};
    const logs = [];
    const realLog = console.log;
    const realErr = console.error;
    console.log = (...args) => logs.push(args.join(' '));
    console.error = (...args) => logs.push(args.join(' '));
    let calls = 0;
    const started = Date.now();
    try {
      await turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
        null, root,
        async () => {
          calls += 1;
          await sleep(80);
          return toolReply('write_file', { path: 'hookwatch/scratch.txt', content: `wave ${calls} real content with enough bytes.\n` });
        },
        {},
        {
          metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
          maxSteps: 40, promptContext: ctx,
          buildBudgetMs: 1200, deadlineMs: Date.now() + 30_000,
          toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
        },
      );
    } finally {
      console.log = realLog;
      console.error = realErr;
    }
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 8_000, `stopped quickly at its budget (elapsed=${elapsed}ms)`);
    const after = await fs.readFile(scratch, 'utf8');
    const callsAfter = calls;
    const mtimeAfter = (await fs.stat(scratch)).mtimeMs;
    await sleep(350);
    assert.equal(calls, callsAfter, 'no model call after the stop');
    assert.equal(await fs.readFile(scratch, 'utf8'), after, 'no extra rewrite after the stop');
    assert.equal((await fs.stat(scratch)).mtimeMs, mtimeAfter, 'file mtime unchanged in grace window');
    const failed = (metrics.phaseFailures || []).find((f) => f.id === 'P4');
    assert.ok(failed, 'P4 was marked failed');
    assert.ok(metrics.phaseBlocked, 'blocked state recorded');
    assert.match(metrics.phaseBlockedLine || logs.join('\n'), /I stopped the build:.*failed steps: P4 Tests.*next:/);
    assert.ok(logs.some((l) => /I stopped the build:.*failed steps: P4 Tests.*next:/.test(l)), 'one plain line names failed step and next action');
    const decision = autoContinueDecision(metrics, { continuations: 0 });
    assert.equal(decision.action, 'stop');
    assert.match(decision.reason, /failed steps: P4/);
    // A staged build budget also stops auto-continue instead of fresh slices.
    const budgetDecision = autoContinueDecision({
      stopReason: 'budget', stagedBudgetSpent: true, budgetSpent: true,
      remainingDeliverables: ['hookwatch/RESEARCH.md'],
    }, { continuations: 0 });
    assert.equal(budgetDecision.action, 'stop');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('small coding task concludes verified when its own check passes, without another rewrite step', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-early-code-'));
  const prompt = 'Create a working Node.js module in the current folder: write math.mjs exporting function add(a, b) that returns a + b, and test/math.test.mjs using node:test and node:assert that tests add(2, 3) === 5 and add(-1, 1) === 0. Then run `node --test test/math.test.mjs` with bash and fix any failure. Do not use any dependencies.';
  assert.equal(earlyFinishDecision({ prompt, harnessVerifyPassed: true, changedSize: 2 }).finish, true);
  assert.deepEqual(taskAnchor(prompt).deliverables, ['math.mjs', 'test/math.test.mjs'], 'backticked check command is not a deliverable path');
  assert.equal(earlyFinishDecision({ prompt: 'Build a dashboard', harnessVerifyPassed: true, changedSize: 1 }).finish, false);
  try {
    await fs.mkdir(path.join(root, 'test'), { recursive: true });
    const metrics = {};
    let calls = 0;
    const replies = [
      toolReply('write_file', { path: 'math.mjs', content: 'export function add(a, b) { return a + b; }\n' }),
      toolReply('write_file', {
        path: 'test/math.test.mjs',
        content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../math.mjs';\ntest('add works', () => { assert.equal(add(2, 3), 5); assert.equal(add(-1, 1), 0); });\n",
      }),
      toolReply('bash', { command: 'node --test test/math.test.mjs' }),
    ];
    const realLog = console.log;
    console.log = () => {};
    try {
      await turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
        null, root,
        async () => {
          calls += 1;
          return replies.shift() || toolReply('write_file', { path: 'math.mjs', content: 'export function add() { return 0; }\n' });
        },
        {},
        {
          metrics, qualityGates: true, verify: { enabled: false }, autoContinue: false,
          maxSteps: 10, toolRunner: realTools,
        },
      );
    } finally {
      console.log = realLog;
    }
    assert.equal(calls, 3, 'no extra model rewrite step after the check passed');
    assert.equal(metrics.stopReason, 'verified_answer', JSON.stringify(metrics));
    assert.equal(metrics.verification, 'passed');
    assert.match(await fs.readFile(path.join(root, 'math.mjs'), 'utf8'), /return a \+ b/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('payout harness allows the staged script command and runs payout.mjs to create payouts.json', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-payout-harness-'));
  try {
    const prompt = [
      'Payout policy for cases:',
      '- basic: platform fee 290 bps of gross; holdback 500 bps of net after fee and tax.',
      '- pro: platform fee 190 bps of gross; holdback 300 bps of net after fee and tax.',
      '- US: 825 bps.',
      '- FR: 2000 bps.',
      'C001 | gross=100.00 | country=US | plan=basic',
      'C002 | gross=250.05 | country=FR | plan=pro',
      'DELIVERABLE: Write payouts.json in the workspace root.',
    ].join('\n');
    const stagedDir = path.join(root, '.termux-code', 'prompts');
    await fs.mkdir(stagedDir, { recursive: true });
    const absPath = path.join(stagedDir, 'test.txt');
    await fs.writeFile(absPath, prompt);
    const promptContext = { path: '.termux-code/prompts/test.txt', absPath, deliverables: ['payouts.json'], relevant: [] };

    const guard = new PromptPathGuard();
    assert.equal(guard.check({ name: 'bash', args: { command: `cat ${absPath}` } }, promptContext)?.note?.startsWith('PROMPT_READ_HELD'), true);
    assert.equal(guard.check({ name: 'bash', args: { command: `node payout.mjs ${absPath}` } }, promptContext), null, 'node script with staged prompt argv is allowed');

    await fs.writeFile(path.join(root, 'payout.mjs'), [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "const text = readFileSync(process.argv[2], 'utf8');",
      "if (!text.includes('C001') || !text.includes('C002')) process.exit(2);",
      "writeFileSync('payouts.json', JSON.stringify({ payouts: { C001: '92.02', C002: '237.02' }, total_payout: '329.04' }));",
    ].join('\n'));
    const res = await checkFinishDeliverables(root, prompt, { changed: [], promptContext });
    assert.equal(res.ok, true, JSON.stringify(res.issues));
    assert.ok(res.scriptRuns.some((r) => r.file === 'payout.mjs' && r.exitCode === 0), JSON.stringify(res.scriptRuns));
    const written = JSON.parse(await fs.readFile(path.join(root, 'payouts.json'), 'utf8'));
    assert.deepEqual(written, { payouts: { C001: '92.02', C002: '237.02' }, total_payout: '329.04' });

    // A wrong payout script output is still rejected by the exact policy gate.
    await fs.unlink(path.join(root, 'payouts.json'));
    await fs.writeFile(path.join(root, 'payout.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('payouts.json', JSON.stringify({ payouts: { C001: '1.00', C002: '2.00' }, total_payout: '3.00' }));\n");
    const bad = await checkFinishDeliverables(root, prompt, { changed: [], promptContext });
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.some((i) => i.code === 'payouts-mismatch'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('/update reads real disk state after a post-swap launcher failure', () => {
  const log = [
    'pinned ref 53714fa8f9fa2203b157e9c78a92d3f88920ee8b',
    ' › Installed termux-code 0.2.0 · build 53714fa (installed 2026-12-27).',
    '/usr/local/bin/.termux-code-launcher.17907: Permission denied',
    ' › Updated on disk, but the launcher could not be made executable.',
    ' › The new build is already on disk at /tmp/slash-home/.termux-code/app and the previous build is at /tmp/slash-home/.termux-code/app-prev.',
  ].join('\n');
  assert.equal(updateSwappedFromLog(log), true);
  const sameCommit = updateResultLine({ status: 1, before: '53714fa8f9fa2203b157e9c78a92d3f88920ee8b', after: '53714fa8f9fa2203b157e9c78a92d3f88920ee8b', swapped: true });
  assert.doesNotMatch(sameCommit, /Update failed, kept the current build/);
  assert.match(sameCommit, /Updated on disk to 53714fa; restart termux-code to use it/);
  assert.equal(updateResultLine({ status: 22, before: 'aaaaaaa1', after: null }), 'Update failed, kept the current build. /details update shows why.');
  assert.equal(updateSwappedFromLog('pinned update aborted: download failed\n'), false);
});

test('/model-info reports text protocol for Inferway routes and no native tools for tools:false', () => {
  assert.equal(modelNativeTools({ provider: 'inferway', tools: false }), false);
  assert.equal(modelNativeTools({ provider: 'inferway', tools: true }), false, 'Inferway routes are text-protocol');
  assert.equal(modelNativeTools({ provider: 'horde', tools: false }), false);
  assert.match(modelToolsLine({ provider: 'inferway', tools: false }), /text protocol only, no native function calling/);
  assert.doesNotMatch(modelToolsLine({ provider: 'inferway', tools: false }), /native function calling \(where supported/);
  assert.match(modelToolsLine({ provider: 'openai', tools: true }), /native function calling/);
});

test('pinned-model mismatch prints one plain line and labels the fallback as served, not the pin', async () => {
  const pinned = { id: 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', provider: 'horde', auth: 'horde', free: true, source: 'direct', label: 'pin uncensored' };
  const fallback = { id: 'qwen/qwen4-35b-a3b-uncensored', provider: 'inferway', auth: 'none', free: true, source: 'direct', label: 'fallback uncensored' };
  const fn = async (m) => {
    if (m.id === pinned.id) return { ...plain('wrong answer'), servedModel: 'koboldcpp/L3-8B-Stheno-v3.2' };
    return { ...plain('fallback answer'), servedModel: m.id };
  };
  const lines = [];
  const realErr = console.error;
  console.error = (...args) => lines.push(args.join(' '));
  try {
    const out = await completeWithFailover([pinned, fallback], [{ role: 'user', content: 'hi' }], fn, new FailureTracker(), {
      pinFirst: pinned, pinStrict: true, pinSilentFallback: true, retryBaseMs: 0,
    });
    assert.equal(out.reply.text, 'fallback answer');
    assert.equal(out.model.id, fallback.id, 'winner is the served fallback, never the pin');
    assert.ok(out.attempts.some((a) => a.modelId === pinned.id && a.servedMismatch === true && a.ok === false));
  } finally {
    console.error = realErr;
  }
  const mismatchLine = lines.find((l) => /Pinned model/.test(l));
  assert.ok(mismatchLine, `plain pin mismatch line printed: ${lines.join(' | ')}`);
  assert.match(mismatchLine, /was not served; koboldcpp\/L3-8B-Stheno-v3\.2 answered instead; the pin did not hold\./);
  assert.equal(lines.filter((l) => /Pinned model/.test(l)).length, 1, 'exactly one plain pin mismatch line');
});
