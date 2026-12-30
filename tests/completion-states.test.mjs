import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { completionState, completionLine, COMPLETION_STATES } from '../lib/completion-state.mjs';
import { taskReportText } from '../lib/task-report.mjs';
import { buildDoneNotDone, buildSelfReview, autoContinueDecision } from '../lib/not-done.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('completion states are exactly the four honest outcomes', () => {
  assert.deepEqual([...COMPLETION_STATES], ['not_started', 'partial', 'verified', 'blocked']);
  assert.equal(completionState({}).state, 'not_started');
});

test('a file that exists with no check is partial, never verified', () => {
  const metrics = {
    stopReason: 'model_answer', verification: 'not_run', toolResults: 1,
    summaryFiles: [{ path: 'a.mjs', action: 'created', lines: 4 }],
    deliverables: ['a.mjs'],
  };
  const cs = completionState(metrics);
  assert.equal(cs.state, 'partial');
  assert.match(cs.unmet.join('; '), /independent check/i);
  assert.equal(buildDoneNotDone(metrics).completion.state, 'partial');
  assert.doesNotMatch(taskReportText(metrics), /Done: all items verified/);
});

test('a skipped check is partial, never verified', () => {
  const metrics = {
    stopReason: 'verified_answer', verification: 'passed', toolResults: 2,
    summaryFiles: [{ path: 'a.mjs', action: 'created', lines: 4 }],
    summaryChecks: [{ command: 'node --test', status: 'skipped' }],
    deliverables: ['a.mjs'],
  };
  const cs = completionState(metrics);
  assert.equal(cs.state, 'partial');
  assert.ok(cs.unmet.some((u) => /node --test/.test(u)));
  assert.equal(completionLine(metrics).includes('verified'), false);
});

test('exit 0 and a passing check with a missing sibling deliverable is partial', () => {
  const metrics = {
    stopReason: 'verified_answer', verification: 'passed', toolResults: 2,
    summaryFiles: [{ path: 'a.mjs', action: 'created', lines: 4 }],
    summaryChecks: [{ command: 'node --test', status: 'passed' }],
    deliverables: ['a.mjs', 'b.mjs'],
  };
  const cs = completionState(metrics);
  assert.equal(cs.state, 'partial');
  assert.ok(cs.unmet.some((u) => /b\.mjs/.test(u)), cs.unmet.join('; '));
  // A syntax-only pass on one artifact plus a missing sibling is also partial.
  const syntax = completionState({
    ...metrics,
    summaryChecks: [{ command: 'node --check a.mjs', status: 'passed' }],
  });
  assert.equal(syntax.state, 'partial');
  assert.ok(syntax.unmet.some((u) => /b\.mjs/.test(u)));
  assert.ok(syntax.unmet.some((u) => /node --check a\.mjs/.test(u)));
});

test('a capped run with unmet requirements is partial and names them from the plan', () => {
  const metrics = {
    stopReason: 'step_budget', verification: 'not_run', toolResults: 4,
    summaryFiles: [{ path: 'server.mjs', action: 'created', lines: 10 }],
    summaryPlan: [
      { text: 'Create server.mjs', done: true },
      { text: 'Write tests', done: false },
      { text: 'Add README', done: false },
    ],
    remainingDeliverables: ['README.md'],
  };
  const cs = completionState(metrics);
  assert.equal(cs.state, 'partial');
  assert.ok(cs.unmet.includes('Write tests'), cs.unmet.join('; '));
  assert.ok(cs.unmet.includes('Add README'), cs.unmet.join('; '));
  assert.ok(cs.unmet.includes('README.md'), cs.unmet.join('; '));
  const line = completionLine(metrics);
  assert.match(line, /Completion state: partial/);
  assert.match(line, /Write tests/);
  assert.equal(autoContinueDecision(metrics, {}).action, 'continue');
  const report = taskReportText(metrics);
  assert.match(report, /Completion state: partial/);
  assert.doesNotMatch(report, /Done: all items verified/);
});

test('a plain answer with no files to check is verified, not partial with 0 unmet', () => {
  const metrics = {
    stopReason: 'model_answer', verification: 'not_run', toolResults: 0,
    plainChat: true, completionCalls: 0,
    summaryFiles: [], summaryChecks: [], summaryPlan: [],
  };
  const cs = completionState(metrics);
  assert.equal(cs.state, 'verified');
  assert.equal(cs.label, 'Verified — answer only (no files to check)');
  assert.equal(cs.verifiedBy, 'plain answer');
  assert.deepEqual(cs.unmet, []);
  assert.match(completionLine(metrics), /Completion state: verified — plain answer/);
  const done = buildDoneNotDone(metrics);
  assert.equal(done.completion.state, 'verified');
  assert.equal(done.notDone.length, 0, 'no Not done yet item for a complete answer');
  assert.match(done.next, /^nothing/);
  assert.equal(buildSelfReview(metrics).verdict, 'Done: all items verified');
});

