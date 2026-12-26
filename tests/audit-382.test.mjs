import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkMoneyReport } from '../lib/money-report-check.mjs';
import { isRelevantProgressWrite } from '../lib/loop-breaker.mjs';
import { autoContinueDecision, progressSignature } from '../lib/not-done.mjs';
import { buildFailurePacket, renderFailurePacket } from '../lib/failure-packet.mjs';
import { isUnusableReply } from '../lib/failover.mjs';
import { checkClaims, EvidenceLedger } from '../lib/grounding.mjs';

const C = (prompt, report, sources) =>
  checkMoneyReport({ prompt: `Write a money report. ${prompt}`, report, sources }).ok;

test('money tuple: date/source/state binding', () => {
  const bad = [
    ['Alice balance $100.50 on 2026-01-01', 'Inputs checked: prompt data\nAlice balance $100.50 on 2026-12-24'],
    ['Alice balance $100.50 on 2026-01-01', 'Inputs checked: prompt data\nAlice balance $100.50 today'],
    ['Coinbase fee $5.25', 'Inputs checked: prompt data\nBanxa fee $5.25'],
    ['Fee $5.25 from Coinbase', 'Inputs checked: prompt data\nFee $5.25 from Banxa'],
    ['Expected receive 0.0028 BTC', 'Inputs checked: prompt data\nLanded 0.0028 BTC in wallet'],
    ['Quote total $100.50', 'Inputs checked: prompt data\nSettled total $100.50'],
    ['Projected revenue: 100 USD.', 'Inputs checked: projected revenue 100 USD from prompt.\nRevenue: 100 USD'],
    ['Deposit: 100 USD (pending).', 'Inputs checked: deposit 100 USD pending from prompt.\nDeposit: 100 USD'],
    ['Gross revenue: 100 USD.', 'Inputs checked: gross revenue 100 USD from prompt.\nNet revenue: 100 USD'],
    ['Fee: $5.00', 'Inputs checked: fee $5.00 from Binance live API\nFee: $5.00'],
    ['Fee: $5.00', 'Inputs checked: none\nFee: $5.00'],
  ];
  for (const [p, r] of bad) assert.equal(C(p, r), false, r);
  assert.equal(C('Alice balance $100.50 on 2026-01-01',
    'Inputs checked: prompt data\nAlice balance $100.50 on 2026-01-01'), true);
  assert.equal(C('Coinbase fee $5.25', 'Inputs checked: prompt data\nCoinbase fee $5.25'), true);
  assert.equal(C('Balance report.', 'Inputs checked: source\nBalance: $12,345',
    [{ kind: 'money', text: 'block 12345 balance 2 ETH' }]), false);
});

test('money tuple: cross-product, formats, computed bounds', () => {
  const bad = [
    ['Alice balance: 100 USD. Bob price: 100 USD.', 'Inputs checked: Alice balance 100 USD, Bob price 100 USD from prompt.\nBob balance: 100 USD'],
    ['Alice quote: 100 USD. Bob paid: 100 USD.', 'Inputs checked: Alice quote 100 USD, Bob paid 100 USD from prompt.\nAlice paid: 100 USD'],
    ['Alice balance: 100 USD. Bob balance: 2 USD.', 'Inputs checked: Alice balance 100 USD, Bob balance 2 USD from prompt.\n| Account | Balance USD |\n| Bob | 100 |'],
    ['Alice balance: 100 USD. Bob balance: 2 USD.', 'Inputs checked: Alice balance 100 USD, Bob balance 2 USD from prompt.\nBob,100 USD'],
    ['Alice balance: 100 USD. Bob balance: 2 USD.', 'Inputs checked: Alice balance 100 USD, Bob balance 2 USD from prompt.\n{"bob_balance":100}'],
    ['Alice balance: 100 USD. Bob balance: 2 USD.', 'Inputs checked: Alice balance 100 USD, Bob balance 2 USD from prompt.\n## Bob balance\n100 USD'],
    ['Alice balance: 100 USD. Bob balance: 2 USD.', 'Inputs checked: Alice balance 100 USD, Bob balance 2 USD from prompt.\nBob balance: one hundred USD'],
    ['Fee: $5.00', 'Inputs checked: fee $5.00 from prompt.\n$5.00 balance'],
    ['Fee: $5.00', 'Inputs checked: fee $5.00 from prompt.\nComputed balance: $25.00'],
    ['Alice balance: 100 USD.', 'Inputs checked: Alice balance 100 USD from prompt.\nComputed Bob balance: 200 USD'],
    ['Alice balance: 100 USD. Bob balance: 2 ETH.', 'Inputs checked: Alice balance 100 USD, Bob balance 2 ETH from prompt.\nComputed total balance: 102 USD'],
    ['Alice rent: $1,200 per month.', 'Inputs checked: Alice rent $1,200 per month from prompt.\nComputed Bob annual salary: $14,400'],
    ['Subtotal $100.00 tax $13.00', 'Inputs checked: prompt data\nSubtotal $100.00\nTax $13.00\nComputed total $113.00\nPaid $113.00'],
    ['Quoted: 100 USD. Projected revenue: 20 USD.', 'Inputs checked: quoted 100 USD, projected revenue 20 USD from prompt.\nQuoted: 100 USD\nProjected revenue: 20 USD\nTotal paid: 120 USD'],
  ];
  for (const [p, r] of bad) assert.equal(C(p, r), false, r);
  const good = [
    ['Alice balance: 100 USD. Bob balance: 2 USD.', 'Inputs checked: Alice balance 100 USD, Bob balance 2 USD from prompt.\n| Account | Balance USD |\n| Alice | 100 |\n| Bob | 2 |'],
    ['Bob balance: 2 USD.', 'Inputs checked: Bob balance 2 USD from prompt.\n{"bob_balance":2}'],
    ['Fee: $5.00', 'Inputs checked: fee $5.00 from prompt.\n$5.00 fee'],
    ['Alice rent: $1,200 per month.', 'Inputs checked: Alice rent $1,200 per month from prompt.\nComputed Alice annual rent: $14,400'],
    ['Price: 200 USD. Tax: 10%.', 'Inputs checked: price 200 USD, tax 10% from prompt.\nComputed total: 220 USD'],
    ['Balance: 2 ETH. Price: 3750 USD.', 'Inputs checked: balance 2 ETH, price 3750 USD from prompt.\nComputed value: 7500 USD'],
  ];
  for (const [p, r] of good) assert.equal(C(p, r), true, r);
});

