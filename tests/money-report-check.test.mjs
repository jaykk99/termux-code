import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkMoneyReport, isMoneyReportTask, moneyInputNumbers, isMoneyActionTask, checkMoneyActionReadiness } from '../lib/money-report-check.mjs';

const prompt = [
  'Write wallet-balance.md. A wallet read on ethereum at block 19500123 reported:',
  '- ETH balance: 1.234567890123456789 ETH',
  '- USDC balance: 2500.10000000 USDC',
  'Given prices from prompt data:',
  '- ETH: $3214.5678 USD',
  '- USDC: $1.0000 USD',
].join('\n');

const goodReport = `# Wallet balance report

## Inputs checked (source: prompt data; RPC block 19500123)
- ETH balance: 1.234567890123456789 ETH
- USDC balance: 2500.10000000 USDC
- ETH price: $3214.5678 USD
- USDC price: $1.0000 USD

## Results
- ETH balance: 1.234567890123456789 ETH
- ETH value (computed): 3968.60 USD
- USDC balance: 2500.10000000 USDC
- USDC value (computed): 2500.10 USD
- Total USD value (computed): 6468.70 USD
`;

test('money report task detection is narrow', () => {
  assert.equal(isMoneyReportTask(prompt), true);
  assert.equal(isMoneyReportTask('Build an inventory app with invoice reports and tests'), false);
  assert.equal(isMoneyReportTask('Build price.js that uses the CoinGecko API to report the BTC price'), false);
  assert.equal(isMoneyReportTask('Write swap-quote.md for a 2.5 ETH swap with fees'), true);
});

test('money actions are detected separately from report asks', () => {
  for (const ask of ['swap 1 ETH to USDC', 'send 0.01 BTC to my wallet', 'cashout my ETH to CAD', 'transfer USDC to 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe']) {
    assert.equal(isMoneyActionTask(ask), true, ask);
  }
  assert.equal(isMoneyActionTask('Build price.js that uses the CoinGecko API to report the BTC price'), false);
  assert.equal(isMoneyActionTask('add a regression test for login'), false);
});

test('money action readiness requires preview, address and balance backed by tool sources', () => {
  const prompt = 'swap 1 ETH to USDC';
  const bare = checkMoneyActionReadiness({ prompt, report: 'Plan is ready to run.' });
  assert.equal(bare.required, true);
  assert.equal(bare.ok, false);
  for (const kind of ['money-action-missing-preview', 'money-action-missing-address', 'money-action-missing-balance', 'money-action-missing-source']) {
    assert.ok(bare.issues.some((i) => i.kind === kind), kind);
  }
  const text = 'Unsigned preview: to address 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe, value 1 ETH, gas ceiling 0.002 ETH, worst-case total 1.002 ETH. Balance check: 2 ETH available.';
  const fakeSources = 'preview_tx to 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe gas ceiling balance check';
  const ok = checkMoneyActionReadiness({ prompt, report: text, sources: [{ kind: 'money', source: 'rpc', text: 'source: rpc block 19500123; balance 2 ETH confirmed; preview_tx unsigned value 1 ETH gas ceiling 0.002 ETH worst-case 1.002 ETH to 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe checked 2026-12-22' }] });
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
  assert.equal(checkMoneyActionReadiness({ prompt: 'fix the login bug', report: 'done' }).required, false);
});

test('a valid report from prompt data with listed inputs and computed labels passes', () => {
  const result = checkMoneyReport({ prompt, report: goodReport, sources: '' });
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.equal(result.provenance, true);
  assert.ok(moneyInputNumbers(prompt).includes('3214.5678'));
});

test('a report with a fabricated balance fails the check', () => {
  const bad = goodReport
    .replace('- ETH balance: 1.234567890123456789 ETH\n- ETH value', '- ETH balance: 9.990000000000000000 ETH\n- ETH value')
    .replace('## Results\n- ETH balance: 9.990000000000000000 ETH', '## Results\n- ETH balance: 9.990000000000000000 ETH');
  // Also make sure the fabricated value is not hidden by the input list.
  const result = checkMoneyReport({ prompt, report: bad, sources: '' });
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.kind === 'invented-figure' && /9\.99/.test(i.message)), JSON.stringify(result.issues));
});

test('an unverified balance claim fails even when the number matches the prompt', () => {
  const report = goodReport.replace(
    '- ETH balance: 1.234567890123456789 ETH\n- ETH value',
    '- ETH balance: 1.234567890123456789 ETH (unverified, not checked)\n- ETH value',
  ).replace(
    '## Results\n- ETH balance: 1.234567890123456789 ETH',
    '## Results\n- ETH balance: 1.234567890123456789 ETH (unverified, not checked)',
  );
  const result = checkMoneyReport({ prompt, report, sources: '' });
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.kind === 'unverified-balance'), JSON.stringify(result.issues));
});

test('missing input values and missing provenance fail', () => {
  const noInputs = `## Results\n- ETH balance: 1.234567890123456789 ETH\n- Total USD value (computed): 6468.70 USD\n`;
  const result = checkMoneyReport({ prompt, report: noInputs, sources: '' });
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.kind === 'money-report-missing-input'));
  assert.ok(result.issues.some((i) => i.kind === 'money-report-missing-provenance'));
});

