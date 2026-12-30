# Live proof — round 26 (2026-12-30)

Round 26 for `jaykk99/termux-code`. Base: `main` at `026bc46` (round 25),
pulled first (already up to date). No refusal, censorship or model-provider
safety logic was changed. `workers/` was left alone. No keys, signup,
IP/VPN or session rotation were used. All keyless live runs used fresh
temp HOMEs under `/tmp/r26b/home-*` and fresh workspaces under
`/tmp/r26b/ws/*`.

**Result this round: 0 of 5 prompts counted, 0 new counted lines.
Running total stays `7,720 / 20,000` lines.**

## Job 1 — bounded finish repair phase

Changes:
- `lib/finish-repair.mjs` (new):
  - `runFinishRepairPhase`: runs the test command; if it fails, parses the
    first failing test, picks the test file and the file it imports, sends
    the model the exact failure output + both files, accepts one targeted
    `write_file`/`edit_file`/`multi_edit`/`append_file`/`apply_patch`
    call, reruns, and repeats until tests pass or the repair budget is
    spent. Default budget 3 steps (`TERMUX_CODE_REPAIR_STEPS`, max 8).
  - `repairWriteTargets` / `isWithinWorkspace`: only file edits inside the
    workspace are allowed. Absolute paths, `..` escapes and empty targets
    are refused before any write. Shell tools are not used by repair.
  - A pass requires a real test case (`nodeTestSourceHasCases`) and a
    non-zero test count; an empty test file never passes.
  - Repair failures keep the workspace and return the failing test name,
    test file, source file and reason.
- `bin/termux-code.mjs` (`turn()`, after `runTurn` and before auto-continue):
  - Triggers repair only on a real failed test check (command matches a
    test runner, or a recorded test failure), not on lint/provider/timeout
    stops.
  - Success clears failed test checks, sets `verification: 'passed'`,
    `stopReason: 'verified_answer'`, records repair metrics and ends
    `done/verified` (exit 0 through the normal answer path). Named
    deliverables that really were not written are kept open.
  - Spent budget ends partial with `repairPhase`, `unverified` naming the
    failing test and `/resume` next step, a resumable checkpoint written
    with `completionState: 'partial'`, and the workspace kept. Existing
    terminal stop reasons (`local_check_failed`, `verification_failed`)
    are preserved for existing callers.
  - Repair steps count in the step budget and increment `metrics.stepsSpent`
    / `metrics.repairSteps`; if the model loop used all its steps, the
    step budget is extended by the bounded repair budget (default 3) so
    repair can run after max turns.
  - Also hardened malformed `edits` handling in `bin/termux-code.mjs` and
    `lib/task-drift.mjs` (`Array.isArray(edits) ? edits : []`) so a bad
    `edit_file` retry does not throw `...map is not a function`.
- Regression test: `tests/finish-repair-round26-2026-12-30.test.mjs`
  (registered in `package.json` `testFiles`). Cases:
  1. one targeted edit fixes the first failing test -> `done/verified`,
     repair step counted, source fixed;
  2. spent repair budget -> partial, failing test name, resumable
     checkpoint, workspace kept;
  3. outside-workspace writes (`../`, absolute) refused, and the repair
     prompt contains the exact failure, test file and file under test;
  4. keyless 900s default + `--run-budget` alias;
  5. budget stop line prints step, disk files with lines, last test
     result and exact resume line, keeping workspace.
  On base `026bc46` the new test file fails (`ERR_MODULE_NOT_FOUND` for
  `lib/finish-repair.mjs`, exit 1, 0 pass).

## Job 2 — configurable run budget and per-step wait

Numbers and reasons:
- **Run budget keyless default: 900,000 ms (15m)** —
  `KEYLESS_RUN_BUDGET_DEFAULT_MS` in `lib/build-budget.mjs`. Round 24 Job 1
  took 414,166 ms and stopped `provider_wait_limit` with files written;
  its follow-up took 65,845 ms; round 24 resolver finish follow-up took
  129,073 ms. Round 25's five prompts all hit the 340 s outer timeout
  with 1–3 failing tests still open (p4 3/4 tests pass, p5 12/13 pass).
  15 minutes is about twice the longest real round-24 run (414 s) and
  leaves room for the bounded repair phase after model steps.
