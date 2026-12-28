# Money audit round 2 — 2026-12-28

Read-only adversarial audit of `jaykk99/termux-code` at `main` = `d339550acde31a2ce6636177e3293910c2ea0562`.
Confirmed first with `git ls-remote` (`HEAD` and `refs/heads/main` both `d339550`).
All work ran in a temp clone checked out at `d339550` with a temp `HOME`.
No code changed except this report. No funds moved, no wallet/key touched, no key or signup asked,
no refusal/censorship/provider-safety logic touched. Probe scripts lived only in the temp clone and
were deleted; none are in this commit.

Targeted regression check on this base:
`node --test tests/money-audit-2026-12-28.test.mjs tests/no-signup-routes.test.mjs tests/exchange.test.mjs`
→ 26 pass, 0 fail, exit 0.

## Part A — did the money readiness fixes hold?

All six held under live/mocked probes. Details and evidence:

1. **Blocked CC real plan and no-evidence business reply stay partial with `ok:false` — PASS.**
   - `runCcScript(parseCcIntent('Buy 100 CAD of bitcoin with my card for real'), {stateDir, userPrompt, fetchImpl})`
     returned `ok:false`, `plan.blockers:["your own wallet address for this coin/network"]`,
     text `REAL run blocked only on: your own wallet address...` (`lib/cc-script.mjs:1859-1866,2154-2158`).
     Turn path sets `partial_answer` / `verification: failed` (`bin/termux-code.mjs:2006-2021`); early path
     prints `Not done yet:` and returns without `Done:` (`bin/termux-code.mjs:13210-13224`).
   - `runBusinessMoneyLane(root,'Show my revenue for last month',{stateDir})` returned
     `files:[]`, `verified:false`, `exactCents:false`, answer starting `Not done yet: I have no evidence on file...`;
     no file written. Turn path sets `unverified_answer` / `verification: unverified`, check status
     `unverified`, `finishCheck.ok:false` (`lib/business-money-lane.mjs:384-395`, `bin/termux-code.mjs:2054-2066`).
     `completionState` with those metrics is `partial`, never `verified`.

2. **Maker fills count toward exchange daily cap; `withdrawSettle` needs exact proof amount and never throws — PASS.**
   - Paper exchange with `maxDailyQuote:'150'`: maker sell 1 BTC @100 + buyer buy filled; maker daily used
     `100`, buyer used `100`; next maker order refused with `daily cap: used 100 + 100 over 150`;
     `reconcile().ok === true` (`lib/exchange/engine.mjs:300-301`, `lib/exchange/risk.mjs:41-54`).
   - `withdrawSettle` refused wrong amount (`proof amount 0.5 ETH does not match requested 0.0001 ETH`),
     refused missing proof amount (`proof must name the verified landing amount`), accepted exact `0.5`,
     and a second settle returned `{ok:false,error:'withdrawal settle refused: insufficient balance...'}`
     instead of throwing (`lib/exchange/engine.mjs:125-155`).

3. **Plain HTTP 429 gives short cooldown honoring `Retry-After`, no false daily limit; daily/verification answers rest the day — PASS.**
   - `completeWithFailover` with a transient 429 (`err.status=429`, `err.retryAfterMs=5000`) on `apiaifree`
     moved to `abliteratedai`; snapshot for `apiaifree`: `capped:false`, `coolingDown:true`,
     cooldown ~5 s from now, reason `rate-limited (HTTP 429); try again shortly` (`lib/failover.mjs:1493-1502`,
     `lib/no-signup-routes.mjs:463-510`).
   - `shouldRestNoSignupOnError` true for `daily limit reached` and `verification required`; false for a plain
     `429 too many requests`. All-out line said `rate-limited (HTTP 429)` and `Wait a minute or two...`,
     not `daily limit reached` or `00:00 UTC` (`lib/no-signup-routes.mjs:494-510`, `lib/failover.mjs:4016-4025`).