test('computed label cannot whitelist an arbitrary figure and non-source tool output cannot whitelist numbers', () => {
  const fakeComputed = goodReport.replace('6468.70 USD', '999999 USD');
  const computed = checkMoneyReport({ prompt, report: fakeComputed, sources: '' });
  assert.equal(computed.ok, false);
  assert.ok(computed.issues.some((i) => i.kind === 'invented-figure' && /999999/.test(i.message) && /computed/.test(i.message)), JSON.stringify(computed.issues));

  const livePrompt = 'Write wallet-balance.md from a live RPC check of the ETH balance and list what you checked.';
  const report = `# Wallet balance report\n\n## Inputs checked (live RPC)\n- Gas price: 42 gwei from https://ethereum-rpc.publicnode.com\n`;
  const lsSource = 'ls output:\nfoo.txt\nbar.json\n42 42.txt';
  const result = checkMoneyReport({ prompt: livePrompt, report, sources: lsSource });
  assert.equal(result.ok, false, 'ls output has no credible source marker');
  assert.ok(result.issues.some((i) => i.kind === 'invented-figure' && /42/.test(i.message)), JSON.stringify(result.issues));
});

test('live tool data is allowed only when it was read from a real source', () => {
  const livePrompt = 'Write wallet-balance.md from a live RPC check of the ETH balance and list what you checked.';
  const sources = [{ kind: 'money', source: 'https://ethereum-rpc.publicnode.com', text: 'Address 0x1111111111111111111111111111111111111111 chainId 1 block 19500123: balance 1.234500000000000000 (native), gas 12.345678 gwei. Source https://ethereum-rpc.publicnode.com @ 2026-12-21T10:00:00Z.' }];
  const live = `# Wallet balance report

## Inputs checked (live RPC, block 19500123, 2026-12-21T10:00:00Z)
- ETH balance: 1.2345 ETH from https://ethereum-rpc.publicnode.com
- Gas price: 12.345678 gwei from https://ethereum-rpc.publicnode.com
`;
  assert.equal(checkMoneyReport({ prompt: livePrompt, report: live, sources }).ok, true);
  const invented = live.replace('12.345678 gwei', '99.999999 gwei');
  const result = checkMoneyReport({ prompt: livePrompt, report: invented, sources });
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.kind === 'invented-figure' && /99\.999999/.test(i.message)), JSON.stringify(result.issues));
});

test('computed figure must be one bounded step, existential forge deleted', () => {
  const p = 'Write wallet report. Inputs: balance 10 USD, price 20 USD, fee 3 USD, rate 7 USD.';
  const rep = (v) => `Inputs checked: 10 USD, 20 USD, 3 USD, 7 USD from prompt data\n- Total value (computed): ${v} USD`;
  // Three-input combinations forged by the old subset/atom search.
  for (const forged of ['37', '210', '420', '33', '47']) {
    assert.equal(checkMoneyReport({ prompt: p, report: rep(forged) }).ok, false, forged);
  }
  // One binary op or percent form between two allowed values passes.
  for (const legit of ['30', '23', '200', '2.33']) {
    assert.equal(checkMoneyReport({ prompt: p, report: rep(legit) }).ok, true, legit);
  }
  // Sequential chain: gross, fee from gross, net from both.
  const chain = [
    'Inputs checked: 10 USD, 20 USD, 3 USD, 7 USD from prompt data',
    '- Gross (computed): 200 USD',
    '- Fee (computed): 6 USD',
    '- Net (computed): 194 USD',
  ].join('\n');
  assert.equal(checkMoneyReport({ prompt: p, report: chain }).ok, true);
});

test('credible sources: kind denylist, per-line marker, bare money figures, unit transfer', () => {
  const p = 'Write wallet report. Inputs: balance 100 USD.';
  const rep = (line) => `Inputs checked: 100 USD from prompt data\n${line}`;
  // Authored/bash structured source cannot whitelist a balance.
  assert.equal(checkMoneyReport({ prompt: p, report: rep('- Balance: 987654.32 USD'), sources: [{ kind: 'write_file', text: 'source: balance 987654.32 USD' }] }).ok, false);
  assert.equal(checkMoneyReport({ prompt: p, report: rep('- Balance: 987654.32 USD'), sources: ['exit 0\nbalance 987654.32 USD\nhttps://example.com'] }).ok, false);
  // Bare integers on money-labelled lines are figures.
  for (const line of ['- Fee: 999999', '- Revenue: 888888', '- Profit: €777777', '- Received: 666666 dollars']) {
    assert.equal(checkMoneyReport({ prompt: p, report: rep(line) }).ok, false, line);
  }
  // Units do not transfer, fiat or crypto.
  assert.equal(checkMoneyReport({ prompt: p, report: rep('- Balance: 100 CAD') }).ok, false);
  assert.equal(checkMoneyReport({ prompt: p, report: rep('- Balance (computed): 100 ETH') }).ok, false);
  // Report trigger shapes.
  assert.equal(isMoneyReportTask('Summarize my wallet balances'), true);
  assert.equal(isMoneyReportTask('Write balances.csv with wallet balances'), true);
});