- **Per-step provider wait default: 300,000 ms (5m)** —
  `TIMEOUT_DEFAULTS.providerWaitMs` in `lib/timeouts.mjs` (already
  configurable via `--provider-wait`, `--timeout` and
  `TERMUX_CODE_PROVIDER_WAIT_MS` / `TERMUX_CODE_CALL_WAIT_MS` /
  `TERMUX_CODE_STALL_MS`; documented with the keyless constant in
  `lib/build-budget.mjs`). Round 25 used `--provider-wait 110` and cut
  routes that needed longer; 300 s matches the existing per-step default
  and exceeds the 129 s follow-up while staying under the 900 s run budget.
- `lib/cli-args.mjs`: `--run-budget` is an alias of `--build-budget` /
  `--wall-budget` (5–3600 s) and is documented in `USAGE`.
- `bin/termux-code.mjs`: keyless coding one-shot runs get the 900 s default
  when no explicit budget is passed; `keylessRun` checks the resolved
  model's `free`/`auth`/`keyless` fields and the prompt is a coding prompt.
- `budgetStopPlainLine` now includes: `Step: N/M (label)`, `Files written`
  with line counts, `Last test: <failing test> failed (command)` or the
  last check status, and the exact resume command (`termux-code --resume
  <session> -p "continue"` or re-run in workspace). The existing
  `Not finished: ...` start and `next:` wording are kept.
- Step tracking uses non-enumerable metrics keys (`currentStep`,
  `stepBudget`, `stepsSpent`, `currentStepLabel`, `lastTestFailure`) so
  existing exact-metrics tests keep their shape.

## Job 3 — owner-status expectation and full suite

`tests/owner-status.test.mjs` change:
- The CLI status test mocked only `/horde`, `/inferway` and `/guest`; other
  provider health probes hit live external endpoints. When `vireonix`
  returned HTTP 502 the old assertion required every configured provider
  in `Routes healthy now`, so an external outage failed our suite.
- The expectation now requires the mocked `horde` and `venice-guest`
  routes in the healthy section, rejects `freeseek` there (no health
  endpoint), and still checks every configured provider line matches
  either `healthy (HTTP 200)` or an honest external failure
  (`not healthy (HTTP 5xx|timeout|unreachable|no answer)`). Our status
  logic (configured list, mocked healthy routes, no-health route) is
  still tested; a live 5xx from an external provider no longer fails.

Full suite command (temp HOME, real HOME untouched):

```
HOME=/tmp/r26-suite3/home env -u TMUX -u TMUX_PANE \
TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result: **5,219 tests, 5,211 pass, 8 fail, exit 1**.
- `tests/owner-status.test.mjs` now passes (4/4), including the live CLI
  status test.
- All 5 new round-26 tests pass (focused: 9/9 with owner-status).
- 7 failures are pre-existing base `026bc46` mismatch in
  `tests/venice-guest-core.test.mjs` / `tests/endless-guest.test.mjs`:
  base `workers/venice-guest/src/core.js` (commit `6c43c0a`, before this
  round) reports `capStrategy: "rotate-on-cap"` while the tests expect
  `"park-on-cap"` and park/queued behavior. `workers/` was left alone per
  the rules.
- 1 failure was `tests/testnet-send-round24-2026-12-30.test.mjs`:
  `test private key must be 32-byte hex` from random ECDH key length
  leading-zero (flaky); focused rerun passed **4/4**.
- `benchmarks/pentest-report.md` rewritten by the suite was reverted with
  `git checkout -- benchmarks/pentest-report.md`.

## Job 3 — live prompts (keyless, fresh temp HOMEs/workspaces)

Command used for each clean run (`N=1..5`; prompts: p1 `/tmp/r26/prompts-p1.txt`
(round 25 p1), p2 `k2.txt`, p3 `k4.txt`, p4 `k5.txt`, p5 `/tmp/r25/prompts/p5.txt`):

```
HOME=/tmp/r26b/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 \
timeout 960 node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" \
  --headless --all-models -m apiaifree/free-ai -C /tmp/r26b/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

No `--build-budget`/`--run-budget` was passed, so the keyless 900 s default
applied. The outer `timeout 960` was the shell safeguard. Per-step wait was
configured to 300 s provider wait / 120 s call wait / 150 s stall wait.
The five runs were started together in separate fresh HOMEs/workspaces.

