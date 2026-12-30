# Round 10 two-model CLI proof and uncensored task-gate fixes — 2026-12-29

Baseline: `jaykk99/termux-code` main `501582c6988f418fcaf22075dcc9be76851638fc`.
Scope: keyless routes only, uncensored model ids only toward 200/day, no keys,
no signup, no local weights, no provider cap/rate-limit bypass, no refusal,
censorship, safety or provider-guardrail logic changed. Only uncensored routes
count toward the 200/day numbers.

## 1. Honest uncensored counts at the end

Source: real `~/.termux-code/no-signup-caps.json` snapshot read at 16:24 UTC,
copied into the fresh temp HOMEs for the CLI proof. `~/.termux-code` tree hash
`3d7a7299eecc382a02c10c23e3a3ef61aae246d491a6586beea453c88fa1a8a6` matched
the pre-round hash at the start and again after the final checks.

| Model | Uncensored today / 200 | Left to 200 | Uncensored sources |
|---|---:|---:|---|
| DeepSeek V4.1 Flash (uncensored) | 0 | 200 | AbliteratedAI public trial 0 today (cap 20/day shared with GLM; HTTP 403 trial verification, resting until 00:00 UTC) |
| GLM 5.3 Flash (uncensored) | 199 | 1 | AbliteratedAI public trial 3 today + AI Horde GLM Steam 320B 196 today |

Normal fallback routes (GrexLabs, freeseek, OVH) used 0 today and are not
counted. `vireonix/auto` is uncounted. The shared AbliteratedAI pool is one cap
total across GLM and DeepSeek.

AbliteratedAI calls spent in this round: **0 counted calls** (the route
returned HTTP 403 trial-verification cap before request). Horde GLM Steam
jobs submitted in this round: **3** (all answered by another Horde worker
model, not GLM; no GLM count consumed).

## 2. Job 1 — real CLI two-model proof (fresh temp HOME)

Run on fresh temp HOMEs under `/tmp/r10-job1/` with the current real caps file
copied in; real HOME untouched by these runs. The CLI was `build 501582c` plus
the Round 10 working-tree fixes.

### `/models` — exactly two rows, real counts (proof2.out)

```
╭─ configured free models ───────────────────────╮
│ route configured: 2 free routes in the         │
│ catalogue — configuration only, not an         │
│ inference run or a task success. Detail:       │
│ category=route_configured                      │
│ code=ROUTE_CONFIGURED                          │
│ free DeepSeek V4.1 Flash (uncensored): 0/200   │
│ used, 200 left today · uncensored sources:     │
│ AbliteratedAI public trial (uncensored) 0      │
│ today                                          │
│ free GLM 5.3 Flash (uncensored): 199/200 used, │
│ 1 left today · uncensored sources:             │
│ AbliteratedAI public trial (uncensored) 3      │
│ today + AI Horde GLM Steam 320B                │
│ (horde-glm-steam, uncensored) 196 today        │
```

Order: DeepSeek first, GLM second.

### `/model` picker — two rows with the same real counts (proof2.out)

```
models (2)
●  1  DeepSeek V4.1 Flash (uncensored) free · text tools · 33k ctx · 0/200 used, 200 left today
       AbliteratedAI public trial (no signup) · direct
   2  GLM 5.3 Flash (uncensored) free · text tools · 33k ctx · 199/200 used, 1 left today
       AbliteratedAI public trial (no signup) · direct

number, or enter to keep current:
```

The picker originally omitted the counts; fixed in `row()` by adding the
`usage` badge from `onlyTwoModelRows`, with a regression test.

### `/models all` — lists everything (proof3.out)

Fresh temp HOME, `/models all`:

```
╭─ all configured free models ───────────────────╮
│ route configured: 50 free routes in the        │
│ catalogue — configuration only, not an         │
│ inference run or a task success. ...
```

The full list includes the normal (not-uncensored) fallback routes and Horde
worker rows, not only the two default rows. (Earlier proof at 16:10 listed 47;
the catalogue refresh at 16:29 listed 50.)

### Unknown model id — refused cleanly (proof4.out)

`/model definitely-not-a-model`:

```
  No configured free model matched. Use /model to see all choices.
```

Session stayed open and exited cleanly on `/exit` (exit 0).

### Default-route short live prompt — both uncensored sources unavailable

Prompt: `Reply with the single word OK.`
Command (fresh temp HOME/work, no `-m`):

```
node bin/termux-code.mjs --json --verbose -p - --uncensored-only --free-only \
  --session r10-job1-live --timeout 600 --provider-wait 420 \
  --build-budget 420 --max-turns 2 --no-update-check
```

