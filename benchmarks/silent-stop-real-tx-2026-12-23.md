# Silent stop before the real transaction test — 2026-12-23

Owner report: after the simulation passed and all modules were done, the run stopped without running the real transaction test and without saying anything about it. The owner also reported that the run was bad at saying what it was doing.

Base: `main` at `4e4364c41755f54493ed70d5ffd0ec56c225b78b` (pulled and confirmed before edits).

## What was wrong

A prompt that asked for a simulation and then a real transaction test could reach the finish/verified path with only a passing simulation recorded. The finish gate treated a passed simulation check as done, the simulation flow gate only required some "real test" wording, the deterministic money-lane report shortcut could replace the run with a "Do NOT call any tool" explanation, there was no real-transaction phase/route, and the final report had no separate real-transaction state. A run could therefore end silently after simulation, or mark itself done, with no transaction hash and no plain statement that the real transaction did NOT run.

## What changed

- **New state module `lib/real-tx.mjs`**
  - Detects requests for a simulation followed by a real transaction test (`requestsRealTransactionTest`), simulation commands, and real-transaction commands.
  - Keeps separate states: simulation `not_run | verified | failed`; real transaction `not_run | sent | confirmed | failed` (`deriveRealTxState`).
  - Classifies real-transaction results (`classifyRealTxResult`): exit 0 + tx hash + confirmation evidence -> `confirmed`; exit 0 + tx hash without confirmation -> `sent`; failed command -> `failed` with the real error line; exit 0 with no tx hash -> `failed` and says the transaction was not proven.
  - Builds the plain before line (what it will send, to where, which local chain/RPC, command) and the after line (confirmed/sent + tx hash, or real error).
  - Builds the final report line with both states, e.g. `Real transaction: simulation verified — real transaction not run (did NOT run)` or `simulation verified — real transaction confirmed (tx hash 0x…)`.
  - Builds the finish-gate issue (`real_transaction_not_run` / `real_transaction_failed`) and the model nudge/progress line.
- **Finish gate (`bin/termux-code.mjs`)**
  - Real-transaction gate runs before the generic local-check stops, before the simulation flow gate, and regardless of `changed.size`, so a run with all modules already written cannot end silently after a passed simulation.
  - Nudges twice for the real test; if still missing/failed, stops with `real_transaction_not_run` / `real_transaction_failed`, prints a clear line saying the run did NOT run the real transaction and why, marks verification failed, records the unmet item, and never returns a verified answer.
  - Guards `concludeVerifiedIfDone` and `attemptBuildFinish` with the same gate, so no early finish path can conclude verified from simulation alone.
  - If the run is blocked on a user-only question, it still prints the real-transaction did-NOT-run line and records it, instead of ending silently.
- **Runtime tracking and progress (`bin/termux-code.mjs`)**
  - At turn start, records the required real-transaction state, adds a `[Real transaction test]` note to the model, and prints a `[progress]` line with the next action in plain words.
  - Before a real-transaction `bash`/`run_tests` command (and before any `process` command classified as real transaction), prints the before line: what it will send, destination, RPC/chain, command, and that only a local chain/testnet/dry-run stub is allowed.
  - After the command, prints the after line: `Real transaction confirmed: tx hash …`, `Real transaction sent: tx hash …`, or `Real transaction failed: <real error>`, and stores the separate state.
  - Simulation pass/fail updates only the simulation state; it never marks the real transaction as sent/confirmed.
  - Progress output each step says what the run is on and what it will do next, especially before/after the real transaction and after simulation passes.
  - Auto-continue carries `metrics.realTx` across slices and merges states, so a new slice neither forgets a confirmed transaction nor resets a failure to not-run.
- **Simulation flow gate (`lib/evidence.mjs`)**
  - When a real transaction is required, the flow check now also needs recorded real-transaction `sent`/`confirmed` evidence; a passed simulation check and model wording are not enough.
  - Recorded real-transaction success counts as the real test outcome, so the gate does not demand a magic phrase after the hash is already proven.
- **Completion, not-done, auto-continue, report (`lib/completion-state.mjs`, `lib/not-done.mjs`, `lib/task-report.mjs`, `lib/task-summary.mjs`, `lib/turn-outcome.mjs`)**
  - Completion state adds the real-transaction issue as unmet, so `verified` is impossible unless the simulation is verified and the real transaction is sent/confirmed.
  - `buildDoneNotDone` and self-review include the missing/failed real-transaction item; auto-continue keeps continuing or blocks with the explicit reason instead of stopping as "everything done".
  - Task report Total has `- Real transaction: <both states>` and the body adds the plain `Real transaction: …` line before Verdict; task summary prints it after the completion line.
  - New `stopReason` mappings: `real_transaction_not_run` and `real_transaction_failed`.
- **Money-lane gate (`lib/money-lane.mjs`)**
  - `shouldRunMoneyLane(prompt)` is false for a real-transaction task; the deterministic wallet-report/explanation shortcut no longer hijacks the run with a "Do NOT call any tool" note or replaces the transaction step with a saved report.
