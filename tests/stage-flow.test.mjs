import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRENT_FACTS_PATTERNS,
  STAGES,
  advanceStage,
  citationsInText,
  citationsRequired,
  createStageFlow,
  finishStageGate,
  needsCurrentFacts,
  recordStageEvidence,
  searchFirstGate,
  stageComplete,
  stageFinishGate,
} from '../lib/stage-flow.mjs';
import { flowApproval, isFlowApproval, parseDuration, formatDuration } from '../lib/autopilot.mjs';

// --- creation defaults ---

test('createStageFlow starts at understand with empty evidence', () => {
  const flow = createStageFlow('fix the bug in add.js');
  assert.equal(flow.stage, 'understand');
  assert.equal(flow.prompt, 'fix the bug in add.js');
  assert.equal(flow.outputFile, null);
  assert.deepEqual(flow.evidence, { inspected: [], planSteps: [], changed: [], checks: [] });
  assert.equal(flow.searches, 0);
  assert.equal(flow.fetches, 0);
  assert.equal(flow.searchedFirst, false);
  assert.deepEqual(flow.citations, []);
});

test('createStageFlow records the named output file', () => {
  const flow = createStageFlow('Research the event loop and save it as research.md', {
    outputFile: 'research.md',
  });
  assert.equal(flow.outputFile, 'research.md');
});

test('STAGES is the frozen four stages plus done, in order', () => {
  assert.deepEqual([...STAGES], ['understand', 'plan', 'implement', 'verify', 'done']);
  assert.ok(Object.isFrozen(STAGES));
});

// --- evidence recording ---

test('recordStageEvidence appends to the right list, dedupes, and caps at 50', () => {
  const flow = createStageFlow('x');
  recordStageEvidence(flow, { kind: 'inspected', value: 'lib/foo.mjs' });
  recordStageEvidence(flow, { kind: 'inspected', value: 'lib/foo.mjs' });
  recordStageEvidence(flow, { kind: 'plan', value: 'step one' });
  recordStageEvidence(flow, { kind: 'changed', value: 'lib/foo.mjs' });
  recordStageEvidence(flow, { kind: 'checked', value: { command: 'npm test', status: 'passed' } });
  recordStageEvidence(flow, { kind: 'checked', value: { command: 'npm test', status: 'passed' } });
  recordStageEvidence(flow, { kind: 'cited', value: 'https://example.com/a' });
  recordStageEvidence(flow, { kind: 'cited', value: 'https://example.com/a' });
  assert.deepEqual(flow.evidence.inspected, ['lib/foo.mjs']);
  assert.deepEqual(flow.evidence.planSteps, ['step one']);
  assert.deepEqual(flow.evidence.changed, ['lib/foo.mjs']);
  assert.deepEqual(flow.evidence.checks, [{ command: 'npm test', status: 'passed' }]);
  assert.deepEqual(flow.citations, ['https://example.com/a']);

  for (let i = 0; i < 60; i++) {
    recordStageEvidence(flow, { kind: 'inspected', value: `file-${i}.mjs` });
  }
  assert.equal(flow.evidence.inspected.length, 50);
});

test('recordStageEvidence counts searches and fetches and flips searchedFirst', () => {
  const flow = createStageFlow('what is the latest Node.js version');
  recordStageEvidence(flow, { kind: 'searched', value: 'latest Node.js version' });
  assert.equal(flow.searches, 1);
  assert.equal(flow.searchedFirst, false);
  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/en/download' });
  assert.equal(flow.fetches, 1);
  assert.equal(flow.searchedFirst, true);
});

// --- understand criteria ---

test('understand completes on an inspected file, and not before', () => {
  const flow = createStageFlow('fix the bug in add.js');
  assert.equal(stageComplete(flow), false);
  recordStageEvidence(flow, { kind: 'inspected', value: 'add.js' });
  assert.equal(stageComplete(flow), true);
});

test('understand completes on search + fetch, not on search alone', () => {
  const flow = createStageFlow('what is the latest Node.js version');
  recordStageEvidence(flow, { kind: 'searched', value: 'latest Node.js version' });
  assert.equal(stageComplete(flow), false);
  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/en/download' });
  assert.equal(stageComplete(flow), true);
});

// --- plan criteria ---

test('plan completes only once a plan step is recorded', () => {
  const flow = createStageFlow('build a checklist app');
  flow.stage = 'plan';
  assert.equal(stageComplete(flow), false);
  recordStageEvidence(flow, { kind: 'plan', value: 'add the list view' });
  assert.equal(stageComplete(flow), true);
});

// --- implement criteria ---

