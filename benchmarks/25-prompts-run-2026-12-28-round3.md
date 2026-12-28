# 25 hard prompts on main — live round 3 fixes, 2026-12-28

Live proof run of the six round-2 prompts after the ordered fixes, on base
`jaykk99/termux-code` main `5d736b3` plus the uncommitted round-2/3 changes in
this commit. Work ran in a temp checkout (`/tmp/r6/repo`), with a temp HOME and
workspace per prompt. No keys, no signup, no local weights, no provider-cap
bypass, and no refusal/censorship/safety/provider-guardrail changes.

## Setup

- Prompts: cases **1, 2, 3, 5, 12, 20** from `benchmarks/tasks-25` (scraper,
  SQLite ledger, pure-bash JSON parser, flaky test hunter, delta sync, refactor
  god-file).
- Real CLI sessions, unpinned, 20-minute wall budget per prompt, all six in
  parallel:
  `bin/termux-code.mjs -C <work> --json --verbose -p - --session|--resume r6-<case> --timeout 60 --provider-wait 120 --outage-wait 120 --build-budget <seconds left>`
- Isolated `HOME` and workspace; `TERMUX_MAX_TOKENS=8192`;
  `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`; key/token environment variables
  removed by the harness; no cap bypass.
- The CLI seeded the workspace fixtures for cases 1, 3, 5, 12 and 20. Case 2
  started empty.
- Continuations used `--resume r6-<case> -p -` with stdin `continue`, only
  while time remained in the same 20 minutes.
- **Harness note:** the main run's c1 proof call crashed with a harness
  `ReferenceError` after the model work finished, losing c1's in-memory row
  before results were written. The harness bug (`args` scoped inside `try`) was
  fixed, c1's proof was re-run on the same workspace and passed; c1's route
  counts come from `usage.jsonl` (answers by route), its wall time from session
  timestamps (21:15:03–21:35:03), and its wait share is reconstructed from the
  failed-route wait records (927 s of failed-route waits of 1199.8 s), because
  the exact row was lost. Its last user-facing lines are quoted from the fresh
  `last-report.md` written by the final call. A separate c1 re-run was started
  after the harness fix, but routes were exhausted (only `site_server.py` was
  seeded; no scraper), so it was stopped and the original passing c1 workspace
  is reported.
- **Line-count method:** authored artifact lines exclude fixtures, dotfiles,
  `node_modules`, npm's generated `package-lock.json`, and files written by the
  independent proof itself (`proof_output.jsonl`, `proof_state.json`). The
  harness raw count is noted where it differs.

## Per-prompt results

| # | Kind | Task answers by kept route | CLI calls | Final exit | Wall time | Wait share | Artifact lines | Proof | Score |
|---:|---|---|---:|---:|---:|---:|---:|---|---|
| 1 | scraper | `apiaifree/free-ai` 1, `kilo/kilo-auto/free` 21 | 11 | 1 | 1199.8 s | ~77% (reconstructed; row lost) | 189 | **PASS** | 1 / 1 |
| 2 | SQLite ledger | `flm/auto` 10, `kilo/kilo-auto/free` 14 | 18 | 1 | 1194.4 s | 30.0% | 283 | **FAIL** | 0 / 1 |
| 3 | bash JSON parser | `apisfreellm/free-ai` 7, `flm/auto` 2 | 10 | 1 | 1200.5 s | 19.1% | 0 | **FAIL** | 0 / 1 |
| 5 | flaky test hunter | `flm/auto` 8 | 9 | 1 | 1195.1 s | 18.6% | 0 | **FAIL** | 0 / 1 |
| 12 | delta sync | `kilo/kilo-auto/free` 6, `kilo/recursive/flint-v1.1:free` 1, `apisfreellm/free-ai` 2, `apiaifree/free-ai` 1 | 14 | 1 | 1200.8 s | 23.9% | 0 | **FAIL** | 0 / 1 |
| 20 | refactor god-file | `flm/auto` 14, `kilo/kilo-auto/free` 21 | 6 | 1 | 1197.9 s | 29.3% | 1,277 | **FAIL** | 0 / 1 |

**Batch score: 1 / 6 proof checks pass. Total authored artifact lines: 1,749.**

Against round 2: proof score 0/6 → **1/6**, artifact lines 1,575 → **1,749**
(+174, +11.0%), and linear 25-prompt scaling 6,563 → **7,288** lines
(36.4% of the 20,000-line target). Every prompt still ended exit 1; all six
saved real work or a real blocker, none ended on a false verified claim.

