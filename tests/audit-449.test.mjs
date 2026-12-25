/**
 * Audit 449: autopilot answer loop, ranks 1+2.
 * Rank1: synonym paraphrase defeated novelty (novel 0.67, sim 0.20);
 * a 7-synonym rotation progressed 12 cycles toward the 40 ceiling,
 * never the 6 cap. Now synonyms fold to canonical stems, distinct
 * requires a new claim anchor (entity/number/quote/URL) or a novel
 * content-noun cluster, and progressed answer-only cycles have an
 * absolute ceiling of 8, stopping partial and naming the ceiling.
 * Rank2: stale groundingIssues vetoed a repaired pass (passed check +
 * leftover issues read groundingOk false), and grounding-off
 * answer-only TASK COMPLETE looped to the cap. Now a clean pass
 * deletes/replaces issues, the cheap claim check runs for autopilot
 * cycles even scripted, and grounding:'off' completes labelled
 * completed-grounding-unverified, never verified, with no loop.
 * Invented claims still block whenever the check runs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  AUTOPILOT_ANSWER_PROGRESS_CEILING,
  answerNovelty,
  autopilotEvidence,
  runAutopilotLoop,
} from '../lib/autopilot.mjs';

const RESEARCH = 'research Postgres versus SQLite and explain when each one wins';
const BASE = 'Postgres improves database performance because indexes accelerate queries, replication increases availability, and transactions preserve consistency during failures across large production systems.';
const PARAPHRASE = 'Postgres enhances datastore speed since indices hasten searches, copying boosts uptime, and transactions maintain consistency amid outages throughout big production systems.';
const ANSWERS = [
  'Postgres MVCC lets readers avoid blocking writers, snapshots isolate transactions, vacuum reclaims dead tuples, and indexes accelerate selective predicates over large tables.',
  'SQLite embeds inside the process, a single writer lock serializes updates, the WAL journal improves concurrent reads, and deployment needs zero server administration.',
  'Streaming replication ships WAL records to replicas, logical decoding publishes row changes, and failover promotion risks split brain without fencing tokens.',
  'Choose Postgres for multi-writer services needing replication and rich indexing; choose SQLite for embedded single-device storage with simple operations.\nTASK COMPLETE',
];

function evidence(answer, extra = {}) {
  return autopilotEvidence({
    objective: RESEARCH,
    root: null,
    objectiveBaseline: new Map(),
    progressBaseline: new Map(),
    summaryFiles: [],
    summaryChecks: [],
    answer,
    ...extra,
  });
}

test('449 synonym paraphrase is not distinct and does not progress', () => {
  const novelty = answerNovelty(PARAPHRASE, [BASE]);
  assert.equal(novelty.distinct, false, `synonym swap folded: novel=${novelty.novelRatio} sim=${novelty.similarity}`);
  assert.ok(novelty.novelRatio < 0.35);
  assert.deepEqual(novelty.newAnchors, []);
  assert.equal(evidence(PARAPHRASE, { priorAnswers: [BASE], grounding: 'passed' }).progressed, false);
});

test('449 synonym rotation stalls at the cap, never toward 40', async () => {
  const variants = [
    BASE,
    PARAPHRASE,
    'Postgres boosts datastore throughput as indices quicken lookups, mirroring raises dependability, and transactions keep consistency amid breakdowns throughout huge production systems.',
    'Postgres elevates database efficiency since indexing hastens retrieval, duplication amplifies uptime, and transactions sustain consistency during crashes across vast production systems.',
  ];
  let cycles = 0;
  const prior = [];
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      const answer = variants[cycles % variants.length];
      cycles += 1;
      const verdict = evidence(answer, { priorAnswers: prior, grounding: 'passed' });
      prior.push(answer);
      return { answer, progressed: verdict.progressed, verified: verdict.verified, groundingOk: verdict.groundingOk };
    },
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, 'stalled');
  assert.ok(cycles <= 1 + result.noProgressCap, `stalled at ${cycles}, cap ${result.noProgressCap}`);
});

test('449 rotation past the dictionary stops partial at the progressed-cycle ceiling', async () => {
  let cycles = 0;
  const prior = [];
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      cycles += 1;
      // Each cycle brings a new entity and novel nouns, so it reads
      // distinct; only the absolute ceiling can stop it.
      const answer = `Engine${cycles} handles workload${cycles} shards${cycles} queues${cycles} caches${cycles} pipelines${cycles} with dedicated coordinators${cycles} and regional replicas${cycles} for tenant isolation.`;
      const verdict = evidence(answer, { priorAnswers: prior, grounding: 'passed' });
      prior.push(answer);
      return { answer, progressed: verdict.progressed, verified: verdict.verified, groundingOk: verdict.groundingOk };
    },
  });
  assert.equal(result.complete, false);
  assert.equal(result.partial, true);
  assert.equal(result.reason, 'answer-progress-ceiling');
  assert.equal(result.answerProgressCeiling, AUTOPILOT_ANSWER_PROGRESS_CEILING);
  assert.equal(cycles, AUTOPILOT_ANSWER_PROGRESS_CEILING);
  assert.equal(result.progressedCycles, AUTOPILOT_ANSWER_PROGRESS_CEILING);
});

test('449 new entity or number anchor is distinct', () => {
  const entity = 'CockroachDB improves database performance because indexes accelerate queries, replication increases availability, and geo-partitioning preserves regional compliance boundaries during failures.';
  const byEntity = answerNovelty(entity, [BASE]);
  assert.equal(byEntity.distinct, true, JSON.stringify(byEntity));
  assert.ok(byEntity.newAnchors.some((anchor) => anchor.includes('cockroachdb')));
  const numbered = 'Postgres improves database performance because indexes accelerate queries, replication increases availability, and measured p95 latency fell to 42 milliseconds across production systems.';
  const byNumber = answerNovelty(numbered, [BASE]);
  assert.equal(byNumber.distinct, true, JSON.stringify(byNumber));
  assert.ok(byNumber.newAnchors.includes('num:42'));
});

test('449 distinct substantive research answers still progress and complete grounded', async () => {
  const prior = [];
  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      const answer = ANSWERS[cycles];
      cycles += 1;
      const verdict = evidence(answer, { priorAnswers: prior, grounding: 'passed' });
      prior.push(answer);
      return {
        answer,
        progressed: verdict.progressed,
        verified: verdict.verified,
        groundingOk: verdict.groundingOk,
        verdict: verdict.verdict,
      };
    },
  });
  assert.equal(result.complete, true);
  assert.equal(result.reason, 'complete');
  assert.equal(result.verdict, 'verified');
  assert.equal(cycles, 4);
  assert.ok(result.cycles.every((cycle) => cycle.progressed));
});

test('449 stale groundingIssues do not veto a repaired pass', () => {
  const answer = `${ANSWERS[3]}`;
  const verdict = evidence(answer, {
    grounding: 'passed',
    groundingIssues: ['stale issue from the earlier repair round'],
    summaryChecks: [{ command: 'grounding check against tool evidence', status: 'passed' }],
  });
  assert.equal(verdict.groundingOk, true);
  assert.equal(verdict.verified, true);
  assert.equal(verdict.verdict, 'verified');
  // Bin clears the stale state at the source on a clean pass and
  // replaces issues wholesale on a failing round.
  const bin = fs.readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.match(bin, /delete metrics\.groundingIssues;\s*\n\s*metrics\.grounding = 'passed';/);
  assert.match(bin, /metrics\.groundingIssues = groundingIssues\.map\(\(i\) => i\.detail\);\s*\n\s*metrics\.grounding = 'failed';/);
  assert.match(bin, /\(agent\.qualityGates \|\| agent\.autopilot\)/);
});

test('449 grounding-off TASK COMPLETE completes labelled, not verified, no loop', async () => {
  const verdict = evidence(ANSWERS[3], { grounding: 'off' });
  assert.equal(verdict.verified, false);
  assert.equal(verdict.partial, true);
  assert.equal(verdict.groundingOk, null);
  assert.equal(verdict.groundingState, 'off');
  assert.equal(verdict.verdict, 'completed-grounding-unverified');

  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      cycles += 1;
      const v = evidence(ANSWERS[3], { grounding: 'off' });
      return {
        answer: ANSWERS[3],
        progressed: v.progressed,
        verified: v.verified,
        groundingOk: v.groundingOk,
        groundingState: v.groundingState,
        verdict: v.verdict,
      };
    },
  });
  assert.equal(cycles, 1, 'no loop to the cap');
  assert.equal(result.complete, false, 'not verified-complete');
  assert.equal(result.partial, true);
  assert.equal(result.reason, 'completed-grounding-unverified');
  assert.equal(result.verdict, 'completed-grounding-unverified');
});

test('449 invented claims still block when the check runs', async () => {
  const invented = 'Postgres handles exactly 987654321 transactions per second on any laptop with zero tuning and no indexes at all.\nTASK COMPLETE';
  for (const extra of [
    { grounding: 'failed', groundingIssues: ['987654321 has no tool evidence'] },
    { grounding: 'off', groundingIssues: ['987654321 has no tool evidence'] },
    { groundingIssues: ['987654321 has no tool evidence'] },
  ]) {
    const verdict = evidence(invented, extra);
    assert.equal(verdict.verified, false);
    assert.equal(verdict.groundingOk, false);
    assert.notEqual(verdict.verdict, 'completed-grounding-unverified');
  }
  let cycles = 0;
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      cycles += 1;
      const v = evidence(invented, { grounding: 'failed' });
      return { answer: invented, progressed: v.progressed, verified: v.verified, groundingOk: v.groundingOk, verdict: v.verdict };
    },
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, 'stalled');
  assert.equal(cycles, result.noProgressCap);
});
