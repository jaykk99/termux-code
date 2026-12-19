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
// asks, full show; never written to checkpoint/receipt/log/git.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  fetchPrices, rankProviders, validateCoinAddress, checkOfficialDomain,
  receiptRecord, PROVIDERS,
} from './cc-crypto.mjs';
import { checkAddress, buildTxPreview, DEFAULT_RPC, EXPLORERS } from './money.mjs';

export const CC_STEPS = [
  'quote', 'pick-route', 'prepare-order', 'checkout', 'owner-tap',
  'verify-landing', 'swap-leg', 'receipt',
];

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
  ];
  for (const r of plan.ranking || []) {
    lines.push(r.ok
      ? `  ${r.provider}: receive ${r.receiveCoin} ${plan.coin}, total cost ${r.totalCostPct}%, ${r.delivery}`
      : `  ${r.provider}: ${r.note}`);
  }
  if (plan.route) {
    lines.push(`Picked: ${plan.route.provider} (${plan.route.domain}) receive ${plan.route.receiveCoin} ${plan.coin} — ${plan.route.pickedWhy}`);
    lines.push(`Checkout: ${plan.checkout.url} domain verified: ${plan.checkout.domainVerified}`);
    lines.push(`Script drives: ${plan.checkout.automatable.join('; ')}`);
    lines.push(`Your tap: ${plan.checkout.ownerTap.join('; ')}`);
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
export async function verifyLanding({ coin, address, txHash = null, network = null, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const c = String(coin || '').toUpperCase();
  const at = now().toISOString();
  try {
    if (c === 'BTC') {
      let tx = null;
      if (txHash) {
        const res = await fetchImpl(`https://mempool.space/api/tx/${txHash}`);
        if (!res.ok) return { ok: false, error: `mempool.space tx lookup ${res.status}`, source: 'mempool.space', checkedAt: at };
        tx = await res.json();
      }
      const res = await fetchImpl(`https://mempool.space/api/address/${address}`);
      if (!res.ok) return { ok: false, error: `mempool.space address lookup ${res.status}`, source: 'mempool.space', checkedAt: at };
      const body = await res.json();
      const funded = body?.chain_stats?.funded_txo_sum ?? 0;
      const spent = body?.chain_stats?.spent_txo_sum ?? 0;
      return {
        ok: true, coin: c, address, balance: (funded - spent) / 1e8, unit: 'BTC',
        txHash, confirmed: tx ? Boolean(tx.status?.confirmed) : null,
        blockHeight: tx?.status?.block_height ?? null,
        explorerUrl: txHash ? `https://mempool.space/tx/${txHash}` : `https://mempool.space/address/${address}`,
        source: 'mempool.space', checkedAt: at,
        evidence: txHash ? 'live' : 'balance-only',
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
      let tx = null;
      if (txHash) tx = await call('getTransaction', [txHash, { maxSupportedTransactionVersion: 0 }]);
      return {
        ok: true, coin: c, address, balance: (bal?.value ?? 0) / 1e9, unit: 'SOL',
        txHash, confirmed: tx ? !tx.meta?.err : null, slot: tx?.slot ?? bal?.context?.slot ?? null,
        explorerUrl: txHash ? `https://solscan.io/tx/${txHash}` : `https://solscan.io/account/${address}`,
        source: rpc, checkedAt: at, evidence: txHash ? 'live' : 'balance-only',
      };
    }
    // EVM family (ETH/USDC/USDT on an EVM network)
    const chain = EVM_NETWORKS[String(network || 'ethereum').toLowerCase()] || 'ethereum';
    const check = await checkAddress({ address, chain, fetchImpl, now });
    if (!check.ok) return { ok: false, error: check.error, source: DEFAULT_RPC[chain], checkedAt: at };
    let receipt = null;
    if (txHash) {
      const res = await fetchImpl(DEFAULT_RPC[chain], {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [txHash] }),
      });
      const body = await res.json();
      receipt = body?.result || null;
    }
    const explorerBase = EXPLORERS[check.chainId];
    return {
      ok: true, coin: c, address: check.address, balance: Number(check.balance), unit: 'ETH (native)',
      chain, chainId: check.chainId, block: check.block, txHash,
      confirmed: receipt ? receipt.status === '0x1' : null,
      explorerUrl: txHash && explorerBase ? `${explorerBase}/tx/${txHash}` : check.explorerUrl,
      source: check.source, checkedAt: at, evidence: txHash ? 'live' : 'balance-only',
    };
  } catch (err) {
    return { ok: false, error: `landing verify failed: ${err.message}`, checkedAt: at };
  }
}

/* ---------------- resumable run state ---------------- */

export async function saveCheckpoint(state, { dir = ccStateDir() } = {}) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'checkpoint.json');
  const tmp = `${file}.tmp-${process.pid}`;
  // Card material never enters a checkpoint, even if a caller passes it.
  const clean = JSON.parse(JSON.stringify(state, (k, v) => (/card|cvv|seed|private/i.test(k) ? undefined : v)));
  await fs.writeFile(tmp, JSON.stringify(clean, null, 2), { mode: 0o600 });
  await fs.rename(tmp, file);
  return file;
}
export async function loadCheckpoint({ dir = ccStateDir() } = {}) {
  try { return JSON.parse(await fs.readFile(path.join(dir, 'checkpoint.json'), 'utf8')); }
  catch { return null; }
}
export async function appendReceipt(record, { dir = ccStateDir() } = {}) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'receipts.jsonl');
  await fs.appendFile(file, JSON.stringify(record) + '\n', { mode: 0o600 });
  return file;
}

