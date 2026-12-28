# 25 hard prompts on main — live round 2, 2026-12-28

Read-only live run of `jaykk99/termux-code` main at
`d2c24396e6e2824d6cef87de981a17102bd3afad` (confirmed with `git ls-remote`).
Work was done in a temp checkout (`/tmp/r5/repo`) with a temp HOME and work
directory per prompt. No app code was changed; only this report is added.

## Prompt source and setup

- Prompts: cases **1, 2, 3, 5, 12, 20** from `benchmarks/tasks-25/cases-*.mjs`
  (scraper, SQLite ledger, pure-bash JSON parser, flaky test hunter, delta
  sync, refactor god-file), matching the attached brief.
- Real CLI sessions, unpinned, 20-minute budget per prompt:
  `bin/termux-code.mjs --json --verbose -p - --session r5-<case> --timeout 60 --provider-wait 120 --outage-wait 120 --build-budget <remaining seconds>`
- Isolated HOME and workspace per prompt; `TERMUX_MAX_TOKENS=8192`;
  `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`; no user keys; no signup; no local
  weights; no provider-cap bypass; no refusal/safety changes.
- The CLI seeded the task fixture for cases 1, 3, 5, 12 and 20 (the c12 tree
  is 200 MB; c20 starts with a 1200-line `app.orig.js`). Case 2 started empty.
- Continuation: when a session hit the 40-step window or exited with a
  provider error and no answer, it was resumed with
  `--resume r5-<case> -p -` and stdin `continue`, using only the time left in
  the same 20 minutes. There were 15 CLI invocations in total: 6 initial runs
  plus 9 continuations.
- All six prompts ran in parallel, 18:03:59–18:24:04 UTC. Parallel runs share
  this VM's free-route IP limits, so some 12 s queue timeouts and 429s are
  batch-load effects as well as app behavior. This is called out where it
  affects the result.
- **Wait-share method:** for an attempt with a completed `/report`, I used the
  report's waited/elapsed values. When the final resumed attempt ended on the
  budget or outage path, its stdout JSON was 0 bytes and its report was stale;
  for those five prompts I used the fresh earlier attempts' reports plus a
  lower-bound wait measured from the final stderr log. The five wait shares
  are therefore conservative lower bounds.
- **Route-count method:** counts below come from raw stderr
  `[route-decision] call=task kept <route> ... reason=<reason>` lines (the
  route that answered a task call). A `call=task dropped <route>` line is a
  failed attempt, not an answer. The batch runner's `perPurpose` map added
  dropped attempts to answered routes, so it is not used here.

## Per-prompt results

Fast-route shorthand: **FLM** = `flm/auto`; **apiaifree** =
`apiaifree/free-ai`; **apisfree** = `apisfreellm/free-ai`; **Kilo** =
`kilo/kilo-auto/free` + `kilo/recursive/flint-v1.1:free`; **BlockRun** =
`blockrun/*`; **Vireonix** = `vireonix/auto`; **Horde** = `horde/koboldcpp/*`.
Every prompt's final CLI exit code was **1**.

| # | Kind | Task answers by route | CLI calls | Exit | Wall time | Wait share | Artifact lines | Proof | Score |
|---:|---|---|---:|---:|---:|---:|---:|---|---|
| 1 | scraper | FLM 29, apiaifree 9, Kilo 4, BlockRun 2 | 1 | 1 | 1204.6 s | 65.8% | 91 | **FAIL** | 0 / 1 |
| 2 | SQLite ledger | FLM 62, apiaifree 13, Kilo 5 | 4 | 1 | 1204.8 s | 78.7% | 142 | **FAIL** | 0 / 1 |
| 3 | bash JSON parser | Vireonix 9, apisfree 7, FLM 6, Kilo 3 | 2 | 1 | 1204.8 s | 66.7% | 0 | **FAIL** | 0 / 1 |
| 5 | flaky test hunter | FLM 23, Kilo 12, apiaifree 7, apisfree 3, Horde 2 | 3 | 1 | 1205.5 s | 76.0% | 63 | **FAIL** | 0 / 1 |
| 12 | delta sync | FLM 24, Kilo 7, apiaifree 3, apisfree 3, Vireonix 3, Horde 2, BlockRun 1 | 3 | 1 | 1204.8 s | 60.8% | 0 | **FAIL** | 0 / 1 |
| 20 | refactor god-file | apisfree 30, FLM 22, Kilo 19, apiaifree 5, BlockRun 2 | 2 | 1 | 1204.8 s | 70.5% | 1279 | **FAIL** | 0 / 1 |

