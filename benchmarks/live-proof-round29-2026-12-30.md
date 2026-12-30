# Live proof — round 29 (2026-12-30)

Round 29 fixes route truth and in-loop syntax checks. No refusal, censorship or
safety logic was changed. `workers/` was not edited. No keys, signup, IP/VPN or
session rotation were used. Live runs and all test runs used fresh temp HOMEs;
the real HOME was not touched.

**Result this round: 0 of 5 prompts counted, 0 new counted lines.**

## Job 1 — uncensored seats never answer from a normal route

- `isStrictUncensoredModel` / `isDefaultUncensoredSeat` in
  `lib/only-two-models.mjs` identify the strict uncensored seats.
- `buildFailoverPlan(..., { strictUncensored: true })` filters out normal routes
  (GrexLabs, OVH, freeseek, Kilo, etc.).
- `completeWithFailover` receives `uncensoredOnly`; the CLI sets it for the two
  default uncensored seats (and the default rows carry `onlyTwoModel`). The
  option is projected through `runFailoverTurn` so it reaches failover.
- When every uncensored route is capped/gated/down the call throws a
  `FailoverError` with `uncensoredOnly`, names every uncensored route with its
  real reason, and says "No normal route was used." No model answer or partial
  success is claimed; exit is non-zero.
- Regression test `round29 job1` drives gated AbliteratedAI DeepSeek/GLM plus a
  healthy GrexLabs normal route and asserts normal call count is 0 and both
  uncensored routes appear with the trial-verification gate reason.

## Job 2 — lists and error labels

- `defaultModelRows` is exactly three rows: DeepSeek V4.1 Flash (uncensored),
  GLM 5.3 Flash (uncensored), Auto (uncensored only). `allModelRows` keeps
  `venice-two`.
- `fetchVeniceGuestAvailability` records a plain reason;
  `venice-guest endpoint not reachable: ...` is shown by the CLI when the guest
  endpoint cannot be reached. When reachable, guest rows enter the catalogue and
  `venice-two` runs sequentially over the two guest models. Live stub check:
  reachable root GET + POST returned exit 0 with "Hello from Venice stub.";
  unreachable endpoint returned exit 1 with "venice-guest endpoint not reachable".
- 403 `trial_verification_required` is stored as the park reason and shown as
  "trial verification required" (not "parked after a timed-out attempt") in
  labels, pinned-unavailable messages and auto plans. `plainRouteReason` reports
  the gate and `safeFailureLabel` uses the gate label.
- Local pre-request failures use the stored reason (`route not eligible` / the
  pinned reason), never "no reply" or "no answer after 1s".
- `taskReportText` reads the workspace when no files were recorded; the CLI
  populates `summaryFiles` from the workspace before the summary/report, so a
  file on disk is listed with its line count and never "No files changed."
- `auto` prints each failed route and its real reason at normal verbosity
  (`[auto] tried provider/model — reason`) and prints all-out lines for every
  route including pre-failures. Auto error wrapping now propagates for any
  auto-mode error, not only after a provider-wait limit.

## Job 3 — node --check in the loop

- New `isJsSyntaxPath`, `runInLoopSyntax` and `formatSyntaxFeedback` in
  `lib/inloop-tests.mjs` run `node --check <file>` for every written/edited
  `.js`/`.mjs` path after a step. The feedback line
  `[In-loop syntax] <file>: syntax error — node --check failed: ...` goes into
  the next step's messages even when no test command exists. The existing test
  command still runs as in round 28.
- `metrics.inLoopChecks` records one entry per check with step, file, syntax
  ok/error and attached test counts. The task report has a `## In-loop checks`
  section and the summary prints one line per check with step, file, syntax and
  test counts. This round's live runs recorded 10 syntax checks (2 in p2, 4 in
  p3, 4 in p4); p4 caught two real syntax errors in `tests/ledger.test.js`
  before fixing them.

## Regression tests and full suite

New `tests/round29-truth-inloop-2026-12-30.test.mjs` is registered in
`package.json`. It covers strict uncensored no-normal-call, venice-two list
placement and reachable/unreachable guest endpoint, trial-gate labels, local
pre-request reason, workspace report scan, auto plan labels, syntax feedback in
the next step with no test command, in-loop summary lines and `node --check`
outcomes.

Commands and results (all with temp HOMEs, `VENICE_GUEST_ENDPOINT` loopback):

