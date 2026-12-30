import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkMoneyReport, checkMoneyActionReadiness, isMoneyReportTask, isMoneyActionTask } from '../lib/money-report-check.mjs';
import { computeMoneyLane, extractMoneyInputs } from '../lib/money-lane.mjs';
import { checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint, checkpointPath } from '../lib/task-checkpoint.mjs';

const P = 'Write wallet report. Inputs: balance 2 ETH, price 3000 USD.';
const rep = (l) => `Inputs checked: 2 ETH, 3000 USD from prompt data\n${l}`;

test('derivable binding: unit/percent/self-div/rounding/doubling forges fail', () => {
  for (const line of [
    '- Final received (computed): 1500 USDC',
    '- Balance (computed): 6000 ETH',
    '- Final (computed): 2940 USD',
    '- Fee (computed): 1 USD',
    '- Holdings: 999999',
    '- Net worth: 888888',
    '- Balance: $100k',
  ]) assert.equal(checkMoneyReport({ prompt: P, report: rep(line) }).ok, false, line);
  assert.equal(checkMoneyReport({ prompt: P, report: rep('- Value (computed): 6000 USD') }).ok, true);
  const chain = 'Inputs checked: 100 USD from prompt data\n- A (computed): 200 USD\n- B (computed): 400 USD\n- C (computed): 800 USD';
  assert.equal(checkMoneyReport({ prompt: 'Write wallet report. balance 100 USD', report: chain }).ok, false);
  const round = 'Inputs checked: 100 USD, 3 USD from prompt data\n- Total (computed): 33 USD';
  assert.equal(checkMoneyReport({ prompt: 'Write wallet report. balance 100 USD fee 3 USD', report: round }).ok, false);
  // Percent form passes only when percent was labelled.
  const pct = 'Inputs checked: 200 USD, 3% from prompt data\n- Fee (computed): 6 USD';
  assert.equal(checkMoneyReport({ prompt: 'Write wallet report. balance 200 USD fee 3%', report: pct }).ok, true);
});

test('row total blank-line bypass fails, correct total passes', () => {
  const bad = 'Inputs checked: 10.00 USD, 20.00 USD from prompt data\n- A: 10.00 USD\n- B: 20.00 USD\n\n- Total (computed): 40.00 USD';
  assert.equal(checkMoneyReport({ prompt: 'Write wallet report. balance 10.00 USD price 20.00 USD', report: bad }).ok, false);
  const good = bad.replace('40.00', '30.00');
  assert.equal(checkMoneyReport({ prompt: 'Write wallet report. balance 10.00 USD price 20.00 USD', report: good }).ok, true);
});

test('credible sources: expired, example fetch, tainted tokens never whitelist', () => {
  const line = '- Balance: 987654.32 USD';
  const base = { prompt: 'Write wallet report. balance 100 USD', report: `Inputs checked: 100 USD from prompt data\n${line}` };
  assert.equal(checkMoneyReport({ ...base, sources: [{ kind: 'fetch', url: 'https://example.com/x', text: 'balance 987654.32 USD' }] }).ok, false);
  assert.equal(checkMoneyReport({ ...base, sources: [{ kind: 'money', at: 0, ttlMs: 1, text: 'balance 987654.32 USD' }] }).ok, false);
  assert.equal(checkMoneyReport({ ...base, sources: [{ kind: 'money', taintedTokens: ['987654.32'], text: 'balance 987654.32 USD' }] }).ok, false);
});

test('readiness binding: negation, second address, amount mismatch fail', () => {
  const prompt = 'Swap 2 ETH to USDC, write plan.md';
  const src = [{ kind: 'money', text: 'preview_tx value 2 ETH gas ceiling 0.002 ETH worst-case 2.002 ETH balance 3 ETH to 0x1111111111111111111111111111111111111111 checksum' }];
  const neg = 'Checked address 0x1111111111111111111111111111111111111111. No preview done, balance not checked. Ready: send 999 ETH to 0x2222222222222222222222222222222222222222, gas ceiling 50 ETH, worst case 1049 ETH. Preview balance address.';
  assert.equal(checkMoneyActionReadiness({ prompt, report: neg, sources: src }).ok, false);
  const good = 'Unsigned preview: to address 0x1111111111111111111111111111111111111111, value 2 ETH, gas ceiling 0.002 ETH, worst-case 2.002 ETH. Balance check: 3 ETH.';
  assert.equal(checkMoneyActionReadiness({ prompt, report: good, sources: src }).ok, true);
});

test('money detection covers wealth/invoice/purchase/move shapes', () => {
  assert.equal(isMoneyReportTask('Write wealth.md: how much real crypto money do I have?'), true);
  assert.equal(isMoneyReportTask('Write invoice.md: job $1000, GST 5%'), true);
  assert.equal(isMoneyActionTask('Purchase BTC with my card, write plan.md'), true);
  assert.equal(isMoneyActionTask('Move my funds to 0x1111111111111111111111111111111111111111, write plan.md'), true);
  assert.equal(isMoneyActionTask('Swap 2 ETH, write plan.js'), true);
  assert.equal(checkMoneyReport({ prompt: 'Write wealth.md wallet balance report', report: '' }).ok, false);
});

test('money lane refuses negative received and count mismatch', () => {
  const fiat = extractMoneyInputs('Fiat conversion. Amount: 100 CAD. Bank fee: 0% plus fixed 200 CAD. USD per CAD: 0.7. EUR per CAD: 0.65.', 'fiat');
  assert.equal(computeMoneyLane(fiat), null);
  const tr = extractMoneyInputs('Transfer plan on Base, 5 transfers, gas limit per transfer 21000 gas, maxFeePerGas 20 gwei, starting ETH balance 1 ETH, first 0.1 ETH, second 0.2 ETH', 'transfer');
  assert.equal(computeMoneyLane(tr), null);
});

test('checkpoint .bak never resurrects a superseded task', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-bak-'));
  const snap = (prompt) => checkpointSnapshot({}, { prompt, sessionId: 's1', stopReason: 'test' });
  await writeTaskCheckpoint(root, snap('fix the auth bug in auth.mjs'));
  await writeTaskCheckpoint(root, snap('fix the auth bug in auth.mjs'));
  // Same task: .bak exists and resumes if main tears.
  const file = checkpointPath(root, 's1');
  assert.equal(fs.existsSync(`${file}.bak`), true);
  fs.writeFileSync(file, '{torn');
  assert.match((await readTaskCheckpoint(root, 's1'))?.prompt || '', /auth/);
  // New task supersedes: .bak of old task must be gone.
  await writeTaskCheckpoint(root, snap('write the invoice report for Kyle'));
  await writeTaskCheckpoint(root, snap('write the invoice report for Kyle'));
  fs.writeFileSync(file, '{torn');
  const resumed = await readTaskCheckpoint(root, 's1');
  assert.match(resumed?.prompt || '', /invoice/);
  assert.doesNotMatch(resumed?.prompt || '', /auth/);
});
