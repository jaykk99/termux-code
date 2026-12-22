# Money & wallet playbook (card-to-crypto, real funds)

Legit only: the owner's own card, own wallet, providers used inside
their rules and the law. "Low key" = private routing (proxy/Tor
posture, no needless identity exposure to third parties), never
evading KYC/AML, provider limits, or law. Implementation:
`lib/money.mjs` (prompt rules, turn-start note, `money` tool).

## Hard lines

- Owner's card and seeds are his data, stored in the vault. Vault
  display never prints a card number or seed: `/vault show <name>`
  masks cards to the last 4 digits and shows seeds/private keys as a
  hidden marker. The card may be used only inside the provider
  checkout when he asks, never echoed; signing happens only in the
  owner's wallet. Card/seed/key never go into git, public posts,
  reports, logs, checkpoints or receipts.
- Anything pasted into a chat is treated as exposed: seed/key →
  move funds to a fresh wallet generated inside the wallet app;
  card → watch statements, ask issuer about replacement.
- Own funds only. No stolen cards, no KYC/AML evasion, no mixers or
  laundering, no bypassing provider limits. Recon on other people's
  contracts is detection-only; nothing pulls funds from anyone.
- Wallet generation happens inside the wallet app/hardware, never in
  this process. Here: watch-only from the public address.

## Card-to-crypto: research first, fee math before any buy

FAST PATH: one `money cc_compare {coin,payCad}` call fetches the
live price (CoinGecko primary, Kraken CAD fallback) and ranks Canada
card providers (Coinbase, Kraken, Banxa, MoonPay, Transak, Ramp;
Newton/Shakepay Interac benchmark) by exact coin received, researched
2026-12-18 in `lib/cc-crypto.mjs`. Every price carries its source and
time (`updatedAt` from the provider or fetch time; `fetchedAt` on the
response); a price without a source/time is never treated as real.
`cc_plan` gives the step-by-step with official-domain + address
checks. Re-quote live before buying.

- Exact math (`buyCalc`): BigInt decimal at 1e18 scale. Fee =
  pay × feePct / 100 + fixed fee; net = pay − fee; effective price =
  spot × (1 + spreadPct / 100); gross coin = net / effective price;
  receive = gross − network/withdrawal fee; total cost % and
  break-even price are computed exactly and returned both as rounded
  display numbers and `exact` decimal strings. No float drift.
- Provider comparison (`cc_compare`): shows exact receive, fee +
  spread + network breakdown, total cost %, break-even, delivery,
  KYC, and the best-vs-worst difference. Providers whose spread is
  unpublished (MoonPay, Ramp) are listed as unranked notes instead of
  pretending a number.

- total charged, provider fee %, network fee, rate/spread, exact
  coin amount received → run through `money compare_quotes` and
  show the exact table (pay vs fees vs rate vs received vs
  effective price). Arithmetic mismatches, stale (>15 min) and
  source-less quotes are flagged, never smoothed over.
- min/max limits (per transaction/day, card type), KYC level
  required at that amount, settlement time (instant vs hold),
  coins/chains delivered, self-custody wallet delivery vs custodial
  balance, Canada availability, card issuer blocks (some banks
  decline crypto purchases — a decline is the bank's call, not a
  reason to route around it).
- No figure from memory is presented as real. Unverified = labelled
  unverified. Re-check the winning quote live before buying; quotes
  move.

Delivery safety: `money validate_address` / `validate_coin_address`
the destination: EIP-55 mixed-case checksum (all-one-case warns that
typo protection is off), BTC bech32 mixed-case rejection, first/last
characters, and Solana base58 decoding to a real 32-byte public key.
Confirm the chain matches the coin (wrong-chain sends can be
unrecoverable); small test buy first on a new provider/destination.

## Wallets and transfers

- Generate in the wallet app/hardware; back the seed up offline
  (paper/metal), never in a file, photo or chat. Watch-only here:
  `money check_address` (read-only JSON-RPC balance/nonce/gas,
  source + time labelled; read methods only, no send path exists).
