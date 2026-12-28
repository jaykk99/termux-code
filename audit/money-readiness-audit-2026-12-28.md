# Money readiness audit — 2026-12-28

Read-only audit of `jaykk99/termux-code` at `main` = `400166b8f11873a9c67fe7078588aa54d864f88f`.
No code changed, no real transaction sent, no wallet or key touched, no key asked.
All probes ran locally: mocked fetch or the paper `Exchange`. Probe scripts were deleted before commit.

Checked areas: wallet create/import, balance questions, receive/send, swap quote and
execution, payout/cashout, payout policy and limits, fees/tax, real-tx scripts, money
steps in tasks, finish checks around money, and the no-signup route layer
(`lib/no-signup-routes.mjs`, `benchmarks/no-signup-routes-2026-12-27.md`).

Tests that pass on this base:
`node --test tests/no-signup-routes.test.mjs tests/money-lane.test.mjs tests/audit-2026-12-27-truth-money.test.mjs tests/answers-audit-2026-12-27.test.mjs` → 45 pass.
`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test tests/money.test.mjs tests/money-report-check.test.mjs tests/business-money-lane.test.mjs tests/chat-intent.test.mjs tests/cc-script.test.mjs tests/cc-real-mode.test.mjs tests/exchange.test.mjs tests/silent-stop-real-tx.test.mjs tests/finish-checks.test.mjs tests/audit-447.test.mjs tests/audit-487-money.test.mjs` → 117 pass.

## Findings (ordered by risk)

### 1. A blocked CC real plan is reported as a verified answer

- Prompt: `Buy 100 CAD of bitcoin with my card for real` (no wallet address given).
- Where: `lib/cc-script.mjs:1862-1866` (adds blockers), `lib/cc-script.mjs:1896` (marks `owner-tap` blocked), `lib/cc-script.mjs:2150-2154` (returns `ok: true` whenever a route is priced, even with blockers); consumed at `bin/termux-code.mjs:2002-2030` (`stopReason = out.ok ? 'verified_answer' : 'partial_answer'`, `verification = 'passed'`, lane `cc-script`).
- What breaks: the run says `ok: true` and the finish state becomes `verified` while the plan is blocked on the missing address and only the quote step is done. This breaks "a money step is done only from its real check result" and "a failed money step never reports success".
- Repro (no funds, mocked price fetch): `runCcScript(parseCcIntent('Buy 100 CAD of bitcoin with my card for real'), { stateDir: tmp, userPrompt, fetchImpl: mockFetch })` returned `ok=true`, `blockers=['your own wallet address for this coin/network']`, steps `quote:done,pick-route:done,prepare-order:pending,checkout:pending,owner-tap:blocked,...`. Passing `stopReason: out.ok ? 'verified_answer' : 'partial_answer'` and `deterministicLane: 'cc-script'` into `completionState` returned `{state:'verified', label:'Verified — independent check passed: cc script deterministic quote/landing verify'}`.
- Smallest safe fix: in `runCcScript`, return `ok: false` when `plan.blockers?.length > 0` (and for verify runs when `landing?.verified !== true`), while keeping `text` as the exact blocker message. In `bin/termux-code.mjs`, require `out.ok && !out.plan?.blockers?.length` before `verified_answer` / `passed`.

### 2. A no-evidence business-lane reply is marked verified and gets an ok finish check

