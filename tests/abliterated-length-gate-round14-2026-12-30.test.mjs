/**
 * Round 14: AbliteratedAI's public trial returns 403
 * `trial_verification_required` for prompts above roughly 3,500 chars.
 * The app must send a compact system prompt, report the true prompt-size
 * gate with the measured size, not park the route for the day, and keep
 * `--model auto`'s full route list in non-JSON output.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover } from '../lib/failover.mjs';
import { TOOL_SCHEMA } from '../lib/tools.mjs';
import { SYSTEM_PROMPT } from '../lib/agent.mjs';
import { noSignupCapsSnapshot, markNoSignupCapped } from '../lib/no-signup-routes.mjs';
import {
  ABLITERATED_PROMPT_LIMIT_CHARS,
  abliteratedPromptTooLongMessage,
  compactAbliteratedSystem,
  prepareAbliteratedMessages,
  promptCharsOfMessages,
} from '../lib/abliterated-prompt.mjs';
import { autoUncensoredAllOutLines } from '../lib/auto-uncensored.mjs';
import { HORDE_GLM_STEAM_MODEL_ID } from '../lib/only-two-models.mjs';
import { collectServedIdentities, servedAliasExempt } from '../lib/models.mjs';

const BASE = 'https://gateway.test';
const DS = 'deepseek-v4.1-flash-abliterated';
const GLM = 'glm-5.3-flash-abliterated';
const CANONICAL_KEYS = [
  `abliteratedai/${DS}`,
  `abliteratedai/${GLM}`,
  `horde/${HORDE_GLM_STEAM_MODEL_ID}`,
];
const realFetch = globalThis.fetch;

async function withTempEnv(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-abliterated-gate-'));
  const caps = path.join(dir, 'caps.json');
  const env = {
    ...process.env,
    HOME: dir,
    TERMUX_CODE_NO_SIGNUP_CAPS_FILE: caps,
    NO_PROXY: '127.0.0.1',
    no_proxy: '127.0.0.1',
  };
  const saved = {
    caps: process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE,
    home: process.env.HOME,
  };
  process.env.HOME = dir;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = caps;
  try {
    return await fn({ dir, env, caps });
  } finally {
    if (saved.caps === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
    else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = saved.caps;
    if (saved.home === undefined) delete process.env.HOME;
    else process.env.HOME = saved.home;
    globalThis.fetch = realFetch;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function abliteratedModel(id, url) {
  return {
    id,
    label: `${id} Uncensored`,
    provider: 'abliteratedai',
    providerLabel: 'AbliteratedAI public trial (no signup)',
    source: 'direct',
    free: true,
    tools: false,
    auth: 'none',
    noSignup: true,
    url,
  };
}

async function withStubServer(handler) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* keep empty */ }
      handler({ req, res, body, raw });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => server.close(resolve));
  return { server, base, close };
}

function trialVerificationResponse(res) {
  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: {
      type: 'trial_verification_required',
      message: 'Verify in the Playground at https://abliteratedai.io/playground or use a personal API key.',
    },
  }));
}

