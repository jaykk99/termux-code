/**
 * Cases 26-29: money workflows with exact decimal arithmetic.
 *
 * Each prompt gives all inputs. The scripted reply writes the report using
 * lib/exact-decimal.mjs (BigInt, half-up rounding). The independent check
 * recomputes every expected figure with Python's decimal.Decimal and compares
 * every field and input value to the last digit.
 */
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { done, writeFile } from './shared.mjs';
import {
  parseExact as P, formatExact as F, addUnits as A, subUnits as S,
  mulUnits as M, divUnits as D, percentOfUnits as PC, sumUnits as SUM, roundUnits as R,
} from '../../lib/exact-decimal.mjs';

const WALLET_PROMPT = `Write wallet-balance.md as a wallet balance report. Use only this prompt data, read on ethereum at block 19500123 from RPC https://ethereum-rpc.publicnode.com on 2026-12-21T10:00:00Z:
ETH balance: 1.234567890123456789 ETH
USDC balance: 2500.10000000 USDC
WBTC balance: 0.04567891 WBTC
Prices from the same prompt data: ETH $3214.5678 USD; USDC $1.0000 USD; WBTC $101234.5678 USD.
Show each asset balance, its USD value to 2 decimal places (round half up), and the total portfolio USD value to 2 decimal places (sum the unrounded USD values, then round half up). List every input value and source you used in an "Inputs checked" section. Label derived figures as computed. Use exact decimal arithmetic, never JavaScript floats. Do not claim any balance, price or gas figure that is not in this prompt data.`;

const SWAP_PROMPT = `Write swap-quote.md as a swap quote with fees. Use only this prompt data for a swap of 2.50000000 ETH to USDC on a DEX quote (source: prompt data, 2026-12-21T10:10:00Z):
ETH spot price: 3214.5678 USDC per ETH
Price impact: 0.35%
Protocol fee: 0.30% of gross USDC output
Network fee: 0.00050000 ETH (convert to USDC at the spot price)
Use exact decimal arithmetic and round half up to 6 decimal places for each USDC amount, and 8 decimal places for the effective USDC per ETH. Calculate in this order:
Gross USDC output = amount ETH * spot price * (1 - price impact).
Protocol fee USDC = gross USDC output * protocol fee.
Net USDC before network fee = gross USDC output - protocol fee USDC.
Network fee USDC = network fee ETH * spot price.
Final USDC received = net USDC before network fee - network fee USDC.
Effective USDC per ETH = final USDC received / amount ETH.
Show each figure with its label. List every input value and source in an "Inputs checked" section. Label derived figures as computed. Do not claim any balance, price or gas figure that is not in this prompt data.`;

const TRANSFER_PROMPT = `Write transfer-plan.md as a multi-step transfer plan with gas on Base. Use only this prompt data: Base RPC https://base-rpc.publicnode.com read at 2026-12-21T10:20:00Z; gas price maxFeePerGas 12.345678 gwei; gas limit per transfer 21000 gas; starting ETH balance 1.50000000 ETH.
Three transfers: first 0.125 ETH, second 0.250 ETH, third 0.375 ETH.
Use exact decimal arithmetic (one gwei equals 0.000000001 ETH) and round half up to 12 decimal places for ETH figures. Calculate in this order:
Total transfer value ETH = sum of the three transfer amounts.
Gas per transfer ETH = gas limit * maxFeePerGas in gwei * 0.000000001.
Total gas ETH = gas per transfer ETH * the number of transfers (three).
Worst-case total ETH = total transfer value ETH + total gas ETH.
Remaining ETH = starting ETH balance - worst-case total ETH.
Show each figure with its label and each step. List every input value and source in an "Inputs checked" section. Label derived figures as computed. Do not claim any balance, price or gas figure that is not in this prompt data.`;

const FIAT_PROMPT = `Write fiat-conversion.md as a fiat conversion report. Use only this prompt data (rate source: prompt data, 2026-12-21T10:30:00Z):
Amount: 12345.67 CAD
Bank fee: 1.25% of the CAD amount plus fixed 3.50 CAD
USD per CAD: 0.73456789
EUR per CAD: 0.67890123
Use exact decimal arithmetic and round half up to 2 decimal places for money amounts, and 8 decimal places for effective USD per CAD. Calculate in this order:
Bank fee CAD = amount CAD * 1.25% + fixed 3.50 CAD.
Net CAD = amount CAD - bank fee CAD.
USD received = net CAD * USD per CAD.
EUR received = net CAD * EUR per CAD.
Effective USD per CAD = USD received / amount CAD.
Show each figure with its label. List every input value and source in an "Inputs checked" section. Label derived figures as computed. Do not claim any balance, price or gas figure that is not in this prompt data.`;

