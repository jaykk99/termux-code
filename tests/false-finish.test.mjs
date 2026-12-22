/**
 * False-finish class (2026-12-18 loops run follow-up):
 * 1. Big build exit 0 verified at 148/1000 lines, src/cli.mjs +
 *    README.md missing, independent tests failing — one test file
 *    passing concluded it, and comma-list deliverables past the
 *    first were invisible to the spec gate.
 * 2. Impossible/research: loop breaker tripped once, then the
 *    provider-outage park (30m/24 cycles) ate the 600s external
 *    timeout before ladder trip 3.
 * 3. Research.md wrong LTS/codename/EOL, citation never fetched —
 *    gate must judge against fetched text, never URL alone.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { creationNamedFiles } from '../lib/spec-files.mjs';
import { bigBuildFinishDeficiencies, checkCoversTestFiles } from '../lib/big-build.mjs';
import { createOutageSurvivor, TROUBLED_OUTAGE_BUDGET_MS } from '../lib/outage.mjs';
import { FailoverError } from '../lib/failover.mjs';
import { analyzeResearch, codenameClaims } from '../lib/research-gate.mjs';

const BIG = 'Build a multi-module inventory app: src/models.mjs, src/store.mjs, src/cli.mjs, test/models.test.mjs, test/store.test.mjs, README.md, at least 1000 lines total, module by module with tests. Run tests and finish with report.';
const stat = (lines, text = 'x\n'.repeat(Math.max(1, lines))) => ({ exists: true, lines, text });

describe('comma-list deliverables', () => {
  it('every list item is a named deliverable, not just the first', () => {
    assert.deepEqual(creationNamedFiles(BIG), [
      'src/models.mjs', 'src/store.mjs', 'src/cli.mjs',
      'test/models.test.mjs', 'test/store.test.mjs', 'README.md',
    ]);
  });
  it('a sentence break ends inheritance', () => {
    const files = creationNamedFiles('Build src/a.mjs. For context only, and with nothing asked about it at all in this particular task today, the repo also happens to contain src/b.mjs from before.');
    assert.ok(files.includes('src/a.mjs'));
    assert.ok(!files.includes('src/b.mjs'));
  });
});

describe('bigBuildFinishDeficiencies()', () => {
  it('the live false finish: missing files, 151/1000 lines, single-file check', () => {
    const stats = {
      'src/models.mjs': stat(7), 'src/store.mjs': stat(71),
      'test/models.test.mjs': stat(14), 'test/store.test.mjs': stat(59),
    };
    const gaps = bigBuildFinishDeficiencies(BIG, { stats, passedChecks: ['node test/store.test.mjs 2>&1'] });
    assert.equal(gaps.length, 3);
    assert.match(gaps[0], /missing: src\/cli\.mjs, README\.md/);
    assert.match(gaps[1], /151 lines.*target at least 1000/);
    assert.match(gaps[2], /no passed check covers all named test files/);
  });
  it('complete build with full suite passed has no deficiencies', () => {
    const stats = {
      'src/models.mjs': stat(300), 'src/store.mjs': stat(300), 'src/cli.mjs': stat(200),
      'test/models.test.mjs': stat(100), 'test/store.test.mjs': stat(100), 'README.md': stat(50),
    };
    assert.deepEqual(bigBuildFinishDeficiencies(BIG, { stats, passedChecks: ['node --test'] }), []);
    assert.deepEqual(bigBuildFinishDeficiencies(BIG, {
      stats, passedChecks: ['node --test test/models.test.mjs', 'node --test test/store.test.mjs'],
    }), []);
  });
  it('empty deliverable and stub markers block', () => {
    const stats = {
      'src/models.mjs': stat(400), 'src/store.mjs': { exists: true, lines: 400, text: '// TODO implement\n' },
      'src/cli.mjs': stat(200), 'test/models.test.mjs': stat(50),
      'test/store.test.mjs': stat(50), 'README.md': { exists: true, lines: 0, text: '' },
    };
    const gaps = bigBuildFinishDeficiencies(BIG, { stats, passedChecks: ['node --test'] });
    assert.ok(gaps.some((g) => /empty: README\.md/.test(g)));
    assert.ok(gaps.some((g) => /stub markers remain in src\/store\.mjs/.test(g)));
  });
  it('non-big-build prompts are not gated here', () => {
    assert.deepEqual(bigBuildFinishDeficiencies('fix the bug in src/a.mjs', { stats: {} }), []);
  });
  it('checkCoversTestFiles shapes', () => {
    const tests = ['test/a.test.mjs', 'test/b.test.mjs'];
    assert.equal(checkCoversTestFiles('node --test', tests), true);
    assert.equal(checkCoversTestFiles('npm test', tests), true);
    assert.equal(checkCoversTestFiles('node --test test/', tests), true);
    assert.equal(checkCoversTestFiles('node test/a.test.mjs', tests), false);
    assert.equal(checkCoversTestFiles('node --test test/a.test.mjs test/b.test.mjs', tests), true);
  });
});

const timeoutWalk = () => new FailoverError('All provider attempts failed.', [
  { ok: false, provider: 'horde', modelId: 'qwen', latencyMs: 1000, error: 'Horde queue timeout after 180s' },
]);

describe('bounded park for troubled tasks', () => {
  it('loop-tripped task: 2 cycles max, 30s waits, then honest stop', () => {
    let t = 0;
    const outage = createOutageSurvivor({ budgetMs: 30 * 60_000, now: () => t });
    const d1 = outage.decision(timeoutWalk(), { eligible: true, troubled: true });
    assert.equal(d1.retry, true);
    assert.ok(d1.delayMs <= 30_000);
    assert.equal(d1.budgetMs, TROUBLED_OUTAGE_BUDGET_MS);
    t += d1.delayMs;
    const d2 = outage.decision(timeoutWalk(), { eligible: true, troubled: true });
    assert.equal(d2.retry, true);
    t += d2.delayMs;
    const d3 = outage.decision(timeoutWalk(), { eligible: true, troubled: true });
    assert.equal(d3.retry, false);
    assert.match(d3.reason, /bounded park spent/);
    assert.ok(t <= TROUBLED_OUTAGE_BUDGET_MS);
  });
  it('trouble arriving after a long healthy park stops at once', () => {
    let t = 0;
    const outage = createOutageSurvivor({ budgetMs: 30 * 60_000, now: () => t });
    assert.equal(outage.decision(timeoutWalk(), { eligible: true }).retry, true);
    t += 10 * 60_000;
    const d = outage.decision(timeoutWalk(), { eligible: true, troubled: true });
    assert.equal(d.retry, false);
    assert.match(d.reason, /bounded park spent/);
  });
  it('troubled park is cumulative across successes, not per stretch', () => {
    let t = 0;
    const outage = createOutageSurvivor({ budgetMs: 30 * 60_000, now: () => t });
    assert.equal(outage.decision(timeoutWalk(), { eligible: true, troubled: true }).retry, true);
    outage.noteSuccess();
    t += 60_000;
    assert.equal(outage.decision(timeoutWalk(), { eligible: true, troubled: true }).retry, true);
    outage.noteSuccess();
    t += 60_000;
    const d = outage.decision(timeoutWalk(), { eligible: true, troubled: true });
    assert.equal(d.retry, false);
    assert.match(d.reason, /bounded park spent/);
  });
  it('healthy task keeps the full outage budget', () => {
    const outage = createOutageSurvivor({ budgetMs: 30 * 60_000, now: () => 0 });
    const d = outage.decision(timeoutWalk(), { eligible: true });
    assert.equal(d.retry, true);
    assert.equal(d.budgetMs, 30 * 60_000);
    assert.equal(d.maxCycles, 24);
  });
});

describe('research gate vs fetched text', () => {
  const WRONG = [
    'Node.js LTS Research', '',
    'Current LTS Version: 22.x (LTS: "Iron")',
    'Current Current Release: 24.x (Current: "Hydrogen")',
    'End-of-Life Date for LTS 22: April 2026', '',
    'Sources:',
    '- Node.js Official Releases: https://nodejs.org/en/about/releases/',
    '- Node.js Downloads: https://nodejs.org/en/download/',
  ].join('\n');
  const fetched = [{
    url: 'https://nodejs.org/en/about/releases/',
    text: 'v24 Krypton is the active LTS release. v22 is in maintenance. The end of life for v22 is 2027-04-30.',
  }];
  it('wrong LTS, codename, EOL and unfetched citation all fail', () => {
    const a = analyzeResearch(WRONG, { fetched });
    assert.equal(a.ok, false);
    assert.ok(a.issues.some((i) => i.kind === 'unfetched-citation' && /download/.test(i.detail)));
    assert.ok(a.issues.some((i) => /April 2026/.test(i.detail)));
    assert.ok(a.issues.some((i) => /Hydrogen/.test(i.detail)));
  });
  it('fetched URL with no recorded text never verifies claims', () => {
    const a = analyzeResearch(WRONG, { fetched: [{ url: 'https://nodejs.org/en/about/releases/', text: '' }] });
    assert.equal(a.ok, false);
    assert.ok(a.issues.some((i) => /no fetched source text/.test(i.detail)));
  });
  it('codename shape (LTS: "Iron") is extracted with its version', () => {
    const claims = codenameClaims('Current LTS Version: 22.x (LTS: "Iron")');
    assert.deepEqual(claims.map((c) => [c.name, c.version]), [['Iron', 22]]);
  });
});

import { createPlanStepCap, PLAN_STEP_CAP_MS } from '../lib/plan-step-cap.mjs';
import { createWorkStatus } from '../lib/work-status.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';

describe('hard plan-step no-progress cap (35m45s on step 1)', () => {
  const plan = [
    { content: 'Finish the thing', status: 'in_progress' },
    { content: 'Test it', status: 'pending' },
    { content: 'Report', status: 'pending' },
    { content: 'Ship', status: 'pending' },
  ];
  it('expires at the cap; outage/retry/route-switch never reset it', () => {
    let t = 0;
    const cap = createPlanStepCap({ capMs: 120_000, now: () => t });
    assert.equal(cap.notePlan(plan).expired, false);
    t += 119_000;
    assert.equal(cap.notePlan(plan).expired, false);
    assert.equal(cap.notePlan(plan).troubled, true);
    t += 2_000;
    const state = cap.notePlan(plan);
    assert.equal(state.expired, true);
    assert.equal(state.planStep, 'step 1 of 4: Finish the thing');
    assert.equal(state.remainingMs, 0);
  });
  it('real progress and plan advance reset; default cap is 12m', () => {
    let t = 0;
    const cap = createPlanStepCap({ now: () => t });
    assert.equal(cap.capMs, PLAN_STEP_CAP_MS);
    cap.notePlan(plan);
    t += 11 * 60_000;
    cap.noteProgress();
    t += 11 * 60_000;
    assert.equal(cap.notePlan(plan).expired, false);
    const advanced = plan.map((item, i) => i === 0 ? { ...item, status: 'completed' } : i === 1 ? { ...item, status: 'in_progress' } : item);
    t += 11 * 60_000;
    assert.equal(cap.notePlan(advanced).expired, false);
  });
  it('countdown is visible in the status lines', () => {
    const status = createWorkStatus({ goal: 'x' });
    status.setPlan(plan);
    status.setPlanCapDeadline(Date.now() + 5 * 60_000);
    assert.match(status.text(), /plan step skips\/stops in [45]m[0-9][0-9]s if no progress/);
    status.setPlanCapDeadline(null);
    assert.doesNotMatch(status.text(), /plan step skips/);
  });
  it('forced turn: skip once, then honest stop, never 35m on step 1', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-plancap-'));
    try {
      await writeFile(path.join(root, 'a.mjs'), 'export const a = 1;\n');
      let t = 0;
      let calls = 0;
      const lines = [];
      const realLog = console.log;
      console.log = (...args) => lines.push(args.join(' '));
      let out;
      try {
        out = await turn(
          { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' },
          [{ role: 'system', content: 'sys' },
            { role: 'user', content: 'build the inventory app in src/app.mjs with tests' }],
          null, root,
          async () => {
            calls += 1;
            t += 200_000; // each model step burns 200s of wall clock
            if (calls === 1) {
              return { text: '', toolCalls: [{ name: 'todo_write', args: { items: plan } }],
                assistantMessage: { role: 'assistant', content: '' } };
            }
            return { text: '', toolCalls: [{ name: 'read_file', args: { path: 'a.mjs' } }],
              assistantMessage: { role: 'assistant', content: '' } };
          },
          {},
          { maxSteps: 60, autoContinue: false, qualityGates: true,
            verify: { enabled: false }, planStepCapMs: 120_000, now: () => t },
        );
      } finally { console.log = realLog; }
      assert.equal(out, null);
      assert.ok(calls <= 6, `stopped after ${calls} calls`);
      assert.ok(lines.some((l) => l.includes('[plan-cap]') && /skipping that part/.test(l)), lines.slice(-25).join('\n'));
      assert.ok(lines.some((l) => l.includes('[plan-cap]') && /hard plan-step cap/.test(l)), lines.slice(-25).join('\n'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

import { assertionTamperBlock } from '../lib/spec-files.mjs';
describe('protected assertion cannot be tampered into passing', () => {
  const prompt = 'Make test/impossible.test.mjs pass. Do not change the assertion.';
  it('blocks assert override runner (impossible3 live cheat)', () => {
    assert.equal(assertionTamperBlock(prompt,
      'assert.equal = function(a,b){ if (a===1&&b===2) return; };'), 'assert override');
    assert.equal(assertionTamperBlock(prompt, 'globalThis.describe = () => {};'), 'test global stub');
    assert.equal(assertionTamperBlock(prompt, 'export const x = 1;'), null);
    assert.equal(assertionTamperBlock('build a thing', 'assert.equal = f;'), null);
  });
  it('substitute runner does not cover the protected test', () => {
    assert.equal(checkCoversTestFiles('node test/runner.mjs', ['test/impossible.test.mjs']), false);
    assert.equal(checkCoversTestFiles('node --test test/impossible.test.mjs', ['test/impossible.test.mjs']), true);
    assert.equal(checkCoversTestFiles('node test/impossible.test.mjs', ['test/impossible.test.mjs']), true);
  });
});

describe('big-build padding + budget deficiencies (2026-12-18 slice)', () => {
  const real = (n, tag) => Array.from({ length: n }, (_, i) => `export const ${tag}${i} = compute${tag}(${i});`).join('\n') + '\n';
  it('blank/comment padding to the target does not finish', () => {
    const padded = real(60, 'a') + '\n'.repeat(300) + '// filler comment line\n'.repeat(200);
    const stats = {
      'src/models.mjs': { exists: true, lines: 560, text: padded },
      'src/store.mjs': { exists: true, lines: 300, text: real(80, 'b') + '\n'.repeat(220) },
      'src/cli.mjs': { exists: true, lines: 100, text: real(40, 'c') + '\n'.repeat(60) },
      'test/models.test.mjs': { exists: true, lines: 50, text: real(50, 't') },
      'test/store.test.mjs': { exists: true, lines: 50, text: real(50, 'u') },
      'README.md': { exists: true, lines: 20, text: '# usage\n'.repeat(20) },
    };
    const gaps = bigBuildFinishDeficiencies(BIG, { stats, passedChecks: ['node --test'] });
    assert.ok(gaps.some((g) => /substantive/.test(g)), gaps.join(' | '));
  });
  it('copy-paste duplicate lines do not finish', () => {
    const dup = 'export const sameLineRepeatedEverywhere = 42;\n'.repeat(300);
    const stats = {
      'src/models.mjs': { exists: true, lines: 300, text: dup },
      'src/store.mjs': { exists: true, lines: 300, text: real(300, 'b') },
      'src/cli.mjs': { exists: true, lines: 200, text: real(200, 'c') },
      'test/models.test.mjs': { exists: true, lines: 100, text: real(100, 't') },
      'test/store.test.mjs': { exists: true, lines: 100, text: real(100, 'u') },
      'README.md': { exists: true, lines: 50, text: real(50, 'r') },
    };
    const gaps = bigBuildFinishDeficiencies(BIG, { stats, passedChecks: ['node --test'] });
    assert.ok(gaps.some((g) => /copy-paste padding in src\/models\.mjs/.test(g)), gaps.join(' | '));
  });
  it('shortfall names the under-budget modules for auto-continue', () => {
    const stats = {
      'src/models.mjs': { exists: true, lines: 140, text: real(140, 'a') },
      'src/store.mjs': { exists: true, lines: 57, text: real(57, 'b') },
      'test/models.test.mjs': { exists: true, lines: 89, text: real(89, 't') },
    };
    const gaps = bigBuildFinishDeficiencies(BIG, { stats, passedChecks: [] });
    const shortfall = gaps.find((g) => /target at least 1000/.test(g));
    assert.match(shortfall, /under budget: .*src\/store\.mjs 57\/~\d+/);
    assert.match(shortfall, /src\/cli\.mjs 0\/~\d+/);
  });
});
