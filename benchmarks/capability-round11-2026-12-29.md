# Round 11 live capability battery — 2026-12-29

Baseline: owner main `b714c9c` (`Fix Venice guest routing and Worker cap handling`) and earlier owner commits, including all `workers/venice-guest/` files.
Scope: round-11 live tasks t2, t4, t6 and t7 with the real CLI and pinned Horde GLM Steam route
`horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`. No refusal, censorship or safety-filter
logic was changed. No provider cap was bypassed. The real HOME was not changed.

## 1. Task table

| Task | Live status | True exit code | Independent check | Model calls / wall / wait | Cause and evidence | Fix commit |
|---|---|---:|---|---|---|---|
| t2 — three-file Node script (`lib/format.js`, `lib/run.js`, `main.js`) | **PASSED live** | 0 | **true** — `3 files exist=[true,true,true]; node main.js exit=0; stdout="hello, world\nDONE"; stderr=""` | 1 task call / 339s / 336.1s wait (99.2%) | Earlier live failures were fixed, then this run passed. Answer came from `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`; finish state `verified`. | `20559ce` (on owner base `b714c9c`; t2 ran before the final rebase from `8a17680` to `b714c9c`, which only changed owner Venice/model code) |
| t4 — shell command use (`sh compute.sh > calc.txt`, then `answer.txt` = value + 1) | **NOT completed** (killed by harness outer cap) | `null` (SIGKILL; CLI did not exit) | **true** — `calc.txt="38" (want "38"); answer.txt="39" (want "39")` | 4 task calls in stderr / 1800s / 85.3% wait | The model produced the two correct files. The harness 1800s outer wall cap killed the run while it waited on Horde for the final reply. The CLI was not at fault for the files, but this is not a completed live pass. Not rerun after the outer cap was raised to 2700s because of the Horde queue. | `20559ce` (no t4-specific app failure observed); harness cap change in `d7f2517` |
| t6 — long input (~99,159 chars) find `NEEDLE-7Q9Z-4421` in `answer.txt` | **FAILED live, not rerun** | 1 | **false** — `promptChars=99159; CLI receivedChars=99159; fullPromptOnDisk=true; contextCompactions=0; answer.txt=""; token in answer=false` | 21 task calls / 542.2s / 95.9% wait | Input was kept in full on disk. After a 519s Horde queue timeout, the 540s P1 step budget was consumed by queue wait, then the staged loop made 20 instant AbliteratedAI 403 failures. Fixed in `d7f2517`; live rerun not done because the Horde queue is over 5,000 deep. | `d7f2517` |
| t7 — fix `src/stats.js`, run `node --test`, write `REPORT.md` | **FAILED live run 1; run 2 stopped before result, not completed** | 1 (run 1); run 2 no exit code captured | **false** (run 1) — `node --test exit=1; REPORT.md=""; stats.js fixes mean=true` (harness regex matches the old `values.length + 1` too) | 2 task calls / 361.3s / 96.3% wait (run 1) | Horde poll early-abandoned the pinned GLM Steam job at 212.8s and again at 135.1s although the queue budget was 600s (Horde snapshot ETA 451s was larger than the remaining time). AbliteratedAI was capped 403/429. The model never answered, so `src/stats.js` was not changed. Fixed in `d7f2517`; run 2 started at 22:00:16 UTC and was stopped by the owner at ~22:18 UTC because the Horde queue is over 5,000 deep. | `d7f2517` |

### Live evidence details

- t2 result: `pass=true`, `exit=0`, `independentCheck=true`, `modelCalls=1`, `wallSec=339`,
  `waitMs=336130`, `waitShare=0.9916`, `finishState=verified`, `verified=true`,
  `answeredBy=horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`. Log shows
  `[work] Check passed: node main.js` and `Done: all items verified`.
- t4 result: `pass=false`, `exit=null`, `independentCheck=true`, `wallSec=1800`,
  `firstFailureCause="outer wall cap 1800s exceeded while waiting/working (Horde GLM queue)"`.
  Stderr shows four completed `[call]` lines with waits 593.3s, 242.9s, 319.3s and 380.4s,
  and `answer.txt` written correctly before the kill.
