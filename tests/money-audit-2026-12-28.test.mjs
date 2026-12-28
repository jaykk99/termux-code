/**
 * Money readiness audit 2026-12-28: regression tests for the ordered fixes.
 * No real funds move; every network call is a local stub.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCcScript, parseCcIntent } from '../lib/cc-script.mjs';
import { runBusinessMoneyLane } from '../lib/business-money-lane.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { turn } from '../bin/termux-code.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-money-audit-'));
const priceFetch = async () => ({
  ok: true,
  json: async () => ({ bitcoin: { cad: 100000, last_updated_at: Math.floor(Date.now() / 1000) } }),
});

test('audit 1: blocked CC real plan returns ok false and stays partial, not verified', async () => {
  const dir = tmp();
  try {
    const prompt = 'Buy 100 CAD of bitcoin with my card for real';
    const out = await runCcScript(parseCcIntent(prompt), {
      stateDir: dir, userPrompt: prompt, fetchImpl: priceFetch,
    });
    assert.equal(out.ok, false, 'blocked plan must not report ok true');
    assert.ok(out.plan.blockers.includes('your own wallet address for this coin/network'));
    assert.match(out.text, /blocked only on: your own wallet address/);
    const metrics = {
      stopReason: out.ok ? 'verified_answer' : 'partial_answer',
      verification: out.ok ? 'passed' : 'failed',
      deterministicLane: out.ok ? 'cc-script' : undefined,
      summaryChecks: out.ok ? [{ command: 'cc script deterministic quote/landing verify', status: 'passed' }] : [],
    };
    assert.notEqual(completionState(metrics).state, 'verified');
    const bin = fs.readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
    assert.match(bin, /const ccVerified = out\.ok && !ccBlocked;/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('audit 1: no-evidence business-lane reply is unverified with no passed finish check', async () => {
  const root = tmp();
  const stateDir = tmp();
  try {
    const out = runBusinessMoneyLane(root, 'Show my revenue for last month', { stateDir });
    assert.ok(out);
    assert.deepEqual(out.files, []);
    assert.equal(out.verified, false);
    assert.equal(out.exactCents, false);
    assert.match(out.answer, /no evidence on file/);

    const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake' };
    const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
    const metrics = {};
    let modelCalls = 0;
    const answer = await turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Show my revenue for last month' }],
      null, root,
      async () => { modelCalls += 1; return plain('invented answer'); },
      {}, { metrics, qualityGates: true, verify: { enabled: true }, autoContinue: false },
    );
    assert.equal(modelCalls, 0, 'local business lane answers without a model');
    assert.match(String(answer), /Not done yet/);
    assert.equal(metrics.stopReason, 'unverified_answer');
    assert.equal(metrics.verification, 'unverified');
    assert.equal(metrics.summaryChecks?.[0]?.status, 'unverified');
    assert.notEqual(metrics.finishCheck?.ok, true);
    assert.notEqual(completionState(metrics).state, 'verified');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