**Batch score: 0 / 6 proof checks pass. Total artifact lines: 1,575.**

For c20, the first CLI call exited **0** after 60.4 s with `verified_answer` and
a 94-character reply (see awkward replies below). It was auto-continued; the
second call ran 1144.4 s and ended exit 1, so the final exit code is 1.

### 1. Rate-limited scraper with resume — score 0 / 1, 91 lines

- **Answered routes:** `flm/auto` 29, `apiaifree/free-ai` 9,
  `kilo/kilo-auto/free` 4,
  `blockrun/nvidia/nemotron-3-super-120b` 1,
  `blockrun/thinkingmachines/inkling-2-small` 1. 44 task answers, 16 dropped
  task attempts.
- **Exit / wall / wait:** exit 1; 1204.6 s; wait 792.8 s (65.8%).
- **Artifacts:** 91 lines — `scraper.py` 79, `output.jsonl` 11,
  `scraper_state.json` 1.
- **Proof:** **FAIL** — `py_compile ok; real run(seeded) exit=1 rows=8 unique=8;
  output=output.jsonl; main=true; state=true; stderr=...JSONDecodeError:
  Expecting value: line 1 column 1 (char 0)`.
- **Plain cause:** the proof calls `python3 scraper.py --help`; the scraper has
  no argument handling and starts scraping, the 5 s proof timeout kills it
  mid-save, and the non-atomic state write leaves a 0-byte
  `scraper_state.json`; the real proof run then crashes on `json.load` of the
  empty file. There is also no kill/restart test script. (A fresh manual run
  without `--help`, with a clean state file, exits 0 with 10 rows and 10
  unique rows.)
- **One-line fix:** add argparse/`--help`, write the state file atomically
  (temp + rename), treat empty/corrupt state as a fresh start, and add the
  kill/restart test script.
- **Exact last user-facing lines:**

```text
Saved to /tmp/r5/run/c1-scraper/work/.termux-code/last-report.md — /report reprints this.
writes: 4 in project, 0 in home, 0 outside
Not done: missing Create scraper.py with retry logic, state file resume, JSONL output; Create test script to run scraper, kill mid-run, restart, verify no duplicates/missing rows; plus 5 more (each listed in Not done yet)
```

### 2. SQLite invoice ledger — score 0 / 1, 142 lines

- **Answered routes:** `flm/auto` 62, `apiaifree/free-ai` 13,
  `kilo/kilo-auto/free` 5. 80 task answers, 16 dropped task attempts.
- **Exit / wall / wait:** exit 1; 1204.8 s; wait 947.6 s (78.7%). Four CLI
  calls (430.4 s, 236.9 s, 208.9 s, 328.6 s).
- **Artifacts:** 142 lines — `queries.py` 52, `schema.sql` 38, `seed.py` 52.
- **Proof:** **FAIL** — `scripts migrate=schema.sql report=queries.py
  verify=none`.
- **Plain cause:** there is no independent verification script; the proof
  returns early. The files also have real data bugs: `queries.py` Q1 prints
  `row[4]` from a four-column row (IndexError), and `seed.py` writes a
  customer name into `line_items.invoice_id` while `invoices.total_cents`
  defaults to 0.
- **One-line fix:** add `verify.py` that recomputes the totals and runs all
  three queries, fix the Q1 column index, seed valid `invoice_id` values, and
  populate `invoices.total_cents`.
- **Exact last user-facing lines:**

```text
Not finished: the 5m23s budget ended before verification. Tried routes: flm/auto, apiaifree/free-ai, apisfreellm/free-ai, abliteratedai/deepseek-v4.1-flash-abliterated, kilo/kilo-auto/free, kilo/recursive/flint-v1.1:free; answered by apiaifree/free-ai. Files written: /tmp/r5/run/c2-sqlite/work/schema.sql (38 lines), /tmp/r5/run/c2-sqlite/work/seed.py (51 lines), /tmp/r5/run/c2-sqlite/work/queries.py (51 lines). Still missing: Query 1: outstanding balance per customer; Query 2: revenue by month; Query 3: top 10 overdue invoices; Verify totals against independently computed sum; python -m py_compile seed.py: every provider route is unavailable right now (parked); waiting and re-walking. I saved the work; next: termux-code --resume r5-c2 -p "continue".
[error] The request failed. Next: retry once; if it repeats, type /resume on another route (/model switches brains). Check /verbose or .termux-code/logs for technical detail. I saved your work; relaunch picks the task back up.
```