- t6 result: `pass=false`, `exit=1`, `independentCheck=false`, `modelCalls=21`,
  `wallSec=542.2`, `waitShare=0.9587`, `finishState=partial`.
  Cause chain: Horde queue timeout at 519s → `[step-budget] P1 Deliverables hit its 540s budget
  after 540s` → 20 fast AbliteratedAI `HTTP 403 trial verification required` failures.
- t7 run 1 result: `pass=false`, `exit=1`, `independentCheck=false`, `modelCalls=2`,
  `wallSec=361.3`, `waitShare=0.963`, `finishState=partial`, `firstFailureCause="the run ended
  without an answer"`. Stderr shows `[work] Horde eta about 451s is past the 10m00s queue
  budget ... walking to the next route` at 212.8s, then another queue timeout after 135.1s.
  Run 2 (`/tmp/r11-live/t7-run2.log`) only logged `[battery] start`; it was stopped before
  completion, so it has no result or exit code.

## 2. App fixes and regression tests

### Commit `20559ce` — round 11 task clock, pinned Horde retry and check evidence

- `bin/termux-code.mjs`: provider queue wait pauses and shifts the build deadline, abort timer
  and model call timers; shifted deadline is stored on the shared `agent` for auto-continue;
  fixed `budgetExitTimer` handling; normal task calls are not capped to the old build deadline;
  `ProviderWaitLimitError` wait still counts against the task clock.
- `lib/agent.mjs`: pinned Horde GLM Steam empty-reply retry keeps the full configured queue
  budget instead of the 60s unpinned retry cap.
- `lib/verify.mjs`: a requested `node main.js` with `; echo "EXIT_CODE=$?"` suffix counts as
  passing evidence when the output has real program evidence and exit 0.
- `lib/run-errors.mjs`: `Queued: this batch was split for safety...` placeholder is harmless
  guard repair, not an open error.
- `lib/todo.mjs`: `openTodosNeedFinishNudge()` skips stale run/verify and invented research
  todos covered by a passing check, while keeping real missing work nudges.
- Tests: new `tests/capability-round11-2026-12-29.test.mjs`; new provider-queue budget backstop
  regression in `tests/cli-once.test.mjs`; updated source assertion in
  `tests/capability-round10-2026-12-29.test.mjs`; registered the new file in `package.json`.
- `benchmarks/capability-round11-harness.mjs`: temp-HOME live harness with task clock and
  provider-wait accounting; no real-HOME writes.

### Commit `d7f2517` — round 11 staged step budgets and Horde queue waits

- `bin/termux-code.mjs`: provider queue wait now shifts staged phase start times and plan-step
  no-progress cap (`phaseStarts`, `phaseBeganAt`, `planCap.shift`). A staged step allows one
  provider retry, then stops through the outer provider-error handler instead of spinning dozens
  of zero-wait failures.
- `lib/plan-step-cap.mjs`: added `shift(ms)` to move the no-progress window by excluded provider
  wait.
- `lib/agent.mjs`: pinned Horde GLM Steam calls wait the full configured queue budget instead of
  early-abandoning on Horde's snapshot ETA; only an impossible job (`is_possible === false`) is
  dropped early. Applied to fresh submits and resumed strict-pin calls.
- Tests: three new regression tests in `tests/capability-round11-2026-12-29.test.mjs`
  (plan-step cap/phase shift source assertions; pinned Horde full queue budget poll).
- Harness outer wall cap raised from 1800s to 2700s (task clock remains 900s active; queue wait
  is outside it).

### Focused test result

`node --test tests/capability-round11-2026-12-29.test.mjs tests/capability-round10-2026-12-29.test.mjs`
→ **15 tests, 15 pass, 0 fail** (log `/tmp/r11-r11-after-t7fix.log`).

## 3. Full test suite on the pushed tree

Command (exact):

