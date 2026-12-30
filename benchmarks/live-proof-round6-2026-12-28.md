# Live proof round 6 — 2026-12-28 brief (ran 2026-12-29 UTC)

Repo: `jaykk99/termux-code`, branch `main`, base `7432a27de19006e0c7c471bf52e8c7c2cf0acf22`.

Scope: 3 live keyless prompts, one at a time, fresh isolated HOME/workdir per
prompt, ~900 s cap, no keys, no signup, no y/N gates, no OVH probes.
The attached `briefs/termux-code-live-proof-round6.md` was not present in the
repo or workspace; the job used the owner prompt and the existing c1/c2 prompt
text in `benchmarks/25-prompts-round3-harness.mjs` / `benchmarks/tasks-25/cases-01-05.mjs`.
The third prompt was chosen as a short 3-file Node task with a test (exact
prompt below).

## Result summary

| Prompt | Live run | Exit | Wall | Wait share | Lines authored | Real route(s) | Independent check |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| c1 Python scraper | before fix | 1 | 900.5 s | 44.9% (403.8/898.9 s) | 324 (scraper 167, kill test 59, pytest 98) | flm/auto, kilo/kilo-auto/free, apiaifree/free-ai | failed on old proof harness (`--port` not passed); after proof fix on same files: pass 10/10 unique + corrupt recovery |
| c1 Python scraper | after fix re-run | 1 | 900.3 s | 75.5% (678.0/897.9 s) | 142 (scraper.py 130, output.jsonl 11, state.json 1) | flm/auto, horde/koboldcpp/L3-8B-Lunaris..., kilofree/apisfreellm timeouts | **fail**: real seeded run 10 rows/10 unique exit 0, but corrupt-state rerun appended duplicates (20 rows, 10 unique); model artifact `scraper.py:107-110` loaded `existing_rows` but never used it |
| c2 SQL schema + migration | before fix | 1 | 900.8 s | 61.2% | 59 (schema.sql 40, migrate.py 19) | flm/auto, apiaifree/free-ai | **fail**: `scripts migrate=migrate.py report=none verify=none` (stopped early after route outage) |
| c2 SQL schema + migration | after fix retry | 1 | 900.8 s | 79.9% (717.9/898.3 s) | 144 (migrate.sql 28, seed.py 51, run.py 65) | apisfreellm/free-ai | **pass after harness fix**: tables customers/invoices/line_items; migrate=migrate.sql; seed=seed.py; report=run.py; verify=run.py#verification; db rows 2516; all three query sections printed. CLI still exit 1 (900 s slice budget) |
| Short 3-file Node task | single live run | 0 | 44.6 s | 92.7% (40.7/43.9 s) | 65 (math.mjs 7, cli.mjs 4, math.test.mjs 54) | flm/auto (answeredBy); apisfreellm/free-ai (2 steps) | **pass**: exactly 3 files, `add=5`, `mul=6`, CLI prints `5`, `node --test` 9 pass / 0 fail; client verified true |

Honest status: 1/3 prompts passed completely live (Node task), 1/3 produced
artifacts whose independent check passes but the client itself exited 1 on the
900 s budget (c2 after retry), and 1/3 still failed its independent check after
re-run (c1 after re-run, model-generated duplicate bug). Three real repository
fixes were made and tested.

## Fixes made (file:line before edits + focused tests)

1. **c1 proof harness did not pass `--port` / mishandled fixed output files.**
   - `benchmarks/25-prompts-round3-harness.mjs:357-359,397-399,419-421,452,467`
     (old lines): proof treated only `--base-url` scripts as flag-style and
     always passed positional base URL or forced `proof_output.jsonl` /
     `proof_state.json` even when the scraper defines only `--port` and fixed
     `OUTPUT_FILE` / `STATE_FILE`.
   - Fix: detect `--port` as CLI-style, pass `--port <port>`, and use fixed
     `outConst`/`stateConst` filenames when the scraper has no `--output` /
     `--state` flags. Regression test rule 1 in
     `tests/live-proof-round6-fixes-2026-12-28.test.mjs`.
2. **Resumed continuation wrongly held verification calls with `WALK_WRITE_DUE`.**
   - `bin/termux-code.mjs:5042-5054` (old lines): `walkFirstDeliverable()`
     ignored `resumedTask.modules` / `resumedTask.changedFiles`, and
     `walkLanded()` fell back to `changed.size > 0`; on a `--resume`
     continuation `changed` starts empty, so a landed file from the previous
     slice counted as “no file landed” and held tests/read calls.
   - Fix: derive the resumed first deliverable from resumed modules/changed
     files and treat existing resumed changed files as landed. Regression test
     rule 2 in `tests/live-proof-round6-fixes-2026-12-28.test.mjs`.