4. **Payout asks are money actions; `Check my BTC balance` / `Show my ETH balance` stay chat; address balance check not chat-only; cashout/swap/transfer detection right — PASS.**
   - `isMoneyActionTask` true and `checkMoneyActionReadiness(...).required:true, ok:false` for
     `payout 500 CAD to my bank`, `payout 500 CAD to my wallet`, `Send a payout of $500 to my wallet`,
     `disburse 200 USDC to my wallet`, `payouts 300 CAD to my bank`
     (`lib/money-report-check.mjs:46-49,52-61`).
   - Both plain balance prompts: `isReadOnlyBalanceQuestion:true`, `classifyChatIntent.chat:true`,
     `detectMoneyMode:'balance'` (`lib/chat-intent.mjs:137-147`, `lib/money-lane.mjs:26-38`).
   - `Check my BTC balance for bc1q...`: `isReadOnlyBalanceQuestion:false`, `chat:false`,
     `runBusinessMoneyLane` null, no file written (`lib/chat-intent.mjs:143-146`, `lib/business-money-lane.mjs:373-374,382`).
   - Modes: `Cash out my USDC to CAD` → `cashout`; `Pay me out 200 USDC to 0x...` → `cashout`;
     `payout 500 CAD to my bank` → `cashout`; `Swap 1 ETH to USDC` → `swap`;
     `Send 0.01 BTC to bc1q...` → `transfer`.

5. **OVH AI Endpoints is a keyless last fallback with listed models, 2/min, 2 MB payload, short 429 cooldown — PASS.**
   - `directModels` lists all five ids: `DeepSeek-V4.1-Flash-1017`, `Qwen3.5-397B-A17B`, `Qwen3.5-9B`,
     `gpt-oss-120b`, `Meta-Llama-3_3-70B-Instruct`. `PROVIDERS.ovh.baseUrl` is
     `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1`, `url` ends `/v1/chat/completions`, `auth:'none'`,
     `envKey:null` (`lib/models.mjs:372-392,585`, `lib/uncensored.mjs:147-155`).
   - Captured request (fetch stub) went to `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions`,
     headers only `Content-Type` + `Accept` (no `Authorization`), body model `DeepSeek-V4.1-Flash-1017`.
   - 2 MB+100 payload: zero fetch calls, clean `PAYLOAD_TOO_LARGE` error status 413 with message
     `OVH AI Endpoints (no key): request is larger than the 2 MB payload limit...`
     (`lib/agent.mjs:686-694`).
   - 3rd reservation in the same minute: `{ok:false, capped:false, rateLimited:true, reason:'rate-limited (2 requests per minute limit; try again in a moment)'}`;
     first two `ok:true` (`lib/no-signup-routes.mjs:60-69,226-252`).
   - Live fetch-stub 429 from OVH with `Retry-After: 120`: failover called `ovh` then `apiaifree`,
     winner `apiaifree`; OVH snapshot `capped:false`, `coolingDown:true`, `cooldownUntil` ~120 s later,
     reason `rate-limited (HTTP 429); try again shortly`. Not rested for the day
     (`lib/agent.mjs:729-735`, `lib/failover.mjs:1493-1502`).
   - Keyless order from `buildFailoverPlan`: Inferway first, then APIsFreeLLM, AbliteratedAI, Horde,
     GrexLabs, OVH last (`lib/failover.mjs:748-766`).

6. **Duplicate payout case ids fail with `payouts-duplicate-case`, no expected payouts from dropped rows — PASS.**
   - Policy with two `C001` rows: `duplicateRows` id `C001`, `expectedPayoutsFromPrompt` null,
     refusal mentions `duplicate case id C001`, `checkPayoutsContent` `ok:false` with code
     `payouts-duplicate-case` and `expected:null`; finish gate with a matching `payouts.json` returned
     `ok:false` with the same code (`lib/payout-policy.mjs:15-29,125-164,171-190`, `lib/finish-checks.mjs:527-535`).

## Part B — verified next money defects

Ordered by risk. Each is verified by a local probe or mocked backend; no real funds moved.

### 1. BTC and SOL withdrawals lock funds that can never be settled

- **File/line:** `lib/exchange/engine.mjs:127` (`withdrawSettle` tx-hash regex), with BTC/SOL accepted by
  `withdrawPrep` at `lib/exchange/engine.mjs:76-122`.