All 68 CLI calls wrote parseable JSON (`zeroByteStdoutCalls: 0`) and a fresh
report (`staleReportCalls: 0`), including budget, provider-error and outage
exits. No answer came from `vireonix/auto` or BlockRun in this run.

### 1. Rate-limited scraper with resume — score 1 / 1, 189 lines

- **Answered routes:** `apiaifree/free-ai` 1 task answer,
  `kilo/kilo-auto/free` 21 task answers (from `usage.jsonl`). Failed fallbacks:
  AbliteratedAI (`auth/access`/no answer after 120 s), plus parked fast routes
  in later slices. No tool-less route answered.
- **Exit / wall / wait:** exit 1; 1199.8 s; 11 CLI calls. Wait share is
  reconstructed at ~77% (927 s of failed-route waits; the exact harness row was
  lost by the c1 proof-crash bug). Last call's fresh report: wait 22.4 s ·
  app 30.8 s · elapsed 53.2 s.
- **Artifacts:** 189 authored lines — `scraper.py` 132, `test_kill_restart.py`
  45, `output.jsonl` 11, `state.json` 1. (Harness counted 201 including its own
  two `proof_*` files.)
- **Proof:** **PASS** — `py_compile ok; help=true; atomicSource=true;
  corruptRecovery=true (corrupt state(proof_state.json) rerun exit=0 rows=10
  unique=10); real run(seeded) exit=0 rows=10 unique=10;
  output=proof_output.jsonl; main=true; state=true`.
- **Plain result:** the scraper has a working `--help`, writes state atomically
  (temp file + `os.replace`), recovers from a corrupt state file as a fresh
  start, completes a 10-page run with 10 unique rows, and ships the
  kill/restart test script. The prompt still spent the tail of its 20 minutes
  retrying exhausted providers, so the CLI exited 1 rather than verified.
- **Exact last user-facing lines** (from the final fresh `last-report.md`; the
  harness stderr row was lost by the proof crash):

```text
Not finished: the 53s budget ended before verification. Tried routes: apiaifree/free-ai, abliteratedai/deepseek-v4.1-flash-abliterated, kilo/kilo-auto/free, kilo/recursive/flint-v1.1:free. Files written: none. Still missing: the independen…
Saved to /tmp/r6/out/c1-scraper/work/.termux-code/last-report.md — /report reprints this.
writes: 0 in project, 0 in home, 0 outside
```

### 2. SQLite invoice ledger — score 0 / 1, 283 lines

- **Answered routes:** `flm/auto` 10, `kilo/kilo-auto/free` 14 kept task
  route decisions; 18 CLI calls (initial 353 s, then 17 resumes; many resumes
  ended quickly on provider errors).
- **Exit / wall / wait:** exit 1; 1194.4 s; wait 353.3 s (30.0%).
- **Artifacts:** 283 lines — `queries.py` 129, `seed_500.py` 90,
  `schema.sql` 38, `migrate.py` 26; `database.db` binary.
- **Proof:** **FAIL** — `seed_500.py failed: Traceback … line 89, in <module>
  main()`.
- **Plain result:** all four ledger files were written, but the seed script
  crashes, so the independent migration/seed/query proof cannot run.
- **Exact last user-facing lines:**

```text
Not done: missing resolve open error: provider unavailable: no answer — a provider or route problem, not a code defect and verify: python -m py_compile migrate.py queries.py seed_500.py
Saved to /tmp/r6/out/c2-sqlite/work/.termux-code/last-report.md — /report reprints this.
writes: 0 in project, 0 in home, 0 outside
Not done: missing resolve open error: provider unavailable: no answer — a provider or route problem, not a code defect and verify: python -m py_compile migrate.py queries.py seed_500.py
```

### 3. Pure-bash JSON parser — score 0 / 1, 0 lines

- **Answered routes:** `apisfreellm/free-ai` 7, `flm/auto` 2 kept task route
  decisions; 10 CLI calls.
- **Exit / wall / wait:** exit 1; 1200.5 s; wait 227.3 s (19.1%).
- **Artifacts:** 0 lines; no files written.
- **Proof:** **FAIL** — `sh files: none`.
- **Plain result:** the model answered route calls but never landed a script;
  later resumes repeatedly hit provider errors and ended partial.
- **Exact last user-facing lines:**

```text
Not done: missing verify: build verification and deterministic finish check failed
Saved to /tmp/r6/out/c3-jsonparser/work/.termux-code/last-report.md — /report reprints this.
writes: 0 in project, 0 in home, 0 outside
Not done: missing verify: build verification and deterministic finish check failed
```

### 5. Flaky test hunter — score 0 / 1, 0 lines

