/**
 * Audit 450 (audit-449 rank3+4+5): legit CC/money only.
 * (1) Historical landed receipt >30d vanished from wealth (stale
 * checkedAt rejected every kind). Tx/receipt/payout now exempt,
 * labelled landed + checked date + current balance not re-read;
 * wallet-balance stale still rejected, balance lane offers live
 * recheck. Signed binding unchanged: planted old receipt = nothing.
 * (2) Identical verify candidates had no selector. Blocker now lists
 * a short handle (saved time + task suffix); owner prompt
 * "verify tx ... candidate <handle>" / "saved <time>" resolves a
 * unique handle, wrong/ambiguous blocks. Model args handle ignored.
 * (3) Banxa spread modelled 3% vs declared 2-4% + partner 0-1%
 * (midpoint 3.5%) overstated receive and biased route pick. Declared
 * range spreads now centre at midpoint generally, uncertainty =
 * half-width; single assumed spread unchanged; researchedAt same.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { validateRealEvidence, wealthReportLines } from '../lib/evidence.mjs';
import {
  saveCheckpoint, appendReceipt, signedCcWealthEvidenceSync,
  resolveVerifyCheckpoint, ownerCandidateHandleFromPrompt, parseCcIntent, runCcScript,
} from '../lib/cc-script.mjs';
import { rankProviders, formatProviderRanking, providerRowUncertainty, declaredSpreadRange, PROVIDERS_RESEARCHED_AT } from '../lib/cc-crypto.mjs';
import { runBalanceEvidenceLane } from '../lib/business-money-lane.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-audit450-'));
const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const old = () => new Date(Date.now() - 31 * 86400_000).toISOString();
const planFor = (receiveCoin = 0.0019) => ({
  mode: 'real', coin: 'BTC', payCad: 200, address: BTC_ADDR, network: 'bitcoin',
  route: { provider: 'Coinbase', receiveCoin },
});

test('450 31d signed tx receipt still counts, labelled historical, balance not re-read', async () => {
  const stateDir = tmp();
  const tx = 'a'.repeat(64);
  const checkedAt = old();
  await saveCheckpoint({
    taskId: 'audit450', plan: planFor(), savedAt: checkedAt,
    partialLegs: [{ txHash: tx, actualAmount: 0.0019, at: checkedAt }],
    submittedTxs: [tx], submittedSteps: ['verify-landing', 'receipt'],
  }, { dir: stateDir, taskId: 'audit450' });
  await appendReceipt({
    provider: 'Coinbase', coin: 'BTC', payCad: 200, receiveCoin: 0.0019, txHash: tx,
    explorerUrl: `https://mempool.space/tx/${tx}`, address: BTC_ADDR, network: 'bitcoin',
    evidence: 'live', at: checkedAt,
    landing: { checkedAt, actualAmount: 0.0019, cumulativeAmount: 0.0019, quotedReceiveCoin: 0.0019 },
  }, { dir: stateDir });
  // Planted old receipt, no signed checkpoint: counts nothing.
  await appendReceipt({
    provider: 'Coinbase', coin: 'BTC', payCad: 200, receiveCoin: 9, txHash: 'b'.repeat(64),
    explorerUrl: `https://mempool.space/tx/${'b'.repeat(64)}`, address: BTC_ADDR, network: 'bitcoin',
    evidence: 'live', at: checkedAt,
    landing: { checkedAt, actualAmount: 9, cumulativeAmount: 9 },
  }, { dir: stateDir });

  const evidence = signedCcWealthEvidenceSync({ dir: stateDir });
  assert.equal(evidence.length, 1, 'only signed-bound old receipt counts');
  assert.equal(evidence[0].amount, 0.0019);
  assert.equal(validateRealEvidence(evidence[0]).ok, true);

  const root = tmp();
  const out = runBalanceEvidenceLane(root, 'how much real crypto do I have? write wealth.md', { stateDir });
  assert.ok(out);
  const body = fs.readFileSync(path.join(root, 'wealth.md'), 'utf8');
  assert.match(body, /historical landed receipt, checked \d{4}-\d{2}-\d{2}; current balance not re-read/);
  assert.match(body, /0\.0019 BTC/);
  assert.doesNotMatch(body, /: 9 BTC|Real: not verified/);
  assert.match(body, /wallet address for a live recheck/);
});

test('450 31d wallet-balance still rejected stale; tx/receipt/payout exempt', () => {
  const base = {
    harnessVerified: true, amount: 0.0019, asset: 'BTC', coin: 'BTC', network: 'bitcoin',
    address: BTC_ADDR, checkedAt: old(),
  };
  const tx = 'c'.repeat(64);
  for (const kind of ['tx', 'receipt', 'payout']) {
    const v = validateRealEvidence({ ...base, kind, txHash: tx, explorerUrl: `https://mempool.space/tx/${tx}` });
    assert.equal(v.ok, true, `${kind}: ${v.problems.join('; ')}`);
  }
  const stale = validateRealEvidence({ ...base, kind: 'wallet-balance', evidenceUrl: 'https://mempool.space/address/' + BTC_ADDR });
  assert.equal(stale.ok, false);
  assert.match(stale.problems.join('; '), /stale \(>30 days\); re-read the balance live/);
  const lines = wealthReportLines({ realEvidence: [{ ...base, kind: 'wallet-balance', evidenceUrl: 'https://mempool.space/address/' + BTC_ADDR }] }).join('\n');
  assert.match(lines, /Real: not verified/);
  assert.match(lines, /Not counted as real: wallet-balance/);
});

async function identicalCandidates(dir) {
  const plan = planFor(0.001);
  await saveCheckpoint({
    taskId: 'audit450one', plan, savedAt: new Date(Date.now() - 7200_000).toISOString(),
    partialLegs: [], submittedTxs: [], submittedSteps: [],
  }, { dir, taskId: 'audit450one' });
  await saveCheckpoint({
    taskId: 'audit450two', plan, savedAt: new Date(Date.now() - 3600_000).toISOString(),
    partialLegs: [], submittedTxs: [], submittedSteps: [],
  }, { dir, taskId: 'audit450two' });
}

test('450 identical candidates: handle blocker, owner handle/saved resolves, wrong blocks', async () => {
  const dir = tmp();
  try {
    await identicalCandidates(dir);
    const tx = 'e'.repeat(64);
    const blocked = await resolveVerifyCheckpoint({ dir, verifyTx: tx, coin: 'BTC', payCad: 200, address: BTC_ADDR, network: 'bitcoin' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.ambiguous, true);
    assert.equal(blocked.candidateDetails.length, 2);
    const handles = blocked.candidateDetails.map((d) => d.handle);
    assert.ok(handles.every(Boolean));
    assert.notEqual(handles[0], handles[1], 'handles differ by saved time/task suffix');
    for (const h of handles) assert.match(blocked.error, new RegExp(`candidate ${h}`));
    assert.match(blocked.error, /reply verify tx <hash> candidate <handle> \(or saved <time>\)/);

    // Unique handle resolves the second identical candidate.
    const picked = await resolveVerifyCheckpoint({ dir, verifyTx: tx, candidateHandle: handles[1] });
    assert.equal(picked.ok, true);
    assert.equal(picked.taskId, 'audit450two');
    assert.equal(picked.matchedBy, 'candidate-handle');

    // Owner prompt parsing: candidate <handle> and saved <time>.
    assert.equal(ownerCandidateHandleFromPrompt(`verify tx ${tx} candidate ${handles[0]}`), handles[0]);
    const savedTime = blocked.candidateDetails[0].savedAt.slice(11, 19);
    assert.equal(ownerCandidateHandleFromPrompt(`verify tx ${tx} saved ${savedTime}`), `saved:${savedTime}`);
    const bySaved = await resolveVerifyCheckpoint({ dir, verifyTx: tx, candidateHandle: `saved:${savedTime}` });
    assert.equal(bySaved.ok, true);
    assert.equal(bySaved.taskId, 'audit450one');
    const intent = parseCcIntent(`verify tx ${tx} candidate ${handles[1]}`);
    assert.equal(intent.verifyOnly, true);
    assert.equal(intent.candidateHandle, handles[1]);

    // Wrong handle blocks and lists real handles, no guess.
    const wrong = await resolveVerifyCheckpoint({ dir, verifyTx: tx, candidateHandle: '0101-000000-nope00' });
    assert.equal(wrong.ok, false);
    assert.match(wrong.error, /matches no eligible REAL checkpoint/);
    for (const h of handles) assert.match(wrong.error, new RegExp(h));

    // Model args handle is untrusted: runCcScript ignores args handle,
    // identical candidates still block without owner ctx selector.
    const modelPicked = await runCcScript(
      { verifyOnly: true, coin: 'BTC', payCad: 200, address: BTC_ADDR, network: 'bitcoin', candidateHandle: handles[1] },
      { stateDir: dir, verifyTx: tx, fetchImpl: async () => { throw new Error('no fetch on blocker'); } },
    );
    assert.equal(modelPicked.ok, false);
    assert.match(modelPicked.error, /candidate <handle>/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('450 Banxa midpoint receive lower, uncertainty half-width, tie wording kept', () => {
  assert.deepEqual(declaredSpreadRange('typical 2-4% + partner 0-1%'), { midpointPct: 3.5, halfWidthPct: 1.5 });
  assert.equal(declaredSpreadRange('unpublished, ~0.5% assumed'), null);
  const rows = rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000, now: () => new Date('2026-12-25T00:00:00Z') });
  const priced = rows.filter((r) => r.ok);
  const banxa = priced.find((r) => r.provider === 'Banxa');
  const coinbase = priced.find((r) => r.provider === 'Coinbase');
  assert.equal(banxa.spreadPct, 3.5);
  assert.equal(banxa.spreadRangeMidpointPct, 3.5);
  assert.equal(banxa.spreadRangeHalfWidthPct, 1.5);
  assert.ok(banxa.receiveCoin < 0.0019031, `centred receive ${banxa.receiveCoin} below old 3% model 0.0019031`);
  assert.equal(coinbase.spreadPct, 0.5, 'single assumed spread unchanged');
  assert.equal(banxa.feesResearchedAt, PROVIDERS_RESEARCHED_AT);
  assert.match(banxa.unknownFees.join('; '), /centred at declared range midpoint 3\.5% \(typical 2-4% \+ partner 0-1%\)/);
  assert.equal(providerRowUncertainty(banxa).pct, 1.5);
  // Still a tie: margin inside combined uncertainty, no best claimed.
  const text = formatProviderRanking(rows, { coin: 'BTC', payCad: 200, priceCad: 100000, source: 'test', fetchedAt: '2026-12-25T00:00:00Z' });
  const line = text.split('\n').find((l) => l.startsWith('Comparison:'));
  assert.match(line, /estimate-only tie within uncertainty — no best can be claimed/);
  assert.match(line, /inside the ±2\.00% uncertainty/);
  assert.doesNotMatch(line, /Comparison: best/);
});

test('450 clear provider order unchanged where margin is clear', () => {
  const rows = rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000, now: () => new Date('2026-12-25T00:00:00Z') });
  const priced = rows.filter((r) => r.ok);
  assert.deepEqual(priced.map((r) => r.provider), ['Coinbase', 'Banxa', 'Kraken', 'Transak']);
  // Clear verified margin still earns "best" (wording path unchanged).
  const base = { ok: true, domain: 'example.ca', delivery: 'direct own wallet', kyc: 'full', feeCad: 1, feePct: 1, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, totalCostPct: 1, breakEvenPriceCad: 101000, payCad: 200, priceCad: 100000 }; // audit 481: row states own pay/price
  const verified = [
    { ...base, provider: 'VerifiedA', coin: 'BTC', feePct: 0, receiveCoin: 0.002, exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], spreadNote: 'published, no spread' },
    { ...base, provider: 'VerifiedB', coin: 'BTC', feePct: 10, receiveCoin: 0.0018, exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], spreadNote: 'published, no spread' },
  ];
  const line = formatProviderRanking(verified, { coin: 'BTC', payCad: 200, priceCad: 100000, source: 'test', fetchedAt: 'x' })
    .split('\n').find((l) => l.startsWith('Comparison:'));
  assert.match(line, /Comparison: best VerifiedA/);
});
