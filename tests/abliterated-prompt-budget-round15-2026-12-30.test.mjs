/**
 * Round 15: fit a real AbliteratedAI step under the trial prompt gate,
 * accept its -uncensored reply alias on a strict pin, and keep the pinned
 * route eligible on steps after one long-prompt 403.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { TOOL_SCHEMA } from '../lib/tools.mjs';
import { SYSTEM_PROMPT } from '../lib/agent.mjs';
import { researchHowNote } from '../lib/research-how.mjs';
import { noSignupCapsSnapshot } from '../lib/no-signup-routes.mjs';
import {
  ABLITERATED_PROMPT_LIMIT_CHARS,
  compactAbliteratedSystem,
  compactAbliteratedToolList,
  prepareAbliteratedMessages,
  promptCharsOfMessages,
} from '../lib/abliterated-prompt.mjs';

const DS = 'deepseek-v4.1-flash-abliterated';
const GLM = 'glm-5.3-flash-abliterated';
const FAILING_ASK = 'Write a short node script to a file named t.js that prints the sum of 1..100. Then run it and tell me the output.';
const TASK_ANCHOR = '<!-- termux-code:task-anchor:start -->\n[Task anchor — this is the task, every step]\nCurrent step (work ONLY this step): finish t.js.\nDeliverables: t.js (still open).\nNot done yet: t.js. Do not claim these done.\nDone means: every deliverable written and read back and its check passing — check evidence: not yet.\nEvidence';

async function withTempEnv(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-abliterated-r15-'));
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

test('normal AbliteratedAI step with the failing ask is under 3,300 chars and keeps the user message and every tool name', () => {
  const user = `${FAILING_ASK}\n\n${researchHowNote(FAILING_ASK)}`;
  const prepared = prepareAbliteratedMessages(
    [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: user }],
    { tools: TOOL_SCHEMA, context: TASK_ANCHOR },
  );
  assert.equal(prepared.messages.at(-1).content, user, 'the whole user message must stay intact');
  assert.ok(prepared.messages.at(-1).content.includes(FAILING_ASK), 'the user ask must not be shortened');
  assert.ok(prepared.promptChars <= 3300, `step prompt was ${prepared.promptChars} chars`);
  assert.ok(prepared.promptChars < ABLITERATED_PROMPT_LIMIT_CHARS);
  for (const tool of TOOL_SCHEMA) {
    assert.ok(prepared.system.includes(tool.name), `missing tool ${tool.name}`);
  }
  assert.doesNotMatch(prepared.system, /\b(?:refuse|censor|uncensor|nsfw|safety)\b/i);

  const system = prepared.system;
  const lines = system.split('\n');
  assert.ok(lines[0].startsWith('You are termux-code'));
  assert.ok(lines.some((l) => l.startsWith('Tools (text protocol):')));
  assert.ok(lines.includes(`Available tools: ${compactAbliteratedToolList(TOOL_SCHEMA)}`));
  assert.equal(lines.filter((l) => l.startsWith('Task context: ')).length, 1);
  assert.ok(compactAbliteratedSystem({ tools: TOOL_SCHEMA }).length < 1600,
    'base + tools system must leave room for step context and the user message');
  // 1800 -> 1820 for find_symbol and find_references in the compact tool list (round 19).
  assert.ok(compactAbliteratedSystem({ tools: TOOL_SCHEMA, context: 'x'.repeat(400) }).length <= 1820);
  assert.ok(promptCharsOfMessages([{ role: 'system', content: prepared.system }, ...prepared.messages]) === prepared.promptChars);
});

test('strict pin accepts the AbliteratedAI -uncensored reply alias through complete() and failover', async () => {
  await withTempEnv(async ({ env }) => {
    const seen = [];
    const { base, close } = await withStubServer(({ res, body }) => {
      seen.push(body.model);
      const served = /glm/i.test(String(body.model || '')) ? 'glm-5.3-flash-uncensored' : 'deepseek-v4.1-flash-uncensored';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-round15',
        object: 'chat.completion',
        model: served,
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      }));
    });
    try {
      const ds = abliteratedModel(DS, `${base}/v1/chat/completions`);
      const direct = await complete(ds, [{ role: 'user', content: 'say ok' }], env, [], {
        stream: false, pinStrict: true, manualModel: true,
      });
      assert.equal(direct.text, 'ok');
      assert.equal(direct.servedModel, 'deepseek-v4.1-flash-uncensored');

      const out = await completeWithFailover(
        [ds, abliteratedModel(GLM, `${base}/v1/chat/completions`)],
        [{ role: 'user', content: 'say ok again' }],
        (model, msgs) => complete(model, msgs, env, [], { stream: false, pinStrict: true, manualModel: true }),
        new FailureTracker(),
        {
          pinStrict: true,
          pinFirst: { provider: 'abliteratedai', id: DS },
          manualModel: true,
          noSignupEnv: env,
          maxAttempts: 4,
          transientRetries: 0,
          emptyRetry: 0,
          retryBaseMs: 1,
          maxRetryDelayMs: 1,
        },
      );
      assert.equal(out.model.provider, 'abliteratedai');
      assert.equal(out.model.id, DS);
      assert.equal(out.reply.text, 'ok');
      assert.deepEqual(seen, [DS, DS], 'only the pinned route should be called');
    } finally {
      await close();
    }
  });
});

test('after one long-prompt 403, three steps still hit the pinned route with no park, cap or bad mark', async () => {
  await withTempEnv(async ({ env }) => {
    let abRequests = 0;
    const { base, close } = await withStubServer(({ res, body }) => {
      abRequests += 1;
      const chars = (body.messages || []).reduce((n, m) => n + String(m.content || '').length, 0);
      if (chars > ABLITERATED_PROMPT_LIMIT_CHARS) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            type: 'trial_verification_required',
            message: 'Verify in the Playground at https://abliteratedai.io/playground or use a personal API key.',
          },
        }));
        return;
      }
      const served = /glm/i.test(String(body.model || '')) ? 'glm-5.3-flash-uncensored' : 'deepseek-v4.1-flash-uncensored';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: `chatcmpl-step-${abRequests}`,
        object: 'chat.completion',
        model: served,
        choices: [{ index: 0, message: { role: 'assistant', content: `step ok ${abRequests}` }, finish_reason: 'stop' }],
      }));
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
      const tracker = new FailureTracker();
      const routeCalls = [];
      const completeFn = async (model, msgs) => {
        routeCalls.push(`${model.provider}/${model.id}`);
        if (model.provider === 'abliteratedai') {
          return complete(model, msgs, env, [], { stream: false, pinStrict: true, manualModel: true });
        }
        return { text: 'fallback answered' };
      };
      const opts = {
        pinStrict: true,
        pinFirst: { provider: 'abliteratedai', id: DS },
        pinSilentFallback: true,
        manualModel: true,
        noSignupEnv: env,
        maxAttempts: 6,
        transientRetries: 0,
        emptyRetry: 0,
        retryBaseMs: 1,
        maxRetryDelayMs: 1,
      };
      const longAsk = `Write a complete command-line tool with tests. ${'requirement '.repeat(500)}`.trim();
      const first = await completeWithFailover(
        [ds, fallback],
        [{ role: 'user', content: longAsk }],
        completeFn,
        tracker,
        opts,
      );
      assert.equal(first.reply?.text, 'fallback answered');
      assert.equal(first.model?.provider, 'grexlabs');
      assert.equal(abRequests, 1, 'long prompt hits the pinned route once before failing over');
      assert.ok(routeCalls.some((k) => k === `abliteratedai/${DS}`));
      for (const [label, value] of [
        ['modelParked', tracker.modelParked('abliteratedai', DS)],
        ['modelFailedRecently', tracker.modelFailedRecently('abliteratedai', DS)],
        ['isBadModel', tracker.isBadModel('abliteratedai', DS)],
        ['isCoolingDown', tracker.isCoolingDown('abliteratedai')],
        ['isQuotaBlocked', tracker.isQuotaBlocked('abliteratedai')],
        ['isRunFailed', tracker.isRunFailed('abliteratedai', DS)],
        ['isSliceParked', tracker.isSliceParked?.('abliteratedai', DS)],
      ]) {
        assert.ok(!value, `${label} must stay clear after a long-prompt 403`);
      }
      const snap = (await noSignupCapsSnapshot({ env })).find((r) => r.provider === 'abliteratedai');
      assert.equal(snap.capped, false);
      assert.equal(snap.coolingDown, false);

      for (let step = 1; step <= 3; step += 1) {
        const before = abRequests;
        const out = await completeWithFailover(
          [ds, fallback],
          [{ role: 'user', content: `step ${step}: reply with a short ok` }],
          completeFn,
          tracker,
          opts,
        );
        assert.equal(out.model?.provider, 'abliteratedai', `step ${step} must stay on the pinned route`);
        assert.equal(out.model?.id, DS);
        assert.match(out.reply?.text || '', /^step ok /);
        assert.equal(abRequests, before + 1, `step ${step} must make one real pinned-route request`);
        assert.equal(routeCalls.filter((k) => k === 'grexlabs/zhipu/glm-5.3:free').length, 1,
          `step ${step} must not call the fallback again`);
      }
      assert.equal(abRequests, 4, 'one long request plus three step requests at the pinned route');
    } finally {
      await close();
    }
  });
});
