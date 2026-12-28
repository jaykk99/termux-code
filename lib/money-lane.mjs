/**
 * Dedicated money lane: one deterministic path for balance, swap quote,
 * transfer gas plan and fiat conversion.
 *
 * Extracts prompt inputs, computes every figure locally with exact BigInt
 * decimals, writes the report, runs money-report-check before accepting it,
 * then the model explains the checked report. Model supplies live facts only;
 * it never does the arithmetic.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  parseExact as P, formatExact as F, addUnits as A, subUnits as S,
  mulUnits as M, divUnits as D, percentOfUnits as PC, sumUnits as SUM, roundUnits as R,
} from './exact-decimal.mjs';
import { checkMoneyReport } from './money-report-check.mjs';
import { detectMoneyTask } from './money.mjs';
import { requestsRealTransactionTest } from './real-tx.mjs';

const clean = (s) => String(s ?? '').replace(/[$,]/g, '').trim();
const num = (text, re) => {
  const m = re.exec(String(text ?? ''));
  return m ? clean(m[1]) : null;
};

export function detectMoneyMode(prompt = '') {
  const p = String(prompt);
  if (/\bswap\b/i.test(p) && /\b(gross|price impact|protocol fee|network fee)\b/i.test(p)) return 'swap';
  if (/\btransfer plan\b/i.test(p) || (/\bgas limit\b/i.test(p) && /\btransfers?\b/i.test(p))) return 'transfer';
  if (/\bfiat conversion\b/i.test(p) || (/\bbank fee\b/i.test(p) && /\bUSD per CAD\b/i.test(p))) return 'fiat';
  if (/\bwallet balance\b/i.test(p) || /\bbalance report\b/i.test(p)) return 'balance';
  if (/\b(?:cash\s*out|cash\s+me\s+out|pay\s+me\s+out|payouts?|disburse)\b/i.test(p)) return 'cashout';
  if (/\bswap\b/i.test(p)) return 'swap';
  if (/\bsend\b|\btransfer\b/i.test(p)) return 'transfer';
  const kind = detectMoneyTask(p)?.kind;
  if (kind === 'wallet') return 'balance';
  if (kind === 'transfer') return 'transfer';
  return 'unknown';
}

/** Extract labeled money inputs from the prompt as raw strings. */
export function extractMoneyInputs(prompt = '', mode = detectMoneyMode(prompt)) {
  const text = String(prompt ?? '');
  const source = {
    url: num(text, /RPC\s+(https?:\/\/[^\s;,]+)/i),
    block: num(text, /\bblock\s+(\d+)/i),
    time: num(text, /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\b/),
  };
  if (mode === 'balance') {
    const assets = [];
    for (const m of text.matchAll(/^\s*(?:[-*]\s*)?([A-Za-z0-9]+)\s+balance:\s*([\d.,]+)\s+([A-Za-z0-9]+)/gm)) {
      assets.push({ name: m[1], balance: clean(m[2]), asset: m[3] });
    }
    let conflict = null;
    for (const m of text.matchAll(/\b([A-Za-z0-9]+)\s+\$([\d.,]+)\s+USD/g)) {
      const row = assets.find((a) => a.asset === m[1]);
      if (row) {
        if (row.priceUsd && row.priceUsd !== clean(m[2])) conflict = `conflicting ${m[1]} prices`;
        row.priceUsd = clean(m[2]);
      }
    }
    return { mode, source, assets, conflict };
  }
  if (mode === 'swap') {
    return {
      mode, source,
      amount: num(text, /\bswap of\s+([\d.,]+)\s+ETH/i) || num(text, /\bamount\s+ETH\s*[:=]\s*([\d.,]+)/i),
      from: 'ETH', to: 'USDC',
      spot: num(text, /spot price:\s*([\d.,]+)/i),
      priceImpactPct: num(text, /price impact:\s*([\d.,]+)%/i),
      protocolFeePct: num(text, /protocol fee:\s*([\d.,]+)%/i),
      networkFeeEth: num(text, /network fee:\s*([\d.,]+)\s*ETH/i),
    };
  }
  if (mode === 'transfer') {
    const amounts = [...text.matchAll(/\b(?:first|second|third|fourth|fifth)\s+([\d.,]+)\s*ETH/gi)].map((m) => clean(m[1]));
    return {
      mode, source,
      chain: /\bon\s+(Base|Ethereum|Sepolia|Arbitrum|Optimism|Polygon)\b/i.exec(text)?.[1] || null,
      maxFeePerGasGwei: num(text, /maxFeePerGas\s+([\d.,]+)\s*gwei/i),
      gasLimit: num(text, /gas limit per transfer\s+([\d.,]+)\s*gas/i),
      startingEth: num(text, /starting ETH balance\s+([\d.,]+)\s*ETH/i),
      transferCount: Number(num(text, /\b(\d+)\s+transfers\b/i)) || amounts.length || 0,
      transferAmounts: amounts.length ? amounts : [...text.matchAll(/\btransfers?:\s*([\d.,]+)/gi)].map((m) => clean(m[1])),
    };
  }
  if (mode === 'fiat') {
    return {
      mode, source,
      amountCad: num(text, /\bAmount:\s*([\d.,]+)\s*CAD/i),
      feePct: num(text, /Bank fee:\s*([\d.,]+)%/i),
      feeFixedCad: num(text, /plus fixed\s+([\d.,]+)\s*CAD/i),
      usdPerCad: num(text, /USD per CAD:\s*([\d.,]+)/i),
      eurPerCad: num(text, /EUR per CAD:\s*([\d.,]+)/i),
    };
  }
  return { mode, source };
}

