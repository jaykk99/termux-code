// J's own CC-to-crypto script: the automation is the product, not a
// provider UI. Deterministic local state machine, few model steps:
// quote every route exact-received -> pick route -> prepare order ->
// drive the automatable checkout steps on the official domain ->
// stop for J's tap (3DS/bank approval/signing) -> verify the crypto
// landed in his wallet by explorer/RPC with tx hash -> optional
// swap/bridge leg after onramp -> receipt + wealth-evidence log.
// A card purchase always has a counterparty (exchange/processor/P2P
// seller); the script automates that leg, it cannot mint crypto
// from a card. Own card/wallet only, legit counterparties, inside
// provider limits and KYC. No stolen cards, no KYC/AML evasion, no
// mixers, no chargeback fraud, no limit bypass, no CAPTCHA or bank
// security bypass. Card is J's data: pulled from the vault when he
// asks, masked on display (last 4 only); never written to checkpoint/receipt/log/git.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import {
  fetchPrices, rankProviders, validateCoinAddress, checkOfficialDomain,
  receiptRecord, PROVIDERS,
} from './cc-crypto.mjs';
import { checkAddress, buildTxPreview, DEFAULT_RPC, EXPLORERS } from './money.mjs';
import { redactDeep, redactAllSecrets } from './secret-guard.mjs';

export const CC_STEPS = [
  'quote', 'pick-route', 'prepare-order', 'checkout', 'owner-tap',
  'verify-landing', 'swap-leg', 'receipt',
];

/* ---------------- checkout preparation (read-only) ----------------
 * Field/tap checklist per provider, prepared before any checkout is
 * driven. Verification status, honest: official homepages for
 * banxa.com and coinbase.com were fetched read-only 2026-12-18
 * (Banxa page confirms a checkout + KYC flow; Coinbase page is
 * marketing/sign-in). The actual checkout fields sit behind JS and
 * sign-in, so the field mapping below is GENERIC and UNVERIFIED
 * against a live checkout screen — it is a preparation checklist,
 * not a claim about a provider's current DOM. No purchase, no card
 * entry and no sign-in happen here. Card values are never part of
 * the checklist: only the field name and where it comes from. */
export const CHECKOUT_PREP_VERIFICATION = Object.freeze({
  domainsCheckedAt: '2026-12-18',
  domainsFetchedReadOnly: ['banxa.com', 'coinbase.com'],
  fieldsVerified: false,
  note: 'official homepages fetched read-only; checkout fields behind JS/sign-in, generic field mapping unverified against a live checkout',
});

const DIRECT_FIELDS = [
  { field: 'coin', source: 'plan', automatable: true },
  { field: 'fiatAmount+currency', source: 'plan', automatable: true },
  { field: 'destinationWalletAddress', source: 'plan (own wallet, validated)', automatable: true },
  { field: 'network/blockchain', source: 'plan', automatable: true },
  { field: 'paymentMethod (card)', source: 'owner choice', automatable: false },
  { field: 'cardNumber/expiry/cvc', source: 'vault at checkout on owner go; never logged/checkpointed', automatable: true },
  { field: 'email', source: 'owner', automatable: false },
  { field: 'identity/KYC documents', source: 'owner only', automatable: false },
  { field: 'terms/consent checkboxes', source: 'owner reads and accepts', automatable: false },
  { field: 'quote readback (total, fees, exact coin received)', source: 'provider screen, read-only check vs plan tolerance', automatable: true },
];
const CUSTODIAL_FIELDS = [
  { field: 'account sign-in', source: 'owner only', automatable: false },
  { field: 'coin', source: 'plan', automatable: true },
  { field: 'fiatAmount+currency', source: 'plan', automatable: true },
  { field: 'paymentMethod (card on file or new card)', source: 'owner choice; new card from vault on owner go, never logged', automatable: false },
  { field: 'identity/KYC documents', source: 'owner only', automatable: false },
  { field: 'quote readback (total, fees, exact coin received)', source: 'provider screen, read-only check vs plan tolerance', automatable: true },
  { field: 'withdrawal destinationWalletAddress+network (after buy)', source: 'plan (own wallet, validated)', automatable: true },
];
const OWNER_TAPS = [
  'final confirm / buy button on the checkout screen',
  '3DS / bank approval in banking app',
  'KYC identity steps if the provider asks',
  'CAPTCHA if shown (never bypassed)',
  'wallet signing for any swap/bridge/withdrawal leg',
];

export const CHECKOUT_PREP = Object.freeze(Object.fromEntries(
  PROVIDERS.filter((p) => p.canadaCard).map((p) => {
    const direct = /direct/.test(p.delivery || '');
    return [p.name, Object.freeze({
      provider: p.name,
      officialDomain: p.domain,
      url: `https://www.${p.domain}`,
      delivery: p.delivery,
      directToWallet: direct,
      kyc: p.kyc,
      fields: direct ? DIRECT_FIELDS : CUSTODIAL_FIELDS,
      ownerTaps: OWNER_TAPS,
      verification: CHECKOUT_PREP_VERIFICATION,
    })];
  }),
));

