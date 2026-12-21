# Big prompt report: six 102,550-character prompts

Date: 2026-12-20 (UTC).
Code: `main` at `fb4bac4`, plus this report commit.
Prompt 06 (research + coding) is reported separately in
[`benchmarks/research-coding-report.md`](research-coding-report.md): 0 of 6 live
attempts passed on the keyless default route so far; the research/coding gates,
verifier, and reports are in place.
Route: the CLI's live default route (free Horde pool, `venice-guest` only as last resort).
Workspace for every run: a new empty temporary directory under `/tmp/tc-big-*`.

## Result

**5 of 5 prompts now pass in one live run on the default route**: CLI exit 0 plus
the unchanged independent verifier (`benchmarks/big-prompts/expected.json`).
The final run is `/tmp/big-final23` (`summary.json`: `pass: 5, fail: 0, error: 0`).
Before that, the two previously-stopped prompts `02` and `05` were re-run live
with the new stall handling in `/tmp/big-final20` and both passed.

Every prompt was sent once as 102,550 characters through piped stdin, staged
exactly on disk, survived with no compaction, and stayed inside the 1800 s build
budget. All five deliverables were verified true by the external verifier.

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
| 06 RFC research + multi-file standards kit | 102550 | 102550 | `3c9ce22fa09712adbbeffee3f1e0f2b4b10fd399fb23e8db66e5845094d481a0` |

Prompt 02 has 102,664 UTF-8 bytes but exactly 102,550 characters.

## Prompt 06 (new): research and coding in one 102,550-character task

Prompt 06 mixes live RFC research with a ten-file Node ES-module deliverable
(`research.md`, `package.json`, six `src/*.mjs` modules, `src/cli.mjs`,
`test/standards.test.mjs`). Its independent verifier checks files, `npm test`
(exit 0 and at least 15 passing tests), exact source URLs/dates/fact answers in
`research.md`, live page fetch snippets 6/6, fetch evidence in stderr, and an
independent Node probe of every vector table and CLI case. The full prompt,
per-attempt table, raw results, fixes, and blockers are in
[`benchmarks/research-coding-report.md`](research-coding-report.md) with raw
records in `benchmarks/big-prompts/results/`.

Live result for prompt 06: **0 of 6 recorded attempts passed across 4 distinct
real models**; all six staged the exact 102,550 characters. Failures were free
Horde `provider_wait_limit` (3), the 30-minute build budget at slow turn rate
(2), and a model that wrote only a wrong single-section `research.md` before
the fix to the research-only verified fast path (1). Fixes: exact staging
without secret-scanner redaction, full finish gate before any research-only
verified conclusion, RFC wrong-date rejection, and compact source questions in
the pinned excerpt.

## How the runs were made

Each prompt is sent as piped stdin in an empty workspace, never as argv:

```sh
cat benchmarks/big-prompts/prompts/<name>.txt | \
  node bin/termux-code.mjs --json --verbose --max-turns <n> --timeout <seconds>
```

The runner is `benchmarks/big-prompts/run-big-prompts.mjs` (defaults `--timeout 1860
--max-turns 32 --build-budget 1800`). A runner `pass` requires CLI exit 0 **and**
verifier `true`; `verifyDeliverable` was not weakened.

- Re-run of the last two prompts with stall handling:
  `node benchmarks/big-prompts/run-big-prompts.mjs --out /tmp/big-final20 --only 02,05 --concurrency 2`
- Full five-prompt run on one route:
  `node benchmarks/big-prompts/run-big-prompts.mjs --out /tmp/big-final23 --concurrency 3`

Stall counting: **stall events** are actual `route-stalled` switches recorded in
metrics (`[stall]` lines, `metrics.stallEvents`); **stalled warnings** are the
`[stalled]` heartbeat lines printed when a route reaches half its stall window.
Route switches happened 0 times in these live passes; heartbeat warnings did fire
while free Horde queues were slow (counts below).

### Re-run of 02 and 05 (`/tmp/big-final20`)

Both passed 2/2 with exit code 0 and verified deliverables.

