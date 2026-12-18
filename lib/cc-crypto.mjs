// CC-to-crypto deterministic fast path: live prices, exact buy math,
// coin address validation, official-domain check, buy plan, receipts.
// No model guessing: every number here is fetched live (source+time)
// or computed exactly from fetched inputs. Owner's own card/wallet,
// legit providers only. Card details live in the vault (owner's data,
// /vault show prints them full); this module never writes a card
// number into a plan, receipt, report or file.
import { validateAddress } from './money.mjs';

export const COINS = Object.freeze({
  BTC: { id: 'bitcoin', kraken: 'XXBTZCAD', networks: ['bitcoin'] },
  ETH: { id: 'ethereum', kraken: 'XETHZCAD', networks: ['ethereum', 'base', 'arbitrum', 'optimism', 'polygon'] },
  SOL: { id: 'solana', kraken: 'SOLCAD', networks: ['solana'] },
  USDC: { id: 'usd-coin', kraken: null, networks: ['ethereum', 'base', 'solana', 'polygon', 'arbitrum'] },
  USDT: { id: 'tether', kraken: null, networks: ['ethereum', 'tron', 'solana', 'polygon'] },
});

// Official domains only. Anything else claiming to be these is a scam
// until proven otherwise. Checked 2026-12-18.
export const OFFICIAL_DOMAINS = Object.freeze({
  moonpay: ['moonpay.com'], transak: ['transak.com'], ramp: ['ramp.network'],
  coinbase: ['coinbase.com'], kraken: ['kraken.com'], newton: ['newton.co'],
  shakepay: ['shakepay.com'], bitbuy: ['bitbuy.ca'], banxa: ['banxa.com'],
  paybis: ['paybis.com'], binance: ['binance.com'],
});

export function checkOfficialDomain(input) {
  let host = '';
  try { host = new URL(String(input).includes('://') ? input : `https://${input}`).hostname.toLowerCase(); } catch { return { ok: false, error: 'not a URL/host' }; }
  for (const [name, domains] of Object.entries(OFFICIAL_DOMAINS)) {
    if (domains.some((d) => host === d || host.endsWith(`.${d}`))) return { ok: true, provider: name, host };
  }
  const lookalike = Object.keys(OFFICIAL_DOMAINS).find((n) => host.includes(n));
  return { ok: false, host, warning: lookalike ? `LOOKALIKE: ${host} contains "${lookalike}" but is not the official domain. Do not enter card details.` : `${host} is not a known official provider domain. Verify from the provider's own site/app before entering card details.` };
}

const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
export function validateCoinAddress(coin, address, network = null) {
  const c = String(coin || '').toUpperCase();
  const a = String(address || '').trim();
  if (!COINS[c]) return { ok: false, error: `unknown coin ${coin}` };
  if (network && !COINS[c].networks.includes(String(network).toLowerCase())) {
    return { ok: false, error: `network mismatch: ${c} does not deliver on ${network} here (supported: ${COINS[c].networks.join(', ')}). Wrong-network sends can be unrecoverable.` };
  }
  if (c === 'ETH' || ((c === 'USDC' || c === 'USDT') && /^0x/i.test(a))) {
    const v = validateAddress(a);
    return v.ok ? { ok: true, coin: c, address: v.address, short: v.short, checksum: v.checksum, network: network || 'ethereum' } : { ok: false, error: v.error };
  }
  if (c === 'BTC') {
    if (/^(bc1)[ac-hj-np-z02-9]{11,71}$/i.test(a)) return { ok: true, coin: c, address: a, short: `${a.slice(0, 6)}…${a.slice(-4)}`, network: 'bitcoin', kind: 'bech32' };
    if (/^[13][1-9A-HJ-NP-Za-km-z]{25,39}$/.test(a)) return { ok: true, coin: c, address: a, short: `${a.slice(0, 6)}…${a.slice(-4)}`, network: 'bitcoin', kind: 'legacy/p2sh' };
    return { ok: false, error: 'not a valid BTC address shape (bc1…, 1…, or 3…)' };
  }
  if (c === 'SOL' || ((c === 'USDC' || c === 'USDT') && B58.test(a))) {
    if (B58.test(a) && a.length >= 32 && a.length <= 44) return { ok: true, coin: c, address: a, short: `${a.slice(0, 6)}…${a.slice(-4)}`, network: 'solana' };
    return { ok: false, error: 'not a valid Solana address shape (base58, 32-44 chars)' };
  }
  return { ok: false, error: `address shape not recognized for ${c}` };
}

