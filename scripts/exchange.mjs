#!/usr/bin/env node
// Own-exchange CLI (paper/testnet, own funds only).
//   node scripts/exchange.mjs demo          full paper flow, timed
//   node scripts/exchange.mjs prices        live reference prices
//   node scripts/exchange.mjs swap-quote --pair ETH/CAD --side buy --amount 100
import { Exchange } from '../lib/exchange/engine.mjs';

const args = process.argv.slice(2);
const cmd = args[0] || 'demo';
const flag = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? true) : fallback;
};

const ex = new Exchange({ mode: 'paper' });

if (cmd === 'prices') {
  const out = await ex.refreshPrices(['BTC', 'ETH', 'SOL']);
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
} else if (cmd === 'swap-quote') {
  const pair = flag('pair', 'ETH/CAD');
  ex.deposit('j', 'ETH', '10');
  ex.deposit('j', 'CAD', '50000');
  console.log(JSON.stringify(ex.addLiquidity('j', pair, '5', '11000'), null, 2));
  console.log(JSON.stringify(ex.pool(pair).quote(flag('side', 'buy'), flag('amount', '100')), (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
} else if (cmd === 'demo') {
  const started = Date.now();
  const live = await ex.refreshPrices(['BTC', 'ETH', 'SOL']);
  console.log('live prices:', live.ok ? JSON.stringify(live.prices) : live.error, `(${live.source || ''} ${live.fetchedAt || ''})`);
  if (!live.ok || !(live.prices?.BTC?.cad > 0)) { console.error('paper demo refused: live BTC price unavailable; no stale fallback price used'); process.exit(1); }
  const btc = live.prices.BTC.cad;
  ex.deposit('j', 'CAD', '10000');
  ex.deposit('maker', 'BTC', '1');
  ex.deposit('maker', 'CAD', '10000');
  console.log('maker ask:', JSON.stringify(ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '0.05', price: String(Math.round(btc * 1.001)) }).order));
  const buy = ex.placeOrder('j', 'BTC/CAD', { side: 'buy', type: 'market', quoteBudget: '100' });
  console.log('market buy $100:', JSON.stringify({ order: buy.order, trades: buy.trades, balances: buy.balances }, null, 2));
  ex.deposit('j', 'ETH', '10');
  console.log('pool:', JSON.stringify(ex.addLiquidity('j', 'ETH/CAD', '5', '5000').pool));
  const swap = ex.swap('j', 'ETH/CAD', 'buy', '100');
  console.log('amm swap $100 -> ETH:', JSON.stringify({ amountOut: swap.amountOut, fee: swap.fee, impact: swap.priceImpactPct, balances: swap.balances }, null, 2));
  const esc = ex.escrowCreate({ seller: 'maker', buyer: 'j', asset: 'BTC', amount: '0.001', fiatAmount: '100', rail: 'card' });
  console.log('escrow:', JSON.stringify(esc.escrow));
  console.log('escrow paid:', JSON.stringify(ex.escrowPaid(esc.escrow.id, 'j').escrow.state));
  console.log('escrow released:', JSON.stringify(ex.escrowRelease(esc.escrow.id, 'maker').balances));
  console.log('dashboard:', JSON.stringify(ex.dashboard('j'), null, 2));
  console.log(`demo elapsed ${Date.now() - started}ms · paper mode, no real funds moved`);
} else {
  console.error('usage: exchange.mjs demo|prices|swap-quote');
  process.exit(2);
}