- **Phase gate / missing route (`lib/phase-checkpoint.mjs`, `bin/termux-code.mjs`)**
  - When staged prompt phases exist and none is the real-transaction phase, a synthetic `RTX` phase titled `Real transaction test` is added with `kind: 'real-tx'`, so the real-transaction step is a tracked phase instead of being dropped.
  - `verifyPhase` requires a recorded exit-0 real-transaction command with a transaction hash for a `real-tx` phase; a simulation command alone never passes it.
  - Flushed real-transaction steps record `kind: 'real-tx'` and `txHash`.

No key material, signup, approval prompt, y/N gate, or refusal/censorship/provider-safety logic was touched.

## Regression tests

Added `tests/silent-stop-real-tx.test.mjs` (registered in `package.json` `npm test`) using only local temp scripts as a dry-run/local-chain stub. No real funds, no network.

| Test | What it locks down | Fails on `main` before this change because |
|---|---|---|
| detects ask + commands; money lane skipped | detection and money-lane guard | `shouldRunMoneyLane` does not exist; money lane hijack not guarded |
| passed simulation never marks real tx done | separate states; completion partial; notDone; auto-continue continues; report line both states; verdict Not done | completion had no real-tx requirement, report had no real-tx line |
| phase gate never passes real-tx phase from simulation | synthetic real-tx phase check needs exit 0 + tx hash | phase gate did not inspect real-tx commands |
| classifies sent/confirmed/failed/no-hash | hash/confirmation/error classification | `lib/real-tx.mjs` does not exist |
| simulation flow gate accepts recorded real-tx success but not simulation alone | flow gate requires recorded real-tx state | flow gate accepted wording only |
| `turn()` cannot end silently after passed simulation | `stopReason=real_transaction_not_run`, `metrics.realTx.simulation=verified`, `metrics.realTx.realTx=not_run`, logs say did NOT run, report shows both states, not verified | run could finish from the passed simulation check without real-tx state/gate |
| `turn()` real tx success | before line names 0.01 ETH test funds, destination, RPC; after line has tx hash; state confirmed; report line shows both | no before/after lines, no real-tx state, no report state |
| `turn()` real tx failure | before line, after line with real error `nonce too low`, state failed, `stopReason=real_transaction_failed`, not verified, report says failed | failure was not tracked as real transaction; no before/after lines |
| money lane never hijacks real-tx task | no `[MONEY LANE]` / `Do NOT call any tool`; `[Real transaction test]` note present; silent stop prevented | money lane could take over and replace the run |

Regression command: `node --test tests/silent-stop-real-tx.test.mjs` — 9/9 passed after the fix. The `turn()` cases use a fake model and local temp scripts only; the success stub prints a local 0x hash and `confirmed` receipt, the failure stub exits 1 with `Error: nonce too low`.

Against the unmodified base commit (`git archive HEAD` copy, with only `lib/real-tx.mjs` copied in so the module import resolves), the same test file fails immediately on missing new exports/behaviors; with the exact base code untouched it fails at import because `lib/real-tx.mjs` does not exist.

## Focused regression checks run

`node --test tests/silent-stop-real-tx.test.mjs tests/no-simulation.test.mjs tests/completion-states.test.mjs tests/evidence-wealth.test.mjs tests/not-done-autocontinue.test.mjs tests/task-report.test.mjs tests/finish-conclusion.test.mjs tests/money-lane.test.mjs tests/run-never-stops.test.mjs tests/all-routes-consistency.test.mjs` — 102/102 passed (before the final evidence flow tweak); then `node --test tests/silent-stop-real-tx.test.mjs tests/evidence-wealth.test.mjs tests/no-simulation.test.mjs` — 35/35 passed.

## Full suite

`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` — 3436 tests, 550 suites: 3435 passed, 1 failed, 0 cancelled, 0 skipped, 94s wall time (`duration_ms 940387`).

The one failure was `tests/cli-once.test.mjs:294` (`honors an unattended run budget during a gateway outage and preserves other sessions`), an unrelated real-timing test that expects a 500ms unattended budget to stop a 900ms stub reply; it returned exit 0 under full-suite load. Re-run alone with `node --test --test-name-pattern="honors an unattended run budget during a gateway outage" tests/cli-once.test.mjs` — passed in 1.5s. No code change was made for it.

## Verification limits

- No real chain/testnet transaction was sent: the owner rules forbid real funds in tests, so success/failure were exercised with local temp stub scripts through the real `turn()` tool loop.
- Staged-phase synthetic `RTX` creation and auto-continue state carry were code-reviewed and covered by unit/integration checks; no full live multi-slice run against a real provider was performed (keyless environment).
- The before line reads a small referenced script for destination/RPC/value details; when details are only inside code the line falls back to "the destination/RPC configured by the test script", still clearly saying what step is about to run.

## Owner notes

- Nothing is needed from the owner for the code or tests.
- To prove it on a real chain later, run the task with an explicit local chain/testnet RPC and the owner-only approval flag as usual; the before line will show the destination, amount and RPC before anything is sent, and the final report will show simulation and real transaction as separate states.
