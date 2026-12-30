# Truth and money fixes — 2026-12-27

Scope: audit items 1-4 from `audit/app-audit-2026-12-27.md` on main `70dd877`.
No keys, no signup, no y/N gates, no refusal/safety changes, no bin/HookWatch edits.

## What changed

1. **Payout guard** (`lib/payout-policy.mjs`, `lib/finish-checks.mjs`)
   - Plan, tax and case-row parsing tolerates comma/semicolon/word changes,
     `bps` presence/absence, `key=value` or `key: value`, and pipe/comma rows.
   - Finish gate compares `payouts.json` against the parsed policy even when the
     prompt has no `C001 through C090` range line.
2. **Real transaction truth** (`lib/real-tx.mjs`)
   - `node --test` / npm test / test-runner commands are never real transactions
     and cannot confirm a fixture hash in `deriveRealTxState`.
   - BTC (`bitcoin-cli sendrawtransaction`, `sendtoaddress`) and SOL
     (`solana transfer`, signatures) commands and txids are recognised.
   - Each chain uses its own txid format and confirmation rule: BTC needs
     confirmations >= 1, SOL treats `finalized`/`confirmed` as confirmed and
     `processed` as sent.
3. **Completion state** (`lib/completion-state.mjs`)
   - Open plan steps always keep the state partial.
   - Open run errors always keep the state partial, even after a finish gate.
   - Every `finishCheck.checkedFiles` entry must be in the files changed this run
     (`summaryFiles`, `changedFiles`, or `finishCheck.changed`).
4. **Queued follow-ups** (`lib/startup.mjs`)
   - A normal launch restores saved follow-up items once (still skipping
     `continue`), then archives the sidecar so they cannot repeat.

## Before / after proof

Command: one `node --input-type=module` script run against each state.

| Proof | Before | After |
| --- | --- | --- |
| Comma payout prompt `checkPayoutsContent` | `applicable:false, ok:true` | `applicable:true, ok:false` |
| Wrong `payouts.json` finish gate | `ok:true` | `ok:false`, `payouts-mismatch` |
| `isRealTxCommand("node --test tests/transaction.test.mjs")` | `true` | `false` |
| Local-test fixture hash in `deriveRealTxState` | `realTx:"confirmed"` | `realTx:"not_run"` |
| BTC txid classification | `state:"failed"`, `txHash:null` | `state:"sent"` (then `"confirmed"` with confirmations >= 1) |
| SOL signature classification | `state:"failed"`, `txHash:null` | `state:"confirmed"` |
| Open plan step in `completionState` | `verified` | `partial` |
| Open run error in `completionState` | `verified` | `partial` |
| Zero work + existing `checkedFiles` file | `verified` | `partial` |
| `prepareQuietStartup` with one queued follow-up | `restored:0, items:[]` | `restored:1, items:["follow up after launch"]`, sidecar archived |

Regression tests: `tests/audit-2026-12-27-truth-money.test.mjs` in `package.json`.
Old tests that asserted the old lie were updated to the stricter rule
(`audit-485`, `audit-487-money`, `honesty-regression`, `run-never-stops`,
`task-report`, `task-summary`, `quiet-startup`).

## Checks run

- Targeted before/after proof script: all four fixed.
- Targeted tests (new + updated): 51 pass, 0 fail.
- Full suite `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`: 4736 tests, 622 suites, 4736 pass, 0 fail, exit 0 (345s).

## First thing still broken

Runtime `bin/termux-code.mjs` still records only `deliverables` and `checkedFiles`
in `metrics.finishCheck`; it does not record the run's changed list there. A
bash-written file whose path is absent from `summaryFiles` can therefore show as
"checked file not changed in this run" until that runtime line records
`changed` (owned by the other chat).