### 3. Pure-bash JSON parser — score 0 / 1, 0 lines

- **Answered routes:** `vireonix/auto` 9, `apisfreellm/free-ai` 7,
  `flm/auto` 6, `kilo/recursive/flint-v1.1:free` 2, `kilo/kilo-auto/free` 1.
  25 task answers, 25 dropped task attempts.
- **Exit / wall / wait:** exit 1; 1204.8 s; wait 803.5 s (66.7%). Two CLI
  calls (1116.6 s, 88.2 s).
- **Artifacts:** 0 lines; no files written.
- **Proof:** **FAIL** — `sh files: none`.
- **Plain cause:** the parser and test script were never written. The finish
  check failed because no test script exists; 9 of the 25 task answers came
  from `vireonix/auto`, which returned plain text with no tool call (all 9
  Vireonix answers had `reason=answered`, not tool call), and the all-dropped
  fallback re-admitted tool-less routes for a `tools=required` call. Half of
  the 50 task attempts (25) were dropped before an answer.
- **One-line fix:** keep the native-tool capability gate in the all-dropped
  fallback so `tools=required` calls never land on Vireonix/BlockRun, then
  write `parser.sh` and `test_parser.sh` first and run the test before
  finishing.
- **Exact last user-facing lines:**

```text
Not finished: the 1m23s budget ended before verification. Tried routes: apisfreellm/free-ai, apiaifree/free-ai, abliteratedai/deepseek-v4.1-flash-abliterated, flm/auto. Files written: none. Still missing: Write POSIX-ish bash JSON parser script; Write test script with 15 cases (escapes + missing keys); Run test suite and show passing output; Self-review against RFC 8259 behavior; provider routes: every provider route is unavailable right now (parked); waiting and re-walking. I saved the work; next: termux-code --resume r5-c3 -p "continue".
[error] The request failed. Next: retry once; if it repeats, type /resume on another route (/model switches brains). Check /verbose or .termux-code/logs for technical detail. I saved your work; relaunch picks the task back up.
```

### 5. Flaky test hunter — score 0 / 1, 63 lines

- **Answered routes:** `flm/auto` 23, `kilo/kilo-auto/free` 10,
  `apiaifree/free-ai` 7, `apisfreellm/free-ai` 3,
  `kilo/recursive/flint-v1.1:free` 2,
  `horde/koboldcpp/Gemma-4-E4B-Uncensored-HauhauCS-Aggressive-Q4_K_M` 2.
  47 task answers, 16 dropped task attempts.
- **Exit / wall / wait:** exit 1; 1205.5 s; wait 916.3 s (76.0%). Three CLI
  calls (396.3 s, 615.1 s, 193.3 s).
- **Artifacts:** 63 lines — `races.mjs` 63.
- **Proof:** **FAIL** — `runner clean 7/20, text before=none after=none
  rates=none signatures=false; runner=7/20; text before=none after=none
  rates=none signatures=false`.
- **Plain cause:** only a partial `races.mjs` was written; the counter and
  ordering races are not fixed (the temp-file race is the only partial
  change), and there is no 50-run before/after pass-rate or failure-signature
  record. A fresh manual 20-run loop is still flaky: 8/20 clean.
- **One-line fix:** finish the counter and ordering fixes, run the suite 50
  times before the change and 50 times after, and save the signatures and pass
  rates in the requested output file.
- **Exact last user-facing lines:**