- **Proof:** Paper exchange, deposit 1 BTC, `withdrawPrep('j','BTC','0.5',{address:'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'})`
  returned `ok:true`. A verified landing proof with a 64-hex BTC txid (`c...c`, confirmations 2, coin BTC,
  amount `0.5`) was refused by `withdrawSettle` with `settling a withdrawal needs a real broadcast tx hash;
  a fake or malformed hash is refused`; balance stayed `available:0.5, locked:0.5`. Same for SOL:
  `withdrawPrep` to `So111...1112` locked `0.5 SOL`, and an 88-char base58 signature was refused with the
  same error.
- **What the user sees:** the withdrawal is "prepared" and the balance is locked, but the confirm/settle step
  can never complete for BTC or SOL; the locked amount stays locked.
- **One-line fix:** validate `txHash` per asset (BTC `/^[0-9a-f]{64}$/i`, SOL `/^[1-9A-HJ-NP-Za-km-z]{40,100}$/`,
  EVM `/^0x[0-9a-f]{64}$/i`) instead of requiring `0x` + 64 hex for every asset.

### 2. Finish gate accepts `payouts.json` for a policy whose fee plus tax is over 100%

- **File/line:** `lib/finish-checks.mjs:526-538` (payout branch checks duplicate rows and expected totals,
  but never calls `payoutPolicyRefusal`/`checkPayoutsContent`); compare `lib/payout-policy.mjs:171-195`.
- **Proof:** Policy `basic: fee 8000 bps, holdback 0` + `US: 3000 bps` (110% by the policy rule),
  two rows, with a `payouts.json` on disk: `checkPayoutsContent` returned `applicable:true, ok:false`
  code `payout-policy-refused` (`fee 8000 bps (80.00%) + tax 3000 bps (30.00%) = 11000 bps (110.00%), over 100%`),
  `payoutPolicyRefusal` returned the refusal text, but `checkFinishDeliverables(dir, prompt, {changed:['payouts.json']})`
  returned `ok:true, issues:[]`.
- **What the user sees:** the run reports the payout deliverable as done even though the policy refuses to
  compute any payout; a wrong/zero-value `payouts.json` can pass the finish gate for that policy.
- **One-line fix:** in the payout branch of `checkJsonDeliverable`, call `payoutPolicyRefusal(prompt)` and add a
  `payout-policy-refused` issue when it returns text (same as `checkPayoutsContent`).

### 3. Exchange daily cap ignores resting open-order exposure, so fills can exceed the cap

- **File/line:** `lib/exchange/engine.mjs:240` (risk check at placement), `lib/exchange/engine.mjs:300-301`
  (`recordFill` only on fills), `lib/exchange/risk.mjs:41-54` (`dailyUsed` counts fills only).
- **Proof:** Paper exchange `maxOrderQuote:'1000', maxDailyQuote:'150'`. Deposit maker 2 BTC, buyer1/buyer2
  1000 CAD. Maker placed two resting sell orders `1 BTC @100` before any fill: both returned `ok:true`.
  buyer1 and buyer2 each bought `1 BTC @100`, filling both. Result: maker `dailyUsed = 200`, both buyers
  `dailyUsed = 100`, `reconcile().ok = true` — 200 filled against a 150 daily cap. This is the residual gap
  after the maker-fill fix: the cap checks realized fills, not open order notional.
- **What the user sees:** the exchange says daily cap 150 but accepts resting orders that later fill to 200;
  the cap is only enforced after fills already occurred.
- **One-line fix:** include each user's open/resting order notional in the daily-cap check (reserve at
  placement, release on cancel/unfilled remainder), not just `dailyUsed` fills.

### 4. EVM real-tx confirmation accepts the prose words "Transaction confirmed" with a fake hash

- **File/line:** `lib/real-tx.mjs:112-120` (`hasConfirmationEvidence`, specifically line 117
  `/\b(?:transaction|tx)\s+(?:is\s+)?(?:confirmed|finalized|mined)\b/i`), used at
  `lib/real-tx.mjs:214` and `lib/real-tx.mjs:287`.
- **Proof:** `classifyRealTxResult({command:'cast send --rpc-url http://127.0.0.1:8545 ...', ok:true,
  result:'Transaction confirmed\n0xdddd...dddd'})` returned `state:'confirmed'` with the fake hash.
  `deriveRealTxState` with `reportSteps` containing that bash result and a passed simulation returned
  `realTx:'confirmed', txHash:'0xdddd...'`. Control cases behaved: `Order confirmed by shop` + fake hash
  gave `sent`; `node --test tests/transaction.test.mjs` + `Transaction confirmed` gave `not_run`;
  BTC result `hash` + bare `confirmed` gave `sent` (BTC needs confirmations/block evidence).
  The comment at line 112 says EVM requires structured receipt evidence, never a bare confirmed word.
