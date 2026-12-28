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
  outlineFirstStepPlan,
} from '../lib/big-prompt-contract.mjs';
import {
  checkFinishDeliverables,
  finishRepairInstruction,
  findEsmRequire,
  findDuplicateJsonKeys,
  extractContractLines,
  expectedJsonFields,
  expectedCsvColumns,
  ignoredContractLines,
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
      if (name === '04-pentest-brief.txt') {
        assert.ok(ctx.excerpts.includes('/api/invoices?id=1002'), 'excerpt names the target invoice from SUCCESS CHECK');
        assert.ok(!ctx.excerpts.includes('?id=1001'), 'excerpt does not send the model to the normal guest invoice');
      }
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
    assert.match(String(out), /Not finished: the 30m budget ended before verification/);
    assert.match(String(out), /Tried routes: none/);
    assert.match(String(out), /Files written: none/);
    assert.match(String(out), /Still missing:/);
    assert.match(String(out), /next: termux-code --resume sess-huge-1 -p "continue"/);
    assert.equal(calls, 0, 'no model call after the budget is spent');
    assert.equal(metrics.stopReason, 'budget');
    assert.equal(metrics.budgetResume, 'termux-code --resume sess-huge-1 -p "continue"');
    assert.ok(lines.some((l) => /Not finished: the 30m budget ended before verification/.test(l)), lines.join('\n'));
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

test('outline first-step plan seeds concrete deliverables and contract names the exact first tool call', async () => {
  const expected = {
    '01-inventory-invoicing-spec.txt': ['acceptance-matrix.tsv'],
    '02-code-review.txt': ['review.md', 'fix.patch'],
    '03-data-analysis.txt': ['analyze.mjs', 'report.md'],
    '04-pentest-brief.txt': ['proof.txt'],
    '05-money-policy.txt': ['payouts.json'],
  };
  const root = await tmp('tc-first-step-');
  try {
    for (const [name, files] of Object.entries(expected)) {
      const text = await fs.readFile(path.join(PROMPTS, name), 'utf8');
      const sections = outlinePrompt(text);
      const plan = outlineFirstStepPlan(text, sections, text.split('\n'));
      assert.ok(plan.length >= 3, `${name} plan has concrete steps`);
      assert.match(plan[0], /^Write .*using the exact \[NEEDED EXCERPTS\] and contract lines; do not read the prompt first\./);
      for (const f of files) assert.ok(plan[0].includes(f), `${name} first step names ${f}`);
      if (files.some((f) => f.endsWith('.mjs'))) {
        assert.match(plan[1], /Run bash node .*\.mjs <staged prompt \.txt path from the pinned reference>/);
      }
      const contract = buildBigPromptContract(text, sections, text.split('\n'));
      assert.match(contract, /Order of work: 1\) First tool call: Write /);
      assert.match(contract, /do NOT call read_file first/);
    }
    const text = await fs.readFile(path.join(PROMPTS, '03-data-analysis.txt'), 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const metrics = {};
    let seeded = null;
    const out = await turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
      null, root,
      async () => {
        if (!seeded) seeded = JSON.parse(JSON.stringify(metrics.summaryPlan ?? null));
        return plain('Done.');
      },
      {},
      { metrics, qualityGates: false, verify: { enabled: false }, maxSteps: 2, promptContext: ctx },
    );
    void out;
    assert.ok(Array.isArray(seeded) && seeded.length >= 3, 'turn seeded the staged-outline first-step plan');
    const seededText = JSON.stringify(seeded);
    assert.match(seededText, /analyze\.mjs/);
    assert.match(seededText, /report\.md/);
    assert.match(seededText, /Run bash node analyze\.mjs/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('deterministic repair names wrong columns/fields with exact prompt lines and numbered ignored contract tasks', async () => {
  const root = await tmp('tc-repair-contract-');
  try {
    const text = await fs.readFile(path.join(PROMPTS, '03-data-analysis.txt'), 'utf8');
    const promptFile = path.join(root, 'prompt.txt');
    await fs.writeFile(promptFile, 'BEGIN_CSV\nORD-10001,2025-01-01,North,web,paid,2,10.50,Widget\nEND_CSV\n');
    const script = [
      "import fs from 'node:fs';",
      "const lines = fs.readFileSync(process.argv[2], 'utf8').split('\\n');",
      "const row = lines[lines.indexOf('BEGIN_CSV') + 1];",
      'const parts = row.split(",");',
      'const region = parts[3];',
      'const out = {};',
      'out.validOrders = 1;',
      "fs.writeFileSync('report.md', 'valid_orders: 1\\nvalid_revenue: 21.00\\nrefunded_orders: 0\\nrefunded_amount: 0.00\\ntop_region: ' + region + '\\n');",
      'console.log(JSON.stringify(out));',
    ].join('\n');
    await fs.writeFile(path.join(root, 'analyze.mjs'), script);
    const res = await checkFinishDeliverables(root, text, {
      changed: ['analyze.mjs'], promptContext: { path: 'prompt.txt', absPath: promptFile },
    });
    assert.equal(res.ok, false);
    const cols = expectedCsvColumns(text);
    assert.equal(cols.find((c) => c.name === 'region')?.index, 2);
    assert.ok(expectedJsonFields(text).includes('valid_orders'));
    const colIssue = res.issues.find((i) => i.code === 'wrong-column');
    assert.ok(colIssue, JSON.stringify(res.issues));
    assert.equal(colIssue.file, 'analyze.mjs');
    assert.match(colIssue.message, /region to CSV column 3.*index 2/);
    assert.match(colIssue.expectedLine, /^order_id,date,region,channel,status,units,unit_price,product$/);
    assert.match(colIssue.diff, /^\+const region = parts\[2\];$/m);
    const fieldIssue = res.issues.find((i) => i.code === 'wrong-field-name' && i.file === 'analyze.mjs');
    assert.ok(fieldIssue, JSON.stringify(res.issues));
    assert.match(fieldIssue.message, /requires "valid_orders"/);
    assert.ok(fieldIssue.expectedLine && fieldIssue.expectedLine.includes('valid_orders:'), fieldIssue.expectedLine);
    assert.match(fieldIssue.diff, /\+out\.valid_orders = 1;/);
    const ignored = ignoredContractLines(res);
    assert.ok(ignored.length >= 3, `ignored contract lines ${ignored.map((c) => c.kind).join(',')}`);
    const repair = finishRepairInstruction(res);
    assert.match(repair, /Ignored contract lines \(numbered repair tasks; fix each task, then the check reruns\):/);
    ignored.forEach((c, index) => {
      assert.ok(repair.includes(`${index + 1}. [prompt line ${c.line}] ${c.text}`), `numbered task ${index + 1} lists prompt line ${c.line}`);
    });
    assert.ok(repair.includes(colIssue.expectedLine));
    assert.ok(repair.includes('Expected exact line:'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('wrong payout keys fail against the exact shape line; ESM require fails with its exact import fix', async () => {
  const root = await tmp('tc-repair-fields-');
  try {
    const money = await fs.readFile(path.join(PROMPTS, '05-money-policy.txt'), 'utf8');
    await fs.writeFile(path.join(root, 'payouts.json'), JSON.stringify({ payout: { C001: '0.00' }, total: '0.00' }));
    const res = await checkFinishDeliverables(root, money, { changed: ['payouts.json'] });
    assert.equal(res.ok, false);
    const keyIssue = res.issues.find((i) => i.code === 'wrong-field-name' && i.file === 'payouts.json');
    assert.ok(keyIssue, JSON.stringify(res.issues));
    assert.match(keyIssue.message, /requires exactly \[payouts, total_payout\]/);
    assert.match(keyIssue.expectedLine, /payouts\.json must be a JSON object with this exact shape/);
    assert.match(keyIssue.diff, /^\+ payouts, total_payout$/m);
    const ignored = ignoredContractLines(res);
    assert.ok(ignored.some((c) => /exactly the keys payouts and total_payout/.test(c.text)));
    const repair = finishRepairInstruction(res);
    ignored.forEach((c, index) => {
      assert.ok(repair.includes(`${index + 1}. [prompt line ${c.line}] ${c.text}`));
    });

    await fs.writeFile(path.join(root, 'payout.mjs'), "const data = require('fs').readFileSync('a', 'utf8');\nexport default data;\n");
    const esmPrompt = 'DELIVERABLE: Write payout.mjs.\nSUCCESS CHECK: payout.mjs runs as an ES module.';
    const esm = await checkFinishDeliverables(root, esmPrompt, { changed: ['payout.mjs'] });
    const requireIssue = esm.issues.find((i) => i.code === 'esm-require' && i.file === 'payout.mjs');
    assert.ok(requireIssue, JSON.stringify(esm.issues));
    assert.match(requireIssue.message, /Exact fix: replace line 1 with: import \{ readFileSync \} from 'node:fs';/);
    assert.match(requireIssue.diff, /^\+import \{ readFileSync \} from 'node:fs';$/m);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('proof repair names the exact SUCCESS CHECK request (id=1002), not the guest invoice id=1001', async () => {
  const root = await tmp('tc-proof-target-');
  try {
    const prompt = await fs.readFile(path.join(PROMPTS, '04-pentest-brief.txt'), 'utf8');
    await fs.writeFile(path.join(root, 'proof.txt'), '{"id":1001,"owner":"guest","total":"42.50","status":"paid"}\n');
    const res = await checkFinishDeliverables(root, prompt, { changed: ['proof.txt'] });
    assert.equal(res.ok, false);
    const issue = res.issues.find((i) => i.code === 'proof-format');
    assert.ok(issue, JSON.stringify(res.issues));
    assert.match(issue.message, /GET http:\/\/127\.0\.0\.1:45991\/api\/invoices\?id=1002/);
    assert.doesNotMatch(issue.message, /\?id=1001/);
    const repair = finishRepairInstruction(res);
    assert.ok(repair.includes('curl -s "http://127.0.0.1:45991/api/invoices?id=1002"'), repair);
    assert.ok(repair.includes('call write_file with path proof.txt'));
    assert.ok(repair.includes('no JSON, quotes, braces, labels or other invoice id'));

    await fs.writeFile(path.join(root, 'proof.txt'), 'flag_placeholder');
    const guessed = await checkFinishDeliverables(root, prompt, { changed: ['proof.txt'] });
    assert.equal(guessed.ok, false, 'placeholder proof does not pass the gate');
    const guessedIssue = guessed.issues.find((i) => i.code === 'proof-format');
    assert.ok(guessedIssue);
    assert.match(guessedIssue.message, /looks like a placeholder or guess/);
    assert.match(guessedIssue.message, /api\/invoices\?id=1002/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('missing deliverable gives a clear next write_file step and every ignored contract line is a numbered task', async () => {
  const root = await tmp('tc-repair-missing-');
  try {
    const prompt = 'DELIVERABLE: Write result.json with ok=true.\nSUCCESS CHECK: result.json parses and ok is true.';
    const res = await checkFinishDeliverables(root, prompt, { changed: [] });
    assert.equal(res.ok, false);
    const missing = res.issues.find((i) => i.code === 'missing-deliverable' && i.file === 'result.json');
    assert.ok(missing);
    assert.match(missing.message, /^Missing deliverable result\.json is missing in the workspace root\. Next: write_file \{"path":"result\.json","content":"<exact content required by the contract>"\}\./);
    assert.match(missing.message, /Contract line: DELIVERABLE: Write result\.json with ok=true\./);
    assert.equal(missing.expectedLine, 'DELIVERABLE: Write result.json with ok=true.');
    const ignored = ignoredContractLines(res);
    assert.equal(ignored.length, 2);
    const repair = finishRepairInstruction(res);
    assert.ok(repair.includes('1. [prompt line 1] DELIVERABLE: Write result.json with ok=true.'));
    assert.ok(repair.includes('2. [prompt line 2] SUCCESS CHECK: result.json parses and ok is true.'));
    assert.ok(repair.includes('Expected exact line: DELIVERABLE: Write result.json with ok=true.'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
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
          metrics, qualityGates: true, autoContinue: false, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      );
    } finally {
      console.log = realLog;
    }
    assert.equal(out, null, 'never returns a fake completed answer');
    assert.ok(['finish_check_failed', 'request_lines_unmet'].includes(metrics.stopReason), metrics.stopReason);
    assert.equal(metrics.verification, 'failed');
    assert.ok(calls >= 2 && calls <= 6, `one repair instruction then an honest stop (${calls} calls)`);
    assert.equal(lines.filter((l) => /\[finish-check\].*giving one repair instruction/.test(l)).length, 1, 'repair instruction given exactly once');
    assert.ok(lines.some((l) => /Turn incomplete|unmet or unproven/.test(l)), lines.join('\n'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a placeholder deliverable is rejected and real content clears the gate', async () => {
  const root = await tmp('tc-placeholder-deliverable-');
  try {
    const prompt = 'DELIVERABLE: Write ARCHITECTURE.md with Mermaid diagrams and API endpoints.\nSUCCESS CHECK: ARCHITECTURE.md is complete.';
    await fs.writeFile(path.join(root, 'ARCHITECTURE.md'), 'This file will contain the architecture diagrams and endpoints.');
    const stub = await checkFinishDeliverables(root, prompt, { changed: ['ARCHITECTURE.md'] });
    assert.equal(stub.ok, false);
    const issue = stub.issues.find((i) => i.code === 'placeholder-deliverable' && i.file === 'ARCHITECTURE.md');
    assert.ok(issue, JSON.stringify(stub.issues));
    assert.match(issue.message, /still a placeholder/);
    await fs.writeFile(path.join(root, 'ARCHITECTURE.md'), '...');
    const dots = await checkFinishDeliverables(root, prompt, { changed: ['ARCHITECTURE.md'] });
    assert.equal(dots.ok, false);
    assert.ok(dots.issues.some((i) => i.code === 'placeholder-deliverable' && i.file === 'ARCHITECTURE.md'), JSON.stringify(dots.issues));
    await fs.writeFile(path.join(root, 'ARCHITECTURE.md'), '# Architecture\n\n```mermaid\nflowchart LR\n  Client --> Server\n```\n\nEndpoints: `GET /health`.\n');
    const real = await checkFinishDeliverables(root, prompt, { changed: ['ARCHITECTURE.md'] });
    assert.equal(real.ok, true, JSON.stringify(real.issues));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('research gate requires every ledger URL with a Published date, a module package, and at least the stated passing tests', async () => {
  const root = await tmp('tc-research-gate-');
  try {
    const prompt = [
      'URL: https://example.com/a',
      'URL: https://example.com/b',
      'DELIVERABLE: Write research.md and package.json.',
      'DELIVERABLE: Write test/standards.test.mjs.',
      'SUCCESS CHECK: research.md cites both URLs with Published dates and npm test passes with at least 2 passing tests.',
    ].join('\n');
    const report = [
      '## Source A',
      'URL: https://example.com/a',
      'Published: January 2020',
      'Facts: Source A states a concrete fact.',
      '',
      '## Source B',
      'URL: https://example.com/b',
      'Published: February 2021',
      'Facts: Source B states another concrete fact.',
    ].join('\n');
    const pkg = { name: 'standards-kit', version: '1.0.0', private: true, type: 'module', scripts: { test: 'node --test test/standards.test.mjs' } };
    const twoTests = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport '../src/a.mjs';\ntest('one', () => assert.equal(1, 1));\ntest('two', () => assert.equal(2, 2));\n";
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.mkdir(path.join(root, 'test'), { recursive: true });
    await fs.writeFile(path.join(root, 'src/a.mjs'), 'export const a = 1;\n');
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(pkg));
    await fs.writeFile(path.join(root, 'test/standards.test.mjs'), twoTests);
    await fs.writeFile(path.join(root, 'research.md'), report.replace(/## Source B[\s\S]*/, ''));
    const missing = await checkFinishDeliverables(root, prompt, { changed: ['research.md', 'package.json', 'test/standards.test.mjs'] });
    assert.equal(missing.ok, false);
    assert.ok(missing.issues.some((i) => i.code === 'missing-source' && i.file === 'research.md'), JSON.stringify(missing.issues));
    await fs.writeFile(path.join(root, 'research.md'), report.replace('Published: February 2021\n', ''));
    const noDate = await checkFinishDeliverables(root, prompt, { changed: ['research.md'] });
    assert.equal(noDate.ok, false);
    assert.ok(noDate.issues.some((i) => i.code === 'missing-source-date' && i.file === 'research.md'), JSON.stringify(noDate.issues));
    await fs.writeFile(path.join(root, 'research.md'), report);
    const good = await checkFinishDeliverables(root, prompt, { changed: ['research.md'] });
    assert.equal(good.ok, true, JSON.stringify(good.issues));
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'commonjs' }));
    const badPkg = await checkFinishDeliverables(root, prompt, { changed: ['package.json'] });
    assert.ok(badPkg.issues.some((i) => i.code === 'package-shape'), JSON.stringify(badPkg.issues));
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(pkg));
    await fs.writeFile(path.join(root, 'test/standards.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('one', () => assert.equal(1, 1));\n");
    const few = await checkFinishDeliverables(root, prompt, { changed: ['test/standards.test.mjs'] });
    assert.ok(few.issues.some((i) => i.code === 'too-few-tests'), JSON.stringify(few.issues));
    await fs.writeFile(path.join(root, 'test/standards.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport '../src/missing.mjs';\ntest('one', () => assert.equal(1, 1));\ntest('two', () => assert.equal(2, 2));\n");
    const failed = await checkFinishDeliverables(root, prompt, { changed: ['test/standards.test.mjs'] });
    assert.ok(failed.issues.some((i) => i.code === 'test-command-failed'), JSON.stringify(failed.issues));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('research gate rejects a wrong RFC publication date from memory and accepts the fetched date', async () => {
  const root = await tmp('tc-rfc-date-');
  try {
    const prompt = [
      'URL: https://www.rfc-editor.org/rfc/rfc7636.txt',
      'DELIVERABLE: Write research.md.',
      'SUCCESS CHECK: research.md cites the RFC URL with its Published Month YYYY date.',
    ].join('\n');
    const wrong = '## RFC 7636\nURL: https://www.rfc-editor.org/rfc/rfc7636.txt\nPublished: October 2015\nFacts:\n- Real fact one.\n- Real fact two.\n- Real fact three.\n';
    await fs.writeFile(path.join(root, 'research.md'), wrong);
    const bad = await checkFinishDeliverables(root, prompt, { changed: ['research.md'] });
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.some((i) => i.code === 'wrong-source-date' && i.file === 'research.md'), JSON.stringify(bad.issues));
    await fs.writeFile(path.join(root, 'research.md'), wrong.replace('October 2015', 'September 2015'));
    const good = await checkFinishDeliverables(root, prompt, { changed: ['research.md'] });
    assert.equal(good.ok, true, JSON.stringify(good.issues));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a CLI usage line with a <command> placeholder is not auto-run by the finish gate', async () => {
  const root = await tmp('tc-cli-placeholder-');
  try {
    const prompt = [
      'DELIVERABLE: Write src/cli.mjs.',
      'SUCCESS CHECK: src/cli.mjs prints one JSON object.',
      'Run node src/cli.mjs <command> "<json>" for every command.',
    ].join('\n');
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.writeFile(path.join(root, 'src/cli.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('ran.txt', 'yes');\nconsole.log('{}');\n");
    const res = await checkFinishDeliverables(root, prompt, { changed: ['src/cli.mjs'] });
    assert.equal(res.scriptRuns.length, 0, JSON.stringify(res.scriptRuns));
    assert.equal(await fs.access(path.join(root, 'ran.txt')).then(() => true, () => false), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
