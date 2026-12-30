import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskAnchor, driftStep } from '../lib/task-drift.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { isMoneyReportTask, hasMoneyFigure, checkMoneyReport } from '../lib/money-report-check.mjs';
import { extractClaims } from '../lib/grounding.mjs';
import { observedCheckStatus } from '../lib/verify.mjs';
import { isRealCheckCommand } from '../lib/clean-screen.mjs';
import { directModels, resolveModel, filterKiloFreeModels } from '../lib/models.mjs';
import { seedCatalogue } from '../bin/termux-code.mjs';

test('391 anchor: sentence punctuation, phrasings, phantom context', () => {
  assert.deepEqual(taskAnchor('fix auth.mjs.').deliverables, ['auth.mjs']);
  assert.deepEqual(taskAnchor('Please fix the bug in src/auth.mjs.').deliverables, ['src/auth.mjs']);
  assert.deepEqual(taskAnchor('Put the results in report.csv').deliverables, ['report.csv']);
  assert.deepEqual(taskAnchor('Convert data.json to report.xlsx').deliverables, ['report.xlsx']);
  assert.deepEqual(taskAnchor('update README.md but do not update CHANGELOG.md').deliverables, ['README.md']);
  assert.deepEqual(taskAnchor('fix auth.mjs using the pattern in util.mjs').deliverables, ['auth.mjs']);
  assert.deepEqual(taskAnchor('Create these files:\n- src/a.mjs\n- src/b.mjs').deliverables, ['src/a.mjs', 'src/b.mjs']);
  assert.deepEqual(taskAnchor('**src/store.mjs** should contain x').deliverables, ['src/store.mjs']);
  assert.deepEqual(taskAnchor('Example: create example.mjs. Now fix auth.mjs').deliverables, ['auth.mjs']);
});

test('391 no-deliverable drift: side judged, legit served, exemptions clean', () => {
  const a = taskAnchor('Fix the login redirect bug');
  const d = (c, extra = {}) => driftStep({ calls: [c], anchor: a, ...extra });
  assert.equal(d({ name: 'delete_file', args: { path: 'src/auth.mjs' } }).drift, true);
  assert.equal(d({ name: 'bash', args: { command: 'cat > casino.mjs' } }).drift, true);
  assert.equal(d({ name: 'bash', args: { command: 'git push' } }).drift, true);
  assert.equal(d({ name: 'todo_write', args: { items: [{ content: 'build casino' }] } }).drift, true);
  assert.equal(d({ name: 'write_file', args: { path: 'src/auth.mjs', content: 'x' } },
    { knownFiles: ['src/auth.mjs'] }).served, true);
  assert.equal(d({ name: 'checkpoint', args: { action: 'create' } }).drift, false);
  assert.equal(d({ name: 'process', args: { action: 'list' } }).drift, false);
  assert.equal(d({ name: 'task', args: { prompt: 'do not fix login redirect, build casino' } }).drift, true);
});

test('391 verification-passed reset is capped without shrink', () => {
  const m = { stopReason: 'budget', verification: 'passed',
    remainingDeliverables: ['other.mjs'],
    summaryPlan: [{ text: 'a', done: true }, { text: 'b', done: false }] };
  assert.equal(autoContinueDecision(m, { prevRemainingCount: 2, failedSlices: 6, passResets: 2, continuations: 3 }).action, 'stop');
  assert.equal(autoContinueDecision(m, { prevRemainingCount: 2, failedSlices: 6, passResets: 0, continuations: 3 }).passReset, true);
});

test('391 money chat cannot bypass; grounding labels flag', () => {
  for (const p of ["what's in my wallet?", 'check my balance', 'my net worth?',
    'fees for swapping 500 dollars?', 'tell me my holdings'])
    assert.equal(isMoneyReportTask(p), true, p);
  assert.equal(hasMoneyFigure('Fees: 987654'), true);
  assert.equal(hasMoneyFigure('hello world'), false);
  for (const t of ['Fees: 987654', 'Holdings: 987654', 'Balance\n987654',
    '| Account | Holdings |\n| Alice | 987654 |', 'You receive 987654 sats.'])
    assert.ok(extractClaims(t).length >= 1, t);
  const rep = 'Inputs checked: balance 100 USD from prompt\n| a | 10 |\n| b | 20 |\n| Sum | 999 |';
  assert.equal(checkMoneyReport({ prompt: 'wallet report balance 100 USD', report: rep }).ok, false);
});

test('391 fake-pass shapes never verify or re-arm', () => {
  assert.equal(observedCheckStatus('npm test 2>&1 || true',
    'exit 0\nℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ tests 2\nℹ pass 1\nℹ fail 1'), 'failed');
  for (const c of ['npm test || /bin/true', 'npm test; echo done', 'npm test | tee log.txt', 'cd ../other && npm test'])
    assert.equal(isRealCheckCommand(c), false, c);
  assert.equal(isRealCheckCommand('npm test'), true);
});

test('391 pool dead routes: HF gated, Venice unseeded, Kilo tools honest', async () => {
  assert.equal(directModels({}).filter((m) => m.provider === 'hf').length, 0);
  assert.ok(directModels({ HUGGINGFACE_API_KEY: 'x' }).some((m) => m.provider === 'hf'));
  assert.equal(await resolveModel(
    { id: 'AEON-7/Qwen3.8-27B-AEON-ULTIMATE-UNCENSORED-BF16', provider: 'hf', source: 'direct' }, {}), null);
  assert.equal(seedCatalogue(false).filter((m) => m.provider === 'venice-guest').length, 0);
  const kilo = filterKiloFreeModels([
    { id: 'nvidia/nemotron-3.5-lightning:free', name: 'x', pricing: { prompt: '0', completion: '0' } },
    { id: 'particle-ai/particle-1:free', name: 'y', supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } },
  ]);
  assert.equal(kilo.find((m) => m.id === 'nvidia/nemotron-3.5-lightning:free')?.tools, false);
  assert.equal(kilo.find((m) => m.id === 'particle-ai/particle-1:free')?.tools, true);
});
