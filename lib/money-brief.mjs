/**
 * Money brief sized per route: short checklist on small routes, full rule on
 * big windows. Inputs table is pinned so the model sees the exact values.
 */
import { MONEY_RULE, MONEY_RULE_SHORT } from './money.mjs';
import { extractMoneyInputs, detectMoneyMode } from './money-lane.mjs';
import { ccModeFromPrompt } from './cc-script.mjs';

export const MONEY_CHECKLIST_SHORT = [
  'Money checklist (short route):',
  '- Inputs checked: list every prompt value and source; label derived figures computed.',
  '- Exact BigInt decimals via the money lane; never JS floats.',
  '- Live quote/source has URL + time; no invented balance, price or gas.',
  '- Unsigned preview only; card/seed/private key never asked, stored or printed.',
  '- Real only with live on-chain proof; paper/testnet labelled SIMULATION.',
].join('\n');

export function moneyBrief(prompt = '', { contextChars = 0, maxPromptChars = 12_000 } = {}) {
  const bigWindow = Number(contextChars) >= 32_000 || Number(maxPromptChars) >= 32_000;
  const real = ccModeFromPrompt(prompt) === 'real'
    ? '\n- REAL RUN asked: call money cc_run live:true with coin/amount/address/network from the ask. Never answer with simulation/paper/dry-run. If address/amount/coin missing, name that exact blocker only.'
    : '';
  if (!bigWindow) return MONEY_CHECKLIST_SHORT + real;
  return `${MONEY_RULE}\n\n${MONEY_CHECKLIST_SHORT}${real}`;
}

export function moneyInputsTable(prompt = '') {
  const mode = detectMoneyMode(prompt);
  if (mode === 'unknown') return '';
  const inputs = extractMoneyInputs(prompt, mode);
  const rows = [];
  const add = (k, v, unit = '') => { if (v !== null && v !== undefined && v !== '') rows.push(`- ${k}: ${v}${unit ? ` ${unit}` : ''}`); };
  add('Task mode', mode);
  add('Source time', inputs.source?.time);
  add('RPC', inputs.source?.url);
  add('Block', inputs.source?.block);
  if (mode === 'balance') for (const a of inputs.assets || []) { add(`${a.name} balance`, a.balance, a.asset); add(`${a.name} price`, a.priceUsd, 'USD'); }
  if (mode === 'swap') { add('Swap amount', inputs.amount, 'ETH'); add('Spot price', inputs.spot, 'USDC per ETH'); add('Price impact', inputs.priceImpactPct, '%'); add('Protocol fee', inputs.protocolFeePct, '%'); add('Network fee', inputs.networkFeeEth, 'ETH'); }
  if (mode === 'transfer') { add('Chain', inputs.chain); add('maxFeePerGas', inputs.maxFeePerGasGwei, 'gwei'); add('Gas limit per transfer', inputs.gasLimit, 'gas'); add('Starting ETH', inputs.startingEth, 'ETH'); for (const [i, v] of (inputs.transferAmounts || []).entries()) add(`Transfer ${i + 1}`, v, 'ETH'); }
  if (mode === 'fiat') { add('Amount', inputs.amountCad, 'CAD'); add('Bank fee percent', inputs.feePct, '%'); add('Bank fee fixed', inputs.feeFixedCad, 'CAD'); add('USD per CAD', inputs.usdPerCad); add('EUR per CAD', inputs.eurPerCad); }
  return rows.length ? `[MONEY INPUTS — pinned exact prompt values]\n${rows.join('\n')}\n[/MONEY INPUTS]` : '';
}

export { MONEY_RULE_SHORT };
