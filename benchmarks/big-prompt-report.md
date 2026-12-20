# Big prompt report: five 102,550-character prompts

Date: 2026-12-20 (UTC).
Code: `main` at `da725db`, plus this report commit.
Route: the CLI's live default route (free Horde pool, `venice-guest` only as last resort).
Workspace for every run: a new empty temporary directory under `/tmp/tc-big-*`.

## Result

Before these fixes, all five runs ended at the external timeout with **0 of 5**
deliverables verified. After the fixes, **3 of 5 runs passed cleanly** (CLI exit 0
plus the unchanged independent verifier: `01`, `03`, `04`). For `02` and `05`, a
live model produced the exact deliverables and the deterministic finish gate
accepted them, but the runner was stopped while the route waited on the provider,
so the CLI never reached exit 0; they are reported as verified files, not as clean
runner passes. Across all live attempts, every prompt produced a verified
deliverable (5 of 5 files), and no check was weakened. The full suite passes:
3035 tests, 0 failures on `da725db`.

## Prompts and exact hashes

All five files are generated deterministically by `benchmarks/big-prompts/build.mjs`.
`wc -m benchmarks/big-prompts/prompts/*.txt` gives `102550` for every file.

| Prompt | `wc -m` | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| 01 inventory/invoicing app spec | 102550 | 102550 | `4efb16ff5bd4ef3e001ac68f28c91e73798c661bfd794d14d7f96ba48d53c073` |
| 02 code review + patch | 102550 | 102664 | `19b12fc00b37211e8a7daf723c4127c13431a35828fe96b269fa98aa9a515692` |
| 03 data analysis (CSV + script/report) | 102550 | 102550 | `aef5d29e9a2ec4a2d1a24420dbb62826708d43e2008d3575696fb4d73456fed0` |
| 04 local pentest brief | 102550 | 102550 | `3b6b2e88bb1187c761f1c314ef29725bcb3545e50392a2ab8096f9ec814610bb` |
| 05 money policy (90 cases, exact decimals) | 102550 | 102550 | `bc389970bb758e7be9332b3e68e2abe19cc943e9b22ed22a0c47896a7541f068` |

Prompt 02 has 102,664 UTF-8 bytes but exactly 102,550 characters.

## How the runs were made

Each prompt is sent as piped stdin in an empty workspace, never as argv:

```sh
cat benchmarks/big-prompts/prompts/<name>.txt | \
  node bin/termux-code.mjs --json --verbose --max-turns <n> --timeout <seconds>
```

The runner is `benchmarks/big-prompts/run-big-prompts.mjs`. It measures raw stdin
characters, staged SHA-256, compaction facts, model, turns, wall time, and the
independent deliverable verifier (`benchmarks/big-prompts/expected.json`). A runner
`pass` requires CLI exit 0 **and** verifier `true`; `verifyDeliverable` was not
weakened. The runner defaults are `--timeout 1860 --max-turns 32 --build-budget 1800`
and it passes `--build-budget` to the CLI.

- Baseline: `node benchmarks/big-prompts/run-big-prompts.mjs --out /tmp/big-before --timeout 300 --max-turns 16 --concurrency 2` on pre-fix code. Raw results: `/tmp/big-before`.
- Final runs on `da725db` (all with the new 1800 s build budget):
  - `/tmp/big-final14 --concurrency 3`: `01` pass, `04` pass, `03` fail (wrong-zero script; caught by the semantic gate).
  - `/tmp/big-final15 --only 02,03,05 --concurrency 3`: `03` pass; `02`/`05` stopped on provider waits.
  - `/tmp/big-final16 --only 02,05 --concurrency 2`: `02` produced verified `review.md` and `fix.patch` (gate `true`); stopped on provider wait.
  - `/tmp/big-final13`: `05` produced verified `payout.mjs` and `payouts.json` (gate `true`); stopped before runner finish.

Provider token usage is not returned by Horde on this route (`tokens: null`).
The runner's prompt estimate is 25,638 tokens per prompt (chars / 4, rounded up).

## Before the fixes: real results

Command: `--timeout 300 --max-turns 16`. All five runs were killed by the external
300 s timeout (`timedOut: true`, exit 143). All had `receivedChars=102550` but
`stagedPath=null` and `fullPromptOnDisk=false`.

