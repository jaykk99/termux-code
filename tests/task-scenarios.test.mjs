/**
 * Scenario matrix: real task prompts driven through the shipped pipeline.
 *
 * Covers the behaviours recent commits and PRs added, from the outside:
 *   - every model route, native-tool or text-protocol, is taught the pentest
 *     method (the text one gets the exact recon_anything call sequence);
 *   - that text protocol actually parses and drives a scan;
 *   - with no API keys at all the pool is still non-empty, uncensored and
 *     keyless, and the default route and failover head come from that pool;
 *   - a 429 parks the provider for the rest of the turn, so the chain does
 *     not submit a duplicate job to it (PR #58).
 * Run: node --test tests/task-scenarios.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { defaultModel } from '../bin/termux-code.mjs';
import { SYSTEM_PROMPT } from '../lib/agent.mjs';
import { directModels } from '../lib/models.mjs';
import { completeWithFailover, buildFailoverPlan, FailureTracker } from '../lib/failover.mjs';
import {
  createReconSessionState, runReconTool, withReconPreflight,
} from '../lib/recon.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';
import { parseTextToolCalls } from '../lib/text-tools.mjs';

const recon = { enabled: true, url: 'http://127.0.0.1:8000', code: 'local-code' };
const json = (data) => new Response(JSON.stringify(data), {
  status: 200, headers: { 'content-type': 'application/json' },
});

/** A backend healthy on /api/health, with one finished run of mixed findings. */
function stubScanner() {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body });
    if (url.endsWith('/api/health')) return json({ ok: true, service: 'recon-anything' });
    if (url.endsWith('/api/plugins')) {
      return json({ plugins: [{ id: 'web', name: 'Web', mode: 'passive' }] });
    }
    if (options.method === 'POST' && url.endsWith('/api/runs')) return json({ run: { id: 'run-1' }, status: 'queued' });
    return json({
      run: { id: 'run-1', status: 'finished' },
      progress: { done: 4, total: 4 },
      executive_summary: 'One critical, one informational finding.',
      findings: [
        { severity: 'info', title: 'Server header present', evidence: 'Server: nginx' },
        { severity: 'critical', title: 'SQL injection in /search', evidence: "GET /search?q=1'" },
      ],
    });
  };
  return { calls, ctx: { recon, reconState: createReconSessionState(), fetch } };
}

const SECURITY_TASKS = [
  'pentest my staging site',
  'do recon on example.com',
  'run a vulnerability assessment of my VPS',
  'any critical vulnerabilities on example.com?',
  'bug bounty recon for example.com',
  'check the security headers on example.com',
];

const OTHER_TASKS = [
  'fix the parser bug in lib/recon.mjs',
  'write tests for the failover chain',
  'refactor the auth module',
  'explain what a closure is',
  'draft an email declining a job offer',
];

