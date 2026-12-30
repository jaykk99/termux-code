# Live proof — round 25 (2026-12-30)

Round 25 for `jaykk99/termux-code`. Base: `main` at `fc4c59e`
(round 24), pulled first to owner updates at `08907b7`. No refusal,
censorship or model-provider safety logic was changed. `workers/` was
left alone. No keys, signup, IP/VPN or session rotation were used. All
keyless live runs used fresh temp HOMEs under `/tmp/r25/home-*` and
fresh workspaces under `/tmp/r25/ws/*`.

**Result this round: 0 of 5 prompts counted, 0 new counted lines.
Running total stays `7,720 / 20,000` lines.**

## Job 1 — empty test file never passes

Changes:
- `lib/verify.mjs`: added a test-source gate (`nodeTestSourceHasCases`,
  `readNodeTestSource`, `testEvidenceWithSource`). A test command whose
  test file defines no real `test`/`it`/`describe` case and no executed
  assertion/expect call returns not verified with the plain reason
  `test file has no test cases`. Files with no test files at all keep
  the old path (only an existing test file with zero cases rejects).
- `lib/build-finish.mjs`: generated app build verification rejects an
  empty test file at the tests stage with the same reason.
- `lib/finish-checks.mjs`: delivered `tests/*.test.*` / `*.spec.*` files
  with no real cases get an `empty-test-file` issue naming the file and
  `test file has no test cases`.
- `bin/termux-code.mjs`: tool-loop evidence, focused/passed check
  evidence, failure evidence, preflight local verify, and
  `runCheckWithFallback` / fallback / `repairedFullCheck` all use the
  source-backed test evidence. A real pass clears any gate reason; an
  empty test file sets `metrics.testGateReason` and a remaining
  deliverable with the plain reason.
- `lib/not-done.mjs`: pending-check wording uses the plain gate reason.

Regression test: `tests/loop-truth-round25-2026-12-30.test.mjs`
(registered in `package.json` `testFiles`).

Commands and results:
- `node --check bin/termux-code.mjs lib/verify.mjs lib/action-guards.mjs lib/export-guard.mjs` — exit 0.
- `HOME=$(mktemp -d) VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test tests/loop-truth-round25-2026-12-30.test.mjs tests/audit-485.test.mjs tests/loop-breaker.test.mjs tests/finish-checks.test.mjs`
  — **42 tests, 42 pass, 0 fail**.
- Base regression in `git worktree add --detach /tmp/r25/base fc4c59e`
  with the new test file copied in:
  `node --test tests/loop-truth-round25-2026-12-30.test.mjs` — **exit 1,
  0 pass, 1 fail** (the new gates/modules do not exist on `fc4c59e`; the
  empty-test regression case cannot pass there).
- Empty test-file case in the new test: a `tests/empty.test.js` with
  only `node:test` / `assert` imports and a passing summary gets
  `status: null`, `reason: "test file has no test cases"`, and the
  finish gate returns `ok: false`; one real `test(...)` exercising the
  code gets `status: "passed"` and `ok: true`.

## Job 2 — loop guards and failure feedback

Changes:
- `lib/action-guards.mjs` (new):
  - `RepeatedActionGuard`: fingerprints tool name + stable args; allows
    a bounded number of retries (default 4, preserving existing
    bounded-retry and loop-breaker tests), then holds the repeat and
    tells the model the call with the same input already ran and no
    file changed since, and to use a different action. Successful file
    writes call `noteProgress()` to clear the seen set. Meta bookkeeping
    tools (`app_spec`, `todo*`, `plan*`) keep their own bounded retries
    and are not held by this guard.
  - `NoProgressGuard`: after K = 6 consecutive steps (env
    `TERMUX_CODE_NO_PROGRESS_STEPS` overrides) with no file change and
    no new tool action, the step loop ends `partial` with
    `stopReason: "no_progress"`, a resumable checkpoint and a plain
    line; `lib/not-done.mjs` stops auto-continue with `/resume`
    guidance. Big-build plans keep their own module-ceiling salvage
    guard.
  - `parseTestFailure` + `buildTestFailureFeedback`: extracts failing
    test names, the AssertionError `actual`/`expected` block, stderr
    tail, current file content (up to 6000 chars) and tells the next
    step to fix the code, not replace the module. This text is appended
    to `qualityNotes` on a failed check so the next provider step
    receives it.
- `lib/export-guard.mjs` (new): scans workspace JS/MJS/CJS imports and
  refuses a rewrite that drops an export another file imports, naming
  the dropped export and the importing file; wired into `write_file`,
  `edit_file`/`multi_edit`, and `apply_patch` planned writes in
  `lib/tools.mjs`.
- `tests/loop-truth-round25-2026-12-30.test.mjs`: focused tests cover
  repeated-action hold, no-progress stop + resumable stop, export-drop
  refusal through `runTool`, and failure feedback fields; all fail on
  `fc4c59e` (new modules missing).

Focused results: **42/42 pass**. Full suite: see below.

## Job 3 — live prompts (keyless, fresh temp HOMEs/workspaces)

Commands used per run (fresh `/tmp/r25/home-pN` copied from
`/tmp/r22/min-base`, fresh `/tmp/r25/ws/pN`, keyless only, no update
check, `--all-models -m apiaifree/free-ai`):

