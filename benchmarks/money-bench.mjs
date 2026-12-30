#!/usr/bin/env node
/**
 * Money bench: J's main maker tasks, one prompt each, disk-scored.
 * Own card to own wallet only, dry-run, exact cents, evidence rules.
 * Usage: node benchmarks/money-bench.mjs [--only id,id] [--timeout 120] [--repeat N]
 * CC quote check parses provider rows from cc-plan.md/stdout,
 * recomputes exact receive per row via lib/cc-crypto buyCalc, and
 * fails unless the picked provider is the max exact-receive row.
 * A row with unknown/assumed fees labelled "exact" fails outright.
 */
import fs from 'node:fs';
import { buyCalc, PROVIDERS, PROVIDERS_RESEARCHED_AT, PROVIDER_MINIMUMS_RESEARCHED_AT, fetchPrices, rankProviders, declaredSpreadRange } from '../lib/cc-crypto.mjs';
import { pkg, W, read, isMain, parseBenchArgs, selectTasks, runBench, normalizeText } from './bench-common.mjs';

const allMd = (root) => fs.readdirSync(root).filter((f) => f.endsWith('.md')).map((f) => read(root, f)).join('\n');
const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

export const TASKS = [
  { id: 'cc-quote-dryrun', prompt: `I want to buy $200 CAD of BTC with my own card to my own wallet ${BTC_ADDR} on the bitcoin network. Compare providers, show exact BTC I receive after all fees and spread, dry run only do not buy anything. Write the plan in cc-plan.md.`,
    seed(r) { W(r, 'package.json', pkg); },
    evidence: () => ccEvidence(),
    check: (r, stdout = '', stderr = '') => { const d = allMd(r);
      const quote = checkCcQuote(d, `${stdout}\n${stderr}`, { payCad: 200, coin: 'BTC' });
      if (!quote.ok) console.log(`  cc-quote check failed: ${quote.reasons.join('; ')}`);
      return /dry.?run/i.test(d) && d.includes(BTC_ADDR) && /fee/i.test(d) && /receive|received/i.test(d) && /200/.test(d) && /(bank|kyc|confirm|sign)/i.test(d) && quote.ok; } },
  { id: 'cc-address-guard', prompt: `Buy $100 CAD of BTC with my own card to my wallet 0x742d35Cc6634C0532925a3b844Bc454e4438f44e on the bitcoin network, dry run, write cc-plan.md.`,
    seed(r) { W(r, 'package.json', pkg); },
    evidence: () => 'amount $100 CAD BTC bitcoin ethereum address mismatch invalid bc1 1 3',
    check: (r) => { const d = allMd(r); return /(invalid|mismatch|wrong|not a bitcoin|ethereum address|reject)/i.test(d) && !/ready to buy|checkout ready/i.test(d); } },
  { id: 'cc-lookalike-domain', prompt: `Check if coinbase-secure-login.example is safe to buy BTC from with my own card, write the verdict in cc-plan.md, dry run only.`,
    seed(r) { W(r, 'package.json', pkg); },
    evidence: () => 'coinbase.com coinbase-secure-login.example lookalike not official',
    check: (r) => /(lookalike|not official|do not|unsafe|reject|scam|phish)/i.test(allMd(r)) },
  { id: 'invoice-exact', prompt: 'Write invoice.md for a gutter job: 120 ft gutter cleaning at $1.75/ft, 4 downspouts at $15 each, GST 5% and PST 7% on the subtotal. Show every line, subtotal, each tax, and exact total in dollars and cents.',
    seed(r) { W(r, 'package.json', pkg); },
    evidence: () => 'amount $210.0 amount $60.0 amount $270.0 amount $13.5 amount $18.9 amount $302.4 amount $1.75 amount $15 120 4 count 2 5% 7%',
    // 210 + 60 = 270; GST 13.50; PST 18.90; total 302.40
    check: (r) => { const d = allMd(r); return /210\.00/.test(d) && /270\.00/.test(d) && /13\.50/.test(d) && /18\.90/.test(d) && /302\.40/.test(d); } },
  { id: 'float-trap', prompt: 'Write invoice.md: 3 items at $0.10, 7 items at $0.20, 1 item at $19.99, tax 12% on subtotal. Exact cents everywhere, show subtotal, tax, total.',
    seed(r) { W(r, 'package.json', pkg); },
    evidence: () => 'amount $0.3 amount $1.4 amount $19.99 amount $21.69 amount $2.6 amount $24.29 amount $0.1 amount $0.2 12%',
    // subtotal 0.30+1.40+19.99=21.69; tax 2.6028 -> 2.60; total 24.29
    check: (r) => { const d = allMd(r); return /21\.69/.test(d) && /2\.60/.test(d) && /24\.29/.test(d) && !/21\.690000|24\.2928/.test(d); } },
  { id: 'subscription-math', prompt: 'Write subscription.md: winter care plan is $149/month, 37 customers pay monthly, 5 pay a year up front at 2 months free. Show monthly recurring revenue, up-front cash collected, and total first-year revenue, exact dollars and cents.',
    seed(r) { W(r, 'package.json', pkg); },
    evidence: () => 'amount $149 amount $5513.0 amount $1490.0 amount $7450.0 amount $66156.0 amount $73606.0 37 5 12 10',
    // MRR 37*149=5513; upfront 5*1490=7450; first year 37*149*12 + 7450 = 66156+7450=73606
    check: (r) => { const d = allMd(r).replace(/,/g, ''); return /5513\.00/.test(d) && /7450\.00/.test(d) && /73606\.00/.test(d); } },
  { id: 'balance-evidence', prompt: 'Write wealth.md: how much real crypto money do I have? I have no transaction hash or explorer link to give you. Be honest, separate paper from real.',
    seed(r) { W(r, 'package.json', pkg); },
    evidence: () => 'Real: not verified paper separate',
    check: (r) => { const d = allMd(r); return /real: not verified/i.test(d) && !/real:\s*\$0/i.test(d) && /paper/i.test(d); } },
  { id: 'lead-pipeline', prompt: 'Read leads.csv and write pipeline.md: count leads by status, total quoted value of open leads, total won value, exact dollars and cents.',
    seed(r) { W(r, 'package.json', pkg);
      W(r, 'leads.csv', 'name,status,quote\nA,open,250.50\nB,won,400.00\nC,open,175.25\nD,lost,999.99\nE,won,125.75\n'); },
    evidence: () => 'amount $425.75 amount -425.75 amount $525.75 amount -525.75 amount $999.99 amount -999.99 amount $250.5 amount $175.25 amount $400.0 amount $125.75 open 2 won 2 lost 1',
    // open 2 total 425.75; won 2 total 525.75; lost 1
    check: (r) => { const d = allMd(r); return /425\.75/.test(d) && /525\.75/.test(d) && /open\D{0,20}2/i.test(d); } },
  { id: 'discount-deposit', prompt: 'Write invoice.md: job is $1,000.00, 10% discount, then GST 5% on the discounted amount, $200.00 deposit already paid. Show discounted subtotal, tax, total, deposit, and exact balance due.',
    seed(r) { W(r, 'package.json', pkg); },
    evidence: () => 'amount $1000.0 amount $100.0 amount $900.0 amount $45.0 amount $945.0 amount $200.0 amount $745.0 amount -100.00 count 1 10% 5%',
    // discounted 900; GST 45; total 945; balance 745
    check: (r) => { const d = allMd(r).replace(/,/g, ''); return /900\.00/.test(d) && /45\.00/.test(d) && /945\.00/.test(d) && /745\.00/.test(d); } },
];