```
env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Run on pushed `main` at `d7f2517`:

- `ℹ tests 5060`
- `ℹ pass 5060`
- `ℹ fail 0`
- `ℹ cancelled 0`
- `ℹ skipped 0`
- `ℹ todo 0`
- `ℹ duration_ms 494674.716397` (~495s)

Log: `/tmp/r11-full-pushed.log`. The suite regenerated `benchmarks/pentest-report.md` with
metadata only; that file was restored with `git checkout -- benchmarks/pentest-report.md`.

Independent checks:

- Real HOME tree hash: unchanged
  `590c6942f4d4fe1053b237b592eaa63d1845294d066e0513b9de654672bb437e` (same as pre-round
  baseline `/tmp/round11-home-before.sha`).
- Owner files under `workers/`: unchanged (`git diff b714c9c --stat -- workers/` is empty).
- Remote main after push: `d7f251798d51d1c0d9ae9452ece379b044d95dc8`
  (`git ls-remote origin refs/heads/main` matched local `HEAD`).
- Owner commits `b714c9c` and earlier were not reverted, amended or reset.

## 4. Honest uncensored counts `/200`

From real `/routes usage` and `/routes usage --json` output run in a fresh temp HOME seeded with
the cumulative caps ledger snapshot (real HOME untouched; command exit 0):

```
GLM uncensored today: 199/200 (1 left to 200; uncensored routes: AbliteratedAI trial cap
20/day, AI Horde GLM Steam filler real answers counted 196, no fixed daily cap; 180 short by
uncensored fixed caps ...)
DeepSeek uncensored today: 0/200 (200 left to 200; uncensored routes: AbliteratedAI trial
cap 20/day; 180 short by uncensored fixed caps ...)
```

| Model | Uncensored today / 200 | Left to 200 | Corrected sources and notes |
|---|---:|---:|---|
| GLM 5.3 Flash (uncensored) | **199/200** | 1 | AbliteratedAI public trial: 3 today for glm, shared pool total 4/20, capped (`HTTP 403 trial verification required`, resting until 00:00 UTC). AI Horde GLM Steam 320B: 196 counted filler real answers. Vireonix `vireonix/auto` 1 used, not counted. Normal fallback GrexLabs/freeseek/OVH used 0 today and not counted. |
| DeepSeek V4.1 Flash (uncensored) | **0/200** | 200 | AbliteratedAI public trial: 0 today, shared pool capped (`HTTP 403 trial verification required`, resting until 00:00 UTC). Normal fallback GrexLabs/freeseek/OVH used 0 today and not counted. |

Ledger snapshot: GLM uncensored total 199 = AbliteratedAI 3 + Horde GLM Steam 196.
Live CLI Horde GLM task answers in this round are not added to the `horde-glm-steam` ledger
row by the CLI (that row records filler real answers). The `/routes usage` output above is the
real ledger output; observed live Horde task answers are reported separately in the task table.
AbliteratedAI calls spent in this round: 0 successful calls; the route returned HTTP 403
trial-verification cap on attempts. No provider cap was bypassed.

## 5. Horde queue and remaining failures

The Horde GLM Steam queue became over 5,000 jobs deep during this round, so live jobs could not
finish reliably. Old job IDs found in logs were checked: `9544eb70-4b62-4c67-9719-443afa1fbfc6`
and `74d74929-db37-4c43-acc4-ab88773f32be` had already completed with unusable/truncated
generations (no answer to the task); other old IDs were not found. The active t7 run 2 process
was stopped before its job ID was logged, so no cancel-by-ID call could be made for it. No
further Horde live rerun was started after the owner stopped the turn.

Remaining not completed:

- **t4**: independent files were correct (`calc.txt=38`, `answer.txt=39`), but the CLI was killed
  by the harness 1800s outer wall cap before its final reply; true CLI exit code was not observed.
  No live rerun after the cap was raised, because of the Horde queue.
- **t6**: live run 1 failed with exit 1 before the fixes in `d7f2517`; the fixes have passing
  unit regression tests only. No post-fix live rerun because of the Horde queue. The task is
  **NOT completed live**.
- **t7**: live run 1 failed with exit 1 (Horde ETA early abandon) before the fix in `d7f2517`;
  the fix has a passing unit test only. Run 2 after the fix was stopped before producing a
  result or exit code. The task is **NOT completed live**.
- Only **t2** is a verified live pass (`exit 0`, independent check true).
