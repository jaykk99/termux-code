import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySource, rankSearchResults, moneyClaims, placeholderClaims,
  moneyCrossCheckIssues, staleClaimIssues, assessSimulationFlow,
  validateRealEvidence, wealthReportLines,
} from '../lib/evidence.mjs';
import { analyzeResearch } from '../lib/research-gate.mjs';
import { ddgSearch, fetchUrlText, isSearchSuccess, resetSearchState } from '../lib/web.mjs';
import { checkAddress, runMoneyTool } from '../lib/money.mjs';
import { taskReportText } from '../lib/task-report.mjs';

const ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';

test('primary sources rank first; blogs/forums/social are secondary', () => {
  assert.equal(classifySource('https://nodejs.org/en/about/releases/', 'node lts'), 'primary');
  assert.equal(classifySource('https://docs.coingecko.com/reference/simple-price', 'coingecko price'), 'primary');
  assert.equal(classifySource('https://etherscan.io/address/' + ADDR, 'wallet balance'), 'primary');
  assert.equal(classifySource('https://medium.com/@x/node-lts', 'node lts'), 'secondary');
  assert.equal(classifySource('https://www.reddit.com/r/node/comments/1', 'node'), 'secondary');
  const ranked = rankSearchResults([
    { title: 'blog', href: 'https://medium.com/@x/a', snippet: '' },
    { title: 'official', href: 'https://nodejs.org/en/about/releases/', snippet: '' },
    { title: 'random', href: 'https://example.com/page', snippet: '' },
  ], 'node lts release');
  assert.deepEqual(ranked.map((r) => r.title), ['official', 'random', 'blog']);
  assert.equal(ranked[0].sourceClass, 'primary');
});

test('web_search labels snippets as leads, not facts, primary first', async () => {
  resetSearchState();
  const html = `
    <a class="result__a" href="https://medium.com/@x/node">Blog take</a>
    <a class="result__snippet" href="#">Node 99 is current, price $5</a>
    <a class="result__a" href="https://nodejs.org/en/about/releases/">Node releases</a>
    <a class="result__snippet" href="#">official schedule</a>`;
  const out = await ddgSearch('node lts release', { fetchImpl: async () => new Response(html) });
  assert.equal(isSearchSuccess(out), true);
  assert.match(out, /snippets are never evidence/);
  assert.match(out, /snippet \(lead only, not a fact\)/);
  assert.ok(out.indexOf('[primary] Node releases') < out.indexOf('[secondary] Blog take'));
});

test('fetch_url stamps fetched time and source', async () => {
  const out = await fetchUrlText('https://nodejs.org/en/about/releases/', {
    fetchImpl: async () => new Response('<html><body>' + 'release schedule '.repeat(80) + '</body></html>',
      { headers: { 'content-type': 'text/html' } }),
  });
  assert.match(out, /Fetched: \d{4}-\d{2}-\d{2}T.* · source: https:\/\/nodejs\.org/);
});

test('money claims need a second fetched source domain', () => {
  const text = 'Current price: $3750.10 per ETH.\nSource: https://a.example/price\n';
  const one = [{ url: 'https://a.example/price', text: 'ETH price 3750.10 USD today' }];
  assert.equal(moneyCrossCheckIssues(text, one).length, 1);
  const two = [...one, { url: 'https://b.example/eth', text: 'last trade 3750.10' }];
  assert.deepEqual(moneyCrossCheckIssues(text, two), []);
  // Same domain twice is not a second source.
  const same = [...one, { url: 'https://a.example/other', text: '3750.10 again' }];
  assert.equal(moneyCrossCheckIssues(text, same).length, 1);
  // Labelled simulation is not a real-money claim.
  assert.deepEqual(moneyCrossCheckIssues('SIMULATION price: $3750.10', []), []);
  assert.equal(moneyClaims(text)[0].amounts[0], '3750.10');
});