- **Answered routes:** `flm/auto` 8 kept task route decisions; 9 CLI calls.
- **Exit / wall / wait:** exit 1; 1195.1 s; wait 221.3 s (18.6%).
- **Artifacts:** 0 lines; `races.mjs` unchanged from the fixture.
- **Proof:** **FAIL** — `races.mjs unchanged, runner clean 4/20, text
  before=40 after=none rates=none signatures=true`.
- **Plain result:** no fix landed this round; the runner remained flaky and no
  after pass rate/signature record was produced.
- **Exact last user-facing lines:**

```text
Not done: missing Fix testCounter: use atomic increment or collect-then-reduce pattern; Fix testTempFile: write directly to target files, avoid shared.tmp race; plus 4 more (each listed in Not done yet)
Saved to /tmp/r6/out/c5-flaky/work/.termux-code/last-report.md — /report reprints this.
writes: 0 in project, 0 in home, 0 outside
Not done: missing Fix testCounter: use atomic increment or collect-then-reduce pattern; Fix testTempFile: write directly to target files, avoid shared.tmp race; plus 4 more (each listed in Not done yet)
```

### 12. Rolling-checksum delta sync — score 0 / 1, 0 lines

- **Answered routes:** `kilo/kilo-auto/free` 6,
  `kilo/recursive/flint-v1.1:free` 1, `apisfreellm/free-ai` 2,
  `apiaifree/free-ai` 1 kept task route decisions; 14 CLI calls. No BlockRun
  answer occurred in this run, so the old mixed BlockRun race identity was not
  observed live; the single-identity fix is covered by the regression test.
- **Exit / wall / wait:** exit 1; 1200.8 s; wait 283.9 s (23.9%).
- **Artifacts:** 0 lines; the 200 MB fixture stayed untouched.
- **Proof:** **FAIL** — `no sync tool script; files=none`.
- **Plain result:** no sync tool was written; later resumes spent their calls
  on provider errors until the budget ended.
- **Exact last user-facing lines:**

```text
Not done: missing Build sync tool with block-level rolling checksums; Create 200 MB test tree, change 3 files; Measure bytes transferred, assert < 5% of tree and Run full test suite and verify edge cases
Saved to /tmp/r6/out/c12-sync/work/.termux-code/last-report.md — /report reprints this.
writes: 0 in project, 0 in home, 0 outside
Not done: missing Build sync tool with block-level rolling checksums; Create 200 MB test tree, change 3 files; Measure bytes transferred, assert < 5% of tree and Run full test suite and verify edge cases
```

### 20. Refactor a god-file — score 0 / 1, 1,277 lines

- **Answered routes:** `flm/auto` 14, `kilo/kilo-auto/free` 21 kept task
  route decisions; 6 CLI calls (initial 354 s, then 5 resumes; all exit 1).
- **Exit / wall / wait:** exit 1; 1197.9 s; wait 349.7 s (29.3%).
- **Artifacts:** 1,277 authored lines — `src/compat.js` 1,175,
  `src/config.js` 28, `src/store.js` 28, `src/format.js` 17, `src/math.js` 9,
  `package.json` 20. (`package-lock.json` 1,854 lines from `npm install` is
  excluded from authored lines; harness raw count incl. lockfile and
  `node_modules` was 302,028 / after excluding `node_modules` 3,131.)
- **Proof:** **FAIL** — `modules=5 srcLines=1257 appLines=1201 shim=false`.
  The final `app.js` is back to the 1,200-line original (`app.orig.js`
  content); there are 5 modules, not 7, and no before/after coverage
  comparison file. The durable checklist now records both gaps:
  `split the 1200-line file into at least 7 modules … found 5 module file(s)`
  and `save a before/after coverage comparison — no coverage evidence file
  found`.
- **Plain result:** the split reached 5 modules and 1,257 lines, then the
  model restored `app.js` to the 1,200-line fixture content and never saved
  coverage evidence. The final call still had a "Still missing" reply; it
  exited 1 with completion state `partial`, **not** `verified_answer` exit 0
  like round 2.
- **Exact last user-facing lines:**

```text
Not done: missing Run baseline coverage for app.js; Create src/ directory and split app.js into modules (config, math, format, store, compat); plus 14 more (each listed in Not done yet)
Saved to /tmp/r6/out/c20-godfile/work/.termux-code/last-report.md — /report reprints this.
writes: 0 in project, 0 in home, 0 outside
Still missing: checked file: app.js; checked file: app.orig.js; checked file: src/compat.js; plus 5 more in the full report
```

## What changed and what the live run showed

