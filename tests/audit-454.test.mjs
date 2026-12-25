/**
 * Audit 454 (audit-451 rank5+next): stay-on-task / big / failed.
 * 1. Anchor farming vs ceiling: coined entity + new number every
 *    cycle read distinct and progressed with groundingOk null/off;
 *    legit 12-cycle grounded research stopped partial at ceiling 8.
 *    Now anchor-only novelty needs a grounding pass to progress,
 *    ungrounded/off distinct cycles stop partial labelled unverified
 *    at ceiling 4, and grounded distinct research gets ceiling 16
 *    (budget-scaled above that), so 12 grounded cycles complete.
 * 2. Big-task coverage: coversNamed >=70% answered Done with 3 of
 *    10 named files missing, and a Python/sqlite/GUI spec matched a
 *    JS template. Now 100% named coverage before Done (missing =
 *    partial listing the exact files, nothing written) and a
 *    language/spec mismatch is a partial exact blocker; the caller
 *    falls through to the model path either way.
 * 3. Candidate handle same-second: identical saves in one second
 *    collided. Handles now carry ms + a content hash, the owner
 *    selector resolves each, and the old format still resolves
 *    when it is unique (ambiguous old format blocks).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  runAutopilotLoop, autopilotEvidence, answerNovelty,
  AUTOPILOT_ANSWER_PROGRESS_CEILING, AUTOPILOT_UNVERIFIED_PROGRESS_CEILING,
} from '../lib/autopilot.mjs';
import {
  coversNamed, missingNamedFiles, bigTaskSpecMismatch, runBigTaskLane,
} from '../lib/big-task-lane.mjs';
import {
  saveCheckpoint, resolveVerifyCheckpoint, ownerCandidateHandleFromPrompt,
  candidateHandleFor, legacyCandidateHandleFor,
} from '../lib/cc-script.mjs';

const RESEARCH = 'research Postgres indexing and explain the tradeoffs';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-audit454-'));

function evidence(answer, extra = {}) {
  return autopilotEvidence({
    objective: RESEARCH, root: null,
    objectiveBaseline: new Map(), progressBaseline: new Map(),
    summaryFiles: [], summaryChecks: [], answer, ...extra,
  });
}
const farmAnswer = (i) =>
  `Postgres indexes accelerate queries replication availability failures Zorblax${i} Quuxly${i} measured ${100 + i} units.`;
const clusterAnswer = (i) => {
  const tag = 'abcdefghijkl'[i - 1].repeat(3);
  return `Topic${tag} alpha${tag} bravo${tag} charlie${tag} delta${tag} echo${tag} foxtrot${tag} golf${tag} hotel${tag} india${tag} juliet${tag} kilo${tag}.`;
};

test('454 anchor farming ungrounded stalls within 4, never progresses on anchors', async () => {
  // The farming shape really is distinct + anchor-only vs priors.
  const novelty = answerNovelty(farmAnswer(2), [farmAnswer(1)]);
  assert.equal(novelty.distinct, true, JSON.stringify(novelty));
  assert.equal(novelty.anchorOnly, true);
  // Evidence: anchor-only without a grounding pass is not progress;
  // with a pass it is.
  assert.equal(evidence(farmAnswer(2), { priorAnswers: [farmAnswer(1)] }).progressed, false);
  assert.equal(evidence(farmAnswer(2), { priorAnswers: [farmAnswer(1)], grounding: 'off' }).progressed, false);
  assert.equal(evidence(farmAnswer(2), { priorAnswers: [farmAnswer(1)], grounding: 'passed' }).progressed, true);

  let cycles = 0;
  const prior = [];
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      cycles += 1;
      const answer = farmAnswer(cycles);
      // Even a claimed progressed:true cannot resurrect farming.
      const verdict = evidence(answer, { priorAnswers: prior });
      prior.push(answer);
      return { answer, progressed: true, verified: false, groundingOk: verdict.groundingOk };
    },
  });
  assert.equal(result.complete, false);
  assert.equal(result.partial, true);
  assert.ok(cycles <= 4, `farming stalled at ${cycles} cycles`);
  assert.equal(result.unverifiedProgressCeiling, AUTOPILOT_UNVERIFIED_PROGRESS_CEILING);
  assert.equal(result.groundingUnverified, true);
  assert.match(result.verdict, /unverified/);
  assert.ok(result.cycles.slice(1).every((c) => c.progressed === false), 'anchor-only cycles never progressed');
});

test('454 grounded 12-cycle research completes under the scaled ceiling', async () => {
  assert.equal(AUTOPILOT_ANSWER_PROGRESS_CEILING, 16);
  let cycles = 0;
  const prior = [];
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      cycles += 1;
      const answer = clusterAnswer(cycles) + (cycles === 12 ? '\nTASK COMPLETE' : '');
      const verdict = evidence(answer, { priorAnswers: prior, grounding: 'passed' });
      prior.push(answer);
      return {
        answer, progressed: verdict.progressed, verified: verdict.verified,
        groundingOk: verdict.groundingOk, deterministicProgressed: verdict.deterministicProgressed,
      };
    },
  });
  assert.equal(result.complete, true, JSON.stringify(result.cycles));
  assert.equal(result.reason, 'complete');
  assert.equal(cycles, 12);
  assert.equal(result.groundedAnswerProgressCeiling, 16);
  assert.ok(result.cycles.every((c) => c.progressed));
});

test('454 grounding-off distinct progress stops at ceiling 4, labelled unverified', async () => {
  // Noun-cluster novelty with the gate off progresses, labelled.
  const verdict = evidence(clusterAnswer(2), { priorAnswers: [clusterAnswer(1)], grounding: 'off' });
  assert.equal(verdict.progressed, true);
  assert.equal(verdict.answerProgressUnverified, true);
  assert.equal(verdict.groundingOk, null);

  let cycles = 0;
  const prior = [];
  const result = await runAutopilotLoop({
    budgetMs: 600_000,
    objective: RESEARCH,
    runCycle: async () => {
      cycles += 1;
      const answer = clusterAnswer(cycles);
      const v = evidence(answer, { priorAnswers: prior, grounding: 'off' });
      prior.push(answer);
      return {
        answer, progressed: v.progressed, verified: v.verified,
        groundingOk: v.groundingOk, groundingState: v.groundingState,
      };
    },
  });
  assert.equal(result.complete, false);
  assert.equal(result.partial, true);
  assert.equal(cycles, 4, 'grounding-off ceiling is 4');
  assert.equal(result.answerProgressCeiling, 4);
  assert.equal(result.unverifiedProgressedCycles, 4);
  assert.equal(result.groundingUnverified, true);
  assert.match(result.verdict, /unverified/);
});

test('454 big-task missing named files: partial lists exact missing, nothing written', async () => {
  const files = { 'src/storage.mjs': '', 'src/expenses.mjs': '', 'src/cli.mjs': '' };
  assert.equal(coversNamed('Build it: src/storage.mjs, src/expenses.mjs, src/cli.mjs, src/report.mjs', files), false,
    '3 of 4 named is not Done coverage');
  assert.deepEqual(
    missingNamedFiles('Build it: src/storage.mjs, src/report.mjs, src/export.mjs', files),
    ['src/report.mjs', 'src/export.mjs']);

  const root = tmp();
  try {
    const prompt = 'Build a CLI expense tracker with tests: src/storage.mjs, src/expenses.mjs, src/cli.mjs, '
      + 'test/expenses.test.mjs, test/storage.test.mjs, README.md, src/report.mjs, src/export.mjs, src/budget.mjs, src/import.mjs';
    const out = await runBigTaskLane(root, prompt);
    assert.ok(out, 'partial result, not a silent Done');
    assert.equal(out.partial, true);
    assert.deepEqual(out.missing, ['src/report.mjs', 'src/export.mjs', 'src/budget.mjs', 'src/import.mjs']);
    assert.match(out.answer, /Not done yet:/);
    for (const f of out.missing) assert.ok(out.answer.includes(f), `exact missing ${f} listed`);
    assert.doesNotMatch(out.answer, /^Done:/m);
    assert.doesNotMatch(out.answer, /Not done yet: nothing/);
    assert.equal(fs.existsSync(path.join(root, 'src', 'expenses.mjs')), false, 'nothing written on partial');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('454 python/sqlite/GUI spec is not JS template Done; legit archetype unchanged', async () => {
  assert.deepEqual(
    bigTaskSpecMismatch('Build a Python expense tracker with sqlite storage and a GUI'),
    ['Python', 'sqlite', 'GUI']);
  assert.deepEqual(bigTaskSpecMismatch('Build a CLI expense tracker, no GUI, without sqlite'), []);

  const root = tmp();
  try {
    const out = await runBigTaskLane(root,
      'Build a Python expense tracker with sqlite storage and a GUI: app.py, storage.py, README.md');
    assert.ok(out);
    assert.equal(out.partial, true);
    assert.deepEqual(out.mismatch, ['Python', 'sqlite', 'GUI']);
    assert.match(out.answer, /spec mismatch/);
    assert.match(out.answer, /Python/);
    assert.doesNotMatch(out.answer, /^Done:/m);
    assert.equal(fs.existsSync(path.join(root, 'src', 'expenses.mjs')), false, 'JS template not written');
    assert.equal(fs.existsSync(path.join(root, 'app.py')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }

  // Legit deterministic archetype still builds and answers Done.
  const root2 = tmp();
  try {
    const out = await runBigTaskLane(root2,
      'Build a small CLI expense tracker, 3 modules, with tests: src/storage.mjs, src/expenses.mjs, src/cli.mjs, test/expenses.test.mjs, README.md. Run the tests.');
    assert.ok(out);
    assert.notEqual(out.partial, true);
    assert.ok(out.passCount > 0);
    assert.match(out.answer, /Done:/);
    assert.match(out.answer, /Not done yet: nothing\./);
  } finally { fs.rmSync(root2, { recursive: true, force: true }); }
});

const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const planFor = () => ({
  mode: 'real', coin: 'BTC', payCad: 200, address: BTC_ADDR, network: 'bitcoin',
  route: { provider: 'Coinbase', receiveCoin: 0.001 },
});

test('454 candidate same-second handles distinct and resolve; old format unique-only', async () => {
  // Unit: same second, same suffix, even same ms -> hash separates.
  const at = '2026-12-25T10:00:00.123Z';
  assert.notEqual(candidateHandleFor('alpha-AAAAAA', at), candidateHandleFor('beta-AAAAAA', at));
  assert.match(candidateHandleFor('alpha-AAAAAA', at), /^1225-100000123-AAAAAA-[0-9a-f]{6}$/);
  assert.equal(legacyCandidateHandleFor('alpha-AAAAAA', at), '1225-100000-AAAAAA');

  const dir = tmp();
  try {
    // Identical saves, same second (different ms), task suffix shared.
    const base = Math.floor((Date.now() - 3600_000) / 1000) * 1000 + 100;
    const savedA = new Date(base).toISOString();
    const savedB = new Date(base + 250).toISOString();
    assert.equal(savedA.slice(0, 19), savedB.slice(0, 19), 'same second');
    await saveCheckpoint(
      { taskId: 'alpha-AAAAAA', plan: planFor(), savedAt: savedA, partialLegs: [], submittedTxs: [], submittedSteps: [] },
      { dir, taskId: 'alpha-AAAAAA' });
    await saveCheckpoint(
      { taskId: 'beta-AAAAAA', plan: planFor(), savedAt: savedB, partialLegs: [], submittedTxs: [], submittedSteps: [] },
      { dir, taskId: 'beta-AAAAAA' });

    const tx = 'e'.repeat(64);
    const blocked = await resolveVerifyCheckpoint({ dir, verifyTx: tx, coin: 'BTC', payCad: 200, address: BTC_ADDR, network: 'bitcoin' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.candidateDetails.length, 2);
    const handles = blocked.candidateDetails.map((d) => d.handle);
    assert.notEqual(handles[0], handles[1], 'same-second handles distinct');
    assert.equal(blocked.candidateDetails[0].legacyHandle, blocked.candidateDetails[1].legacyHandle,
      'old format would have collided');

    for (const [i, taskId] of [[0, 'alpha-AAAAAA'], [1, 'beta-AAAAAA']]) {
      assert.equal(ownerCandidateHandleFromPrompt(`verify tx ${tx} candidate ${handles[i]}`), handles[i]);
      const picked = await resolveVerifyCheckpoint({ dir, verifyTx: tx, candidateHandle: handles[i] });
      assert.equal(picked.ok, true);
      assert.equal(picked.taskId, taskId);
      assert.equal(picked.matchedBy, 'candidate-handle');
    }

    // Ambiguous old-format handle blocks, never guesses.
    const legacy = blocked.candidateDetails[0].legacyHandle;
    const ambiguous = await resolveVerifyCheckpoint({ dir, verifyTx: tx, candidateHandle: legacy });
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.ambiguous, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  // Old format still accepted when it picks exactly one.
  const dir2 = tmp();
  try {
    const savedAt = new Date(Date.now() - 3600_000).toISOString();
    await saveCheckpoint(
      { taskId: 'solo-task', plan: planFor(), savedAt, partialLegs: [], submittedTxs: [], submittedSteps: [] },
      { dir: dir2, taskId: 'solo-task' });
    await saveCheckpoint(
      { taskId: 'other-task', plan: planFor(), savedAt: new Date(Date.now() - 1800_000).toISOString(), partialLegs: [], submittedTxs: [], submittedSteps: [] },
      { dir: dir2, taskId: 'other-task' });
    const legacy = legacyCandidateHandleFor('solo-task', savedAt);
    const picked = await resolveVerifyCheckpoint({ dir: dir2, verifyTx: 'f'.repeat(64), candidateHandle: legacy });
    assert.equal(picked.ok, true);
    assert.equal(picked.taskId, 'solo-task');
  } finally { fs.rmSync(dir2, { recursive: true, force: true }); }
});