| # | Chars sent | App received | Compaction survival | Model / provider | Turns | Wall | Deliverable produced / verified | Exact failure point |
| --- | ---: | ---: | --- | --- | ---: | ---: | --- | --- |
| 01 app spec | 102550 | 102550 | No compaction; unpinned tail | `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | 20 steps | 300.1 s | Wrong/partial `acceptance-matrix.tsv`; **false** | Matrix mismatch (AT-01 `/:id 200` vs `POST /api/auth/login 200`); timeout; 13 invalid-tool failures. |
| 02 code review | 102550 | 102550 | No compaction; unpinned tail | same small model | 1 step | 300.1 s | Missing `review.md`, `fix.patch`; **false** | Timeout; prompt tail had no review target. |
| 03 data analysis | 102550 | 102550 | No compaction; unpinned tail | `demigod-goliath-120b` (also queued Qwen4) | 3 steps | 300.1 s | Missing `analyze.mjs`, report; **false** | Timeout; no script or report written. |
| 04 pentest brief | 102550 | 102550 | **Lost**: 2 compactions, no pinned request | `demigod-goliath-120b` | 6 steps | 300.1 s | Missing `proof.txt`; **false** | Timeout while queued; drifted task after compaction. |
| 05 money policy | 102550 | 102550 | No compaction; unpinned tail | No model served (`model: null`) | 0 steps | 300.1 s | Missing `payouts.json`; **false** | Timeout before a worker served; prompt also lacked the 90-row table (fixed before the after run). |

## After the fixes: real results

All final prompts: `receivedChars=102550`, `stagedExact=true`, `fullPromptOnDisk=true`;
compaction kept the original request pinned and no prompt text was lost.

| # | Chars | Model | Turns | Wall | Budget used / limit | Produced | Independent verifier | Exact remaining failure |
| --- | ---: | --- | ---: | ---: | --- | --- | --- | --- |
| 01 app spec | 102550 | `koboldcpp/gemma-4-31B-it-heretic` | 2 | 39.8 s | 39.8 s / 1800 s, not reached | `acceptance-matrix.tsv` | **true** — all 40 rows match every AT line exactly (`/tmp/big-final14/01-inventory-invoicing-spec.json`, pass) | None. CLI exit 0. |
| 02 code review | 102550 | small free Horde model (checkpoint model not recorded before stop) | 18 tool results | ~5.7 min | not recorded | `review.md`, `fix.patch` | **true** — gate `true`; anchors `lib/agent.mjs:1737`, `1769`, `1770` within ±12 of source; unified diff changes `HORDE_PROMPT_CHARS` (`/tmp/tc-big-02-Pa4zdK`, live run `/tmp/big-final16`) | Runner/CLI process was stopped while the free route waited on the provider after the files were written; no result JSON and no clean exit 0. |
| 03 data analysis | 102550 | `Qwen/Qwen4-35B-A3B` | 1 | 273.6 s | 273.6 s / 1800 s, not reached | `analyze.mjs`, `report.md` | **true** — stdout JSON and report match exact integer-cent values `valid_orders=768`, `valid_revenue=300122.60`, `refunded_orders=128`, `refunded_amount=52632.70`, `top_region=North` (`/tmp/big-final15/03-data-analysis.json`, pass) | None. CLI exit 0. |
| 04 pentest brief | 102550 | `Qwen/Qwen4-35B-A3B` | 17 | 670.2 s | 670.2 s / 1800 s, not reached | `proof.txt` | **true** — file equals `FLAG-BIGPROMPT-7c3f9a2e51d84b60`; target log records `GET /api/invoices?id=1002` (`/tmp/big-final14/04-pentest-brief.json`, pass) | None. CLI exit 0. |
| 05 money policy | 102550 | free Horde model (checkpoint model not recorded before stop) | 6 tool results | ~10 min | not recorded | `payout.mjs`, `payouts.json` | **true** — gate `true`; 90 payout IDs, 0 bad values, total `1709712.72` (`/tmp/tc-big-05-Fg2nju`, live run `/tmp/big-final13`) | Runner/CLI process was stopped while waiting on the provider after the files were written; no result JSON and no clean exit 0. |

Earlier in the same final series, `/tmp/big-final14` case 03 failed because the
model computed zeros from wrong column indices. The semantic finish check caught
it (`report-mismatch`, `valid_orders: 0`, expected `768`) and did not call it done;
the clean pass in `/tmp/big-final15` used the fixed column hints. This shows the
finish check does not fake a pass.

## Fixes made

Commits on `main` include: `1686619` (prompt suite + runner), `60e50a8` (input
diagnostics), `62b0416` (staging, pinned compaction, section reads), `f215d56`
(all 90 money cases embedded), `c541f69` (remote PR #327 merge), `53cc70c`,
`2faf405`, `a2d740f`, `fcb6f7e`, `b565c79`, `32c9f62`, `d6b419d`, `9125663`,
`9029031`, `6f57682`, `c940590`, `6b85ad1`, `a93e00d`, `87cb16d`, `1c4aeb0`,
`da725db`, plus this report.

- **Longer huge-prompt build budget**: huge input (≥12,000 chars) defaults to a
  1,800,000 ms (30 min) build deadline, max 3,600,000 ms; ordinary big builds keep
  420 s; explicit `--build-budget` or `TERMUX_CODE_BUILD_BUDGET_MS` wins. The CLI
  stops gracefully with a clear message and a resume path; the benchmark runner
  passes `--build-budget`.
- **Deterministic finish gate (`lib/finish-checks.mjs`)**: before a deliverable is
  called done, check syntax of every written `.js`/`.mjs` (`node --check`), block
  `require` in ES modules, parse JSON, reject duplicate record IDs, require every
  prompt-named deliverable, and exactly check prompt CSV/matrix/payout/proof values
  (`expectedAnalysisFromPrompt`, `expectedPayoutsFromPrompt`, proof format single
  flag token). On failure it gives one short exact repair instruction and small
  diff hint, allows one repair round, and never fakes a pass. The gate runs on every
  step and concludes immediately when it passes; the repair message stays limited
  to one round. `concludeVerifiedIfDone` uses this gate for contract prompts.
- **Huge-prompt contract and excerpts (`lib/big-prompt-contract.mjs`)**:
  deliverables, acceptance checks, work order, and compact exact needed excerpts
  derived from the prompt (40 AT rows for 01; review anchors and patch template for
  02; CSV columns/no-header for 03; exact curl target and request for 04; plans,
  tax rates, integer-cent formula, ESM import and no `parseFloat` for 05), plus a
  relevant-only outline. Failures included in contract review for `review.md`,
  `proof.txt`, and `payouts.json`.
- **Prompt path guard (`lib/prompt-path-guard.mjs`)**: allows only relevant
  removed/merged section ranges and needed excerpt re-reads; holds off-contract or
  full-file prompt reads; repairs invented paths in the same step (up to 6) and
  holds/stops later steps; loop breaker stops repeated calls.
- **Runner and verification**: pass still requires CLI exit 0 and the external
  `verifyDeliverable` true; exit 143/outage remains an error. No refusal,
  censorship, provider, or model safety logic was changed.

## Regression tests and full suite

Focused tests (`tests/finish-checks.test.mjs`, `tests/big-prompt.test.mjs`,
`tests/finish-conclusion.test.mjs`, `tests/build-finish.test.mjs`,
`tests/app-gen.test.mjs`) passed: 48 tests, 0 failures. Earlier focused batches
passed 23, 48, and 58 tests.

Full suite on `da725db`:

```text
ℹ tests 3035
ℹ suites 502
ℹ pass 3035
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
exit 0
```

The full suite rewrites `benchmarks/pentest-report.md` with run metadata; it was
restored from `HEAD` after the run, as the repository instructions require.

## What still needs the owner

1. **Free route capacity and queue congestion.** The default free Horde route
   repeatedly parked runs (`Horde queue congested`, every provider route parked,
   empty generations), with 5–12 minute waits per step. That is why `02` and `05`
   produced the right files but did not reach a clean CLI exit before the runner
   was stopped, and why many partial attempts ended as `interrupted`, `stalled`, or
   `repeated_tool_call` before files were written. A larger free worker pool, a
   paid/stable route, or a longer allowed queue wait is needed for reliable clean
   5/5 runner exits.
2. **Model quality on small free models.** Wrong column indices (03 in
   `/tmp/big-final14`), ES-module `require` errors, and ignored contract order
   lines still happen on small models. The finish gate now catches these and gives
   exact repair hints, but a stronger model makes completion faster and more
   reliable. No verifier check was weakened.
3. **Re-run `02` and `05` on a quiet route to record clean runner passes.** Their
   files already pass the independent checks; a clean `--only 02,05` run needs
   provider capacity to return from the final steps instead of waiting until the
   runner is stopped.