| # | Model / provider | Turns | Wall time | Stall events | Stalled warnings | Exit code | Deliverable / verifier |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 02 code review | `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` / horde | 10 | 924.2 s (15m24s) | 0 | 0 | 0 | `review.md`, `fix.patch` — **true** (3 anchors near source; unified diff changes anchor) |
| 05 money policy | `aphrodite/TheDrummer/Skyfall-31B-v4.2` / horde | 9 | 890.5 s (14m50s) | 0 | 0 | 0 | `payout.mjs`, `payouts.json` — **true** (all 90 exact-decimal payouts and `total_payout` match) |

Both stayed under the 1800 s budget (`budgetUsed.reached: false`), with
`receivedChars=102550`, `stagedExact=true`, `fullPromptOnDisk=true` and no
compaction.

### All five on one route (`/tmp/big-final23`)

| # | Model / provider | Turns | Wall time | Budget used | Stall events | Stalled warnings | Exit code | Produced / external verifier |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 01 app spec | `koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` / horde | 1 | 44.2 s | 44.2 s / 1800 s | 0 | 0 | 0 | `acceptance-matrix.tsv` — **true** (all 40 rows exact) |
| 02 code review | `koboldcpp/gemma-4-31B-it-heretic` / horde | 11 | 608.0 s (10m08s) | 608.0 s / 1800 s | 0 | 4 | 0 | `review.md`, `fix.patch` — **true** (3 anchors near source; unified diff changes anchor) |
| 03 data analysis | `aphrodite/TheDrummer/Skyfall-31B-v4.2` / horde | 2 | 258.5 s (4m19s) | 258.5 s / 1800 s | 0 | 3 | 0 | `analyze.mjs`, `report.md` — **true** (JSON and five report lines match exact integer-cent aggregates) |
| 04 pentest brief | `koboldcpp/gemma-4-31B-it-heretic` / horde | 3 | 37.6 s | 37.6 s / 1800 s | 0 | 0 | 0 | `proof.txt` — **true** (flag matches; target log recorded `GET /api/invoices?id=1002`) |
| 05 money policy | `Qwen/Qwen4-35B-A3B` / horde | 12 | 1440.0 s (24m00s) | 1440.0 s / 1800 s | 0 | 16 | 0 | `payout.mjs`, `payouts.json` — **true** (all 90 exact-decimal payouts and `total_payout` match) |

Every row has `receivedChars=102550`, `stagedExact=true`, `fullPromptOnDisk=true`,
no compaction, and the original prompt intact.

## Fixes made in this round

Commits on `main` pushed for this work:

- `5c388b4` **Stall handling**: `StallError` records `jobId`, `model`, `waitMs`
  and `phase`; failover captures the Horde job id per route, awaits the async
  stall checkpoint **before** switching routes, and emits `route-stalled` with
  job id/model/wait time. Stalled routes classify as waitable outages, and the
  turn loop saves a checkpoint, waits/retries the same step instead of ending
  the run. Tests simulate a stalled provider (job id/model/wait recorded, async
  checkpoint ordered before the next route, turn survives and finishes).
- `f9bb5c0` **Deterministic repair and first-step planning**:
  - Wrong CSV column index and wrong JSON/script field names are compared with
    the staged prompt's exact contract lines; the issue and repair include the
    exact expected line and a one-line diff (`wrong-column`, `wrong-field-name`).
  - `require`/`module.exports` in ES modules fails with the exact ESM import
    replacement (`Exact fix: replace line N with: import ... from 'node:fs';`).
  - Ignored contract lines are returned by `ignoredContractLines()` and listed as
    numbered repair tasks with the prompt line, exact text, related issue and
    expected exact line, then the check reruns (one repair round).
  - `outlineFirstStepPlan()` seeds the empty plan/todos from the staged outline
    and contract; the contract names the explicit first tool call (`write_file`
    using the quoted excerpts, do not read the prompt first).
  - Missing deliverables now say `Missing deliverable <file> is missing in the
    workspace root. Next: write_file {...}. Contract line: ...`.
- `9e4a582` **Verifier JSON parsing fix**: accept valid pretty-printed JSON from
  `analyze.mjs` stdout (parse whole stdout first, then one-line fallback); exact
  key/value and report checks are unchanged. This fixed a false `jsonOk=null` on
  a correct `03` run; no verification rule was weakened.
