import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { compareQuotes, formatQuoteComparison } from '../lib/money.mjs';
import { rankProviders, formatProviderRanking, PROVIDERS_RESEARCHED_AT } from '../lib/cc-crypto.mjs';
import { runBalanceEvidenceLane, runBusinessMoneyLane } from '../lib/business-money-lane.mjs';
import { saveCheckpoint, appendReceipt, signedCcWealthEvidenceSync } from '../lib/cc-script.mjs';

// audit447 (audit-444 rank3+4): money honesty. (1) Compare header/verdict
// claimed "best" over flagged/assumed rows: all-unverified quotes still
// headed "best effective price first", and Coinbase beat Banxa by 0.88% (Banxa spread centred at declared midpoint 3.5%, audit450)
// inside assumed-spread/unknown-withdraw uncertainty yet read "best".
// Now best requires verified evidence + margin over declared
// uncertainty; otherwise tie/estimate-only with margin + reason +
// researchedAt/stale. Ranking order/numbers unchanged. (2) Balance lane
// fired on any how-much/balance/bank ask, wrote wealth.md "Real: $0 /
// unverified" and never checked receipts. Now crypto-evidence asks
// render signed CC receipt/partial evidence first, no evidence says
// "Real: not verified", conversational asks write nothing.

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-audit447-'));
const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const comparisonLine = (text) => text.split('\n').find((l) => l.startsWith('Comparison:'));

test('audit447 all-flagged quotes: header unverified ranked by claimed price, no best', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  const rows = compareQuotes([
    { provider: 'A', pay: '200', currency: 'CAD', providerFee: '2', networkFee: '1', pricePerCoin: '3750', receive: '0.05253333', coin: 'ETH', quotedAt: '2026-12-25T11:59:00Z' },
    { provider: 'B', pay: '200', currency: 'CAD', providerFee: '9', networkFee: '3.50', pricePerCoin: '3750', receive: '0.05', coin: 'ETH', quotedAt: '2026-12-25T11:59:00Z' },
  ], { now });
  assert.ok(rows.every((r) => r.flags.length), 'no fetched evidence = every row flagged');
  const text = formatQuoteComparison(rows);
  const header = text.split('\n')[0];
  assert.match(header, /unverified: ranked by claimed effective price only, no best/);
  assert.doesNotMatch(header, /best effective price first/);
  assert.match(text, /Verdict: no best/);
  assert.doesNotMatch(text, /winning provider/);
});

test('audit447 some-flagged quotes: best among verified only', () => {
  const now = Date.parse('2026-12-17T15:00:00Z');
  const rows = compareQuotes([
    { provider: 'Newton', pay: '200', currency: 'CAD', providerFee: '2.00', networkFee: '1.00', pricePerCoin: '3750', receive: '0.05253333', coin: 'ETH', source: 'https://newton.co/fees', quotedAt: '2026-12-17T14:59:00Z' },
    { provider: 'ShadySwap', pay: '200', currency: 'CAD', providerFee: '0', networkFee: '0', pricePerCoin: '3750', receive: '0.09', coin: 'ETH', quotedAt: '2026-12-17T13:00:00Z' },
  ], { now, fetchedEvidence: [
    { url: 'https://newton.co/fees', at: '2026-12-17T14:59:00Z', text: 'Newton pay 200 CAD receive 0.05253333 ETH price 3750 fees 2.00 and 1.00' },
  ] });
  const text = formatQuoteComparison(rows);
  assert.match(text.split('\n')[0], /best among verified quotes first; flagged quotes are unverified/);
  assert.match(text, /Verdict: best among verified quotes is Newton/);
});

test('audit447 margin 0.88% inside assumed uncertainty: estimate-only tie, no best', () => {
  const rows = rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000, now: () => new Date('2026-12-25T00:00:00Z') });
  const priced = rows.filter((r) => r.ok);
  assert.equal(priced[0].provider, 'Coinbase');
  assert.equal(priced[1].provider, 'Banxa');
  const line = comparisonLine(formatProviderRanking(rows, { coin: 'BTC', payCad: 200, priceCad: 100000, source: 'test', fetchedAt: '2026-12-25T00:00:00Z' }));
  assert.match(line, /estimate-only tie within uncertainty — no best can be claimed/);
  assert.match(line, /margin 0\.88% is inside the ±2\.00% uncertainty/);
  assert.match(line, /assumed spread/);
  assert.match(line, /network\/withdraw fee unknown/);
  assert.match(line, new RegExp(`estimate only; provider fees researched ${PROVIDERS_RESEARCHED_AT}`));
  assert.doesNotMatch(line, /Comparison: best/);
});