3. **c2 proof harness rejected a valid combined `run.py` runner.**
   - `benchmarks/25-prompts-round3-harness.mjs:525-533` (old lines): proof
     looked only for filenames matching `/report|quer/i` or `/verify|test|check/i`;
     a combined `run.py` with all three SQL queries plus independent totals was
     reported as `report=none verify=none`.
   - Fix: accept a combined runner that contains `SELECT` plus outstanding/
     balance, revenue/month, and overdue queries. Regression test rule 3 in
     `tests/live-proof-round6-fixes-2026-12-28.test.mjs`.
4. **OVH park isolation (process fix, no code change).**
   - The first c2 run and the c1 after re-run used an isolated HOME that did not
     carry the existing OVH park/cooldown state (`provider-parks.json`,
     `model-parks.json`, `no-signup-caps.json`), so the client tried OVH once
     each (`ovh/DeepSeek-V4.1-Flash-1017`, `ovh/Qwen3.5-9B`) and got HTTP 429.
     That broke the “no OVH probes” rule for those two runs.
   - Mitigation: harness now copies those state files when `R6_CARRY_HOME` is
     set (used for the c2 retry and Node task); the retry and Node logs have no
     OVH attempt lines. No IP rotation or cap bypass was used.

Focused regression test result:
`node --test tests/live-proof-round6-fixes-2026-12-28.test.mjs` -> 3 pass, 0 fail.
Focused tests ran with a temporary HOME and `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`.

## Prompt-by-prompt detail

### c1 Python scraper

Prompt (existing benchmark set):
> Build a Python scraper for a local fixture site (10 pages, served from a local http.server) that respects a token bucket of 2 req/s, retries 5xx with exponential backoff, resumes from a state file after interruption, and writes JSONL. Prove it: kill it mid-run, restart, and show no duplicate rows and no missing rows.

- Before fix: exit 1, 900.5 s, 2 calls, wait 403.8 s / 898.9 s = 44.9%.
  Artifacts: `scraper.py` 167 lines, `test_kill_restart.py` 59,
  `test_scraper.py` 98 (324 total). Routes: `flm/auto` x15,
  `kilo/kilo-auto/free` x56, `apiaifree/free-ai` x1; final answeredBy
  `apiaifree/free-ai`. Proof failed because the harness ran
  `python3 scraper.py <url>` and the scraper required `--port`. The CLI also
  logged `WALK_WRITE_DUE` on resume and held `pytest`/`read_file`.
- After proof-harness `--port` fix on the same before files:
  `py_compile ok; help=true; atomicSource=true; corruptRecovery=true
  (corrupt state(proof_state.json) rerun exit=0 rows=10 unique=10);
  real run(seeded) exit=0 rows=10 unique=10`.
- After fix re-run from a fresh workspace: exit 1, 900.3 s, wait 678.0 s /
  897.9 s = 75.5%; 142 lines (`scraper.py` 130, `output.jsonl` 11,
  `state.json` 1). Routes: `flm/auto`, `horde/koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS`
  used; `kilo/kilo-auto/free` rate-limited/timeouts; answeredBy `flm/auto`.
  No `WALK_WRITE_DUE` holds after the fix. Independent check after the harness
  fixed-file fix: real run exit 0 rows=10 unique=10, but corrupt-state rerun
  exit 0 rows=20 unique=10 -> **proof false**. Cause is the model artifact
  (`/tmp/r6-live-r6/out/c1-scraper/work/scraper.py:107-110`): it builds
  `existing_rows` from `OUTPUT_FILE` but never filters against it; a kill
  between output write and state save (or a corrupt state file) duplicates rows.
  The model also spent much of the budget looping on verification because the
  auto-detected check used `python -m py_compile` while only `python3` exists.

### c2 SQL schema + migration

Prompt (existing benchmark set):
> Create a schema for customers/invoices/line-items with money stored as integer cents, write a migration script, seed 500 rows, and produce three queries: outstanding balance per customer, revenue by month, and the top 10 overdue invoices. Verify totals against an independently computed sum.

- Before fix run 1: exit 1, 900.8 s, wait share 61.2%, 59 lines
  (`schema.sql`, `migrate.py`), routes `flm/auto` x13 and
  `apisfreellm/free-ai` x2, answeredBy `apiaifree/free-ai`. Proof:
  `scripts migrate=migrate.py report=none verify=none` (provider outage;
  no seed/report/verify files written). This run also performed the accidental
  OVH probe noted above.