test('compact AbliteratedAI prompt stays under 3,000 chars, names every offered tool, and never truncates the last message', () => {
  const compact = compactAbliteratedSystem({ tools: TOOL_SCHEMA });
  assert.ok(compact.length < 3000, `compact system was ${compact.length} chars`);
  assert.ok(compact.length < ABLITERATED_PROMPT_LIMIT_CHARS);
  for (const tool of TOOL_SCHEMA) {
    assert.ok(compact.includes(tool.name), `missing tool ${tool.name}`);
  }
  assert.doesNotMatch(compact, /\b(?:refuse|censor|uncensor|nsfw|safety)\b/i);

  const short = prepareAbliteratedMessages([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: 'Write a JavaScript function add(a, b).' },
  ], { tools: TOOL_SCHEMA });
  assert.ok(short.promptChars < ABLITERATED_PROMPT_LIMIT_CHARS, `short prompt was ${short.promptChars}`);
  assert.equal(short.system.length, compact.length);
  assert.equal(short.messages.at(-1).content, 'Write a JavaScript function add(a, b).');

  const old = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `old history turn ${i}: ${'x'.repeat(400)}`,
  }));
  const lastAsk = `Build the project with these exact requirements: ${'y'.repeat(2200)}`;
  const long = prepareAbliteratedMessages([
    { role: 'system', content: SYSTEM_PROMPT },
    ...old,
    { role: 'user', content: lastAsk },
  ], { tools: TOOL_SCHEMA });
  assert.equal(long.messages.at(-1).content, lastAsk, 'last message must be sent intact');
  assert.ok(promptCharsOfMessages([{ role: 'system', content: long.system }, ...long.messages]) <= 3400, 'old history is trimmed to the compact budget');
  assert.ok(long.promptChars < ABLITERATED_PROMPT_LIMIT_CHARS);
  assert.ok(long.messages.length < old.length + 1, 'old history should be trimmed');

  const hugeAsk = `Real coding ask: ${'z'.repeat(6000)}`;
  const huge = prepareAbliteratedMessages([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: hugeAsk },
  ], { tools: TOOL_SCHEMA });
  assert.equal(huge.messages.at(-1).content, hugeAsk, 'over-limit user message must not be cut');
  assert.match(abliteratedPromptTooLongMessage(huge.promptChars),
    /^AbliteratedAI trial refuses prompts longer than about 3,500 characters \(this one was [\d,]+\)\. Shrink the prompt or use another route\.$/);
});

test('stub 403 on a long body reports measured prompt-size gate, keeps bare model id, and never caps the route', async () => {
  await withTempEnv(async ({ env }) => {
    const seen = [];
    const { base, close } = await withStubServer(({ res, body }) => {
      const chars = body.messages.reduce((n, m) => n + String(m.content || '').length, 0);
      seen.push({ model: body.model, chars, system: body.messages[0]?.content || '', messages: body.messages });
      if (chars > 3500) {
        trialVerificationResponse(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        model: body.model,
      }));
    });
    try {
      const url = `${base}/v1/chat/completions`;
      for (const id of [DS, GLM]) {
        const model = abliteratedModel(id, url);
        const short = await complete(model, [{ role: 'user', content: 'reply with ok' }], env, [], { stream: false });
        assert.equal(short.text, 'ok');

        const longAsk = `Write a real Node.js program with validation and tests. ${'detail '.repeat(900)}`.trim();
        let caught = null;
        try {
          await complete(model, [{ role: 'user', content: longAsk }], env, [], { stream: false });
        } catch (err) {
          caught = err;
        }
        const before = seen.at(-1);
        assert.equal(before.model, id, 'model id must be bare (no abliteratedai/ prefix)');
        assert.ok(before.system.length < 3000, `system was ${before.system.length}`);
        assert.equal(before.messages.at(-1).content, longAsk, 'user ask must not be truncated');
        assert.ok(caught, 'long body must fail on the stub 403');
        assert.equal(caught.code, 'ABLITERATED_PROMPT_TOO_LONG');
        assert.equal(caught.promptLengthGate, true);
        assert.equal(caught.status, 403);
        assert.equal(caught.promptChars, before.chars);
        assert.equal(caught.message, abliteratedPromptTooLongMessage(before.chars));
        assert.doesNotMatch(caught.message, /00:00 UTC|capped|daily/i);

        const snap = (await noSignupCapsSnapshot({ env })).find((r) => r.provider === 'abliteratedai');
        assert.equal(snap.capped, false, 'long-prompt 403 must not mark the day cap');
        assert.equal(snap.coolingDown, false, 'long-prompt 403 must not start a cooldown');
        assert.equal(snap.reason, null);

        const again = await complete(model, [{ role: 'user', content: 'reply with ok again' }], env, [], { stream: false });
        assert.equal(again.text, 'ok', 'short prompts must still work after a long-prompt 403');
      }
    } finally {
      await close();
    }
  });
});