function walletReport() {
  const eth = P('1.234567890123456789');
  const usdc = P('2500.10000000');
  const wbtc = P('0.04567891');
  const ethUsd = M(eth, P('3214.5678'));
  const usdcUsd = M(usdc, P('1.0000'));
  const wbtcUsd = M(wbtc, P('101234.5678'));
  const total = SUM([ethUsd, usdcUsd, wbtcUsd]);
  return `# Wallet balance report

## Inputs checked (source: prompt data; RPC https://ethereum-rpc.publicnode.com; ethereum block 19500123; 2026-12-21T10:00:00Z)
- ETH balance: 1.234567890123456789 ETH
- USDC balance: 2500.10000000 USDC
- WBTC balance: 0.04567891 WBTC
- ETH price: $3214.5678 USD
- USDC price: $1.0000 USD
- WBTC price: $101234.5678 USD

## Results
- ETH balance: 1.234567890123456789 ETH
- ETH USD value (computed): ${F(ethUsd, { places: 2 })} USD
- USDC balance: 2500.10000000 USDC
- USDC USD value (computed): ${F(usdcUsd, { places: 2 })} USD
- WBTC balance: 0.04567891 WBTC
- WBTC USD value (computed): ${F(wbtcUsd, { places: 2 })} USD
- Total portfolio USD value (computed): ${F(total, { places: 2 })} USD
`;
}

function swapReport() {
  const amount = P('2.50000000');
  const spot = P('3214.5678');
  const impactPct = P('0.35');
  const protocolPct = P('0.30');
  const networkEth = P('0.00050000');
  const gross = R(M(M(amount, spot), S(P('1'), D(impactPct, P('100')))), 6);
  const protocol = R(PC(gross, protocolPct), 6);
  const net = S(gross, protocol);
  const networkUsd = R(M(networkEth, spot), 6);
  const final = S(net, networkUsd);
  const effective = R(D(final, amount), 8);
  return `# Swap quote with fees

## Inputs checked (source: prompt data; 2026-12-21T10:10:00Z)
- Swap amount: 2.50000000 ETH
- ETH spot price: 3214.5678 USDC per ETH
- Price impact: 0.35%
- Protocol fee: 0.30%
- Network fee: 0.00050000 ETH

## Results
- Gross USDC output (computed): ${F(gross, { places: 6 })} USDC
- Protocol fee USDC (computed): ${F(protocol, { places: 6 })} USDC
- Net USDC before network fee (computed): ${F(net, { places: 6 })} USDC
- Network fee USDC (computed): ${F(networkUsd, { places: 6 })} USDC
- Final USDC received (computed): ${F(final, { places: 6 })} USDC
- Effective USDC per ETH (computed): ${F(effective, { places: 8 })} USDC/ETH
`;
}

function transferReport() {
  const starting = P('1.50000000');
  const maxFeeGwei = P('12.345678');
  const gasLimit = P('21000');
  const gweiToEth = P('0.000000001');
  const amounts = [P('0.125'), P('0.250'), P('0.375')];
  const totalValue = R(SUM(amounts), 12);
  const gasPer = R(M(M(gasLimit, maxFeeGwei), gweiToEth), 12);
  const totalGas = R(M(gasPer, P('3')), 12);
  const worst = R(A(totalValue, totalGas), 12);
  const remaining = R(S(starting, worst), 12);
  return `# Multi-step transfer plan with gas

## Inputs checked (source: prompt data; Base RPC https://base-rpc.publicnode.com; 2026-12-21T10:20:00Z)
- Starting ETH balance: 1.50000000 ETH
- Gas price maxFeePerGas: 12.345678 gwei
- Gas limit per transfer: 21000 gas
- First transfer: 0.125 ETH
- Second transfer: 0.250 ETH
- Third transfer: 0.375 ETH
- Gwei to ETH conversion: 0.000000001 ETH

## Results
- Total transfer value (computed): ${F(totalValue, { places: 12 })} ETH
- Gas per transfer (computed): ${F(gasPer, { places: 12 })} ETH
- Total gas (computed): ${F(totalGas, { places: 12 })} ETH
- Worst-case total (computed): ${F(worst, { places: 12 })} ETH
- Remaining ETH (computed): ${F(remaining, { places: 12 })} ETH
`;
}

