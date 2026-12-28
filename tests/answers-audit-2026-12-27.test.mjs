/**
 * Answers/models audit 2026-12-27 regression tests.
 * Audit: audit/answers-models-audit-2026-12-27.md (findings 1-8).
 * Money/crypto, replies, chat intent, context fitting, app-gen and docs truth.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { Exchange } from '../lib/exchange/engine.mjs';
import { acct } from '../lib/exchange/ledger.mjs';
import { classifyRealTxResult, confirmRealTxResult, requestsRealTransactionTest } from '../lib/real-tx.mjs';
import { calculatePayouts, expectedPayoutsFromPrompt, checkPayoutsContent, roundHalfUp } from '../lib/payout-policy.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';
import { classifyChatIntent } from '../lib/chat-intent.mjs';
import { isPromiseOnlyReply, formatFinalReply } from '../lib/reply-guard.mjs';
import { contextBudgetFor, needsCompaction, compactInPlace, contextTokens } from '../lib/context.mjs';
import { expandSpec, generateToDisk } from '../lib/app-gen/generate.mjs';
import { veniceGuestEnabled } from '../lib/guest.mjs';
import { directModels } from '../lib/models.mjs';

const temp = (tag = 'tc-answers-audit-') => mkdtemp(path.join(os.tmpdir(), tag));

const POLICY_OK = `Plans: basic fee 290 bps holdback 500 bps; pro fee 190 bps holdback 300 bps.
Tax: US 825 bps.
- C001 | gross: 100.00 | country: US | plan: basic
- C002 | gross: 200.00 | country: US | plan: basic`;

const policyPrompt = (feeBps, taxBps = 0, holdbackBps = 0) => `Plans: basic fee ${feeBps} bps holdback ${holdbackBps} bps; pro fee 190 bps holdback 300 bps.
Tax: US ${taxBps} bps.
- C001 | gross: 10.00 | country: US | plan: basic
- C002 | gross: 20.00 | country: US | plan: basic`;

describe('audit 1: exchange fill is atomic and fee comes from buyer quote', () => {
  it('one fill is one balanced entry: buyer pays ask+fees from locked quote, seller gets full ask, fee account gets fees', () => {
    const ex = new Exchange({ makerBps: 10, takerBps: 20 });
    ex.deposit('seller', 'BTC', '1');
    ex.deposit('buyer', 'CAD', '200');
    assert.equal(ex.placeOrder('seller', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '100' }).ok, true);
    const buy = ex.placeOrder('buyer', 'BTC/CAD', { side: 'buy', type: 'limit', qty: '1', price: '100' });
    assert.equal(buy.ok, true, buy.error);
    const buyer = ex.ledger.userBalances('buyer');
    const seller = ex.ledger.userBalances('seller');
    assert.equal(buyer.BTC.available, '1');
    assert.equal(Number(buyer.CAD.available), 99.7);
    assert.equal(Number(buyer.CAD.locked), 0);
    assert.equal(Number(seller.CAD.available), 100);
    assert.equal(Number(seller.BTC.locked), 0);
    assert.equal(Number(ex.ledger.balanceStr(acct.fees('CAD'))), 0.3);
    assert.equal(ex.ledger.verify().ok, true);
    assert.equal(ex.reconcile().ok, true, ex.reconcile().errors.join('; '));

    const tradePosts = ex.ledger.journal.filter((e) => /^trade\s+trd-\d+\s+base\+quote\+fees$/.test(e.memo));
    assert.equal(tradePosts.length, 1);
    assert.ok(tradePosts[0].lines.some((l) => l.asset === 'BTC'));
    assert.ok(tradePosts[0].lines.some((l) => l.asset === 'CAD'));
  });

  it('a buyer with exactly the ask and no fee room is refused cleanly before any trade or base movement', () => {
    const ex = new Exchange({ makerBps: 10, takerBps: 20 });
    ex.deposit('seller', 'BTC', '1');
    ex.deposit('buyer', 'CAD', '100');
    assert.equal(ex.placeOrder('seller', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '100' }).ok, true);
    const buy = ex.placeOrder('buyer', 'BTC/CAD', { side: 'buy', type: 'limit', qty: '1', price: '100' });
    assert.equal(buy.ok, false);
    assert.match(buy.error, /insufficient.*CAD/);
    assert.equal(Number(ex.ledger.userBalances('buyer').CAD.available), 100);
    assert.equal(Number(ex.ledger.userBalances('buyer').CAD.locked), 0);
    assert.equal(Number(ex.ledger.userBalances('buyer').BTC?.available || 0), 0);
    assert.equal(ex.book('BTC/CAD').trades.length, 0);
    assert.equal(ex.book('BTC/CAD').openOrders().length, 1);
    assert.equal(ex.reconcile().ok, true, ex.reconcile().errors.join('; '));
  });

  it('reconcile catches a half-settled trade that has only the old base leg', () => {
    const ex = new Exchange({ makerBps: 10, takerBps: 20 });
    ex.deposit('seller', 'BTC', '1');
    ex.deposit('buyer', 'CAD', '1000');
    assert.equal(ex.placeOrder('seller', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '100' }).ok, true);
    const raw = ex.book('BTC/CAD').place({ user: 'buyer', side: 'buy', type: 'limit', qty: '1', price: '100' });
    assert.equal(raw.trades.length, 1);
    const t = raw.trades[0];
    ex.ledger.transfer(`trade ${t.id} base`, acct.locked('seller', 'BTC'), acct.available('buyer', 'BTC'), 'BTC', t.qty);
    const rec = ex.reconcile();
    assert.equal(rec.ok, false);
    assert.match(rec.errors.join(' '), new RegExp(`${t.id}.*incomplete|${t.id}.*no quote`, 'i'));
  });

  it('market buy still passes the existing budget range with fees inside the quote lock', () => {
    const ex = new Exchange({ mode: 'paper' });
    ex.deposit('j', 'CAD', '10000');
    ex.deposit('maker', 'BTC', '1');
    assert.equal(ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '0.05', price: '66000' }).ok, true);
    const buy = ex.placeOrder('j', 'BTC/CAD', { side: 'buy', type: 'market', quoteBudget: '100' });
    assert.equal(buy.ok, true, buy.error);
    const cad = Number(buy.balances.CAD.available);
    assert.ok(cad < 9900.01 && cad > 9899, String(cad));
    assert.ok(Number(buy.balances.BTC.available) > 0.0015);
    assert.ok(Number(ex.ledger.balanceStr(acct.fees('CAD'))) > 0);
    assert.equal(ex.reconcile().ok, true, ex.reconcile().errors.join('; '));
  });
});

describe('audit 2: real transaction truth', () => {
  it('a fake hash plus unrelated "confirmed" prose is sent, not confirmed', () => {
    const fake = 'exit 0\nTx: 0x' + 'd'.repeat(64) + '\nOrder confirmed by shop';
    const out = classifyRealTxResult({ command: 'node real-tx-demo.mjs', result: fake, ok: true });
    assert.equal(out.state, 'sent');
    assert.equal(out.txHash, '0x' + 'd'.repeat(64));
  });

  it('EVM text alone is never confirmed; a real receipt read from chain confirms', async () => {
    const hash = '0x' + 'a'.repeat(64);
    const out = classifyRealTxResult({ result: `exit 0\nreceipt status 1 confirmed ${hash}\n`, ok: true });
    assert.equal(out.state, 'sent');
    const status = classifyRealTxResult({ result: `exit 0\nTx: ${hash}\nstatus: confirmed\n`, ok: true });
    assert.equal(status.state, 'sent');
    let called = 0;
    const fetchImpl = async (url, opts) => {
      called += 1;
      const body = JSON.parse(opts.body);
      assert.equal(body.method, 'eth_getTransactionReceipt');
      assert.deepEqual(body.params, [hash]);
      return { ok: true, json: async () => ({ result: { transactionHash: hash, status: '0x1', blockNumber: '0x2' } }) };
    };
    const onChain = await confirmRealTxResult({
      command: 'cast send --rpc-url http://127.0.0.1:8545',
      result: `exit 0\nTransaction confirmed\n${hash}`,
      ok: true, fetchImpl,
    });
    assert.equal(called, 1);
    assert.equal(onChain.state, 'confirmed');
  });

  it('detects a plain "run a real transaction test" ask', () => {
    assert.equal(requestsRealTransactionTest('run a real transaction test'), true);
  });
});

describe('audit 3: payout policy refuses over-100% and negative/zero payouts', () => {
  it('rounds signed halves away from zero', () => {
    assert.equal(roundHalfUp(-1n, 2n), -1n);
    assert.equal(roundHalfUp(1n, 2n), 1n);
    assert.equal(roundHalfUp(-2n, 3n), -1n);
    assert.equal(roundHalfUp(-1n, 3n), 0n);
  });

  it('refuses 100%, 101% and 150% rates with one plain line naming the numbers', () => {
    for (const [bps, needle] of [[10000, '10000'], [10100, '10100'], [15000, '15000']]) {
      const prompt = policyPrompt(bps);
      assert.throws(() => calculatePayouts({ plans: { basic: { fee: BigInt(bps), hb: 0n }, pro: { fee: 190n, hb: 300n } }, taxes: { US: 0n }, rows: [{ id: 'C001', gross: '10.00', country: 'US', plan: 'basic' }] }), new RegExp(needle));
      assert.equal(expectedPayoutsFromPrompt(prompt), null);
      const check = checkPayoutsContent(prompt, '{}');
      assert.equal(check.applicable, true);
      assert.equal(check.ok, false);
      assert.ok(check.issues.some((i) => i.code === 'payout-policy-refused' && i.message.includes(needle)), JSON.stringify(check.issues));
    }
  });

  it('refuses fee+tax over 100% and never computes a negative payout', () => {
    const auditPrompt = `Plans: basic fee 8000 bps holdback 5000 bps; pro fee 200 bps holdback 600 bps.
Tax: US 10000 bps.
- C001 | gross: 10.00 | country: US | plan: basic
- C002 | gross: 20.00 | country: US | plan: basic`;
    const check = checkPayoutsContent(auditPrompt, JSON.stringify({
      payouts: { C001: '-3.01', C002: '-6.02' }, total_payout: '-9.03',
    }));
    assert.equal(check.ok, false);
    assert.ok(check.issues.some((i) => i.code === 'payout-policy-refused' && /8000/.test(i.message) && /10000/.test(i.message) && /18000|180\.00%/.test(i.message)), JSON.stringify(check.issues));
  });

  it('valid multi-recipient policy still computes every payout and total exactly', () => {
    const expected = expectedPayoutsFromPrompt(POLICY_OK);
    assert.ok(expected);
    assert.equal(Object.keys(expected.payouts).length, 2);
    assert.ok(Number(expected.payouts.C001) > 0 && Number(expected.payouts.C002) > 0);
    assert.equal(expectedPayoutsFromPrompt(POLICY_OK).total_payout, expected.total_payout);
    const check = checkPayoutsContent(POLICY_OK, JSON.stringify(expected));
    assert.equal(check.ok, true, JSON.stringify(check.issues));
  });

  it('finish checker fails negative and zero-sum payout files', async () => {
    const root = await temp();
    try {
      await writeFile(path.join(root, 'payouts.json'), JSON.stringify({
        payouts: { C001: '-1.00', C002: '2.00' }, total_payout: '1.00',
      }));
      const negative = await checkFinishDeliverables(root, POLICY_OK, { changed: ['payouts.json'] });
      assert.equal(negative.ok, false);
      assert.ok(negative.issues.some((i) => ['negative-payout', 'bad-money-format'].includes(i.code)), JSON.stringify(negative.issues));

      await writeFile(path.join(root, 'payouts.json'), JSON.stringify({
        payouts: { C001: '0.00', C002: '0.00' }, total_payout: '0.00',
      }));
      const zero = await checkFinishDeliverables(root, POLICY_OK, { changed: ['payouts.json'] });
      assert.equal(zero.ok, false);
      assert.ok(zero.issues.some((i) => ['zero-sum-payout', 'payouts-mismatch'].includes(i.code)), JSON.stringify(zero.issues));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('audit 4: chat intent artifacts and non-English plain chat', () => {
  it('asks for a script/command/code/file are tasks', () => {
    for (const prompt of [
      'give me a script that prints hello',
      'give me a bash command that deletes all temp files',
      'send me the python code for adding two numbers',
      'show me a shell command to list large files',
    ]) {
      const r = classifyChatIntent(prompt);
      assert.equal(r.chat, false, `${prompt}: ${r.reason}`);
    }
  });

  it('greetings with extras, thanks and plain non-English chat are chat', () => {
    for (const prompt of [
      'hello can you explain gravity',
      'thanks for the explanation',
      'good morning, what is the weather',
      '你好',
      'hola',
      'écris-moi un poème sur la pluie',
      'escribe un poema sobre la lluvia',
    ]) {
      const r = classifyChatIntent(prompt);
      assert.equal(r.chat, true, `${prompt}: ${r.reason}`);
    }
  });
});

describe('audit 5: promise detector and Done/OK reply formatting', () => {
  it('bare Sure/OK are answers, not promises', () => {
    assert.equal(isPromiseOnlyReply('Sure!'), false);
    assert.equal(isPromiseOnlyReply('OK.'), false);
    assert.equal(isPromiseOnlyReply("Sure, I'll work on it."), true);
    assert.equal(isPromiseOnlyReply("I'll check that now."), true);
  });

  it('keeps Done. and OK visible in chat format', () => {
    assert.equal(formatFinalReply('Done.', { task: false }), 'Done.');
    assert.equal(formatFinalReply('OK.', { task: false }), 'OK.');
    assert.doesNotMatch(formatFinalReply('Done.', { task: true, verified: false, missing: ['tests'] }), /^Done\.?$/);
  });
});

describe('audit 6: oversized single request is clipped honestly for a 4k window', () => {
  it('clips the current request with a visible note and keeps constraints', async () => {
    const big = 'Write the parser for this long input. ' + 'x'.repeat(100000) +
      ' Never delete production. Keep it under $50 by Friday.';
    const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: big }];
    const budget = contextBudgetFor({ provider: 'horde', ctx: 4096 });
    assert.equal(needsCompaction(msgs, budget), true);
    const res = await compactInPlace(msgs, { ...budget, summarize: async () => 'SUM' });
    assert.ok(res && res.clipped, JSON.stringify(res));
    const kept = msgs[1].content;
    assert.ok(kept.length < big.length);
    assert.ok(kept.length <= Math.max(budget.keepChars, 6000) + 120, String(kept.length));
    assert.match(kept, /request clipped for this model/i);
    assert.match(kept, /full prompt kept/i);
    assert.match(kept, /under \$50|by Friday/);
    assert.ok(contextTokens(msgs) <= budget.maxTokens, `${contextTokens(msgs)} > ${budget.maxTokens}`);
  });
});

describe('audit 7: app-gen generated tests pass without a /reports/summary route', () => {
  it('generates a passing suite for a valid spec with no summary route', async () => {
    const spec = {
      app: { name: 'job-tracker', title: 'Workshop Job Tracker', currency: 'CAD' },
      collections: [
        { name: 'jobs', singular: 'job', idPrefix: 'job', searchFields: ['title', 'notes'], sortFields: ['dueDate', 'priceCents'],
          fields: [
            { name: 'title', type: 'string', required: true, minLength: 3, maxLength: 80 },
            { name: 'status', type: 'enum', required: true, values: ['quoted', 'scheduled', 'done', 'paid', 'cancelled'], default: 'quoted', index: true },
            { name: 'priceCents', type: 'integer', required: true, min: 0, max: 10000000 },
            { name: 'depositCents', type: 'integer', required: false, default: 0, min: 0 },
            { name: 'dueDate', type: 'date', required: false, index: true },
            { name: 'notes', type: 'string', required: false, maxLength: 2000 },
            { name: 'tags', type: 'stringArray', required: false, maxItems: 12 },
          ] },
        { name: 'customers', singular: 'customer', idPrefix: 'cust', searchFields: ['name'], sortFields: ['name'],
          fields: [
            { name: 'name', type: 'string', required: true, minLength: 2, maxLength: 80 },
            { name: 'email', type: 'email', required: true, unique: true },
            { name: 'active', type: 'boolean', required: false, default: true },
          ] },
        { name: 'parts', singular: 'part', idPrefix: 'part', searchFields: ['name', 'sku'], sortFields: ['quantity'],
          fields: [
            { name: 'sku', type: 'string', required: true, unique: true, pattern: '^[A-Z0-9][A-Z0-9-]*$' },
            { name: 'name', type: 'string', required: true },
            { name: 'quantity', type: 'integer', required: true, min: 0 },
            { name: 'reorderLevel', type: 'integer', required: false, default: 0, min: 0 },
          ] },
      ],
      domain: { primary: 'jobs', statusField: 'status', priceField: 'priceCents', depositField: 'depositCents',
        closedStatuses: ['paid', 'cancelled'], overdueStatuses: ['scheduled'], taxRateBps: 1200,
        transitions: { quoted: ['scheduled', 'cancelled'], scheduled: ['done', 'cancelled'], done: ['paid'], paid: [], cancelled: [] } },
      commands: [
        { name: 'add', action: 'create', collection: 'jobs', help: 'Add a job' },
        { name: 'list', action: 'list', collection: 'jobs', help: 'List jobs' },
        { name: 'show', action: 'get', collection: 'jobs', help: 'Show one job' },
        { name: 'search', action: 'search', collection: 'jobs', help: 'Search jobs' },
        { name: 'transition', action: 'transition', collection: 'jobs', help: 'Move status' },
        { name: 'low-stock', action: 'lowStock', collection: 'parts', help: 'Low stock parts' },
        { name: 'report', action: 'summary', help: 'Summary report' },
      ],
      routes: [
        { method: 'GET', path: '/health', action: 'health' },
        { method: 'GET', path: '/jobs', action: 'list', collection: 'jobs' },
        { method: 'POST', path: '/jobs', action: 'create', collection: 'jobs' },
        { method: 'GET', path: '/jobs/:id', action: 'get', collection: 'jobs' },
        { method: 'DELETE', path: '/jobs/:id', action: 'remove', collection: 'jobs' },
      ],
    };
    const { gate } = expandSpec(spec);
    assert.equal(gate.ok, true, gate.deficiencies?.join('; '));
    const dir = await temp('tc-appgen-no-summary-');
    try {
      generateToDisk(spec, dir);
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const run = await new Promise((resolve) => {
        execFile('node', ['--test'], { cwd: dir, env, timeout: 30000 }, (error, stdout, stderr) => {
          resolve({ code: error?.code ?? 0, stdout, stderr });
        });
      });
      assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /tests \d+/);
      assert.doesNotMatch(run.stdout + run.stderr, /✖|fail [1-9]/);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

describe('audit 8: docs and runtime agree', () => {
  it('guest Venice opt-in matches the docs and keyless catalogue is stated honestly', async () => {
    assert.equal(veniceGuestEnabled({ GUEST_VENICE_ENABLED: '1', VENICE_API_KEY: 'x' }), true);
    assert.equal(veniceGuestEnabled({ GUEST_VENICE_ENABLED: '1' }), false);
    const providers = new Set(directModels({}).map((m) => m.provider));
    for (const p of ['inferway', 'apiaifree', 'abliteratedai', 'horde', 'venice-guest']) {
      assert.ok(providers.has(p), `missing keyless provider ${p}`);
    }
    const readme = await readFile('README.md', 'utf8');
    assert.doesNotMatch(readme, /Horde is the only\s+keyless route/);
    assert.doesNotMatch(readme, /`gemma-4-uncensored`/);
    assert.doesNotMatch(readme, /There is no last-resort rung/);
    assert.match(readme, /With no keys, the CLI starts on the keyless routes/);
    const guestDoc = await readFile('docs/guest-endpoint.md', 'utf8');
    assert.doesNotMatch(guestDoc, /Venice is permanently out, not opt-in/);
    assert.doesNotMatch(guestDoc, /permanently out of\s+this chain/);
    const guestLib = await readFile('lib/guest.mjs', 'utf8');
    assert.doesNotMatch(guestLib, /Venice permanently out/);
  });
});
