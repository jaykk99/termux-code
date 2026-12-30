# Live proof — round 28 (2026-12-30)

Round 28 adds in-loop test feedback and a plain done-means line to the build
loop. No refusal, censorship or safety logic was changed. `workers/` was not
edited. No keys, signup, IP/VPN or session rotation were used. Live runs and
all test runs used fresh temp HOMEs; the real HOME was not touched.

**Result this round: 0 of 5 prompts counted, 0 new counted lines.**

## Job 1 — tests inside the loop

New `lib/inloop-tests.mjs` holds the detection, failure parsing, feedback
formatting, timed process-group runner and done-means line builder.
`bin/termux-code.mjs` calls it once at the end of a step that wrote or edited a
source/test path, when a real test file exists in the workspace:

- Command: `agent.verify.command` when it looks like a test command, otherwise
  the detected verify command. A non-test check command is not run as an
  in-loop test suite.
- Timeout: 10,000 ms default, overridable with
  `agent.inLoopTestTimeoutMs` or `TERMUX_CODE_INLOOP_TEST_TIMEOUT_MS`. The
  child runs in its own process group; on timeout the group is killed with
  SIGTERM then SIGKILL and the next step gets `test run timed out`.
- Feedback in the next step: pass/fail counts, first failing test name,
  assertion `actual` and `expected`, and a short `Output top:` excerpt (a few
  hundred characters). At most one run per step.
- No test command: the loop does not invent one and tells the model
  `no test command yet` once.
- In-loop feedback never sets `metrics.verification` or `observedCheck`; it does
  not mark the task verified. A failed in-loop signature is reused by the
  round 27 local-evidence finish helper so the same failing suite is not run
  twice immediately.
- The round 26 repair phase and round 27 finish-from-evidence rule remain. The
  old verify-after-write block is gated behind
  `TERMUX_CODE_LEGACY_VERIFY_AFTER_WRITE=1` so there is no duplicate per-step
  run.

## Job 2 — done-means line and counts

At the start of a build task the loop prints one plain line and puts the same
line in the system message, for example from live p4:

```
Done means: write package.json, src/ledger.mjs, tests/ledger.test.js, README.md; test command: npm test; tests must pass.
```

`metrics.buildDoneMeans` stores the line. `metrics.inLoopTestRuns` and
`metrics.inLoopTestFailures` count in-loop runs and failing runs;
`metrics.inLoopTestLast` keeps the last result (`command`, `passed`, `timedOut`,
`exitCode`, `tests`, `pass`, `fail`, `failingTest`). The task report and
summary include `In-loop tests: N run, F failing` when at least one run
happened.

## Regression tests and full suite

New `tests/round28-inloop-tests-2026-12-30.test.mjs` is registered in
`package.json` and covers failing feedback (name, actual/expected, counts,
top output), one run per step, slow-suite timeout, no-test-command note,
done-means line in the start prompt, passing feedback not verifying, and
helper formatting.

Commands and results (all with temp HOMEs):

```
HOME=/tmp/r28-focus-home VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  node --test tests/round28-inloop-tests-2026-12-30.test.mjs \
  tests/round27-finish-green-2026-12-30.test.mjs
# 11 tests, 11 pass, 0 fail, exit 0

HOME=/tmp/r28-focus-home2 env -u TMUX -u TMUX_PANE \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  node --test tests/long-turn.test.mjs \
  tests/round28-inloop-tests-2026-12-30.test.mjs
# 28 tests, 28 pass, 0 fail, exit 0

# Base 1724802 worktree, new test copied in:
HOME=/tmp/r28-base-home VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  node --test tests/round28-inloop-tests-2026-12-30.test.mjs
# exit 1; 1 test file failed (lib/inloop-tests.mjs absent on base)
```

Full suite in this workspace with a fresh temp HOME:

```
HOME=/tmp/r28-suite2-home env -u TMUX -u TMUX_PANE \
TMUX_TMPDIR=/tmp/tmux-hw2 VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result: **5,234 tests, 5,234 pass, 0 fail, exit 0**. The suite rewrote
`benchmarks/pentest-report.md`; it was reverted with
`git checkout -- benchmarks/pentest-report.md`.

Remote `main` moved during the round (to `79d7eb5`, a hard-wall-clock/quota
change). It was merged with a conflict only in the `package.json` test list
(both the upstream `quota-wallclock` test and the round 28 test are kept).
That upstream commit left 10 test expectations at the old generous caps; this
round adapted them to the new caps (60 s default stall, 120 s provider wait,
20 s worker boot wait, sparse non-TTY wait lines) without editing `workers/`.
Focused runs on the merged tree: 124/124 pass and 94/94 pass; the full suite
above is the final green run.

## Job 3 and Job 4 — 5 keyless round 26 prompts with the default budget

Command used for each fresh run (`N=1..5`; prompts `/tmp/r26b/prompt-pN.txt`,
fresh workspaces `/tmp/r28/ws/pN`, fresh temp HOMEs `/tmp/r28/home-pN` copied
from `/tmp/r22/min-base`):

```
HOME=/tmp/r28/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 \
timeout 960 node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" \
  --headless --all-models -m apiaifree/free-ai -C /tmp/r28/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