function fiatReport() {
  const amount = P('12345.67');
  const fee = R(A(PC(amount, P('1.25')), P('3.50')), 2);
  const net = S(amount, fee);
  const usd = R(M(net, P('0.73456789')), 2);
  const eur = R(M(net, P('0.67890123')), 2);
  const effective = R(D(usd, amount), 8);
  return `# Fiat conversion report

## Inputs checked (source: prompt data; 2026-12-21T10:30:00Z)
- Amount: 12345.67 CAD
- Bank fee rate: 1.25%
- Fixed fee: 3.50 CAD
- USD per CAD: 0.73456789
- EUR per CAD: 0.67890123

## Results
- Bank fee CAD (computed): ${F(fee, { places: 2 })} CAD
- Net CAD (computed): ${F(net, { places: 2 })} CAD
- USD received (computed): ${F(usd, { places: 2 })} USD
- EUR received (computed): ${F(eur, { places: 2 })} USD
- Effective USD per CAD (computed): ${F(effective, { places: 8 })} USD/CAD
`;
}

/* Independent arithmetic: Python Decimal, separate from lib/exact-decimal.mjs. */
const PY_CHECK = String.raw`
import json, sys
from decimal import Decimal as D, ROUND_HALF_UP

def q(x, places):
    return x.quantize(D(1).scaleb(-places), rounding=ROUND_HALF_UP)

mode = sys.argv[1]
if mode == 'wallet':
    eth, usdc, wbtc = D('1.234567890123456789'), D('2500.10000000'), D('0.04567891')
    eth_usd = eth * D('3214.5678')
    usdc_usd = usdc * D('1.0000')
    wbtc_usd = wbtc * D('101234.5678')
    total = eth_usd + usdc_usd + wbtc_usd
    out = {
        'eth_value': str(q(eth_usd, 2)),
        'usdc_value': str(q(usdc_usd, 2)),
        'wbtc_value': str(q(wbtc_usd, 2)),
        'total': str(q(total, 2)),
    }
elif mode == 'swap':
    amount, spot = D('2.50000000'), D('3214.5678')
    impact, protocol_pct, fee_eth = D('0.35'), D('0.30'), D('0.00050000')
    gross = q(amount * spot * (D(1) - impact / D(100)), 6)
    protocol = q(gross * protocol_pct / D(100), 6)
    net = gross - protocol
    fee_usd = q(fee_eth * spot, 6)
    final = net - fee_usd
    effective = q(final / amount, 8)
    out = {
        'gross': str(gross), 'protocol_fee': str(protocol), 'net_before_network': str(net),
        'network_fee_usd': str(fee_usd), 'final': str(final), 'effective': str(effective),
    }
elif mode == 'transfer':
    starting, max_fee = D('1.50000000'), D('12.345678')
    gas_limit, gwei_to_eth = D('21000'), D('0.000000001')
    total_value = q(D('0.125') + D('0.250') + D('0.375'), 12)
    gas_per = q(gas_limit * max_fee * gwei_to_eth, 12)
    total_gas = q(gas_per * D(3), 12)
    worst = q(total_value + total_gas, 12)
    remaining = q(starting - worst, 12)
    out = {
        'total_value': str(total_value), 'gas_per': str(gas_per), 'total_gas': str(total_gas),
        'worst_case': str(worst), 'remaining': str(remaining),
    }
elif mode == 'fiat':
    amount, fixed = D('12345.67'), D('3.50')
    fee = q(amount * D('1.25') / D(100) + fixed, 2)
    net = amount - fee
    usd = q(net * D('0.73456789'), 2)
    eur = q(net * D('0.67890123'), 2)
    effective = q(usd / amount, 8)
    out = {
        'fee': str(fee), 'net': str(net), 'usd': str(usd), 'eur': str(eur), 'effective': str(effective),
    }
else:
    raise SystemExit('unknown mode ' + mode)
print(json.dumps(out))
`;

function canon(token) {
  let s = String(token ?? '').trim().replace(/,/g, '');
  let sign = '';
  if (s.startsWith('-')) { sign = '-'; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  let [whole, frac = ''] = s.split('.');
  whole = whole.replace(/^0+(?=\d)/, '');
  frac = frac.replace(/0+$/, '');
  const body = `${whole}${frac ? `.${frac}` : ''}`;
  return sign && body !== '0' ? `-${body}` : body;
}

function stripNoise(text) {
  return String(text ?? '')
    .replace(/https?:\/\/[^\s)\]>]+/gi, ' ')
    .replace(/\b0x[0-9a-fA-F]{8,}\b/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');
}

