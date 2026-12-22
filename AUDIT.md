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
| 5 | Never show raw model/provider text | Fixed | Every startup, autopilot, session and slash-command error print uses `lib/user-surface.mjs` (`safeFailureLine`/`safeFailureLine`-backed `explainError`); raw detail goes only to `.termux-code/logs/errors.log` with redaction (`logFailureDetail`). Provider failures log detail before the safe line. Fault-injection test: HTML body `<html>upstream secret payload</html>` never appears on stdout/stderr in default or verbose JSON CLI mode, and technical detail exists only in the logs. Tests: `tests/user-surface.test.mjs`, `tests/failover.test.mjs`, `tests/errors.test.mjs`.
| 6 | Close money-report `computed` and any-tool-source loopholes | Fixed | Credible source markers required in `sources` (plain `ls` output cannot whitelist numbers); `computed` figures must follow from listed inputs by exact-ish pair arithmetic; `computed total 999999` fails. Tests: `tests/money-report-check.test.mjs`. |
| 7 | Remove model-controlled live/price shortcuts | Fixed | `runCcScript` ignores model `priceCad` and prompt wording; live requires owner `ccOwnerLiveToken` in env/CLI context; `parseCcIntent` always returns `live:false`; printed fast-lane state shows DRY RUN/LIVE truth. Tests: `tests/cc-script.test.mjs`. |

## P1/P2 done in this slice

- **P1 #8 per-gate repair budget:** `createFinishNudgeBudget` allows 2 claims per gate up to the 24-claim safety cap while preserving 4 reserved spec claims; all 20 bin call sites pass gate names. Test: `tests/natural-stop.test.mjs`.
- **P1 #9 non-multiplying wall budget:** removed the fresh-slice budget reset; budget stop always stops, prints `budget`, writes a checkpoint and never auto-continues; auto-continue is capped at one per run. Test: `tests/full-task-autocontinue.test.mjs`.
- **P1 #10 oversize checkpoint:** `checkpointSnapshot`/validation carry `promptPath`; oversize records write the full prompt under `.termux-code/prompts/` and keep the path. Test: `tests/task-checkpoint.test.mjs`.
- **P1 #11 Horde prompt fit:** `hordePromptBudgetChars(model)` derives the prompt budget from the model context minus output reserve, capped at 12k chars; contract head/tail, newest ask and task tool scope stay. Test: `tests/horde.test.mjs`.
- **P1 #12 read prefetch/cache:** mixed replies prefetch only the read subset and read cache survives read-only shell (`ls`, `git status`, tests) while writes invalidate. Tests: `tests/parallel-tools.test.mjs`, `tests/efficiency.test.mjs`.
- **P1 #13 money action gate:** `isMoneyActionTask` + `checkMoneyActionReadiness` require preview, address and balance checks backed by live tool sources for swap/send/transfer/cashout prompts, not only report-word prompts. Test: `tests/money-report-check.test.mjs`.
- **P1 #14 CC resume/isolation:** checkpoints are `checkpoint-<taskId>.json`, resume skips done/waiting-owner steps, `submittedTxs`/`claimStepSubmit` prevent duplicate receipts/submits, and `redactDeep` cleans state. Test: `tests/cc-script.test.mjs`.
- **P1 #15 verification inside budget:** `verifyGeneratedBuild` accepts `deadlineMs`/`now`, returns `{stage:'budget', budget:true}` when time runs out, and CLI/HTTP smoke stop at the deadline. Test: `tests/build-finish.test.mjs`.
- **P1 #16 non-numeric completion claims:** “tests passed”, “fixed”, “works”, “verified” flag as `unsupported-completion-claim` unless the ledger has a local passing non-fetch check. Test: `tests/grounding.test.mjs`.
- **P1 #17 planning panel cap/skip:** fast money asks and direct quotes skip the panel; panel timeout is hard-capped at 6,000 ms (`PLANNING_PANEL_MAX_MS`). Test: `tests/reasoning.test.mjs`.
- **P1 #18 docs/code match:** `docs/MONEY-WALLET.md` updated for owner token, verified landing proof, token balance read methods, computed-report rules, money-action readiness and secret redaction.
- **C3 secret guard:** `lib/secret-guard.mjs` (`redactAllSecrets`, `redactDeep`, `secretKinds`, `containsSecrets`) combines vault + money detectors with PEM/passphrase/bearer/query patterns and idempotent placeholders; wired into task checkpoints, prompt fallback, rewind, session export, headless stream-json, receipts, audit log, task report, build state, exchange log and CLI prints/persistence. Test: `tests/secret-guard.test.mjs`.
- **P2 #19 mainnet input hard failures:** zero address, missing EIP-55 checksum casing, zero gas and unlabelled gas are hard failures on mainnet. Tests: `tests/money.test.mjs`.

## Still open

- **C1/C2/C4 depth:** exact-decimal money helpers and the short/full money rule exist; a dedicated one-call money lane for every money task type and a separate money-brief module were not added in this slice. Live evidence receipts, verified landing proof and 10-point checklist checks cover the existing CC money path; broader money cases still need real-route checks.
- **P2 #20–#22:** placeholder/stub gates already exist on build and named deliverables; one-line failing assertion summary exists in `lib/efficiency.mjs`; autopilot/session errors now use the safe presenter. Additional dedicated tests remain.
- **D1–D10:** Claude Code parity items.
- **Real-model checks A–J** after these changes were not rerun except the 100k HookWatch benchmark
  and the 25s budget stop. No PASS is claimed for any model.
- `audit/` full reports were absent from this checkout; findings use the attached summaries.