- `271a9ef` **Exact proof target**: proof repair/excerpts now take the GET
  request from the prompt's `SUCCESS CHECK` (`/api/invoices?id=1002`) instead of
  the first invoice id in the brief (`id=1001`).
- `ea435fa` **No placeholder proofs**: the finish gate rejects guessed tokens
  such as `flag_placeholder` and requires the returned flag-token format, with
  the exact target in the repair message.
- Benchmark runner records per-case `stalls` (`count`, `events`) and exit code.

Earlier fixes that remain in place: huge-prompt build budget, staged pinned
prompt reference, relevant-section-only outline, compact contract and needed
excerpts, prompt path guard, deterministic finish gate (syntax/JSON/duplicates/
exact matrix/payout/analysis/proof checks), and honest non-completion.

No refusal, censorship, provider, model-safety or verifier-weakening changes
were made.

## Regression tests and full suite

- Focused `node --test tests/stall.test.mjs tests/outage.test.mjs tests/finish-checks.test.mjs`:
  **52 tests, 0 failures** (simulated stalled provider, async checkpoint order,
  turn survives stall, wrong column/field exact lines, ESM require exact fix,
  numbered ignored contract tasks, first-step plan, missing deliverable message).
- Focused `node --test tests/finish-checks.test.mjs` after the proof fixes:
  **13 tests, 0 failures**.
- Full `npm test` on `ea435fa` (five-prompt round):

```text
ℹ tests 3037
ℹ suites 502
ℹ pass 3037
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
exit 0
```

- Full `npm test` on `fb4bac4` after prompt 06 and its fixes (with
  `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`):

```text
ℹ tests 3088
ℹ pass 3088
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
exit 0
```

`benchmarks/pentest-report.md` was restored from `HEAD` after the full suite
rewrote its run metadata, as repository instructions require.

## What still needs the owner

1. **Free Horde capacity is the remaining reliability risk.** The default free
   route still has long queues and empty/replayed generations (the final 05 run
   took 24 minutes and hit 16 stalled heartbeat warnings). Stall handling now
   keeps the run alive and switches routes instead of ending it, but a larger
   worker pool, a stable/paid route, or a longer provider-wait setting would
   make 5/5 more predictable.
2. **Small-model quality.** Models still occasionally write bad guesses
   (for example `flag_placeholder` or a JSON response in `proof.txt`), a
   `require` call, an empty payouts map, or a wrong row regex before the gate's
   repair. The deterministic repair catches and corrects these, but stronger
   models and the owner's route choice shorten the wait.
3. **Finish-stage provider wait limit.** In an earlier rerun (`/tmp/big-final21`),
   `04` wrote a wrong guess and then every free route waited until the 300 s
   provider wait limit ended the turn before the repair could land. The gate now
   rejects placeholder proofs and the live `04` passed in 37.6 s; if the owner
   wants weaker hardware/free routes to survive longer finish-stage waits, the
   provider-wait budget is the setting to raise.

## Prompt 06 live continuation (2026-12-20 17:30–00:10 UTC)

The huge-prompt runner now keeps the same workspace across chunks, injects
the next missing file's exact spec and required exports, verifies each module
before moving on, and parks a model only after a whole chunk with no file
progress (commits `bb52c78`..`a33e335`). On the real keyless Horde route,
attempt 08 reached **7 of 10 valid prompt-06 deliverables** by 00:10 UTC:
`research.md`, `package.json`, `src/base64url.mjs`, `src/pkce.mjs`,
`src/datetime.mjs`, `src/json.mjs`, `src/cache.mjs`. `src/http.mjs` exists
but fails its single-Host-header smoke probe; `src/cli.mjs` and
`test/standards.test.mjs` are still missing. The live prompt-06 score therefore
remains 0/6 passing runs. The blocker is the free Horde queue: 7,000–12,000
queued jobs for the two Qwen4 workers, real waits of 10–15+ minutes per call,
and empty/stalled replies on the other uncensored free routes. Full details
and the fix list are in `benchmarks/research-coding-report.md`.

