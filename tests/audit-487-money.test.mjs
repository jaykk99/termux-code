/**
 * Audit 487 regression tests: money-task worker selection, independent payout
 * validation before payouts.json lands, and truthful finish failure states.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { RaceLimiter, RaceBudget } from '../lib/queue-race.mjs';
import { runTool } from '../lib/tools.mjs';
import { expectedPayoutsFromPrompt, checkPayoutsContent } from '../lib/payout-policy.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';
import { completionState } from '../lib/completion-state.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MONEY_PROMPT = await fs.readFile(path.join(ROOT, 'benchmarks/big-prompts/prompts/05-money-policy.txt'), 'utf8');
const EXPECTED_MONEY = JSON.parse(await fs.readFile(path.join(ROOT, 'benchmarks/big-prompts/expected.json'), 'utf8')).money;

const horde = (id, extra = {}) => ({
  id, provider: 'horde', auth: 'horde', free: true, source: 'direct',
  label: `${id} uncensored`, eta: 0, queued: 0, jobs: 0, workers: 4, params: 31,
  ...extra,
});
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const msgs = [{ role: 'user', content: 'do the thing' }];

describe('audit 487 worker selection', () => {
  it('a pinned Horde worker races a named Horde fallback instead of the random horde/any pool', async () => {
    const pinned = horde('GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3');
    const named = horde('named-heretic-31B');
    const anyHorde = horde('any');
    const submitted = [];
    const out = await completeWithFailover([pinned, anyHorde, named], msgs, async (model) => {
      submitted.push(model.id);
      if (model.id === 'any') return { ...reply('junk any answer'), servedModel: model.id };
      if (model.id === named.id) {
        await new Promise((r) => setTimeout(r, 200));
        return { ...reply('named fallback answer'), servedModel: model.id, hordeWorker: model.id };
      }
      await new Promise((r) => setTimeout(r, 20));
      return { ...reply('pinned good answer'), servedModel: model.id, hordeWorker: model.id };
    }, new FailureTracker(), {
      retryBaseMs: 0,
      pinFirst: pinned,
      pinStrict: true,
      queueRace: { hedgeDelayMs: 0, limiter: new RaceLimiter(), budget: new RaceBudget() },
    });
    assert.equal(out.reply.text, 'pinned good answer');
    assert.equal(out.model.id, pinned.id);
    assert.deepEqual(submitted, [pinned.id, named.id]);
    assert.equal(submitted.includes('any'), false, 'random horde/any must not race while a named worker exists');
  });

  it('a pinned Horde worker skips weak named fallbacks when racing', async () => {
    const pinned = horde('GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3');
    const weak = horde('koboldcpp/L3-8B-Stheno-v3.2', { params: 8 });
    const strong = horde('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', { params: 26 });
    const anyHorde = horde('any');
    const submitted = [];
    const out = await completeWithFailover([pinned, anyHorde, strong, weak], msgs, async (model) => {
      submitted.push(model.id);
      if (model.id === weak.id) return { ...reply('weak junk answer'), servedModel: model.id };
      if (model.id === strong.id) {
        await new Promise((r) => setTimeout(r, 200));
        return { ...reply('strong fallback answer'), servedModel: model.id, hordeWorker: model.id };
      }
      await new Promise((r) => setTimeout(r, 20));
      return { ...reply('pinned good answer'), servedModel: model.id, hordeWorker: model.id };
    }, new FailureTracker(), {
      retryBaseMs: 0,
      pinFirst: pinned,
      pinStrict: true,
      queueRace: { hedgeDelayMs: 0, limiter: new RaceLimiter(), budget: new RaceBudget() },
    });
    assert.equal(out.reply.text, 'pinned good answer');
    assert.equal(submitted.includes(weak.id), false, 'weak 8B fallback must not be selected');
    assert.equal(submitted.includes('any'), false, 'random horde/any must not race while a strong named worker exists');
  });

  it('an unpinned walk keeps horde/any behind named Horde workers', async () => {
    const first = horde('named-first-35B');
    const second = horde('named-second-31B');
    const anyHorde = horde('any');
    const submitted = [];
    const out = await completeWithFailover([first, second, anyHorde], msgs, async (model) => {
      submitted.push(model.id);
      return reply(`${model.id} answer`);
    }, new FailureTracker(), { retryBaseMs: 0 });
    assert.equal(out.model.id, first.id);
    assert.deepEqual(submitted, [first.id]);
  });

  it('an unpinned race hedges named Horde workers without racing horde/any', async () => {
    const named = horde('named-slow-35B');
    const anyHorde = horde('any');
    const submitted = [];
    const out = await completeWithFailover([named, anyHorde], msgs, async (model) => {
      submitted.push(model.id);
      if (model.id === 'any') return { ...reply('junk any answer'), servedModel: model.id };
      await new Promise((r) => setTimeout(r, 20));
      return { ...reply('named good answer'), servedModel: model.id, hordeWorker: model.id };
    }, new FailureTracker(), {
      retryBaseMs: 0,
      queueRace: { hedgeDelayMs: 0, limiter: new RaceLimiter(), budget: new RaceBudget() },
    });
    assert.equal(out.reply.text, 'named good answer');
    assert.deepEqual(submitted, [named.id]);
  });
});

describe('audit 487 independent payout validation', () => {
  it('BigInt exact calculation matches every expected money value', () => {
    const got = expectedPayoutsFromPrompt(MONEY_PROMPT);
    assert.ok(got);
    assert.equal(Object.keys(got.payouts).length, 90);
    assert.equal(got.total_payout, EXPECTED_MONEY.total_payout);
    for (const [id, value] of Object.entries(EXPECTED_MONEY.payouts)) {
      assert.equal(got.payouts[id], value, id);
    }
  });

  it('write_file rejects wrong payout math before anything lands; correct math writes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-audit487-'));
    try {
      const wrong = JSON.stringify({ payouts: { C001: '2.29' }, total_payout: '2.29' });
      const denied = await runTool('write_file', { path: 'payouts.json', content: wrong }, { root, userPrompt: MONEY_PROMPT });
      assert.match(denied, /^Error: payouts\.json rejected before write/);
      assert.match(denied, /C001: got "2\.29", want "30253\.20"/);
      await assert.rejects(fs.access(path.join(root, 'payouts.json')));
      const good = JSON.stringify(expectedPayoutsFromPrompt(MONEY_PROMPT));
      const written = await runTool('write_file', { path: 'payouts.json', content: good }, { root, userPrompt: MONEY_PROMPT });
      assert.match(written, /^Wrote /);
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'payouts.json'), 'utf8')), expectedPayoutsFromPrompt(MONEY_PROMPT));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('bash-created wrong payouts.json is rejected and removed; correct output is kept', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-audit487-'));
    try {
      const wrong = JSON.stringify({ payouts: { C001: '2.29' }, total_payout: '2.29' });
      const badRun = await runTool('bash', { command: `printf '%s' '${wrong}' > payouts.json` }, { root, userPrompt: MONEY_PROMPT });
      assert.match(badRun, /^Error: payouts\.json rejected and removed from disk after write/);
      await assert.rejects(fs.access(path.join(root, 'payouts.json')));
      const good = JSON.stringify(expectedPayoutsFromPrompt(MONEY_PROMPT));
      const goodRun = await runTool('bash', { command: `printf '%s' '${good}' > payouts.json` }, { root, userPrompt: MONEY_PROMPT });
      assert.match(goodRun, /^exit 0/);
      const check = checkPayoutsContent(MONEY_PROMPT, await fs.readFile(path.join(root, 'payouts.json'), 'utf8'));
      assert.equal(check.ok, true, JSON.stringify(check.issues));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('audit 487 finish failure is never a pass', () => {
  it('missing or wrong payouts.json fails the deterministic finish check', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-audit487-'));
    try {
      const missing = await checkFinishDeliverables(root, MONEY_PROMPT, { changed: [] });
      assert.equal(missing.ok, false);
      assert.ok(missing.issues.some((i) => i.code === 'missing-deliverable' && i.file === 'payouts.json'));
      await fs.writeFile(path.join(root, 'payouts.json'), JSON.stringify({ payouts: { C001: '2.29' }, total_payout: '2.29' }));
      const wrong = await checkFinishDeliverables(root, MONEY_PROMPT, { changed: ['payouts.json'] });
      assert.equal(wrong.ok, false);
      assert.ok(wrong.issues.some((i) => i.code === 'payouts-mismatch'));
      await fs.writeFile(path.join(root, 'payouts.json'), JSON.stringify(expectedPayoutsFromPrompt(MONEY_PROMPT)));
      const good = await checkFinishDeliverables(root, MONEY_PROMPT, { changed: ['payouts.json'] });
      assert.equal(good.ok, true, JSON.stringify(good.issues));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('a failed finish check cannot become verified from a stale passed check', () => {
    const state = completionState({
      stopReason: 'verified_answer',
      verification: 'passed',
      toolResults: 2,
      finishCheck: { ok: false, issues: ['payouts.json has 90 payout value(s) that differ from the exact policy'] },
      summaryFiles: [{ path: 'payouts.json', action: 'created', lines: 1 }],
      summaryChecks: [{ command: 'deterministic finish check', status: 'passed' }],
      deliverables: ['payouts.json'],
    });
    assert.equal(state.state, 'partial');
    assert.equal(state.verifiedBy, null);
    assert.ok(state.unmet.some((u) => /deterministic finish check failed/.test(u)), state.unmet.join('; '));
  });

  it('a passed finish gate verifies a bash-written deliverable absent from summaryFiles when it changed this run', () => {
    const state = completionState({
      stopReason: 'verified_answer',
      verification: 'passed',
      toolResults: 3,
      changedFiles: ['payouts.json'],
      finishCheck: { ok: true, deliverables: ['payouts.json'], checkedFiles: ['payouts.json'] },
      summaryFiles: [],
      summaryChecks: [{ command: 'deterministic finish check', status: 'passed' }],
      summaryPlan: [{ text: 'Write payouts.json', done: true }],
      deliverables: ['payouts.json'],
    });
    assert.equal(state.state, 'verified');
    assert.equal(state.unmet.length, 0);
  });
});