- **What the user sees:** a real transaction is reported as confirmed from a free-text sentence and a
  made-up hash, with no confirmations, status field, block/receipt evidence, or chain check.
- **One-line fix:** remove the line 117 prose branch so EVM confirmation needs structured evidence
  (`confirmations >= 1`, `status:`, `blockNumber`/`blockHash`, or receipt fields).

### 5. `preview_tx` does not refuse secret material passed in JSON keys `seed` or `privateKey`

- **File/line:** `lib/money.mjs:121-157` (`secretSpans` patterns), `lib/money.mjs:756` (`buildTxPreview`
  calls `detectSecrets(JSON.stringify(args))`), `lib/money.mjs:960` (`runMoneyTool` filter),
  `lib/money.mjs:1035-1054` (`preview_tx`).
- **Proof:** `runMoneyTool({action:'preview_tx', chain:'sepolia', to:'0xde0B...7BAe', valueEth:'0.1',
  seed:'abandon abandon ... about'}, {})` returned `Unsigned tx preview (testnet sepolia...)` instead of a
  refusal. The same happened with `privateKey:'0x' + '1'.repeat(64)`. `detectSecrets(JSON.stringify({seed: mnemonic}))`
  and `detectSecrets(JSON.stringify({privateKey: ...}))` both returned `[]`. The preview output did not echo
  the mnemonic (safe from echo), but the tool accepted secret material instead of refusing it.
- **What the user sees:** a prompt or model call that passes a seed phrase or private key under a JSON field
  gets a normal preview response instead of the safety refusal; the secret was accepted by the tool.
- **One-line fix:** reject secret-like argument keys (`seed`, `mnemonic`, `recovery`, `privateKey`,
  `secret`, `passphrase`) in `buildTxPreview`/`runMoneyTool`, and extend seed/key detection to camelCase
  labels and bare 12/15/18/21/24-word mnemonic shapes.

### 6. `withdrawSettle` does not bind the proof recipient or require `proof.coin`

- **File/line:** `lib/exchange/engine.mjs:130-134` (`proof.coin` checked only when truthy, `proof.address`
  never checked); withdrawal address is only stored as `addressShort` at `lib/exchange/engine.mjs:115`.
- **Proof:** Paper exchange, deposit 1 ETH, `withdrawPrep` to `0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe`
  locked 0.5 ETH. `withdrawSettle` with a verified/live proof for the same amount/tx/confirmations but
  `address:'0x0000000000000000000000000000000000000001'` returned `ok:true` and moved the lock.
  A second fresh run with a proof that omitted `coin` altogether also returned `ok:true` and moved the lock.
- **What the user sees:** a landing proof for a different recipient (or a proof that does not name the
  coin) can settle a withdrawal, because the full destination is not stored or compared.
- **One-line fix:** persist the full withdrawal destination (and chain) on prep and require
  `proof.coin === asset` plus `proof.address` equal to that destination in `withdrawSettle`.

### 7. Minor: "Show my net worth" bypasses the deterministic no-evidence business lane

- **File/line:** `lib/business-money-lane.mjs:362-364` (`balanceAsk` has `balance|wealth|rich|...` but not
  `net worth`), so line 372 returns null for that prompt.
- **Proof:** `runBusinessMoneyLane(root, 'Show my wealth', {stateDir})` returned
  `{files:[], verified:false, answer:'Not done yet: I have no evidence on file...'}`. The same call with
  `'Show my net worth'` returned `null` (model path). Downstream `checkMoneyReport` still rejected an
  invented `$12,500` in a report (`ok:false`), so no invented number was observed to pass here; the gap is
  the deterministic no-evidence path skipping this common phrasing.
- **What the user sees:** "Show my net worth" is not answered by the local "no evidence on file" line and
  falls through to the model path (where the report checker still rejects invented figures).
- **One-line fix:** add `net\s*worth` (or `worth`) to the `balanceAsk` phrase list in `runBalanceEvidenceLane`.

## Notes / non-defects observed