/** Checklist for one provider, or null if not a card route here. */
export function checkoutPrepFor(provider) {
  return CHECKOUT_PREP[provider] || null;
}

/**
 * Lookalike guard for a checkout URL: must be https, on the named
 * provider's official domain (or a subdomain of it), and pass the
 * official-domain check. Anything else is refused before a card
 * field is ever touched: coinbase.com.evil.com, evilcoinbase.com,
 * banxa-verify.com and a Banxa plan pointed at coinbase.com all fail.
 */
export function validateCheckoutUrl(url, provider) {
  const prep = checkoutPrepFor(provider);
  if (!prep) return { ok: false, error: `no checkout prep for provider ${provider}` };
  let parsed;
  try { parsed = new URL(String(url)); } catch { return { ok: false, error: 'not a URL' }; }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: `checkout URL must be https, got ${parsed.protocol}//${parsed.hostname}` };
  }
  const host = parsed.hostname.toLowerCase();
  const domainCheck = checkOfficialDomain(host);
  if (!domainCheck.ok) return { ok: false, error: domainCheck.warning || `${host} is not an official provider domain` };
  if (host !== prep.officialDomain && !host.endsWith(`.${prep.officialDomain}`)) {
    return { ok: false, error: `domain mismatch: ${provider} checkout must be on ${prep.officialDomain}, got ${host}. Do not enter card details.` };
  }
  return { ok: true, provider, host, officialDomain: prep.officialDomain };
}

export function ccStateDir() {
  return path.join(os.homedir(), '.termux-code', 'cc-script');
}

/** Route choice: best exact-received wins, with a direct-to-wallet
 *  preference inside a tolerance (custodial withdrawal is a second
 *  fee, a second wait, and a second failure mode). */
export function pickRoute(rows, { preferDirectWithinPct = 0.5 } = {}) {
  const ok = rows.filter((r) => r.ok && r.receiveCoin > 0);
  if (!ok.length) return null;
  const best = ok[0];
  const direct = ok.find((r) => /direct/.test(r.delivery || ''));
  if (direct && direct !== best) {
    const shortfallPct = ((best.receiveCoin - direct.receiveCoin) / best.receiveCoin) * 100;
    if (shortfallPct <= preferDirectWithinPct) {
      return { ...direct, pickedWhy: `direct to own wallet, within ${shortfallPct.toFixed(2)}% of best rate (${best.provider})` };
    }
  }
  return { ...best, pickedWhy: 'best exact amount received' };
}

/**
 * Build a run plan (dry-run default). Pure given prices/rows, so it
 * is testable offline; runCcScript fetches live inputs.
 */
export function buildCcPlan({ coin = 'BTC', payCad = 100, address = null, network = null, priceCad, priceSource, fetchedAt, rows, swapTo = null, preferDirectWithinPct } = {}) {
  const c = String(coin).toUpperCase();
  const route = pickRoute(rows || [], { preferDirectWithinPct });
  const warnings = [];
  let addressCheck = null;
  if (address) {
    addressCheck = validateCoinAddress(c, address, network);
    if (!addressCheck.ok) warnings.push(`ADDRESS PROBLEM: ${addressCheck.error}`);
  } else {
    warnings.push('No destination address yet: give your own wallet address for this coin/network before checkout.');
  }
  const domainCheck = route ? checkOfficialDomain(route.domain) : null;
  if (route && !domainCheck.ok) warnings.push(`DOMAIN WARNING: ${domainCheck.warning}`);
  const providerMeta = route ? PROVIDERS.find((p) => p.name === route.provider) : null;
  return {
    kind: 'cc-run-plan', version: 1,
    coin: c, payCad: Number(payCad), network: network || addressCheck?.network || null,
    address: addressCheck?.ok ? addressCheck.address : address,
    addressShort: addressCheck?.short || null,
    priceCad, priceSource, fetchedAt,
    ranking: rows, route,
    checkout: route ? {
      provider: route.provider, domain: route.domain,
      url: `https://www.${route.domain}`,
      domainVerified: domainCheck?.ok === true,
      delivery: route.delivery, kyc: route.kyc || providerMeta?.kyc || null,
      fields: [
        { field: 'coin', value: c }, { field: 'amountCad', value: Number(payCad) },
        { field: 'destinationAddress', value: addressCheck?.ok ? addressCheck.address : address },
        ...(network ? [{ field: 'network', value: network }] : []),
        { field: 'card', value: '[pulled from vault at checkout when you ask; never logged]' },
      ],
      automatable: [
        'open official domain (lookalike-checked) and prefill coin/amount/address fields',
        'read back the live quote: total charged, fees, exact coin received; abort if worse than plan tolerance',
        'fill card fields from the vault on your go',
      ],
      ownerTap: [
        '3DS / bank approval in your banking app',
        'KYC identity steps if the provider asks',
        'final confirm on the checkout screen',
        'wallet signing for any swap/bridge leg',
      ],
      // Prepared field/tap checklist; generic mapping, labelled
      // unverified until seen on a live checkout screen.
      prep: checkoutPrepFor(route.provider),
      urlCheck: validateCheckoutUrl(`https://www.${route.domain}`, route.provider),
    } : null,
    swapLeg: swapTo ? {
      to: String(swapTo).toUpperCase(),
      note: 'After landing verifies: quote on own AMM pool (paper/testnet) or DEX unsigned preview; sign in your wallet.',
    } : null,
    steps: CC_STEPS.map((s, i) => ({ n: i + 1, step: s, state: s === 'quote' || s === 'pick-route' ? 'done' : 'pending' })),
    warnings,
    dryRun: true,
  };
}