```
HOME=/tmp/r25/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=110000 TERMUX_CODE_STALL_MS=120000 \
timeout 340 node bin/termux-code.mjs run "$(cat /tmp/r25/prompts/pN.txt)" \
  --headless --all-models -m apiaifree/free-ai -C /tmp/r25/ws/pN \
  --output-format stream-json --max-turns 14 --timeout 240 \
  --provider-wait 110 --outage-wait 0 --no-update-check
```

p5 used a 500 s outer timeout / 420 s app timeout and 12 turns.

| # | Prompt / workspace | App exit & state | Files (source + tests lines) | Independent `node --test` | Counted |
|---|---|---|---|---|---|
| 1 | URL shortener `/tmp/r25/ws/p1` (`/tmp/r25/prompts/p1.txt`) | exit 124 (outer timeout), interrupted, partial | `src/shortener.mjs` 172, `tests/shortener.test.js` 117 (289) | tests 1, pass 0, fail 1 (file-level failure on `runCli`/exit) | **no** |
| 2 | Markdown SSG `/tmp/r25/ws/p2` (`/tmp/r24/prompts/k2.txt`) | exit 124, result `cancelled`, completionState `partial`, 8 turns | `src/site.mjs` 217, `tests/site.test.js` 91 (308) | tests 4, pass 1, fail 3 | **no** |
| 3 | Dependency resolver `/tmp/r25/ws/p3` (`/tmp/r24/prompts/k4.txt`) | exit 124, result `cancelled`, completionState `partial` | `src/resolver.mjs` 210, `tests/resolver.test.js` 83 (293) | tests 4, pass 2, fail 2 | **no** |
| 4 | Expense ledger `/tmp/r25/ws/p4` (`/tmp/r24/prompts/k5.txt`) | exit 124, result `cancelled`, completionState `partial`, 6 turns | `src/ledger.mjs` 203, `tests/ledger.test.js` 106 (309) | tests 4, pass 3, fail 1 | **no** |
| 5 | URL shortener retry `/tmp/r25/ws/p5` (`/tmp/r25/prompts/p5.txt`) | exit 1, result `internal_error`, completionState `partial` | `src/shortener.mjs` 101, `tests/shortener.test.js` 110 (211) | tests 13, pass 12, fail 1 | **no** |

Per-route truth (keyless only):
- `apiaifree/free-ai` wrote real files in each run, then stalled on
  provider waits; p1/p3 were answered by fallbacks `apisfreellm/free-ai`
  and `inferway/qwen/qwen4-35b-a3b-uncensored` after the pinned route
  timed out and parked.
- `apisfreellm/free-ai` answered p4 after a stall; all routes still hit
  the 340 s outer timeout before the app could finish verifying.
- p5 hit the existing internal error
  `((intermediate value) ?? []).map is not a function...` on an
  `edit_file` retry after its test showed
  `resolve returns expired:true after TTL` failing; the run ended
  partial, not verified.
- The failure feedback did reach the model in p3/p4/p5: stderr showed
  exact failing test names such as `deterministic topological order`,
  `parseCsv and parseAmount including invalid`, and
  `resolve returns expired:true after TTL`; the model attempted fixes
  but routes stalled or the app hit the existing error before a
  verified finish.

Attempted source + test lines across the five runs: 289 + 308 + 293 +
309 + 211 = **1,410 lines**, but **0 lines counted** because no run
ended `done/verified` with an independent passing real test that
exercises the code.

### Line total toward 20,000

- Prior running total: **7,720 lines**.
- Round 25 counted lines: **0**.
- Simple running total: **7,720 / 20,000** (**38.6%**; **12,280 short**).

## Full suite

Command (temp HOME, no real HOME touched):

```
HOME=/tmp/r25/home-suite2 env -u TMUX -u TMUX_PANE \
TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result: **5,211 tests, 5,210 pass, 1 fail, exit 1** (528,606 ms).

The single failure was `tests/owner-status.test.mjs` — `CLI status command
prints plain output with healthy routes and no prompts`: the live health
probe returned `vireonix: not healthy (HTTP 502)` instead of healthy, so
the healthy-routes line omitted `vireonix`. A focused rerun of that file
gave the same external 502 failure (3 pass, 1 fail). No code changed in
this round touches status or provider routing. `benchmarks/pentest-report.md`
was rewritten by the suite and reverted with `git checkout -- benchmarks/pentest-report.md`.

## HOME hash

Before and after all live runs and the full suite:

```
find "$HOME/.termux-code" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum
```

`a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc` (before and after — unchanged).

## Still partial and why

- Jobs 1 and 2 code and focused tests are done and pass, but the full
  suite has one external route-health failure (`vireonix` HTTP 502), not
  a code regression.
- Job 3 is partial: 0/5 prompts counted, 0 counted lines, running total
  still 7,720/20,000. The keyless routes timed out/stalled before
  `done/verified`; p5 also hit the pre-existing malformed-edit internal
  error. No fake pass was recorded; every run is reported partial.

## What is needed

- A stable keyless uncensored route that answers within the per-step
  wait budget, or a longer allowed wait budget for keyless runs; routes
  `apiaifree/free-ai`, `apisfreellm/free-ai`, `flm/auto`, and Kilo
  free routes stalled or fell back repeatedly today.
- The external route health probe for `vireonix` returning 200 (or an
  owner decision to tolerate 502 in the owner-status expectation) so the
  full suite is green.

## `git ls-remote` for main

Run after push: `git ls-remote origin refs/heads/main`. The result is the
commit line reported in the round 25 final message; the round 25 commit
contains the code, tests and this report.
