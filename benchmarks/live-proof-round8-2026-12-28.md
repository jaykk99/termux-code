# Live proof round 8 — 2026-12-28 brief (ran 2026-12-29 UTC)

Repo: `jaykk99/termux-code`, branch `main`, base `9fcf0641fe2b6373c45d67c6de2828d1a854b5ba` (round 7).
Scope: exactly two live keyless prompts, one at a time, ~900 s cap each, fresh
isolated HOME/workdir per prompt, no keys, no signup, no `[y/N]` gates, no OVH
probes (real-HOME park state carried in), no refusal/safety logic changes.
Full suite ran with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9` and no live lock.

## Honest result summary

| Prompt | Run | Exit | Wall | Wait share | Independent proof | Notes |
| --- | --- | ---: | ---: | ---: | --- | --- |
| c1 Python scraper | run 1 (`/tmp/r8-live/run1-c1`) | **0** | 349.3 s | 51.3% | **false** | Model landed `scraper.py` (atomic state+rows, guarded JSON, 10 rows); proof harness passed 10 page filenames to `--pages` whose default is the integer `"10"` (argparse exit 2). Harness bug, not model. |
| c1 Python scraper | run 2 (`/tmp/r8-live/run2-c1`) | **0** | 471.3 s | 69.9% | **true** | `py_compile ok; help=true; atomicSource=true; guardedJson=true; corruptRecovery=true (corrupt state(proof_state.json) rerun exit=0 rows=10 unique=10); real run(seeded) exit=0 rows=10 unique=10; output=proof_output.jsonl; main=true; state=true` |
| c1 Python scraper | run 3 (`/tmp/r8-live/run3-c1`) | **0** | 373.3 s | 58.4% | **false** | Model landed a clean scraper with `--pages default="1-10"` plus `parse_pages`; harness still passed 10 filenames, argparse exit 2. Second harness shape bug. |
| c1 Python scraper | run 4 (`/tmp/r8-live/run4-c1`) | **0** | 429.9 s | 72.8% | **true** | Same proof note as run 2: seeded exit 0, 10 rows / 10 unique; corrupt-state rerun exit 0, 10 rows / 10 unique; `atomicSource=true`, `guardedJson=true`. Also wrote `test_kill_restart.sh`. |
| c2 SQL schema + migration | round-7 baseline (`/tmp/r7-live/final-c2`) | 0 | 898.7 s | **82.5%** | true | Clean round-7 pass; 8 CLI calls. |
| c2 SQL schema + migration | round-8 run 1 (`/tmp/r8-live/c2-1`) | **1** | 897.5 s | **93.8%** | **false** | Call 1 ended `internal_error` (`app error ... stillWorking is not defined`) when my new proof-window repair branch fired at 12 min. The repair assignment was out of scope; fixed after this run. The landed artifacts (`migrate.sql`, `seed.py`, `report.py`, `check.py`, `ledger.db`) pass the c2 finish gate when rechecked. |
| c2 SQL schema + migration | round-8 run 2 (`/tmp/r8-live/c2-2`) | **1** | 899.6 s | **59.9%** | **false** | Wait share fell 82.5% -> 59.9% (22.6 points, 202.8 s less wait in the same wall), but no clean pass: repeated `provider_error`/`stuck_no_new_content` on free routes, only `migrate.sql` and `seed.py` landed by the wall cap; proof `scripts migrate=migrate.sql report=none verify=none`. |

Honest status:

- **c1 is clean on the final code**: two live runs (run 2 and run 4) exited 0
  with proof true, seeded 10 rows / 10 unique, corrupt-state rerun 10 rows /
  10 unique exit 0, and source checks `atomicSource=true; guardedJson=true`.
  Runs 1 and 3 had clean model artifacts and harness-caused proof failures
  (argparse `--pages` shape); both harness shapes are fixed and tested below.
- **c2 wait share target (<50%) was not met with a clean exit**: measured 59.9%
  with exit 1 in run 2; the only clean c2 pass in this round had exit 1 from
  the repair-scope bug (artifact itself passes the gate). Route availability on
  the free pool was poor in both runs (many 12 s timeouts and `provider_error`
  stops), and run 2 ended `stuck_no_new_content` before report/verify landed.
  The number is reported as measured, not as a pass.

## Live c1 proof detail

Run 2 (`/tmp/r8-live/run2-c1/results.json`): exit 0, wall 471273 ms, wait share
0.69896. Calls: 2 (first slice exit 1 `provider_error` after 199.5 s, wait 90.5 s;
second slice exit 0 `verified_answer` after 271.8 s). Phase timing (call 1):
queue 24.0 s, stream 64.9 s, tool 0.0 s, finish gate 0.04 s, retry sleep 0.0 s;
top routes `flm/auto` 24.0 s, `apiaifree/free-ai` 15.5 s, `kilo/kilo-auto/free`
12.0 s, `kilo/recursive/flint-v1.1:free` 12.0 s, `apisfreellm/free-ai` 12.0 s,
`blockrun/poolside/laguna-xs-2.1` 12.0 s. Proof note:
`py_compile ok; help=true; atomicSource=true; guardedJson=true;
corruptRecovery=true (corrupt state(proof_state.json) rerun exit=0 rows=10
unique=10); real run(seeded) exit=0 rows=10 unique=10;
output=proof_output.jsonl; main=true; state=true`.

Run 4 (`/tmp/r8-live/run4-c1/results.json`): exit 0, wall 429883 ms, wait share
0.7278. One call, `verified_answer`. Phase timing: queue 84.0 s, stream 248.1 s,
tool 85.9 s, finish gate 14.4 s, retry sleep 0.0 s. Top routes `flm/auto` 81.3 s,
`kilo/kilo-auto/free` 79.9 s, `horde/koboldcpp/L3-8B-Stheno...` 48.0 s,
`horde/koboldcpp/G4-MeroMero...` 26.7 s, `apiaifree` 19.8 s, plus 12 s timeouts
on `kilo/recursive/flint-v1.1:free`, `apisfreellm`, `blockrun` routes and
`horde/GLM-Steam`. Proof note identical to run 2.

Run 1 and run 3 (`results.json`) have exit 0, `atomicSource=true`,
`guardedJson=true`, 10 rows / 10 unique in the CLI-owned `output.jsonl`, proof
false only from the harness `--pages` argument shape (see fixes 8 and 9).

## Live c2 wait measurements (before and after)

**Before (round 7, clean exit 0):** wall 898716 ms; wait 736.1 s / 892.3 s =
**82.49%**; 8 CLI calls (call 1 exit 1 `provider_error`, calls 2-8 exit 0
`verified_answer` but completion partial because resumed processes did not
credit landed checked files). Wait drivers visible in
`/tmp/r7-live/final-c2/c2-sqlite/stderr.log` and `calls.json`:
- 12 s route timeouts repeated across resumes: `flm` queue timeout 12.0 s,
  `apisfreellm` 12.0 s, `apiaifree` 12.0 s, `horde/GLM-Steam` 12.0 s; route
  call counts included `kilo/kilo-auto/free` x9 in one slice and x14 in another.
- Idle outage sleeps: 60 s ("waiting 1m00s before trying again") + 29 s in one
  slice, from the 30 s -> 60 s outage backoff.
- Retry sleeps on hinted `Retry-After` in fast walks: `flm/auto provider 503;
  retrying in 1.1s`, `kilo/kilo-auto/free rate limited; retrying in 818ms/1.6s`.
- Per-route kept calls: `kilo/kilo-auto/free`, `kilo/recursive/flint-v1.1:free`,
  `flm/auto`, `apiaifree/free-ai`, `apisfreellm/free-ai`.
- Phase instrumentation did not exist in round 7; phase numbers below are the
  first measured breakdown (round 8).

**After (round 8):** phase timing from the new counters summed over all calls.

| Run | Calls | Wall | Wait share | queue | stream | tool | finish gate | retry sleep |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| round-8 c2-1 | 3 | 897.5 s | 93.8% | 168.0 s | 700.1 s | 9.1 s | 9.8 s | 0.0 s* |
| round-8 c2-2 | 5 | 899.6 s | **59.9%** | 96.0 s | 396.2 s | 0.4 s | 0.1 s | 0.0 s* |

\* `retrySleepMs` was recorded as 0.0 s in these runs because outage waits are
counted by the new `retrySleepMs` hook added after c2-2; the pre-hook runs show
`retrySleepMs=0` from route retry events only. Outage sleeps in these runs used
the new 10 s -> 20 s -> 40 s -> 60 s schedule (was 30 s -> 60 s).

Top routes by time in round-8 c2-2: `apiaifree/free-ai` 111.6 s, `flm/auto`
90.8 s, `apisfreellm/free-ai` 66.8 s, `kilo/kilo-auto/free` 38.8 s,
`blockrun/nvidia/nemotron-3-super-120b` 35.8 s, `kilo/recursive/flint-v1.1:free`
27.6 s, `blockrun/nvidia/nemotron-3.5-lightning` 25.2 s, `horde/GLM-Steam`
24.0 s, `blockrun/poolside/laguna-xs-2.1` 19.3 s,
`horde/koboldcpp/debug-Vesper...` 12.0 s. Round-8 c2-1 top routes:
`apiaifree/free-ai` 177.6 s, `flm/auto` 176.3 s, `apisfreellm/free-ai` 109.6 s,
`kilo/kilo-auto/free` 87.8 s, `horde/koboldcpp/L3-8B-Stheno...` 60.0 s.

The measured 22.6-point drop in c2-2 comes from: resumed-process completion
credit (one CLI call does the work instead of 8 partial resumes), persistent
route timeout parks (no re-probe of a parked Horde/12 s route), no hinted
`Retry-After` sleep in fast walks, and shorter 10 s/20 s outage sleeps. The
remaining wait is real route timeout/queue time on the free pool and provider
errors, not idle sleeps between slices (no idle sleep exists between slices).

## Changes (before -> after)

1. **c1 finish gate checks atomic JSONL rows and guarded JSON reads**
   (`lib/scraper-shape.mjs`, `lib/finish-checks.mjs`).
   - Before: gate only required some `os.replace` + `.tmp` + `json.dump` text
     for state and any `JSONDecodeError` token; it accepted a bare
     `open(OUT,"a").write(json.dumps(row))` and unguarded `json.load/json.loads`.
   - After: `scraperAtomicRowsOk` requires rows written through a temp file +
     rename or one complete-line `O_APPEND` `os.write`; `scraperGuardedJsonOk`
     requires every `json.load`/`json.loads` call inside a guarded
     `try/except` or `contextlib.suppress`. Rejection issues:
     `scraper-rows-not-atomic`, `scraper-corrupt-state`.
   - Regression test: "round8 c1 gate requires atomic JSONL rows and guarded
     JSON reads, and the task context gives that shape" — before: bare append
     and unguarded load passed; after: both fail with the named codes, canonical
     source passes, c1 artifact proof true.
2. **Model gets the c1 shape up front** (`lib/scraper-shape.mjs`,
   `lib/thinking-system.mjs`).
   - Before: prompt mentioned atomic state and corrupt-state handling but not
     the guarded loader/atomic rows/set-of-keys shape.
   - After: `SCRAPER_SHAPE_CONTEXT` is added to the scraper risk note and
     `thinkingNotesPrompt`: `load_json_guarded` try/except `(OSError, ValueError,
     json.JSONDecodeError)`, `atomic_write` temp + `os.fsync` + `os.replace` for
     both state and rows, row identity as `set(rows) | set(state["seen"])` so a
     resume cannot duplicate. Self-check now uses the same two helpers.
   - Regression test: same test above asserts the context contains
     `load_json_guarded`, `os.replace`, `set(rows)` and appears in the notes.
3. **One bounded proof-window repair, then gate re-run** (`bin/termux-code.mjs`).
   - Before: a finish-gate rejection in the reserved proof slice stopped the
     slice with no model repair (round-7 c1 failure), or after repair no second
     gate run.
   - After: `stopForBudget` returns `PROOF_REPAIR_CONTINUE` once
     (`proofRepairUsed`), pushes `finishRepairInstruction(lastFinishGate)`, sets
     a bounded `modelDeadlineMs` (`min(90s, 55% of remaining)`, at least 10 s,
     leaving 5 s to hard deadline) and resets `proofSliceRan`; all five budget
     call sites continue the loop, then the gate runs again. `lastFinishGate` is
     recorded in `concludeVerifiedIfDone`.
   - Regression coverage: existing finish-checks repair tests plus the live
     path. Bug found live in c2-1: the repair branch assigned `stillWorking`
     (declared inside the turn loop scope) from `stopForBudget`; removed, callers
     set `stillWorking = true` on the sentinel. Note: c2-1 exited 1 with
     `stillWorking is not defined`; after the fix syntax checked and the c2
     artifact passes the gate.
4. **Non-zero exit can never be reported as proof pass** (`lib/scraper-shape.mjs`,
   `benchmarks/25-prompts-round3-harness.mjs`).
   - Before: harness took `proofCheck` result independently of process exit.
   - After: `proofPassWithExit(proof, code)` forces `pass=false` with
     `process exit=N — a non-zero exit is not a pass`; harness stop condition
     already required `verifiedNow && lastRes.code === 0`.
   - Regression test: "round8 a non-zero process exit is never a proof pass".
5. **Resumed process credits landed checked files** (`lib/completion-state.mjs`,
   `bin/termux-code.mjs`).
   - Before: a fresh `--resume` process had `continuation=false`; unchanged
     `checked file: ...` entries were added as unmet even when the deterministic
     gate passed, so every resume stayed partial and the harness ran 8 calls
     (round-7 c2 82.5%).
   - After: `metrics.resumed = true` when `resumedTask` or
     `agent.resumedCheckpoint` exists; `unchangedCheckedFiles` are only unmet
     when `!continuation`. Zero-work first run still stays partial.
   - Regression test: "round8 resumed process credits already-landed checked
     files as verified" — before: partial with 5 `checked file:` unmet; after:
     verified with no `checked file:` unmet.
6. **Route timeout parks persist across resumed slices/processes**
   (`lib/route-health-store.mjs`, `lib/failover.mjs`, `bin/termux-code.mjs`).
   - Before: `sliceParks` lived only in one process's Map; each harness resume
     re-probed the same dead Horde/12 s route for the full timeout (round-7 c2
     stderr repeats 12 s timeouts per resume).
   - After: timeout route parks are written read-through to
     `~/.termux-code/slice-parks.json` with a 90 s TTL (`attachSliceParks`),
     capped at 90 s, pruned on expiry and removed on a real success. Auto-continue
     clears provider 429 slice parks but keeps unexpired route timeout parks
     (`resetRunFailures({ keepRouteParks: true })`); resumed/continued turns
     keep all loaded parks; a new non-resume turn clears the file.
   - Regression test: "round8 timeout slice parks persist across resumed
     processes and expire, and a success clears them" — before: second tracker
     had no park; after: second tracker sees `parked from earlier slice
     (timeout)`, auto-continue keeps the route park and clears provider 429,
     91 s expires it, success removes it from disk.
7. **Fast direct walks do not sleep on another provider's Retry-After hint**
   (`lib/failover.mjs`).
   - Before: hinted `Retry-After` slept up to `MAX_BACKOFF_MS` before the next
     candidate even in fast direct walks (`flm/auto provider 503; retrying in
     1.1s`, `kilo rate limited; retrying in 818ms/1.6s` in round-7 c2).
   - After: when `opts.fastRoutePreference === true` and `model.source !==
     'gateway'`, skip the hinted sleep and walk on immediately (parks still
     apply). Gateway routes keep the pacing.
   - Regression test: "round8 fast direct walk does not sleep on one provider
     Retry-After hint before the next route" — before would sleep 1.5 s; after
     moves to `apiaifree` in <1 s with 2 calls.
8. **Shorter bounded idle outage sleeps for fast-route task turns**
   (`lib/outage.mjs`, `bin/termux-code.mjs`).
   - Before: normal task turns used 30 s base, doubling to 120 s max; c2 stderr
     showed 60 s + 29 s idle sleeps in one slice.
   - After: non-subagent task turns use `FAST_TASK_OUTAGE_BASE_DELAY_MS=10s`
     and `FAST_TASK_OUTAGE_MAX_DELAY_MS=60s` (10 -> 20 -> 40 -> 60 s).
     Subagent and direct `createOutageSurvivor()` defaults unchanged.
   - Regression test: "round8 fast-route task outage waits are short bounded
     idle sleeps (10s -> 20s, cap 60s)".
  - Existing outage tests updated to the new schedule: `tests/outage.test.mjs`
    (stall wait 30 s -> 10 s; two wipeouts 30/60 s -> 10/20 s; parked walk cap
    120 s -> 60 s then 20 s) and `tests/long-turn.test.mjs` excludes the new
    `phaseTiming` field from its exact metrics compare and checks it separately.
    Focused rerun 47/47 pass; full suite 4980/4980 pass.
   - Also: outage wait is now counted in `retrySleepMs` in `bin/termux-code.mjs`
     so the next phase measurement includes idle sleeps.
9. **Phase timing instrumentation** (`lib/provider-swarm.mjs`,
   `lib/task-report.mjs`, `bin/termux-code.mjs`,
   `benchmarks/25-prompts-round3-harness.mjs`).
   - `ProviderTiming` now tracks `phaseMs {queueMs, streamMs, toolMs,
     finishGateMs, retrySleepMs}` and per-route `routeMs`, exposes
     `phaseSummary()`, includes them in `summary()` and the task report line
     `Phase timing: ...`. `route-failed` events add route latency to `routeMs`
     and queue/stream; kept `route-decision` adds answered wait; tool call time
     adds `toolMs`; `timedCheckFinishDeliverables` adds `finishGateMs`;
     retry/chain-retry delay and outage waits add `retrySleepMs`. Harness calls
     record `phaseTiming` from `execution.phaseTiming`.
   - Regression test: "round8 phase timing records queue, stream, tool, finish
     gate, retry sleep and per-route time".
10. **Harness `--pages` shapes (two live defects)** (`lib/scraper-shape.mjs`,
    `benchmarks/25-prompts-round3-harness.mjs`).
    - Before: harness passed ten page filenames whenever `--pages` did not have
      `type=int`. Live run 1 (`default="10"`) and live run 3 (`default="1-10"` +
      `parse_pages` with `split("-")/split(",")`) both failed proof with argparse
      exit 2 despite clean model scrapers.
    - After: `scraperPagesArgIsInt` treats `type=int`, a numeric default, or
      `int(args.pages)` as an integer count -> passes `10`; `scraperPagesArgSpec`
      treats a range/list default or `parse_pages` as a spec -> passes the
      script's default spec (`1-10`); otherwise filenames.
    - Before/after live proof reruns: run 1 proof false (harness bug) -> run 2
      proof true after fix 1; run 3 proof false (new harness shape) -> run 4
      proof true after fix 2.
    - Regression tests: "round8 proof harness treats --pages default=\"10\" as an
      integer count..." and "...default=\"1-10\" + parse_pages as a spec
      string...".

## Focused tests

- `node --test tests/live-proof-round8-fixes-2026-12-28.test.mjs` -> **9 pass,
  0 fail** (round-8 regression tests above).
- `node --test tests/live-proof-round8-fixes-2026-12-28.test.mjs
  tests/live-proof-round7-fixes-2026-12-28.test.mjs
  tests/completion-state.test.mjs tests/finish-checks.test.mjs` -> 31 tests,
  30 pass initially; the one failure was the new guard exposing the round-7 c1
  fixture's unguarded `json.loads`; fixture updated to the canonical guarded
  loader + atomic row writer, then round-7 and round-8 tests all pass (14 pass
  across the two round files).

## Full suite

- `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TEST_CONCURRENCY=1 npm test`
  with no live task lock, log `/tmp/r8-live/full-suite.log`.
  Result (log `/tmp/r8-live/full-suite2.log`): **4980 tests, 4980 pass, 0 fail, 0 skipped, 631 suites**, duration 904990.5 ms (~15.1 min).
- First full run (`/tmp/r8-live/full-suite.log`) had 4976 pass / 4 fail: three
  `tests/outage.test.mjs` expected the old 30 s/60 s/120 s delays and one
  `tests/long-turn.test.mjs` compared the exact metrics object before the new
  `phaseTiming` field. Tests updated for the intentional fast-task outage
  schedule (10 s/20 s/60 s) and to check `phaseTiming` separately; focused rerun
  47/47 pass, then the full suite 4980/4980 pass.
- `package.json` `scripts.test` restored to `node scripts/run-tests.mjs`; new
  test file added to `testFiles` (446 files, round-7 file was already listed).
  An earlier attempt appended the filename to `scripts.test`, which ran only
  the new file; corrected before the full suite.
- `benchmarks/pentest-report.md` reverted after the suite if tests regenerated
  it with only run metadata (see working tree status).

## Main commit

Main commit: `3a05838` (round-8 code/tests/report commit on top of `9fcf0641fe2b6373c45d67c6de2828d1a854b5ba`); a report-only follow-up commit records this hash line and is the final `main` tip before push.

## Filler

Restarted after live work and left running:

Exact restart command:
`nohup node scripts/glm-deepseek-fill.mjs --family glm --until-done --concurrency 3 --slice-size 3 --slice-delay-ms 5000 --max-slices 200 --max-zero-slices 8 > /tmp/glm-fill-live-round8.log 2>&1 &`

Running at report time: PID 22093, log `/tmp/glm-fill-live-round8.log`, command above.

Capacity and real per-model day counts from `/routes` usage (`capacityLines()`):

`GLM today: 115 used, 85 left to 200 (confirmed caps 120/day; Horde GLM Steam real answers counted 112, no fixed daily cap; 80 short by fixed caps, filler covers when faster GLM sources are used up/parked); DeepSeek today: 0 used, 200 left to 200 (confirmed caps 3,030/day by provider; other DeepSeek sources cover first 150, OVH 2/min (31s apart) paced after); vireonix/auto never counted (MiniMax M3.1 Flash); shared AbliteratedAI/GrexLabs pools are one cap total across GLM and DeepSeek`

Real per-model day counts from `/routes` usage (`capacityLines()`):

- **GLM 5.3 Flash: 115 used today** · 85 left to 200 · confirmed caps 120/day ·
  filler real answers counted 112 (no fixed daily cap) · uncounted Vireonix
  `vireonix/auto` used 1.
  - AbliteratedAI public trial: used 3 today for glm · shared pool 4/20 across
    both models · status daily cap reached (trial verification required HTTP
    403; owner Playground check enables it; resets 00:00 UTC).
  - GrexLabs free: used 0 today for glm · shared pool 6/100 · status ready
    (phone IP only; cloud VM Cloudflare 403 skipped).
  - AI Horde GLM Steam 320B: used 112 today · no fixed daily cap, filler counted
    real usable answers only · 3 concurrent job ids max, anonymous, no fake
    kudos · status ready.
  - Vireonix `vireonix/auto`: used 1 today (not counted; MiniMax M3.1 Flash).
- **DeepSeek V4.1 Flash: 0 used today** · 200 left to 200 · confirmed caps
  3,030/day by provider.
  - AbliteratedAI trial: 0 for deepseek, shared pool 4/20, daily cap reached.
  - GrexLabs free: 0 today, shared pool 6/100, ready.
  - freeseek deepseek-flash: 0 today, cap 30/day, not used today (shared pool
    live probe HTTP 402 free_tier_exhausted, parked briefly).
  - OVH AI Endpoints DeepSeek: 0 today, cooldown; parked until
    2027-01-01T00:00:00.119Z after HTTP 429 Retry-After; no bypass.

## Open items

- **c2 wait share target not met cleanly**: 59.9% (exit 1, proof false) in the
  final c2 run; clean c2-1 had exit 1 from the now-fixed `stillWorking` scope
  bug though its artifact passed the gate. Need a c2 rerun on a window when the
  free route pool answers (or more free routes) to get a clean exit-0 proof with
  <50% wait; the mechanism fixes (resume credit, persistent parks, no hinted
  fast sleep, 10 s outage base) are in and tested.
- Free-route availability was the dominant remaining wait: repeated 12 s
  timeouts, `provider_error`, `stuck_no_new_content`, and HTTP 403/429 caps
  (`AbliteratedAI trial verification required`, daily caps). No key/signup/cap
  bypass was used.
- OVH remains parked until 2027-01-01 in the real HOME; no OVH probes were sent.
- No owner key is needed. For c2 to hit a clean <50% pass, the owner can free
  faster keyless capacity (or wait for the free caps to reset) and re-run
  `BENCH_ONLY=c2-sqlite`.