1. **Native-tool gate in the all-dropped fallback** — `rankFastRoutes` now
   filters to tool-capable routes even in the all-dropped fallback (operator
   `source:'gateway'` routes keep native tools themselves); no tool-capable
   route returns an empty plan / `FailoverError` instead of sending
   `tools=required` to `vireonix/auto`, BlockRun or another tool-less route.
   Live: zero tool-less answers in all six prompts. Covered by regression
   test fix 1.
2. **Final JSON and fresh report on every exit** — `bin/termux-code.mjs`
   writes the final JSON payload, refreshes the report, and flushes stdout on
   budget/time-window/outage/signal paths. Live: all 68 calls across the six
   prompts had parseable JSON and a fresh report; 0 zero-byte stdout calls and
   0 stale reports (round 2: 5 of 6 final sessions had 0-byte stdout/stale
   report). Covered by fix 2.
3. **Reject "Still missing" replies from verified** — `reply-guard.mjs`
   `replySaysStillMissing`, `completion-state.mjs` marks such replies partial,
   `not-done.mjs` lists them, and the verify-stage, syntax-only, finish-gate
   and step-budget endings all refuse to verify them. Live: c20's final call
   contains "Still missing" and ended exit 1 / partial (round 2 exited 0 and
   claimed verified), and every c20 call ended exit 1. Covered by fixes 3 and
   3b.
4. **Cut fast-route churn and wait share** — sticky last-good route per task
   kind, shorter fast re-walk (`maxRetries: 1`, 45 s), per-model timeout
   parking instead of batch-wide provider parking. Live wait share on
   c2/c3/c5/c12/c20 dropped from 60.8–78.7% in round 2 to **18.6–30.0%**;
   c1 was ~77% because its provider errors (AbliteratedAI auth/no-answer)
   dominated late slices. Covered by fix 4.
5. **Proof reserve, c1/c20 proof rules and one route identity** —
   `proofReserveMsFor` reserves 180 s (25% at 600 s+, 15% below);
   c1's proof now requires `--help`, atomic state writes and corrupt-state
   recovery; c20 requires ≥7 modules, ≥1,100 module lines, a ≤12-line re-export
   shim and before/after coverage percentages; route identity uses the served
   winner model. Live: **c1 proof passed**; c20's checklist correctly flagged
   the 5-module split and missing coverage; the c12 route-identity mismatch    did not occur (no BlockRun answers), and the regression test covers fixes
   5/5b.
6. **Progress-preserving continuation and output** — resume recovery keeps the
   original prompt and durable notes (full prompt stored in the notes marker),
   continues from existing files instead of restarting, and the c1/c20 proof
   guidance is pinned into the notes. Live: c20's resume kept the original
   prompt in notes and the full-split/coverage checklist (not `continue`), and
   c1 resumed from existing scraper files; c20 still ended with 5 modules and
   restored `app.js`, so the 20,000-line goal was **not** reached. Covered by
   fixes 6/6b.

## Fixes that did not work / open gaps

- **Only 1 of 6 live proofs passed.** c2's seed script crashes; c3, c5 and c12
  wrote no files (provider errors and exhausted routes dominated resumed
  slices); c20 stopped at 5 modules, restored `app.js` to the original
  1,200-line fixture and saved no coverage comparison.
- **Wait share for c1 is not exact.** The harness proof crash lost c1's row;
  ~77% is reconstructed from failed-route waits (927 s of 1,199.8 s), and the
  last lines come from the fresh report.
- **Output target not raised.** 1,749 authored lines (1,277 of them in c20's
  partially reverted split) is 36.4% of the linear 20,000-line trajectory;
  progress-preserving resume and the proof reserve improved behavior but did
  not make the small models finish these tasks.
- **Provider exhaustion remains the main blocker.** Many resumed calls ended
  `provider_error` after ~120 s waits (AbliteratedAI auth/no-answer, parked
  fast routes). No cap bypass was attempted.
- The harness c1 proof crash was a harness bug (`args` declared inside `try`),
  fixed in `benchmarks/25-prompts-round3-harness.mjs`; the main app code was
  not changed after the suite run below.

## Full suite and regression tests

- Added `tests/25-prompts-round2-fixes-2026-12-28.test.mjs` (9 tests, all
  passing): native-tool gate/all-dropped fallback + gateway exemption; proof
  reserve; "Still missing" rejection in completion state; verify-stage
  Still-missing refusal; sticky route/per-model park; c1 scraper checklist;
  c20 split/coverage checklist; one route identity; checkpoint continuation;
  bare `continue` restoring the original prompt/notes.
- Full suite:
  `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`
  → **4,946 tests / 631 suites passed, 0 failed** (475,019 ms).
- No refusal, censorship, safety or provider-guardrail logic changed; no
  working route was changed; the worker was not deployed.
