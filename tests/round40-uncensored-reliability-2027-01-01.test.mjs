/**
 * Round 40: verified uncensored-path failures on main 2dcacb7.
 * 1. AbliteratedAI shared trial bucket: one request at a time, no double race.
 * 2. Trial 403 / 429 back off so a waiting call does not spend a slot.
 * 3. A pinned uncensored model never swaps to slow Horde silently.
 * 4. Simple "write t.js and run it" verifies with node t.js, not npm test.
 * 5. A saved finished/abandoned plan does not leak into a different prompt.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { complete } from '../lib/agent.mjs';
import { raceRoutes } from '../lib/queue-race.mjs';
import { checkpointRelates } from '../lib/task-checkpoint.mjs';
import { buildDoneMeansLine } from '../lib/inloop-tests.mjs';
import { chooseTaskCheckCommand, scriptRunCommandForPrompt, npmTestUsable, localCheckStatus } from '../lib/verify.mjs';
import { noSignupCapsSnapshot } from '../lib/no-signup-routes.mjs';
import { runFailoverTurn, turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

const DS = 'deepseek-v4.1-flash-abliterated';
const GLM = 'glm-5.3-flash-abliterated';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withSandbox(fn) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'r40-home-'));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r40-ws-'));
  const caps = path.join(home, 'no-signup-caps.json');
  const saved = {
    home: process.env.HOME,
    caps: process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE,
    venice: process.env.VENICE_GUEST_ENDPOINT,
  };
  process.env.HOME = home;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = caps;
  process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
  try {
    return await fn({ root, home, caps });
  } finally {
    if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home;
    if (saved.caps === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE; else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = saved.caps;
    if (saved.venice === undefined) delete process.env.VENICE_GUEST_ENDPOINT; else process.env.VENICE_GUEST_ENDPOINT = saved.venice;
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

function abModel(id, url = 'http://127.0.0.1:1/v1/chat/completions') {
  return {
    id, label: `${id} Uncensored`, provider: 'abliteratedai', providerLabel: 'AbliteratedAI public trial (no signup)',
    source: 'direct', free: true, tools: false, auth: 'none', noSignup: true, url,
  };
}

async function withStubServer(handler) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => handler({ req, res, raw }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => server.close(resolve));
  return { base, close };
}

function trialVerificationResponse(res) {
  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { type: 'trial_verification_required', message: 'Verify in the Playground at https://abliteratedai.io/playground or use a personal API key.' } }));
}

test('round40: raceRoutes never puts two AbliteratedAI trial models in flight', async () => {
  let activeAb = 0;
  let maxActiveAb = 0;
  const submitted = [];
  const submit = async (route) => {
    submitted.push(`${route.provider}/${route.id}`);
    if (route.provider === 'abliteratedai') {
      activeAb += 1;
      maxActiveAb = Math.max(maxActiveAb, activeAb);
    }
    await sleep(route.provider === 'inferway' ? 40 : 30);
    if (route.provider === 'abliteratedai') activeAb -= 1;
    return { text: `${route.provider} ok`, toolCalls: [], assistantMessage: { role: 'assistant', content: `${route.provider} ok` } };
  };
  const inferway = { provider: 'inferway', id: 'qwen/qwen4-35b-a3b-uncensored', auth: 'none', free: true, label: 'Qwen uncensored' };
  const out = await raceRoutes({
    routes: [abModel(DS), abModel(GLM), inferway], submit, maxConcurrent: 3, hedgeDelayMs: 0, limiter: null, budget: null,
  });
  assert.equal(submitted.filter((r) => r.startsWith('abliteratedai/')).length, 1, 'only one AbliteratedAI model was submitted');
  assert.ok(maxActiveAb <= 1, 'AbliteratedAI requests never overlapped');
  assert.equal(out.attempts.filter((a) => a.provider === 'abliteratedai').length, 1);

  // Two AbliteratedAI models alone must degrade to one submit, not a race.
  submitted.length = 0;
  activeAb = 0;
  maxActiveAb = 0;
  await raceRoutes({ routes: [abModel(DS), abModel(GLM)], submit, maxConcurrent: 3, hedgeDelayMs: 0, limiter: null, budget: null });
  assert.deepEqual(submitted, [`abliteratedai/${DS}`]);
  assert.equal(maxActiveAb, 1);
});

test('round40: trial 403 caps the shared bucket and a waiting call sends no request', { timeout: 20_000 }, async () => {
  await withSandbox(async ({ home }) => {
    let requests = 0;
    let active = 0;
    let maxActive = 0;
    const { base, close } = await withStubServer(({ res }) => {
      requests += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      setTimeout(() => {
        active -= 1;
        trialVerificationResponse(res);
      }, 60);
    });
    try {
      const env = { ...process.env, HOME: home, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' };
      const url = `${base}/v1/chat/completions`;
      const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }];
      const results = await Promise.allSettled([
        complete(abModel(DS, url), messages, env, [], {}),
        complete(abModel(GLM, url), messages, env, [], {}),
      ]);
      assert.equal(maxActive, 1, 'the two AbliteratedAI calls never overlapped');
      assert.equal(requests, 1, 'the waiting call did not spend another trial request');
      assert.ok(results.every((r) => r.status === 'rejected'), 'both calls rejected');
      const snap = await noSignupCapsSnapshot({ env });
      const ab = snap.find((r) => r.provider === 'abliteratedai');
      assert.equal(ab.requests, 1);
      assert.equal(ab.answers, 0);
      assert.equal(ab.capped, true);
    } finally {
      await close();
    }
  });
});

test('round40: trial 429 sets a cooldown and the next waiting call sends no request', { timeout: 20_000 }, async () => {
  await withSandbox(async ({ home }) => {
    let requests = 0;
    let active = 0;
    let maxActive = 0;
    const { base, close } = await withStubServer(({ res }) => {
      requests += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      setTimeout(() => {
        active -= 1;
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '60' });
        res.end(JSON.stringify({ error: { message: 'too many requests' } }));
      }, 40);
    });
    try {
      const env = { ...process.env, HOME: home, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' };
      const url = `${base}/v1/chat/completions`;
      const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }];
      const results = await Promise.allSettled([
        complete(abModel(DS, url), messages, env, [], {}),
        complete(abModel(GLM, url), messages, env, [], {}),
      ]);
      assert.equal(maxActive, 1);
      assert.equal(requests, 1, 'the waiting call respected the 429 cooldown');
      assert.ok(results.every((r) => r.status === 'rejected'));
      const snap = await noSignupCapsSnapshot({ env });
      const ab = snap.find((r) => r.provider === 'abliteratedai');
      assert.equal(ab.coolingDown, true);
      assert.equal(ab.capped, false);
    } finally {
      await close();
    }
  });
});

test('round40: a pinned uncensored model names the slow Horde fallback instead of swapping silently', { timeout: 20_000 }, async () => {
  await withSandbox(async () => {
    const pin = abModel(DS);
    const horde = {
      id: 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', provider: 'horde', auth: 'horde',
      label: 'RPBizkit Gemma 4 uncensored', source: 'direct', free: true,
    };
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'write t.js' }];
    const completeOne = async (m) => {
      if (m.provider === 'abliteratedai') {
        const err = new Error('AbliteratedAI public trial (no signup) 403: trial_verification_required');
        err.status = 403; err.retryable = false;
        throw err;
      }
      return { text: 'done', toolCalls: [], assistantMessage: { role: 'assistant', content: 'done' }, servedModel: m.id, servedModels: [m.id] };
    };
    const logs = [];
    const oldLog = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    try {
      const res = await runFailoverTurn(pin, [pin, horde], messages, null, completeOne, new Set(), {
        manualModel: true, pinSilentFallback: true, maxAttempts: 3,
      });
      assert.equal(res.responseRoute?.provider, 'horde');
    } finally { console.log = oldLog; }
    const line = logs.find((l) => /pinned route .*failed/.test(l));
    assert.ok(line, `expected a plain pinned-failure line, got: ${logs.join('\n')}`);
    assert.match(line, /Horde fallback/);
    assert.match(line, /horde\/koboldcpp\/RPBizkit/);
  });
});

test('round40: write t.js and run it verifies with node t.js, never an invented npm test', { timeout: 20_000 }, async () => {
  await withSandbox(async ({ root }) => {
    // Repo-like project with an npm test script: the simple script task still
    // must not run the project suite.
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node -e "process.exit(7)"' } }));
    const prompt = 'Write a short node script to a file named t.js that prints 5050. Then run it and tell me the output.';
    assert.equal(scriptRunCommandForPrompt(prompt), 'node t.js');
    assert.equal(chooseTaskCheckCommand({ prompt, root, configured: 'npm test', files: ['t.js'] }), 'node t.js');
    assert.match(buildDoneMeansLine({ request: prompt, files: ['t.js'], command: 'node t.js' }), /run it with `node t\.js`/);
    assert.doesNotMatch(buildDoneMeansLine({ request: prompt, files: ['t.js'], command: 'npm test' }), /test command: npm test/);
    assert.equal(localCheckStatus('node t.js', 'exit 0\n5050\n', { promptText: prompt }), 'passed');

    const metrics = {};
    const replies = [
      { text: '', toolCalls: [{ name: 'write_file', args: { path: 't.js', content: 'console.log(5050);\n' } }], assistantMessage: { role: 'assistant', content: '' } },
      { text: '', toolCalls: [{ name: 'bash', args: { command: 'node t.js' } }], assistantMessage: { role: 'assistant', content: '' } },
      { text: 'The output is 5050.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'The output is 5050.' } },
    ];
    const seen = [];
    let calls = 0;
    const thread = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
    const completeFn = async () => {
      seen.push(thread.map((m) => ({ role: m.role, content: String(m.content ?? '') })));
      calls += 1;
      return replies[Math.min(calls - 1, replies.length - 1)];
    };
    const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };
    await turn(model, thread, null, root, completeFn, {}, {
      metrics, qualityGates: true, autoContinue: false, maxSteps: 8,
      verify: { enabled: true, command: 'npm test' },
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    });
    const firstSystem = seen[0].find((m) => m.role === 'system')?.content || '';
    assert.match(firstSystem, /Done means: write t\.js; run it with `node t\.js`/);
    assert.doesNotMatch(firstSystem, /test command: npm test/);
    assert.ok(!(metrics.summaryChecks || []).some((c) => /npm test/.test(String(c.command))), 'npm test was not run');
    assert.equal(Number(metrics.inLoopTestRuns || 0), 0);
    assert.ok((metrics.summaryChecks || []).some((c) => c.command === 'node t.js' && c.status === 'passed'), 'node t.js run was recorded as passed');
  });
});

test('round40: no package.json means npm test is never chosen', async () => {
  await withSandbox(async ({ root }) => {
    assert.equal(npmTestUsable(root), false);
    const prompt = 'Write a short node script to t.js that prints 5050. Then run it.';
    assert.equal(chooseTaskCheckCommand({ prompt, root, configured: 'npm test', detected: 'npm test' }), 'node t.js');
    assert.equal(chooseTaskCheckCommand({ prompt: 'Build a module in src/a.mjs.', root, configured: '', detected: 'npm test' }), null);
  });
});

test('round40: a finished or abandoned plan does not leak into a different prompt', () => {
  const saved = 'Write a short node script that adds numbers and prints the sum to output.txt';
  const unrelated = 'Write a short python script that sorts names and prints the list to names.txt';
  const finished = { prompt: saved, plan: [{ text: 'write script', done: true }, { text: 'run it', done: true }, { text: 'report', done: true }, { text: 'finish', done: true }] };
  const abandoned = { prompt: saved, plan: [{ text: 'write script', done: true }, { text: 'run it', done: false }] };
  assert.equal(checkpointRelates(finished, unrelated), false, 'finished 4/4 plan does not resume an unrelated ask');
  assert.equal(checkpointRelates(abandoned, unrelated), false, 'abandoned plan does not resume an unrelated ask');
  assert.equal(checkpointRelates(finished, saved), true, 'the same prompt still resumes');
  assert.equal(checkpointRelates(finished, 'continue'), true, 'a bare continue still resumes');
  assert.equal(checkpointRelates({ prompt: 'sorting numbers with merge sort', plan: [{ text: 'sort', done: false }] }, 'continue the sorting task'), true, 'a continuation lead naming the task still resumes');
});