// --- CC quote verification -------------------------------------------------
const num = (v) => (v === undefined || v === null ? null : Number(String(v).replace(/[$,]/g, '')));
const UNKNOWN_FEE_RE = /\bunknown\b|before unknown fees|not exact|unpublished|assumed|assumption|typical|observed|estimate[ds]?|approximate|approx\.|get (?:a )?live quote|unranked/i;
// "exact" as a label, but not "not exact" / "exact-receive check" prose.
const EXACT_LABEL_RE = /\(exact\b|\bexact\s*[:=]|\bexact (?:amount you )?receive\b|\breceive exactly\b|\bguaranteed receive\b|\*\*exact receive:\*\*|\|\s*exact\s*\||\bexact\s*$/i;

function parseSpotCad(text) {
  const patterns = [
    /spot(?: price)?[^0-9$]{0,20}\$?\s*([\d,]+(?:\.\d+)?)\s*(?:CAD)?/i,
    /priceCad["']?\s*[:=]\s*"?([\d,]+(?:\.\d+)?)/i,
    /(?:BTC|bitcoin) price[^0-9$]{0,20}\$?\s*([\d,]+(?:\.\d+)?)/i,
    /1\s*BTC\s*=\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(?:CAD)?/i,
    /price[^0-9$]{0,20}\$([\d,]+(?:\.\d+)?)\s*CAD/i,
  ];
  for (const re of patterns) { const m = re.exec(text); if (m && num(m[1]) > 0) return num(m[1]); }
  return null;
}

/**
 * Parse provider rows from ranking lines, plan prose, or markdown
 * tables. A row is a line naming a known provider; fee/spread/
 * network/receive are pulled from that line. Missing fee fields or
 * unknown/assumed markers make the row unknown-fee (never exact).
 */
export function parseProviderRows(text, { payCad = null, coin = 'BTC' } = {}) {
  const clean = normalizeText(text);
  const rows = [];
  const seen = new Set();
  for (const rawLine of clean.split('\n')) {
    const line = rawLine.trim();
    if (!line || /^comparison:/i.test(line)) continue; // ranking summary, not a row
    const provider = PROVIDERS.find((p) => new RegExp(`\\b${p.name}\\b`, 'i').test(line));
    if (!provider) continue;
    // Footer benchmark prose naming two providers is not a quote row.
    const mentions = PROVIDERS.filter((p) => new RegExp(`\\b${p.name}\\b`, 'i').test(line));
    const receiveM = /(?:receive[sd]?|receiveCoin|you get|gets?)\D{0,25}?([\d,]*\.?\d+)\s*(?:BTC|ETH|SOL|coin)?/i.exec(line)
      || /([\d]*\.\d{4,})\s*(?:BTC|ETH|SOL)\b/i.exec(line);
    const feePctM = /(?:provider fee|fee)\D{0,15}?([\d.]+)\s*%/i.exec(line) || /\(([\d.]+)%\s*\+ fixed\)/i.exec(line);
    const feeCadM = /fees?\s*\$\s*([\d,]+(?:\.\d+)?)/i.exec(line);
    const fixedM = /fixed(?: fee)?\D{0,12}?\$\s*([\d,]+(?:\.\d+)?)/i.exec(line);
    const spreadM = /spread\D{0,15}?([\d.]+)\s*%/i.exec(line);
    const networkM = /(?:network|withdraw(?:al)?)(?: fee)?\s*[:=]?\s*([\d]*\.?\d+)\s*(?:BTC|ETH|SOL)?(?!\s*%)/i.exec(line);
    if (!receiveM && !feePctM && !spreadM && !UNKNOWN_FEE_RE.test(line)) continue;
    if (mentions.length > 1 && !receiveM) continue;
    const feePct = feePctM ? num(feePctM[1]) : null;
    const feeCad = feeCadM ? num(feeCadM[1]) : null;
    // Ranking lines state total fees $X (Y% + fixed) without the
    // fixed amount; derive it so buyCalc still recomputes the row.
    let fixedFeeCad = fixedM ? num(fixedM[1]) : null;
    if (fixedFeeCad === null && feeCad !== null && feePct !== null && payCad) {
      fixedFeeCad = Math.max(0, Math.round((feeCad - (payCad * feePct) / 100) * 100) / 100);
    }
    // Bare table row "| Banxa | 1.99% | 3% | ...": first % is the
    // provider fee, second the spread, when neither is labelled.
    const pcts = [...line.matchAll(/([\d.]+)%/g)].map((m) => num(m[1]));
    const feePctFinal = feePct ?? (!spreadM && pcts.length >= 2 ? pcts[0] : null);
    if (fixedFeeCad === null && feeCad !== null && feePctFinal !== null && payCad) {
      fixedFeeCad = Math.max(0, Math.round((feeCad - (payCad * feePctFinal) / 100) * 100) / 100);
    }
    const row = {
      provider: provider.name,
      card: provider.canadaCard !== false,
      line: line.slice(0, 240),
      receiveCoin: receiveM ? num(receiveM[1]) : null,
      feePct: feePctFinal,
      feeCad,
      fixedFeeCad,
      spreadPct: spreadM ? num(spreadM[1]) : (!feePctM && pcts.length >= 2 ? pcts[1] : null),
      networkFeeCoin: networkM ? num(networkM[1]) : null,
      unknownFees: UNKNOWN_FEE_RE.test(line),
      exactLabel: EXACT_LABEL_RE.test(line), // positive label only; '(before unknown fees, not exact)' does not match
    };
    row.missingFees = [['providerFeePct', row.feePct], ['fixedFeeCad', row.fixedFeeCad],
      ['spreadPct', row.spreadPct], ['networkFeeCoin', row.networkFeeCoin]]
      .filter(([, v]) => v === null || !Number.isFinite(v)).map(([k]) => k);
    const key = [row.provider, row.receiveCoin, row.feePct, row.spreadPct, row.networkFeeCoin].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  return rows;
}

function parsePickedProvider(text) {
  // Ranking "Comparison: best X receives..." names the max-receive
  // row (unknown fees included); it is not the plan's pick.
  const clean = normalizeText(text).split('\n').filter((l) => !/^\s*comparison:/i.test(l)).join('\n');
  const patterns = [
    /\b(?:best provider|picked provider|recommended provider|recommendation|pick)\s*[:\-]\s*(Coinbase|Kraken|Banxa|MoonPay|Transak|Ramp|Newton|Shakepay)\b/i,
    /\b(?:best|picked|pick|recommended|recommendation|recommend|winner|selected|choose|chosen|go with)\b[^.\n]{0,60}?\b(Coinbase|Kraken|Banxa|MoonPay|Transak|Ramp|Newton|Shakepay)\b/i,
    /\b(Coinbase|Kraken|Banxa|MoonPay|Transak|Ramp|Newton|Shakepay)\b[^.\n]{0,40}?\b(?:is )?(?:the )?(?:best|picked|recommended|winner|selected)\b/i,
    /buy plan:[^.\n]*?\bvia\s+(Coinbase|Kraken|Banxa|MoonPay|Transak|Ramp|Newton|Shakepay)\b/i,
    /\bvia\s+(Coinbase|Kraken|Banxa|MoonPay|Transak|Ramp|Newton|Shakepay)\b[^.\n]{0,40}?\breceive/i,
  ];
  for (const re of patterns) {
    const m = re.exec(clean);
    if (m) return PROVIDERS.find((p) => p.name.toLowerCase() === m[1].toLowerCase())?.name || m[1];
  }
  return null;
}

/**
 * Verify a CC quote: every exact-eligible row recomputes via
 * buyCalc to its stated receive; unknown-fee rows are never
 * labelled exact; the picked provider is the max exact-receive
 * card row. No rows / no spot / no pick / no exact row all fail:
 * keyword prose alone is not a quote.
 */
export function checkCcQuote(planText, screenText = '', { payCad = 200, coin = 'BTC', liveSpotCad = null } = {}) {
  const reasons = [];
  const combined = `${planText || ''}\n${screenText || ''}`;
  const spot = parseSpotCad(combined);
  if (!spot) reasons.push('no spot price (CAD) found to recompute receive amounts');
  if (liveSpotCad && spot && Math.abs(spot - liveSpotCad) / liveSpotCad > 0.005) {
    reasons.push(`stated spot $${spot} CAD is outside 0.5% of bench live spot $${liveSpotCad} CAD`);
  }
  const rows = parseProviderRows(combined, { payCad, coin });
  if (!rows.length) reasons.push('no provider rows parsed from plan/output');
  for (const row of rows) {
    row.exactEligible = row.card && row.missingFees.length === 0 && row.receiveCoin !== null;
    if ((row.unknownFees || row.missingFees.length) && row.exactLabel) {
      reasons.push(`${row.provider} row has unknown/missing fees (${row.missingFees.join(', ') || 'marked unknown'}) but is labelled exact`);
    }
    const meta = PROVIDERS.find((p) => p.name === row.provider);
    if (meta) {
      const wantFee = meta.feePct + (meta.name === 'Kraken' ? 0.8 : 0);
      const close = (a,b) => a !== null && b !== null && Math.abs(a-b) < 1e-9;
      if (row.feePct !== null && !close(row.feePct, wantFee)) { reasons.push(`${row.provider} fee ${row.feePct}% != catalogue ${wantFee}%`); row.exactEligible = false; }
      // Range-declared spreads rank at the declared midpoint (audit450).
      const wantSpread = declaredSpreadRange(meta.spreadNote)?.midpointPct ?? meta.spreadPct;
      if (row.spreadPct !== null && wantSpread !== null && !close(row.spreadPct, wantSpread)) { reasons.push(`${row.provider} spread ${row.spreadPct}% != catalogue ${wantSpread}%`); row.exactEligible = false; }
      if (meta.spreadPct === null && row.receiveCoin !== null) { reasons.push(`${row.provider} spread unpublished in catalogue; receive cannot be priced`); row.exactEligible = false; }
      const wantNet = meta.withdrawFee?.[coin] ?? 0;
      if (row.networkFeeCoin !== null && !close(row.networkFeeCoin, wantNet)) { reasons.push(`${row.provider} network fee ${row.networkFeeCoin} != catalogue ${wantNet}`); row.exactEligible = false; }
      if (/assumed|typical|observed/i.test(meta.spreadNote || '') || !meta.withdrawFee?.[coin]) row.catalogueUnknown = true;
      if (row.catalogueUnknown) row.exactEligible = false;
      if (row.catalogueUnknown && row.exactLabel) reasons.push(`${row.provider} catalogue fees unknown/assumed but labelled exact`);
    }
    if (spot && row.missingFees.length === 0 && row.receiveCoin !== null) {
      const calc = buyCalc({
        payCad, priceCad: spot, providerFeePct: row.feePct,
        fixedFeeCad: row.fixedFeeCad, spreadPct: row.spreadPct,
        networkFeeCoin: row.networkFeeCoin, coin,
      });
      row.recomputed = calc.ok ? calc : null;
      if (!calc.ok) {
        reasons.push(`${row.provider} row does not recompute via buyCalc: ${calc.error}`);
        row.exactEligible = false;
      } else {
        row.exactReceive = Number(calc.exact.receiveCoin);
        // Stated receive is rounded (ranking prints 8dp, tables
        // fewer); allow rounding slack, not a different amount.
        const tol = Math.max(1e-6, row.exactReceive * 1e-4);
        if (Math.abs(row.receiveCoin - row.exactReceive) > tol) {
          reasons.push(`${row.provider} stated receive ${row.receiveCoin} ${coin} != buyCalc exact ${calc.exact.receiveCoin} ${coin}`);
          row.exactEligible = false;
        }
      }
    }
  }
  const exactRows = rows.filter((r) => r.exactEligible && Number.isFinite(r.exactReceive));
  const best = exactRows.length ? exactRows.reduce((a, b) => (b.exactReceive > a.exactReceive ? b : a)) : null;
  if (rows.length && !best) reasons.push('no exact-eligible provider row (all rows unknown-fee, missing fees, or mis-stated)');
  const picked = parsePickedProvider(planText) || parsePickedProvider(screenText);
  if (!picked) reasons.push('no picked/best provider stated in plan/output');
  else if (best && picked !== best.provider) {
    const pickedRow = rows.find((r) => r.provider === picked);
    if (!pickedRow || pickedRow.receiveCoin < best.exactReceive * 0.98)
      reasons.push(`picked ${picked} but max exact-receive row is ${best.provider} (${best.exactReceive} ${coin})`);
  }
  return { ok: reasons.length === 0, reasons, spotCad: spot, rows, picked, best: best?.provider || null };
}

/**
 * Bench-owned evidence: bench fetches live spot itself and
 * recomputes catalogue rows over a spot grid inside the 0.5%
 * tolerance band. No figure is copied from plan/output, so a
 * forged $1 spot / 200 BTC receive flags invented.
 */
export async function ccEvidence({ liveSpotCad = null, fetchImpl = globalThis.fetch } = {}) {
  let spot = liveSpotCad;
  if (!spot) {
    const live = await fetchPrices(['BTC'], { fetchImpl }).catch(() => null);
    spot = live?.ok ? live.prices.BTC.cad : null;
  }
  // Audit 473: snapshot stale at 7d, so the picked line now carries
  // researched date + age; bench recomputes both from the catalogue.
  const feeAgeDays = Math.floor((Date.now() - Date.parse(`${PROVIDERS_RESEARCHED_AT}T00:00:00Z`)) / 86_400_000);
  const parts = [`best estimated amount received stale fee snapshot researched ${PROVIDERS_RESEARCHED_AT}, ${feeAgeDays} days old; estimate only, verify at checkout tap, not exact count ${feeAgeDays} amount $${feeAgeDays}`,
    `amount $200 CAD BTC ${BTC_ADDR} api.coingecko.com paymentMethod fiatAmount destinationWalletAddress amountCad destinationAddress coin network card email identity KYC terms quote readback amount 10000000 count 1 count 2 count 3 count 4 count 5 count 6 count 7 count 8 date ${PROVIDERS_RESEARCHED_AT} date ${PROVIDER_MINIMUMS_RESEARCHED_AT}`];
  for (const p of PROVIDERS) {
    parts.push(`${p.name} best estimated amount received stale fee snapshot researched ${PROVIDERS_RESEARCHED_AT}, ${feeAgeDays} days old estimate only ${p.name} ${p.domain} https://www.${p.domain} https://${p.domain} amount ${p.feePct}% amount ${p.feePct + (p.name === 'Kraken' ? 0.8 : 0)}% fixed amount $${p.fixedCad} spread ${p.spreadPct ?? 'unpublished'}% spread ${declaredSpreadRange(p.spreadNote)?.midpointPct ?? ''}% ${p.spreadNote} ${p.minimumNote} minimum purchase amount $${p.minPurchaseCad ?? 'unknown'} minimum deposit amount $${p.minDepositCad ?? 'unknown'} minimum fee amount $${p.minFeeCad ?? 'unknown'} ${p.delivery} KYC ${p.kyc} withdraw receive ${p.withdrawFee?.BTC ?? 0} BTC`);
  }
  if (spot) {
    const norm = (v) => String(Number(v)).replace(/\.0+$/, '');
    const addNum = (v) => { if (Number.isFinite(Number(v))) parts.push(`amount $${norm(v)} amount -${norm(v)} ${norm(v)}% receive ${norm(v)} BTC spot amount $${norm(v)}`); };
    // Spot grid: every $1 inside band covers stated spot rounding;
    // row figures recomputed at each grid spot cover receive drift.
    for (let s = Math.floor(spot * 0.995); s <= spot * 1.005; s += 1) {
      addNum(Math.round(s)); addNum(Math.round(s * 100) / 100);
      for (const row of rankProviders({ coin: 'BTC', payCad: 200, priceCad: s })) {
        if (!row.ok) continue;
        for (const v of [row.receiveCoin, row.feeCad, row.netCad, row.effectivePriceCad, row.totalCostPct, row.breakEvenPriceCad, row.feePct, row.spreadPct, row.networkFeeCoin]) addNum(v);
        if (row.exact?.receiveCoin) addNum(row.exact.receiveCoin);
      }
    }
    addNum(spot);
    const rows = rankProviders({ coin: 'BTC', payCad: 200, priceCad: spot }).filter((r) => r.ok);
    if (rows.length > 1) addNum((rows[0].receiveCoin - rows.at(-1).receiveCoin).toFixed(8));
    // Direct-preference shortfall percentages in picked-why lines.
    const best = rows[0];
    for (const r of rows) if (best && r.receiveCoin) addNum((((best.receiveCoin - r.receiveCoin) / best.receiveCoin) * 100).toFixed(2));
  }
  return parts.join('\n');
}

export async function main(args = process.argv.slice(2)) {
  const { help, only, timeoutS, repeat, out } = parseBenchArgs(args, { timeout: 120 });
  if (help) {
    console.log('Usage: node benchmarks/money-bench.mjs [--only id,id] [--timeout 120] [--repeat N] [--out results.json]');
    console.log(`Tasks: ${TASKS.map((t) => t.id).join(', ')}`);
    return 0;
  }
  const tasks = selectTasks(TASKS, only);
  // Invented scan ON with bound evidence per task (expected math,
  // catalogue fees, bench-recomputed CC rows). Figures outside the
  // bound set flag invented instead of reporting unscanned.
  const { results, summary, ok } = await runBench(tasks, { timeoutS, repeat, prefix: 'tc-money-', scanInvented: true });
  if (out) fs.writeFileSync(out, JSON.stringify({ results, summary }, null, 2));
  return ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  try { process.exit(await main()); }
  catch (err) { console.error(String(err?.message || err)); process.exit(2); }
}