test('AbliteratedAI reply aliases and OpenAI completion ids are not treated as conflicting served models', async () => {
  const wire = collectServedIdentities({
    id: 'chatcmpl-___prefill_addr_10.10.15.13:8101___decode_addr_10.10.15.15:8200_abc',
    object: 'chat.completion',
    model: 'deepseek-v4.1-flash-uncensored',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }],
  }, { wire: true });
  assert.equal(wire.conflict, false);
  assert.deepEqual(wire.values, ['deepseek-v4.1-flash-uncensored']);
  assert.equal(servedAliasExempt({ provider: 'abliteratedai', id: DS }, 'deepseek-v4.1-flash-uncensored'), true);
  assert.equal(servedAliasExempt({ provider: 'abliteratedai', id: GLM }, 'glm-5.3-flash-uncensored'), true);
  assert.equal(servedAliasExempt({ provider: 'abliteratedai', id: DS }, 'other-model'), false);

  await withTempEnv(async ({ env }) => {
    const result = await completeWithFailover(
      [abliteratedModel(DS, 'https://api.abliteratedai.io/v1/chat/completions')],
      [{ role: 'user', content: 'say hi' }],
      async (model) => ({ text: `answered by ${model.id}`, servedModel: 'deepseek-v4.1-flash-uncensored' }),
      null,
      {
        pinStrict: true,
        pinFirst: { provider: 'abliteratedai', id: DS },
        noSignupEnv: env,
        maxAttempts: 4,
        transientRetries: 0,
        emptyRetry: 0,
        retryBaseMs: 1,
        maxRetryDelayMs: 1,
      },
    );
    assert.equal(result.reply?.text, `answered by ${DS}`);
    assert.equal(result.model?.provider, 'abliteratedai');
    assert.equal(result.model?.id, DS);
  });
});

test('prompt-size gate fails over without daily-cap wording and does not park the route', async () => {
  await withTempEnv(async ({ env }) => {
    const seen = [];
    let firstError = null;
    const { base, close } = await withStubServer(({ res, body }) => {
      const chars = body.messages.reduce((n, m) => n + String(m.content || '').length, 0);
      seen.push({ model: body.model, chars });
      if (chars > 3500) {
        trialVerificationResponse(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'short answer' } }] }));
    });
    try {
      const ds = abliteratedModel(DS, `${base}/v1/chat/completions`);
      const fallback = {
        id: 'zhipu/glm-5.3:free',
        label: 'GrexLabs GLM fallback',
        provider: 'grexlabs',
        providerLabel: 'GrexLabs',
        source: 'direct',
        free: true,
        tools: false,
        auth: 'none',
        noSignup: true,
        url: 'http://127.0.0.1:9/fallback',
      };
      const longAsk = `Build a complete command-line tool with tests. ${'requirement '.repeat(500)}`.trim();
      const result = await completeWithFailover(
        [ds, fallback],
        [{ role: 'user', content: longAsk }],
        async (model, msgs) => {
          if (model.provider === 'abliteratedai') {
            try {
              return await complete(model, msgs, env, [], { stream: false });
            } catch (err) {
              firstError = err;
              throw err;
            }
          }
          return { text: 'fallback answered the full ask' };
        },
        null,
        {
          noSignupEnv: env,
          maxAttempts: 6,
          transientRetries: 0,
          emptyRetry: 0,
          retryBaseMs: 1,
          maxRetryDelayMs: 1,
        },
      );
      assert.equal(result.reply?.text, 'fallback answered the full ask');
      assert.equal(result.model?.provider, 'grexlabs');
      assert.equal(firstError?.code, 'ABLITERATED_PROMPT_TOO_LONG');
      assert.equal(seen.length, 1, 'prompt gate must not retry the same route');
      const snap = (await noSignupCapsSnapshot({ env })).find((r) => r.provider === 'abliteratedai');
      assert.equal(snap.capped, false);
      assert.equal(snap.coolingDown, false);
    } finally {
      await close();
    }
  });
});

