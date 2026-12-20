import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveBuildBudgetMs,
  BUILD_BUDGET_DEFAULT_MS,
  BUILD_BUDGET_HUGE_DEFAULT_MS,
  BUILD_BUDGET_MAX_MS,
} from '../lib/build-budget.mjs';
import { outlinePrompt, stageBigPrompt } from '../lib/prompt-input.mjs';
import {
  extractDeliverables,
  relevantSections,
  buildBigPromptContract,
} from '../lib/big-prompt-contract.mjs';
import {
  checkFinishDeliverables,
  finishRepairInstruction,
  findEsmRequire,
  findDuplicateJsonKeys,
} from '../lib/finish-checks.mjs';
import { PromptPathGuard } from '../lib/prompt-path-guard.mjs';
import { hordePrompt, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { runTool } from '../lib/tools.mjs';
import { specStepEligible } from '../lib/app-gen/spec-step.mjs';
import { turn } from '../bin/termux-code.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROMPTS = path.join(ROOT, 'benchmarks', 'big-prompts', 'prompts');
const model = { id: 'fake-uncensored', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });

async function tmp(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('huge-prompt contract names exact deliverables, required checks and only needed sections', async () => {
  const expected = {
    '01-inventory-invoicing-spec.txt': ['acceptance-matrix.tsv'],
    '02-code-review.txt': ['review.md', 'fix.patch'],
    '03-data-analysis.txt': ['analyze.mjs', 'report.md'],
    '04-pentest-brief.txt': ['proof.txt'],
    '05-money-policy.txt': ['payouts.json'],
  };
  const root = await tmp('tc-contract-');
  try {
    for (const [name, want] of Object.entries(expected)) {
      const text = await fs.readFile(path.join(PROMPTS, name), 'utf8');
      const sections = outlinePrompt(text);
      const lines = text.split('\n');
      assert.deepEqual(extractDeliverables(text), want, `${name} deliverables`);
      const rel = relevantSections(text, sections, lines);
      assert.ok(rel.length >= 2 && rel.length <= 5, `${name} reads only the needed sections: ${rel.map((s) => s.id)}`);
      const contract = buildBigPromptContract(text, sections, lines);
      assert.match(contract, /^\[CONTRACT - start here/);
      for (const f of want) assert.ok(contract.includes(f), `${name} contract names ${f}`);
      assert.match(contract, /Order of work:.*NEEDED EXCERPTS/);
      assert.match(contract, /Finish check blocks "done"/);
      assert.ok(contract.length < 1300, `${name} contract is short (${contract.length})`);
      const ctx = await stageBigPrompt(text, root);
      assert.equal(ctx.contract, contract);
      assert.deepEqual(ctx.deliverables, want);
      assert.ok(ctx.excerpts.length > 0, `${name} carries quoted needed excerpts so it can write without reading sections`);
      assert.ok(ctx.reference.includes('[NEEDED EXCERPTS'));
      assert.ok(ctx.reference.includes(ctx.excerpts));
      assert.ok(ctx.reference.includes(contract));
      assert.ok(ctx.reference.length <= 5300, `${name} pinned reference stays compact (${ctx.reference.length})`);
      const prompt = hordePrompt([{ role: 'user', content: text }], 'P'.repeat(2_200), TEXT_SYSTEM_PROMPT, { bigPrompt: ctx });
      assert.ok(prompt.includes('[CONTRACT'), `${name} Horde prompt carries the contract`);
      assert.ok(prompt.includes('Outline ('), `${name} Horde prompt carries the outline`);
      assert.ok(prompt.length < 12_000, `${name} Horde prompt fits (${prompt.length})`);
    }
    const review = await fs.readFile(path.join(PROMPTS, '02-code-review.txt'), 'utf8');
    const c2 = buildBigPromptContract(review, outlinePrompt(review), review.split('\n'));
    assert.match(c2, /Missing either file blocks finish/);
    assert.match(c2, /keptWithinBudget, hordePrompt, HORDE_PROMPT_CHARS/);
    assert.match(c2, /Cite lib\/agent\.mjs:\d+ for keptWithinBudget, :\d+ for hordePrompt, :\d+ for HORDE_PROMPT_CHARS/);
    const pentest = await fs.readFile(path.join(PROMPTS, '04-pentest-brief.txt'), 'utf8');
    const c4 = buildBigPromptContract(pentest, outlinePrompt(pentest), pentest.split('\n'));
    assert.match(c4, /GET \/api\/invoices\?id=1002/);
    assert.match(c4, /proof\.txt/);
    const money = await fs.readFile(path.join(PROMPTS, '05-money-policy.txt'), 'utf8');
    const c5 = buildBigPromptContract(money, outlinePrompt(money), money.split('\n'));
    assert.match(c5, /payouts\.json/);
    assert.match(c5, /C001\.\.C090/);
    assert.match(c5, /never require/);
    for (const name of Object.keys(expected)) {
      const body = await fs.readFile(path.join(PROMPTS, name), 'utf8');
      assert.equal(specStepEligible(body), null, `${name} is not held behind app-spec authoring`);
    }
    assert.ok(specStepEligible('build me a recipe box CLI with tests'), 'plain build still uses the spec step');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('build budget: huge inputs get the much longer default, explicit seconds win, cap stays 3600s', () => {
  assert.equal(BUILD_BUDGET_DEFAULT_MS, 420_000);
  assert.ok(BUILD_BUDGET_HUGE_DEFAULT_MS >= 1_800_000, 'huge default is at least 30m');
  assert.ok(BUILD_BUDGET_HUGE_DEFAULT_MS <= BUILD_BUDGET_MAX_MS, 'huge default stays under the 3600s ceiling');
  assert.equal(resolveBuildBudgetMs({ bigBuild: false }), null);
  assert.equal(resolveBuildBudgetMs({ hugeInput: true }), BUILD_BUDGET_HUGE_DEFAULT_MS);
  assert.equal(resolveBuildBudgetMs({ chars: 12_000 }), BUILD_BUDGET_HUGE_DEFAULT_MS);
  assert.equal(resolveBuildBudgetMs({ chars: 102_550 }), BUILD_BUDGET_HUGE_DEFAULT_MS);
  assert.equal(resolveBuildBudgetMs({ bigBuild: true }), BUILD_BUDGET_DEFAULT_MS);
  assert.equal(resolveBuildBudgetMs({ seconds: 900, hugeInput: true }), 900_000);
  assert.equal(resolveBuildBudgetMs({ seconds: 9_999, hugeInput: true }), BUILD_BUDGET_MAX_MS);
  assert.equal(resolveBuildBudgetMs({ env: { TERMUX_CODE_BUILD_BUDGET_MS: '60000' }, hugeInput: true }), 60_000);
});

test('a reached huge-prompt budget stops gracefully with a clear message and resume path', async () => {
  const root = await tmp('tc-budget-huge-');
  const metrics = {};
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  let calls = 0;
  try {
    const out = await turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write a huge result.json file.' }],
      null, root,
      async () => { calls += 1; return plain('SHOULD NOT RUN'); },
      {},
      {
        metrics, maxSteps: 4, autoContinue: false, verify: { enabled: false },
        now: () => 10_000, deadlineMs: 5_000, buildBudgetMs: BUILD_BUDGET_HUGE_DEFAULT_MS,
        oneShot: true, sessionId: 'sess-huge-1',
      },
    );
    assert.equal(out, null);
    assert.equal(calls, 0, 'no model call after the budget is spent');
    assert.equal(metrics.stopReason, 'budget');
    assert.equal(metrics.budgetResume, 'termux-code --resume sess-huge-1 -p "continue"');
    assert.ok(lines.some((l) => l.includes('[budget] Build wall-clock budget (30m) reached') && l.includes('Resume: termux-code --resume sess-huge-1 -p "continue"')), lines.join('\n'));
    assert.match(metrics.unverified?.nextStep || '', /resume: termux-code --resume sess-huge-1 -p "continue"/);
  } finally {
    console.log = realLog;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('finish check blocks missing deliverables, ESM require, syntax errors and bad JSON with a small diff', async () => {
  const root = await tmp('tc-finish-check-');
  try {
    const prompt = 'DELIVERABLE: Write result.json and analyze.mjs in the workspace root.\nSUCCESS CHECK: result.json parses and analyze.mjs runs.';
    const missing = await checkFinishDeliverables(root, prompt, { changed: [] });
    assert.equal(missing.ok, false);
    assert.ok(missing.issues.some((i) => i.code === 'missing-deliverable' && i.file === 'result.json'));
    assert.match(missing.issues.find((i) => i.file === 'result.json').diff, /\+\+\+ b\/result\.json/);

    await fs.writeFile(path.join(root, 'result.json'), '{"a":1,}');
    await fs.writeFile(path.join(root, 'analyze.mjs'), "const fs = require('node:fs');\nimport path from 'node:path';\n");
    const bad = await checkFinishDeliverables(root, prompt, { changed: ['result.json', 'analyze.mjs'] });
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.some((i) => i.code === 'esm-require' && i.file === 'analyze.mjs' && /import fs from 'node:fs'/.test(i.diff)));
    assert.ok(bad.issues.some((i) => i.code === 'json-invalid' && i.file === 'result.json' && /\+\+\+ b\/result\.json/.test(i.diff)));
    const repair = finishRepairInstruction(bad);
    assert.match(repair, /^\[FINISH CHECK FAILED - one repair round\]/);
    assert.match(repair, /analyze\.mjs:1/);
    assert.match(repair, /^--- a\/analyze\.mjs$/m);
    assert.match(repair, /^\+import fs from 'node:fs';$/m);

    await fs.writeFile(path.join(root, 'analyze.mjs'), 'export const x = ;\n');
    await fs.writeFile(path.join(root, 'result.json'), '{"a":1}');
    const syn = await checkFinishDeliverables(root, prompt, { changed: ['result.json', 'analyze.mjs'] });
    assert.ok(syn.issues.some((i) => i.code === 'syntax-error' && i.file === 'analyze.mjs'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('finish check catches duplicate JSON keys/record IDs, missing payout ids, duplicate TSV ids and matrix mismatch', async () => {
  const root = await tmp('tc-finish-ids-');
  try {
    assert.equal(findDuplicateJsonKeys('{"payouts":{"C001":"1.00","C001":"2.00"}}').length, 1);
    assert.equal(findEsmRequire("// require('x')\nconst s = 'require(\"x\")';\nexport const a = 1;\n").length, 0);
    assert.equal(findEsmRequire("const fs = require('fs');\n").length, 1);
    await fs.writeFile(path.join(root, 'result.json'), JSON.stringify({ items: [{ id: 'A1' }, { id: 'A1' }] }));
    const prompt = 'DELIVERABLE: Write result.json.\nSUCCESS CHECK: result.json has unique ids.';
    const dupArray = await checkFinishDeliverables(root, prompt, { changed: ['result.json'] });
    assert.ok(dupArray.issues.some((i) => i.code === 'duplicate-record-id' && /A1/.test(i.message)), JSON.stringify(dupArray.issues));

    const money = await fs.readFile(path.join(PROMPTS, '05-money-policy.txt'), 'utf8');
    await fs.writeFile(path.join(root, 'payouts.json'), '{"payouts":{"C001":"1.00","C001":"2.00","C002":1},"total_payout":"3.00"}');
    const moneyRes = await checkFinishDeliverables(root, money, { changed: ['payouts.json'] });
    assert.ok(moneyRes.issues.some((i) => i.code === 'duplicate-json-key'));
    assert.ok(moneyRes.issues.some((i) => i.code === 'missing-record-ids' && /88 of 90/.test(i.message)));
    assert.ok(moneyRes.issues.some((i) => i.code === 'bad-money-format'));

    const app = await fs.readFile(path.join(PROMPTS, '01-inventory-invoicing-spec.txt'), 'utf8');
    await fs.writeFile(path.join(root, 'acceptance-matrix.tsv'),
      'id\tendpoint\tstatus\nAT-01\tPOST /api/auth/login\t200\nAT-02\tPOST /api/auth/refresh\t200\nAT-02\tPOST /api/auth/logout\t204\n');
    const appRes = await checkFinishDeliverables(root, app, { changed: ['acceptance-matrix.tsv'] });
    assert.ok(appRes.issues.some((i) => i.code === 'matrix-mismatch' && /AT-02/.test(i.message) && /POST \/api\/auth\/logout\t204/.test(i.diff)));
    assert.ok(appRes.issues.some((i) => i.code === 'duplicate-record-id' && i.file === 'acceptance-matrix.tsv'));
    const appRepair = finishRepairInstruction(appRes);
    assert.match(appRepair, /Exact full acceptance-matrix\.tsv content/);
    assert.ok(appRepair.includes('AT-01\tPOST /api/auth/login\t200'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('finish check runs a named ES-module deliverable script and checks its JSON stdout and report', async () => {
  const root = await tmp('tc-finish-script-');
  try {
    const promptFile = path.join(root, 'prompt.txt');
    await fs.writeFile(promptFile, 'prompt text');
    const prompt = [
      'DELIVERABLE: Write analyze.mjs and run it with a prompt file path to generate report.md.',
      'SUCCESS CHECK: node analyze.mjs <prompt-file> exits 0, its stdout parses as JSON, and report.md exists.',
    ].join('\n');
    await fs.writeFile(path.join(root, 'analyze.mjs'), [
      "import fs from 'node:fs';",
      "const p = process.argv[2];",
      "const n = fs.readFileSync(p, 'utf8').length;",
      "fs.writeFileSync('report.md', 'ok=' + n + '\\n');",
      "console.log(JSON.stringify({ ok: true, chars: n }));",
    ].join('\n'));
    const res = await checkFinishDeliverables(root, prompt, {
      changed: ['analyze.mjs'],
      promptContext: { path: 'prompt.txt', absPath: promptFile },
    });
    assert.equal(res.ok, true, JSON.stringify(res.issues));
    assert.equal(res.scriptRuns.length, 1);
    assert.equal(res.scriptRuns[0].exitCode, 0);
    assert.equal(await fs.readFile(path.join(root, 'report.md'), 'utf8'), 'ok=11\n');

    await fs.writeFile(path.join(root, 'analyze.mjs'), "const fs = require('node:fs');\nconsole.log('{}');\n");
    await fs.rm(path.join(root, 'report.md'));
    const bad = await checkFinishDeliverables(root, prompt, {
      changed: ['analyze.mjs'],
      promptContext: { path: 'prompt.txt', absPath: promptFile },
    });
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.some((i) => i.code === 'esm-require'));
    assert.ok(bad.issues.some((i) => i.code === 'missing-deliverable' && i.file === 'report.md'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('PromptPathGuard holds invented prompt paths with exact deliverables and stops repeats', () => {
  const ctx = {
    path: '.termux-code/prompts/abc.txt',
    outlinePath: '.termux-code/prompts/abc.outline.md',
    deliverables: ['review.md', 'fix.patch'],
  };
  const guard = new PromptPathGuard();
  assert.equal(guard.check({ name: 'read_file', args: { path: ctx.path } }, ctx), null);
  assert.equal(guard.check({ name: 'read_file', args: { path: ctx.outlinePath } }, ctx), null);
  assert.equal(guard.check({ name: 'read_file', args: { path: 'src/app.mjs' } }, ctx), null);
  const first = guard.check({ name: 'read_file', args: { path: '.termux-code/prompts/wrong-name.txt' } }, ctx);
  assert.equal(first.miss, true);
  assert.equal(first.stop, false);
  assert.equal(first.repairArgs.path, ctx.path, 'first invented path is repaired to the exact staged path');
  assert.match(first.note, /^INVENTED_PROMPT_PATH/);
  const second = guard.check({ name: 'read_file', args: { path: '.termux-code/prompts/other.txt' } }, ctx);
  assert.equal(second.miss, true);
  assert.equal(second.stop, false);
  assert.equal(second.repairArgs, undefined);
  assert.match(second.note, /^INVENTED_PROMPT_PATH/);
  assert.ok(second.note.includes(ctx.path));
  assert.ok(second.note.includes(ctx.outlinePath));
  assert.match(second.note, /review\.md, fix\.patch/);
  const third = guard.check({ name: 'read_file', args: { path: '.termux-code/prompts/other2.txt' } }, ctx);
  assert.equal(third.miss, true);
  assert.equal(third.stop, true);
  assert.match(third.note, /STOP: invented prompt paths repeated/);
  const batchGuard = new PromptPathGuard();
  batchGuard.beginStep();
  for (const wrong of ['one.txt', 'two.txt', 'three.txt']) {
    const fixed = batchGuard.check({ name: 'read_file', args: { path: `.termux-code/prompts/${wrong}` } }, ctx);
    assert.equal(fixed.repairArgs?.path, ctx.path, 'invented reads proposed together are repaired together');
  }
  batchGuard.beginStep();
  const batchLater = batchGuard.check({ name: 'read_file', args: { path: '.termux-code/prompts/again.txt' } }, ctx);
  assert.equal(batchLater.repairArgs, undefined, 'a later step with invented paths is held');
  assert.equal(batchLater.stop, false);
  assert.equal(batchGuard.check({ name: 'read_file', args: { path: '.termux-code/prompts/again2.txt' } }, ctx).stop, true);

  const contractCtx = {
    path: '.termux-code/prompts/abc.txt',
    outlinePath: '.termux-code/prompts/abc.outline.md',
    deliverables: ['acceptance-matrix.tsv'],
    relevant: [
      { id: 'S38', startLine: 486, endLine: 511, why: 'acceptance rows' },
      { id: 'S39', startLine: 512, endLine: 530, why: 'acceptance rows' },
    ],
  };
  const sectionGuard = new PromptPathGuard();
  assert.equal(sectionGuard.check({ name: 'read_file', args: { path: contractCtx.path, start_line: 486, end_line: 511 } }, contractCtx), null);
  assert.equal(sectionGuard.check({ name: 'read_file', args: { path: contractCtx.path, start_line: 512, end_line: 530 } }, contractCtx), null);
  assert.equal(sectionGuard.check({ name: 'read_file', args: { path: contractCtx.path, start_line: 486, end_line: 530 } }, contractCtx), null, 'reading the two adjacent needed sections together is allowed');
  const full = sectionGuard.check({ name: 'read_file', args: { path: contractCtx.path } }, contractCtx);
  assert.equal(full.miss, true);
  assert.equal(full.stop, false);
  assert.match(full.note, /^READ_ONLY_CONTRACT/);
  assert.match(full.note, /S38 lines 486-511.*S39 lines 512-530/);
  assert.match(full.note, /acceptance-matrix\.tsv/);
  const off = sectionGuard.check({ name: 'read_file', args: { path: contractCtx.path, start_line: 1, end_line: 40 } }, contractCtx);
  assert.equal(off.stop, true);
  assert.match(off.note, /STOP: prompt read loop repeated/);

  const repeatGuard = new PromptPathGuard();
  for (let i = 0; i < 4; i += 1) {
    assert.equal(repeatGuard.check({ name: 'read_file', args: { path: contractCtx.path, start_line: 486, end_line: 511 } }, contractCtx), null, 'needed section reads stay allowed; repeated loops are stopped by the loop breaker');
  }
});

test('scripted turn gives one repair instruction then stops honestly instead of faking a pass', async () => {
  const root = await tmp('tc-finish-turn-');
  try {
    const prompt = 'DELIVERABLE: Write result.json with unique record ids.\nSUCCESS CHECK: result.json parses as JSON and each record id is unique.';
    const replies = [
      call('write_file', { path: 'result.json', content: '{"items":[{"id":"A1"},{"id":"A1"}]}' }),
      plain('Done.'),
    ];
    const lines = [];
    const realLog = console.log;
    console.log = (...args) => lines.push(args.join(' '));
    let calls = 0;
    const metrics = {};
    let out;
    try {
      out = await turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
        null, root,
        async () => { calls += 1; return replies.shift() ?? plain('Done.'); },
        {},
        {
          metrics, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      );
    } finally {
      console.log = realLog;
    }
    assert.equal(out, null, 'never returns a fake completed answer');
    assert.equal(metrics.stopReason, 'finish_check_failed');
    assert.equal(metrics.verification, 'failed');
    assert.ok(calls >= 2 && calls <= 4, `one repair instruction then an honest stop (${calls} calls)`);
    assert.equal(lines.filter((l) => /\[finish-check\].*giving one repair instruction/.test(l)).length, 1, 'repair instruction given exactly once');
    assert.ok(lines.some((l) => /\[finish-check\].*Turn incomplete/.test(l)), lines.join('\n'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
