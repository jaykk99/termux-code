/**
 * Round 29 regression tests: route truth + in-loop syntax checks.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { completeWithFailover, FailoverError, FailureTracker, chainFailureLines } from '../lib/failover.mjs';
import { fetchVeniceGuestAvailability, listModels, directModels } from '../lib/models.mjs';
import { defaultModelRows, allModelRows } from '../lib/only-two-models.mjs';
import { veniceTwoPlan } from '../lib/venice-two.mjs';
import { taskReportText } from '../lib/task-report.mjs';
import { plainRouteReason, noAnswerProgressLine } from '../lib/clean-screen.mjs';
import { autoUncensoredPlan, autoUncensoredAllOutLines } from '../lib/auto-uncensored.mjs';
import { runInLoopSyntax, formatSyntaxFeedback } from '../lib/inloop-tests.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

const DS = 'deepseek-v4.1-flash-abliterated';
const GLM = 'glm-5.3-flash-abliterated';
const ab = (id) => ({ id, label: id, provider: 'abliteratedai', providerLabel: 'AbliteratedAI', source: 'direct', free: true, auth: 'none', tools: false, noSignup: true });
const normal = { id: 'zhipu/glm-5.3:free', label: 'GLM 5.3 standard normal', provider: 'grexlabs', providerLabel: 'GrexLabs', source: 'direct', free: true, auth: 'none', tools: false, noSignup: true, fallbackOnly: true };

async function tempDir(prefix) { return fs.mkdtemp(path.join(os.tmpdir(), prefix)); }

test('round29 job1: strict uncensored seat never calls a healthy normal route and lists every uncensored route with its real reason', async () => {
  const home = await tempDir('r29-j1-home-');
  const env = { ...process.env, HOME: home, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' };
  try {
    const tracker = new FailureTracker();
    let normalCalls = 0;
    let uncensoredCalls = 0;
    let caught = null;
    try {
      await completeWithFailover(
        [ab(DS), ab(GLM), normal],
        [{ role: 'user', content: 'hi' }],
        async (model) => {
          if (model.provider === 'grexlabs') { normalCalls += 1; return { text: 'normal answer', toolCalls: [], assistantMessage: { role: 'assistant', content: 'normal answer' } }; }
          uncensoredCalls += 1;
          throw Object.assign(new Error('capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground or use a personal key; route rests until 00:00 UTC'), { status: 403, capped: true });
        },
        tracker,
        { uncensoredOnly: true, noSignupEnv: env, fastRoutePreference: false, retryBaseMs: 0, maxAttempts: 5 },
      );
    } catch (err) { caught = err; }
    assert.ok(caught instanceof FailoverError, 'strict uncensored gives no answer when all uncensored routes fail');
    assert.ok(uncensoredCalls >= 1, 'an uncensored route was actually tried');
    assert.equal(normalCalls, 0, 'healthy normal route must never be called for an uncensored seat');
    assert.match(caught.message, /All uncensored routes are out right now/);
    assert.match(caught.message, /No normal route was used/);
    assert.ok(caught.message.includes(`abliteratedai/${DS}`), caught.message);
    assert.ok(caught.message.includes(`abliteratedai/${GLM}`), caught.message);
    assert.match(caught.message, /trial verification required/i);
    assert.doesNotMatch(caught.message, /grexlabs/i);
  } finally { await fs.rm(home, { recursive: true, force: true }).catch(() => {}); }
});

test('round29 job2: venice-two is out of the default list, stays in all, reachable guest works, unreachable says so', async () => {
  const models = [ab(DS), ab(GLM)];
  const def = defaultModelRows(models, { env: { ...process.env, HOME: await tempDir('r29-j2-home-') } });
  assert.equal(def.length, 3);
  assert.deepEqual(def.map((m) => m.id), [DS, GLM, 'auto']);
  assert.ok(!def.some((m) => m.id === 'venice-two'));
  assert.ok(allModelRows(models, { env: { ...process.env, HOME: await tempDir('r29-j2-home2-') } }).some((m) => m.id === 'venice-two'));

  const down = await fetchVeniceGuestAvailability({ ...process.env, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' });
  assert.equal(down.ok, false);
  assert.match(down.reason, /venice-guest endpoint not reachable/);

  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/api/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, models: ['deepseek-v4-1-flash-uncensored', 'olafangensan-glm-4.7-flash-heretic'] }));
      return;
    }
    res.writeHead(404); res.end('no');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const up = await fetchVeniceGuestAvailability({ ...process.env, VENICE_GUEST_ENDPOINT: `http://127.0.0.1:${port}` });
    assert.equal(up.ok, true);
    assert.equal(up.models.length, 2);
    const guestRows = [
      { provider: 'venice-guest', auth: 'venice-guest', id: 'deepseek-v4-1-flash-uncensored', label: 'DS' },
      { provider: 'venice-guest', auth: 'venice-guest', id: 'olafangensan-glm-4.7-flash-heretic', label: 'GLM' },
    ];
    const plan = veniceTwoPlan(guestRows, {});
    assert.equal(plan.eligible.length, 2, 'reachable guest rows make venice-two plan work');
  } finally { await new Promise((r) => server.close(r)); }
});

test('round29 job2: 403 trial gate is shown as that gate, not a timed-out park, and auto plans name it', async () => {
  const home = await tempDir('r29-j2b-home-');
  const env = { ...process.env, HOME: home, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' };
  try {
    const tracker = new FailureTracker();
    const models = [ab(DS), ab(GLM)];
    let caught = null;
    try {
      await completeWithFailover(models, [{ role: 'user', content: 'hi' }], async () => {
        throw Object.assign(new Error('AbliteratedAI trial_verification_required (HTTP 403)'), { status: 403 });
      }, tracker, { pinFirst: models[0], pinStrict: true, pinSilentFallback: false, noSignupEnv: env, fastRoutePreference: false, retryBaseMs: 0, maxAttempts: 2 });
    } catch (err) { caught = err; }
    assert.ok(caught instanceof FailoverError);
    assert.match(caught.message, /trial_verification_required|trial verification required/i);
    assert.doesNotMatch(caught.message, /parked after a timed-out attempt/);

    let second = null;
    try {
      await completeWithFailover(models, [{ role: 'user', content: 'hi again' }], async () => {
        throw new Error('should not be called while parked');
      }, tracker, { pinFirst: models[0], pinStrict: true, pinSilentFallback: false, noSignupEnv: env, fastRoutePreference: false, retryBaseMs: 0, maxAttempts: 2 });
    } catch (err) { second = err; }
    assert.ok(second instanceof FailoverError);
    assert.match(second.message, /trial verification required/i);
    assert.doesNotMatch(second.message, /parked after a timed-out attempt/);

    const plan = autoUncensoredPlan(models, { env, tracker });
    const ds = plan.attempts.find((a) => a.modelId === DS);
    assert.ok(ds && /trial verification required/i.test(ds.reason || ''), JSON.stringify(plan.attempts));
    const allOut = autoUncensoredAllOutLines({ attempts: [], preFailures: plan.attempts }).join('\n');
    assert.match(allOut, /abliteratedai\/deepseek-v4\.1-flash-abliterated.*trial verification required/i);
  } finally { await fs.rm(home, { recursive: true, force: true }).catch(() => {}); }
});

test('round29 job2: local pre-request failure is not called no reply/no answer, and report reads workspace', async () => {
  assert.notEqual(plainRouteReason('other', 'No models available for failover.'), 'no reply');
  assert.notEqual(plainRouteReason('other', 'No route was eligible.'), 'no reply');
  const line = noAnswerProgressLine({ routes: [{ route: 'abliteratedai/x', kind: 'not eligible', message: 'Pinned model x is parked: trial verification required (HTTP 403)' }], step: 1, file: 'a.js', next: 'stop' });
  assert.doesNotMatch(line, /no reply|No answer after 1s/i);

  const root = await tempDir('r29-report-');
  try {
    await fs.writeFile(path.join(root, 'made.js'), 'const a = 1;\nconst b = 2;\n');
    const report = taskReportText({ reportPrompt: 'write made.js', summaryFiles: [], reportSteps: [] }, { root });
    assert.doesNotMatch(report, /No files changed\./);
    assert.match(report, /made\.js \(2 lines now\)/);
  } finally { await fs.rm(root, { recursive: true, force: true }).catch(() => {}); }
});

const toolCall = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const MODEL = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };

test('round29 job3: syntax error is fed into the next step and check runs with no test command; one summary line per check', { timeout: 20_000 }, async () => {
  const home = await tempDir('r29-j3-home-');
  const root = await tempDir('r29-j3-ws-');
  const oldHome = process.env.HOME;
  const oldEndpoint = process.env.VENICE_GUEST_ENDPOINT;
  process.env.HOME = home;
  process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
  try {
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    let calls = 0;
    const seen = [];
    const thread = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write src/broken.mjs and src/ok.mjs.' }];
    const metrics = {};
    const replies = [
      toolCall('bash', { command: "printf 'export const x = ;\\n' > src/broken.mjs" }),
      toolCall('write_file', { path: 'src/ok.mjs', content: 'export const ok = 1;\n' }),
      plain('Done.'),
    ];
    await turn(MODEL, thread, null, root, async () => {
      seen.push(thread.map((m) => ({ role: m.role, content: String(m.content ?? '') })));
      return replies[Math.min(calls++, replies.length - 1)];
    }, {}, {
      metrics, qualityGates: true, autoContinue: false, maxSteps: 8,
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    });
    assert.ok(seen.length >= 2);
    const secondPrompt = seen[1].map((m) => `${m.role}:${m.content}`).join('\n');
    assert.match(secondPrompt, /\[In-loop syntax\] src\/broken\.mjs: syntax error/);
    assert.match(secondPrompt, /node --check failed/);
    assert.match(secondPrompt, /Fix this syntax error in the next step/);
    assert.equal(metrics.inLoopChecks?.length, 2, 'one check record per written .mjs file');
    const broken = metrics.inLoopChecks.find((c) => c.file === 'src/broken.mjs');
    const ok = metrics.inLoopChecks.find((c) => c.file === 'src/ok.mjs');
    assert.equal(broken.syntaxOk, false);
    assert.match(broken.syntaxError, /SyntaxError|Unexpected|syntax/i);
    assert.equal(ok.syntaxOk, true);
    assert.equal(ok.tests, null, 'no test command exists: syntax check still ran, tests not run');
    assert.equal(Number(metrics.inLoopTestRuns ?? 0), 0);
    const report = taskReportText(metrics, { root });
    assert.match(report, /## In-loop checks/);
    assert.match(report, /step 1: src\/broken\.mjs — syntax error/);
    assert.match(report, /step 2: src\/ok\.mjs — syntax ok; tests: not run/);
    const thirdPrompt = seen[2].map((m) => `${m.role}:${m.content}`).join('\n');
    assert.match(thirdPrompt, /\[In-loop syntax\] src\/ok\.mjs: syntax ok/);
  } finally {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    if (oldEndpoint === undefined) delete process.env.VENICE_GUEST_ENDPOINT; else process.env.VENICE_GUEST_ENDPOINT = oldEndpoint;
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('round29 job3: runInLoopSyntax and formatSyntaxFeedback report both outcomes', async () => {
  const root = await tempDir('r29-syn-');
  try {
    await fs.writeFile(path.join(root, 'ok.mjs'), 'export const a = 1;\n');
    await fs.writeFile(path.join(root, 'bad.js'), 'const = ;\n');
    const good = await runInLoopSyntax({ root, file: 'ok.mjs' });
    const bad = await runInLoopSyntax({ root, file: 'bad.js' });
    assert.equal(good.ok, true);
    assert.equal(bad.ok, false);
    assert.match(formatSyntaxFeedback(good), /syntax ok/);
    assert.match(formatSyntaxFeedback(bad), /syntax error/);
  } finally { await fs.rm(root, { recursive: true, force: true }).catch(() => {}); }
});