test('implement completes on the named output file', () => {
  const flow = createStageFlow('save it as research.md', { outputFile: 'research.md' });
  flow.stage = 'implement';
  assert.equal(stageComplete(flow), false);
  recordStageEvidence(flow, { kind: 'changed', value: 'research.md' });
  assert.equal(stageComplete(flow), true);
});

test('implement with an output file also completes on any other changed file', () => {
  const flow = createStageFlow('save it as research.md', { outputFile: 'research.md' });
  flow.stage = 'implement';
  recordStageEvidence(flow, { kind: 'changed', value: 'notes.md' });
  assert.equal(stageComplete(flow), true);
});

test('implement without an output file completes on any changed file', () => {
  const flow = createStageFlow('fix the bug in add.js');
  flow.stage = 'implement';
  assert.equal(stageComplete(flow), false);
  recordStageEvidence(flow, { kind: 'changed', value: 'add.js' });
  assert.equal(stageComplete(flow), true);
});

// --- verify criteria ---

test('verify needs a passed check; failed or timeout do not count', () => {
  const flow = createStageFlow('fix the bug in add.js');
  flow.stage = 'verify';
  assert.equal(stageComplete(flow), false);
  recordStageEvidence(flow, { kind: 'checked', value: { command: 'npm test', status: 'failed' } });
  assert.equal(stageComplete(flow), false);
  recordStageEvidence(flow, { kind: 'checked', value: { command: 'npm test', status: 'timeout' } });
  assert.equal(stageComplete(flow), false);
  recordStageEvidence(flow, { kind: 'checked', value: { command: 'npm test', status: 'passed' } });
  assert.equal(stageComplete(flow), true);
});

test('done is complete', () => {
  const flow = createStageFlow('x');
  flow.stage = 'done';
  assert.equal(stageComplete(flow), true);
});

// --- advanceStage ---

test('advanceStage blocks an incomplete stage with a reason naming what is missing', () => {
  const flow = createStageFlow('fix the bug in add.js');
  const result = advanceStage(flow);
  assert.equal(result.advanced, false);
  assert.match(result.reason, /understand/);
  assert.match(result.reason, /inspect|web_search/i);
  assert.equal(flow.stage, 'understand');
});

test('advanceStage moves on when complete and walks all four stages', () => {
  const flow = createStageFlow('save it as research.md', { outputFile: 'research.md' });
  recordStageEvidence(flow, { kind: 'inspected', value: 'lib/agent.mjs' });
  assert.deepEqual(advanceStage(flow), { advanced: true, stage: 'plan' });
  recordStageEvidence(flow, { kind: 'plan', value: 'write the summary' });
  assert.deepEqual(advanceStage(flow), { advanced: true, stage: 'implement' });
  recordStageEvidence(flow, { kind: 'changed', value: 'research.md' });
  assert.deepEqual(advanceStage(flow), { advanced: true, stage: 'verify' });
  recordStageEvidence(flow, { kind: 'checked', value: { command: 'node --check research.md', status: 'passed' } });
  assert.deepEqual(advanceStage(flow), { advanced: true, stage: 'done' });
  assert.deepEqual(advanceStage(flow), { advanced: false, reason: 'Already at the final stage (done).' });
});

// --- stageFinishGate ---

test('stageFinishGate is null when the stage is complete', () => {
  const flow = createStageFlow('fix the bug in add.js');
  recordStageEvidence(flow, { kind: 'inspected', value: 'add.js' });
  assert.equal(stageFinishGate(flow), null);
});

test('stageFinishGate nudges with the missing item per stage', () => {
  const understand = createStageFlow('fix the bug in add.js');
  assert.match(stageFinishGate(understand), /understand/);
  assert.match(stageFinishGate(understand), /inspect/);

  const plan = createStageFlow('x');
  plan.stage = 'plan';
  assert.match(stageFinishGate(plan), /plan step/);

  const implement = createStageFlow('save it as research.md', { outputFile: 'research.md' });
  implement.stage = 'implement';
  assert.match(stageFinishGate(implement), /research\.md/);

  const verify = createStageFlow('x');
  verify.stage = 'verify';
  assert.match(stageFinishGate(verify), /passed/);
});

// --- finishStageGate (Dec 11: the finish-path stage gate) ---

test('finishStageGate is null when a check passed', () => {
  const flow = createStageFlow('fix the bug in add.js');
  recordStageEvidence(flow, { kind: 'changed', value: 'add.js' });
  recordStageEvidence(flow, { kind: 'checked', value: { command: 'npm test', status: 'passed' } });
  assert.equal(finishStageGate(flow), null);
});

