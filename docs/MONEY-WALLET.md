# Money & wallet playbook (card-to-crypto, real funds)

Legit only: the owner's own card, own wallet, providers used inside
their rules and the law. "Low key" = private routing (proxy/Tor
posture, no needless identity exposure to third parties), never
evading KYC/AML, provider limits, or law. Implementation:
`lib/money.mjs` (prompt rules, turn-start note, `money` tool).

## Hard lines

- Never ask for, accept, store, log or print a card number, seed
  phrase or private key. If offered: refuse to record it, don't
  repeat it, redirect — card details only into the provider's own
  checkout; signing only in the owner's wallet app/hardware.
  termux-code produces unsigned transactions, previews, instructions.
- Anything pasted into a chat is treated as exposed: seed/key →
  move funds to a fresh wallet generated inside the wallet app;
  card → watch statements, ask issuer about replacement.
- Own funds only. No stolen cards, no KYC/AML evasion, no mixers or
  laundering, no bypassing provider limits. Recon on other people's
  contracts is detection-only; nothing pulls funds from anyone.
- Wallet generation happens inside the wallet app/hardware, never in
  this process. Here: watch-only from the public address.

## Card-to-crypto: research first, fee math before any buy

Candidates to check live (not recommendations; availability, fees
and limits change): MoonPay, Transak, Ramp, Coinbase, Kraken;
Canada: Newton, Shakepay, Bitbuy. For each, from the provider's own
pages (web_search → fetch_url, cite source URL + time read):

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

Delivery safety: `money validate_address` the destination (EIP-55
checksum, first/last characters), confirm the chain matches the
coin (wrong-chain sends can be unrecoverable), small test buy first
on a new provider/destination.

## Wallets and transfers

- Generate in the wallet app/hardware; back the seed up offline
  (paper/metal), never in a file, photo or chat. Watch-only here:
  `money check_address` (read-only JSON-RPC balance/nonce/gas,
  source + time labelled; read methods only, no send path exists).
- Code that moves funds defaults to testnet (Sepolia etc.).
  Mainnet requires the owner's explicit confirmation naming amount,
  chain and destination (`mainnetConfirm: "MAINNET"` in
  `money preview_tx`).
- Preview before signing, always: value + gas ceiling + worst-case
  total, decoded calldata. Unlimited ERC-20 approvals are flagged:
  cap the amount to the trade or revoke right after. Unknown
  contract calls get verified against the official source first.
- Gas/fee estimation from a live source at a named time; a preview
  with no gas price says so instead of understating cost.
- Scam checks: contract/destination addresses from the official
  source only, no support-DM/airdrop links, a too-good rate means a
  fake site, small test amount first on a new destination.
- Money math in reports is exact (BigInt decimal): amounts, fees,
  slippage/rate, total vs received. Simulated numbers are never
  presented as real; live quotes carry source + time.