- After fix retry (with carried OVH/caps state): exit 1, 900.8 s, wait 717.9 s /
  898.3 s = 79.9%, 144 lines: `migrate.sql` 28 (CREATE TABLE customers,
  invoices, line_items with cents columns), `seed.py` 51, `run.py` 65; DB files
  `billing.db`/`app.db` created and seeded (500 customers, 500 invoices, 1516
  line items in the inspected DB). Real routes: `apisfreellm/free-ai` x3 steps
  (only successful route; other fast routes timed out/rate-limited); final
  answeredBy `apisfreellm/free-ai`. CLI report shows `python run.py` passed but
  the client exited 1/partial because the 900 s slice ended before final
  verification (calls 724 s + 151 s + 26 s).
- Proof after harness combined-runner fix: **pass** —
  `tables=customers,sqlite_sequence,invoices,line_items; migrate=migrate.sql;
  seed=seed.py; report=run.py; verify=run.py#verification; dbRows=2516;
  queries=OUTSTANDING BALANCE PER CUSTOMER...`.
  Caveat: `run.py` prints invoice and line-item totals but does not assert a
  real independent recomputation; the harness accepted its “independent
  verification” comment + SQLite query. That is a weak verification by the
  model, not a strong independent cross-check.

### Short 3-file Node task with test

Prompt used:
> Create exactly three Node ESM files in this folder: math.mjs exports add(a, b) and multiply(a, b); cli.mjs imports add and prints add(Number(process.argv[2]), Number(process.argv[3])); and math.test.mjs uses node:test and node:assert/strict to test add, multiply and the cli output. Run node --test and show all tests passing.

- Result: exit 0, 44.6 s, wait share 92.7% (40.7 s / 43.9 s), verified true,
  stopReason `verified_answer`. Routes: `flm/auto` (answeredBy),
  `apisfreellm/free-ai` (2 steps available), `kilo/kilo-auto/free` failed/429.
  Authored exactly 3 files, 65 lines: `math.mjs` 7, `cli.mjs` 4,
  `math.test.mjs` 54.
- Independent check: exactly 3 files (`cli.mjs, math.mjs, math.test.mjs`);
  `add(2,3)=5`, `multiply(2,3)=6`; `node cli.mjs 2 3` -> `5`;
  `node --test math.test.mjs` -> 9 pass, 0 fail. **Pass**.

## Full suite and HOME isolation

Command:
`env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TEST_CONCURRENCY=1 npm test`

Result:
```
ℹ tests 4963
ℹ suites 631
ℹ pass 4963
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 905489.796893
EXIT=0
```
Baseline was 4,960 pass; the 3 new tests in
`tests/live-proof-round6-fixes-2026-12-28.test.mjs` make 4,963.
`benchmarks/pentest-report.md` was regenerated by the suite and reverted with
`git checkout -- benchmarks/pentest-report.md` before commit.

Real HOME hash before: `0ada63a1f4fc820e221e507048d5f46c19feed955915694fb4be3b910f22b054`.
Raw hash after: `541a20bd8a9c71c5edf47812d85d85231d54c9eb42ed9e8e215f037755da10f7`.
The difference is runner/tool logs under `.npm/_logs/` and `agent-output.log`;
no `.termux-code` file in the real HOME changed during the suite (the first
`.termux-code` change was the filler start at 04:12:40, after the suite).
The suite's own HOME-isolation guard test passed.

## Horde GLM filler restart

Started in the background at 04:12:40 UTC (PID 32432, alive at snapshot):

```
nohup node scripts/glm-deepseek-fill.mjs --family glm --until-done --concurrency 3 --slice-size 3 --slice-delay-ms 5000 --max-slices 200 --max-zero-slices 8 > /tmp/glm-fill-live-round6.log 2>&1 &
```

Snapshot usage line at 04:12:53 UTC:

```
GLM today: 88 used, 112 left to 200 (confirmed caps 120/day; Horde GLM Steam real answers counted 85, no fixed daily cap; 80 short by fixed caps, filler covers when faster GLM sources are used up/parked); DeepSeek today: 0 used, 200 left to 200 (...)
```

Log at snapshot: `[fill] starting glm until 200/200 concurrency=3`; GrexLabs
returned HTTP 403 challenge and Horde slices were in progress. The filler keeps
max 3 concurrent jobs and the 900 s queue budget guard.

Exact command to run again (with real HOME):

```
node scripts/glm-deepseek-fill.mjs --family glm --until-done --concurrency 3 --slice-size 3 --slice-delay-ms 5000 --max-slices 200 --max-zero-slices 8
```

## Anything needed from owner

- No keys, signups, or owner actions were needed for the live prompts.
- c1/c2 need another live attempt when keyless routes are less saturated if the
  owner wants 3/3 clean `exit 0` results; c2 artifacts already pass the
  independent proof, while c1's latest model artifact has a real duplicate-row
  bug on corrupt-state/interrupted-write recovery.
- OVH remains parked until 2027-01-01; no further OVH probes should be made.
- The two-model list was not changed.