test('finishStageGate is null at stage done', () => {
  const flow = createStageFlow('x');
  flow.stage = 'done';
  assert.equal(finishStageGate(flow), null);
});

test('finishStageGate only enforces verify when files changed, even stuck at plan', () => {
  // The work itself proves understand/plan/implement happened; a naive
  // gate would stall runs that never used the todo tool.
  const flow = createStageFlow('fix the bug in add.js');
  flow.stage = 'plan';
  recordStageEvidence(flow, { kind: 'changed', value: 'add.js' });
  const nudge = finishStageGate(flow);
  assert.match(nudge, /verify/);
  assert.match(nudge, /passed/);
  assert.doesNotMatch(nudge, /plan step/);
});

test('finishStageGate falls back to the plain gate with no implementation evidence', () => {
  const flow = createStageFlow('x');
  flow.stage = 'plan';
  assert.match(finishStageGate(flow), /plan step/);
});

test('finishStageGate never mutates the flow stage', () => {
  const flow = createStageFlow('fix the bug in add.js');
  flow.stage = 'plan';
  recordStageEvidence(flow, { kind: 'changed', value: 'add.js' });
  finishStageGate(flow);
  assert.equal(flow.stage, 'plan');
});

// --- needsCurrentFacts ---

test('needsCurrentFacts fires on current-facts prompts', () => {
  const positives = [
    'what is the latest Node.js version',
    'current price of bitcoin',
    'what happened today',
    'what is the newest release of Deno',
    'the latest news on the election',
    'as of 2026, what is the status of the project',
    'what is the price of gold right now',
    'give me the recent changelog for 2025',
    'what is the current version of Python',
  ];
  assert.ok(positives.length >= 6);
  for (const prompt of positives) {
    assert.equal(needsCurrentFacts(prompt), true, JSON.stringify(prompt));
  }
});

test('needsCurrentFacts does not fire on plain coding or timeless prompts', () => {
  const negatives = [
    'fix the bug in add.js',
    'build a checklist app',
    'what is the event loop',
    'refactor the parser to use a state machine',
    'explain how closures work in JavaScript',
    'write a test for the todo module',
  ];
  assert.ok(negatives.length >= 6);
  for (const prompt of negatives) {
    assert.equal(needsCurrentFacts(prompt), false, JSON.stringify(prompt));
  }
});

test('CURRENT_FACTS_PATTERNS is a tunable named export', () => {
  assert.ok(Array.isArray(CURRENT_FACTS_PATTERNS));
  assert.ok(CURRENT_FACTS_PATTERNS.length > 0);
  assert.ok(CURRENT_FACTS_PATTERNS.every((p) => p instanceof RegExp));
});

// --- searchFirstGate ---

test('searchFirstGate nudges until search + fetch, then goes quiet', () => {
  const flow = createStageFlow('what is the latest Node.js version');
  const nudge = searchFirstGate(flow, flow.prompt);
  assert.match(nudge, /current information/);
  assert.match(nudge, /web_search and fetch_url/);
  assert.match(nudge, /do not answer from memory/);

  recordStageEvidence(flow, { kind: 'searched', value: 'latest Node.js version' });
  assert.equal(searchFirstGate(flow, flow.prompt), 'This question needs current information. Use web_search and fetch_url to get up-to-date facts before answering; do not answer from memory.');

  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/en/download' });
  assert.equal(searchFirstGate(flow, flow.prompt), null);
});

test('searchFirstGate is null for prompts that do not need current facts', () => {
  const flow = createStageFlow('fix the bug in add.js');
  assert.equal(searchFirstGate(flow, flow.prompt), null);
});

// --- citationsRequired ---

test('citationsRequired needs current facts AND an output file', () => {
  const research = createStageFlow('what is the latest Node.js version? Save it as research.md', {
    outputFile: 'research.md',
  });
  assert.equal(citationsRequired(research), true);

  const noFile = createStageFlow('what is the latest Node.js version');
  assert.equal(citationsRequired(noFile), false);

  const noFacts = createStageFlow('explain the event loop and save it as notes.md', {
    outputFile: 'notes.md',
  });
  assert.equal(citationsRequired(noFacts), false);
});

// --- citation gate (live 2026-12-10: research.md saved with no citations) ---

test('needsCurrentFacts detects citation and source requests', () => {
  assert.equal(
    needsCurrentFacts('Research the Node.js event loop. Use web_search to find sources, open the official Node.js guide, and write a short summary with citations to the URLs you used. Save it as research.md in this folder.'),
    true,
  );
  assert.equal(needsCurrentFacts('write a summary with citations'), true);
  assert.equal(needsCurrentFacts('explain the event loop'), false);
});

