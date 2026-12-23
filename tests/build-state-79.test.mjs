/**
 * Durable build-state resume at 79-module scale.
 *
 * A phone kill after 53 of 79 modules must not stop, repeat landed work, or
 * drift the plan count from build-state.json. The saved state is authoritative:
 * the resume line names the true landed/line/next/phase, resumed turns do not
 * ask for files already on disk, the remaining 26 modules land across slices,
 * and the run ends "Checked: 79 of 79 done, task complete and verified" with a
 * clean error scan.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { makeBuildState, writeBuildState, readBuildState, buildStateProgressLine } from '../lib/build-state.mjs';
import { countLines } from '../lib/large-write.mjs';
import { buildSelfReview } from '../lib/not-done.mjs';
import { readTaskCheckpoint } from '../lib/task-checkpoint.mjs';

const model = { id: 'fake-big79', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake' };

const sourceFiles = Array.from({ length: 52 }, (_, i) => `src/m${String(i + 1).padStart(2, '0')}.mjs`);
const docTitles = [
  'SETTLE.md',
  ...Array.from({ length: 25 }, (_, i) => `docs/${String(i + 1).padStart(2, '0')}-settlement-rule.md`),
];
const allFiles = [...sourceFiles, 'build.test.mjs', ...docTitles];
const prompt = `Build a complete settlement ledger toolkit with 79 modules. Create these 79 exact files: ${allFiles.join(', ')}. ` +
  'Each source module must contain real working code: a distinct exported ledger descriptor object and a distinct exported settlement calculation function for its number, not a stub or placeholder. ' +
  'build.test.mjs must import every source module and test each exported function with node:test and node:assert/strict. ' +
  'Each markdown module must contain real settlement policy prose, a procedure list and an example calculation for its topic, not a placeholder. ' +
  'Run node --test build.test.mjs and fix until it passes. Do not skip any module and do not restart modules already on disk.';

const sourceText = (i) => {
  const n = String(i).padStart(2, '0');
  return [
    `export const ledger${n} = { id: ${i}, name: 'ledger-rule-${n}', currency: 'CAD', version: 1 };`,
    `export function settle${n}(amount, rate = ${i + 2}) {`,
    `  const base = Number.isFinite(Number(amount)) ? Number(amount) : 0;`,
    `  const fee = Math.round(base * ${i} / 10000 * 100) / 100;`,
    `  return Math.round((base * rate + fee) * 100) / 100;`,
    '}',
    `export function explain${n}(amount) { return \`\${ledger${n}.name}: \${settle${n}(amount)} CAD\`; }`,
    '',
  ].join('\n');
};

const docText = (file, index) => {
  const title = file === 'SETTLE.md' ? 'Settlement Policy Overview' : `Settlement Rule ${String(index).padStart(2, '0')}`;
  const base = index + 11;
  return [
    `# ${title}`,
    '',
    `This module defines how a ledger batch is settled for rule ${index}. It records the gross amount, the applicable fee, the net payout and the audit line that must remain attached to the journal entry.`,
    '',
    '## Procedure',
    '',
    `1. Validate that the batch amount is a finite number and that rule ${index} applies to the account currency.`,
    `2. Calculate the fee at the configured rate, round the fee to cents, then calculate the net payout for rule ${index}.`,
    '3. Attach the rule name, currency and both amounts to the settlement journal entry.',
    '4. Reconcile the batch total against the sum of settled entries before posting the close.',
    '',
    '## Worked example',
    '',
    `A batch of ${base * 25} CAD under rule ${index} first books the fee, then posts the net payout as ${base * 25} * 1.${String(index).padStart(2, '0')} less the fee.`,
    'The close report keeps both the fee line and the payout line so the operator can audit the rounding.',
    '',
  ].join('\n');
};

const testText = () => [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "test('all 52 ledger modules calculate and explain settlements', async () => {",
  '  for (let i = 1; i <= 52; i++) {',
  "    const n = String(i).padStart(2, '0');",
  '    const mod = await import(`./src/m${n}.mjs`);',
  '    assert.equal(mod[`ledger${n}`].id, i);',
  '    assert.equal(typeof mod[`settle${n}`](i), "number");',
  '    assert.match(mod[`explain${n}`](i), new RegExp(`ledger-rule-${n}`));',
  '  }',
  '});',
  '',
].join('\n');

const contentFor = (file) => {
  if (file === 'build.test.mjs') return testText();
  if (docTitles.includes(file)) return docText(file, docTitles.indexOf(file));
  return sourceText(Number(/m(\d+)\.mjs$/.exec(file)?.[1] || 0));
};

const PLAN_53 = [...sourceFiles, 'build.test.mjs'];
const docsRemaining = docTitles;

async function seed53(root) {
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(path.join(root, 'docs'), { recursive: true });
  const landed = [];
  for (const file of PLAN_53) {
    const text = contentFor(file);
    await writeFile(path.join(root, file), text);
    landed.push({ path: file, lines: countLines(text) });
  }
  const state = makeBuildState({ prompt, plan: allFiles, landed, phase: 'planned' });
  await writeBuildState(root, state);
  const saved = await readBuildState(root);
  return { landed, saved };
}

function captureLog(fn) {
  const lines = [];
  const real = console.log;
  console.log = (...args) => lines.push(args.map(String).join(' '));
  return Promise.resolve().then(fn).then((result) => ({ result, lines, screen: lines.join('\n') }))
    .finally(() => { console.log = real; });
}

function replyFor(root, { followTarget = false, checkState } = {}) {
  return () => {
    if (followTarget) {
      const lastUser = [...(checkState.messages || [])].reverse().find((m) => m?.role === 'user');
      const target = /4\. Continue now with: (.+?)\. Do that first/.exec(String(lastUser?.content || ''))?.[1] || '';
      const named = /(?:Write\s+)?((?:docs\/)?[\w.-]+\.(?:mjs|md))/.exec(target)?.[1];
      if (named && allFiles.includes(named)) {
        return {
          text: '', toolCalls: [{ name: 'write_file', args: { path: named, content: contentFor(named) } }],
          assistantMessage: { role: 'assistant', content: '' },
        };
      }
    }
    const missing = allFiles.find((f) => !existsSync(path.join(root, f)));
    if (missing) {
      return {
        text: '', toolCalls: [{ name: 'write_file', args: { path: missing, content: contentFor(missing) } }],
        assistantMessage: { role: 'assistant', content: '' },
      };
    }
    if (!checkState?.ranCheck) {
      if (checkState) checkState.ranCheck = true;
      return {
        text: '', toolCalls: [{ name: 'run_tests', args: { command: 'node --test build.test.mjs' } }],
        assistantMessage: { role: 'assistant', content: '' },
      };
    }
    return {
      text: 'All 79 modules are written and node --test build.test.mjs passes.',
      toolCalls: [], assistantMessage: { role: 'assistant', content: 'All 79 modules are written and node --test build.test.mjs passes.' },
    };
  };
}

const baseAgent = (metrics, extra = {}) => ({
  metrics, qualityGates: true, verify: { enabled: false },
  toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
  ...extra,
});

describe('79-module durable build state resume', () => {
  it('progress line counts planned modules, ignores side files, and keeps saved lines', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-build79-line-'));
    try {
      const { landed } = await seed53(root);
      const state = await readBuildState(root);
      const expectedLines = landed.reduce((n, m) => n + m.lines, 0);
      assert.equal(state.next, 'SETTLE.md');
      assert.equal(state.phase, 'planned');
      assert.equal(state.plan.length, 79);
      assert.equal(state.landed.length, 53);
      const line = buildStateProgressLine(state);
      assert.match(line, new RegExp(`^Progress \\(not a completed result\\): 53/79 module\\(s\\) landed \\(${expectedLines} lines\\) · completion state: partial · next: SETTLE\\.md · phase: planned$`));
      // A side file on disk or in landed must not change the planned count.
      const withSide = makeBuildState({
        prompt, plan: allFiles,
        landed: [...landed, { path: 'scratch/notes.txt', lines: 999 }],
        phase: 'planned',
      });
      assert.equal(withSide.landed.length, 53);
      assert.equal(buildStateProgressLine(withSide), line);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('resumes 53/79 at SETTLE.md, lands the remaining 26 across slices, never repeats landed files, ends 79 of 79 verified with a clean error scan', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-build79-resume-'));
    try {
      const { landed, saved } = await seed53(root);
      const originalM01 = await readFile(path.join(root, 'src/m01.mjs'), 'utf8');
      const expectedLine = buildStateProgressLine(saved);
      assert.match(expectedLine, /^Progress \(not a completed result\): 53\/79 module\(s\) landed \(\d+ lines\) · completion state: partial · next: SETTLE\.md · phase: planned$/);
      const written = [];
      const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
      const checkState = { messages, ranCheck: false };
      const drive = replyFor(root, { followTarget: true, checkState });
      const baseReply = drive;
      let hostileRewrite = true;
      let meddleTodo = true;
      const trackedReply = () => {
        if (hostileRewrite) {
          hostileRewrite = false;
          return {
            text: '', toolCalls: [{ name: 'write_file', args: { path: 'src/m01.mjs', content: 'export const overwritten = true;\n' } }],
            assistantMessage: { role: 'assistant', content: '' },
          };
        }
        if (meddleTodo) {
          meddleTodo = false;
          return {
            text: '', toolCalls: [{ name: 'todo_write', args: { items: [{ content: 'Write docs/r01.md', status: 'completed' }] } }],
            assistantMessage: { role: 'assistant', content: '' },
          };
        }
        const r = baseReply();
        for (const c of r.toolCalls || []) {
          if (c.name === 'write_file') {
            const p = c.args.path;
            if (existsSync(path.join(root, p))) written.push({ path: p, existed: true });
            else written.push({ path: p, existed: false });
          }
        }
        return r;
      };
      const metrics = {};
      const { lines, screen } = await captureLog(() => turn(
        model, messages, null, root,
        async () => trackedReply(), {},
        baseAgent(metrics, { maxSteps: 2, maxAutoContinuations: 40, maxAutoContinuationsHard: 40 }),
      ));
      assert.ok(lines.some((l) => l.includes(`[build-state] Resuming from durable build state: ${expectedLine}.`)), screen.slice(0, 2000));
      assert.match(screen, /Held src\/m01\.mjs; already landed; write SETTLE\.md next\./);
      assert.match(screen, /53\/79 module\(s\) landed.*next: SETTLE\.md/);
      assert.equal(await readFile(path.join(root, 'src/m01.mjs'), 'utf8'), originalM01, 'a held rewrite leaves the landed file intact');
      const repeats = written.filter((w) => w.existed);
      assert.deepEqual(repeats, [], 'resume must not rewrite files already landed');
      const landedNow = written.filter((w) => !w.existed).map((w) => w.path).sort();
      assert.deepEqual(landedNow, [...docsRemaining].sort());
      assert.match(screen, /Checked: 79 of 79 done, task complete and verified/);
      assert.match(screen, /Done: all items verified/);
      const savedReport = await readFile(path.join(root, '.termux-code', 'last-report.md'), 'utf8');
      assert.match(savedReport, /Error scan: 0 errors found · 0 fixed by retry · 0 open · 0 harmless warnings\./);
      assert.match(savedReport, /Plan: 79\/79 done/);
      const finalState = await readBuildState(root);
      assert.equal(finalState.landed.length, 79);
      assert.equal(finalState.next, null);
      assert.equal(finalState.phase, 'verified');
      assert.match(buildStateProgressLine(finalState), /^Progress: 79\/79 module\(s\) landed \(\d+ lines\) · completion state: verified · next: verified · phase: verified$/);
      assert.match(screen, /Checked: 79 of 79 done, task complete and verified/);
      const files = await readdir(path.join(root, 'docs'));
      assert.equal(files.length, 25);
      assert.match(await readFile(path.join(root, 'SETTLE.md'), 'utf8'), /Settlement Policy Overview/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a fresh process after a 53-module first slice resumes the saved state and finishes all 79', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-build79-restart-'));
    try {
      const firstMessages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
      const firstMetrics = {};
      const first = await captureLog(() => turn(
        model, firstMessages, null, root,
        async () => replyFor(root, { checkState: { ranCheck: false } })(), {},
        baseAgent(firstMetrics, { maxSteps: 53, maxTurns: 53, maxAutoContinuations: 0, maxAutoContinuationsHard: 0 }),
      ));
      const mid = await readBuildState(root);
      assert.equal(mid.landed.length, 53);
      assert.equal(mid.plan.length, 79);
      assert.equal(mid.next, 'SETTLE.md');
      assert.equal(mid.phase, 'planned');
      assert.match(first.screen, /Checked: 53 of 79 done/);
      const midReview = buildSelfReview(firstMetrics, { originalPrompt: prompt });
      assert.match(midReview.line, /^Checked: 53 of 79 done, still missing Write SETTLE\.md/);
      const midCheckpoint = await readTaskCheckpoint(root);
      assert.equal(midCheckpoint?.plan?.length, 79);
      assert.equal(midCheckpoint?.plan?.filter((s) => s.done).length, 53);

      const secondMessages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
      const secondMetrics = {};
      const second = await captureLog(() => turn(
        model, secondMessages, null, root,
        async () => replyFor(root, { checkState: { ranCheck: false } })(), {},
        baseAgent(secondMetrics, { maxSteps: 40, maxAutoContinuations: 5, maxAutoContinuationsHard: 5 }),
      ));
      const resumeLine = buildStateProgressLine(mid);
      assert.ok(second.lines.some((l) => l.includes(`[build-state] Resuming from durable build state: ${resumeLine}.`)), second.screen.slice(0, 1500));
      assert.match(second.screen, /Checked: 79 of 79 done, task complete and verified/);
      assert.match(await readFile(path.join(root, '.termux-code', 'last-report.md'), 'utf8'), /Error scan: 0 errors found · 0 fixed by retry · 0 open · 0 harmless warnings\./);
      const finalState = await readBuildState(root);
      assert.equal(finalState.landed.length, 79);
      assert.equal(finalState.next, null);
      assert.equal(finalState.phase, 'verified');
      const finishedCheckpoint = await readTaskCheckpoint(root);
      if (finishedCheckpoint?.plan?.length) assert.equal(finishedCheckpoint.plan.filter((s) => s.done).length, 79);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