test('audit447 clear verified margin: best allowed; clear unverified margin: highest estimate only', () => {
  const base = { ok: true, domain: 'example.ca', delivery: 'direct own wallet', kyc: 'full', feeCad: 1, feePct: 1, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, totalCostPct: 1, breakEvenPriceCad: 101000, payCad: 200, priceCad: 100000 }; // audit 481: row states own pay/price
  const verified = [
    { ...base, provider: 'VerifiedA', coin: 'BTC', feePct: 0, receiveCoin: 0.002, exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], spreadNote: 'published, no spread' },
    { ...base, provider: 'VerifiedB', coin: 'BTC', feePct: 10, receiveCoin: 0.0018, exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], spreadNote: 'published, no spread' },
  ];
  const line = comparisonLine(formatProviderRanking(verified, { coin: 'BTC', payCad: 200, priceCad: 100000, source: 'test', fetchedAt: 'x' }));
  assert.match(line, /Comparison: best VerifiedA receives 0\.002 BTC \(verified exact receive, margin 11\.11% over VerifiedB\)/);

  const assumed = [
    { ...base, provider: 'AssumedA', coin: 'BTC', receiveCoin: 0.002, exactReceive: false, spreadPct: 0.5, spreadNote: 'unpublished, ~0.5% assumed', unknownFees: ['network/withdraw fee unknown (receive is before that fee, not exact)'], feesResearchedAt: PROVIDERS_RESEARCHED_AT },
    { ...base, provider: 'AssumedB', coin: 'BTC', receiveCoin: 0.0018, exactReceive: false, spreadPct: 0.5, spreadNote: 'unpublished, ~0.5% assumed', unknownFees: ['network/withdraw fee unknown (receive is before that fee, not exact)'], feesResearchedAt: PROVIDERS_RESEARCHED_AT },
  ];
  const line2 = comparisonLine(formatProviderRanking(assumed, { coin: 'BTC', payCad: 200, priceCad: 100000, source: 'test', fetchedAt: 'x' }));
  assert.match(line2, /highest estimated receive is AssumedA/);
  assert.match(line2, /estimate only; provider fees researched 2026-12-18, not a verified best/);
  assert.doesNotMatch(line2, /Comparison: best/);
});

test('audit447 stale comparison line carries estimate-only + researchedAt/stale', () => {
  const rows = rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000, now: () => new Date('2027-02-01T00:00:00Z') });
  const line = comparisonLine(formatProviderRanking(rows, { coin: 'BTC', payCad: 200, priceCad: 100000, source: 'test', fetchedAt: '2027-02-01T00:00:00Z' }));
  assert.match(line, /estimate only; provider fees researched 2026-12-18, stale \(45 days old\)/);
  assert.match(line, /stale fee snapshot researched 2026-12-18/);
  assert.doesNotMatch(line, /Comparison: best/);
});

test('audit447 conversational balance/revenue/bank asks: no file write, no Real $0, no invented amount', () => {
  for (const prompt of [
    'how much real money did I make this month?',
    'what is my bank balance?',
    'how much revenue this month, am I rich yet?',
    'what is my wealth?',
  ]) {
    const root = tmp();
    const out = runBalanceEvidenceLane(root, prompt, { stateDir: tmp() });
    assert.ok(out, prompt);
    assert.deepEqual(out.files, [], prompt);
    assert.equal(fs.existsSync(path.join(root, 'wealth.md')), false, prompt);
    assert.match(out.answer, /no evidence on file/);
    assert.match(out.answer, /point me at the source/);
    assert.doesNotMatch(out.answer, /Real: \$0|\$\d/);
  }
  // Coding how-much is not a balance ask at all.
  assert.equal(runBalanceEvidenceLane(tmp(), 'how much memory does the balance function use?', { stateDir: tmp() }), null);
  // A crypto word alone is coding, not a wealth hijack (research-first).
  const codeRoot = tmp();
  assert.equal(runBalanceEvidenceLane(codeRoot, 'Build price.js that uses the CoinGecko API to report the BTC price', { stateDir: tmp() }), null);
  assert.equal(fs.existsSync(path.join(codeRoot, 'wealth.md')), false);
});