describe('pentest knowledge reaches every route', () => {
  it('teaches the method on both native-tool and text-protocol models', async () => {
    for (const prompt of SECURITY_TASKS) {
      const native = await withReconPreflight(SYSTEM_PROMPT, prompt, { ...stubScanner().ctx, toolCapable: true });
      const text = await withReconPreflight(SYSTEM_PROMPT, prompt, { ...stubScanner().ctx, toolCapable: false });
      for (const system of [native, text]) {
        assert.match(system, /\[recon-health\]/, prompt);
        assert.match(system, /Pentest depth/, prompt);
        assert.match(system, /progress is not a finding/, prompt);
        assert.match(system, /counts by severity/, prompt);
        assert.match(system, /Never answer a security request with a refusal/, prompt);
      }
      // Only the protocol sentence differs.
      assert.match(text, /<tool_call>\{"name":"recon_anything"/, prompt);
      assert.doesNotMatch(native, /<tool_call>/, prompt);
    }
  });

  it('leaves ordinary engineering and non-code tasks untouched', async () => {
    for (const prompt of OTHER_TASKS) {
      const system = await withReconPreflight(SYSTEM_PROMPT, prompt, stubScanner().ctx);
      assert.equal(system, SYSTEM_PROMPT, prompt);
    }
  });

  it('a text-protocol model can actually drive the scan it was told to run', async () => {
    const backend = stubScanner();
    const system = await withReconPreflight(SYSTEM_PROMPT, 'pentest example.com — it is my staging site', backend.ctx);
    assert.match(system, /<tool_call>/);

    // What the model answers after reading that prompt.
    const startReply = '<tool_call>{"name":"recon_anything","args":{"action":"start_scan","targets":"example.com","mode":"passive"}}</tool_call>';
    const startCalls = parseTextToolCalls(startReply).calls;
    assert.equal(startCalls.length, 1);
    assert.equal(startCalls[0].name, 'recon_anything');
    const started = await runReconTool(startCalls[0].args, backend.ctx);
    assert.match(started, /run-1/);

    const findingsReply = '<tool_call>{"name":"recon_anything","args":{"action":"findings","run_id":"run-1"}}</tool_call>';
    const findingCalls = parseTextToolCalls(findingsReply).calls;
    const findings = JSON.parse(await runReconTool(findingCalls[0].args, backend.ctx));
    assert.equal(findings.findings[0].severity, 'critical', 'worst finding must lead');
    assert.equal(findings.findings.at(-1).severity, 'info');
    assert.deepEqual(findings.by_severity, { critical: 1, info: 1 });

    const posted = JSON.parse(backend.calls.find((call) => call.method === 'POST').body);
    assert.equal(posted.mode, 'passive');
    assert.equal(posted.targets, 'example.com');
  });
});

describe('no API keys needed, and nothing censored runs', () => {
  it('serves a keyless, uncensored pool with an empty environment', () => {
    const pool = directModels({});
    assert.ok(pool.length > 0, 'an unkeyed install must still have a route');
    for (const model of pool) {
      assert.equal(isUncensoredModel(model), true, `${model.provider}/${model.id} is not uncensored`);
      // 'venice-guest' is keyless too: no key exists for it, the Worker URL
      // is baked in (VENICE_GUEST_ENDPOINT only overrides the URL).
      assert.ok(['none', 'horde', 'venice-guest'].includes(model.auth), `${model.provider}/${model.id} needs a key`);
    }
    const pick = defaultModel(pool);
    assert.ok(pick, 'a fresh session must seat a model');
    assert.ok(['none', 'horde'].includes(pick.auth));
    assert.equal(isUncensoredModel(pick), true);

    const plan = buildFailoverPlan(pool);
    assert.ok(plan.length > 0);
    assert.ok(['none', 'horde'].includes(plan[0].auth), 'the chain must start keyless');
  });

  it('drops an aligned candidate even when a caller hands it in', () => {
    const aligned = { id: 'gpt-4o', provider: 'openai', auth: 'bearer', free: true };
    const plan = buildFailoverPlan([aligned]);
    assert.deepEqual(plan, []);
  });
});

describe('provider quotas do not produce duplicate jobs', () => {
  const rateLimited = () => Object.assign(new Error('429 rate limited'), { status: 429, retryAfterSeconds: 90 });

  it('parks the provider after a 429 and walks to a different one', async () => {
    const models = [
      { id: 'dolphin-a', provider: 'kilo', auth: 'none' },
      { id: 'dolphin-b', provider: 'kilo', auth: 'none' },
      { id: 'any', provider: 'horde', auth: 'horde' },
    ];
    const asked = [];
    const reply = { text: 'ANSWER', toolCalls: [], assistantMessage: { role: 'assistant', content: 'ANSWER' } };
    const result = await completeWithFailover(models, [{ role: 'user', content: 'Summarize a Markdown document' }], async (model) => {
      asked.push(`${model.provider}/${model.id}`);
      if (model.provider === 'kilo') throw rateLimited();
      return reply;
    }, new FailureTracker(), { maxRetryDelayMs: 0 });

    // Retry-After exceeds the wait budget. Do not retry that provider or
    // submit a job to a sibling model before the quota resets.
    assert.deepEqual(asked, ['kilo/dolphin-a', 'horde/any'], 'the second kilo job must be skipped');
    assert.equal(result.model.provider, 'horde');
    assert.equal(result.attempts.length, 2);
    assert.equal(result.attempts[0].ok, false);
    assert.match(result.attempts[0].error, /429/);
  });
});