export function formatCcPlan(plan) {
  const lines = [
    `CC script ${plan.dryRun ? 'DRY RUN' : 'LIVE'}: $${plan.payCad} CAD -> ${plan.coin}${plan.network ? ` on ${plan.network}` : ''}${plan.addressShort ? ` to ${plan.addressShort}` : ''}`,
    `spot $${plan.priceCad} CAD (${plan.priceSource} @ ${plan.fetchedAt})`,
    ...(plan.address ? [`Destination (own wallet, eyeball every character): ${plan.address}${plan.network ? ` on ${plan.network}` : ''}`] : []),
  ];
  for (const r of plan.ranking || []) {
    lines.push(r.ok
      ? `  ${r.provider}: receive ${r.receiveCoin} ${plan.coin} (exact ${r.exact?.receiveCoin ?? r.receiveCoin}), fees $${r.feeCad} CAD (${r.feePct}% + fixed) + spread ${r.spreadPct}% + network fee ${r.networkFeeCoin} ${plan.coin}, net $${r.netCad} CAD, effective $${r.effectivePriceCad} CAD/${plan.coin}, total cost ${r.totalCostPct}%, break-even $${r.breakEvenPriceCad} CAD, ${r.delivery}`
      : `  ${r.provider}: ${r.note}`);
  }
  if (plan.route) {
    lines.push(`Picked: ${plan.route.provider} (${plan.route.domain}) receive ${plan.route.receiveCoin} ${plan.coin} — ${plan.route.pickedWhy}`);
    lines.push(`Checkout: ${plan.checkout.url} domain verified: ${plan.checkout.domainVerified}`);
    lines.push(`Script drives: ${plan.checkout.automatable.join('; ')}`);
    lines.push(`Your tap: ${plan.checkout.ownerTap.join('; ')}`);
    if (plan.checkout.prep) {
      lines.push(`Checkout prep (${plan.checkout.prep.officialDomain}, ${plan.checkout.prep.directToWallet ? 'direct to wallet' : 'custodial then withdraw'}): fields ${plan.checkout.prep.fields.map((f) => f.field).join(', ')}`);
      lines.push(`Field mapping unverified: ${plan.checkout.prep.verification.note} (domains checked ${plan.checkout.prep.verification.domainsCheckedAt})`);
    }
  } else lines.push('No route priced: re-quote live before buying.');
  if (plan.swapLeg) lines.push(`Swap leg after landing: -> ${plan.swapLeg.to}. ${plan.swapLeg.note}`);
  for (const w of plan.warnings) lines.push(`WARNING: ${w}`);
  lines.push(`Steps: ${plan.steps.map((s) => `${s.n}.${s.step}:${s.state}`).join(' ')}`);
  return lines.join('\n');
}

/* ---------------- landing verification ---------------- */

const EVM_NETWORKS = { ethereum: 'ethereum', base: 'base', arbitrum: 'arbitrum', optimism: 'optimism', polygon: 'polygon' };

/**
 * Verify crypto landed: by tx hash when given, else balance read.
 * EVM: JSON-RPC receipt + balance. BTC: mempool.space public API.
 * SOL: public RPC getTransaction/getBalance. Read-only, labelled
 * source+time. Returns evidence suitable for the receipt log.
 */
