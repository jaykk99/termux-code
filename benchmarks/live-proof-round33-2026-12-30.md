# Live proof — round 33 (2026-12-30)

Round 33 adds deterministic pre-repair fixers, cuts the default slice size to
150 new lines, and allows 6 slices per prompt. No refusal, censorship or
safety filter was touched, and `workers/` was not edited. No keys, signup,
IP/VPN or session rotation were used. Live runs and the full suite used fresh
temp HOMEs; the real HOME hash was equal before and after.

**Result this round: 2 counted green slices, 266 counted lines.** Target was
1,000 counted lines. Both counted slices are from p2. The other 4 prompts
stopped in slice 1 on a provider outage before any test ran; a retry of those
4 prompts stopped on the same outage.

## Job 1 — deterministic pre-repair fixers

The fixers run after every failed independent test and before any model repair.
Each prints one line: fixer name, file, before result and after result.

| Fixer | What it does | Times fired live | Slices turned green |
|---|---|---|---|
| assert-import | On `X is not a function`, rewrites `node:assert` imports to `node:assert/strict` for `assertStrict`, `strictEqual`, `deepStrictEqual`; also replaces `const X = assert.strict` (for example with `assert` imported from `node:test`) with `import X from 'node:assert/strict'`, then reruns | 0 | 0 |
| syntax-rewrite | On a syntax error, prints the exact `file:line:column`, sends a prompt that asks for a whole-file rewrite of that one file only, runs `node --check` on that file, then reruns the test | 0 | 0 |
| missing-test | If a slice wrote source but no test file, builds a test file from the module's named exports (one import file and one `node:test` smoke test per export), writes it, then runs it | 0 | 0 |
| **Total** | | **0** | **0** |

Live fixer count was 0 because p1/p3/p4/p5 never reached a test: provider
outage stopped them in slice 1. p2's two counted slices passed their tests
without needing a fixer, and its other 4 slices wrote no source or test lines.
The fixers are covered by `tests/round33-deterministic-fixers-2026-12-30.test.mjs`:
the assert-import rewrite is executed against a real `node --test` file built
from the round 32 p1 failure, and the generated smoke test is executed against
a real module (4 smoke tests pass). The syntax fixer prompt carries the exact
line and column and the single-file rewrite instruction.

## Job 2 — 150 new lines per slice and up to 6 slices

- `SLICE_TARGET_NEW_LINES = 150`; each slice prompt says
  `Keep this slice small: write at most about 150 new source and test lines.`
  and the start line prints
  `Slices: 6 planned · per-slice budget 8m · overall wall 30m · max 150 new lines/slice`.
- `SLICE_COUNT = 6`, minimum 3 and maximum 6. `buildSlicePlan` puts the prompt
  exports into up to 6 balanced slices; the live prompts planned 6 slices each.
- The 480s slice budget, 1,800s overall wall and the truth bar are unchanged.
  A slice counts only on a passing independent test, code written and new lines.

## Job 3 — same 5 keyless live prompts

Command shape (fresh temp HOME and workspace per prompt, default budgets):