Result (`/tmp/r10-job1/live3.out`, exit 1, 108.7s, 5 completion attempts,
0 writes, `answeredBy: null`, `winningRoute: null`):

- AbliteratedAI DeepSeek: HTTP 403
  `capped: AbliteratedAI trial verification required (HTTP 403); verify in the
  Playground or use a personal key; route rests until 00:00 UTC`.
- AI Horde GLM Steam was submitted and got a 55s queue/call wait (no longer cut
  at 12s), but Horde did not serve the GLM worker. Each job was answered by a
  different worker model and demoted/failed over:
  - `koboldcpp/L3-Super-Nova-RP-8B answered instead (different model family)`
  - `Qwen/Qwen3.8-Flash-Next answered instead (demoted)`
  - `koboldcpp/gemma-4-31B-it-heretic answered instead (demoted)`
- AbliteratedAI GLM: parked quota/403 (`abliteratedai/glm-5.3-flash-abliterated
  — parked x2: quota/rate limit — parked for this walk`).

Both real uncensored sources were unavailable, so per the brief the live call
is skipped for proof purposes: no uncensored model answered and no count was
consumed (GLM stayed 199/200, DeepSeek stayed 0/200).

### Job 1 code fixes found by the live run

1. **Default route was family-scoped to DeepSeek.** `directTurn` passed a
   hardcoded `deepseek`/`glm` family even when no `-m` was given, so a failed
   DeepSeek row never fell through to the GLM uncensored row/Horde. Added
   `uncensoredRouteFamilyFor(primary, manualModel)` in
   `lib/only-two-models.mjs`: default route returns `null` (both families
   eligible); only an explicit manual pin stays family-scoped. Regression test
   in `tests/capability-round10-2026-12-29.test.mjs`.
2. **Fast-route preference cut Horde's queue wait to 12s.** `routeTimeoutMsFor`
   and `hordeQueueWaitFor` applied the 12s fast-direct cap to Horde fallback
   routes, aborting GLM Steam in 12s. Horde is excluded from the 12s fast cap
   and uses its normal 55s per-call queue budget; fast direct providers keep
   12s. Regression test added.
3. **`/model` picker omitted counts.** Added the `usage` badge; regression test
   added; proof2 shows both counts.

## 3. Job 2 — round-9 failure fixes and regression tests

All fixes are in `tests/capability-round10-2026-12-29.test.mjs` (8 tests, all
pass) and the pre-existing focused suites.

### t6 — direct answer-file request accepted honestly

- `lib/thinking-system.mjs`: added `TEST_ACTION_RE`. A title word such as
  `ROUND 9 LONG INPUT TEST.` is no longer classified as a test command. A real
  action line (`Run \`node --test\``) is still a command and still requires a
  passing check; verification was not weakened. The long prompt line 1 now
  classifies as `report`, and `evaluateRequestLines` accepts `answer.txt`
  containing `NEEDLE-7Q9Z-4421`.
- `lib/big-prompt-contract.mjs`: added `directExactAnswer` detection in the
  deliverables branch. A direct answer-file request gets one concrete step:
  `Write answer.txt now with exactly the requested content (no extra text),
  then reply with it.` Generic test/smoke/contract re-check steps are not
  seeded, so they cannot stay open after the file is already correct.
- Regression tests: `round10 t6: a direct answer-file request accepts the
  exact answer file without a test step` and `round10 t6: real test/run lines
  still require a passing check (verification not weakened)`.

### t2/t6/t7 — completed task exiting 1 on time budget

- `lib/build-budget.mjs`: added `shiftDeadlineForProviderWait(deadlineMs,
  waitMs)`.
- `bin/termux-code.mjs`: provider queue wait now pauses the build crash timer
  before the provider call (`pauseBuildBudgetTimer`), and on return shifts the
  wall deadline and runTurn deadline/proof-window/model-deadline/global timer
  by the provider-wait time just spent (`extendBuildClockBy`,
  `onDeadlineShift`). The timer is always re-armed, including a 0 ms provider
  wait. Provider wait is therefore excluded from the task time budget.
- `bin/termux-code.mjs`: the post-write deterministic finish gate now respects
  `qualityGates: false` (tests and callers that disable gates no longer get an
  early finish check mid-script; the big-prompt no-replay regression relies on
  the model running its scripted tool calls to completion).
- Regression tests: `round10 budget: provider queue wait shifts the build
  deadline and does not eat task time` and `round10 budget: the paused build
  timer is re-armed even when a provider call waits 0 ms`.

### t4 — degenerate/empty Horde reply retry