/**
 * The script run. Dry-run by default: quotes live, picks the route,
 * prepares the order, checkpoints, and stops before checkout with
 * the exact plan. live:true only advances the state machine to the
 * owner-tap step (checkout driving happens in the browser session
 * with J present; this process never bypasses 3DS/KYC/CAPTCHA).
 * verifyTx completes a run: landing proof + receipt log.
 */
export async function runCcScript(args = {}, ctx = {}) {
  const fetchImpl = ctx.fetchImpl || globalThis.fetch;
  const coin = String(args.coin || 'BTC').toUpperCase();
  const payCad = Number(args.payCad || 100);
  const started = Date.now();
  const live = args.priceCad
    ? { ok: true, prices: { [coin]: { cad: Number(args.priceCad) } }, source: 'given', fetchedAt: new Date().toISOString() }
    : await fetchPrices([coin], { fetchImpl });
  if (!live.ok) return { ok: false, error: `live price failed: ${live.error}` };
  const priceCad = live.prices[coin]?.cad;
  const rows = rankProviders({ coin, payCad, priceCad });
  const plan = buildCcPlan({
    coin, payCad, address: args.address, network: args.network,
    priceCad, priceSource: live.source, fetchedAt: live.fetchedAt, rows,
    swapTo: args.swapTo, preferDirectWithinPct: args.preferDirectWithinPct,
  });
  plan.dryRun = args.live !== true;
  plan.elapsedMs = Date.now() - started;
  if (!plan.dryRun) {
    for (const s of plan.steps) {
      if (['prepare-order', 'checkout'].includes(s.step)) s.state = 'ready';
      if (s.step === 'owner-tap') s.state = 'waiting-owner';
    }
  }
  let checkpoint = null;
  if (args.checkpoint !== false) {
    checkpoint = await saveCheckpoint({ plan, savedAt: new Date().toISOString() }, { dir: ctx.stateDir });
  }
  let landing = null;
  let receipt = null;
  if (args.verifyTx || args.verifyAddress) {
    landing = await verifyLanding({
      coin, address: args.address, txHash: args.verifyTx || null,
      network: args.network, fetchImpl,
    });
    if (landing.ok && plan.route) {
      receipt = receiptRecord({
        provider: plan.route.provider, coin, payCad,
        receiveCoin: plan.route.receiveCoin, txHash: args.verifyTx || null,
        explorerUrl: landing.explorerUrl,
      });
      receipt.landing = { balance: landing.balance, confirmed: landing.confirmed, source: landing.source, checkedAt: landing.checkedAt };
      if (args.checkpoint !== false) await appendReceipt(receipt, { dir: ctx.stateDir });
    }
  }
  return { ok: true, plan, landing, receipt, checkpoint, text: formatCcPlan(plan) };
}

/** Unsigned swap/transfer preview after onramp (EVM), testnet default. */
export function swapLegPreview(args = {}) {
  return buildTxPreview({
    chain: args.chain || 'sepolia', to: args.to, from: args.from,
    valueEth: args.valueEth || '0', gasLimit: args.gasLimit,
    maxFeePerGasGwei: args.maxFeePerGasGwei, data: args.data,
    mainnetConfirm: args.mainnetConfirm,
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
  const amountMatch = /\$?\s*(\d+(?:\.\d+)?)\s*(?:cad|dollars?|\$)/i.exec(text) || /\$\s*(\d+(?:\.\d+)?)/.exec(text);
  const payCad = amountMatch ? Number(amountMatch[1]) : 100;
  const addressMatch = /\b(bc1[ac-hj-np-z02-9]{11,71}|0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\b/.exec(text);
  const networkMatch = /\b(bitcoin|ethereum|base|arbitrum|optimism|polygon|solana)\s+network\b/i.exec(text);
  return {
    coin, payCad,
    address: addressMatch ? addressMatch[1] : null,
    network: networkMatch ? networkMatch[1].toLowerCase() : null,
    live: /\b(live|actually buy|run it for real|execute)\b/i.test(text),
  };
}