```
HOME=/tmp/r33live/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 timeout 1900 \
node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" --headless \
  --all-models -m apiaifree/free-ai -C /tmp/r33live/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

All 5 printed the 6-slice start line. The runs were launched together.

### Slice tables

**p1** — `/tmp/r33live/ws/p1`, exit 1, provider outage in slice 1, 0 files

| Slice | Outcome | Lines | Fixers | Repairs | Final test |
|---|---|---|---|---|---|
| 1/6 | not counted — provider outage stopped the run before the test | 0 | none | 0 | not run |
| 2/6–6/6 | not started — provider outage | 0 | none | 0 | not run |

**p2** — `/tmp/r33live/ws/p2`, exit 1 partial, 200 workspace lines, 2 counted slices

| Slice | Files it will create/change | Outcome | Lines | Fixers | Repairs | Final test | Time |
|---|---|---|---|---|---|---|---|
| 1/6 | package.json, src/site.mjs, tests/site.test.js | **counted (done/verified)** | **146** | none | 0 | passed (4 tests) | 114.9s |
| 2/6 | package.json, src/site.mjs, tests/site.test.js | not counted: empty slice — no new source or test line written (provider_error; test passed) | 0 | none | 0 | passed (4 tests) | 146.0s |
| 3/6 | src/site.mjs, tests/site.test.js | not counted: empty slice — no new source or test line written (provider_error; test passed) | 0 | none | 0 | passed (4 tests) | 69.4s |
| 4/6 | src/site.mjs, tests/site.test.js | not counted: empty slice — no new source or test line written (verified_answer; test passed; changed: build.mjs) | 0 | none | 0 | passed (4 tests) | 82.8s |
| 5/6 | src/site.mjs, tests/site.test.js | not counted: empty slice — no new source or test line written (verified_answer; test passed; changed: package.json) | 0 | none | 0 | passed (4 tests) | 10.4s |
| 6/6 | src/site.mjs, tests/site.test.js, README.md | **counted (done/verified)** | **120** | none | 0 | passed (4 tests) | 261.8s |

Independent `node --test tests/site.test.js`: 4 tests, 4 pass, 0 fail.
Workspace: README.md 22, build.mjs 9, package.json 7, src/site.mjs 105,
tests/site.test.js 57 (200 lines). Slice 6 counted 120 added lines because it
rewrote lines that existed after slice 1; counted lines are additions since the
last counted slice (the same measure as round 31), so counted lines (266) can
be larger than the final 200-line workspace.

**p3** — `/tmp/r33live/ws/p3`, exit 1, provider outage in slice 1, 19 lines

| Slice | Outcome | Lines | Fixers | Repairs | Final test |
|---|---|---|---|---|---|
| 1/6 | not counted — provider outage stopped the run before the test | 0 | none | 0 | not run |
| 2/6–6/6 | not started — provider outage | 0 | none | 0 | not run |

Workspace package.json 19 lines; no source or test.

**p4** — `/tmp/r33live/ws/p4`, exit 1, provider outage in slice 1, 0 files

| Slice | Outcome | Lines | Fixers | Repairs | Final test |
|---|---|---|---|---|---|
| 1/6 | not counted — provider outage stopped the run before the test | 0 | none | 0 | not run |
| 2/6–6/6 | not started — provider outage | 0 | none | 0 | not run |

**p5** — `/tmp/r33live/ws/p5`, exit 1, provider outage in slice 1, 8 lines

| Slice | Outcome | Lines | Fixers | Repairs | Final test |
|---|---|---|---|---|---|
| 1/6 | not counted — provider outage stopped the run before the test | 0 | none | 0 | not run |
| 2/6–6/6 | not started — provider outage | 0 | none | 0 | not run |

Workspace package.json 8 lines; no source or test.

### Retry of p1, p3, p4, p5 after the provider outage

A fresh-temp-HOME retry of the 4 outage prompts also stopped on the same
provider outage (all routes rate limited, access blocked or no answer): p1,
p3 and p4 wrote no files; p5 wrote package.json 8 lines. No test ran and no
slice counted. Primary run results above are the reported batch.

### Counted and attempted lines

| Prompt | Counted slices | Counted lines | Attempted workspace lines |
|---|---|---|---|
| p1 | 0 | 0 | 0 |
| p2 | 2 (slice 1 and slice 6) | 266 | 200 |
| p3 | 0 | 0 | 19 |
| p4 | 0 | 0 | 0 |
| p5 | 0 | 0 | 8 |
| **Total** | **2** | **266** | **227** |

### Route tables, caps and gates

Round 30 route table (carried forward; full per-step lines are in
`benchmarks/live-proof-round30-2026-12-30.md`):

| Prompt | Round30 route rows | Answered routes | Caps/gates that moved on |
|---|---|---|---|
| p1 | 6 | flm/auto (4 steps) | apiaifree HTTP 429; abliteratedai HTTP 403 cap; vireonix 502; horde worker demotion |
| p2 | 24 | flm/auto, horde/koboldcpp, blockrun/nvidia | apiaifree 429; abliteratedai 403 cap; vireonix 502; blockrun 429; horde queue timeout; invalid tool calls |
| p3 | 16 | flm/auto, horde/Qwen, horde/koboldcpp, blockrun | apiaifree 429; abliteratedai 403 cap; blockrun 429; vireonix 502; invalid tool calls |
| p4 | 12 | flm/auto, blockrun, horde/koboldcpp | apiaifree 429; abliteratedai 403 cap; blockrun 429; horde queue timeout; flm empty reply |
| p5 | 3 | inferway/qwen | apiaifree 429; vireonix 502 |

Round 33 route tables (saved reports, normal verbosity):

- **p1**: 1 route row before outage; apiaifree 429, vireonix 502 and the rest
  rate limited or no answer.
- **p2**: 18 route rows. inferway/qwen 8 steps (13.9s mean), blockrun/nvidia
  nemotron 1 step, horde Gemma 2, horde/Qwen 1, horde L3-8B 1, blockrun
  poolside 1, kilo/nvidia 2. Failures: apiaifree 429, vireonix 502,
  abliteratedai prompt-length refusal (about 3,500 char trial limit on 8,101
  and 13,278 char prompts), abliteratedai daily pool cooldown, kilo rate
  limits, horde queue timeout.
- **p3**: 2 route rows before outage; providers rate limited/no answer.
- **p4**: 1 route row before outage; providers rate limited/no answer.
- **p5**: 2 route rows before outage; providers rate limited/no answer.
- **Retries (p1, p3, p4, p5)**: 1–2 route rows each; `No answer: tried
  ovh/... (rate limited), inferway/... (access blocked), apisfreellm/free-ai
  (rate limited), kilo/... (rate limited)`.

Honest cap/gate statement: cap/gate movement stayed zero-wait; the dominant
failure was a provider outage: almost every keyless route was rate limited,
access blocked or silent. p2 got through on inferway/qwen and horde, and its
test passed 4/4 on slices 1 and 6. No live test failure occurred that the
deterministic fixers could act on; only unit/integration tests exercised them.

### Line total toward 20,000

- Corrected (round 34 counting fix): round 33 counted lines are **200** (p2 final workspace files counted once; the earlier 266 double-counted a rewrite); running total: **7,944 + 200 = 8,144 / 20,000** (**40.7%**; **11,856 short**). Attempted workspace lines stay separate at 227.

## Regression tests and full suite

New `tests/round33-deterministic-fixers-2026-12-30.test.mjs` is registered in
`package.json`. It covers 150-line slice target and 6-slice cap, assert-import
rewrite and execution, mechanical smoke test generation and execution, exact
syntax line/column and single-file rewrite prompt, fixer output line, and
fixer names in the `Slices:` summary. Round 31 and 32 tests were updated for
6 slices, the 150-line prompt, the Round 33 title, columns and fixer fields.

`node --check` passed on every edited `.js`/`.mjs` file (`lib/slices.mjs`,
`bin/termux-code.mjs`, and all three round test files).

Full suite (fresh temp HOME `/tmp/r33full`, loopback Venice endpoint):

```
HOME=/tmp/r33full env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/r33full \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
ℹ tests 5262
ℹ pass 5262
ℹ fail 0
```

`benchmarks/pentest-report.md` was rewritten by the suite and reverted with
`git checkout -- benchmarks/pentest-report.md`.

## HOME hash

- Before and after: `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`
- Real HOME was not touched; all live runs and suite runs used temp HOMEs
  (`/tmp/r33live/home-p1..p5`, `/tmp/r33retry/home-p1,3,4,5`, `/tmp/r33full`,
  `/tmp/r33f`).

## Remaining partial work

- **Target not met:** 266 reported counted lines (corrected to 200 by final-file counting) from 2 green slices vs 1,000 target. Corrected running total is 8,144/20,000 (11,856 short).
- **p1, p3, p4, p5:** stopped in slice 1 by a provider outage before any test
  could run; the retry stopped the same way. No fixer could fire without a
  failing test.
- **p2:** 2 of 6 slices counted; slices 2–5 wrote no source or test lines and
  are reported as empty slices with their real reasons. All 6 slices' tests
  passed 4/4. The prompt is still partial because empty slices are not counted.
- **Fixers:** implemented and covered by passing unit/integration tests; live
  fixer table is 0 fired, 0 green because the outage prevented test failures
  and p2 passed without needing them.
- **No new service or key was added;** routes were the same keyless providers
  as round 30.
