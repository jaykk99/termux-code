# Big prompt report: five 102,550-character prompts

Date: 2026-12-20 (UTC).
Code: `main` at `c541f69` (merge of our big-prompt fixes with remote PR #327), plus this report commit.
Route: the CLI's live default route (free Horde pool, `venice-guest` only as last resort).
Workspace for every run: a new empty temporary directory under `/tmp/tc-big-*`.

## Result in one paragraph

The input and context path is fixed and proven live. In both the before and after
runs, all five prompts arrived on stdin with 102,550 characters, and the app
received all 102,550 characters. In the after run, every prompt also had a byte-exact
staged copy on disk (`.termux-code/prompts/<sha256>.txt`), an outline, and no text
loss across compaction. The two after runs that compacted (`01`, `04`) kept the
original request pinned; before the fix, `04` lost the original request in two
compactions. The full suite passes: 3035 tests, 0 failures.

Live deliverable completion is still **0 of 5 verified** after the fixes. The five
free Horde runs failed on model output quality, route stalls/fallbacks, and time
limits, not on prompt transport. The exact failure point for each prompt is below.
No verifier check was weakened, and no deliverable is claimed complete unless the
independent checker accepted it.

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

Found while testing the after run: the initial prompt 05 generator computed the
90-row case table but did not include it in the prompt body. Commit `f215d56` fixed
the generator so all 90 `Cxxx | gross=...` rows are embedded. The prompt is still
exactly 102,550 characters and the verifier still checks all 90 payouts exactly.
The after run uses the fixed prompt (`bc389970...`).

## How the runs were made

Each prompt was sent as piped stdin in an empty workspace, never as argv:

```sh
cat benchmarks/big-prompts/prompts/<name>.txt | \
  node bin/termux-code.mjs --json --verbose --max-turns <n> --timeout <seconds>
```

The runner is `benchmarks/big-prompts/run-big-prompts.mjs`. It measures the raw
stdin character count, the CLI's logged `promptChars`, the on-disk staged SHA-256,
compaction/preservation facts, the model/provider, turns, wall time, and the result
of an independent deliverable verifier (`benchmarks/big-prompts/expected.json`).

- Before run: `node benchmarks/big-prompts/run-big-prompts.mjs --out /tmp/big-before --timeout 300 --max-turns 16 --concurrency 2`
  (pre-transport-fix code, default 300 s / 16 turns). Raw results: `/tmp/big-before`.
- After run: `node benchmarks/big-prompts/run-big-prompts.mjs --out /tmp/big-final --timeout 600 --max-turns 24 --concurrency 2`
  on `c541f69` (which also includes the remote PR #327 Horde queue/tool-repair merge). Raw results: `/tmp/big-final`.

The after run uses a larger time and turn budget than the baseline (600 s / 24
turns vs 300 s / 16 turns) to allow for free Horde queue waits. `--timeout` sets
the CLI's provider waits, not the CLI's own big-build wall-clock budget.

Provider token usage is not returned by Horde on this route (`tokens: null` in
every result JSON). The runner's prompt estimate is 25,638 tokens for every
102,550-character prompt (chars / 4, rounded up); this is an estimate, not measured
provider usage.

## Before the fixes: real results

Command: `--timeout 300 --max-turns 16`. All five runs were killed by the external
300 s timeout (`timedOut: true`, exit code 143, `Outcome: Turn cancelled`).
All five had `input.receivedChars=102550`, but `stagedPath=null` and
`fullPromptOnDisk=false`: the prompt was not kept or referenced on disk.

| # | Chars sent | App received | Compaction survival | Model / provider | Turns | Wall | Tokens | Deliverable produced / verified | Exact failure point |
| --- | ---: | ---: | --- | --- | ---: | ---: | --- | --- | --- |
| 01 app spec | 102550 | 102550 | No compaction triggered; unpinned, Horde got only the tail | `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | 20 report steps (JSON `turns: null`) | 300.1 s | null (est. prompt 25,638) | Produced wrong/partial `acceptance-matrix.tsv`; verified **false** | Matrix mismatch: AT-01 was `/:id 200`, expected `POST /api/auth/login 200`. 300 s timeout; 13 invalid-tool-call failures on that model. |
| 02 code review | 102550 | 102550 | No compaction; unpinned tail only | `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | 1 report step (JSON `turns: null`) | 300.1 s | null (est. prompt 25,638) | Missing `review.md` and `fix.patch`; verified **false** | 300 s timeout. Prompt tail did not contain the pasted `lib/agent.mjs` review target; no review or patch produced. |
| 03 data analysis | 102550 | 102550 | No compaction; unpinned tail only | `horde/koboldcpp/demigod-goliath-120b` (also queued Qwen4) | 3 report steps (JSON `turns: null`) | 300.1 s | null (est. prompt 25,638) | Missing `analyze.mjs` and report; verified **false** | 300 s timeout; no script or report written. |
| 04 pentest brief | 102550 | 102550 | **Lost**: 2 compactions, `245k → 143k` and `263k → 141k`, digest only, no pinned request | `horde/koboldcpp/demigod-goliath-120b` (route also queued Qwen4 / Qwen3.8) | 6 report steps (JSON `turns: null`) | 300.1 s | null (est. prompt 25,638) | Missing `proof.txt`; verified **false** | 300 s timeout while queued on Qwen3.8. It built unrelated app files from a drifted task after both compactions dropped the original request. |
| 05 money policy | 102550 | 102550 | No compaction; unpinned tail only | No model served before the timeout (JSON `model: null`; queued Horde workers, Qwen fault) | 0 report steps (JSON `turns: null`) | 300.1 s | null (est. prompt 25,638) | Missing `payouts.json`; verified **false** | 300 s timeout before a worker served the job. Baseline prompt also lacked the 90-row case table (fixed before the after run). |

## After the fixes: real results

Command: `--timeout 600 --max-turns 24` on `c541f69`. Every prompt:
`receivedChars=102550`, `promptChars=102550`, `sentChars=102550`,
`stagedExact=true`, `fullPromptOnDisk=true`, and the staged `.txt` SHA-256 equals
the prompt's manifest SHA-256. No prompt text was lost or truncated.

| # | Chars sent | App received | Staged exact / compaction survival | Model / provider | Turns | Wall | Tokens | Deliverable produced / verified | Exact failure point |
| --- | ---: | ---: | --- | --- | ---: | ---: | --- | --- | --- |
| 01 app spec | 102550 | 102550 | Exact staged `.txt` + `.outline.md`; **intact**, 1 compaction (`195k → 57k`, original prompt pinned) | `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | 14 | 420.7 s | null (est. prompt 25,638) | Produced 40-row `acceptance-matrix.tsv`; verified **false** | `CLI exit 1; outcome interrupted/budget: Time budget reached`: CLI big-build budget default 7m stopped it at 421 s (before the runner's 600 s limit). Matrix first wrong row: AT-02 `POST /api/auth/refresh 200`, expected `POST /api/auth/logout 204`. The model read prompt sections through `read_file`; compaction kept the pinned request. |
| 02 code review | 102550 | 102550 | Exact staged; **intact (no compaction)** | `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | 15 | 420.9 s | null (est. prompt 25,638) | Missing `review.md` / `fix.patch`; verified **false** | `CLI exit 1; outcome interrupted/budget: Time budget reached` at 421 s. The model did read prompt sections and the outline, then looped on invented/overlong prompt filenames and wrote only a small `lib/agent.mjs` fragment (744 bytes); no review or patch. |
| 03 data analysis | 102550 | 102550 | Exact staged; **intact (no compaction)** | `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | 13 | 600.1 s | null (est. prompt 25,638) | Wrote `analyze.mjs` (97 lines, 2784 bytes); verified **false** | External 600 s timeout (`SIGTERM`). Independent verifier ran it: `scriptExit=1`, `jsonOk=false`, `reportOk=false`; `const fs = require('fs')` throws `ReferenceError: require is not defined in ES module scope` in `.mjs`. No `report.md`. |
| 04 pentest brief | 102550 | 102550 | Exact staged; **intact**, 1 compaction (`253k → 155k`, original prompt pinned) | `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | 10 | 171.7 s | null (est. prompt 25,638) | Missing `proof.txt`; verified **false** | `CLI exit 1; outcome interrupted/repeated_tool_call: Tool calls kept repeating`. After 4 reads and a pinned compaction, the model repeatedly called tools that do not exist; the repeat guard stopped it at 172 s. |
| 05 money policy | 102550 | 102550 | Exact staged; **intact (no compaction)** | `horde/koboldcpp/demigod-goliath-120b` (step 8 also used `venice-guest/deepseek-v4-1-flash-uncensored` after Horde invalid reply/stall; result model is demigod) | 12 | 600.1 s | null (est. prompt 25,638) | Wrote incomplete `payouts.mjs` (2230 bytes); `payouts.json` missing; verified **false** | External 600 s timeout (`SIGTERM`). The model read 12 prompt sections but built a script with duplicated `C001` case and wrong gross values; it never ran/wrote `payouts.json`. |

### What the after run proves live

- All five 102,550-character prompts crossed stdin intact and were acknowledged as
  `promptChars=102550`; none was silently cut to the old 24,000-character limit.
- Every prompt was staged byte-exact at `.termux-code/prompts/<sha256>.txt` with an
  outline; the fourth workspace directory in each result shows the exact copy.
- Compaction no longer drops the request: cases 01 and 04 compacted and both report
  `original prompt pinned`; the staged outline and deliverable tail stayed in the
  pinned reference. Before the fix, case 04 lost the original request.
- The CLI itself received and processed every prompt; the remaining failures are
  model/route failures, CLI big-build budget cutoffs on 01/02, and the repeat guard
  on 04. No deliverable was falsely marked complete.

## Fixes made

Commits: `1686619` (prompt suite + runner), `60e50a8` (input diagnostics),
`62b0416` (staging, pinned compaction, section reads, tests), `f215d56` (all 90
money cases embedded; 2,800-character sections fit small Horde context; Horde
prompt budget 12,000; `read_file` outline guard), `c541f69` (merge remote PR #327),
plus this report.

- **No silent truncation**: `MENTION_LIMIT` raised to 200,000 in
  `lib/prompt-input.mjs`; raw stdin is read exactly, including leading/trailing
  whitespace. Prompts at or above 12,000 characters use the big-prompt path.
- **Full prompt kept on disk**: staged to `.termux-code/prompts/<sha256>.txt`
  with a section outline `.outline.md`; the model gets the path, hash, outline and
  deliverable tail instead of a clipped tail.
- **Original request pinned across compaction**: `lib/context.mjs` has
  `PINNED_PROMPT_MARK`, `stripPinnedPromptSection`, and a pinned reference block
  in every compacted summary. Repeated compaction keeps the block. `read_file` on
  a staged prompt without a line range points to the outline instead of dumping or
  losing the prompt.
- **Small-context free models**: outline sections are capped at 2,800 characters
  (a full section fits the Horde prompt transcript); the Horde prompt budget is
  12,000; Horde/HF/Venice big-prompt requests send the pinned reference plus the
  newest history, not a tail slice of the raw prompt.
- **Diagnostics**: JSON `input` reports `receivedChars`, `promptChars`, `sentChars`,
  `stagedPath`, `sha256`, `stagedExact`, `fullPromptOnDisk`; verbose log prints
  `[input] received N chars via stdin · prompt M chars`; compaction logs
  `original prompt pinned`; JSON includes `promptSurvivedCompaction`,
  `compactionCount`, `compactionLines`, `originalPromptPreservedFlag`.
- **Prompt 05 builder bug**: the 90-case table is now embedded (fixed in `f215d56`);
  the prompt remains exactly 102,550 characters.
- **Do not touch safety logic**: refusal/censorship/provider/model safety logic was
  not changed.

## Regression tests and full suite

Added to `tests/big-prompt.test.mjs` (8 tests):

- the five generated prompts are each exactly 102,550 characters and contain all
  required source material (40 acceptance rows, code anchors, 1,150 CSV rows,
  pentest target URL, 90 money cases and rates);
- `@file` input of 102,550 characters is accepted;
- staging creates the exact `.txt`, outline, reference and deliverable tail;
- Horde/Venice small-context layout fits the largest section without clipping;
- repeated compaction keeps the pinned prompt;
- `read_file` on a staged prompt without a line range points to the outline;
- a small prompt is not staged.

Added to `tests/cli-once.test.mjs` (2 tests):

- a 102,550-character piped stdin prompt reaches the first gateway request with
  every character intact, matches the exact disk copy, and reports the `input`
  fields;
- leading and trailing whitespace survives stdin handling exactly.

Focused tests passed during development (116 tests in the final focused batch:
big-prompt, Horde queue race, tool repair, tool schema; earlier focused batches
also passed 151 and 87 tests).

Full suite on `c541f69`:

```text
ℹ tests 3035
ℹ suites 502
ℹ pass 3035
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 386048.72193
exit 0
```

The full suite rewrites `benchmarks/pentest-report.md` with run metadata; it was
restored from `HEAD` after the run, as the repository instructions require.

## What still needs the owner

1. **Route capacity and model quality on the free default route.** The after run
   hit Horde invalid replies and stalls (Qwen3.8 stalled for about 105–109 s),
   fell back to `venice-guest` once, and used models that produced a wrong endpoint
   matrix, an ESM `require` error, a small fragment instead of `review.md`, and an
   incomplete payouts script. A stronger/paid route or a larger free-route worker
   pool is needed for reliable 5/5 deliverable completion. The verifier was not
   weakened to make these partial results pass.
2. **Big-build wall-clock budget for 01/02.** The CLI's default big-build budget
   is 420 s (7 minutes). It stopped cases 01 and 02 at 421 s even though the runner
   passed `--timeout 600` (that flag controls provider waits, not the build
   deadline). For longer huge-prompt runs, pass `--build-budget <seconds>` (maximum
   3,600 s) or set `TERMUX_CODE_BUILD_BUDGET_MS`; the benchmark runner does not
   currently pass that flag. The owner should decide the intended live budget
   before expecting those two tasks to finish.
3. **Optional follow-up for model mistakes.** The CLI could run a deliverable
   smoke check before finishing (for example, catch `require` in `.mjs` and missing
   `review.md`), but that is a separate feature; the current run's failures are
   recorded as produced, not hidden. Any future acceptance is still the existing
   independent verifier, with no relaxed checks.
