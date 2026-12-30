/**
 * Natural stop (Dec 13): done and verified concludes cleanly, truly
 * blocked stops with the blocker named, and stacked finish gates
 * cannot chain into an endless run. Unit tests for lib/natural-stop
 * plus turn-level tests through the real turn loop with a scripted
 * model, mirroring tests/cli-turn.test.mjs.
 * Run: node --test tests/natural-stop.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import {
  MAX_FINISH_NUDGES,
  createFinishNudgeBudget,
  verifiedDone,
  postCheckDecision,
  researchHardCapReached,
  failureSignature,
  nextFailureRepeat,
  repeatedFailureDecision,
  noWriteDecision,
  noWriteNote,
} from '../lib/natural-stop.mjs';

const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const plainAnswer = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({
  text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
});

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const out = await fn();
    return { out, lines };
  } finally {
    console.log = realLog;
  }
}

const realTools = (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true });

describe('natural-stop helpers', () => {
  it('verifiedDone needs a passing check, changed files, and no block', () => {
    assert.equal(verifiedDone({ observedCheck: 'passed', changedSize: 1 }), true);
    assert.equal(verifiedDone({ verification: 'passed', changedSize: 2 }), true);
    assert.equal(verifiedDone({ observedCheck: 'failed', changedSize: 1 }), false);
    assert.equal(verifiedDone({ observedCheck: 'passed', changedSize: 0 }), false);
    assert.equal(verifiedDone({ observedCheck: 'passed', changedSize: 1, blocked: true }), false);
    assert.equal(verifiedDone({}), false);
  });

  it('verifiedDone refuses unfinished work behind a passing check', () => {
    const done = { observedCheck: 'passed', changedSize: 1 };
    // A named output file never written is not done, however green
    // the check on the other part is.
    assert.equal(verifiedDone({ ...done, outputFile: 'report.md', outputWritten: false }), false);
    assert.equal(verifiedDone({ ...done, outputFile: 'report.md', outputWritten: true }), true);
    assert.equal(verifiedDone({ ...done, planOpen: true }), false);
    assert.equal(verifiedDone({ ...done, pendingChecks: 1 }), false);
    assert.equal(verifiedDone({ ...done, pendingChecks: 0 }), true);
  });

  it('post-check streak nudges, finishes, escalates, then stops honestly', () => {
    assert.equal(postCheckDecision({ streak: 1 }), null);
    assert.equal(postCheckDecision({ streak: 2 }), 'nudge');
    assert.equal(postCheckDecision({ streak: 2, nudged: true }), null);
    assert.equal(postCheckDecision({ streak: 3, nudged: true }), 'finish');
    // Open todo parts may not claim verified done.
    assert.equal(postCheckDecision({ streak: 3, nudged: true, todosOpen: true }), null);
    assert.equal(postCheckDecision({ streak: 4, nudged: true, todosOpen: true }), 'escalate');
    assert.equal(postCheckDecision({ streak: 6, nudged: true, escalated: true, todosOpen: true }), 'stop');
  });

  it('research hard cap exempts report tasks, recon, and any writing', () => {
    const base = { researchTurns: 16, researchWrites: 0, coding: true };
    assert.equal(researchHardCapReached(base), true);
    assert.equal(researchHardCapReached({ ...base, researchTurns: 15 }), false);
    assert.equal(researchHardCapReached({ ...base, researchWrites: 1 }), false);
    assert.equal(researchHardCapReached({ ...base, outputFile: 'research.md' }), false);
    assert.equal(researchHardCapReached({ ...base, recon: true }), false);
    assert.equal(researchHardCapReached({ ...base, coding: false }), false);
  });

  it('failure signatures ignore timings but keep different failures apart', () => {
    const a = failureSignature('npm test', 'exit 1\nTests: 1 failed, 4 passed in 1.23s');
    const b = failureSignature('npm test', 'exit 1\nTests: 1 failed, 4 passed in 9.87s');
    const c = failureSignature('npm test', 'exit 1\nTests: 2 failed, 3 passed in 1.23s');
    // Counts normalize too, so a/b match; the wording is what differs.
    assert.equal(a, b);
    assert.equal(failureSignature('npm test', 'exit 1\nError: expected saved item'),
      failureSignature('npm test', 'exit 1\nError: expected saved item'));
    assert.notEqual(a, failureSignature('npm test', 'exit 1\nError: expected saved item'));
    assert.notEqual(a, failureSignature('node other.js', 'exit 1\nTests: 1 failed, 4 passed in 1.23s'));
    void c;
  });

  it('failure repeats reset on a write between runs', () => {
    let state = nextFailureRepeat(null, 'sig', false);
    assert.equal(state.count, 1);
    state = nextFailureRepeat(state, 'sig', false);
    assert.equal(state.count, 2);
    state = nextFailureRepeat(state, 'sig', true);
    assert.equal(state.count, 1, 'an edit between runs is debugging, not grinding');
    state = nextFailureRepeat(state, 'other', false);
    assert.equal(state.count, 1);
  });

  it('repeated failure nudges once, then stops', () => {
    assert.equal(repeatedFailureDecision({ count: 2 }), null);
    assert.equal(repeatedFailureDecision({ count: 3 }), 'nudge');
    assert.equal(repeatedFailureDecision({ count: 4, nudged: true }), null);
    assert.equal(repeatedFailureDecision({ count: 5, nudged: true }), 'stop');
  });

  it('finish-nudge budget is per gate and finite', () => {
    const budget = createFinishNudgeBudget();
    assert.equal(budget.claim('one'), true);
    assert.equal(budget.claim('one'), true);
    assert.equal(budget.claim('one'), false, 'one gate cannot spend past its own cap');
    assert.equal(budget.claim('two'), true, 'a second gate keeps its own repair budget');
    assert.equal(budget.used, 3);
    const shared = createFinishNudgeBudget(4, 2);
    assert.equal(shared.claim('a'), true);
    assert.equal(shared.claim('a'), true);
    assert.equal(shared.claim('b'), true);
    assert.equal(shared.claim('b'), true);
    assert.equal(shared.claim('c'), false, 'the overall safety cap still binds');
    assert.equal(shared.used, 4);
    const total = createFinishNudgeBudget();
    for (let i = 0; i < MAX_FINISH_NUDGES / 2; i++) {
      assert.equal(total.claim('g' + i), true);
      assert.equal(total.claim('g' + i), true);
      assert.equal(total.claim('g' + i), false, 'each gate is capped at its own allowance');
    }
    assert.equal(total.claim('extra-gate'), false, 'the overall safety cap stops new gates');
    assert.equal(total.used, MAX_FINISH_NUDGES);
  });
});

describe('natural stop in the turn loop', () => {
  it('finishes verified when the model grinds past done without re-reading', async () => {
    // The old streak counted read-only calls only, so re-running the
    // passing check and ticking todos reset it forever.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-natural-grind-'));
    const metrics = {};
    let calls = 0;
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({
        scripts: { test: `node -e "require('assert'); console.log('Tests: 4 passed, 4 total')"` },
      }));
      const replies = [
        call('write_file', { path: 'todo.js', content: 'export const remove = () => true;' }),
        call('run_tests'),
        call('run_tests'),
        call('todo_write', { items: [{ content: 'Write todo.js', status: 'completed' }] }),
        call('run_tests'),
        call('todo_write', { items: [{ content: 'Write todo.js', status: 'completed' }] }),
        call('run_tests'),
        call('run_tests'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Add a remove command to the todo CLI' }],
        null, root,
        async () => { calls++; return replies.shift() ?? plainAnswer('Stopped.'); }, {}, {
          maxSteps: 20, autoContinue: false, metrics, verify: { enabled: false },
          toolRunner: realTools,
        },
      ));
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.match(out ?? '', /project check passed/i);
      assert.ok(calls <= 7, `stopped naturally in ${calls} calls, not grinding`);
      assert.ok(lines.some((line) => line.includes('steps changed nothing; asking for the final summary')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('concludes verified when the step budget dies after the check passed', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-natural-budget-'));
    const metrics = {};
    let calls = 0;
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({
        scripts: { test: `node -e "require('assert'); console.log('Tests: 4 passed, 4 total')"` },
      }));
      const replies = [
        call('write_file', { path: 'todo.js', content: 'export const remove = () => true;' }),
        call('run_tests'),
        call('read_file', { path: 'todo.js' }),
        call('list_dir', { path: '.' }),
        call('read_file', { path: 'todo.js' }),
        call('grep', { pattern: 'remove', path: '.' }),
      ];
      const { out } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Add a remove command to the todo CLI' }],
        null, root,
        async () => { calls++; return replies.shift() ?? plainAnswer('Stopped.'); }, {}, {
          maxSteps: 6, autoContinue: false, metrics, verify: { enabled: false },
          toolRunner: realTools,
        },
      ));
      assert.equal(calls, 5);
      assert.equal(metrics.stopReason, 'verified_answer', 'not step_budget: the work already verified');
      assert.match(out ?? '', /project check passed/i);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('does not conclude verified while the named output file is unwritten', async () => {
    // Same shape as the budget test above, but the request also asked
    // for report.md and it was never written: the passing check proves
    // the code part only, so the budget stop stays an honest pause
    // with the checkpoint kept instead of a Done that clears it.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-natural-output-'));
    const metrics = {};
    let calls = 0;
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({
        scripts: { test: `node -e "require('assert'); console.log('Tests: 4 passed, 4 total')"` },
      }));
      const replies = [
        call('write_file', { path: 'todo.js', content: 'export const remove = () => true;' }),
        call('run_tests'),
        call('read_file', { path: 'todo.js' }),
        call('list_dir', { path: '.' }),
        call('read_file', { path: 'todo.js' }),
        call('grep', { pattern: 'remove', path: '.' }),
      ];
      const { out } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Add a remove command to the todo CLI and save the summary as report.md' }],
        null, root,
        async () => { calls++; return replies.shift() ?? plainAnswer('Stopped.'); }, {}, {
          maxSteps: 6, autoContinue: false, metrics, verify: { enabled: false },
          toolRunner: realTools,
        },
      ));
      assert.equal(calls, 6);
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'step_budget', 'not verified_answer: report.md was never saved');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('stops honestly when research never turns into writing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-natural-research-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Build a script using the CoinGecko API to report the BTC price' }],
        null, root,
        async () => {
          calls++;
          return calls % 2
            ? call('web_search', { query: `coingecko api docs ${calls}` })
            : call('fetch_url', { url: `https://example.com/docs/${calls}` });
        }, {}, {
          maxSteps: 40, autoContinue: false, metrics, verify: { enabled: false }, qualityGates: true,
          toolRunner: async (name) => name === 'web_search'
            ? 'Search results for coingecko api docs'
            : 'HTTP 200 https://example.com/docs\nCoinGecko API documentation text.',
        },
      ));
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'research_without_writing');
      assert.equal(calls, 16, 'hard cap at 16 research calls, not the full step budget');
      assert.ok(lines.some((line) => line.includes('research calls ran with no file written')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('nudges then stops on the same failing check with no edit between runs', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-natural-failure-'));
    const metrics = {};
    let calls = 0;
    try {
      const replies = [
        call('write_file', { path: 'check.test.js', content: "console.log('Tests: 1 failed, 1 total');\nprocess.exit(1);\n" }),
        call('bash', { command: 'node check.test.js' }),
        call('read_file', { path: 'check.test.js' }),
        call('bash', { command: 'node check.test.js' }),
        call('read_file', { path: 'check.test.js' }),
        call('bash', { command: 'node check.test.js' }),
        call('read_file', { path: 'check.test.js' }),
        call('bash', { command: 'node check.test.js' }),
        call('read_file', { path: 'check.test.js' }),
        call('bash', { command: 'node check.test.js' }),
        plainAnswer('Stopped.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix the failing check in check.test.js' }],
        null, root,
        async () => { calls++; return replies.shift() ?? plainAnswer('Stopped.'); }, {}, {
          maxSteps: 30, autoContinue: false, metrics, verify: { enabled: false },
          toolRunner: realTools,
        },
      ));
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'repeated_tool_call');
      assert.ok(lines.some((line) => /already failed, and no non-empty diff/.test(line)), 'repeat was blocked with the exact stderr tail');
      assert.equal(calls <= 10, true, `stopped in ${calls} calls`);
      assert.ok(calls <= 10, `stopped in ${calls} calls`);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('stacked finish gates each get bounded repairs and conclude honestly', async () => {
    // Retry, simulation, research, verify, todo, continuation and
    // output gates each want nudges on this finish; together they
    // must not chain past the shared budget.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-natural-gates-'));
    const metrics = {};
    let calls = 0;
    try {
      const simulated = '// simulated price\nconsole.log(97412);\n';
      const fakeKey = 'const key = "cg-demo-1234567890abcdef";\n' +
        'fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd", { headers: { "x-cg-demo-api-key": key } });\n';
      const keyless = 'fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd")\n' +
        '  .then((r) => r.json()).then((d) => console.log(d.bitcoin.usd));\n';
      const replies = [
        call('todo_write', { items: [
          { content: 'Write price.js', status: 'pending' },
          { content: 'Run it', status: 'pending' },
        ] }),
        call('write_file', { path: 'other.js', content: simulated }),
        // A clean failure: sets the retry gate without latching blocked
        // (an "Error:" line would disarm every quality gate).
        call('bash', { command: 'node -e "process.exit(3)"' }),
        plainAnswer('Done.'), // retry-different-approach nudge
        plainAnswer('Done.'), // simulation nudge 1
        call('write_file', { path: 'other.js', content: simulated + '// still fake\n' }),
        plainAnswer('Done.'), // simulation nudge 2
        call('write_file', { path: 'other.js', content: fakeKey }),
        plainAnswer('Done.'), // research nudge 1 (key in source)
        call('write_file', { path: 'other.js', content: fakeKey + '// key still here\n' }),
        plainAnswer('Done.'), // research nudge 2
        call('web_search', { query: 'coingecko api simple price docs' }),
        call('fetch_url', { url: 'https://docs.coingecko.com/reference/simple-price' }),
        call('write_file', { path: 'other.js', content: keyless }),
        plainAnswer('Done.'), // verify-before-finish nudge
        plainAnswer('Done.'), // todo nudge 1
        plainAnswer('Done.'), // todo nudge 2, budget now spent
        call('todo_write', { items: [
          { content: 'Write price.js', status: 'completed' },
          { content: 'Run it', status: 'completed' },
        ] }),
        plainAnswer('Done.'), // continuation + output gates want nudges; budget denies both
        plainAnswer('Done.'),
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Build a script using the CoinGecko API and save it as price.js' }],
        null, root,
        async () => { calls++; return replies.shift() ?? plainAnswer('Stopped.'); }, {}, {
          maxSteps: 30, autoContinue: false, metrics, verify: { enabled: false }, qualityGates: true,
          toolRunner: (name, args, ctx) => name === 'web_search'
            ? '1. CoinGecko API simple price docs\n   https://docs.coingecko.com/reference/simple-price'
            : name === 'fetch_url'
              ? 'HTTP 200 https://docs.coingecko.com/reference/simple-price\nSimple price endpoint documentation.'
              : realTools(name, args, ctx),
        },
      ));
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'output_file_unwritten');
      assert.ok(lines.some((line) => line.includes('price.js')),
        'the output gate still concluded with the missing artifact named');
      assert.ok(calls <= 24, `concluded in ${calls} calls`);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('gates and stale verification (overnight 2026-12-15)', () => {
  it('an excluded read in a parallel batch never reaches the tool runner', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-prefetch-gate-'));
    const metrics = {};
    const ran = [];
    try {
      const batch = {
        text: '',
        toolCalls: [
          { name: 'read_file', args: { path: 'a.txt' } },
          { name: 'read_file', args: { path: 'secrets/key.txt' } },
          { name: 'read_file', args: { path: 'b.txt' } },
        ],
        assistantMessage: { role: 'assistant', content: '' },
      };
      const replies = [batch, plainAnswer('Read what was allowed.')];
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Read a.txt, secrets/key.txt and b.txt and summarize them' },
      ];
      await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plainAnswer('Stopped.'), {}, {
          maxSteps: 10, autoContinue: false, metrics, verify: { enabled: false },
          projectConfig: { excluded_paths: ['secrets'] },
          toolRunner: async (name, args) => { ran.push(args.path); return `contents of ${args.path}`; },
        },
      ));
      assert.deepEqual(ran.sort(), ['a.txt', 'b.txt'],
        'the excluded read was gated, not prefetched');
      assert.ok(messages.some((m) => /excluded by/.test(String(m.content ?? ''))),
        'the model was told why the excluded read did not run');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('deliverable + passing check concludes immediately; no stale edit after the pass', async () => {
    // Live battery 2026-12-18 cases 3/6: deliverables present +
    // check passed concludes verified at that step. The old shape
    // (edit after the pass, then re-check final bytes) cannot occur
    // because the turn is already done; the edit reply never runs.
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-stale-verify-'));
    const metrics = {};
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({
        scripts: { test: `node -e "require('assert'); console.log('Tests: 4 passed, 4 total')"` },
      }));
      const replies = [
        call('write_file', { path: 'todo.js', content: 'export const remove = () => true;' }),
        call('run_tests'),
        // Edit after the pass: the pass covered the old bytes only.
        call('write_file', { path: 'todo.js', content: 'export const remove = () => false;' }),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
        plainAnswer('Done.'),
      ];
      await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Add a remove command to the todo CLI in todo.js' }],
        null, root,
        async () => replies.shift() ?? plainAnswer('Done.'), {}, {
          maxSteps: 30, autoContinue: false, metrics, verify: { enabled: false },
          toolRunner: realTools,
        },
      ));
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.ok((metrics.summaryChecks ?? []).some((c) => c.command === 'npm test' && c.status === 'passed'),
        `passing check recorded: ${JSON.stringify(metrics.summaryChecks)}`);
      // The post-pass edit never ran: the verified bytes are final.
      assert.match(await readFile(path.join(root, 'todo.js'), 'utf8'), /return true|=> true/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('no-write thrash guard (overnight 2026-12-16)', () => {
  it('nudges, escalates, then stops; exemptions hold', () => {
    assert.equal(noWriteDecision({ streak: 7, coding: true }), null);
    assert.equal(noWriteDecision({ streak: 8, coding: true }), 'nudge');
    assert.equal(noWriteDecision({ streak: 11, coding: true, nudged: true }), null);
    assert.equal(noWriteDecision({ streak: 12, coding: true, nudged: true }), 'escalate');
    assert.equal(noWriteDecision({ streak: 19, coding: true, nudged: true, escalated: true }), null);
    assert.equal(noWriteDecision({ streak: 20, coding: true, nudged: true, escalated: true }), 'stop');
    assert.equal(noWriteDecision({ streak: 40, coding: false }), null);
    assert.equal(noWriteDecision({ streak: 40, coding: true, recon: true }), null);
    assert.equal(noWriteDecision({ streak: 40, coding: true, outputFile: 'report.md' }), null);
    assert.equal(noWriteDecision({ streak: 40, coding: true, blocked: true }), null);
    assert.match(noWriteNote({ streak: 12 }), /Nothing has been written yet/);
    assert.match(noWriteNote({ streak: 18, escalated: true, changedSize: 2 }), /changed files earlier/);
  });

  it('stops varied exploration that never writes, well before the budget', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-natural-nowrite-'));
    const metrics = {};
    let calls = 0;
    try {
      await writeFile(path.join(root, 'todo.js'), 'export const list = () => [];\n');
      const { out, lines } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Add a remove command to the todo CLI in todo.js' }],
        null, root,
        async () => {
          calls++;
          // Varied calls: the identical-call loop detector cannot see this.
          return calls % 3 === 0
            ? call('grep', { pattern: `remove${calls}`, path: '.' })
            : calls % 3 === 1
              ? call('read_file', { path: 'todo.js' })
              : call('list_dir', { path: '.' });
        }, {}, {
          maxSteps: 40, autoContinue: false, metrics, verify: { enabled: false }, qualityGates: true,
          toolRunner: realTools,
        },
      ));
      assert.equal(out, null);
      // Loop breaker (2026-12-18) sees the A-B-C exploration cycle
      // and stops it honestly before the 20-step no-write cap.
      assert.equal(metrics.stopReason, 'loop_detected');
      assert.ok(calls < 20, `stopped at ${calls} calls, before the no-write cap and 40-step budget`);
      assert.ok(lines.some((line) => line.includes('[looping]')));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

it('spec gates keep reserved nudges after the shared budget is spent', () => {
  const budget = createFinishNudgeBudget(2);
  assert.equal(budget.claim('a'), true);
  assert.equal(budget.claim('a'), true);
  assert.equal(budget.claim('a'), false);
  assert.equal(budget.claim('b'), false, 'overall cap is spent');
  // Correctness gates still fire: each spec gate has its own cap; the
  // reserved pool is 4 claims total, then hard stop.
  assert.equal(budget.claimSpec('files'), true);
  assert.equal(budget.claimSpec('files'), true);
  assert.equal(budget.claimSpec('files'), false);
  assert.equal(budget.claimSpec('literals'), true);
  assert.equal(budget.claimSpec('drift'), true);
  assert.equal(budget.claimSpec('other'), false);
  assert.equal(budget.used, 2, 'normal claims stop at the overall cap');
  assert.equal(budget.specUsed, 4, 'spec claims keep their reserved pool');
  const fresh = createFinishNudgeBudget(2);
  assert.equal(fresh.claimSpec('files'), true);
  assert.equal(fresh.used, 1);
});