```
HOME=/tmp/r29f6 env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/r29f6 \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test \
  tests/round29-truth-inloop-2026-12-30.test.mjs \
  tests/auto-uncensored-round13-2026-12-29.test.mjs \
  tests/only-two-models-2026-12-29.test.mjs tests/gateway-routes.test.mjs
# 57 tests, 57 pass, 0 fail, exit 0

HOME=/tmp/r29f9 env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/r29f9 \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test \
  tests/abliterated-prompt-budget-round15-2026-12-30.test.mjs \
  tests/audit-503.test.mjs tests/failover.test.mjs tests/queue-race.test.mjs
# 222 tests, 222 pass, 0 fail, exit 0

# Base 61c4fe0 worktree, new test copied in:
HOME=/tmp/r29basehome VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  node --test tests/round29-truth-inloop-2026-12-30.test.mjs
# exit 1; 0 pass, 1 fail (new exports absent on base)

HOME=/tmp/r29full3 env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/r29full3 \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
# 5,240 tests, 5,240 pass, 0 fail, exit 0 (546s)
# after merging remote main 63bc895: 5,240 tests, 5,240 pass, 0 fail, exit 0 (534s)
```

`benchmarks/pentest-report.md` was reverted after each suite run rewrote it.

Remote `main` moved during this round to `63bc895` (PR #535, quota/stall CI
fixes and test expectation updates). It was merged into this branch as
`9d49f5e`; focused tests after the merge (timeouts, narration, round29) gave 68
pass, 0 fail, and the full suite stayed 5,240 pass, 0 fail.

## Job 4 — same five prompts, fresh temp HOMEs and workspaces

Command shape (default budget, no budget flags):

```
HOME=/tmp/r29live/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 \
  timeout 960 node bin/termux-code.mjs run "$(cat prompt-pN.txt)" \
  --headless --all-models -m apiaifree/free-ai -C /tmp/r29live/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

| # | Workspace | App exit & state | Files (source + test lines) | Independent `node --test` | In-loop checks / test runs | Counted |
|---|---|---|---|---|---|---|
| p1 | /tmp/r29live/ws/p1 | exit 1, partial, provider_wait_limit, 2 turns | package.json 7 (7) | none | 0 syntax, 0 runs | 0 |
| p2 | /tmp/r29live/ws/p2 | exit 1, partial, provider_error, 10 turns | package.json 12, src/site.mjs 175 (187) | none | 2 syntax ok; tests not run | 0 |
| p3 | /tmp/r29live/ws/p3 | exit 1, partial, provider_wait_limit, 6 turns | README.md 5, package.json 0, src/resolver.mjs 6, tests/resolver.test.js 4 (15) | 1 test, 0 pass, 1 fail | 4 syntax ok; 2 test runs, both fail (1 test, 0 pass, 1 fail) | 0 |
| p4 | /tmp/r29live/ws/p4 | exit 1, partial, provider_wait_limit, 9 turns | package.json 7, src/ledger.mjs 177, tests/ledger.test.js 131 (315) | 15 tests, 9 pass, 6 fail | 4 checks (2 syntax errors caught at steps 3 and 4, then syntax ok); 3 test runs (1 fail, 1 fail, 15 tests 9 pass 6 fail) | 0 |
| p5 | /tmp/r29live/ws/p5 | exit 1, partial, provider_error, 1 turn | package.json 8 (8) | none | 0 syntax, 0 runs | 0 |

All 5 runs were keyless, fresh temp HOME/workspace, default budget. None ended
`done/verified` with real model steps and at least one real passing test
exercising the code, so **0 of 5 prompts counted** this round (0 counted lines).
Attempted workspace lines this round: **532**.

### Line total toward 20,000

- Prior running total: **7,720 lines**.
- Round 29 counted lines: **0**.
- Running total: **7,720 / 20,000** (**38.6%**; **12,280 short**).

## Remaining partial work

- Job 4 target is not met: 0/5 prompts counted and 0 counted lines; running
  total remains 7,720/20,000. The runs still stopped partial (provider wait or
  provider error), though p2/p3/p4 wrote real files, p3/p4 ran in-loop tests,
  and p4's new syntax checks caught two real syntax errors in the test file
  before the model fixed them.
- Live auto all-out at normal verbosity was covered by unit tests and the
  printed route-failure path; no keyless live prompt exercised `auto` directly
  this round.
- Task report workspace scan lists files present in the workspace when no file
  record exists; it does not claim pre-existing files were changed.
- HOME hash before and after was identical:
  `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`.