No budget flag was passed, so the 780 s keyless hard-wall default applied; the
outer `timeout 960` was only a shell safeguard.

Independent test command per workspace:

```
HOME=/tmp/r28/indep-home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  timeout 45 node --test
```

| # | Workspace | App exit & state | Files (source + test lines) | Independent `node --test` | In-loop runs / failing | Counted |
|---|---|---|---|---|---|---|
| 1 | URL shortener `/tmp/r28/ws/p1` | exit 1, partial, 13m budget, 17 turns | `src/shortener.mjs` 230, `tests/shortener.test.js` 127 (357) | exit 1; tests 1, pass 0, fail 1 (file syntax error) | 0 / 0 | **no** |
| 2 | Markdown SSG `/tmp/r28/ws/p2` | exit 1, partial, `provider_wait_limit` at 370 s, 2 turns | `src/site.mjs` 200, no test file (200) | exit 0; tests 0, pass 0, fail 0 | 0 / 0 | **no** |
| 3 | Dependency resolver `/tmp/r28/ws/p3` | exit 1, partial, 13m budget, 9 turns | `src/resolver.mjs` 235, `tests/resolver.test.js` 53 (288) | exit 1; tests 4, pass 0, fail 4 | 1 / 1 | **no** |
| 4 | Expense ledger `/tmp/r28/ws/p4` | exit 1, partial, 13m budget, 12 turns | `src/ledger.mjs` 241, `tests/ledger.test.js` 156 (397) | exit 1; tests 1, pass 0, fail 1 (file syntax error) | 1 / 1 | **no** |
| 5 | URL shortener retry `/tmp/r28/ws/p5` | exit 1, partial, `local_check_failed` at 185 s, 2 turns | no source/test file, only `package.json` (0) | exit 0; tests 0, pass 0, fail 0 | 0 / 0 | **no** |

In-loop totals across the five runs: **2 runs, 2 failing** (p3 and p4 each
reported one failing in-loop run in their report; p1 wrote its test file too
late or outside the tracked write path to get an in-loop run, and p2/p5 wrote
no test file).

Attempted source + test lines: 357 + 200 + 288 + 397 + 0 = **1,242 lines**,
but **0 counted** because no run ended `done/verified` with real model steps
and at least one real passing test. No fake pass was recorded.

What the model got wrong, one sentence per failed run:

- **p1:** It wrote a test file with invalid JavaScript (`new Shortener({ new LinkStore(), ... })` -> `SyntaxError: Unexpected identifier 'LinkStore'`) and did not repair the syntax before the 13m budget ended.
- **p2:** It wrote only `package.json` and `src/site.mjs`, never wrote the required test file, README or `index.html`, then the provider stopped answering and the run stopped at the provider wait limit.
- **p3:** It wrote tests and code, saw one failing in-loop run, but all 4 independent tests still failed and it never fixed the resolver logic or wrote README before the budget ended.
- **p4:** It ended `src/ledger.mjs` with invalid syntax (`export { runCli } export default runCli;`), so the test file failed to parse, and it did not repair that before the budget ended.
- **p5:** It wrote only `package.json` and no source or test file, then hit `local_check_failed` and spent its repair budget after 1 of 3 repair steps.

Per-route truth: `apiaifree/free-ai` was rate-limited/parked; runs fell back
to keyless routes including `flm/auto`, `kilo/recursive/flint-v1.1:free`,
`horde/koboldcpp/...`, `abliteratedai/...`, `grexlabs/...` and
`inferway/qwen/qwen4-35b-a3b-uncensored`. p1, p3 and p4 self-stopped at the
13m hard-wall budget with exit 1; p2 stopped at the provider wait limit and p5
at the local check repair budget, both with exit 1 before the outer timeout.

### Line total toward 20,000

- Prior running total: **7,720 lines**.
- Round 28 counted lines: **0**.
- Running total: **7,720 / 20,000** (**38.6%**; **12,280 short**).

## HOME hash

Command before and after all work:

```
find "$HOME/.termux-code" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum
```

- Before: `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`
- After: `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`
- Equal: **yes**. Every focused test, full-suite run, independent test and live
  run in round 28 used a temp HOME; the real HOME was not used.

## Still partial and why

- Job 4 target is not met: 0/5 prompts counted and 0 counted lines; running
  total remains 7,720/20,000. In-loop feedback worked in p3 and p4 (one failing
  run each), but the budget was consumed by provider waits and early syntax /
  missing-file errors; p1/p4/p3 self-stopped at the 13m default and p2/p5
  stopped early on provider/repair budgets.
- `tests/round28-inloop-tests-2026-12-30.test.mjs` covers the new behavior on
  temp HOMEs; full suite is green after fixing one metric-key deepEqual
  regression in `tests/long-turn.test.mjs` (new metric keys are now set only
  when an in-loop run happens).
- `workers/` was left untouched.

## What is needed

- Stable keyless routes that answer inside the budget, or an owner decision on
  a longer budget so model steps can repair failing tests and reach
  `done/verified`.
