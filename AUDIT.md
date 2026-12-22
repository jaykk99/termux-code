# Termux Code audit ledger

Evidence-first status for the 2026-12-22 elevation job. Full audit report files
(`audit/task-reliability-audit.md`, `audit/claude-code-gap-plan.md`) were not present in this
checkout; this ledger follows the attached summaries and the current code.

## P0 reliability fixes

| # | Item | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Mainnet confirmation bound to owner action | Fixed | `buildTxPreview` refuses `mainnetConfirm:"MAINNET"` without an owner token bound to chain/to/amount/data. `withdrawPrep` on `ethereum` refuses without the token; model-supplied token args are stripped in `runMoneyTool`; only env/CLI context supplies it. Tests: `tests/money.test.mjs`, `tests/exchange.test.mjs`. |
| 2 | Landing/receipt `live` needs verified on-chain match | Fixed | EVM checks receipt status 1, tx recipient, native value or token Transfer log + token balance/delta, block confirmations; BTC checks confirmed tx, output address/value; SOL checks tx, error, address credit, slot confirmations. Wrong recipient/amount, fake hash, unconfirmed tx return `verified:false`/`evidence:'unverified'`. `receiptRecord` is `live` only with verified on-chain proof. `withdrawSettle` refuses fake hash or missing verified proof. Tests: `tests/cc-script.test.mjs`, `tests/exchange.test.mjs`, `tests/money-hardening.test.mjs`. |
| 3 | Syntax-only never `verified_answer` | Already fixed | Existing `syntax_only` path in `bin/termux-code.mjs`; covered by `tests/hookwatch-100k.test.mjs` (“syntax-only check never concludes verified_answer”) and `tests/cli-turn.test.mjs`. |
| 4 | Finish gate uses `promptContext.deliverables` | Already fixed/enforced | `checkFinishDeliverables` falls back to `promptContext.deliverables`; missing deliverable returns `ok:false`. Covered by `tests/hookwatch-100k.test.mjs`. Big-build gate now uses staged `hookwatch/` deliverables. |
| 5 | Never show raw model/provider text | Partly fixed | Failover verbose/default now prints only safe categories (`formatAttempts`, `chainFailureLines`); `ERROR_MAP.UNKNOWN` no longer echoes free-form error text; provider wait-limit and research-preflight prints use safe lines. Tests: `tests/failover.test.mjs` HTML/verbose test, `tests/errors.test.mjs`, `tests/slice-e.test.mjs`. Remaining raw `err.message` sites in startup/autopilot/internal paths are tracked in `TASKS.md`. |
| 6 | Close money-report `computed` and any-tool-source loopholes | Fixed | Credible source markers required in `sources` (plain `ls` output cannot whitelist numbers); `computed` figures must follow from listed inputs by exact-ish pair arithmetic; `computed total 999999` fails. Tests: `tests/money-report-check.test.mjs`. |
| 7 | Remove model-controlled live/price shortcuts | Fixed | `runCcScript` ignores model `priceCad` and prompt wording; live requires owner `ccOwnerLiveToken` in env/CLI context; `parseCcIntent` always returns `live:false`; printed fast-lane state shows DRY RUN/LIVE truth. Tests: `tests/cc-script.test.mjs`. |

## P1/P2 done in this slice

- **P1 #10 oversize checkpoint:** `checkpointSnapshot`/validation carry `promptPath`; oversize records
  write the full prompt under `.termux-code/prompts/` and keep the path. Test: `tests/task-checkpoint.test.mjs`.
- **P1 #18 docs/code match:** `docs/MONEY-WALLET.md` updated for owner token, verified landing proof,
  token balance read methods, computed-report rules.
- **P2 #19 mainnet input hard failures:** zero address, missing EIP-55 checksum casing, zero gas and
  unlabelled gas are hard failures on mainnet. Tests: `tests/money.test.mjs`.

## Still open

- **P0 #5 residual:** other raw `err.message` prints in CLI startup/autopilot/session paths
  (`bin/termux-code.mjs` around lines 10475, 10539, 10633, 10896, 11892 and others) still need
  routing through the safe presenter/debug log; debug-log file writer is not added yet.
- **P1 #8, #9, #11–#17:** per-gate finish budget, general auto-continue budget multiplication,
  Horde prompt/tool-scoping audit items (some already delivered in the prior big-prompt slice),
  money gates on all money actions, `cc_run` per-step resume, verification-inside-budget,
  non-numeric claim grounding, planning panel latency cap.
- **C1–C4:** money lane, secret guard, live evidence receipts.
- **D1–D10:** Claude Code parity items.
- **Real-model checks A–J** after these changes were not rerun except the 100k HookWatch benchmark
  and the 25s budget stop. No PASS is claimed for any model.
- `audit/` full reports were absent from this checkout; findings use the attached summaries.