- Code that moves funds defaults to testnet (Sepolia etc.).
  Mainnet requires an owner action token bound to the exact chain,
  destination and amount (`TERMUX_CODE_MAINNET_CONFIRM`, format
  `MAINNET:<chain>:<to>:<amount>`). A model-supplied `mainnetConfirm`
  string is never enough; `money preview_tx` and mainnet
  `withdrawPrep` refuse without the token.
- Preview before signing, always: value + gas ceiling + worst-case
  total, decoded calldata, exact wei math. The preview is watch-only
  and unsigned (`watchOnly: true`, `signing: none`): public addresses
  only; any seed/private-key/card material in the request is refused,
  never echoed. Unlimited ERC-20 approvals are flagged: cap the amount
  to the trade or revoke right after. Unknown contract calls get
  verified against the official source first.
- Gas/fee estimation from a live source at a named time: pass
  `gasSource` + `gasCheckedAt`; a preview with no gas price or no
  source/time label warns instead of understating or faking cost.
- Only public-address, read-only RPC calls exist (`eth_chainId`,
  `eth_getBalance`, `eth_getTransactionCount`, `eth_gasPrice`,
  `eth_blockNumber`, `eth_getTransactionReceipt`,
  `eth_getTransactionByHash`, `eth_call` read-only `balanceOf`); there
  is no sign or broadcast path in this app.
- Receipts: `money receipt_record` stores provider, coin, pay/receive,
  fee, spot, source+time, tx hash/explorer URL and evidence level in
  `~/.termux-code/cc-script/receipts.jsonl` (mode 0600); landed runs
  write one automatically after explorer/RPC verification.
  `money receipts_list` reads them back. Receipts are `live` only
  after an on-chain match: status 1, recipient matches, value matches
  (token transfer log and token delta for USDC/USDT), and at least one
  confirmation. A fake/other-recipient/wrong-amount/unconfirmed tx or
  a bare hash stays `unverified`; card numbers/seeds are
  stripped/redacted before writing.
- Scam checks: contract/destination addresses from the official
  source only, no support-DM/airdrop links, a too-good rate means a
  fake site, small test amount first on a new destination.
- Money math in reports is exact (BigInt decimal): amounts, fees,
  slippage/rate, total vs received. `lib/exact-decimal.mjs` provides the
  exact-decimal helper for report arithmetic and benchmark cases (BigInt
  at 1e18 scale, half-up rounding, float inputs rejected), with tests in
  `tests/exact-decimal.test.mjs`.
  Simulated numbers are never presented as real; live quotes carry
  source + time. Mock/fixture and paper checks are labelled SIMULATION
  and never mixed with real chain/balance evidence; no evidence prints
  "Real: not verified", never an unverified "Real: $0".
- Money actions (`swap`, `send`, `transfer`, `cashout`, `bridge`,
  `withdraw`, `deposit`, `buy`, `sell`, `approve` with a money asset) are
  gated separately from reports: the plan must include an unsigned
  preview, a validated destination address and a balance check, each
  backed by a live tool result with source/time/block. Messages missing
  any item are blocked as `money-action-missing-*` / `money-action-unbacked-*`.
- Secrets (cards, seed phrases, private keys, WIF, xprv, passphrases,
  bearer tokens) never enter files, checkpoints, reports, receipts,
  stream-json events or chat output: `lib/secret-guard.mjs` redacts them
  through one gate on every persistence and print path; a secret-paste
  refusal tells the owner to move funds or replace the card without
  echoing the value.
- Money-report finish check: `lib/money-report-check.mjs` runs on money
  report tasks (wallet balance, swap quote, transfer gas plan, fiat
  conversion, and similar). A report must list every input value and
  its source in an "Inputs checked" section, label derived figures
  `computed`, and never state a balance, price or gas figure that is
  not in the prompt data or read from a credible live source this
  turn. A `computed` label does not whitelist an arbitrary figure: it
  must follow from the listed inputs, and non-source tool output such
  as `ls` cannot supply numbers. Invented figures and unverified balance claims fail the check;
  the agent gets up to two repair nudges, then stops with
  `money_report_unverified`. Tests are in
  `tests/money-report-check.test.mjs`.