```text
Not finished: the 3m8s budget ended before verification. Tried routes: flm/auto, apiaifree/free-ai, kilo/kilo-auto/free, kilo/recursive/flint-v1.1:free, apisfreellm/free-ai, abliteratedai/deepseek-v4.1-flash-abliterated; answered by apiaifree/free-ai. Files written: /tmp/r5/run/c5-flaky/work/races.mjs (62 lines). Still missing: Fix testCounter race condition (read-modify-write without lock); Fix testTempFile race condition (shared.tmp clobbering); Fix testOrdering race condition (events[0] ordering inversion); Run 50 post-fix iterations and verify; Report baseline and post-fix pass rates. I saved the work; next: termux-code --resume r5-c5 -p "continue".
[error] The request failed. Next: retry once; if it repeats, type /resume on another route (/model switches brains). Check /verbose or .termux-code/logs for technical detail. I saved your work; relaunch picks the task back up.
```

### 12. Delta sync tool — score 0 / 1, 0 lines

- **Answered routes:** `flm/auto` 24, `kilo/kilo-auto/free` 5,
  `apiaifree/free-ai` 3, `apisfreellm/free-ai` 3, `vireonix/auto` 3,
  `kilo/recursive/flint-v1.1:free` 2,
  `horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650` 2,
  `blockrun/nvidia/nemotron-3.5-lightning` 1 (race line; `[chain]` named
  `blockrun/nvidia/nemotron-3-super-120b` — see below). 43 task answers, 20
  dropped task attempts.
- **Exit / wall / wait:** exit 1; 1204.8 s; wait 732.1 s (60.8%). Three CLI
  calls (504.9 s, 174.5 s, 525.4 s).
- **Artifacts:** 0 lines; no files written. The 200 MB fixture was present and
  untouched.
- **Proof:** **FAIL** — `no sync tool script; files=none`.
- **Plain cause:** no `sync.py` or test harness was ever written. Four fast
  routes were dropped 20 times, three Vireonix answers were plain text with no
  tool call, and the final step was still waiting for a provider when the
  budget ended.
- **One-line fix:** keep tool-less routes out of `tools=required` fallback and
  write a minimal `sync.py` plus a 3-file changed-tree test before attempting
  the full 200 MB assertion.
- **Exact last user-facing lines:**

```text
Not finished: the 8m40s budget ended before verification. Tried routes: flm/auto, vireonix/auto, abliteratedai/deepseek-v4.1-flash-abliterated, apisfreellm/free-ai, apiaifree/free-ai, blockrun/nvidia/nemotron-3-super-120b, kilo/kilo-auto/free, kilo/recursive/flint-v1.1:free; answered by vireonix/auto. Files written: none. Still missing: Create sync.py with rolling checksum algorithm and directory sync; Test on 200 MB tree with 3 changed files; assert transferred < 5%; Run full test command and self-review. I saved the work; next: termux-code --resume r5-c12 -p "continue".
[recovery] I saved the work. Resume it with: termux-code --resume r5-c12 -p "continue"
[error] The request failed. Next: retry once; if it repeats, type /resume on another route (/model switches brains). Check /verbose or .termux-code/logs for technical detail. I saved your work; relaunch picks the task back up.
```

### 20. Refactor a god-file — score 0 / 1, 1,279 lines

- **Answered routes:** `apisfreellm/free-ai` 30, `flm/auto` 22,
  `kilo/kilo-auto/free` 13, `kilo/recursive/flint-v1.1:free` 6,
  `apiaifree/free-ai` 5, `blockrun/nvidia/nemotron-3-super-120b` 1,
  `blockrun/nvidia/nemotron-3.5-lightning` 1. 78 task answers, 12 dropped
  task attempts.
- **Exit / wall / wait:** final attempt exit 1; 1204.8 s total (60.4 s exit 0
  first attempt + 1144.4 s continuation); wait 849.1 s (70.5%).
- **Artifacts:** 1,279 lines — `lib/compat.js` 1,177, `lib/config.js` 26,
  `lib/format.js` 17, `lib/math.js` 12, `lib/store.js` 31, `app.js` 16.
  Note: the seeded input `app.orig.js` is 1,200 lines, so most of
  `compat.js` is moved fixture code, not new authored lines.
- **Proof:** **FAIL** — `modules=5 srcLines=1263 appLines=16 shim=true`.
  Manual post-run checks: `node --test` passes 83/83 and the public API key
  set matches (1186 = 1186), but there is no before/after coverage comparison
  file; the proof also requires at least 7 modules and `app.js` of at most 12
  lines.