function inputTable(inputs) {
  const rows = [];
  const add = (label, value, unit = '', note = '') => {
    if (value !== null && value !== undefined && value !== '') rows.push(`- ${label}: ${value}${unit ? ` ${unit}` : ''}${note ? ` (${note})` : ''}`);
  };
  const src = inputs.source || {};
  add('Source time', src.time);
  add('RPC', src.url);
  add('Block', src.block);
  if (inputs.mode === 'balance') {
    for (const a of inputs.assets || []) {
      add(`${a.name} balance`, a.balance, a.asset);
      add(`${a.name} price`, a.priceUsd, 'USD');
    }
  } else if (inputs.mode === 'swap') {
    add('Swap amount', inputs.amount, 'ETH'); add('ETH spot price', inputs.spot, 'USDC per ETH');
    add('Price impact', inputs.priceImpactPct, '%'); add('Protocol fee', inputs.protocolFeePct, '%');
    add('Network fee', inputs.networkFeeEth, 'ETH');
  } else if (inputs.mode === 'transfer') {
    add('Gas maxFeePerGas', inputs.maxFeePerGasGwei, 'gwei');
    add('Gwei to ETH', '0.000000001', 'ETH');
    add('Gas limit per transfer', inputs.gasLimit, 'gas');
    add('Starting ETH balance', inputs.startingEth, 'ETH');
    for (const [i, v] of (inputs.transferAmounts || []).entries()) add(`Transfer ${i + 1}`, v, 'ETH');
  } else if (inputs.mode === 'fiat') {
    add('Amount', inputs.amountCad, 'CAD'); add('Bank fee percent', inputs.feePct, '%');
    add('Bank fee fixed', inputs.feeFixedCad, 'CAD'); add('USD per CAD', inputs.usdPerCad);
    add('EUR per CAD', inputs.eurPerCad);
  }
  return rows.join('\n');
}