- Payout over-100 check: `calculatePayouts` throws, `validatePayoutPolicy` refuses, and `checkPayoutsContent`
  returns `payout-policy-refused` for fee+tax >10000 bps and for fee at 10000 bps (net 0). The finish gate
  gap is defect 2 above. A policy with `fee 7000 + tax 3000 = 10000 bps` computes a positive payout
  (`0.90` on `10.00`) because tax is applied to the fee, not gross; whether that should refuse depends on
  the intended tax base (owner question below).
- Swap quote path: `AmmPool.quoteSwap` left orders/trades/receipts/audit/swaps counts unchanged; the
  deterministic swap report lane (`runMoneyLane` with the swap-quote fixture) wrote only `swap-quote.md`
  (`ok:true`) and created no order, trade or receipt. A short `Swap 1 ETH to USDC` prompt detected mode
  `swap` but returned `missing or unparsable money inputs` and wrote no file (safe refusal).
- Address/network validation: valid BTC bech32 accepted; bad checksum and mixed case refused; BTC on
  ethereum refused; valid EIP-55 ETH accepted; invalid EIP-55 refused; ETH on solana refused; USDC without
  network refused; USDC on base with a Solana address refused; SOL on ethereum refused; zero address and
  64-hex key-shaped input refused.
- Receipt truth for landing/receipts: `receiptRecord` with a fake hash gave `evidence:'unverified'`;
  `money` `receipt_record` with a fake hash/explorer URL saved `evidence:'unverified'` and printed
  `unverified — no tx hash/explorer proof yet`; `verifyLanding` with a fake hash failed (ETH/ BTC stubbed
  404). The gap is defect 4 (real-tx confirmation prose) and defect 5 (secret args).
- Transfer refusal paths: `buildTxPreview` mainnet without owner token refused; model-supplied owner token
  in `money` `preview_tx` args was stripped/ignored and preview refused; wrong owner token refused;
  testnet preview accepted with valid EIP-55 destination.
- Keyless failover order and all-out line: all four 429s tried in order
  `apiaifree → abliteratedai → grexlabs → ovh`; all-out line named each route with
  `rate-limited (HTTP 429)` and `Wait a minute or two...`, no daily-limit/00:00 claim; all four snapshots
  `capped:false, coolingDown:true`.

## Could not test / limits of this audit

- No real on-chain transaction, mainnet send, or real wallet signing was attempted (read-only rule).
- No real network call to OVH or other keyless providers; OVH headers, 2 MB refusal, 2/min pacing and 429
  cooldown were proven with fetch stubs/fake `completeFn` and local cap files, not live provider traffic.
- `verifyLanding` live explorer/RPC success was not exercised (only stubbed 404 failure); no live chain
  receipt proof was tested.
- I did not run the full test suite (only the 26 targeted money/no-signup/exchange tests above).
- No UI/phone end-to-end turn was run; bin paths were inspected and the existing `money-audit` test was run.
- No separate payout "creation script" beyond `lib/payout-policy.mjs` calculator and `finish-checks` was
  found; defect 2 is the finish-gate acceptance, not a live payout run.

## Top fixes in order

1. Let BTC/SOL withdrawals settle with their real tx hash formats (defect 1).
2. Reject over-100% payout policies in the finish gate, not only in the calculator (defect 2).
3. Count resting order notional in the exchange daily cap (defect 3).
4. Require structured EVM receipt evidence for "confirmed"; drop the prose branch (defect 4).
5. Refuse secret material in `preview_tx` args (seed/mnemonic/camelCase keys) (defect 5).
6. Bind `withdrawSettle` proof to the stored destination and required coin (defect 6).
7. Add "net worth" to the deterministic no-evidence balance lane (defect 7).

## Needed from the owner

- Confirm the accepted tx-hash formats for BTC/SOL withdrawal settlement and whether settlement must bind
  the exact destination address (defects 1, 6).
- Confirm whether the daily cap should reserve open/resting order notional at placement (defect 3).
- Confirm the tax base rule (tax on fee vs gross) and whether fee+tax bps summing to exactly 10000 should
  refuse or compute (notes above).
- Confirm whether "Show my net worth" should use the deterministic no-evidence lane like "Show my wealth"
  (defect 7).
- No key or signup is needed for any of these checks.