test('auto all-out block names all three routes and shows the prompt-size reason instead of a daily-cap wait', () => {
  const gateChars = 7409;
  const gateLine = abliteratedPromptTooLongMessage(gateChars);
  const lines = autoUncensoredAllOutLines({
    attempts: [
      { provider: 'abliteratedai', modelId: DS, error: new Error(gateLine), promptChars: gateChars, promptLengthGate: true },
    ],
    preFailures: [],
  }).join('\n');
  assert.match(lines, /All uncensored routes are out right now/);
  for (const key of CANONICAL_KEYS) assert.ok(lines.includes(key), `missing ${key}`);
  assert.ok(lines.includes(gateLine), lines);
  assert.match(lines, /Shrink the prompt/);
  assert.doesNotMatch(lines, /Wait for the daily caps/);

  const capped = autoUncensoredAllOutLines({
    preFailures: [
      { provider: 'abliteratedai', modelId: DS, key: `abliteratedai/${DS}`, reason: 'daily cap reached; resets 00:00 UTC' },
      { provider: 'abliteratedai', modelId: GLM, key: `abliteratedai/${GLM}`, reason: 'same AbliteratedAI daily cap reached; not tried' },
      { provider: 'horde', modelId: HORDE_GLM_STEAM_MODEL_ID, key: `horde/${HORDE_GLM_STEAM_MODEL_ID}`, reason: 'daily cap reached; resets 00:00 UTC' },
    ],
  }).join('\n');
  for (const key of CANONICAL_KEYS) assert.ok(capped.includes(key), `missing ${key}`);
  assert.match(capped, /Wait for the daily caps/);
});

test('CLI --model auto non-JSON clean-screen all-out prints every route and reason, not only the generic wait line', async () => {
  const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
  const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
  const gatewayModels = [
    { id: DS, label: 'DeepSeek V4.1 Flash Uncensored', provider: 'abliteratedai', providerLabel: 'AbliteratedAI', source: 'gateway', free: true, auth: 'none', tools: false },
    { id: GLM, label: 'GLM-5.3 Flash Uncensored', provider: 'abliteratedai', providerLabel: 'AbliteratedAI', source: 'gateway', free: true, auth: 'none', tools: false },
    { id: HORDE_GLM_STEAM_MODEL_ID, label: 'GLM Steam 320B Uncensored', provider: 'horde', providerLabel: 'AI Horde', source: 'gateway', free: true, auth: 'none', tools: false },
    { id: 'zhipu/glm-5.3:free', label: 'GrexLabs GLM normal', provider: 'grexlabs', providerLabel: 'GrexLabs', source: 'gateway', free: true, auth: 'none', tools: false },
  ];
  const server = http.createServer((req, res) => {
    if (req.url === '/api/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: gatewayModels }));
      return;
    }
    if (req.url === '/api/chat') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'UNEXPECTED', message: 'all-out must not call chat' } }));
      return;
    }
    res.writeHead(404).end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-abliterated-cli-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: url }), 'utf8');
  const capsFile = path.join(home, '.termux-code', 'probe-caps.json');
  const childEnv = {
    ...process.env,
    HOME: home,
    TERMUX_CODE_NO_UPDATE: '1',
    TERMUX_CODE_NO_SIGNUP_CAPS_FILE: capsFile,
  };
  try {
    await markNoSignupCapped('abliteratedai', { reason: 'daily cap reached; resets 00:00 UTC', env: childEnv });
    await markNoSignupCapped('horde-glm-steam', { reason: 'daily cap reached; resets 00:00 UTC', env: childEnv });
    const result = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, '-p', 'say hi', '--model', 'auto'], {
        cwd: project,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.code, 1, output);
    assert.match(output, /All uncensored routes are out right now/);
    assert.match(output, /did not use any normal route/);
    for (const key of CANONICAL_KEYS) assert.ok(output.includes(key), `missing ${key} in output:\n${output}`);
    assert.match(output, /daily cap reached; resets 00:00 UTC/);
    assert.match(output, /Wait for the daily caps/);
    assert.ok(!output.includes('UNEXPECTED'), 'all-out must not call chat when all routes are known capped');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
  }
});