test('placeholder and fake numbers are flagged', () => {
  assert.equal(placeholderClaims('Balance: $1234.56').length, 1);
  assert.equal(placeholderClaims('tx 0x' + 'ab'.repeat(32)).length, 1);
  assert.equal(placeholderClaims('TODO price').length, 1);
  assert.equal(placeholderClaims('**[Insert extracted details here]**').length, 1);
  assert.deepEqual(placeholderClaims('Balance read on-chain at block 123.'), []);
});

test('stale current claims are flagged; fresh ones are not', () => {
  const now = Date.parse('2026-12-17T16:00:00Z');
  const stale = staleClaimIssues('Current price as of January 3, 2025: $10', [], { now });
  assert.equal(stale.length, 1);
  assert.deepEqual(staleClaimIssues('Current price as of December 16, 2026: $10', [], { now }), []);
  const oldFetch = staleClaimIssues('Price: $10', [{ url: 'https://a.example', text: '10', fetchedAt: '2026-12-17T10:00:00Z' }], { now });
  assert.equal(oldFetch.length, 1);
});

test('research gate rejects invented money, accepts cross-checked money', () => {
  const fetched = [
    { url: 'https://a.example/price', text: 'ETH price 3750.10 USD', fetchedAt: new Date().toISOString() },
  ];
  const bad = analyzeResearch('Current price: $9999.99\nSource: https://a.example/price\n', { fetched });
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some((i) => i.kind === 'money-cross-check' || i.kind === 'placeholder-claim'));
  const goodFetched = [...fetched, { url: 'https://b.example/eth', text: 'price 3750.10 last', fetchedAt: new Date().toISOString() }];
  const good = analyzeResearch(
    'Current price: $3750.10\nSource: https://a.example/price\nSource: https://b.example/eth\n',
    { fetched: goodFetched });
  assert.equal(good.ok, true, JSON.stringify(good.issues));
});

test('simulation must be labelled and followed by a real test', () => {
  const unlabelled = assessSimulationFlow({ requested: true, texts: ['simulated balance $500'], checks: [] });
  assert.equal(unlabelled.ok, false);
  assert.ok(unlabelled.issues.some((i) => /SIMULATION/.test(i)));
  assert.ok(unlabelled.issues.some((i) => /real test/.test(i)));
  const labelledNoReal = assessSimulationFlow({
    requested: true, texts: ['SIMULATION balance $500'],
    checks: [{ command: 'node sim.mjs', status: 'passed' }],
  });
  assert.equal(labelledNoReal.ok, false);
  const complete = assessSimulationFlow({
    requested: true,
    texts: ['SIMULATION balance $500\nReal test: live chain read at block 123'],
    checks: [{ command: 'node --test', status: 'passed' }],
  });
  assert.equal(complete.ok, true, JSON.stringify(complete.issues));
  assert.equal(assessSimulationFlow({ requested: false, texts: ['real code'], checks: [] }).ok, true);
});

test('wealth proof: Real only from live evidence, paper never mixed', () => {
  const none = wealthReportLines({}).join('\n');
  assert.match(none, /Real: not verified/);
  assert.doesNotMatch(none, /Real: \$0/);
  assert.match(none, /Paper\/sim: none recorded/);

  const lines = wealthReportLines({
    realEvidence: [
      { kind: 'wallet-balance', harnessVerified: true, amount: '0.5', asset: 'ETH', address: ADDR, block: 123,
        checkedAt: '2026-12-17T16:00:00Z', evidenceUrl: 'https://etherscan.io/address/' + ADDR },
      { kind: 'receipt', harnessVerified: true, amount: '25', asset: 'CAD', checkedAt: '2026-12-17T16:00:00Z',
        evidenceUrl: 'https://payments.stripe.com/receipt/1' },
      { kind: 'wallet-balance', amount: '999', asset: 'ETH', note: 'simulated',
        evidenceUrl: 'https://etherscan.io/address/' + ADDR, block: 1 },
      { kind: 'tx', amount: '10', asset: 'USD', evidenceUrl: 'https://example.com/x', checkedAt: '2026-12-17T16:00:00Z' },
    ],
    paperEvidence: [{ kind: 'paper-trade', amount: '10000', asset: 'USD' }],
  }).join('\n');
  assert.match(lines, /Real: CAD 25\.00 plus crypto below/);
  assert.match(lines, /Real wallet-balance: 0\.5 ETH/);
  assert.match(lines, /block 123/);
  assert.match(lines, /Not counted as real: wallet-balance 999/);
  assert.match(lines, /Not counted as real: tx 10/);
  assert.match(lines, /SIMULATION paper-trade: 10000 USD/);
  assert.ok(!/Real:.*10000/.test(lines), 'paper leaked into Real');
  assert.equal(validateRealEvidence({ kind: 'tx', harnessVerified: true, amount: 1, asset: 'ETH',
    txHash: '0x' + 'cd'.repeat(32), evidenceUrl: 'https://etherscan.io/tx/0x' + 'cd'.repeat(32) }).ok, true);
});