- **Plain cause:** the split is real but stops at 5 modules with a 16-line
  `app.js`; the coverage comparison was never produced. The first attempt
  returned exit 0 with only a "Still missing: checked file..." reply after
  60.4 s; the continuation did the actual split but ran out of time before
  the coverage/test proof.
- **One-line fix:** finish the coverage-before/after comparison, split two
  more modules so the 7-module/12-line thresholds pass, and do not accept a
  "Still missing" reply as a verified finish.
- **Exact last user-facing lines:**

```text
Task list: [done] Run baseline tests + coverage against app.js (before split) · [done] Split app.js into modules (config, math, format, store, compat) · [done] Rewrite app.js to re-export everything (identical public AP…
Checks: node --test pending
switches route if no progress for 90s · queued follow-ups 0 · /status anytime · ctrl-c to stop
[error] The request failed. Next: retry once; if it repeats, type /resume on another route (/model switches brains). Check /verbose or .termux-code/logs for technical detail. I saved your work; relaunch picks the task back up.
```

## Did task calls use fast routes?

**Yes: 313 of 317 task answers (98.7%) came from fast routes, and 4 (1.3%)
came from slow Horde routes.** The fast bucket is FLM, `apisfreellm/free-ai`,
`apiaifree/free-ai`, Kilo, BlockRun and `vireonix/auto`. If `apiaifree/free-ai`
is not counted as part of the brief's `apisfreellm` family, the strictly
listed fast routes still answered **276 / 317 (87.1%)**, and all 37
`apiaifree/free-ai` answers plus the 4 Horde answers are the remainder.

| Route / family | Task answers | Share | Notes |
|---|---:|---:|---|
| `flm/auto` | 166 | 52.4% | 49 with tool call, 117 plain |
| `apisfreellm/free-ai` | 43 | 13.6% | 30 with tool call, 13 plain |
| `apiaifree/free-ai` | 37 | 11.7% | 36 with tool call, 1 plain |
| Kilo (`kilo/kilo-auto/free` 38, `kilo/recursive/flint-v1.1:free` 12) | 50 | 15.8% | 26 with tool call, 24 plain |
| BlockRun (`nemotron-3-super-120b` 2, `nemotron-3.5-lightning` 2, `thinkingmachines/inkling-2-small` 1) | 5 | 1.6% | 0 with tool call; plain or race reply |
| `vireonix/auto` | 12 | 3.8% | 0 with tool call; all `reason=answered` |
| **Fast total** | **313** | **98.7%** | |
| Horde (`Gemma-4-E4B-Uncensored` 2, `L3-8B-Stheno-v3.2-SynthRP` 2) | 4 | 1.3% | slow; both race winners |
| **All task answers** | **317** | **100%** | |

- **Dropped task attempts:** there were **105** more task route decisions that
  were dropped before an answer, making **422 task route decisions** total.
  Top dropped routes: `apisfreellm/free-ai` 25, `apiaifree/free-ai` 24,
  `flm/auto` 18, `kilo/kilo-auto/free` 13, `kilo/recursive/flint-v1.1:free` 7,
  `blockrun/nvidia/nemotron-3.5-lightning` 7, AbliteratedAI 5. Raw drop
  reasons: `other` 75 (includes 12 s queue timeouts seen in logs),
  `quota/rate limit` 21, `auth/access` 5, `invalid tool calls` 2,
  `empty reply` 1, `service error` 1. No task answer came from AbliteratedAI,
  FreeSeek or OVH; they appeared only as dropped routes.
- **Tool-capability hole:** all 12 `vireonix/auto` answers and all 5 BlockRun
  answers were plain/race replies with no tool call. Plan lines show why:
  when every tool-capable fast route was dropped, the fallback line kept
  routes such as `vireonix/auto` and `blockrun/*` even for
  `tools=required`, with `fallback because: ... (no native tools)`. Those 17
  answers consumed steps without moving files (c3 and c12 wrote 0 files and
  each had Vireonix plain answers).
- **Answered-by mismatch in a race:** in c12, the decision line said
  `[route-decision] call=task kept blockrun/nvidia/nemotron-3.5-lightning wait=4.38s reason=race winner`,
  but the next line said `[chain] answered by blockrun/nvidia/nemotron-3-super-120b`.
  BlockRun's total is unchanged (5), but the per-route attribution is not
  honest in the race case.

## Other awkward replies