- Prompt: `Show my revenue for last month` (not chat, no files on disk).
- Where: `lib/business-money-lane.mjs:385-394` returns `{ files: [], answer: 'Not done yet: ...' }` with no `verified`/`exactCents`; `bin/termux-code.mjs:2051-2058` treats `out.verified !== false` as `verified_answer` and `passed`, sets `summaryChecks` `'exact-cents re-read verify'` to `passed`, and sets `metrics.finishCheck = { ok: true }`.
- What breaks: an answer that explicitly says "Not done yet" and computed nothing is recorded as a verified answer with a passed check. This breaks "a money step is done only from its real check result".
- Repro: run `runBusinessMoneyLane(tmp, 'Show my revenue for last month')` → `{files: [], verified: undefined, exactCents: undefined, answer: 'Not done yet: ...'}`. Feed `stopReason: verified_answer`, `verification: passed`, `deterministicLane: 'business-money'`, `summaryChecks: [{command:'exact-cents re-read verify', status:'passed'}]`, `finishCheck: {ok:true}` into `completionState` → `{state:'verified', label:'Verified — deterministic finish gate passed'}`.
- Smallest safe fix: return `{ files: [], verified: false, exactCents: false, answer }` from the conversational branch at `lib/business-money-lane.mjs:385-394`; in `bin/termux-code.mjs:2051-2058` do not set `verified_answer`, passed checks or `finishCheck.ok` when `out.files` is empty or `out.verified !== true`.

### 3. Exchange maker fills bypass the daily quote cap

- Prompt: paper-exchange order flow `placeOrder` (limit sell then market/limit buy). No real funds.
- Where: `lib/exchange/engine.mjs:286` records only `this.risk.recordFill(t.takerUser, quote)`; `lib/exchange/risk.mjs:51` is the daily notional counter used by `checkOrder` against `maxDailyQuote`.
- What breaks: a resting limit order filled by another user's taker order is counted only against the taker. The maker can fill any quote volume beyond `maxDailyQuote`. In a risk-limited exchange this removes the per-user daily cap for makers.
- Repro (paper): `new Exchange({ mode:'paper', risk:{ maxOrderQuote:'1000', maxDailyQuote:'150' } })`, deposit BTC to `maker` and CAD to `buyer`. `maker` limit-sell 1 BTC @100, `buyer` limit-buy 1 BTC @100, then `maker` limit-sell 1 BTC @100 again and `buyer` limit-buy 1 BTC @100. Result: both trades settle (`reconcile() === true`), total volume 200 over the 150 cap, `maker dailyUsed === 0n`, `buyer dailyUsed` capped after the first buy only. A second buyer order was refused by the cap (`daily cap: used 100 + 100 over 150`), so the cap is enforced for takers only.
- Smallest safe fix: in the trade loop call `recordFill` for the maker too, e.g. `this.risk.recordFill(t.makerUser, quote); if (t.makerUser !== t.takerUser) this.risk.recordFill(t.takerUser, quote);` (and check the cap against maker fills on placement if the cap must stop rests).

### 4. `withdrawSettle` does not bind the settled amount to the verified landing amount

- Prompt: settle a withdrawal with a landing proof. No real funds (paper exchange).
- Where: `lib/exchange/engine.mjs:125-142` checks tx hash, `verified`, `evidence`, `coin` and confirmations, but never compares `proof.amount` / `proof.actualAmount` with `amount`; it then transfers from `locked(user, a)` without catching ledger errors.
- What breaks: a proof that verified a different amount can settle any requested amount. Repro: `withdrawPrep('j','BTC','0.5', ...)` locks 0.5 BTC; `withdrawSettle('j','BTC','0.0001', { txHash, landing:{verified:true,evidence:'live',txHash,confirmations:2,coin:'BTC',amount:'0.5'} })` returned `ok:true` and left `{available:'0.5', locked:'0.4999'}` — 0.4999 BTC stays locked for a settled withdrawal. A second settle of 0.5 threw an uncaught `insufficient balance in user:j:BTC:locked` from `lib/exchange/ledger.mjs:72` instead of returning `{ok:false,error}`.
- Smallest safe fix: require the proof amount (`proof.amount ?? proof.actualAmount`) to exist and equal `amount` as exact decimals before transfer; wrap the ledger transfer in try/catch and return `{ok:false,error}` on insufficient locked balance.

### 5. No-signup HTTP 429 rests the route for the rest of the UTC day and reports a false daily limit