const TOKEN_CONTRACTS = Object.freeze({
  ethereum: { USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', USDT: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
  base: { USDC: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' },
  arbitrum: { USDC: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', USDT: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9' },
  optimism: { USDC: '0x0b2c639c533813f4aa9d7837caf62653d097ff85', USDT: '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58' },
  polygon: { USDC: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', USDT: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f' },
});
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

function unitsFromDecimal(value, decimals) {
  const s = String(value ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  if (f.length > decimals) return null;
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

export async function verifyLanding({ coin, address, txHash = null, network = null, expectedAmount = null, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const c = String(coin || '').toUpperCase();
  const at = now().toISOString();
  const bad = (error, extra = {}) => ({
    ok: false, verified: false, coin: c, address, txHash, evidence: 'unverified', confirmed: false,
    error, checkedAt: at, ...extra,
  });
  try {
    if (c === 'BTC') {
      if (txHash && !/^[0-9a-f]{64}$/i.test(String(txHash))) return bad('invalid BTC tx hash', { source: 'mempool.space' });
      let tx = null;
      if (txHash) {
        const res = await fetchImpl(`https://mempool.space/api/tx/${txHash}`);
        if (!res.ok) return bad(`mempool.space tx lookup ${res.status}`, { source: 'mempool.space' });
        tx = await res.json();
      }
      const res = await fetchImpl(`https://mempool.space/api/address/${address}`);
      if (!res.ok) return bad(`mempool.space address lookup ${res.status}`, { source: 'mempool.space' });
      const body = await res.json();
      const funded = body?.chain_stats?.funded_txo_sum ?? 0;
      const spent = body?.chain_stats?.spent_txo_sum ?? 0;
      if (!txHash) {
        return {
          ok: true, verified: false, coin: c, address, balance: (funded - spent) / 1e8, unit: 'BTC',
          txHash: null, confirmed: null, blockHeight: null,
          explorerUrl: `https://mempool.space/address/${address}`,
          source: 'mempool.space', checkedAt: at, evidence: 'balance-only',
        };
      }
      if (!tx) return bad('transaction not found on mempool.space', { source: 'mempool.space' });
      const confirmed = tx?.status?.confirmed === true;
      const blockHeight = tx?.status?.block_height ?? null;
      const confirmations = Number.isFinite(Number(tx?.status?.confirmations)) ? Number(tx.status.confirmations)
        : confirmed && Number.isFinite(Number(blockHeight)) ? 1 : 0;
      if (!confirmed || confirmations < 1) return bad('BTC transaction is unconfirmed', { source: 'mempool.space', confirmations: 0 });
      const outs = Array.isArray(tx?.vout) ? tx.vout : [];
      const hit = outs.filter((o) => String(o?.scriptpubkey_address || '').toLowerCase() === String(address).toLowerCase());
      const totalSats = hit.reduce((sum, o) => sum + (Number(o?.value) || 0), 0);
      if (!hit.length || !(totalSats > 0)) return bad('BTC transaction has no output to the stated address', { source: 'mempool.space' });
      if (expectedAmount !== null && expectedAmount !== undefined) {
        const want = unitsFromDecimal(expectedAmount, 8);
        if (want === null || BigInt(totalSats) < want) return bad('BTC transaction amount is below the expected amount', { source: 'mempool.space' });
      }
      return {
        ok: true, verified: true, coin: c, address, balance: (funded - spent) / 1e8, unit: 'BTC',
        txHash, confirmed: true, confirmations, matched: { to: true, valueSats: totalSats }, blockHeight,
        explorerUrl: `https://mempool.space/tx/${txHash}`,
        source: 'mempool.space', checkedAt: at, evidence: 'live',
      };
    }
    if (c === 'SOL') {
      const rpc = 'https://api.mainnet-beta.solana.com';
      const call = async (method, params) => {
        const res = await fetchImpl(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const body = await res.json();
        if (body?.error) throw new Error(body.error.message || method);
        return body.result;
      };
      const bal = await call('getBalance', [address]);
      if (!txHash) {
        return {
          ok: true, verified: false, coin: c, address, balance: (bal?.value ?? 0) / 1e9, unit: 'SOL',
          txHash: null, confirmed: null, slot: bal?.context?.slot ?? null,
          explorerUrl: `https://solscan.io/account/${address}`,
          source: rpc, checkedAt: at, evidence: 'balance-only',
        };
      }
      if (!/^[1-9A-HJ-NP-Za-km-z]{40,100}$/.test(String(txHash))) return bad('invalid SOL transaction signature', { source: rpc });
      const tx = await call('getTransaction', [txHash, { maxSupportedTransactionVersion: 0 }]);
      if (!tx) return bad('SOL transaction not found', { source: rpc });
      if (tx.meta?.err) return bad('SOL transaction failed on chain', { source: rpc });
      const keys = tx?.transaction?.message?.accountKeys;
      const keyList = Array.isArray(keys) ? keys.map((k) => (typeof k === 'string' ? k : k?.pubkey)) : [];
      let deltaLamports = null;
      if (keyList.length && Array.isArray(tx?.meta?.preBalances) && Array.isArray(tx?.meta?.postBalances)) {
        const idx = keyList.indexOf(address);
        if (idx < 0) return bad('SOL transaction does not include the stated address', { source: rpc });
        deltaLamports = (Number(tx.meta.postBalances[idx]) || 0) - (Number(tx.meta.preBalances[idx]) || 0);
        if (!(deltaLamports > 0)) return bad('SOL transaction does not credit the stated address', { source: rpc });
        if (expectedAmount !== null && expectedAmount !== undefined) {
          const want = unitsFromDecimal(expectedAmount, 9);
          if (want === null || BigInt(deltaLamports) < want) return bad('SOL transaction amount is below the expected amount', { source: rpc });
        }
      }
      let slot = tx?.slot ?? bal?.context?.slot ?? null;
      let confirmations = 0;
      try {
        const slotNow = await call('getSlot', []);
        if (Number.isFinite(Number(slotNow)) && Number.isFinite(Number(tx?.slot))) confirmations = Math.max(0, Number(slotNow) - Number(tx.slot) + 1);
      } catch { /* signature slot alone is not confirmation */ }
      if (confirmations < 1) return bad('SOL transaction confirmation is not verified', { source: rpc, slot });
      return {
        ok: true, verified: true, coin: c, address, balance: (bal?.value ?? 0) / 1e9, unit: 'SOL',
        txHash, confirmed: true, confirmations, slot, matched: { to: true, deltaLamports },
        explorerUrl: `https://solscan.io/tx/${txHash}`,
        source: rpc, checkedAt: at, evidence: 'live',
      };
    }
    // EVM family (ETH/USDC/USDT on an EVM network)
    const chain = EVM_NETWORKS[String(network || 'ethereum').toLowerCase()] || 'ethereum';
    const check = await checkAddress({ address, chain, fetchImpl, now });
    if (!check.ok) return bad(check.error, { source: DEFAULT_RPC[chain] });
    const explorerBase = EXPLORERS[check.chainId];
    if (!txHash) {
      return {
        ok: true, verified: false, coin: c, address: check.address, balance: Number(check.balance), unit: c === 'ETH' ? 'ETH (native)' : c,
        chain, chainId: check.chainId, block: check.block, txHash: null, confirmed: null,
        explorerUrl: check.explorerUrl, source: check.source, checkedAt: at, evidence: 'balance-only',
      };
    }
    if (!/^0x[0-9a-f]{64}$/i.test(String(txHash))) return bad('invalid EVM transaction hash', { source: DEFAULT_RPC[chain], chain });
    const rpc = async (method, params = []) => {
      const res = await fetchImpl(DEFAULT_RPC[chain], {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
      const body = await res.json();
      if (body?.error) throw new Error(body.error.message || method);
      return body?.result ?? null;
    };
    const [receipt, tx, blockHex] = await Promise.all([
      rpc('eth_getTransactionReceipt', [txHash]),
      rpc('eth_getTransactionByHash', [txHash]),
      rpc('eth_blockNumber', []),
    ]);
    if (!receipt) return bad('transaction receipt not found', { source: DEFAULT_RPC[chain], chain });
    if (!tx) return bad('transaction not found', { source: DEFAULT_RPC[chain], chain });
    if (receipt.status !== '0x1') return bad('transaction reverted on chain', { source: DEFAULT_RPC[chain], chain });
    const head = Number(BigInt(blockHex || '0x0'));
    const mined = Number(BigInt(receipt.blockNumber || '0x0'));
    const confirmations = mined > 0 ? Math.max(0, head - mined + 1) : 0;
    if (confirmations < 1) return bad('transaction has no confirmed block yet', { source: DEFAULT_RPC[chain], chain, confirmations: 0 });
    const to = String(tx.to || '').toLowerCase();
    const addr = String(check.address).toLowerCase();
    if (c === 'ETH') {
      if (to !== addr) return bad('transaction recipient does not match the stated address', { source: DEFAULT_RPC[chain], chain });
      const valueWei = receipt.value ? BigInt(receipt.value) : BigInt(tx.value || '0x0');
      if (!(valueWei > 0n)) return bad('transaction value is zero', { source: DEFAULT_RPC[chain], chain });
      if (expectedAmount !== null && expectedAmount !== undefined) {
        const want = unitsFromDecimal(expectedAmount, 18);
        if (want === null || valueWei < want) return bad('transaction value is below the expected amount', { source: DEFAULT_RPC[chain], chain });
      }
      return {
        ok: true, verified: true, coin: c, address: check.address, balance: Number(check.balance), unit: 'ETH (native)',
        chain, chainId: check.chainId, block: check.block, txHash, confirmed: true, confirmations,
        matched: { to: true, valueWei: valueWei.toString(), confirmations }, blockHeight: mined,
        explorerUrl: `${explorerBase}/tx/${txHash}`, source: check.source, checkedAt: at, evidence: 'live',
      };
    }
    // USDC/USDT: require a Transfer log to the stated address from the real token contract.
    const token = TOKEN_CONTRACTS[chain]?.[c];
    if (!token) return bad(`no known ${c} token contract on ${chain}`, { source: DEFAULT_RPC[chain], chain });
    const logs = Array.isArray(receipt.logs) ? receipt.logs : [];
    let tokenDelta = 0n;
    for (const log of logs) {
      if (String(log?.address || '').toLowerCase() !== token) continue;
      const topics = Array.isArray(log?.topics) ? log.topics : [];
      if (String(topics[0] || '').toLowerCase() !== TRANSFER_TOPIC || topics.length < 3) continue;
      const recipient = `0x${String(topics[2] || '').slice(-40)}`.toLowerCase();
      if (recipient !== addr) continue;
      try { tokenDelta += BigInt(log.data || '0x0'); } catch { /* ignore malformed log */ }
    }
    if (!(tokenDelta > 0n)) return bad(`${c} transfer log does not credit the stated address`, { source: DEFAULT_RPC[chain], chain });
    if (expectedAmount !== null && expectedAmount !== undefined) {
      const want = unitsFromDecimal(expectedAmount, 6);
      if (want === null || tokenDelta < want) return bad(`${c} token delta is below the expected amount`, { source: DEFAULT_RPC[chain], chain });
    }
    let tokenBalance = null;
    try {
      const data = '0x70a08231' + addr.slice(2).padStart(64, '0');
      const balHex = await rpc('eth_call', [{ to: token, data }, 'latest']);
      if (typeof balHex === 'string' && balHex.startsWith('0x')) tokenBalance = BigInt(balHex).toString();
    } catch { /* delta is still proven by the matching Transfer log */ }
    return {
      ok: true, verified: true, coin: c, address: check.address, balance: tokenBalance === null ? null : Number(tokenBalance) / 1e6, unit: c,
      tokenBalanceRaw: tokenBalance, tokenDeltaRaw: tokenDelta.toString(),
      chain, chainId: check.chainId, block: check.block, txHash, confirmed: true, confirmations,
      matched: { to: true, tokenDeltaRaw: tokenDelta.toString(), confirmations },
      explorerUrl: `${explorerBase}/tx/${txHash}`, source: check.source, checkedAt: at, evidence: 'live',
    };
  } catch (err) {
    return bad(`landing verify failed: ${err.message}`);
  }
}

/* ---------------- resumable run state ---------------- */

/** Stable per-task id so two CC tasks never overwrite one checkpoint file. */
export function ccTaskId(args = {}) {
  if (args.taskId && /^[a-zA-Z0-9_-]{1,64}$/.test(String(args.taskId))) return String(args.taskId);
  const key = [args.coin || 'BTC', (Number.isFinite(Number(args.payCad)) && Number(args.payCad) > 0 ? Number(args.payCad) : 'no-amount'), String(args.address || '').toLowerCase(), String(args.network || '').toLowerCase()].join('|');
  return createHash('sha1').update(key).digest('hex').slice(0, 12);
}
function checkpointPath(dir, taskId = null) {
  return path.join(dir, taskId ? `checkpoint-${taskId}.json` : 'checkpoint.json');
}
export async function saveCheckpoint(state, { dir = ccStateDir(), taskId = null } = {}) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = checkpointPath(dir, taskId);
  const tmp = `${file}.tmp-${process.pid}`;
  // Card/seed/private material never enters a checkpoint, even if a caller
  // passes it, including secret-shaped text inside otherwise ordinary fields.
  const clean = redactDeep(state);
  await fs.writeFile(tmp, JSON.stringify(clean, null, 2), { mode: 0o600 });
  await fs.rename(tmp, file);
  return file;
}
export async function loadCheckpoint({ dir = ccStateDir(), taskId = null } = {}) {
  try { return JSON.parse(await fs.readFile(checkpointPath(dir, taskId), 'utf8')); }
  catch { return null; }
}
/** Record one step's one-time submit claim in the checkpoint. Returns false
 *  when that step was already claimed, so a resumed run cannot submit it twice. */
export function claimStepSubmit(state, stepId) {
  if (!state || typeof state !== 'object' || !stepId) return false;
  const submitted = Array.isArray(state.submittedSteps) ? state.submittedSteps : [];
  if (submitted.includes(String(stepId))) return false;
  state.submittedSteps = [...submitted, String(stepId)];
  return true;
}
export async function appendReceipt(record, { dir = ccStateDir() } = {}) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'receipts.jsonl');
  // Clean a receipt through receiptRecord so no card/seed field or
  // secret-shaped text can ever land in the local receipt log.
  const clean = receiptRecord({
    provider: record?.provider, coin: record?.coin, payCad: record?.payCad,
    receiveCoin: record?.receiveCoin, txHash: record?.txHash, explorerUrl: record?.explorerUrl,
    source: record?.source, quotedAt: record?.quotedAt, feeCad: record?.feeCad,
    priceCad: record?.priceCad, address: record?.address, at: record?.at,
  });
  if (record?.landing) {
    clean.landing = {
      balance: record.landing.balance, confirmed: record.landing.confirmed,
      source: redactAllSecrets(record.landing.source), checkedAt: record.landing.checkedAt,
    };
  }
  await fs.appendFile(file, JSON.stringify(redactDeep(clean)) + '\n', { mode: 0o600 });
  return file;
}
export async function listReceipts({ dir = ccStateDir(), limit = 20 } = {}) {
  try {
    const raw = await fs.readFile(path.join(dir, 'receipts.jsonl'), 'utf8');
    return raw.split('\n').filter(Boolean).slice(-Math.max(1, Number(limit) || 20)).map((line) => JSON.parse(line));
  } catch { return []; }
}

/**
 * The script run. Dry-run by default: quotes live, picks the route,
 * prepares the order, checkpoints, and stops before checkout with
 * the exact plan. live:true only advances the state machine to the
 * owner-tap step (checkout driving happens in the browser session
 * with J present; this process never bypasses 3DS/KYC/CAPTCHA).
 * verifyTx completes a run: landing proof + receipt log.
 */
/** Owner action token for a live CC run: LIVE:<coin>:<payCad>:<address>:<network>. */
export function ccOwnerLiveToken({ coin = 'BTC', payCad = 100, address = '', network = '' } = {}) {
  const c = String(coin || 'BTC').toUpperCase();
  const amt = String(Number(payCad || 0));
  const addr = String(address || '');
  const net = String(network || '').toLowerCase();
  if (!(Number(amt) > 0) || !addr) return null;
  return `LIVE:${c}:${amt}:${addr.toLowerCase()}:${net}`;
}

export function verifyCcOwnerLiveToken(token, { coin = 'BTC', payCad = 100, address = '', network = '' } = {}) {
  if (typeof token !== 'string') return false;
  const raw = String(token).trim().replace(/^OWNER:/i, '');
  const parts = raw.split(':');
  if (parts.length < 5 || parts[0].toUpperCase() !== 'LIVE') return false;
  return parts[1].toUpperCase() === String(coin || 'BTC').toUpperCase() &&
    Number(parts[2]) === Number(payCad) &&
    parts[3].toLowerCase() === String(address || '').toLowerCase() &&
    parts[4].toLowerCase() === String(network || '').toLowerCase();
}

export async function runCcScript(args = {}, ctx = {}) {
  const fetchImpl = ctx.fetchImpl || globalThis.fetch;
  const coin = String(args.coin || 'BTC').toUpperCase();
  const payCad = Number(args.payCad);
  if (!(payCad > 0)) return { ok: false, error: 'amount required in CAD; no default amount guessed (state e.g. 200 CAD)' };
  const started = Date.now();
  const taskId = ccTaskId({ ...args, coin, payCad });
  const dir = ctx.stateDir || ccStateDir();
  // Per-task checkpoint: two different tasks keep separate files, and a
  // resumed task keeps its already-done steps and recorded quote.
  let prior = args.resume === false ? null : await loadCheckpoint({ dir, taskId });
  if (prior && (prior.invalidated === true || prior.plan?.coin !== coin || Number(prior.plan?.payCad) !== payCad)) prior = null;
  let plan;
  if (prior?.plan) {
    plan = prior.plan;
    plan.elapsedMs = 0;
  } else {
    // The model cannot supply a price shortcut for a live run: always read
    // the real price feed (injected fetch is allowed only by callers/tests).
    const live = await fetchPrices([coin], { fetchImpl });
    if (!live.ok) return { ok: false, error: `live price failed: ${live.error}` };
    const priceCad = live.prices[coin]?.cad;
    const rows = rankProviders({ coin, payCad, priceCad });
    plan = buildCcPlan({
      coin, payCad, address: args.address, network: args.network,
      priceCad, priceSource: live.source, fetchedAt: live.fetchedAt, rows,
      swapTo: args.swapTo, preferDirectWithinPct: args.preferDirectWithinPct,
    });
  }
  // "run it live" prompt words or args.live cannot advance the state machine.
  // Only the owner action token (env/CLI context) can unlock waiting-owner.
  const ownerLiveConfirmation = ctx.ownerConfirmation ?? ctx.ownerLiveConfirmation ?? process.env.TERMUX_CODE_CC_LIVE_CONFIRM ?? null;
  const ownerLiveOk = verifyCcOwnerLiveToken(ownerLiveConfirmation, {
    coin, payCad, address: args.address || '', network: args.network || '',
  });
  // Owner confirmation is bound to coin/amount/address/network, so a prior
  // live state without a matching token is never inherited on resume.
  plan.dryRun = !ownerLiveOk;
  plan.elapsedMs += Date.now() - started;
  const checkpointState = {
    ...(prior || {}),
    taskId,
    plan,
    submittedSteps: Array.isArray(prior?.submittedSteps) ? [...prior.submittedSteps] : [],
    submittedTxs: Array.isArray(prior?.submittedTxs) ? [...prior.submittedTxs] : [],
    lastStep: prior?.lastStep || null,
    savedAt: new Date().toISOString(),
  };
  let checkpoint = null;
  const save = async (step) => {
    if (args.checkpoint === false) return;
    if (step) {
      checkpointState.lastStep = step;
      checkpointState.savedAt = new Date().toISOString();
    }
    checkpoint = await saveCheckpoint(checkpointState, { dir, taskId });
  };
  // Resume continues at the first step that is not already done. A live
  // step already waiting for the owner stays there and is not re-submitted.
  for (const s of plan.steps) {
    if (['quote', 'pick-route'].includes(s.step)) { s.state = 'done'; continue; }
    if (!plan.dryRun && s.step === 'prepare-order') s.state = 'ready';
    if (!plan.dryRun && s.step === 'checkout') s.state = 'ready';
    if (!plan.dryRun && s.step === 'owner-tap') {
      if (s.state === 'waiting-owner') continue;
      s.state = 'waiting-owner';
    }
    await save(s.step);
  }
  if (!checkpoint) await save(null);
  let landing = null;
  let receipt = null;
  let duplicate = false;
  if (args.verifyTx || args.verifyAddress) {
    const txKey = args.verifyTx ? `tx:${coin}:${String(args.verifyTx).toLowerCase()}` : `address:${coin}:${String(args.verifyAddress || '').toLowerCase()}`;
    if (args.verifyTx && checkpointState.submittedTxs.includes(txKey.toLowerCase())) {
      duplicate = true; // a resumed run never appends the same landing receipt twice
    } else {
      landing = await verifyLanding({
        coin, address: args.address, txHash: args.verifyTx || null,
        network: args.network, expectedAmount: args.expectedAmount ?? null, fetchImpl,
      });
      if (landing.ok && landing.verified === true && landing.evidence === 'live' && plan.route) {
        receipt = receiptRecord({
          provider: plan.route.provider, coin, payCad,
          receiveCoin: plan.route.receiveCoin, txHash: args.verifyTx || null,
          explorerUrl: landing.explorerUrl, evidence: landing.evidence, verified: true,
        });
        receipt.landing = { balance: landing.balance, confirmed: landing.confirmed, confirmations: landing.confirmations, source: landing.source, checkedAt: landing.checkedAt };
        // One receipt per verified tx across resumed runs: the claim is
        // recorded in the same isolated checkpoint that stores the tx key.
        if (claimStepSubmit(checkpointState, 'receipt')) {
          if (args.checkpoint !== false) await appendReceipt(receipt, { dir });
          checkpointState.submittedTxs.push(txKey.toLowerCase());
          checkpointState.submittedSteps = [...new Set([...checkpointState.submittedSteps, 'verify-landing', 'receipt'])];
          const verifyStep = plan.steps.find((s) => s.step === 'verify-landing');
          const receiptStep = plan.steps.find((s) => s.step === 'receipt');
          if (verifyStep) verifyStep.state = 'done';
          if (receiptStep) receiptStep.state = 'done';
          await save('receipt');
        }
      }
    }
  }
  return { ok: true, plan, landing, receipt, checkpoint, duplicate, taskId, text: formatCcPlan(plan) };
}

/** Unsigned swap/transfer preview after onramp (EVM), testnet default. */
export function swapLegPreview(args = {}, ctx = {}) {
  const ownerConfirmation = ctx.ownerConfirmation ?? args.ownerConfirmation ?? process.env.TERMUX_CODE_MAINNET_CONFIRM ?? null;
  return buildTxPreview({
    chain: args.chain || 'sepolia', to: args.to, from: args.from,
    valueEth: args.valueEth || '0', gasLimit: args.gasLimit,
    maxFeePerGasGwei: args.maxFeePerGasGwei, data: args.data,
    ...(ownerConfirmation ? { ownerConfirmation } : {}),
  });
}

/**
 * Deterministic intent parse: a plain CC-to-crypto ask ("buy 100 CAD
 * of bitcoin with my card", "cc to crypto cheapest route") needs no
 * model at all — the script quotes live locally in ~1s instead of
 * queueing behind Horde for minutes. Build/code asks return null and
 * keep the full task path.
 */
export function parseCcIntent(prompt) {
  const text = String(prompt ?? '');
  if (/\b(build|write|code|implement|create|edit|fix|refactor)\b[^.]{0,60}\b(script|exchange|engine|module|code|app)\b/i.test(text)) return null;
  const coinMatch = /\b(bitcoin|btc|ethereum|eth|solana|sol|usdc|usdt)\b/i.exec(text);
  if (!coinMatch) return null;
  const cardish = /\b(card|cc|credit|debit|on[-\s]?ramp|buy|purchase|cheapest)\b/i.test(text);
  if (!cardish) return null;
  const coin = { bitcoin: 'BTC', btc: 'BTC', ethereum: 'ETH', eth: 'ETH', solana: 'SOL', sol: 'SOL', usdc: 'USDC', usdt: 'USDT' }[coinMatch[1].toLowerCase()];
  const usdMatch = /\$?\s*(\d+(?:\.\d+)?)\s*(?:usd|us dollars?)\b/i.exec(text);
  const amountMatch = /\$?\s*(\d+(?:\.\d+)?)\s*(?:cad|dollars?|\$)/i.exec(text) || /\$\s*(\d+(?:\.\d+)?)/.exec(text);
  // No silent $100 default, USD never silently CAD: amount missing or
  // USD means caller must ask/convert, never quote guessed money.
  const payCad = usdMatch ? null : (amountMatch ? Number(amountMatch[1]) : null);
  const addressMatch = /\b(bc1[ac-hj-np-z02-9]{11,71}|0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\b/.exec(text);
  const networkMatch = /\b(bitcoin|ethereum|base|arbitrum|optimism|polygon|solana)\s+network\b/i.exec(text);
  return {
    coin, payCad,
    amount: usdMatch ? Number(usdMatch[1]) : payCad,
    currency: usdMatch ? 'USD' : (payCad ? 'CAD' : null),
    needsAmount: !payCad,
    address: addressMatch ? addressMatch[1] : null,
    network: networkMatch ? networkMatch[1].toLowerCase() : null,
    // Prompt wording is never owner confirmation; live still needs the token.
    live: false,
  };
}
