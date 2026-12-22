import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMoneyLane, detectMoneyMode, computeMoneyLane, extractMoneyInputs } from '../lib/money-lane.mjs';
import { moneyBrief, moneyInputsTable, MONEY_CHECKLIST_SHORT } from '../lib/money-brief.mjs';
import { checkLiveSource, verifyReceiptMatch, classifyEvidence, evidenceLabel } from '../lib/money-evidence.mjs';
import { checkMoneyReport } from '../lib/money-report-check.mjs';
import { RouteHealth } from '../lib/first-attempt.mjs';
import { hordeShouldAbandon } from '../lib/agent.mjs';
import { firstFailureNote } from '../lib/efficiency.mjs';
import { safeFailureLine } from '../lib/user-surface.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';

const WALLET = `Write wallet-balance.md as a wallet balance report. Use only this prompt data, read on ethereum at block 19500123 from RPC https://ethereum-rpc.publicnode.com on 2026-12-21T10:00:00Z:
ETH balance: 1.234567890123456789 ETH
USDC balance: 2500.10000000 USDC
WBTC balance: 0.04567891 WBTC
Prices from the same prompt data: ETH $3214.5678 USD; USDC $1.0000 USD; WBTC $101234.5678 USD.
List every input value and source in an Inputs checked section. Label derived figures as computed. Use exact decimal arithmetic.`;
const SWAP = `Write swap-quote.md as a swap quote with fees. Use only this prompt data for a swap of 2.50000000 ETH to USDC on a DEX quote (source: prompt data, 2026-12-21T10:10:00Z):
ETH spot price: 3214.5678 USDC per ETH
Price impact: 0.35%
Protocol fee: 0.30% of gross USDC output
Network fee: 0.00050000 ETH
List every input value and source in an Inputs checked section. Label derived figures as computed.`;
const TRANSFER = `Write transfer-plan.md as a multi-step transfer plan with gas on Base. Use only this prompt data: Base RPC https://base-rpc.publicnode.com read at 2026-12-21T10:20:00Z; gas price maxFeePerGas 12.345678 gwei; gas limit per transfer 21000 gas; starting ETH balance 1.50000000 ETH.
Three transfers: first 0.125 ETH, second 0.250 ETH, third 0.375 ETH. One gwei equals 0.000000001 ETH.
List every input value and source in an Inputs checked section. Label derived figures as computed.`;
const FIAT = `Write fiat-conversion.md as a fiat conversion report. Use only this prompt data (rate source: prompt data, 2026-12-21T10:30:00Z):
Amount: 12345.67 CAD
Bank fee: 1.25% of the CAD amount plus fixed 3.50 CAD
USD per CAD: 0.73456789
EUR per CAD: 0.67890123
List every input value and source in an Inputs checked section. Label derived figures as computed.`;

