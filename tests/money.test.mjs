import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectMoneyTask, moneyNote, detectSecrets, redactSecrets, secretRefusalNote,
  compareQuotes, formatQuoteComparison, keccak256, checksumAddress,
  validateAddress, buildTxPreview, decodeCalldata, checkAddress,
  runMoneyTool, MONEY_RULE, MONEY_RULE_SHORT, mainnetOwnerToken,
} from '../lib/money.mjs';
import { SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { TOOL_SCHEMA, runTool } from '../lib/tools.mjs';
import { isReadOnlyTool } from '../lib/permission-modes.mjs';

// Test card is the industry-standard 4242… test number (Luhn-valid,
// not a real card); seed words are the public all-"abandon" test
// vector shape, labelled so detection is exercised.
const TEST_CARD = '4242 4242 4242 4242';
const TEST_SEED = 'seed phrase: ' + Array(11).fill('abandon').join(' ') + ' about';
const TEST_KEY = 'private key: 0x' + 'ab'.repeat(32);
const ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe'; // EIP-55 spec example

test('money task detection: cc-to-crypto, wallet, and non-money dev work untouched', () => {
  assert.equal(detectMoneyTask('buy bitcoin with my credit card, cheapest way in Canada').kind, 'cc-to-crypto');
  assert.equal(detectMoneyTask('compare MoonPay vs Transak fees for $200 of ETH').kind, 'cc-to-crypto');
  assert.equal(detectMoneyTask('check my metamask wallet balance').kind, 'wallet');
  assert.equal(detectMoneyTask('send 0.1 eth to this address').kind, 'transfer');
  assert.equal(detectMoneyTask('build a checkout form that validates a credit card field').kind, null);
  assert.equal(detectMoneyTask('fix the parser bug').kind, null);
});

test('playbook note: live research, Canada, KYC, fee math, hard lines', () => {
  const note = moneyNote('buy crypto with my card in Canada');
  for (const needle of ['fetch_url', 'Canada', 'KYC', 'compare_quotes', 'source URL + time',
    'settlement', 'cc_compare', 'no KYC/AML evasion', 'test buy']) {
    assert.ok(note.includes(needle), `note missing: ${needle}`);
  }
  const wallet = moneyNote('check my wallet and send eth');
  for (const needle of ['watch-only', 'testnet', 'preview_tx', 'unlimited approvals', 'explicit confirmation']) {
    assert.ok(wallet.includes(needle), `wallet note missing: ${needle}`);
  }
  assert.equal(moneyNote('fix the parser'), null);
});

test('prompt rules ship on both routes and the money tool is offered read-only', () => {
  assert.ok(SYSTEM_PROMPT.includes(MONEY_RULE));
  assert.ok(TEXT_SYSTEM_PROMPT.includes(MONEY_RULE_SHORT));
  assert.ok(TOOL_SCHEMA.some((t) => t.name === 'money'));
  assert.equal(isReadOnlyTool('money', { action: 'preview_tx' }), true);
});

test('offered card is owner data; seed/key refused note; none in report', async () => {
  // J: cards should not be secret. Stored in vault, full show, model
  // pulls when he asks. Redaction still guards reports/git/public.
  assert.deepEqual(detectSecrets(`here you go ${TEST_CARD}`), ['card']);
  assert.equal(secretRefusalNote(`use this ${TEST_CARD} to buy eth`), null);
  for (const [offered, kind] of [[TEST_CARD, 'card'], [TEST_SEED, 'seed-phrase'], [TEST_KEY, 'private-key']]) {
    assert.deepEqual(detectSecrets(`here you go ${offered}`), [kind]);
    if (kind !== 'card') {
      const note = secretRefusalNote(`use this ${offered} to buy eth`);
      assert.match(note, /Do NOT repeat, store, log or use it/);
      assert.match(note, /treated as exposed/);
      assert.ok(!note.includes(offered.replace(/^[^:]*: /, '')), 'secret value leaked into note');
    }
    const redacted = redactSecrets(`report: paid with ${offered} ok`);
    assert.ok(redacted.includes(`[redacted:${kind}]`));
    assert.ok(!redacted.includes('4242') && !redacted.includes('abandon') && !redacted.includes('abab'));
    // Tool refuses seed/key args, accepts card, never echoes either.
    const refused = await runMoneyTool({ action: 'validate_address', address: offered });
    if (kind !== 'card') assert.match(refused, /Refused: secret material/);
    assert.ok(!refused.includes('4242') && !refused.includes('abandon'));
  }
  // A bare tx hash is not a secret; a normal sentence is not a seed.
  assert.deepEqual(detectSecrets('tx 0x' + 'cd'.repeat(32) + ' confirmed'), []);
  assert.deepEqual(detectSecrets('the quick brown fox jumps over the lazy dog near the river bank today'), []);
});

test('scripted cc-to-crypto: researched quotes compared with exact fee math + safety flags', async () => {
  // Stubbed research results (as web_search/fetch_url would return):
  // two live-labelled quotes, one stale, one arithmetic mismatch.
  const now = Date.parse('2026-12-17T15:00:00Z');
  const rows = compareQuotes([
    { provider: 'MoonPay', pay: '200', currency: 'CAD', providerFee: '9.00', networkFee: '3.50',
      pricePerCoin: '3750', receive: '0.05', coin: 'ETH', source: 'https://moonpay.com/fees', quotedAt: '2026-12-17T14:58:00Z' },
    { provider: 'Newton', pay: '200', currency: 'CAD', providerFee: '2.00', networkFee: '1.00',
      pricePerCoin: '3750', receive: '0.05253333', coin: 'ETH', source: 'https://newton.co/fees', quotedAt: '2026-12-17T14:59:00Z' },
    { provider: 'ShadySwap', pay: '200', currency: 'CAD', providerFee: '0', networkFee: '0',
      pricePerCoin: '3750', receive: '0.09', coin: 'ETH', quotedAt: '2026-12-17T13:00:00Z' },
  ], { now, fetchedEvidence: [
    { url: 'https://moonpay.com/fees', at: '2026-12-17T14:58:00Z', text: 'MoonPay pay 200 CAD receive 0.05 ETH price 3750 fees 9.00 and 3.50' },
    { url: 'https://newton.co/fees', at: '2026-12-17T14:59:00Z', text: 'Newton pay 200 CAD receive 0.05253333 ETH price 3750 fees 2.00 and 1.00' },
  ] });
  // Newton: (200-3)/3750 = 0.0525333… exact, best effective price first.
  assert.equal(rows[0].provider, 'Newton');
  assert.equal(rows[0].expectedReceive, '0.05253333');
  assert.equal(rows[0].fees, '3');
  assert.equal(rows[0].feePct, '1.5');
  assert.deepEqual(rows[0].flags, []);
  const moon = rows.find((r) => r.provider === 'MoonPay');
  assert.equal(moon.expectedReceive, '0.05'); // (200-12.5)/3750 exactly
  assert.equal(moon.feePct, '6.25');
  const shady = rows.find((r) => r.provider === 'ShadySwap');
  assert.ok(shady.flags.some((f) => f.includes('arithmetic mismatch')));
  assert.ok(shady.flags.some((f) => f.includes('unverified: no source')));
  assert.ok(shady.flags.some((f) => f.includes('stale')));
  const table = formatQuoteComparison(rows);
  assert.match(table, /Newton: pay 200 CAD -> receive 0\.05253333 ETH/);
  assert.match(table, /FLAGS:/);
  assert.match(table, /provider's own checkout/);
  // Same through the tool surface the model actually calls.
  const viaTool = await runTool('money', { action: 'compare_quotes', quotes: [
    { provider: 'Newton', pay: '200', currency: 'CAD', providerFee: '2', networkFee: '1',
      pricePerCoin: '3750', receive: '0.05253333', coin: 'ETH', source: 'https://newton.co/fees', quotedAt: new Date().toISOString() },
  ] }, { root: process.cwd(), approve: async () => true });
  assert.match(viaTool, /effective 3807\.1/);
});

test('keccak + EIP-55 address validation', () => {
  assert.equal(keccak256(''), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(checksumAddress(ADDR.toLowerCase()), ADDR);
  const ok = validateAddress(ADDR);
  assert.equal(ok.ok, true);
  assert.equal(ok.checksum, 'valid EIP-55');
  assert.equal(ok.short, '0xde0B…7BAe');
  const tampered = validateAddress('0xde0b295669a9FD93d5F28D9Ec85E40f4cb697BAe');
  assert.equal(tampered.ok, false);
  assert.match(tampered.checksum, /INVALID/);
  assert.match(tampered.error, /INVALID EIP-55 checksum/);
  assert.match(tampered.error, /do not send/);
  assert.match(validateAddress('ab'.repeat(32)).error, /private-key\/tx-hash shaped/);
});

test('tampered mixed-case address reports a concrete error through the tool and preview', async () => {
  const tampered = '0xde0b295669a9FD93d5F28D9Ec85E40f4cb697BAe';
  const viaTool = await runMoneyTool({ action: 'validate_address', address: tampered });
  assert.match(viaTool, /Invalid address: INVALID EIP-55 checksum/);
  assert.match(viaTool, /do not send/);
  assert.ok(!viaTool.includes('undefined'));
  const preview = buildTxPreview({ to: tampered, valueEth: '0.01', gasLimit: 21000, maxFeePerGasGwei: '20' });
  assert.equal(preview.ok, false);
  assert.match(preview.error, /INVALID EIP-55 checksum/);
  assert.ok(!preview.error.includes('undefined'));
});

test('testnet tx preview works; mainnet refused without explicit confirmation', async () => {
  const preview = buildTxPreview({ to: ADDR, valueEth: '0.01', gasLimit: 21000, maxFeePerGasGwei: '20' });
  assert.equal(preview.ok, true);
  assert.equal(preview.network, 'testnet');
  assert.equal(preview.chain, 'sepolia');
  assert.equal(preview.chainId, 11155111);
  assert.equal(preview.unsignedTx.valueWei, '10000000000000000');
  assert.equal(preview.summary.gasCeiling, '0.00042 ETH (21000 gas)');
  assert.equal(preview.summary.worstCaseTotal, '0.01042 ETH');
  assert.match(preview.next, /signs in their own wallet/);

  const mainnet = buildTxPreview({ chain: 'ethereum', to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20' });
  assert.equal(mainnet.ok, false);
  assert.match(mainnet.error, /MAINNET \(real money\)/);
  const confirmAlone = buildTxPreview({ chain: 'ethereum', to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20', mainnetConfirm: 'MAINNET' });
  assert.equal(confirmAlone.ok, false, 'model-supplied MAINNET string is not owner confirmation');
  assert.match(confirmAlone.error, /owner action token/);
  const ownerToken = mainnetOwnerToken({ chain: 'ethereum', to: ADDR, valueEth: '0.01' });
  const gas = { gasSource: 'https://gas.example/api', gasCheckedAt: '2026-12-19T12:00:00Z' };
  const confirmed = buildTxPreview({ chain: 'ethereum', to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20', ownerConfirmation: ownerToken, ...gas });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.network, 'MAINNET');
  const wrongAmount = buildTxPreview({ chain: 'ethereum', to: ADDR, valueEth: '0.02', maxFeePerGasGwei: '20', ownerConfirmation: ownerToken, ...gas });
  assert.equal(wrongAmount.ok, false, 'owner token is bound to the exact amount');
  const zeroGas = buildTxPreview({ chain: 'ethereum', to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '0', ownerConfirmation: ownerToken, ...gas });
  assert.equal(zeroGas.ok, false);
  const noChecksum = buildTxPreview({ chain: 'ethereum', to: ADDR.toLowerCase(), valueEth: '0.01', maxFeePerGasGwei: '20', ownerConfirmation: ownerToken, ...gas });
  assert.equal(noChecksum.ok, false);
  const noGasLabel = buildTxPreview({ chain: 'ethereum', to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20', ownerConfirmation: ownerToken });
  assert.equal(noGasLabel.ok, false);
  const zeroAddress = buildTxPreview({ chain: 'ethereum', to: '0x' + '0'.repeat(40), valueEth: '0.01', maxFeePerGasGwei: '20', ownerConfirmation: ownerToken, ...gas });
  assert.equal(zeroAddress.ok, false);

  const viaTool = await runMoneyTool({ action: 'preview_tx', to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20' });
  assert.match(viaTool, /Unsigned tx preview \(testnet sepolia/);
  assert.match(viaTool, /worst-case total 0\.01042 ETH/);
  // A model-supplied token in tool args is ignored; only owner/CLI context counts.
  const modelToken = await runMoneyTool({ action: 'preview_tx', chain: 'ethereum', to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20', mainnetConfirm: 'MAINNET', ownerConfirmation: ownerToken });
  assert.match(modelToken, /Refused|refused without an owner action token/);
  const ownerTool = await runMoneyTool({ action: 'preview_tx', chain: 'ethereum', to: ADDR, valueEth: '0.01', maxFeePerGasGwei: '20', ...gas }, { ownerMainnetConfirmation: ownerToken });
  assert.match(ownerTool, /MAINNET ethereum/);
});

test('unlimited approval decoded and flagged; capped approval is not', () => {
  const spender = '0'.repeat(24) + ADDR.slice(2).toLowerCase();
  const unlimited = decodeCalldata('0x095ea7b3' + spender + 'f'.repeat(64));
  assert.equal(unlimited.unlimited, true);
  assert.equal(unlimited.spender, ADDR);
  assert.match(unlimited.warnings.join(' '), /UNLIMITED token approval/);
  const capped = decodeCalldata('0x095ea7b3' + spender + (1000n).toString(16).padStart(64, '0'));
  assert.equal(capped.unlimited, false);
  assert.deepEqual(capped.warnings, []);
  const preview = buildTxPreview({ to: ADDR, valueEth: '0', gasLimit: 60000, maxFeePerGasGwei: '10',
    data: '0x095ea7b3' + spender + 'f'.repeat(64) });
  assert.match(preview.warnings.join(' '), /UNLIMITED/);
});

test('read-only address check: stub RPC, read methods only, labelled source+time', async () => {
  const methods = [];
  const fetchImpl = async (url, opts) => {
    const { method } = JSON.parse(opts.body);
    methods.push(method);
    const result = { eth_chainId: '0xaa36a7', eth_getBalance: '0xde0b6b3a7640000',
      eth_getTransactionCount: '0x7', eth_gasPrice: '0x4a817c800', eth_blockNumber: '0x1234' }[method];
    return { json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  const r = await checkAddress({ address: ADDR, chain: 'sepolia', rpcUrl: 'http://127.0.0.1:8545', fetchImpl,
    now: () => new Date('2026-12-17T15:00:00Z') });
  assert.equal(r.ok, true);
  assert.equal(r.chainId, 11155111);
  assert.equal(r.balance, '1');
  assert.equal(r.nonce, 7);
  assert.equal(r.gasPriceGwei, '20');
  assert.equal(r.source, 'https://ethereum-sepolia-rpc.publicnode.com');
  assert.equal(r.checkedAt, '2026-12-17T15:00:00.000Z');
  assert.ok(methods.every((m) => ['eth_chainId', 'eth_getBalance', 'eth_getTransactionCount', 'eth_gasPrice', 'eth_blockNumber'].includes(m)));
  const bad = await checkAddress({ address: 'ab'.repeat(32), rpcUrl: 'https://rpc.example', fetchImpl });
  assert.equal(bad.ok, false);
});