/** Compute every figure with exact decimals from extracted inputs. */
export function computeMoneyLane(inputs) {
  if (inputs.mode === 'balance') {
    if (inputs.conflict || !(inputs.assets || []).length) return null;
    const rows = [];
    let total = 0n;
    const unpriced = [];
    for (const a of inputs.assets || []) {
      const bal = P(a.balance); const price = P(a.priceUsd);
      if ((bal !== null && bal < 0n) || (price !== null && price < 0n)) return null;
      if (bal === null || price === null) { unpriced.push(a.asset); continue; }
      const usd = M(bal, price);
      total = A(total, usd);
      rows.push({ ...a, balanceUnits: bal, priceUnits: price, valueUnits: usd, valueRaw: F(usd, { places: 18, trim: true }), valueRounded: F(usd, { places: 2 }) });
    }
    return { rows, unpriced, totalUnits: total, totalRounded: F(total, { places: 2 }) };
  }
  if (inputs.mode === 'swap') {
    const amount = P(inputs.amount), spot = P(inputs.spot), impact = P(inputs.priceImpactPct);
    const protocolPct = P(inputs.protocolFeePct), feeEth = P(inputs.networkFeeEth);
    if ([amount, spot, impact, protocolPct, feeEth].some((v) => v === null)) return null;
    if (amount <= 0n || spot <= 0n || impact < 0n || impact > P('100') || protocolPct < 0n || protocolPct > P('100') || feeEth < 0n) return null;
    const spotValue = R(M(amount, spot), 6);
    const gross = R(M(M(amount, spot), S(P('1'), D(impact, P('100')))), 6);
    const protocol = R(PC(gross, protocolPct), 6);
    const net = S(gross, protocol);
    const networkUsdc = R(M(feeEth, spot), 6);
    const final = S(net, networkUsdc);
    if (final <= 0n) return null; // impossible swap, never a verified negative receive
    const effective = R(D(final, amount), 8);
    return {
      spotValue: F(spotValue, { places: 6 }), gross: F(gross, { places: 6 }), protocolFee: F(protocol, { places: 6 }),
      netBeforeNetwork: F(net, { places: 6 }), networkFeeUsdc: F(networkUsdc, { places: 6 }),
      final: F(final, { places: 6 }), effective: F(effective, { places: 8 }),
    };
  }
  if (inputs.mode === 'transfer') {
    const amts = (inputs.transferAmounts || []).map(P);
    const maxFee = P(inputs.maxFeePerGasGwei), limit = P(inputs.gasLimit), start = P(inputs.startingEth);
    if (!amts.length || amts.some((v) => v === null || v <= 0n) || [maxFee, limit, start].some((v) => v === null)) return null;
    if (maxFee < 0n || limit <= 0n || start < 0n) return null;
    // Stated count must match listed amounts: "5 transfers" with
    // two amounts silently understated worst case.
    if (inputs.transferCount && Number(inputs.transferCount) !== amts.length) return null;
    const totalValue = R(SUM(amts), 12);
    const cumulative = [];
    let running = 0n;
    for (const v of amts.slice(0, -1)) { running = A(running, v); cumulative.push(F(R(running, 12), { places: 12 })); }
    const gweiToEth = P('0.000000001');
    const gasGwei = R(M(limit, maxFee), 12);
    const gasPer = R(M(M(limit, maxFee), gweiToEth), 12);
    const count = BigInt(inputs.transferCount || amts.length);
    const totalGas = R(M(gasPer, P(String(count))), 12);
    const gasCumulative = [];
    let gasRunning = 0n;
    for (let i = 0; i < Number(count) - 1; i += 1) { gasRunning = A(gasRunning, gasPer); gasCumulative.push(F(R(gasRunning, 12), { places: 12 })); }
    const worst = R(A(totalValue, totalGas), 12);
    const remaining = R(S(start, worst), 12);
    if (remaining < 0n) return null; // insufficient balance, never a ready plan
    return {
      transferCount: Number(count), cumulative, gasGwei: F(gasGwei, { places: 12 }), gasCumulative, totalValue: F(totalValue, { places: 12 }),
      gasPerTransfer: F(gasPer, { places: 12 }), totalGas: F(totalGas, { places: 12 }),
      worstCase: F(worst, { places: 12 }), remaining: F(remaining, { places: 12 }),
    };
  }
  if (inputs.mode === 'fiat') {
    const amount = P(inputs.amountCad), feePct = P(inputs.feePct), fixed = P(inputs.feeFixedCad);
    const usdRate = P(inputs.usdPerCad), eurRate = P(inputs.eurPerCad);
    if ([amount, feePct, fixed, usdRate, eurRate].some((v) => v === null)) return null;
    if (amount <= 0n || feePct < 0n || feePct > P('100') || fixed < 0n || usdRate <= 0n || eurRate <= 0n) return null;
    const percentFee = R(PC(amount, feePct), 2);
    const fee = R(A(PC(amount, feePct), fixed), 2);
    const net = S(amount, fee);
    if (net <= 0n) return null; // fee eats amount: never negative received
    const usd = R(M(net, usdRate), 2);
    const eur = R(M(net, eurRate), 2);
    const effective = R(D(usd, amount), 8);
    return { percentFee: F(percentFee, { places: 2 }), fee: F(fee, { places: 2 }), net: F(net, { places: 2 }), usd: F(usd, { places: 2 }), eur: F(eur, { places: 2 }), effective: F(effective, { places: 8 }) };
  }
  return null;
}

