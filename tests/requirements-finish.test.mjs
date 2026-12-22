import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stageBigPrompt } from '../lib/prompt-input.mjs';
import { outlineFirstStepPlan } from '../lib/big-prompt-contract.mjs';
import { updateNamedFiles } from '../lib/spec-files.mjs';
import { requirementsTaskRequested, checkRequirementsFinish } from '../lib/requirements-check.mjs';
import { checkFinishDeliverables, hasFinishContract } from '../lib/finish-checks.mjs';
import { evaluateRequestLines } from '../lib/thinking-system.mjs';
import { scanErrorSignals } from '../lib/run-errors.mjs';

function requirementsPrompt(count = 50) {
  const sections = [];
  for (let n = 1; n <= count; n += 1) {
    const id = String(n).padStart(3, '0');
    sections.push(`## REQ-${id}: Requirement ${id}\nThe system shall keep a clear audit trail for settlement record number ${n}. It must remain deterministic and reviewable by an operator, with exact timestamps, immutable ledger entries, clear ownership, a documented replay procedure, and a concise operator note that explains every correction and keeps all inputs traceable for later review by the finance team.`);
  }
  const body = `# Benign Requirements Document\n\n${sections.join('\n\n')}\n`;
  const prompt = `Read REQUIREMENTS.md in this workspace. Create DELIVERABLES.md that lists every requirement ID exactly (REQ-001 through REQ-050), one per line, with the short title from the document. Create STATUS.md that says the document was reviewed and lists every requirement ID. Do not modify REQUIREMENTS.md. Keep the full input and reply DONE when the two files exist.\n\n--- REQUIREMENTS.md ---\n${body}`;
  return { prompt, body };
}

test('"Do not modify REQUIREMENTS.md" is not treated as an update request', () => {
  assert.deepEqual(updateNamedFiles('Create STATUS.md. Do not modify REQUIREMENTS.md.'), []);
});

test('staged long requirements prompt lists only the real deliverables, with REQ excerpts and ordered small steps', async () => {
  const { prompt, body } = requirementsPrompt(50);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'req-stage-'));
  await fs.writeFile(path.join(root, 'REQUIREMENTS.md'), body);
  const ctx = await stageBigPrompt(prompt, root);
  assert.ok(ctx);
  assert.deepEqual(ctx.deliverables, ['DELIVERABLES.md', 'STATUS.md']);
  assert.ok(!ctx.deliverables.includes('REQUIREMENTS.md'));
  assert.match(ctx.excerpts, /REQ-001: Requirement 001/);
  assert.match(ctx.excerpts, /REQ-050: Requirement 050/);
  const work = ctx.workOrder || '';
  assert.ok(work.indexOf('DELIVERABLES.md') >= 0);
  assert.ok(work.indexOf('Write DELIVERABLES.md first') >= 0);
  assert.equal(ctx.phases.length, 2);
  assert.deepEqual(ctx.phases[0].deliverables, ['DELIVERABLES.md']);
  assert.deepEqual(ctx.phases[1].deliverables, ['STATUS.md']);
  const plan = outlineFirstStepPlan(prompt, ctx.sections, prompt.split('\n'), ctx.deliverables);
  const firstDel = plan.findIndex((s) => s.includes('DELIVERABLES.md'));
  const firstStatus = plan.findIndex((s) => s.includes('STATUS.md'));
  assert.ok(firstDel >= 0 && firstStatus > firstDel, 'plan must write DELIVERABLES.md before STATUS.md');
  assert.equal(plan.length, 2, 'requirements plan has only the two ordered writes; no test/smoke step to hang on');
  assert.ok(!plan.some((s) => /Run the tests and smoke|If more source is needed|Let the deterministic finish/.test(s)));
  assert.equal(hasFinishContract(prompt, ctx), true);
  assert.equal(requirementsTaskRequested(prompt), true);
});

test('requirements finish check requires every ID and title in DELIVERABLES.md and IDs in STATUS.md', async () => {
  const { prompt, body } = requirementsPrompt(12);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'req-finish-'));
  await fs.writeFile(path.join(root, 'REQUIREMENTS.md'), body);
  const full = Array.from({ length: 12 }, (_, i) => `REQ-${String(i + 1).padStart(3, '0')}: Requirement ${String(i + 1).padStart(3, '0')}`).join('\n');
  assert.equal(requirementsTaskRequested(prompt), true);
  // Missing files first.
  let gate = await checkFinishDeliverables(root, prompt, { changed: [] });
  assert.equal(gate.ok, false);
  assert.ok(gate.issues.some((i) => i.code === 'missing-deliverable'));

  await fs.writeFile(path.join(root, 'DELIVERABLES.md'), full + '\n');
  await fs.writeFile(path.join(root, 'STATUS.md'), 'The requirements document was reviewed.\n\n' + Array.from({ length: 12 }, (_, i) => `REQ-${String(i + 1).padStart(3, '0')}`).join('\n') + '\n');
  gate = await checkFinishDeliverables(root, prompt, { changed: ['DELIVERABLES.md', 'STATUS.md'] });
  assert.deepEqual(gate.issues, []);
  assert.equal(gate.ok, true);
  assert.equal(gate.deterministicProves, true);

  // Missing one ID or wrong title must fail.
  await fs.writeFile(path.join(root, 'DELIVERABLES.md'), full.replace('REQ-012: Requirement 012', 'REQ-012: Something Else') + '\n');
  gate = await checkFinishDeliverables(root, prompt, { changed: ['DELIVERABLES.md', 'STATUS.md'] });
  assert.equal(gate.ok, false);
  assert.ok(gate.issues.some((i) => i.code === 'missing-requirement-title'));
  const direct = await checkRequirementsFinish(root, prompt);
  assert.ok(direct.issues.some((i) => i.code === 'missing-requirement-title'));
});

test('requirements request lines need the deterministic finish check as their passing evidence', () => {
  const prompt = [
    'Read REQUIREMENTS.md. Create DELIVERABLES.md and STATUS.md. Do not modify REQUIREMENTS.md.',
    'The system must keep the ledger record intact and a check must confirm the reported status.',
  ].join('\n');
  const evidence = {
    changed: ['DELIVERABLES.md', 'STATUS.md'],
    contentsByFile: {
      'DELIVERABLES.md': 'REQ-001: Requirement 001\n',
      'STATUS.md': 'The document was reviewed. REQ-001\n',
      'REQUIREMENTS.md': '# Requirements\n',
    },
    checks: [],
    exists: (f) => ['DELIVERABLES.md', 'STATUS.md', 'REQUIREMENTS.md'].includes(f),
  };
  const without = evaluateRequestLines(prompt, evidence);
  assert.equal(without.ok, false);
  assert.match(without.unmetText, /no passing check or test was run/);
  const withCheck = evaluateRequestLines(prompt, {
    ...evidence,
    checks: [{ command: 'requirements finish check (DELIVERABLES.md, STATUS.md)', status: 'passed' }],
  });
  assert.equal(withCheck.ok, true, withCheck.unmetText);
});

test('a repeated-edit guard hold is a harmless guard, not an open run error', () => {
  const signals = scanErrorSignals({
    name: 'write_file', args: { path: 'DELIVERABLES.md' }, ok: false, held: true,
    result: '[Repeated edits] DELIVERABLES.md was edited repeatedly. Stop and re-plan.',
  });
  assert.equal(signals.length, 1);
  assert.equal(signals[0].harmless, true);
  assert.equal(signals[0].kind, 'guard_repair');
});