describe('deterministic money lane', () => {
  it('computes balance, swap, transfer gas and fiat exactly and passes money-report-check', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-money-lane-'));
    try {
      const wallet = await runMoneyLane({ prompt: WALLET, root });
      assert.equal(wallet.ok, true, JSON.stringify(wallet.check));
      assert.equal(wallet.mode, 'balance');
      assert.equal(wallet.written, 'wallet-balance.md');
      assert.equal(wallet.computed.totalRounded, '11092.99');
      assert.match(wallet.report, /Inputs checked/);
      assert.match(wallet.report, /computed/);

      const swap = await runMoneyLane({ prompt: SWAP, root });
      assert.equal(swap.ok, true, JSON.stringify(swap.check));
      assert.equal(swap.computed.gross, '8008.292032');
      assert.equal(swap.computed.protocolFee, '24.024876');
      assert.equal(swap.computed.final, '7982.659872');
      assert.equal(swap.computed.effective, '3193.06394880');

      const transfer = await runMoneyLane({ prompt: TRANSFER, root });
      assert.equal(transfer.ok, true, JSON.stringify(transfer.check));
      assert.equal(transfer.computed.totalValue, '0.750000000000');
      assert.equal(transfer.computed.gasPerTransfer, '0.000259259238');
      assert.equal(transfer.computed.totalGas, '0.000777777714');
      assert.equal(transfer.computed.worstCase, '0.750777777714');
      assert.equal(transfer.computed.remaining, '0.749222222286');

      const fiat = await runMoneyLane({ prompt: FIAT, root });
      assert.equal(fiat.ok, true, JSON.stringify(fiat.check));
      assert.equal(fiat.computed.fee, '157.82');
      assert.equal(fiat.computed.net, '12187.85');
      assert.equal(fiat.computed.usd, '8952.80');
      assert.equal(fiat.computed.eur, '8274.35');
      assert.equal(fiat.computed.effective, '0.72517733');
      assert.match(await fs.readFile(path.join(root, 'fiat-conversion.md'), 'utf8'), /Effective USD per CAD \(computed\): 0\.72517733/);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  it('computed 999999 loophole still fails money-report-check', () => {
    const r = checkMoneyReport({ prompt: FIAT, report: 'Inputs checked: 12345.67 CAD. Total (computed): 999999 USD.\n' });
    assert.equal(r.ok, false);
    assert.ok(r.issues.length > 0);
  });

  it('money brief is short on small routes, full on big windows, with pinned inputs', () => {
    const small = moneyBrief(WALLET, { maxPromptChars: 8_000 });
    assert.equal(small, MONEY_CHECKLIST_SHORT);
    assert.ok(small.length < 600);
    const full = moneyBrief(WALLET, { contextChars: 64_000 });
    assert.ok(full.length > small.length);
    assert.match(full, /Real money and wallets/);
    const table = moneyInputsTable(SWAP);
    assert.match(table, /MONEY INPUTS/);
    assert.match(table, /2\.50000000 ETH/);
    assert.match(table, /3214\.5678/);
  });

  it('live evidence check records source/time/block and receipts are live only after on-chain match', async () => {
    const src = await checkLiveSource({
      url: 'https://ethereum-rpc.publicnode.com',
      block: 19500123,
      fetchImpl: async () => new Response('{"jsonrpc":"2.0","result":"0x1"}', { status: 200 }),
      now: () => '2026-12-22T00:00:00Z',
    });
    assert.equal(src.ok, true);
    assert.equal(src.checkedAt, '2026-12-22T00:00:00Z');
    assert.equal(src.block, 19500123);
    const good = verifyReceiptMatch({
      receipt: { status: 1, to: '0xabc', value: '100', blockNumber: '0x10', transactionHash: '0x' + 'a'.repeat(64), confirmations: 2 },
      expectedTo: '0xABC', expectedValue: '100',
    });
    assert.equal(good.live, true);
    for (const bad of [
      { expectedTo: '0xdef' },
      { expectedValue: '101' },
      { confirmations: 0 },
      { receipt: { transactionHash: '0xabc' } },
    ]) {
      const r = verifyReceiptMatch({
        receipt: { status: 1, to: '0xabc', value: '100', blockNumber: '0x10', transactionHash: '0x' + 'a'.repeat(64), confirmations: 1, ...(bad.receipt || {}) },
        expectedTo: bad.expectedTo || '0xabc', expectedValue: bad.expectedValue || '100', confirmations: bad.confirmations,
        ...(bad.receipt ? {} : {}),
      });
      assert.equal(r.live, false, JSON.stringify(bad));
    }
    assert.equal(evidenceLabel({ testnet: true }), 'SIMULATION');
    assert.equal(classifyEvidence({ kind: 'fill', paper: true }).label, 'SIMULATION');
  });

  it('routes order by recent measured wait and early-abandon impossible queues', () => {
    const h = new RouteHealth();
    h.record('slow', { ok: true, waitMs: 120_000 });
    h.record('fast', { ok: true, waitMs: 4_000 });
    assert.deepEqual(h.orderByRecentWait(['slow', 'fast']), ['fast', 'slow']);
    assert.equal(hordeShouldAbandon({ waitSeconds: 400, remainingMs: 60_000 }), true);
    assert.equal(hordeShouldAbandon({ waitSeconds: 20, remainingMs: 60_000 }), false);
  });
});

describe('P2 20-22 finish and error surface', () => {
  it('plain coding prompt with throw new Error(not implemented) fails the finish gate', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p2-notimpl-'));
    try {
      await fs.writeFile(path.join(root, 'app.mjs'), "export function solve() {\n  throw new Error('not implemented');\n}\n");
      const prompt = 'Write app.mjs with a solve function.\nDELIVERABLE: app.mjs';
      const res = await checkFinishDeliverables(root, prompt, { changed: ['app.mjs'] });
      assert.equal(res.ok, false);
      assert.ok(res.issues.some((i) => /placeholder|stub|real content/i.test(i.message)));
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  it('failing local test output is summarized into one line', () => {
    const out = 'not ok 2 - adds values\nAssertionError: 1 !== 2\n at tests/app.test.mjs:12:3\n5 passed, 1 failed';
    const note = firstFailureNote(out);
    assert.match(note, /first failure tests\/app\.test\.mjs:12/);
    assert.match(note, /5 passed, 1 failed/);
    assert.ok(note.split('\n').filter((l) => l.trim()).length === 1);
  });

  it('autopilot/session errors use the safe presenter instead of raw provider text', () => {
    const raw = new Error('<html><script>secret=abc</script>upstream stack</html>');
    const line = safeFailureLine(raw, { action: 'Autopilot failed' });
    assert.match(line, /^Autopilot failed: /);
    assert.doesNotMatch(line, /<html|<script|secret=/);
    const session = safeFailureLine(new Error('session read failed\n    at /bin/termux-code.mjs:1:1'), { action: 'Session failed' });
    assert.ok(!session.includes('    at '));
  });
});