test('citationsRequired is true for the research task that failed live', () => {
  const research = createStageFlow(
    'Research the Node.js event loop. Use web_search to find sources, open the official Node.js guide, and write a short summary with citations to the URLs you used. Save it as research.md in this folder.',
    { outputFile: 'research.md' },
  );
  assert.equal(citationsRequired(research), true);
});

test('recordStageEvidence tracks fetched URLs, deduped', () => {
  const flow = createStageFlow('research the event loop, save it as research.md', { outputFile: 'research.md' });
  assert.deepEqual(flow.fetchedUrls, []);
  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick' });
  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick' });
  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/api/timers.html' });
  assert.deepEqual(flow.fetchedUrls, [
    'https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick',
    'https://nodejs.org/api/timers.html',
  ]);
});

test('citationsInText passes when a fetched URL appears in the file', () => {
  const flow = createStageFlow('research with citations, save it as research.md', { outputFile: 'research.md' });
  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick' });
  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/api/timers.html' });
  const check = citationsInText(flow, '# Event loop\n\nSources:\n- https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick\n');
  assert.equal(check.required, true);
  assert.equal(check.ok, true);
  assert.deepEqual(check.present, ['https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick']);
  assert.deepEqual(check.missing, ['https://nodejs.org/api/timers.html']);
});

test('citationsInText fails when the file cites none of the fetched URLs', () => {
  const flow = createStageFlow('research with citations, save it as research.md', { outputFile: 'research.md' });
  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick' });
  const check = citationsInText(flow, '# Event loop\n\nThe event loop is what allows Node.js to perform non-blocking I/O.\n');
  assert.equal(check.required, true);
  assert.equal(check.ok, false);
  assert.deepEqual(check.present, []);
  assert.deepEqual(check.missing, ['https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick']);
});

test('citationsInText matches scheme-less and trailing-slash citations', () => {
  const flow = createStageFlow('research with citations, save it as research.md', { outputFile: 'research.md' });
  recordStageEvidence(flow, { kind: 'fetched', value: 'https://nodejs.org/en/learn/' });
  const bare = citationsInText(flow, 'Sources: nodejs.org/en/learn/');
  assert.equal(bare.ok, true);
  const slashed = citationsInText(flow, 'Sources: https://nodejs.org/en/learn');
  assert.equal(slashed.ok, true);
});

test('citationsInText is ok when citations are not required', () => {
  const flow = createStageFlow('fix the bug in add.js');
  const check = citationsInText(flow, 'no urls here');
  assert.equal(check.required, false);
  assert.equal(check.ok, true);
});

// --- flowApproval (autopilot additions) ---

test('flowApproval is flow-scoped, approves bash, run_tests and process, and never persists', () => {
  const approval = flowApproval();
  // process joined 2026-12-12: starting a dev server is running a
  // command, and the flow denied the very tool servers are routed to.
  assert.deepEqual(approval.allowTools, ['bash', 'run_tests', 'process']);
  assert.equal(approval.destructive, 'allow');
  assert.equal(approval.scope, 'flow');
  assert.equal(approval.persist, false);
  assert.equal(typeof approval.note, 'string');
  assert.ok(approval.note.length > 0);
  assert.ok(isFlowApproval(approval));
});

test('isFlowApproval rejects anything that is not a flow approval', () => {
  assert.equal(isFlowApproval(null), false);
  assert.equal(isFlowApproval('flow'), false);
  assert.equal(isFlowApproval({}), false);
  assert.equal(isFlowApproval({ ...flowApproval(), persist: true }), false);
  assert.equal(isFlowApproval({ ...flowApproval(), scope: 'session' }), false);
  assert.equal(isFlowApproval({ ...flowApproval(), destructive: 'deny' }), false);
  assert.equal(isFlowApproval({ ...flowApproval(), allowTools: ['bash'] }), false);
});

test('autopilot additions did not change existing exports', () => {
  assert.equal(parseDuration('30m'), 1_800_000);
  assert.equal(formatDuration(90_000), '1m 30s');
});

test('output-file readback satisfies verify without a test command', () => {
  const flow = createStageFlow('write version to version.txt and verify', { outputFile: 'version.txt' });
  recordStageEvidence(flow, { kind: 'changed', value: 'version.txt' });
  assert.notEqual(finishStageGate(flow), null);
  recordStageEvidence(flow, { kind: 'inspected', value: 'version.txt' });
  assert.equal(finishStageGate(flow), null);
});
