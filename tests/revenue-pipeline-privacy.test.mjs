import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runPipelineLane } from '../lib/business-money-lane.mjs';

function report(t, csv) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'revenue-pipeline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'leads.csv'), csv);
  const result = runPipelineLane(root, 'lead pipeline from leads.csv in pipeline.md');
  return result ? fs.readFileSync(path.join(root, 'pipeline.md'), 'utf8') : null;
}

test('quotes, accepted jobs, closed leads and paid rows stay distinct', t => {
  const out = report(t, 'name,status,quote\nA,open,200.50\nB,won,300.00\nC,closed,450.00\nD,paid,100.00\nE,refund,30.00\n');
  assert.match(out, /Open quoted value: \$200\.50/);
  assert.match(out, /Won value: \$300\.00.*not collected revenue/);
  assert.match(out, /closed: 1 lead\(s\), total \$450\.00/);
  assert.match(out, /Paid-status row value: \$100\.00.*not proof of receipts/);
  assert.match(out, /Paid rows missing explicit receipt amount: 1/);
  assert.doesNotMatch(out, /Recorded receipts \(CSV only/);
});
test('explicit receipt amounts are separate from quoted values and not treated as verified cash', t => {
  const out = report(t, 'name,status,quote,paid_amount\nA,paid,300.00,200.25\nB,paid,150.00,100.10\nC,paid,200.00,\nD,won,980.00,\nE,open,100.00,\nF,refund,20.00,\n');
  assert.match(out, /Paid-status row value: \$650\.00/);
  assert.match(out, /Recorded receipts \(CSV only, not bank-verified\): \$300\.35 from 2 paid row\(s\)/);
  assert.match(out, /Paid rows missing explicit receipt amount: 1/);
  assert.match(out, /Reconcile payments and refunds against actual receipts/);
});
test('malformed quoted amount or explicit receipt does not become money', t => {
  assert.equal(report(t, 'name,status,quote\nA,open,"1,2"\n'), null);
  assert.equal(report(t, 'name,status,quote,paid_amount\nA,paid,10.00,"1,2"\n'), null);
});
test('valid quoted commas and exact cents remain supported', t => {
  const out = report(t, 'name,status,quote\n"Smith, John",paid,"$1,000.00"\n"Doe, Jane",pending,"$500.50"\nBob,open,$250\n');
  assert.match(out, /paid: 1 lead\(s\), total \$1000\.00/);
  assert.match(out, /open: 2 lead\(s\), total \$750\.50/);
});
test('receipt columns cannot silently replace quote columns', t => {
  const out = report(t, 'name,status,paid_amount,quote\nA,paid,12.50,50.00\n');
  assert.match(out, /Paid-status row value: \$50\.00/);
  assert.match(out, /Recorded receipts \(CSV only, not bank-verified\): \$12\.50/);
  assert.equal(report(t, 'name,status,quote,paid_amount,received_amount\nA,paid,50,12,14\n'), null);
});