- Prompt: any chat turn that hits a transient 429 on a no-signup route (e.g. GrexLabs 60/min pacing or APIsFreeLLM 1 req/sec pacing).
- Where: `lib/no-signup-routes.mjs:405-419` (`shouldRestNoSignupOnError` returns true for any `429`, `rate limit`, `quota`, etc. except Grex `per minute` text), `lib/no-signup-routes.mjs:421-436` (`providerRestReason` always says `daily limit reached ... resets 00:00 UTC`), `lib/failover.mjs:1489-1501` (`applyNoSignupRestForError` marks the route capped for the whole UTC day), `lib/no-signup-routes.mjs:303-330` (`noSignupFailureReason` then prints the daily request limit as the reason).
- What breaks: one transient 429 burns a full day of a route. APIsFreeLLM (`dailyRequests: 10000`) is marked capped after one request; GrexLabs (`100/day`) the same unless the error text says "minute". The all-out line then lies about the cause and the limit: it says "daily limit reached (10,000 requests/day; resets 00:00 UTC)" after request 1.
- Repro: `completeWithFailover` with a fake 429 for `grexlabs` or `apiaifree` (no network needed). After 1 request the caps snapshot was `{requests:1, capped:true, reason:'daily limit reached (HTTP 429); resets 00:00 UTC'}` for both. The resulting all-out line was: `All free routes are out right now: APIsFreeLLM (free-ai) — daily limit reached (10,000 requests/day; resets 00:00 UTC); AbliteratedAI (...) — daily limit reached (20 requests/day; resets 00:00 UTC); GrexLabs (zhipu/glm-5.3:free) — Cloudflare challenge page (route blocked).`
- Smallest safe fix: in `shouldRestNoSignupOnError`, rest until 00:00 UTC only for explicit daily/verification/credit/budget errors; for plain HTTP 429 use a short cooldown (at least `Retry-After` if present, else the route's per-minute window) and never mark `capped` for the day. Keep `providerRestReason` distinct for "rate-limited" vs "daily limit reached". Keep Cloudflare as a blocked-route failure, not a daily cap (already true: `lib/no-signup-routes.mjs:408`).

### 6. Payout asks are not detected as money actions, so the money readiness gate is skipped

- Prompt: `payout 500 CAD to my bank` (also `payouts`, `disburse`).
- Where: `lib/money-report-check.mjs:46` (`ACTION_RE`) and `lib/money-report-check.mjs:49` (`FINANCE_ACTION_RE`) list swap/send/transfer/cashout/withdraw/pay but not `payout`/`disburse`; `isMoneyActionTask` at `lib/money-report-check.mjs:54-62`; `checkMoneyActionReadiness` returns `{ok:true, required:false}` at `lib/money-report-check.mjs:68`.
- What breaks: the standing rule "the money lane runs only for a real transaction, swap or payout ask" is not met for a plain payout ask. `cash out` is in the regex, `cashout` is in the regex, `payout` is not. (`Send a payout of $500 to my wallet` only matches because of `send`.)
- Repro: `isMoneyActionTask('payout 500 CAD to my bank') === false`, `isMoneyReportTask(...) === false`, `detectMoneyMode(...) === 'unknown'`, `checkMoneyActionReadiness({prompt, report:'done', sources:''}).required === false`. By contrast `isMoneyActionTask('Send 0.01 BTC to ...') === true`.
- Smallest safe fix: add `payout|payouts|disburse` to `ACTION_RE` and `FINANCE_ACTION_RE` (and the `\s+\d` amount branch), with tests for the bank and wallet payout forms.

### 7. Plain balance questions fail the chat check

- Prompt: `Check my BTC balance`, `Show my ETH balance`.
- Where: `lib/chat-intent.mjs:137-144` (`balanceShape` has `check my (wallet )?balance`, but not a coin symbol between `my` and `balance`, and `show` is not covered); `classifyChatIntent` at `lib/chat-intent.mjs:159-160`.
- What breaks: these plain read-only questions return `{chat:false}` (`work opening` / `not plain chat`). They then enter the money-report gate (`lib/money-report-check.mjs` `isMoneyReportTask` true, `shouldRunMoneyLane` true), `runMoneyLane` returns `{ok:false, issue:'missing or unparsable money inputs'}` (`lib/money-lane.mjs:279`), and the turn falls into the full task/model path. This breaks "plain balance and money questions stay as chat".
- Repro: `classifyChatIntent('Check my BTC balance')` → `{chat:false, reason:'work opening'}`; `classifyChatIntent('Show my ETH balance')` → `{chat:false, reason:'not plain chat'}`; `isReadOnlyBalanceQuestion` false for both, while `What's my ETH balance?`, `How much ETH do I have?`, `what is my wallet balance`, `How much USDC is in my wallet?` are chat true (`read-only balance question`).
- Smallest safe fix: extend `balanceShape` to allow an optional asset word after `my`: `(?:my|our)\s+(?:(?:wallet|account|bank|portfolio)\s+)?(?:(?:ETH|BTC|SOL|USDC|USDT|DAI|bitcoin|ethereum|solana|crypto|cash|money|coins?|tokens?)\s+)?(?:balance|balances|holdings|funds)\b`, and allow `(?:check|show|view|see|tell me)\b[^.\n]{0,25}\b(?:balance|holdings|funds)\b`.

### 8. `detectMoneyMode` misclassifies cashout prompts and has a dead swap branch

- Prompt: `Cash out my USDC to CAD`; `Pay me out 200 USDC to 0x...`.
- Where: `lib/money-lane.mjs:26-37`. Line 33 `if (kind === 'swap') return 'swap'` is unreachable because `detectMoneyTask` (`lib/money.mjs:208-217`) returns only `cc-to-crypto`, `wallet`, `transfer` or null. Lines 34-35 map `wallet` (and unrecognized) to `balance`. `Cash out my USDC to CAD` and `Pay me out 200 USDC to 0x...` both return `detectMoneyTask` kind `wallet`, so mode is `balance` instead of a cashout/transfer mode.
- What breaks: a cashout/transfer prompt is sent to the balance-report lane (`extractMoneyInputs` expects balance-report inputs), fails as `missing or unparsable money inputs`, and does not get a cashout-appropriate lane path. Verified: `detectMoneyMode('Cash out my USDC to CAD') === 'balance'`, `detectMoneyTask('Swap 1 ETH to USDC').kind === 'transfer'`.
- Smallest safe fix: detect cashout/payout/swap/transfer text before the `detectMoneyTask` fallback (e.g. `/\b(?:cash\s*out|cash\s+me\s+out|pay\s+me\s+out|payout)\b/i` → `'cashout'`, `/\bswap\b/i` → `'swap'`, `/\bsend\b|\btransfer\b/i` → `'transfer'`), and remove or fix the dead `kind === 'swap'` branch.

### 9. OVH AI Endpoints is absent from the no-signup route layer

- Prompt: any chat turn expected to fail over to OVH AI Endpoints as a keyless/no-signup route.
- Where: `lib/no-signup-routes.mjs:23-58` (`NO_SIGNUP_ROUTES` has only `abliteratedai`, `apiaifree`, `grexlabs`), `lib/models.mjs:320-365` (providers, models, `directModels`/`catalogueModels`), `lib/models.mjs:563` (`KEYLESS` set). Verified with a probe: `Object.keys(NO_SIGNUP_ROUTES)` = `['abliteratedai','apiaifree','grexlabs']`; no OVH provider entry exists.
- What breaks: OVH is never tried, has no cap counter, no failure line and no failover slot. The brief names it as missing; the benchmark report claims the three-route set only.
- Smallest safe fix: add OVH provider/model entries to `lib/models.mjs` (exact endpoint URLs and model ids from the owner/official docs), add its limits to `NO_SIGNUP_ROUTES`, include it in `KEYLESS` and failover order, and add a test. Do not invent limits or endpoints: get the official model list and any key-less terms from the owner first.

### 10. Duplicate payout case ids are silently dropped, so the checked total can be wrong

- Prompt: payout policy text with a repeated case id (e.g. two `C001` rows).
- Where: `lib/payout-policy.mjs:15-20` (`seenRows.has(key)` returns early); `checkPayoutsContent` (`lib/payout-policy.mjs:171-236` passim) then validates against the deduplicated row set.
- What breaks: the second row disappears without any issue. With plans basic 290/500, tax US 825 and rows `C001 gross=100.00`, duplicate `C001 gross=999.00`, `C002 gross=200.00`, `parsePayoutPolicy` kept 2 rows and `calculatePayouts` returned `total_payout: "276.05"` with no warning. A malformed policy can therefore pass the finish gate with an amount that does not match the prompt.
- Smallest safe fix: record duplicate ids during parsing (e.g. `duplicateRows`) and make `checkPayoutsContent` return `applicable: true, ok: false` with a `payouts-duplicate-case` issue when duplicates exist.

## What passed (verified, not assumed from older reports)

- **Wallet create/import:** by design there is no wallet generation/import path in the process; `docs/MONEY-WALLET.md:18-25,75-78` says generation and signing happen in the owner's wallet app, and this process is watch-only from the public address. No seed/private-key prompt or storage path was found in the money scripts. `money.mjs` exposes address validation and read-only RPC checks (`check_address`), no sign/broadcast path.
- **No key prompts, signup prompts or yes prompts:** searched `lib/cc-script.mjs`, `lib/cc-crypto.mjs`, `lib/money.mjs`, `lib/business-money-lane.mjs`, `scripts/cc-crypto.mjs`, `scripts/exchange.mjs`; no interactive key/signup/confirmation prompt in the money path. Mainnet actions use an explicit owner token/env value, not a y/N prompt.
- **Payout policy and limits:** `benchmarks/big-prompts/prompts/05-money-policy.txt` parsed 3 plans (`basic 290/500`, `pro 190/300`, `enterprise 90/100`), 5 taxes (US 825, DE 1900, FR 2000, GB 2000, CA 1300), 90 rows, total `1709712.72`. Correct `payouts.json` passes `checkPayoutsContent`; a wrong value returns `payouts-mismatch`; a prompt with the `C001`–`C090` range line removed is still enforced (`applicable:true, ok:false` for a wrong file). Plan/tax/row separator variants (`Plan basic: ...`, `- US: 825 bps`, `C001, gross: ...`, `gross=... | ...`) parse. Rows with spaces only (`C001 gross=100.00 country=US plan=basic`) do not parse; use pipe/comma/semicolon separators.
- **Fees/tax:** card-to-crypto math is exact BigInt (`lib/cc-crypto.mjs` `buyCalc`) and the payout fee/tax/holdback math uses integer cents with round-half-up (`lib/payout-policy.mjs`). No float drift found in the tested paths.
- **Money steps and finish checks:** CC plan marks `quote`/`pick-route` done only when a route is priced; `verify-landing`/`receipt` become done only after a live verified landing (in the non-blocked, non-failed path); a quote with no route returns `ok:false` (`lib/cc-script.mjs:2150`); verify with no checkpoint returns `ok:false` (`landing.ok:false, verified:false`). Round-2 prompt-data report is no longer hijacked to `wealth.md` (`runBusinessMoneyLane` returns null; the money lane reports `missing or unparsable money inputs` and falls to the report path). `checkMoneyReport` rejects invented computed figures (`4000.00 USD` and `112.50 USD` flagged; the inputs give `3968.60` and `112.63`).
- **Real-tx scripts:** `classifyRealTxResult` marks a failed exit as `failed`, marks a hash printed on a failed exit as `failed` (not sent), requires a tx hash for `sent`, and needs confirmation evidence for `confirmed`. `realTxFinishIssue` blocks `simulation_unverified` and `real_transaction_failed`/`not_run`. `isRealTxCommand` excludes `node --test` per existing tests (117 pass includes real-tx tests).
- **Money action readiness:** fake "ready" replies without preview/address/balance/sources are rejected (`ok:false`), and a "sent" claim with no proof is rejected. The gap is only that payout asks are not classified as actions (finding 6).
- **Plain chat balance questions that work:** `What's my ETH balance?`, `How much ETH do I have?`, `what is my wallet balance`, `How much USDC is in my wallet?`, `What's my balance?`, `What is the price of bitcoin?` → chat true; local `15% of $200` answer exists.

## No-signup route layer review

- **Keyless use:** yes. `abliteratedai` sends the fixed public trial bearer from the registry, never a user key (`lib/no-signup-routes.mjs:28`; `lib/models.mjs:344-347`; `lib/agent.mjs:592-595`); `apiaifree` and `grexlabs` have no env key and send no Authorization header (`lib/models.mjs:320-365`; `lib/agent.mjs:604-609,636-637`). `KEYLESS` includes all three (`lib/models.mjs:563`). Existing tests confirm the headers and no-auth requests.
- **Daily caps:** request counting works. AbliteratedAI allowed exactly 20 reservations of 25; the next is refused with the daily-limit reason. APIsFreeLLM enforces both 10,000 requests and 10,000,000 tokens; after 10M tokens the next reserve returns `{ok:false, capped:true, reason:'daily token limit reached (10,000,000 tokens per UTC day; resets 00:00 UTC)'}`. Counters reset on the UTC day. The flaw is over-resting on transient 429s (finding 5), not the counter itself.
- **Failover on 429 and Cloudflare:** failover happens (a 429 or Cloudflare failure moves to the next route; all-out after all fail). Cloudflare challenge pages are detected for 403 and 200 HTML (`lib/no-signup-routes.mjs:384-403`, `lib/agent.mjs:704,753,763`) and reported as `Cloudflare challenge page (route blocked)` without a daily rest (`shouldRestNoSignupOnError` returns false for `cloudflareChallenge`). The 429 handling is the defect: it marks a day cap and reports a false daily limit (finding 5).
- **Plain all-out explanation:** the line exists and names every route, model and reason (`lib/no-signup-routes.mjs:332-352`; wired at `lib/failover.mjs:3902`). It is plain and readable, but the reasons for HTTP 429 routes are wrong (claim 10,000/day daily limit after one request) because of finding 5.
- **OVH AI Endpoints:** missing (finding 9).

## Top fixes in order

1. Stop false verified answers for blocked CC plans and no-evidence business-lane replies (findings 1, 2).
2. Enforce the exchange daily cap for maker fills and bind `withdrawSettle` to the verified amount without throwing (findings 3, 4).
3. Fix no-signup 429 handling so a transient rate limit does not rest a route for the whole UTC day or print a false daily limit (finding 5).
4. Detect payout asks as money actions and keep plain `Check/Show my BTC/ETH balance` prompts in chat (findings 6, 7); fix cashout/swap mode detection (finding 8).
5. Add OVH AI Endpoints only after the owner gives the official endpoints, model ids and limits (finding 9).
6. Reject duplicate payout case ids in policy parsing/checks (finding 10).

## Needed from the owner

- Decide how a transient 429 should rest a no-signup route (short cooldown with `Retry-After`/per-minute window vs. day rest), and whether the all-out line should show the retry time.
- Confirm OVH AI Endpoints official base URL, model ids and free/keyless limits before they are added.
- Confirm whether plain balance prompts should stay chat only or also run a live read-only balance check when a public address is given.
- Decide whether in-tool wallet generation/import is ever wanted; the current watch-only posture is deliberate and should stay unless the owner asks otherwise.