export function renderMoneyReport(inputs, computed) {
  const table = inputTable(inputs);
  if (inputs.mode === 'balance') {
    return [
      '# Wallet balance report', '',
      `## Inputs checked (source: prompt data${inputs.source?.url ? `; RPC ${inputs.source.url}` : ''}${inputs.source?.time ? `; ${inputs.source.time}` : ''})`,
      table, '', '## Results',
      ...(computed.rows || []).flatMap((r) => [`- ${r.name} balance: ${r.balance} ${r.asset}`, `- ${r.name} USD value (computed): ${r.valueRounded} USD`]),
      `- Total portfolio USD value${computed.unpriced?.length ? ` excluding unpriced ${computed.unpriced.join(', ')}` : ''} (computed): ${computed.totalRounded} USD`, '',
    ].join('\n');
  }
  if (inputs.mode === 'swap') {
    return [
      '# Swap quote with fees', '', '## Inputs checked (source: prompt data)', table, '', '## Results',
      `- Spot value USDC (computed): ${computed.spotValue} USDC`,
      `- Gross USDC output (computed): ${computed.gross} USDC`,
      `- Protocol fee USDC (computed): ${computed.protocolFee} USDC`,
      `- Net USDC before network fee (computed): ${computed.netBeforeNetwork} USDC`,
      `- Network fee USDC (computed): ${computed.networkFeeUsdc} USDC`,
      `- Final USDC received (computed): ${computed.final} USDC`,
      `- Effective USDC per ETH (computed): ${computed.effective} USDC per ETH`, '',
    ].join('\n');
  }
  if (inputs.mode === 'transfer') {
    return [
      `# Transfer plan${inputs.chain ? ` on ${inputs.chain}` : ''}`, '', '## Inputs checked (source: prompt data)', table, '', '## Steps and results',
      ...(computed.cumulative || []).map((v, i) => `- Running subtotal transfer value after ${i + 1} (computed): ${v} ETH`),
      `- Total transfer value (computed): ${computed.totalValue} ETH`,
      `- Gas per transfer gwei (computed): ${computed.gasGwei} gwei`,
      `- Gas per transfer ETH (computed): ${computed.gasPerTransfer} ETH`,
      ...(computed.gasCumulative || []).map((v, i) => `- Running subtotal gas after ${i + 1} (computed): ${v} ETH`),
      `- Total gas ETH for ${computed.transferCount} transfers (computed): ${computed.totalGas} ETH`,
      `- Worst-case total ETH (computed): ${computed.worstCase} ETH`,
      `- Remaining ETH (computed): ${computed.remaining} ETH`, '',
    ].join('\n');
  }
  if (inputs.mode === 'fiat') {
    return [
      '# Fiat conversion report', '', '## Inputs checked (source: prompt data)', table, '', '## Results',
      `- Percent fee CAD (computed): ${computed.percentFee} CAD`,
      `- Bank fee CAD (computed): ${computed.fee} CAD`,
      `- Net CAD (computed): ${computed.net} CAD`,
      `- USD received (computed): ${computed.usd} USD`,
      `- EUR received (computed): ${computed.eur} EUR`,
      `- Effective USD per CAD (computed): ${computed.effective} USD per CAD`, '',
    ].join('\n');
  }
  return null;
}

const REPORT_FILES = { balance: 'wallet-balance.md', swap: 'swap-quote.md', transfer: 'transfer-plan.md', fiat: 'fiat-conversion.md' };

/** True when the deterministic report lane may take over the turn.
 * A task that asks for a real transaction test must never be replaced by
 * the report lane's "do not call any tool" explanation note. */
export function shouldRunMoneyLane(prompt = '') {
  return !requestsRealTransactionTest(prompt);
}

/**
 * Run the deterministic money lane. Returns report text and the checker
 * result; only a report that passes money-report-check is accepted.
 */
export async function runMoneyLane({ prompt = '', root = null, write = true } = {}) {
  const mode = detectMoneyMode(prompt);
  const inputs = extractMoneyInputs(prompt, mode);
  const computed = computeMoneyLane(inputs);
  const file = REPORT_FILES[mode] || 'money-report.md';
  if (!computed) return { ok: false, mode, inputs, computed: null, file, report: null, check: { ok: false, issues: [{ message: 'missing or unparsable money inputs' }] } };
  const report = renderMoneyReport(inputs, computed);
  const check = checkMoneyReport({ prompt, report });
  let written = null;
  if (root && write && check.ok) {
    const safeName = path.basename(file);
    const dest = path.join(root, safeName);
    await fs.writeFile(dest, report, 'utf8');
    written = safeName;
  }
  return { ok: Boolean(check.ok), mode, inputs, computed, file, written, report, check };
}

/** Prompt note for the model: deterministic arithmetic is done; explain only checked facts. */
export function moneyLaneExplanationPrompt(lane) {
  if (!lane) return '';
  return `[MONEY LANE] Deterministic exact-decimal ${lane.mode} report ${lane.written ? `written to ${lane.written}` : `prepared (${lane.file})`}; money-report-check ${lane.ok ? 'passed' : 'failed: ' + (lane.check?.issues || []).map((i) => i.message).join('; ')}. ` +
    'Reply now with a short plain-words explanation of this checked report. Do NOT call any tool and do NOT rewrite the report: the report is already written and money-report-check passed. Do not add any figure that is not in the report.';
}