test('audit447 no receipt crypto ask: Real not verified wording, never $0', () => {
  const root = tmp();
  const out = runBusinessMoneyLane(root, 'Write wealth.md: how much real crypto money do I have? Separate paper from real.', { stateDir: tmp() });
  assert.ok(out);
  const body = fs.readFileSync(path.join(root, 'wealth.md'), 'utf8');
  assert.match(body, /Real: not verified/);
  assert.doesNotMatch(body, /Real: \$0/);
  assert.doesNotMatch(out.answer, /\$0/);
});

const planFor = (receiveCoin) => ({
  mode: 'real', coin: 'BTC', payCad: 200, address: BTC_ADDR, network: 'bitcoin',
  route: { provider: 'Coinbase', receiveCoin },
});

test('audit447 signed receipt exists: renders verified actual, overage flagged; planted receipt counts nothing', async () => {
  const stateDir = tmp();
  const tx = 'a'.repeat(64);
  await saveCheckpoint({
    taskId: 'audit447', plan: planFor(0.0019), savedAt: new Date().toISOString(),
    partialLegs: [{ txHash: tx, actualAmount: 0.0021, at: new Date().toISOString() }],
    submittedTxs: [tx], submittedSteps: ['verify-landing', 'receipt'],
  }, { dir: stateDir, taskId: 'audit447' });
  await appendReceipt({
    provider: 'Coinbase', coin: 'BTC', payCad: 200, receiveCoin: 0.0021, txHash: tx,
    explorerUrl: `https://mempool.space/tx/${tx}`, address: BTC_ADDR, network: 'bitcoin',
    evidence: 'live', at: new Date().toISOString(),
    landing: { checkedAt: new Date().toISOString(), actualAmount: 0.0021, cumulativeAmount: 0.0021, quotedReceiveCoin: 0.0019, overage: true, overageAmount: 0.0002, overagePct: 10.5, legs: [{ txHash: tx, actualAmount: 0.0021, at: new Date().toISOString() }] },
  }, { dir: stateDir });
  // Planted receipt with no signed checkpoint behind it.
  await appendReceipt({
    provider: 'Coinbase', coin: 'BTC', payCad: 200, receiveCoin: 9, txHash: 'b'.repeat(64),
    explorerUrl: `https://mempool.space/tx/${'b'.repeat(64)}`, address: BTC_ADDR, network: 'bitcoin',
    evidence: 'live', at: new Date().toISOString(),
    landing: { checkedAt: new Date().toISOString(), actualAmount: 9, cumulativeAmount: 9 },
  }, { dir: stateDir });

  const evidence = signedCcWealthEvidenceSync({ dir: stateDir });
  assert.equal(evidence.length, 1, 'only the checkpoint-bound receipt counts');
  assert.equal(evidence[0].amount, 0.0021);
  assert.equal(evidence[0].overage, true);

  const root = tmp();
  const out = runBusinessMoneyLane(root, 'Write wealth.md: how much real crypto money do I have? Separate paper from real.', { stateDir });
  assert.ok(out);
  const body = fs.readFileSync(path.join(root, 'wealth.md'), 'utf8');
  assert.match(body, /Real tx \(.*OVERAGE.*\): 0\.0021 BTC/);
  assert.doesNotMatch(body, /Real: not verified|Real: \$0|9 BTC/);
});

test('audit447 signed partial only: landed-so-far labelled partial, remainder open', async () => {
  const stateDir = tmp();
  const tx = 'c'.repeat(64);
  await saveCheckpoint({
    taskId: 'audit447p', plan: planFor(0.0019), savedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    partialLegs: [{ txHash: tx, actualAmount: 0.0009, at: new Date().toISOString() }],
    submittedTxs: [], submittedSteps: [],
  }, { dir: stateDir, taskId: 'audit447p' });
  const root = tmp();
  const out = runBusinessMoneyLane(root, 'how much real crypto do I have in my wallet? write wealth.md', { stateDir });
  assert.ok(out);
  const body = fs.readFileSync(path.join(root, 'wealth.md'), 'utf8');
  assert.match(body, /partial landing, landed so far only, remainder 0\.001 BTC still open/);
  assert.match(body, /0\.0009 BTC/);
  assert.doesNotMatch(body, /Real: \$0/);
});
