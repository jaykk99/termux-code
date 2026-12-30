/**
 * Owner bug report 2026-12-23:
 *  1. plain not-done error lines: full path, full reason, one row per distinct
 *     problem, duplicates counted, no cut-off detail, no "and 9 more" wall;
 *  2. short plain replies, one or two lines, like texting;
 *  3. no promise lines, no false "Done" without a passed independent check;
 *     a multi-file build keeps landing files from durable state until done.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRunErrorLog, formatRunErrorSummary } from '../lib/run-errors.mjs';
import { formatOpenProblem, collapseOpenProblems, APP_ERROR_CODES } from '../lib/error-clarity.mjs';
import { buildSelfReview } from '../lib/not-done.mjs';
import { plainUpdateText, formatFinalReply, stripPromiseLines, hasDoneClaim, isPromiseLine } from '../lib/reply-guard.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { readBuildState } from '../lib/build-state.mjs';

describe('not-done error lines are whole, plain and collapsed', () => {
  it('repeated missing paths collapse to one row each with the full path and count', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-err-lines-'));
    try {
      const log = createRunErrorLog({ root, runId: 'paths-1' });
      const hintC = 'path not found: c/bin. Did you mean: bin/ or src/ (folder contains: bin, src, tests)';
      const hintD = 'path not found: d/bin. Did you mean: bin/ or docs/ (folder contains: bin, docs)';
      for (let i = 0; i < 6; i++) {
        log.observeToolCall({ name: 'list_dir', args: { path: 'c/bin' }, result: `Error: ${hintC}`, ok: false });
      }
      for (let i = 0; i < 5; i++) {
        log.observeToolCall({ name: 'list_dir', args: { path: 'd/bin' }, result: `Error: ${hintD}`, ok: false });
      }
      const summary = await log.write(root);
      assert.equal(summary.open.length, 2, 'two distinct real problems, not 11 repeated rows');
      const c = summary.open.find((e) => e.target === 'c/bin');
      const d = summary.open.find((e) => e.target === 'd/bin');
      assert.equal(c.count, 6);
      assert.equal(d.count, 5);
      assert.match(c.problem, /list_dir looked for path "c\/bin" inside the project folder/);
      assert.match(c.problem, /drive-letter path/);
      assert.match(c.problem, /bin\/\.\.\./);
      assert.match(c.problem, /Did you mean: bin\/ or src\//);
      assert.doesNotMatch(c.message, /app error in/i, 'a missing path is not an internal app bug');
      assert.doesNotMatch(c.message, /detail: module?/);

      const text = formatRunErrorSummary(summary);
      assert.match(text, /list_dir looked for path "c\/bin"/);
      assert.match(text, /list_dir looked for path "d\/bin"/);
      assert.match(text, /×6/);
      assert.match(text, /×5/);
      assert.doesNotMatch(text, /and \d+ more/);
      assert.doesNotMatch(text, /detail: modul/);
      assert.doesNotMatch(text, /app error in list_dir/);
      assert.ok(text.length < 2600, 'summary stays one compact block');

      const review = buildSelfReview({ runErrors: summary, summaryPlan: [], summaryFiles: [], summaryChecks: [] });
      assert.match(review.verdict, /^Not done: missing /);
      assert.match(review.verdict, /path "c\/bin"/);
      assert.match(review.verdict, /path "d\/bin"/);
      assert.doesNotMatch(review.verdict, /detail: modul/);
      assert.doesNotMatch(review.verdict, /and \d+ more/);
      assert.doesNotMatch(review.line, /task complete and verified/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('formatOpenProblem keeps the whole long path and reason without a 160-char cut', () => {
    const long = `data/exports/2026/12/very-long-folder-name/nested/deeper/module-with-a-long-real-name.json`;
    const line = formatOpenProblem({
      category: 'app_error', code: APP_ERROR_CODES.PATH, tool: 'read_file', target: long,
      message: `Error: path not found: ${long}. Did you mean: data/exports/2026/12/very-long-folder-name/nested/deeper/module-with-a-long-real-name.json.bak`,
    });
    assert.match(line, new RegExp(long.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(line, /Did you mean:/);
    assert.ok(line.length > 160);
  });
});

describe('replies are short, plain, with no promise or false done', () => {
  it('promise sentences are removed everywhere', () => {
    const out = stripPromiseLines('I fixed the parser. This will definitely work now. I promise it should work. Next I will run the tests.');
    assert.doesNotMatch(out, /will (?:definitely )?work|i promise|should work/i);
    assert.match(out, /I fixed the parser/);
    assert.equal(isPromiseLine('That should work now.'), true);
  });

  it('a plain update is one or two short simple lines, no markdown, no plan essay', () => {
    const essay = [
      '## Plan',
      'Here is my plan: first I will read the config, then I will update the parser, then I will run the full suite.',
      '- **Step 1:** I am going to inspect `src/parser.mjs` and restate the requirements in detail.',
      '- **Step 2:** I will rewrite the whole tokenizer and add tests for every branch of the grammar.',
      'Next I will run the tests and verify everything works. This will work for sure.',
      'Let me know if you need anything else.',
    ].join('\n');
    const out = plainUpdateText(essay);
    const lines = out.split('\n');
    assert.ok(lines.length >= 1 && lines.length <= 2, `got ${lines.length} lines: ${out}`);
    assert.ok(out.length <= 180, `too long: ${out.length}`);
    assert.doesNotMatch(out, /^#|\*\*|`|here is my plan|let me know|will (?:definitely )?work/i);
  });

  it('final reply without a passed check never says Done and names what is missing', () => {
    const raw = 'All done! This will work. The tests pass and the build is complete.\nI updated src/app.mjs.';
    const out = formatFinalReply(raw, { verified: false, missing: ['write README.md', 'run node --test'], task: true });
    assert.doesNotMatch(out, /all done|this will work|tests? pass|task (?:is )?complete|it works/i);
    assert.equal(hasDoneClaim(out), false);
    assert.match(out, /^Still missing: write README\.md; run node --test/m);
    assert.ok(out.split('\n').length <= 2, out);
  });

  it('final reply shows Done only when the independent check passed', () => {
    const out = formatFinalReply('Done: all tests pass and the build is complete.', { verified: true, missing: [], task: true });
    assert.match(out, /Done/);
    assert.ok(out.split('\n').length <= 2);
  });

  it('a plain update drops promise lines and keeps simple words', () => {
    const out = plainUpdateText('This will work. I am editing src/app.mjs now.\nAlso I will check the parser, then the routes, then the UI, then the build, then the tests, then the docs, and then everything should work.');
    assert.doesNotMatch(out, /will work|should work/i);
    assert.match(out, /editing src\/app\.mjs/);
    assert.ok(out.split('\n').length <= 2, out);
  });
});

const model = { id: 'fake-multi5', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake' };
const FILES = ['alpha.mjs', 'beta.mjs', 'gamma.mjs', 'delta.mjs', 'run.test.mjs'];
const prompt = `Create these 5 exact files: ${FILES.join(', ')}. ` +
  'Each source file exports a small working function with its own name. run.test.mjs imports all four and tests each function with node:test and node:assert/strict. Run node --test run.test.mjs and fix until it passes.';
const textFor = (f) => {
  if (f === 'run.test.mjs') return [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { alpha } from './alpha.mjs';",
    "import { beta } from './beta.mjs';",
    "import { gamma } from './gamma.mjs';",
    "import { delta } from './delta.mjs';",
    "test('all four modules work', () => {",
    '  assert.equal(alpha(2), 3);',
    '  assert.equal(beta(2), 4);',
    '  assert.equal(gamma(2), 5);',
    '  assert.equal(delta(2), 6);',
    '});',
    '',
  ].join('\n');
  const name = f.replace('.mjs', '');
  const add = { alpha: 1, beta: 2, gamma: 3, delta: 4 }[name];
  return `export function ${name}(n) { return Number(n) + ${add}; }\n`;
};
const baseAgent = (metrics, extra = {}) => ({
  metrics, qualityGates: true, verify: { enabled: false },
  toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
  ...extra,
});
function captureLog(fn) {
  const lines = [];
  const real = console.log;
  console.log = (...args) => lines.push(args.map(String).join(' '));
  return Promise.resolve().then(fn).then((result) => ({ result, lines, screen: lines.join('\n') }))
    .finally(() => { console.log = real; });
}

describe('multi-file build persists durable state and lands every file', () => {
  it('a 5-file named build without big-build size gets durable state, holds a landed rewrite on resume, and finishes verified', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-multi5-'));
    try {
      const messages1 = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
      const metrics1 = {};
      const first = await captureLog(() => turn(
        model, messages1, null, root,
        async () => {
          const missing = FILES.find((f) => !existsSync(path.join(root, f)));
          return { text: '', toolCalls: [{ name: 'write_file', args: { path: missing, content: textFor(missing) } }], assistantMessage: { role: 'assistant', content: '' } };
        }, {},
        baseAgent(metrics1, { maxSteps: 2, maxTurns: 2, maxAutoContinuations: 0, maxAutoContinuationsHard: 0 }),
      ));
      const mid = await readBuildState(root);
      assert.ok(mid, `durable build state must exist for a 5-file build\n${first.screen.slice(-1500)}`);
      assert.equal(mid.plan.length, 5);
      assert.equal(mid.landed.length, 2);
      assert.equal(mid.next, 'gamma.mjs');

      const alphaBefore = await readFile(path.join(root, 'alpha.mjs'), 'utf8');
      const messages2 = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
      const metrics2 = {};
      let ranCheck = false;
      let hostile = true;
      const written = [];
      const second = await captureLog(() => turn(
        model, messages2, null, root,
        async () => {
          if (hostile) {
            hostile = false;
            return { text: '', toolCalls: [{ name: 'write_file', args: { path: 'alpha.mjs', content: 'export const overwritten = true;\n' } }], assistantMessage: { role: 'assistant', content: '' } };
          }
          const missing = FILES.find((f) => !existsSync(path.join(root, f)));
          if (missing) {
            written.push(missing);
            return { text: '', toolCalls: [{ name: 'write_file', args: { path: missing, content: textFor(missing) } }], assistantMessage: { role: 'assistant', content: '' } };
          }
          if (!ranCheck) {
            ranCheck = true;
            return { text: '', toolCalls: [{ name: 'run_tests', args: { command: 'node --test run.test.mjs' } }], assistantMessage: { role: 'assistant', content: '' } };
          }
          return { text: 'All 5 files are written and node --test run.test.mjs passes.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'All 5 files are written and node --test run.test.mjs passes.' } };
        }, {},
        baseAgent(metrics2, { maxSteps: 20, maxTurns: 20, maxAutoContinuations: 5, maxAutoContinuationsHard: 5 }),
      ));
      assert.match(second.screen, /Resuming from durable build state/);
      assert.match(second.screen, /Held alpha\.mjs; already landed; write gamma\.mjs next\./);
      assert.equal(await readFile(path.join(root, 'alpha.mjs'), 'utf8'), alphaBefore, 'landed file stays intact');
      assert.deepEqual(written, ['gamma.mjs', 'delta.mjs', 'run.test.mjs']);
      assert.match(second.screen, /Checked: 5 of 5 done, task complete and verified/);
      const finalState = await readBuildState(root);
      assert.equal(finalState.landed.length, 5);
      assert.equal(finalState.next, null);
      assert.equal(finalState.phase, 'verified');
      for (const f of FILES) assert.equal(existsSync(path.join(root, f)), true, `${f} landed`);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