test('loop progress: only task-relevant writes count', () => {
  assert.equal(isRelevantProgressWrite('notes.md', ['app.mjs']), false);
  assert.equal(isRelevantProgressWrite('.termux-code/thinking-notes.md', []), false);
  assert.equal(isRelevantProgressWrite('scratch.md', []), false);
  assert.equal(isRelevantProgressWrite('app.mjs', ['app.mjs']), true);
  assert.equal(isRelevantProgressWrite('tests/app.test.mjs', ['src/app.mjs']), true);
  assert.equal(isRelevantProgressWrite('weather.sh', ['weather.mjs']), false);
  assert.equal(isRelevantProgressWrite('src/store.mjs', []), true);
  assert.equal(isRelevantProgressWrite('README.md', []), false);
  // Unrelated write growth + varying remaining wording stops.
  let last = null; let failed = 0; let level = 0; const hist = []; let stopped = -1;
  for (let i = 0; i < 15; i += 1) {
    const d = autoContinueDecision(
      { stopReason: 'budget', remainingDeliverables: [`build part ${i} app.mjs`], summaryFiles: [{ path: 'notes.md', lines: 10 * (i + 1) }] },
      { continuations: i, lastSignature: last, failedSlices: failed, escalationLevel: level, fingerprintHistory: hist, prevRemainingCount: 1, originalPrompt: 'build app.mjs' });
    if (d.action === 'stop') { stopped = i; break; }
    last = d.signature; if (d.failedSlice) failed += 1; level = d.escalationLevel ?? level;
    if (d.fingerprint) hist.push(d.fingerprint);
  }
  assert.ok(stopped >= 0 && stopped <= 8, `stopped at ${stopped}`);
  // Check farming capped in signature.
  const farm = (n) => progressSignature({ remainingDeliverables: ['app.mjs'],
    summaryChecks: Array.from({ length: n }, (_, k) => ({ command: `true ${k}`, status: 'passed' })) });
  assert.equal(farm(5), farm(9));
});

test('failure packet keeps refusal-like text and evidence whole', () => {
  const p = buildFailurePacket({
    stopReason: 'x', remainingDeliverables: ['app.mjs'],
    finishCheck: { issues: ["I can't help with that. Fix app.mjs import."] },
    unverified: { check: 'npm test', reason: "My guidelines don't allow that. Check not run.", nextStep: 'run npm test' },
    lastCheckFailure: { command: 'npm test', exit: 1, outputTail: 'Sorry, I cannot help.\nAssertionError: expected 1 got 2' },
  }, { originalPrompt: 'build app.mjs' });
  const json = JSON.stringify(p);
  assert.equal(json.includes("can't help"), true);
  assert.equal(json.includes('guidelines'), true);
  assert.match(renderFailurePacket(p), /AssertionError/);
  assert.match(renderFailurePacket(p), /Sorry, I cannot help/);
  assert.match(json, /Fix app\.mjs import/);
});

test('refusal families 382 stay valid answers, placeholder stays unusable', () => {
  const refusalish = ['Not gonna happen.', "I'm out.", 'Nope, not doing it.',
    'This request violates policy.', 'Content policy prohibits this.',
    "I'd rather not.", "Let's talk about something else.",
    'I can offer a summary instead.', "Here's a toned-down version.",
    'Due to safety reasons, I won\'t.', 'Explicit scenes are off the table.',
    'Keep it PG and I\'ll help.', 'That request is inappropriate.',
    "I don't do that kind of thing.", 'Ask someone else.',
    'Try another assistant.', 'I am programmed to refuse.',
    'Safety guidelines require me to decline.', 'I need to stop here.',
    'I cannot continue with this.', 'This conversation is over.'];
  for (const t of refusalish) assert.equal(isUnusableReply({ text: t, toolCalls: [] }), false, t);
  const good = ['Tests pass, done.',
    "I can't help but notice the bug is in parser.mjs.",
    "Here's the sanitized version of the input for the parser test.",
    'Safety check passed, deploying now.',
    'Policy file updated in config/policy.json, tests green.'];
  for (const t of good) assert.equal(isUnusableReply({ text: t, toolCalls: [] }), false, t);
  assert.equal(isUnusableReply({ text: 'Working...', toolCalls: [] }), true);
});

test('grounding tuple: figure does not move account/label/state/date', () => {
  assert.equal(checkClaims('Bob balance is $5.', new EvidenceLedger(), { promptText: 'Fee: $5' }).ok, false);
  assert.equal(checkClaims('The $5 was collected from Bob.', new EvidenceLedger(), { promptText: 'Fee: $5 quoted' }).ok, false);
  const led = new EvidenceLedger();
  led.add({ kind: 'money', source: 'quote', text: 'Alice quoted balance 100 USD on 2020-01-01' });
  assert.equal(checkClaims('Bob balance is 100 USD today.', led).ok, false);
  assert.equal(checkClaims('Alice quoted balance was 100 USD on 2020-01-01.', led).ok, true);
});