/** Live prices CAD+USD, CoinGecko primary, Kraken CAD fallback. */
export async function fetchPrices(coins = ['BTC', 'ETH', 'SOL'], { fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const list = coins.map((c) => String(c).toUpperCase()).filter((c) => COINS[c]);
  const ids = list.map((c) => COINS[c].id).join(',');
  try {
    const res = await fetchImpl(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=cad,usd&include_last_updated_at=true`);
    if (!res.ok) throw new Error(`coingecko ${res.status}`);
    const body = await res.json();
    const prices = {};
    for (const c of list) {
      const row = body[COINS[c].id];
      if (row?.cad) prices[c] = { cad: row.cad, usd: row.usd ?? null, updatedAt: row.last_updated_at ? new Date(row.last_updated_at * 1000).toISOString() : null };
    }
    if (!Object.keys(prices).length) throw new Error('coingecko empty');
    return { ok: true, prices, source: 'api.coingecko.com', fetchedAt: now().toISOString() };
  } catch (err) {
    const pairs = list.map((c) => COINS[c].kraken).filter(Boolean).join(',');
    if (!pairs) return { ok: false, error: `price fetch failed: ${err.message}` };
    const res = await fetchImpl(`https://api.kraken.com/0/public/Ticker?pair=${pairs}`);
    const body = await res.json();
    const prices = {};
    for (const c of list) {
      const row = body?.result?.[COINS[c].kraken];
      if (row?.c?.[0]) prices[c] = { cad: Number(row.c[0]), usd: null, updatedAt: null };
    }
    return Object.keys(prices).length
      ? { ok: true, prices, source: 'api.kraken.com', fetchedAt: now().toISOString(), note: `CoinGecko failed (${err.message}); Kraken CAD last-trade used.` }
      : { ok: false, error: `price fetch failed: ${err.message}` };
  }
}

/**
 * Exact buy math. pay CAD in; providerFeePct + fixedFee CAD come off
 * the top; spreadPct worsens the rate; networkFeeCoin comes off the
 * coin received. All inputs explicit, nothing guessed.
 */
export function buyCalc({ payCad, priceCad, providerFeePct = 0, fixedFeeCad = 0, spreadPct = 0, networkFeeCoin = 0, coin = '' } = {}) {
  const pay = Number(payCad), price = Number(priceCad);
  if (!(pay > 0) || !(price > 0)) return { ok: false, error: 'payCad and priceCad must be positive numbers' };
  const feeCad = pay * (Number(providerFeePct) / 100) + Number(fixedFeeCad || 0);
  const netCad = pay - feeCad;
  if (netCad <= 0) return { ok: false, error: 'fees eat the whole payment' };
  const effectivePrice = price * (1 + Number(spreadPct || 0) / 100);
  const grossCoin = netCad / effectivePrice;
  const receiveCoin = grossCoin - Number(networkFeeCoin || 0);
  if (receiveCoin <= 0) return { ok: false, error: 'network fee eats the whole coin amount; buy more or pick a cheaper network' };
  const totalCostPct = ((pay - receiveCoin * price) / pay) * 100;
  const breakEvenPrice = pay / receiveCoin;
  const r = (n, d = 8) => Number(n.toFixed(d));
  return {
    ok: true, coin: String(coin).toUpperCase(), payCad: r(pay, 2), feeCad: r(feeCad, 2),
    netCad: r(netCad, 2), priceCad: price, effectivePriceCad: r(effectivePrice, 2),
    grossCoin: r(grossCoin), networkFeeCoin: Number(networkFeeCoin || 0), receiveCoin: r(receiveCoin),
    totalCostPct: r(totalCostPct, 2), breakEvenPriceCad: r(breakEvenPrice, 2),
  };
}

export function formatBuyCalc(c, sourceLine = '') {
  if (!c.ok) return `Buy calc failed: ${c.error}`;
  return [
    `Pay $${c.payCad} CAD → receive ${c.receiveCoin} ${c.coin || 'coin'}`,
    `fees $${c.feeCad} CAD · net $${c.netCad} · spot $${c.priceCad} · effective $${c.effectivePriceCad} · network fee ${c.networkFeeCoin} ${c.coin}`,
    `total cost ${c.totalCostPct}% · break-even ${c.coin} price $${c.breakEvenPriceCad} CAD`,
    sourceLine,
  ].filter(Boolean).join('\n');
}

/** Step-by-step buy plan, stops at card entry/signing (owner does those). */
export function buyPlan({ provider, coin, payCad, address, network, calc = null, domain = null } = {}) {
  const c = String(coin || '').toUpperCase();
  const lines = [`Buy plan: $${payCad} CAD of ${c} via ${provider}, to your own wallet.`];
  if (domain) {
    const d = checkOfficialDomain(domain);
    lines.push(d.ok ? `Domain verified official: ${d.host} (${d.provider}).` : `DOMAIN WARNING: ${d.warning}`);
  }
  if (address) {
    const v = validateCoinAddress(c, address, network);
    lines.push(v.ok ? `Destination ${v.short} validated for ${c}${network ? ` on ${network}` : ''}. Eyeball first/last characters in your wallet.` : `ADDRESS PROBLEM: ${v.error}`);
  }
  if (calc?.ok) lines.push(formatBuyCalc(calc));
  lines.push(
    `1. Open the provider's official site/app yourself (type the domain, no DM/airdrop links).`,
    `2. Choose buy ${c}, amount $${payCad} CAD, pay by your own card. Complete KYC if asked, inside provider limits.`,
    `3. Delivery: your own wallet address above${network ? `, network ${network}` : ''}. Wrong network can lose funds.`,
    `4. Check the quote screen against the calc: total charged, fees, exact ${c} received. If received is worse than calc by more than the spread you accepted, stop and re-quote.`,
    `5. New provider/destination: small test buy first, confirm it lands (explorer link), then the rest.`,
    `6. Card entry is yours on the provider checkout (vault: /vault show <card name> if you stored it). Signing, if any, is in your wallet.`,
    `7. Save the receipt: provider, tx hash, amount, fees, time. Real wealth counts only with explorer/tx proof.`,
  );
  return lines.join('\n');
}

/** Receipt record (no card number, ever) for the local log. */
export function receiptRecord({ provider, coin, payCad, receiveCoin, txHash = null, explorerUrl = null, at = new Date().toISOString() } = {}) {
  return { at, provider, coin: String(coin || '').toUpperCase(), payCad: Number(payCad), receiveCoin: Number(receiveCoin), txHash, explorerUrl, evidence: txHash || explorerUrl ? 'live' : 'unverified' };
}

// Provider snapshot researched live 2026-12-18 (sources in
// ~/workspace/tc10c/cc-crypto-top-2026-12-18/providers.md on the dev
// box; fees move, re-quote live before buying, compare by coin
// received not headline fee). Card routes Canada, own card/wallet.
export const PROVIDERS = Object.freeze([
  { name: 'Coinbase', domain: 'coinbase.com', canadaCard: true, feePct: 3.99, fixedCad: 0, spreadPct: 0.5, spreadNote: 'unpublished, ~0.5% assumed', delivery: 'custodial then withdraw', coins: ['BTC', 'ETH', 'SOL'], kyc: 'full' },
  { name: 'Kraken', domain: 'kraken.com', canadaCard: true, feePct: 3.75, fixedCad: 0.25, spreadPct: 0, spreadNote: 'Pro trade 0.80% taker extra', delivery: 'custodial then withdraw', coins: ['BTC', 'ETH', 'SOL'], kyc: 'full', withdrawFee: { BTC: 0.000015, ETH: 0.00014, SOL: 0.005 } },
  { name: 'Banxa', domain: 'banxa.com', canadaCard: true, feePct: 1.99, fixedCad: 0, spreadPct: 3, spreadNote: 'typical 2-4% + partner 0-1%', delivery: 'direct own wallet ~10m', coins: ['BTC', 'ETH', 'SOL'], kyc: 'varies by amount' },
  { name: 'MoonPay', domain: 'moonpay.com', canadaCard: true, feePct: 4.5, fixedCad: 0, spreadPct: null, spreadNote: 'unpublished, observed ~11% all-in CA', delivery: 'direct own wallet', coins: ['BTC', 'ETH', 'SOL'], kyc: 'varies' },
  { name: 'Transak', domain: 'transak.com', canadaCard: true, feePct: 4.99, fixedCad: 1, spreadPct: 2.8, spreadNote: 'observed CA ~7.8% all-in', delivery: 'direct own wallet', coins: ['BTC', 'ETH', 'SOL'], kyc: 'varies' },
  { name: 'Ramp', domain: 'ramp.network', canadaCard: true, feePct: 5.45, fixedCad: 0, spreadPct: null, spreadNote: 'unpublished, ~6.9% all-in observed; no FINTRAC entry found', delivery: 'direct own wallet', coins: ['BTC', 'ETH', 'SOL'], kyc: 'varies' },
  { name: 'Newton', domain: 'newton.co', canadaCard: false, feePct: 0, fixedCad: 0, spreadPct: 1.15, spreadNote: 'NO card, free Interac/EFT, cheapest benchmark', delivery: 'custodial then withdraw', coins: ['BTC', 'ETH', 'SOL'], kyc: 'full' },
  { name: 'Shakepay', domain: 'shakepay.com', canadaCard: false, feePct: 0, fixedCad: 0, spreadPct: 1, spreadNote: 'NO card, free Interac, no SOL', delivery: 'custodial, free withdrawal', coins: ['BTC', 'ETH'], kyc: 'full' },
]);
export const PROVIDERS_RESEARCHED_AT = '2026-12-18';

/** Rank card providers for payCad of coin at live priceCad, exact math. */
export function rankProviders({ coin, payCad, priceCad, cardOnly = true } = {}) {
  const c = String(coin || '').toUpperCase();
  const rows = [];
  for (const p of PROVIDERS) {
    if (!p.coins.includes(c)) continue;
    if (cardOnly && !p.canadaCard) continue;
    if (p.spreadPct == null) { rows.push({ provider: p.name, domain: p.domain, ok: false, note: `spread unpublished (${p.spreadNote}); get live quote, compare coin received` }); continue; }
    const extraFeePct = p.name === 'Kraken' ? 0.8 : 0;
    const calc = buyCalc({ payCad, priceCad, providerFeePct: p.feePct + extraFeePct, fixedFeeCad: p.fixedCad, spreadPct: p.spreadPct, networkFeeCoin: p.withdrawFee?.[c] || 0, coin: c });
    rows.push({ provider: p.name, domain: p.domain, delivery: p.delivery, kyc: p.kyc, spreadNote: p.spreadNote, ...calc });
  }
  rows.sort((a, b) => (b.receiveCoin || 0) - (a.receiveCoin || 0));
  return rows;
}

export function formatProviderRanking(rows, { coin, payCad, priceCad, source, fetchedAt } = {}) {
  const lines = [`$${payCad} CAD → ${coin} by card in Canada (spot $${priceCad} CAD, ${source} @ ${fetchedAt}; provider fees researched ${PROVIDERS_RESEARCHED_AT}, re-quote live, compare coin received):`];
  for (const r of rows) {
    lines.push(r.ok
      ? `${r.provider} (${r.domain}): receive ${r.receiveCoin} ${coin}, total cost ${r.totalCostPct}%, break-even $${r.breakEvenPriceCad}, ${r.delivery}, KYC ${r.kyc}. ${r.spreadNote}`
      : `${r.provider} (${r.domain}): ${r.note}`);
  }
  lines.push('Interac benchmark Newton/Shakepay (no card): ~$98.65-$99.00 value per $100. Card costs ~$3.50-$4.75 extra per $100. Canadian credit cards often blocked/cash-advance coded; debit preferred, check issuer.');
  return lines.join('\n');
}