test('check_address reads block and returns explorer link, read methods only', async () => {
  const methods = [];
  const fetchImpl = async (url, opts) => {
    const { method } = JSON.parse(opts.body);
    methods.push(method);
    const result = { eth_chainId: '0x1', eth_getBalance: '0xde0b6b3a7640000',
      eth_getTransactionCount: '0x7', eth_gasPrice: '0x4a817c800', eth_blockNumber: '0x1234' }[method];
    return { json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  const r = await checkAddress({ address: ADDR, rpcUrl: 'http://localhost:8545', fetchImpl,
    now: () => new Date('2026-12-17T16:00:00Z') });
  assert.equal(r.ok, true);
  assert.equal(r.block, 0x1234);
  assert.equal(r.explorerUrl, 'https://etherscan.io/address/' + ADDR);
  assert.ok(methods.includes('eth_blockNumber'));
  const viaTool = await runMoneyTool({ action: 'wealth_report', realEvidence: [], paperEvidence: [{ kind: 'paper', amount: 5, asset: 'USD' }] });
  assert.match(viaTool, /Real: not verified/);
  assert.doesNotMatch(viaTool, /Real: \$0/);
  assert.match(viaTool, /SIMULATION paper: 5 USD/);
});

test('task report omits unverified Real $0 on money tasks with no recorded evidence', () => {
  const report = taskReportText({
    reportPrompt: 'check my wallet balance and tell me my profit',
    reportSteps: [], summaryFiles: [], summaryChecks: [], summaryPlan: [],
    verification: 'not_run', stopReason: 'incomplete',
  });
  assert.doesNotMatch(report, /Real: \$0/);
  assert.doesNotMatch(report, /## Wealth proof/);
  const mockOnly = taskReportText({
    reportPrompt: 'build a ledger with fixture numbers',
    mockEvidence: [{ kind: 'mock-balance', amount: '100', asset: 'CAD' }],
    reportSteps: [], summaryFiles: [], summaryChecks: [], summaryPlan: [],
  });
  assert.match(mockOnly, /Real: not verified/);
  assert.match(mockOnly, /SIMULATION mock\/fixture: 100 CAD/);
  assert.doesNotMatch(mockOnly, /Real: \$0/);
  const withEvidence = taskReportText({
    reportPrompt: 'check my wallet',
    wealthEvidence: [{ kind: 'wallet-balance', harnessVerified: true, amount: '1', asset: 'ETH', address: ADDR,
      block: 42, checkedAt: '2026-12-17T16:00:00Z', evidenceUrl: 'https://etherscan.io/address/' + ADDR }],
    paperEvidence: [{ kind: 'paper', amount: '777', asset: 'USD' }],
    reportSteps: [], summaryFiles: [], summaryChecks: [], summaryPlan: [],
  });
  assert.match(withEvidence, /Real wallet-balance: 1 ETH/);
  assert.match(withEvidence, /SIMULATION paper: 777 USD/);
});