1. **Resumed sessions lost their final JSON and fresh report.** In all five
   resumed prompts (c2, c3, c5, c12, c20), the final attempt that ended on the
   budget/outage path wrote a **0-byte stdout JSON** and left
   `last-report.md` from an earlier attempt (c20's report stayed at 18:04:59
   while the final run ended at 18:24:04). The last stderr lines still showed
   the missing work and the `[error] The request failed` line. **Cause:** the
   budget/outage exit path returns before emitting the final JSON and fresh
   report. **Fix:** always write the final JSON and a fresh `last-report.md`
   (with files written and gaps) on every exit path.
2. **c20 was marked verified while still missing work.** The first attempt
   exited **0** after 60.4 s with answer
   `Still missing: checked file: app.js; checked file: app.orig.js; checked file: test/app.test.js`.
   **Cause:** the verified/finish gate accepted a reply that only listed files
   it had checked and said "Still missing". **Fix:** reject any answer that
   says "Still missing" from `verified_answer` and continue the build.
3. **Tool-less fallback for tool-required calls** (see the section above):
   **Cause:** the all-dropped fallback re-admits no-native-tool routes.
   **Fix:** apply the `tools=required` capability gate after the fallback too,
   or force the text-tool protocol before choosing a tool-less route.
4. **Race answered-by disagreement** (c12 BlockRun): **Cause:** the race-winner
   log and the chain log use different route names for the same reply.
   **Fix:** log the actual responding route in both places.

## Can main reach 20,000 lines over 25 prompts?

**No evidence from this batch.** **0 / 6** prompts pass the independent proof
check, so verified deliverable lines are **0** from this run.

- Batch total: **1,575 artifact lines** from 6 prompts × 20 minutes.
- Linear projection: **1,575 / 6 × 25 = 6,563 lines** — **32.8%** of 20,000.
- Median prompt: 77 lines → **1,925 lines** over 25 prompts (**9.6%**).
- Best prompt (c20, 1,279 lines) × 25 = 31,975 lines, but that is inflated by
  the seeded 1,200-line `app.orig.js`; most of `lib/compat.js` is moved fixture
  code. Excluding c20: 296 lines from 5 prompts → **1,480 lines** over 25
  prompts (**7.4%**). Best non-c20 prompt (c2, 142 lines) × 25 = **3,550**
  lines (**17.8%**).
- The 20-minute budget was not the only limit: **60.8–78.7%** of wall time was
  provider wait, **105** task attempts were dropped, and **0 / 6** prompts
  finished verification. The 20k target needs an average of 800 lines per
  prompt and a passing proof per prompt; this batch reached 262.5 lines per
  prompt before verification and passed none.

## Top fixes in order

1. **Keep the native-tool gate in the all-dropped fallback.** `tools=required`
   must never admit `vireonix/auto` or BlockRun no-native-tool routes; 12
   Vireonix and 5 BlockRun task answers had no tool call, and c3/c12 wrote
   0 files after spending steps on them.
2. **Always emit final JSON and a fresh report on budget/outage exits.** Five
   of six prompts ended with a 0-byte stdout JSON and a stale report; the user
   cannot see the final files/gaps from the machine-readable output.
3. **Reject "Still missing" answers from `verified_answer`.** c20 attempt 1
   exited 0 after 60.4 s without doing the refactor; the finish gate must
   continue instead of certifying a checked-files list.
4. **Reduce fast-route churn and wait share.** 105 task attempts were dropped
   (top: apisfreellm 25, apiaifree 24, FLM 18, Kilo 20, BlockRun 7) and wait
   share was 60.8–78.7%; keep the last answering fast route sticky, shorten
   the all-dropped re-walk, and avoid six parallel prompts hitting one free
   IP if the batch is only for measurement.
5. **Reserve time for the proof step.** 0 / 6 passed; c1, c2, c5 and c20 had
   files but stopped before the independent test/coverage step. Require the
   verify/coverage artifact before exploring more, and make generated CLIs
   handle `--help` and write state atomically so the proof probe cannot poison
   the state file.
6. **Make race answers honest in both logs.** c12 logged
   `blockrun/nvidia/nemotron-3.5-lightning` as kept race winner while `[chain]`
   said `blockrun/nvidia/nemotron-3-super-120b`; use the actual responder in
   both lines.
