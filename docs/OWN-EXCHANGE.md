# Own exchange + own CC-to-crypto script

J's own exchange software and his own card-to-crypto automation,
built into termux-code. Paper/testnet first, own wallet only. This
is not a public custodial exchange and does not operate one: no
public custody, no other people's funds, no KYC/AML evasion. A card
purchase always has a counterparty (exchange, processor, or P2P
seller); the script automates that leg, it cannot mint crypto from
a card.

## Modules

- `lib/exchange/orderbook.mjs` — price-time priority matching,
  limit/market, IOC/FOK, partial fills, cancel, depth/spread/VWAP,
  maker/taker bps, self-trade prevention.
- `lib/exchange/ledger.mjs` — double-entry journal; every entry
  sums to zero per asset; balances derived, never stored; protected
  accounts cannot go negative.
- `lib/exchange/amm.mjs` — constant-product pool, exact quote/swap,
  price impact, slippage floor, liquidity shares.
- `lib/exchange/escrow.mjs` — P2P escrow: fund, paid-claimed,
  release, dispute/resolve, timeout refund.
- `lib/exchange/risk.mjs` — per-order/daily caps, price band vs
  live reference, swap impact cap, kill switch.
- `lib/exchange/audit.mjs` — hash-chained append-only audit log;
  secret-shaped fields redacted on entry.
- `lib/exchange/engine.mjs` — facade: deposit credit (paper
  labelled; testnet needs tx proof), withdraw lock + unsigned
  preview, order lock/settle/fees, AMM, escrow settlement, live
  price feed, dashboard, persistence (journal is truth).
- `lib/cc-script.mjs` — the CC script state machine: quote all
  routes exact-received, pick route (direct-wallet preference inside
  tolerance), prepare order, checkout fields on the lookalike-checked
  official domain, owner-tap steps (3DS/KYC/confirm/signing),
  landing verification by tx hash/address (BTC mempool.space, SOL
  RPC, EVM RPC receipt+balance), swap leg, checkpoint/resume,
  receipts log. Dry-run default. Card pulled from the vault only when J
  asks (his data; masked on display, last 4 only); never in
  checkpoint/receipt/log/git.

## Commands

```sh
node scripts/cc-crypto.mjs run --coin BTC --pay 100 --address bc1...
node scripts/cc-crypto.mjs run --coin ETH --pay 100 --address 0x... --network ethereum --swap-to SOL
node scripts/cc-crypto.mjs verify --coin BTC --address bc1... --tx <hash>
node scripts/exchange.mjs demo
node scripts/exchange.mjs prices
```

In chat, the money tool: `cc_run`, `cc_verify`, `exchange_demo`,
plus `cc_compare`/`cc_plan` from the fast path.

## Automated vs J's tap

Prepared for J's tap: live quotes, exact math, route pick, order
preparation, official-domain check, field checklist, quote read-back
tolerance, landing verification, receipts, paper/testnet exchange
trading. No browser driver opens, drives or fills checkout (not
live-proven, never claimed).
J's tap: open the official domain and fill coin/amount/address/card,
3DS/bank approval, KYC identity steps, final checkout confirm,
wallet signing. No CAPTCHA or bank-security bypass, no
provider-limit bypass, no stolen cards, no mixers.