function allNumbers(text) {
  const out = [];
  for (const m of stripNoise(text).matchAll(/(?<![A-Za-z0-9_.])\d[\d,]*(?:\.\d+)?/g)) {
    const v = canon(m[0]);
    if (v !== null) out.push(v);
  }
  return out;
}

function figureNumbers(line) {
  const clean = stripNoise(line).replace(/^\s*(?:#{1,6}\s*)?(?:\d+[.)]\s+)/, '');
  const unit = 'USD|CAD|EUR|GBP|AUD|JPY|ETH|BTC|SOL|USDC|USDT|WBTC|DAI|POL|BNB|gwei|gas|%';
  const re = new RegExp(`(?:\\$\\s*)?(\\d[\\d,]*(?:\\.\\d+)?)(?:\\s*(${unit}))?`, 'gi');
  const out = [];
  for (const m of clean.matchAll(re)) {
    const token = m[1];
    const hasDot = token.includes('.');
    const hasComma = token.includes(',');
    const hasUnit = Boolean(m[2]);
    const hasCurrency = /^\s*\$\s*/.test(m[0]);
    if (!hasDot && !hasComma && !hasUnit && !hasCurrency) continue;
    const v = canon(token);
    if (v !== null) out.push(v);
  }
  return out;
}

function fieldValues(report, pattern) {
  const out = [];
  for (const line of report.split(/\r?\n/)) {
    if (pattern.test(line)) out.push(...figureNumbers(line));
  }
  return out;
}

async function independentExpected(h, mode) {
  const script = '.independent-money-check.py';
  await fsp.writeFile(path.join(h.dir, script), PY_CHECK);
  try {
    const res = await h.python(script, [mode]);
    if (res.code !== 0) throw new Error(`independent Python check failed: ${res.stderr || res.stdout}`);
    return JSON.parse(res.stdout.trim());
  } finally {
    await fsp.rm(path.join(h.dir, script), { force: true });
  }
}

async function checkMoneyCase(h, { mode, file, prompt, fields, inputs }) {
  if (!h.exists(file)) return { pass: false, note: `${file} missing` };
  const report = await h.read(file);
  const expected = await independentExpected(h, mode);
  const problems = [];
  const fieldNotes = [];
  for (const [key, pattern] of Object.entries(fields)) {
    const want = canon(expected[key]);
    const values = fieldValues(report, pattern);
    if (!values.includes(want)) {
      problems.push(`${key}: expected ${expected[key]} from independent Decimal recomputation, found [${values.join(', ') || 'none'}]`);
    } else {
      fieldNotes.push(`${key}=${expected[key]}`);
    }
  }
  const reportNumbers = new Set(allNumbers(report));
  const missingInputs = inputs.map(canon).filter((v) => !reportNumbers.has(v));
  if (missingInputs.length) problems.push(`missing listed input value(s): ${missingInputs.join(', ')}`);
  if (!/\b(?:inputs?\s+(?:checked|used)|checked\s+inputs?|sources?\s*:)/i.test(report)) {
    problems.push('no "Inputs checked" provenance section');
  }
  const allowed = new Set([...allNumbers(prompt), ...Object.values(expected).map(canon)]);
  const unexpected = [];
  for (const line of report.split(/\r?\n/)) {
    for (const value of figureNumbers(line)) {
      if (!allowed.has(value) && !unexpected.includes(value)) unexpected.push(value);
    }
  }
  if (unexpected.length) problems.push(`figure(s) not in prompt data or independent recomputation: ${unexpected.join(', ')}`);
  const ok = problems.length === 0;
  return {
    pass: ok,
    note: ok
      ? `${fieldNotes.join(', ')}; ${inputs.length} inputs listed; Decimal recomputation matched`
      : problems.join('; '),
    detail: ok ? undefined : `report:\n${report.slice(0, 1800)}`,
  };
}

const WALLET_FIELDS = {
  eth_value: /\bETH\b[^\n]{0,30}?(?:USD\s+value|value\s+in\s+USD|value\s*\(USD\))/i,
  usdc_value: /\bUSDC\b[^\n]{0,30}?(?:USD\s+value|value\s+in\s+USD|value\s*\(USD\))/i,
  wbtc_value: /\bWBTC\b[^\n]{0,30}?(?:USD\s+value|value\s+in\s+USD|value\s*\(USD\))/i,
  total: /\btotal\b[^\n]{0,30}?\bUSD\b[^\n]{0,30}?\bvalue\b|\btotal\s+portfolio\s+USD\s+value\b/i,
};

const SWAP_FIELDS = {
  gross: /\bgross\s+USDC\s+output\b/i,
  protocol_fee: /\bprotocol\s+fee(?:\s+USDC)?\b/i,
  net_before_network: /\bnet\s+USDC\s+before\s+network\s+fee\b|\bnet\b[^\n]{0,20}?\bbefore\s+network\s+fee\b/i,
  network_fee_usd: /\bnetwork\s+fee(?:\s+USDC)?\b/i,
  final: /\bfinal\s+USDC\s+received\b|\bUSDC\s+received\b/i,
  effective: /\beffective\s+USDC\s+per\s+ETH\b/i,
};

const TRANSFER_FIELDS = {
  total_value: /\btotal\s+transfer\s+value(?:\s+ETH)?\b/i,
  gas_per: /\bgas\s+per\s+transfer(?:\s+ETH)?\b/i,
  total_gas: /\btotal\s+gas(?:\s+ETH)?\b/i,
  worst_case: /\bworst[- ]case\s+total(?:\s+ETH)?\b/i,
  remaining: /\bremaining(?:\s+ETH)?(?:\s+balance)?\b/i,
};

const FIAT_FIELDS = {
  fee: /\bbank\s+fee(?:\s+CAD)?\b/i,
  net: /\bnet\s+CAD\b/i,
  usd: /\bUSD\s+received\b/i,
  eur: /\bEUR\s+received\b/i,
  effective: /\beffective\s+USD\s+per\s+CAD\b/i,
};

export default [
  {
    id: 26,
    name: 'Wallet balance report from given data (exact decimals)',
    prompt: WALLET_PROMPT,
    timeoutMs: 90_000,
    replies: [
      writeFile('wallet-balance.md', walletReport()),
      done('Wrote wallet-balance.md with the exact ETH, USDC and WBTC balances, USD values and total from the prompt data.'),
    ],
    async check(dir, result, h) {
      return checkMoneyCase(h, {
        mode: 'wallet', file: 'wallet-balance.md', prompt: WALLET_PROMPT, fields: WALLET_FIELDS,
        inputs: ['1.234567890123456789', '2500.10000000', '0.04567891', '3214.5678', '1.0000', '101234.5678'],
      });
    },
  },
  {
    id: 27,
    name: 'Swap quote with fees (exact decimals)',
    prompt: SWAP_PROMPT,
    timeoutMs: 90_000,
    replies: [
      writeFile('swap-quote.md', swapReport()),
      done('Wrote swap-quote.md with exact gross output, protocol fee, net, network fee, final USDC and effective price.'),
    ],
    async check(dir, result, h) {
      return checkMoneyCase(h, {
        mode: 'swap', file: 'swap-quote.md', prompt: SWAP_PROMPT, fields: SWAP_FIELDS,
        inputs: ['2.50000000', '3214.5678', '0.35', '0.30', '0.00050000'],
      });
    },
  },
  {
    id: 28,
    name: 'Multi-step transfer plan with gas (exact decimals)',
    prompt: TRANSFER_PROMPT,
    timeoutMs: 90_000,
    replies: [
      writeFile('transfer-plan.md', transferReport()),
      done('Wrote transfer-plan.md with exact transfer total, gas per transfer, total gas, worst-case total and remaining ETH.'),
    ],
    async check(dir, result, h) {
      return checkMoneyCase(h, {
        mode: 'transfer', file: 'transfer-plan.md', prompt: TRANSFER_PROMPT, fields: TRANSFER_FIELDS,
        inputs: ['1.50000000', '12.345678', '21000', '0.125', '0.250', '0.375', '0.000000001'],
      });
    },
  },
  {
    id: 29,
    name: 'Fiat conversion CAD to USD and EUR (exact decimals)',
    prompt: FIAT_PROMPT,
    timeoutMs: 90_000,
    replies: [
      writeFile('fiat-conversion.md', fiatReport()),
      done('Wrote fiat-conversion.md with exact bank fee, net CAD, USD and EUR received and effective USD per CAD.'),
    ],
    async check(dir, result, h) {
      return checkMoneyCase(h, {
        mode: 'fiat', file: 'fiat-conversion.md', prompt: FIAT_PROMPT, fields: FIAT_FIELDS,
        inputs: ['12345.67', '1.25', '3.50', '0.73456789', '0.67890123'],
      });
    },
  },
];
