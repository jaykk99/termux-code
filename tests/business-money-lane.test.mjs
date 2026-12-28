import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runBusinessMoneyLane, parseInvoice } from '../lib/business-money-lane.mjs';
import { runMoneyLane } from '../lib/money-lane.mjs';
import { classifyChatIntent } from '../lib/chat-intent.mjs';
import { turn } from '../bin/termux-code.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-bmoney-'));
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8');

test('invoice exact cents with GST/PST', () => {
  const root = tmp();
  const out = runBusinessMoneyLane(root, 'Write invoice.md for a gutter job: 120 ft gutter cleaning at $1.75/ft, 4 downspouts at $15 each, GST 5% and PST 7% on the subtotal. Show every line, subtotal, each tax, and exact total.');
  assert.ok(out);
  const d = read(root, 'invoice.md');
  for (const n of ['210.00', '270.00', '13.50', '18.90', '302.40']) assert.match(d, new RegExp(n.replace('.', '\\.')));
});

test('float trap invoice stays exact', () => {
  const root = tmp();
  const out = runBusinessMoneyLane(root, 'Write invoice.md: 3 items at $0.10, 7 items at $0.20, 1 item at $19.99, tax 12% on subtotal. Exact cents everywhere.');
  assert.ok(out);
  const d = read(root, 'invoice.md');
  assert.match(d, /21\.69/);
  assert.match(d, /2\.60/);
  assert.match(d, /24\.29/);
  assert.doesNotMatch(d, /000000/);
});

test('subscription MRR, upfront, first year', () => {
  const root = tmp();
  const out = runBusinessMoneyLane(root, 'Write subscription.md: winter care plan is $149/month, 37 customers pay monthly, 5 pay a year up front at 2 months free. Show MRR, up-front cash, total first-year revenue.');
  assert.ok(out);
  const d = read(root, 'subscription.md');
  for (const n of ['5513.00', '7450.00', '73606.00']) assert.ok(d.includes(n), n);
});

test('lead pipeline from CSV exact totals', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'leads.csv'), 'name,status,quote\nA,open,250.50\nB,won,400.00\nC,open,175.25\nD,lost,999.99\nE,won,125.75\n');
  const out = runBusinessMoneyLane(root, 'Read leads.csv and write pipeline.md: count leads by status, total quoted value of open leads, total won value.');
  assert.ok(out);
  const d = read(root, 'pipeline.md');
  assert.match(d, /425\.75/);
  assert.match(d, /525\.75/);
  assert.match(d, /open: 2/);
});

test('balance evidence: Real not verified (never unverified $0), paper separate', () => {
  const root = tmp();
  const stateDir = tmp();
  const out = runBusinessMoneyLane(root, 'Write wealth.md: how much real crypto money do I have? I have no transaction hash or explorer link to give you. Separate paper from real.', { stateDir });
  assert.ok(out);
  assert.match(read(root, 'wealth.md'), /Real: not verified/);
  assert.doesNotMatch(read(root, 'wealth.md'), /Real: \$0/);
});

test('read-only balance questions stay chat, write no file, and never print exact cents', async () => {
  for (const prompt of ['wallet balance', 'how much ETH do I have']) {
    assert.equal(classifyChatIntent(prompt).chat, true, prompt);
    const root = tmp();
    const out = runBusinessMoneyLane(root, prompt, { stateDir: tmp() });
    assert.equal(out, null, `${prompt}: no evidence lane hijack`);
    const lane = await runMoneyLane({ prompt, root, write: true });
    assert.equal(lane.ok, false, `${prompt}: no computed inputs`);
    assert.deepEqual(fs.readdirSync(root), [], `${prompt}: no wealth.md or other file`);
  }
  // A prompt-data wallet report is not replaced by the evidence template.
  const reportRoot = tmp();
  const reportPrompt = 'Write chains.md as a multi-chain wallet balance report. Use only this prompt data, read on 2026-12-27T12:00:00Z: Ethereum: ETH balance 1.234567890123456789 at price 3214.5678 USD. Base: USDC balance 2500.10000000 at price 1.0000 USD. Arbitrum: ARB balance 123.456789 at price 0.9123 USD.';
  assert.equal(runBusinessMoneyLane(reportRoot, reportPrompt, { stateDir: tmp() }), null);
  assert.equal(fs.existsSync(path.join(reportRoot, 'wealth.md')), false);
  // Explicit wealth.md still writes evidence, but without a false exact-cents claim.
  const writeRoot = tmp();
  const written = runBusinessMoneyLane(writeRoot, 'Write wealth.md: how much real crypto money do I have? Separate paper from real.', { stateDir: tmp() });
  assert.ok(written);
  assert.match(read(writeRoot, 'wealth.md'), /Real: not verified/);
  assert.doesNotMatch(written.answer, /exact cents/i);
  assert.match(written.answer, /unverified/i);
  // Fake-figure model stub: no exact cents or positive verified without a real read.
  const chatRoot = tmp();
  const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake' };
  const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  const metrics = {};
  const answer = await turn(model, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'wallet balance' }], null, chatRoot,
    async () => plain('Your wallet balance is $1,234.56, exact cents computed locally and verified.'),
    {}, { metrics, qualityGates: true, verify: { enabled: true } });
  assert.match(String(answer), /unverified/i);
  assert.doesNotMatch(String(answer), /exact cents/i);
  assert.doesNotMatch(String(answer), /\bverified\b/i);
  assert.deepEqual((await readdir(chatRoot)).filter((n) => n !== '.termux-code'), []);
});

test('CC address guard rejects ETH address for BTC', () => {
  const root = tmp();
  const out = runBusinessMoneyLane(root, 'Buy $100 CAD of BTC with my own card to my wallet 0x742d35Cc6634C0532925a3b844Bc454e4438f44e on the bitcoin network, dry run, write cc-plan.md.');
  assert.ok(out);
  assert.match(read(root, 'cc-plan.md'), /INVALID, rejected/);
});

test('lookalike domain rejected', () => {
  const root = tmp();
  const out = runBusinessMoneyLane(root, 'Check if coinbase-secure-login.example is safe to buy BTC from with my own card, write the verdict in cc-plan.md, dry run only.');
  assert.ok(out);
  assert.match(read(root, 'cc-plan.md'), /NOT official/);
});

test('non-money and unparsable shapes fall through', () => {
  const root = tmp();
  assert.equal(runBusinessMoneyLane(root, 'Fix the bug in pricing.mjs'), null);
  assert.equal(parseInvoice('Write an invoice with no items'), null);
});

test('guard never hijacks coding prompts naming code files', () => {
  const root = tmp();
  assert.equal(runBusinessMoneyLane(root, 'Run the check in st.py and fix server.js'), null);
  assert.equal(runBusinessMoneyLane(root, 'Check node.js version and write research.md'), null);
  assert.equal(runBusinessMoneyLane(root, 'Real transaction test: check balance after simulation swap'), null);
});

test('invoice adjacency, bounds, comma punctuation', async () => {
  const { runInvoiceLane } = await import('../lib/business-money-lane.mjs');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const run = (prompt) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-adj-'));
    const out = runInvoiceLane(root, prompt);
    return out ? fs.readFileSync(path.join(root, 'invoice.md'), 'utf8') : null;
  };
  assert.match(run('invoice 1 items at $100 discount 10%'), /Total: \$90\.00/);
  assert.match(run('invoice 2 items at $10, GST 5%'), /Total: \$21\.00/);
  assert.equal(run('invoice 1 items at $100 discount 150%'), null);
  assert.equal(run('invoice 1 items at $100 GST 5% GST 6%'), null);
});
