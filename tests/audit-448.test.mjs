/**
 * Audit 448 (audit-444 rank5): answer-only autopilot + verified_answer.
 * Distinct substantive research answers with no files/checks used to
 * read progressed:false and stall after 3 cycles; research/explain
 * objectives could never progress. stopReason verified_answer alone
 * read verified:true with zero evidence. Now answer-only objectives
 * progress on distinct non-paraphrase answers (cap 6), complete on
 * TASK COMPLETE + grounding pass, and verified_answer counts only
 * paired with a recorded passed check or deterministic lane evidence.
 * CC multiple-candidate blocker lists enriched candidates and a
 * unique tx-amount-vs-quote/remainder match resolves before blocking.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  answerNovelty,
  autopilotEvidence,
  classifyAutopilotObjective,
  runAutopilotLoop,
} from '../lib/autopilot.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { turnOutcome } from '../lib/turn-outcome.mjs';
import { buildDoneNotDone } from '../lib/not-done.mjs';
import { resolveVerifyCheckpoint, runCcScript, saveCheckpoint, listReceipts } from '../lib/cc-script.mjs';

const RESEARCH = 'research Postgres versus SQLite and explain when each one wins';
const ANSWERS = [
  'Postgres MVCC lets readers avoid blocking writers, snapshots isolate transactions, vacuum reclaims dead tuples, and indexes accelerate selective predicates over large tables.',
  'SQLite embeds inside the process, a single writer lock serializes updates, the WAL journal improves concurrent reads, and deployment needs zero server administration.',
  'Streaming replication ships WAL records to replicas, logical decoding publishes row changes, and failover promotion risks split brain without fencing tokens.',
  'Choose Postgres for multi-writer services needing replication and rich indexing; choose SQLite for embedded single-device storage with simple operations.\nTASK COMPLETE',
];

function evidence(objective, answer, extra = {}) {
  return autopilotEvidence({
    objective,
    root: null,
    objectiveBaseline: new Map(),
    progressBaseline: new Map(),
    summaryFiles: [],
    summaryChecks: [],
    answer,
    ...extra,
  });
}

test('448 classification: research/explain/compare/plan answer-only, file/check verbs not', () => {
  for (const objective of [
    RESEARCH,
    'explain how to fix the parser',
    'compare Postgres and SQLite for a local app, summarize when each wins',
    'plan a migration to Postgres',
    'summarize the test results',
    'write a summary of the tradeoffs',
    'what is the capital of Manitoba?',
  ]) {
    assert.equal(classifyAutopilotObjective(objective).answerOnly, true, objective);
  }
  for (const objective of [
    'fix src/fix.mjs',
    'fix the parser bug',
    'build a todo app',
    'write a report on Postgres',
    'research Postgres and implement it',
    'research Postgres and write report.md',
    'run the tests',
    'do the thing',
  ]) {
    assert.equal(classifyAutopilotObjective(objective).answerOnly, false, objective);
  }
});

test('448 research objective: distinct answers progress, grounded TASK COMPLETE completes', async () => {
  const prior = [];
  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      const answer = ANSWERS[cycles];
      cycles += 1;
      const verdict = evidence(RESEARCH, answer, {
        priorAnswers: prior,
        grounding: 'passed',
      });
      prior.push(answer);
      return {
        answer,
        progressed: verdict.progressed,
        verified: verdict.verified,
        answerOnly: verdict.answerOnly,
        groundingOk: verdict.groundingOk,
      };
    },
  });
  assert.equal(result.complete, true);
  assert.equal(result.reason, 'complete');
  assert.equal(cycles, 4, 'distinct answers kept progressing past the old 3-cycle stall');
  assert.equal(result.noProgressCap, 6);
  assert.ok(result.cycles.every((cycle) => cycle.progressed));
});

test('448 paraphrase, repeat, empty and short answers do not progress; cap is 6', async () => {
  const base = ANSWERS[0];
  const paraphrase = 'Indexes accelerate selective predicates over large tables, vacuum reclaims dead tuples, snapshots isolate transactions, and Postgres MVCC lets readers avoid blocking writers.';
  assert.equal(answerNovelty(paraphrase, [base]).distinct, false, 'paraphrase is not new material');
  assert.equal(answerNovelty(base, [base]).distinct, false, 'repeat is not new material');
  assert.equal(answerNovelty('', [base]).distinct, false);
  assert.equal(answerNovelty('still researching this', [base]).distinct, false, 'short answer');
  assert.equal(evidence(RESEARCH, paraphrase, { priorAnswers: [base] }).progressed, false);
  assert.equal(evidence(RESEARCH, '', { priorAnswers: [base] }).progressed, false);

  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      cycles += 1;
      return { answer: cycles === 1 ? base : paraphrase, progressed: false, groundingOk: true };
    },
  });
  assert.equal(result.reason, 'stalled');
  assert.equal(result.complete, false);
  assert.equal(cycles, 7, 'one progressing answer, then 6 no-progress cycles');
});

test('448 invented number / grounding failure blocks completion as partial', async () => {
  const invented = 'Postgres handles exactly 987654321 transactions per second on any laptop with zero tuning and no indexes at all.\nTASK COMPLETE';
  const verdict = evidence(RESEARCH, invented, {
    groundingIssues: ['987654321 has no tool evidence'],
  });
  assert.equal(verdict.verified, false);
  assert.equal(verdict.partial, true);
  assert.equal(verdict.progressed, false, 'grounding-failed answer is not progress');
  assert.equal(verdict.groundingOk, false);

  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      cycles += 1;
      const v = evidence(RESEARCH, invented, { grounding: 'failed' });
      return { answer: invented, progressed: v.progressed, verified: v.verified, groundingOk: v.groundingOk };
    },
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, 'stalled');
  assert.equal(cycles, 6);
});

test('448 file objective: distinct answers alone still stall at 3, marker alone never completes', async () => {
  const objective = 'fix src/fix.mjs so x is 2';
  for (const answer of ANSWERS) {
    assert.equal(evidence(objective, answer, { grounding: 'passed' }).progressed, false);
    assert.equal(evidence(objective, answer, { grounding: 'passed' }).verified, false);
  }
  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective,
    runCycle: async () => {
      const answer = ANSWERS[cycles % ANSWERS.length];
      cycles += 1;
      return { answer, progressed: false, verified: false, groundingOk: true };
    },
  });
  assert.equal(result.reason, 'stalled');
  assert.equal(result.complete, false);
  assert.equal(cycles, 3, 'file objectives keep the 3-cycle cap');
});

test('448 verified_answer alone is partial everywhere; paired check or lane verifies', () => {
  const alone = evidence('fix the parser bug', 'done', {
    stopReason: 'verified_answer',
    verification: 'passed',
  });
  assert.equal(alone.verified, false);
  assert.equal(alone.partial, true);

  const groundingOnly = evidence('fix the parser bug', 'done', {
    stopReason: 'verified_answer',
    verification: 'passed',
    summaryChecks: [{ command: 'grounding check against tool evidence', status: 'passed' }],
  });
  assert.equal(groundingOnly.verified, false, 'grounding check alone does not pair');

  const withCheck = evidence('fix the parser bug', 'done', {
    stopReason: 'verified_answer',
    verification: 'passed',
    summaryChecks: [{ command: 'npm test', status: 'passed' }],
  });
  assert.equal(withCheck.verified, true);
  assert.match(withCheck.verifiedBy, /recorded passed check/);

  // audit501: lane + verification string alone self-attested;
  // lane + recorded check verifies.
  const laneAlone = evidence('fix the parser bug', 'done', {
    stopReason: 'verified_answer',
    verification: 'passed',
    deterministicLane: 'cc-script',
  });
  assert.equal(laneAlone.verified, false);
  const withLane = evidence('fix the parser bug', 'done', {
    stopReason: 'verified_answer',
    verification: 'passed',
    deterministicLane: 'cc-script',
    summaryChecks: [{ command: 'npm test', status: 'passed' }],
  });
  assert.equal(withLane.verified, true);

  const metrics = {
    stopReason: 'verified_answer', verification: 'passed', toolResults: 2,
    summaryFiles: [{ path: 'a.mjs' }], deliverables: ['a.mjs', 'b.mjs'],
  };
  assert.equal(completionState(metrics).state, 'partial');
  assert.equal(turnOutcome(metrics).status, 'unverified');
  assert.ok(buildDoneNotDone(metrics).notDone.some((item) => /b\.mjs/.test(item.item)),
    'missing deliverable is not hidden by verified_answer alone');
  const paired = { ...metrics, deterministicLane: 'big-task',
    summaryChecks: [{ command: 'npm test', status: 'passed' }] };
  assert.equal(turnOutcome(paired).status, 'verified');
  const pairedCheck = {
    ...metrics,
    deliverables: ['a.mjs'],
    summaryChecks: [{ command: 'npm test', status: 'passed' }],
  };
  assert.equal(completionState(pairedCheck).state, 'verified');
});

const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-audit448-'));
const planFor = ({ payCad, provider, receiveCoin }) => ({
  mode: 'real', coin: 'BTC', payCad, address: BTC_ADDR, network: 'bitcoin',
  route: { provider, receiveCoin },
});

async function twoCandidates(dir, { aQuoted = 0.001, bQuoted = 0.003, bLegs = [] } = {}) {
  await saveCheckpoint({
    taskId: 'audit448a',
    plan: planFor({ payCad: 100, provider: 'Coinbase', receiveCoin: aQuoted }),
    savedAt: new Date(Date.now() - 3600_000).toISOString(),
    partialLegs: [], submittedTxs: [], submittedSteps: [],
  }, { dir, taskId: 'audit448a' });
  await saveCheckpoint({
    taskId: 'audit448b',
    plan: planFor({ payCad: 300, provider: 'MoonPay', receiveCoin: bQuoted }),
    savedAt: new Date(Date.now() - 1800_000).toISOString(),
    partialLegs: bLegs, submittedTxs: [], submittedSteps: [],
  }, { dir, taskId: 'audit448b' });
}

test('448 CC multiple candidates: enriched blocker, unique tx amount resolves, ambiguous blocks', async () => {
  const dir = tmp();
  try {
    await twoCandidates(dir, {
      bLegs: [{ txHash: 'd'.repeat(64), actualAmount: 0.001, at: new Date().toISOString() }],
    });
    const blocked = await resolveVerifyCheckpoint({ dir, verifyTx: 'e'.repeat(64) });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.ambiguous, true);
    assert.equal(blocked.candidates.length, 2);
    assert.match(blocked.error, /via Coinbase, quoted 0\.001 BTC, remainder 0\.001 BTC, saved /);
    assert.match(blocked.error, /via MoonPay, quoted 0\.003 BTC, remainder 0\.002 BTC, saved /);
    assert.equal(blocked.candidateDetails[1].provider, 'MoonPay');
    assert.equal(blocked.candidateDetails[1].remainderAmount, 0.002);
    assert.ok(blocked.candidateDetails[0].savedAt);

    // Tx amount inside exactly one candidate band resolves it.
    const byQuote = await resolveVerifyCheckpoint({ dir, verifyTx: 'e'.repeat(64), txAmount: 0.001 });
    assert.equal(byQuote.ok, true);
    assert.equal(byQuote.taskId, 'audit448a');
    assert.equal(byQuote.matchedBy, 'tx-amount');
    // Remainder band resolves the partially landed candidate.
    const byRemainder = await resolveVerifyCheckpoint({ dir, verifyTx: 'e'.repeat(64), txAmount: 0.002 });
    assert.equal(byRemainder.ok, true);
    assert.equal(byRemainder.taskId, 'audit448b');
    // Amount matching neither band stays blocked, no guess.
    const neither = await resolveVerifyCheckpoint({ dir, verifyTx: 'e'.repeat(64), txAmount: 0.0015 });
    assert.equal(neither.ok, false);
    assert.equal(neither.ambiguous, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const dir2 = tmp();
  try {
    // Overlapping quote bands: one tx amount matches both, still blocked.
    await twoCandidates(dir2, { aQuoted: 0.001, bQuoted: 0.0011 });
    const both = await resolveVerifyCheckpoint({ dir: dir2, verifyTx: 'f'.repeat(64), txAmount: 0.00105 });
    assert.equal(both.ok, false);
    assert.equal(both.ambiguous, true);
    assert.equal(both.candidates.length, 2);
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('448 CC verify-only run: tx amount probe disambiguates and receipts the unique candidate', async () => {
  const dir = tmp();
  try {
    await twoCandidates(dir);
    const txHash = 'a'.repeat(64);
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes('mempool.space')) {
        if (u.includes('/tx/')) {
          return { ok: true, json: async () => ({
            status: { confirmed: true, block_height: 900000, block_time: Math.floor(Date.now() / 1000) },
            vout: [{ scriptpubkey_address: BTC_ADDR, value: 100000 }], // 0.001 BTC = candidate A quote
          }) };
        }
        return { ok: true, json: async () => ({ chain_stats: { funded_txo_sum: 500000, spent_txo_sum: 0 } }) };
      }
      const ts = Math.floor(Date.now() / 1000);
      return { ok: true, json: async () => ({
        bitcoin: { cad: 66000, last_updated_at: ts },
        ethereum: { cad: 2200, last_updated_at: ts },
        solana: { cad: 85, last_updated_at: ts },
      }) };
    };
    const out = await runCcScript({}, {
      stateDir: dir, fetchImpl, verifyTx: txHash, userPrompt: 'real run not simulation',
    });
    assert.equal(out.ok, true, out.error || out.text);
    assert.equal(out.taskId, 'audit448a');
    assert.equal(out.landing.complete, true);
    assert.equal((await listReceipts({ dir, limit: Infinity })).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
