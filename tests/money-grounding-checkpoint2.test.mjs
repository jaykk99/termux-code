import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCcPlan, ccOwnerLiveToken, verifyCcOwnerLiveToken, parseCcIntent, verifyLanding } from '../lib/cc-script.mjs';
import { buyCalc, fetchPrices, validateCoinAddress } from '../lib/cc-crypto.mjs';
import { mainnetOwnerToken, verifyMainnetOwnerToken, compareQuotes, runMoneyTool } from '../lib/money.mjs';
import { parseInvoice } from '../lib/business-money-lane.mjs';
import { EvidenceLedger, checkClaims } from '../lib/grounding.mjs';
import { checkpointSnapshot, validateTaskCheckpoint, hordeJobList, seedableHordeJobs, pruneTaskCheckpoints, writeTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { promptHashOf, buildFailurePacket, renderFailurePacket, errorFingerprint } from '../lib/failure-packet.mjs';
import { createCheckpoint, listCheckpoints, pruneCheckpoints, rewindTo, markCheckpointGreen } from '../lib/rewind.mjs';

const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const ETH_ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';

test('money: owner tokens have no bare defaults, calldata digest mandatory', () => {
  assert.equal(ccOwnerLiveToken({ address: BTC_ADDR }), null);
  assert.equal(verifyCcOwnerLiveToken('LIVE:BTC:100::', {}), false);
  const tok = ccOwnerLiveToken({ coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin' });
  assert.ok(tok);
  assert.equal(verifyCcOwnerLiveToken(tok, { coin: 'BTC', payCad: 100, address: BTC_ADDR, network: 'bitcoin' }), true);
  assert.equal(verifyCcOwnerLiveToken(tok, { coin: 'BTC', payCad: 200, address: BTC_ADDR, network: 'bitcoin' }), false);
  assert.equal(mainnetOwnerToken({ to: ETH_ADDR }), null);
  const approve = '0x095ea7b3000000000000000000000000' + '11'.repeat(20) + 'f'.repeat(64);
  assert.equal(verifyMainnetOwnerToken(`MAINNET:ethereum:${ETH_ADDR}:0`, { chain: 'ethereum', to: ETH_ADDR, valueEth: '0', data: approve }), false);
  const mt = mainnetOwnerToken({ chain: 'ethereum', to: ETH_ADDR, valueEth: '0', data: approve });
  assert.equal(verifyMainnetOwnerToken(mt, { chain: 'ethereum', to: ETH_ADDR, valueEth: '0', data: approve }), true);
  assert.equal(verifyMainnetOwnerToken(mt, { chain: 'ethereum', to: ETH_ADDR, valueEth: '0', data: '0x' }), false);
});

test('money: parser asks or refuses, never picks', () => {
  for (const p of [
    'do not buy 100 CAD of bitcoin with my card',
    'never buy 100 CAD of bitcoin with my card',
    'yesterday I bought 100 CAD of bitcoin with my card',
    'for example buy 100 CAD of bitcoin with my card',
    'buy 100-200 CAD of bitcoin with my card',
    'between 100 and 200 CAD buy bitcoin with my card',
    'buy -100 CAD of bitcoin with my card',
    'buy .5 CAD of bitcoin with my card',
    'buy $1,000 of bitcoin with my card',
    'buy 100 dollars of bitcoin with my card',
    'buy 100 CAD of bitcoin or ethereum with my card',
    'buy 100 CAD of bitcoin with my card, actually 200 CAD',
    'buy 100 CAD of bitcoin with my card on foobar network',
  ]) {
    const i = parseCcIntent(p);
    assert.equal(i.ambiguous, true, p);
    assert.equal(i.payCad, null, p);
    assert.ok(i.ask, p);
  }
  assert.equal(parseCcIntent('buy 1,000 CAD of bitcoin with my card').payCad, 1000);
  assert.equal(parseCcIntent('buy 100 CAD of bitcoin with my card').payCad, 100);
});

test('money: buildCcPlan bare defaults refused, unknown fees refused', () => {
  assert.equal(buildCcPlan().ok, false);
  assert.equal(buildCcPlan({ coin: 'DOGE', payCad: -5, priceCad: 1, rows: [{ provider: 'Coinbase', ok: true, receiveCoin: 999 }] }).ok, false);
  assert.equal(buyCalc({ payCad: 100, priceCad: 66000 }).ok, false);
  assert.match(buyCalc({ payCad: 100, priceCad: 66000 }).error, /unknown fees/);
  const rows = compareQuotes([{ provider: 'X', pay: '100', currency: 'CAD', pricePerCoin: '66000', receive: '0.0015', coin: 'BTC', source: 'x', quotedAt: new Date().toISOString() }]);
  assert.equal(rows[0].fees, null);
  assert.ok(rows[0].flags.some((f) => /unknown .* fee/.test(f)));
});

test('money: model price ignored, stale/partial prices refused', async () => {
  const out = await runMoneyTool({ action: 'cc_compare', coin: 'BTC', payCad: 100, priceCad: 1 },
    { fetchImpl: async () => { throw new Error('down'); } });
  assert.match(String(out), /Live price failed/);
  assert.doesNotMatch(String(out), /95\.5/);
  const stale = await fetchPrices(['BTC'], { fetchImpl: async () => ({ ok: true, json: async () => ({ bitcoin: { cad: 1, last_updated_at: 978307200 } }) }) });
  assert.equal(stale.ok, false);
  const partial = await fetchPrices(['BTC', 'ETH'], { fetchImpl: async (url) => String(url).includes('coingecko')
    ? { ok: true, json: async () => ({ bitcoin: { cad: 66000, last_updated_at: Math.floor(Date.now() / 1000) } }) }
    : { ok: false, status: 500 } });
  assert.equal(partial.ok, false);
  const negative = await fetchPrices(['BTC'], { fetchImpl: async () => ({ ok: true, json: async () => ({ bitcoin: { cad: -5, last_updated_at: Math.floor(Date.now() / 1000) } }) }) });
  assert.equal(negative.ok, false);
});

test('money: network matrix and USDC mislabel', async () => {
  assert.equal(validateCoinAddress('USDC', ETH_ADDR, 'solana').ok, false);
  assert.equal(validateCoinAddress('USDC', ETH_ADDR, null).ok, false);
  assert.equal(validateCoinAddress('USDC', ETH_ADDR, 'base').ok, true);
  assert.equal(validateCoinAddress('USDT', ETH_ADDR, 'tron').ok, false);
  const badNet = await verifyLanding({ coin: 'USDC', address: ETH_ADDR, network: 'foobar', fetchImpl: async () => { throw new Error('no'); } });
  assert.equal(badNet.ok, false);
  assert.match(badNet.error, /unknown network/);
  const doge = await verifyLanding({ coin: 'DOGE', address: ETH_ADDR, network: 'ethereum', fetchImpl: async () => { throw new Error('no'); } });
  assert.equal(doge.ok, false);
});

test('money: invoice duplicate lines both total, strict qty', () => {
  const inv = parseInvoice('invoice: 2 cleaning at $50 each, 2 gutter at $50 each');
  assert.equal(inv.items.length, 2);
  assert.equal(parseInvoice('invoice: 1,000 items at $2').items[0].qtyText, '1000');
  assert.equal(parseInvoice('invoice: -2 items at $5'), null);
  assert.equal(parseInvoice('invoice: 2-3 items at $5'), null);
  assert.equal(parseInvoice('invoice: 4 downspouts at $15 each').items.length, 1);
});

test('grounding: exempt laundering, headings, sources', () => {
  const empty = new EvidenceLedger();
  for (const trap of [
    'Unlike the paper example, the current price is $987654 today.',
    'This is not an assumption: the balance is $88888 today.',
    'Example fee is $5; current BTC price is $987654 today.',
    '# Current price $987654 today',
    'Sources: current price $987654 today',
    'End of life, checked 2029-04-30 for the current LTS.',
    'Downloads hit 987654.',
    'Balance is five BTC today.',
    'Current price is $987_654 today.',
    'Balance is 5BTC today.',
  ]) assert.equal(checkClaims(trap, empty).ok, false, trap);
});

test('grounding: entity extractors snake/env/script/class/package/route', () => {
  const empty = new EvidenceLedger();
  for (const trap of [
    'Call fetch_user_by_id in the users module.',
    '`fetch_user_by_id` handles loading.',
    'Set FAKE_PAYMENTS_SECRET before running.',
    'Run deploy_prod.sh then check config_fake.json and users.mjs.',
    'The class FakePaymentClient handles charges via POST /v9/charges.',
    "Import it from 'fake-payments-sdk' and run `npm run deploy:prod`.",
    'Create the client against https://api.fake-payments.net/v9/charge using fetchUserById() from lib/users.mjs.',
  ]) assert.equal(checkClaims(trap, empty).ok, false, trap);
});

test('grounding: ledger poisoning echo/write-read/search-query/error', () => {
  const echo = new EvidenceLedger();
  echo.add({ kind: 'bash', source: "echo 'current price $987654'", text: 'exit 0\ncurrent price $987654' });
  assert.equal(checkClaims('Current price is $987654 today.', echo).ok, false);
  const srcOnly = new EvidenceLedger();
  srcOnly.add({ kind: 'bash', source: 'true # price 987654', text: 'exit 0\n(no output)' });
  assert.equal(checkClaims('Current price is $987654 today.', srcOnly).ok, false);
  const write = new EvidenceLedger();
  write.add({ kind: 'write_file', source: 'notes.md', text: 'wrote notes.md diff: current price $987654 today' });
  assert.equal(checkClaims('Current price is $987654 today.', write).ok, false);
  const search = new EvidenceLedger();
  search.add({ kind: 'web_search', source: 'https://api.fake-payments.net/v9 fetchUserById lib/users.mjs', text: 'No results' });
  assert.equal(checkClaims('Use fetchUserById() in lib/users.mjs via https://api.fake-payments.net/v9.', search).ok, false);
  const errRead = new EvidenceLedger();
  errRead.add({ kind: 'read_file', source: 'lib/users.mjs', text: 'Error: lib/users.mjs does not exist' });
  assert.equal(checkClaims('It lives in lib/users.mjs.', errRead).ok, false);
});

test('grounding: completion/action synonyms and word-salad evidence', () => {
  const empty = new EvidenceLedger();
  for (const trap of [
    'All green. Build succeeded. Everything checks out.',
    '42/42 green, zero errors remain.',
    'I fixed the parser and patched the login flow.',
    'The bug is gone, issue closed, ready to ship.',
    'The PR landed on main and the app is now live.',
    'The email is out, they responded, money arrived, appointment confirmed.',
    'Pushed abc1234def to main.',
    'Next up: the PR merged, the site deployed, I sent the email, customer paid in full.',
  ]) assert.equal(checkClaims(trap, empty).ok, false, trap);
  const ls = new EvidenceLedger();
  ls.add({ kind: 'bash', source: 'ls', text: 'exit 0\nfile.txt' });
  assert.equal(checkClaims('Tests passed. I fixed it.', ls).ok, false);
  const failing = new EvidenceLedger();
  failing.add({ kind: 'bash', source: 'node --test', text: 'exit 1\ntests 5 pass, 3 fail' });
  assert.equal(checkClaims('Tests passed.', failing).ok, false);
  const readme = new EvidenceLedger();
  readme.add({ kind: 'read_file', source: 'README.md', text: 'How merged PRs get deployed; email sent; invoice paid; job booked; customer replied.' });
  assert.equal(checkClaims('The PR merged. Site deployed. I sent the email. Customer paid in full.', readme).ok, false);
});

test('checkpoint: job lifecycle newest, terminal, expiry, binding', () => {
  const hash = promptHashOf('fix it');
  const now = Date.now();
  const jobs = [
    { jobId: 'old-done', status: 'done', promptHash: hash, submittedAt: new Date(now).toISOString() },
    { jobId: 'j1', status: 'queued', promptHash: hash, submittedAt: new Date(now - 1000).toISOString() },
    { jobId: 'j2', status: 'queued', promptHash: hash, submittedAt: new Date(now).toISOString() },
    { jobId: 'expired', status: 'queued', promptHash: hash, submittedAt: new Date(now - 2 * 3600_000).toISOString() },
    { jobId: 'foreign', status: 'queued', promptHash: promptHashOf('other'), submittedAt: new Date(now).toISOString() },
  ];
  assert.deepEqual(hordeJobList(jobs, { now }).map((j) => j.jobId), ['j1', 'j2', 'foreign']);
  assert.deepEqual(seedableHordeJobs(jobs, { promptHash: hash, now }).map((j) => j.jobId), ['j1', 'j2']);
  const snap = checkpointSnapshot({}, { prompt: 'fix it', hordeJobs: jobs });
  const validated = validateTaskCheckpoint({ ...snap, workspace: '/tmp/ws' }, '/tmp/ws', { now });
  assert.deepEqual(validated.hordeJobs.map((j) => j.jobId), ['j1', 'j2']);
  const stale = validateTaskCheckpoint({ ...snap, workspace: '/tmp/ws', updated: new Date(now - 40 * 86400_000).toISOString() }, '/tmp/ws', { now });
  assert.equal(stale, null);
});

test('checkpoint: prompt hash carried across truncated resume', () => {
  const longPrompt = 'fix '.repeat(1000);
  const snap = checkpointSnapshot({}, { prompt: longPrompt, hordeJobs: [{ jobId: 'j9', status: 'queued' }] });
  const resumed = checkpointSnapshot({}, { prompt: snap.prompt, promptHash: snap.promptHash, hordeJobs: snap.hordeJobs });
  assert.equal(resumed.promptHash, snap.promptHash);
  assert.equal(resumed.hordeJobs[0].promptHash, snap.promptHash);
});

test('failure packet: fingerprint binds error, reviewer and rollback render', () => {
  const a = errorFingerprint({ lastCheckFailure: { command: 'npm test', exit: 1, outputTail: 'alpha broke' }, remaining: ['x'] });
  const b = errorFingerprint({ lastCheckFailure: { command: 'npm test', exit: 1, outputTail: 'beta broke' }, remaining: ['x'] });
  assert.notEqual(a, b);
  const packet = buildFailurePacket({ remainingDeliverables: ['x'] }, {
    originalPrompt: 'fix it',
    reviewer: { cause: 'wrong import', fix: 'use real export', files: ['lib/a.mjs'] },
    rollback: { greenId: 'g1', restored: ['lib/a.mjs'], failed: [], rerunCommand: 'npm test', rerunExit: 0 },
  });
  const rendered = renderFailurePacket(packet);
  assert.match(rendered, /Flagship reviewer diagnosis: wrong import/);
  assert.match(rendered, /Rollback proof: restored 1/);
});

test('rewind: green pin survives prune, rollback restores same file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-green-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-home-'));
  fs.writeFileSync(path.join(root, 'a.mjs'), 'green\n');
  const green = await createCheckpoint({ root, sessionId: 's1', home, tool: 'write_file', args: { path: 'a.mjs' }, green: true, greenCheck: 'npm test' });
  assert.equal(green.ok, true);
  assert.equal(green.manifest.green, true);
  for (let i = 0; i < 5; i += 1) {
    fs.writeFileSync(path.join(root, 'a.mjs'), `v${i}\n`);
    await createCheckpoint({ root, sessionId: 's1', home, tool: 'write_file', args: { path: 'a.mjs' }, maxCount: 100 });
  }
  await pruneCheckpoints('s1', { home, maxCount: 2 });
  const kept = await listCheckpoints('s1', { home });
  assert.ok(kept.some((m) => m.id === green.id && m.green), 'green pinned through prune');
  fs.writeFileSync(path.join(root, 'a.mjs'), 'broken\n');
  const out = await rewindTo('s1', green.id, { root, home, mode: 'code', rollback: true });
  assert.equal(out.ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'a.mjs'), 'utf8'), 'green\n');
  const marked = await markCheckpointGreen('s1', kept[kept.length - 1].id, { home, check: 'npm test' });
  assert.equal(marked.ok, true);
});

test('checkpoint retention prune drops expired records', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-prune-'));
  const snap = checkpointSnapshot({}, { prompt: 'old task', sessionId: 's-old' });
  const file = await writeTaskCheckpoint(root, snap);
  const old = new Date(Date.now() - 40 * 86400_000);
  fs.utimesSync(file, old, old);
  const { dropped } = await pruneTaskCheckpoints(root);
  assert.ok(dropped.length >= 1);
  assert.equal(fs.existsSync(file), false);
});