| # | Prompt / workspace | App exit & state | Files (source + tests lines) | Independent `node --test` | Counted |
|---|---|---|---|---|---|
| 1 | URL shortener `/tmp/r26b/ws/p1` | exit 124 (outer timeout), interrupted, partial | `src/shortener.mjs` 115, `tests/shortener.test.js` 184 (299) | tests 14, pass 2, fail 12 | **no** |
| 2 | Markdown SSG `/tmp/r26b/ws/p2` | exit 1, partial (`the run ended without an answer`; routes stopped answering) | `src/site.mjs` 225, no test file (225) | tests 0, pass 0, fail 0 | **no** |
| 3 | Dependency resolver `/tmp/r26b/ws/p3` | exit 1, partial; repair ran 3/3 steps, still failing test `graph add/duplicate/unknown edges` | `src/resolver.mjs` 236, `tests/resolver.test.js` 99 (335) | tests 4, pass 1, fail 3 | **no** |
| 4 | Expense ledger `/tmp/r26b/ws/p4` | exit 1, partial (`the run ended without an answer`; provider routes exhausted) | `src/ledger.mjs` 3, `tests/ledger.test.js` 69 (72) | tests 1, pass 0, fail 1 (file-level failure on 3-line module) | **no** |
| 5 | URL shortener retry `/tmp/r26b/ws/p5` | exit 124 (outer timeout), interrupted, partial; files complete and tests pass | `src/shortener.mjs` 148, `tests/shortener.test.js` 116 (264) | tests 14, pass 14, fail 0 | **no** (never reached `done/verified`; killed at 960 s while provider waits paused the task clock) |

Extra note: a separate solo p5 retry (`/tmp/r26c/ws/p5`, 217,726 ms) exited
1 partial after writing only `package.json` when routes stopped answering;
also not counted. Another earlier exploratory batch (`/tmp/r26`) with
`--max-turns 14` exposed that repair budget was 0 when the model loop had
used every step; the step-budget extension for bounded repair was fixed
and the clean five-run batch `/tmp/r26b` was run with `--max-turns 40`.

Attempted source + test lines across the five clean runs: 299 + 225 + 335
+ 72 + 264 = **1,195 lines**, but **0 counted** because no run ended
`done/verified` (p5's independent tests passed 14/14, but the process was
killed before verification/answer; the rule counts only `done/verified`).
No fake pass was recorded.

Per-route truth: `apiaifree/free-ai` was rate-limited/429 or parked; runs
fell back to `kilo/*:free`, `flm/auto`, `inferway/qwen/qwen4-35b-a3b-uncensored`,
`apisfreellm/free-ai`; p2/p4 hit provider-unavailable early; p1/p5 spent
long provider waits and hit the outer 960 s safeguard with the task-clock
budget paused during provider waits.

### Line total toward 20,000

- Prior running total: **7,720 lines**.
- Round 26 counted lines: **0**.
- Simple running total: **7,720 / 20,000** (**38.6%**; **12,280 short**).

## HOME hash

Before and after all edits, live runs and the full suite:

```
find "$HOME/.termux-code" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum
```

`a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc`
(before and after — unchanged).

## Still partial and why

- Job 3 target is not met: 0/5 prompts counted, 0 counted lines, running
  total still 7,720/20,000. Keyless routes stalled, were rate-limited,
  or stopped answering before a `done/verified` finish. p5's files pass
  14/14 independent tests but its process was killed by the outer 960 s
  timeout before the app could verify/answer (the existing build-budget
  design pauses the task clock during provider waits).
- Repair phase code is done and focused tests pass; live p3 exercised
  repair (3/3 steps spent, partial), but the model did not fix the
  remaining resolver tests within that budget.
- Full suite is not green because of 7 pre-existing base worker/test
  mismatches (`rotate-on-cap` vs `park-on-cap`, `workers/` left alone)
  and one flaky testnet key-length test that passed focused rerun; all
  round-26 code and owner-status tests pass.

## What is needed

- Stable keyless routes that answer within the per-step wait budget
  (or an owner decision on a longer outer timeout so the task-clock
  budget can produce its plain stop line instead of an outer kill).
- An owner decision on the pre-existing Venice guest rotation tests vs
  the merged `rotate-on-cap` worker core (no `workers/` change was made).
- Fix the testnet key generator flake (`ecdh.getPrivateKey()` can be 31
  bytes when the leading byte is zero; pad to 64 hex chars) in a future
  round, or rerun the full suite when green.

## `git ls-remote` for main

Run after push: `git ls-remote origin refs/heads/main`. The result is the
commit line reported in the round 26 final message.