test('a real passing independent check verifies the output', () => {
  const metrics = {
    stopReason: 'verified_answer', verification: 'passed', toolResults: 3,
    finishCheck: { ok: true, deliverables: ['a.mjs', 'b.mjs'] },
    summaryFiles: [{ path: 'a.mjs', action: 'created', lines: 4 }, { path: 'b.mjs', action: 'created', lines: 4 }],
    summaryChecks: [{ command: 'deterministic finish check', status: 'passed' }],
    deliverables: ['a.mjs', 'b.mjs'],
    summaryPlan: [{ text: 'Create a.mjs and b.mjs', done: true }],
  };
  const cs = completionState(metrics);
  assert.equal(cs.state, 'verified');
  assert.deepEqual(cs.unmet, []);
  assert.match(completionLine(metrics), /Completion state: verified/);
  const review = buildSelfReview(metrics);
  assert.equal(review.verdict, 'Done: all items verified');
});

test('waiting on an answer only the user can give is blocked', () => {
  const metrics = {
    stopReason: 'awaiting_design_input', blockedReason: 'Which brand colours should I use?',
    toolResults: 0, deliverables: ['logo.svg'],
  };
  const cs = completionState(metrics);
  assert.equal(cs.state, 'blocked');
  assert.match(cs.unmet.join('; '), /Which brand colours/);
  assert.match(completionLine(metrics), /Completion state: blocked/);
});

// List-based doc guard: every doc file and user-facing tool prompt is scanned
// line by line against a list of banned claims, so a new line that claims
// sandboxing, confinement or isolation for the launch folder fails the test.
const BANNED_CLAIMS = [
  { name: 'sandboxed shell/directory/folder/workspace', re: /\bsandbox(?:ed)?\s+(?:shell|working directory|directory|folder|workspace)\b/i },
  { name: 'launch folder/workspace/coding mode claimed as sandbox/jail/isolation', re: /\b(?:launch folder|workspace folder|workspace|coding mode)\b[^.\n]{0,80}\b(?:is|are|remain|still)\s+(?:a\s+|an\s+)?(?:OS-level\s+)?(?:filesystem\s+)?(?:sandbox|jail|confined|isolated|isolation)\b/i },
  { name: 'confined/isolated/bounded/sandboxed to the launch folder/workspace', re: /\b(?:confined|bounded|isolated|sandboxed)\s+to\s+(?:the\s+)?(?:launch folder|workspace|coding mode)\b/i },
  { name: 'filesystem work is confined', re: /\bfilesystem work is confined\b/i },
  { name: 'safe to run anywhere', re: /\bsafe to run anywhere\b/i },
];
const NEGATED_RE = /\b(?:not|no|never|without|does not|do not)\b[^.;]{0,60}\b(?:sandbox|sandboxed|sandboxing|jail|confined|isolation|isolated)\b/i;

function bannedClaimsInLine(line) {
  const hits = [];
  for (const claim of BANNED_CLAIMS) {
    const match = line.match(claim.re);
    if (!match) continue;
    const start = Math.max(0, match.index - 40);
    const context = line.slice(start, match.index + match[0].length + 20);
    if (NEGATED_RE.test(context)) continue;
    hits.push(claim.name);
  }
  return hits;
}

async function docFiles() {
  const docsDir = path.join(ROOT, 'docs');
  const docs = (await fs.readdir(docsDir)).filter((f) => f.endsWith('.md')).sort().map((f) => path.join('docs', f));
  return [
    'README.md',
    'AGENTS.md',
    ...docs,
    // Help text and tool descriptions printed to the user or sent to the model.
    'bin/termux-code.mjs',
    'lib/tools.mjs',
    'lib/frontier.mjs',
    'lib/server-tools.mjs',
    'app/api/bot/chat/route.js',
  ];
}

test('docs and help text never claim sandbox/isolation/confinement for the launch folder', async () => {
  const violations = [];
  for (const rel of await docFiles()) {
    const text = await fs.readFile(path.join(ROOT, rel), 'utf8');
    text.split('\n').forEach((line, i) => {
      for (const claim of bannedClaimsInLine(line)) violations.push(`${rel}:${i + 1} [${claim}] ${line.trim()}`);
    });
  }
  assert.deepEqual(violations, [], violations.join('\n'));
  // The list catches a brand-new doc line with the same false claim.
  assert.ok(bannedClaimsInLine('Coding mode is sandboxed to the launch folder.').length > 0);
  assert.ok(bannedClaimsInLine('All tools remain confined to the workspace.').length > 0);
  assert.ok(bannedClaimsInLine('Commands run inside a sandboxed shell on the host.').length > 0);
  assert.deepEqual(bannedClaimsInLine('This is not a filesystem jail or sandbox.'), []);
});
