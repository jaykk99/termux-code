/**
 * App audit 2026-12-27 regression tests: truth and money fixes.
 *
 * 1. Payout guard fails open on a comma or format change.
 * 2. Local tests and fixture 0x hashes count as real transactions; BTC/SOL
 *    txids are not recognised.
 * 3. completionState says verified with open plan steps, open run errors, or
 *    zero work on an existing checked file.
 * 4. prepareQuietStartup restores saved queued followers held, never auto-sent.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkPayoutsContent, expectedPayoutsFromPrompt } from '../lib/payout-policy.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';
import {
  isRealTxCommand, deriveRealTxState, classifyRealTxResult, verifyBtcTx, verifySolTx,
} from '../lib/real-tx.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { prepareQuietStartup } from '../lib/startup.mjs';
import { MessageQueue, saveQueue, loadQueue } from '../lib/message-queue.mjs';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'tc-audit-1227-'));

const COMMA_PROMPT = `Payout policy for cases:
- basic: platform fee 290 bps of gross, holdback 500 bps of net.
- pro: platform fee 190 bps of gross, holdback 300 bps of net.
- US: 825 bps.
- DE: 1900 bps.
C001 | gross=100.00 | country=US | plan=basic
C002 | gross=200.00 | country=US | plan=basic
DELIVERABLE: payouts.json`;

const FORMAT_PROMPT = `Payout policy for cases:
basic fee 290 bps of gross, holdback 500 bps of net
US tax 825
DE tax 1900
C001, gross=100.00, country=US, plan=basic
C002, gross=200.00, country=US, plan=basic
DELIVERABLE: payouts.json`;

describe('audit 2026-12-27 payout guard', () => {
  it('a comma in the plan wording still catches a wrong payout and validates the right one', () => {
    const check = checkPayoutsContent(COMMA_PROMPT, '{}');
    assert.equal(check.applicable, true);
    assert.equal(check.ok, false);
    assert.deepEqual(check.expected, { payouts: { C001: '92.02', C002: '184.03' }, total_payout: '276.05' });
  });

  it('format changes (compact rates, commas, US tax form) still parse the same policy', () => {
    assert.deepEqual(expectedPayoutsFromPrompt(FORMAT_PROMPT), expectedPayoutsFromPrompt(COMMA_PROMPT));
  });

  it('a wrong payouts.json fails the finish gate for the comma prompt, and the correct file passes', async () => {
    const root = await temp();
    try {
      await writeFile(path.join(root, 'payouts.json'), JSON.stringify({
        payouts: { C001: '1.00', C002: '2.00' }, total_payout: '3.00',
      }));
      const wrong = await checkFinishDeliverables(root, COMMA_PROMPT, { changed: ['payouts.json'] });
      assert.equal(wrong.ok, false);
      assert.ok(wrong.issues.some((i) => i.code === 'payouts-mismatch'));
      await writeFile(path.join(root, 'payouts.json'), JSON.stringify(expectedPayoutsFromPrompt(COMMA_PROMPT)));
      const good = await checkFinishDeliverables(root, COMMA_PROMPT, { changed: ['payouts.json'] });
      assert.equal(good.ok, true, JSON.stringify(good.issues));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('audit 2026-12-27 real transaction truth', () => {
  it('a local node --test suite is never a real transaction and never confirms a fixture hash', () => {
    assert.equal(isRealTxCommand('node --test tests/transaction.test.mjs'), false);
    assert.equal(isRealTxCommand('npm test'), false);
    const state = deriveRealTxState({
      prompt: 'Run a simulation test, then a real transaction test.',
      metrics: {
        summaryChecks: [{ command: 'node sim.test.mjs', status: 'passed' }],
        reportSteps: [{
          tool: 'bash',
          target: 'node --test tests/transaction.test.mjs',
          result: `exit 0\nconfirmed 0x${'a'.repeat(64)}`,
          ok: true,
        }],
      },
    });
    assert.equal(state.simulation, 'verified');
    assert.equal(state.realTx, 'not_run');
    assert.equal(state.txHash, null);
  });

  it('BTC and SOL txids are recognised as real and confirmed only by explorer/RPC proof, never text', async () => {
    const btcHash = 'b'.repeat(64);
    const btcSent = classifyRealTxResult({
      command: 'bitcoin-cli sendrawtransaction',
      result: `exit 0\ntxid: ${btcHash}\nconfirmations: 0\n`,
      ok: true,
    });
    assert.equal(btcSent.state, 'sent');
    assert.equal(btcSent.txHash, btcHash);
    const btcTextConfirmed = classifyRealTxResult({
      command: 'bitcoin-cli sendrawtransaction',
      result: `exit 0\ntxid: ${btcHash}\nconfirmations: 2\n`,
      ok: true,
    });
    assert.equal(btcTextConfirmed.state, 'sent', 'BTC text alone never confirms without an explorer proof');
    const btcProof = await verifyBtcTx({
      txid: btcHash, explorerUrl: 'http://explorer.local',
      fetchImpl: async () => ({ ok: true, json: async () => ({ txid: btcHash, status: { confirmed: true, block_height: 1, confirmations: 2 }, vout: [] }) }),
    });
    assert.equal(btcProof.verified, true, btcProof.error);
    const btcChain = classifyRealTxResult({
      command: 'bitcoin-cli sendrawtransaction',
      result: `exit 0\ntxid: ${btcHash}\n`,
      ok: true, receiptProof: btcProof,
    });
    assert.equal(btcChain.state, 'confirmed');

    const solSig = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
    const solText = classifyRealTxResult({
      command: 'solana transfer --url http://127.0.0.1:8899',
      result: `exit 0\nsignature: ${solSig}\nconfirmed\n`,
      ok: true,
    });
    assert.equal(solText.state, 'sent', 'SOL text alone never confirms without an RPC proof');
    assert.equal(solText.txHash, solSig);
    const solProof = await verifySolTx({
      signature: solSig, rpcUrl: 'http://sol.local',
      fetchImpl: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ jsonrpc: '2.0', id: body.id, result: { value: [{ slot: 1, confirmations: 2, confirmationStatus: 'confirmed', err: null }] } }) };
      },
    });
    assert.equal(solProof.verified, true, solProof.error);
    const solChain = classifyRealTxResult({
      command: 'solana transfer --url http://127.0.0.1:8899',
      result: `exit 0\nsignature: ${solSig}\n`,
      ok: true, receiptProof: solProof,
    });
    assert.equal(solChain.state, 'confirmed');
    assert.equal(isRealTxCommand('bitcoin-cli sendrawtransaction deadbeef'), true);
    assert.equal(isRealTxCommand('solana transfer 1 --url http://127.0.0.1:8899'), true);
  });
});

describe('audit 2026-12-27 completion state', () => {
  const base = {
    stopReason: 'verified_answer',
    verification: 'passed',
    toolResults: 2,
    finishCheck: { ok: true },
    summaryFiles: [{ path: 'a.mjs', action: 'created' }],
    summaryChecks: [{ command: 'node --test', status: 'passed' }],
    summaryPlan: [{ text: 'Create a.mjs', done: true }],
  };

  it('open plan steps keep the state partial', () => {
    const cs = completionState({ ...base, summaryPlan: [{ text: 'Write tests', done: false }] });
    assert.equal(cs.state, 'partial');
    assert.ok(cs.unmet.includes('Write tests'));
  });

  it('open run errors keep the state partial even after a passing finish gate', () => {
    const cs = completionState({ ...base, runErrors: { open: [{ message: 'boom' }] } });
    assert.equal(cs.state, 'partial');
    assert.ok(cs.unmet.some((u) => /resolve open error: boom/.test(u)));
  });

  it('zero work with an unchanged existing checked file is partial, not verified', async () => {
    const root = await temp();
    try {
      await writeFile(path.join(root, 'exists.txt'), 'x');
      const cs = completionState({
        stopReason: 'verified_answer', verification: 'passed', toolResults: 0,
        summaryFiles: [], summaryChecks: [],
        finishCheck: { ok: true, checkedFiles: ['exists.txt'] },
      }, { artifactExists: (n) => n === 'exists.txt' });
      assert.equal(cs.state, 'partial');
      assert.ok(cs.unmet.some((u) => /checked file: exists\.txt/.test(u)));
      const good = completionState({
        ...base,
        finishCheck: { ok: true, checkedFiles: ['a.mjs'] },
      }, { artifactExists: (n) => n === 'a.mjs' });
      assert.equal(good.state, 'verified');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('audit 2026-12-27 queued follow-ups', () => {
  it('a saved follow-up is restored held (never auto-sent), runs only after release, then is gone', async () => {
    const root = await temp();
    try {
      const saved = new MessageQueue();
      saved.push('follow-up kept for next launch');
      assert.equal(await saveQueue(root, saved), true);

      const first = new MessageQueue();
      const firstRun = await prepareQuietStartup({ root, queue: first });
      assert.equal(firstRun.restoredItems, 1);
      assert.deepEqual(first.list(), ['follow-up kept for next launch']);
      assert.equal(first.held, true, 'restored saved queue is held');
      assert.equal(first.next(), null, 'the restored item never auto-sends');
      assert.match(firstRun.notice, /not sent automatically/);
      assert.equal(firstRun.archivedQueue, true);
      assert.equal(await loadQueue(root), null);
      first.held = false; // explicit /queue send
      assert.equal(first.next(), 'follow-up kept for next launch', 'released item runs');

      const second = new MessageQueue();
      const secondRun = await prepareQuietStartup({ root, queue: second });
      assert.equal(secondRun.restoredItems, 0);
      assert.deepEqual(second.list(), []);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