- `lib/agent.mjs`: `unusableRetryPending` tracks a retry after an empty or
  degenerate generation. Same-worker retry is bounded to one (`tries <= 1`
  instead of the worker's transport retry allowance), the retry/worker-switch
  queue wait is capped at `min(baseQueueBudgetMs, 60_000)`, and the chain then
  moves to the next eligible uncensored worker/source instead of a long silent
  wait.
- Regression test: `round10 t4: Horde empty/degenerate retry is bounded to one
  short-wait retry, then next uncensored worker` (verifies submits `[A,B] ->
  [A] -> [B]`, bounded queue budgets and worker switch).

### Flaky walk test timing

`tests/capability-round9-2026-12-29.test.mjs`: the walk-clock test used a 30 ms
delay against an 80 ms budget on this VM and failed on the baseline commit
`501582c`; adjusted to 1500 ms delay / 4000 ms budget so it tests the walk
clock, not scheduler jitter. Passes.

## 4. Live task reruns

| Task | Round 10 result | Notes |
|---|---|---|
| t5 web question + live URL | **PASS** (exit 0, 1.5 s, 0 model calls) | Local deterministic LTS lane (not a model replacement); `answer.md` present, Node.js 26.x Lithium, raw.githubusercontent.com URL live 200. Result: `/tmp/r10-live/tasks/t5-web-question-real-source/result.json`. |
| t2 three-file Node script | not rerun with a real model | No uncensored model available (AB 403 until 00:00 UTC; Horde GLM worker served other models). Fix verified by unit regression only. |
| t4 shell command use | not rerun with a real model | Same quota/source block; bounded retry verified by unit regression. |
| t6 100k-char prompt / answer.txt | not rerun with a real model | Same quota/source block; direct answer classification/plan verified by unit regression. |
| t7 tests + REPORT.md + stats.js fix | not rerun with a real model | Same quota/source block; budget clock fix verified by unit regression. |

Real uncensored availability at the rerun attempt: AbliteratedAI HTTP 403
trial verification until 00:00 UTC; AI Horde GLM Steam returned non-GLM workers
on all 3 jobs; GLM counted capacity 199/200 (1 slot left), DeepSeek 0/200.
Therefore only t5 fit the quota and was rerun; t2/t4/t6/t7 could not be run
honestly with a real uncensored model in this round.

## 5. Full suite and HOME isolation

Exact command:

```
env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TEST_CONCURRENCY=1 npm test
```

Result: **5012 tests, 5012 pass, 0 fail** (631 suites; 926.3s; log `/tmp/r10-full.log`).

`~/.termux-code` hash before/after final checks:
`3d7a7299eecc382a02c10c23e3a3ef61aae246d491a6586beea453c88fa1a8a6`.

Note: a developer-side direct `node --test` subset (not `npm test` /
`scripts/run-tests.mjs`) briefly wrote no-signup-caps counters to the real HOME
during development; the pre-run caps snapshot was restored and the full tree
hash matched `3d7a…` again before the final full suite. The full suite runner
gives every child a fresh temp HOME (`HOME=testHome`,
`TERMUX_CODE_TEST_HOME=1`).

## 6. Files changed

- `bin/termux-code.mjs` — picker counts, default-route family scope, provider
  wait deadline shift/pause/re-arm, runTurn deadline shift timer rearm.
- `lib/agent.mjs` — bounded Horde empty/degenerate retry + short retry budget.
- `lib/big-prompt-contract.mjs` — direct exact answer-file plan.
- `lib/build-budget.mjs` — `shiftDeadlineForProviderWait`.
- `lib/failover.mjs` — fast preference does not cut Horde queue wait to 12s.
- `lib/only-two-models.mjs` — `uncensoredRouteFamilyFor`.
- `lib/thinking-system.mjs` — `TEST_ACTION_RE` honest request-line classification.
- `tests/capability-round10-2026-12-29.test.mjs` — 8 regression tests (new).
- `tests/capability-round9-2026-12-29.test.mjs` — walk-clock test timing.
- `package.json` — register the Round 10 test file in `testFiles`.

## 7. What the owner still needs

- AbliteratedAI trial verification (HTTP 403) or the 00:00 UTC daily reset,
  then rerun Job 1's short default-route prompt (DeepSeek is 0/200 and ready
  once the trial is verified).
- AI Horde GLM Steam worker availability: it is currently not serving its own
  model (other Horde models answer and are correctly demoted), so the last
  counted GLM slot (199/200, 1 left) could not be spent.
- After one uncensored source is available, rerun t2, t4, t6 and t7 live with
  the Round 10 fixes and record the results.
