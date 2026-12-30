# Live proof — round 32 (2026-12-30)

Round 32 adds a repair loop inside each slice: when the independent test fails,
the CLI parses the failure (file, line, kind, expected/actual), puts it as the
top instruction of the next step in that slice, and allows up to 3 repair steps
within the slice budget. A slice is done/verified only when the independent
test passes on the final attempt. Empty slices and the files a slice will
create or change are shown in the `Slices:` summary.

No refusal, censorship or safety filter was touched, and `workers/` was not
edited. No keys, signup, IP/VPN or session rotation were used. Live runs and the
full suite used fresh temp HOMEs; the real HOME hash was equal before and after.

**Result this round: 0 counted green slices, 0 counted lines.** Target was
1,000 counted lines. All 5 prompts exited 1 partial. The last run was the one
table below; 35 repair steps printed one line each and none ended with a
passing independent test.

## Job 1 — repair loop

- `parseTestFailure` in `lib/slices.mjs` reads `node:test` output and returns
  the error kind (`syntax`, `assertion`, `runtime`), file, line, test name,
  expected and actual values. Syntax errors are identified first, using the
  test file location before any stack.
- `buildRepairPrompt` makes the parsed failure the top instruction of the next
  step in the same slice. For a syntax error the instruction is:
  `Fix the syntax error in <file>:<line> first, before any new code.` and the
  prompt repeats `Fix <file> first, before any new code.` For an assertion it
  puts `Fix the failing assertion in <file>:<line> first: expected ..., actual
  ...` at the top and lists Expected and Actual below.
- `bin/termux-code.mjs` runs the independent test after the slice turn. If it
  fails, up to 3 repair steps run while the slice budget and overall wall
  remain. Each repair prints one line: step, file:line, error kind, result
  (`[repair] slice N/3 step M/3 · file:line · kind · result: ...`).
- A slice counts only when the independent test passes on the final attempt
  (after any repair), real source/test code was written in that slice, and new
  deliverable lines exist. No repair, no test pass, no counted lines.

## Job 2 — empty slices and file lists

- Before each slice starts the CLI prints
  `[slice] Slice N/3 will create or change: <files>`. Plan lines also include
  `files: ...`.
- Every slice line in the `Slices:` summary shows `repairs N` and
  `files <list>`, along with outcome, lines and test result.
- A slice that writes no new source or test line is reported as
  `empty slice — no new source or test line written (...)` with the real reason
  (for example `verified_answer`, `provider_error`, or a slice budget stop).

## Job 3 — same 5 keyless live prompts

Command shape (fresh temp HOME and workspace per prompt, default budgets):

```
HOME=/tmp/r32live/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 timeout 1900 \
node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" --headless \
  --all-models -m apiaifree/free-ai -C /tmp/r32live/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

All 5 printed `Slices: 3 planned · per-slice budget 8m · overall wall 30m`.
The runs were launched together, so provider routes were shared.

### Slice tables

**p1** — `/tmp/r32live/ws/p1`, exit 1, partial, 321 lines

| Slice | Files it will create/change | Outcome | Lines | Repairs | Test result | Time |
|---|---|---|---|---|---|---|
| 1/3 | package.json, src/shortener.mjs, tests/shortener.test.js | not counted: independent test failed | 0 | 2 | failed (13 tests, 13 failed) | 480.8s |
| 2/3 | package.json, src/shortener.mjs, tests/shortener.test.js | not counted: empty slice — no new source or test line written (1m21s budget ended before verification) | 0 | 1 | failed (13 tests, 13 failed) | 480.1s |
| 3/3 | src/shortener.mjs, tests/shortener.test.js, README.md | not counted: empty slice — no new source or test line written (1m21s budget ended before verification) | 0 | 3 | failed (13 tests, 13 failed) | 479.8s |

Repair failures parsed: `tests/shortener.test.js:8` runtime (`assertStrict is
not a function`) on every repair step. Files: package.json 7,
src/shortener.mjs 157, tests/shortener.test.js 157.

**p2** — `/tmp/r32live/ws/p2`, exit 1, partial, 250 lines

| Slice | Files it will create/change | Outcome | Lines | Repairs | Test result | Time |
|---|---|---|---|---|---|---|
| 1/3 | package.json, src/site.mjs, tests/site.test.js | not counted: independent test failed | 0 | 1 | failed (1 test, 1 failed) | 480.5s |
| 2/3 | package.json, src/site.mjs, tests/site.test.js | not counted: empty slice — no new source or test line written (repair budget spent after 1 of 3 steps) | 0 | 3 | failed (1 test, 1 failed) | 345s |
| 3/3 | src/site.mjs, tests/site.test.js, README.md | not counted: empty slice — no new source or test line written (repair budget spent after 1 of 3 steps) | 0 | 3 | failed (1 test, 1 failed) | 111s |

Repair failures parsed: `tests/site.test.js:11` syntax on every repair step.
Files: package.json 5, src/site.mjs 157, tests/site.test.js 88.

**p3** — `/tmp/r32live/ws/p3`, exit 1, partial, 376 lines

| Slice | Files it will create/change | Outcome | Lines | Repairs | Test result | Time |
|---|---|---|---|---|---|---|
| 1/3 | package.json, src/resolver.mjs, tests/resolver.test.js | not counted: independent test failed | 0 | 1 | failed (4 tests, 3 failed) | 480.8s |
| 2/3 | package.json, src/resolver.mjs, tests/resolver.test.js | not counted: empty slice — no new source or test line written (3m58s budget ended before verification) | 0 | 3 | failed (4 tests, 3 failed) | 470s |
| 3/3 | src/resolver.mjs, tests/resolver.test.js, README.md | not counted: empty slice — no new source or test line written (3m58s budget ended before verification) | 0 | 3 | failed (4 tests, 3 failed) | 470s |

Repair failures parsed: `tests/resolver.test.js:26` assertion, expected `true,`,
actual `false,` on every repair step. Files: package.json 7,
src/resolver.mjs 295, tests/resolver.test.js 74.

**p4** — `/tmp/r32live/ws/p4`, exit 1, partial, 158 lines

| Slice | Files it will create/change | Outcome | Lines | Repairs | Test result | Time |
|---|---|---|---|---|---|---|
| 1/3 | package.json, src/ledger.mjs, tests/ledger.test.js | not counted: independent test failed | 0 | 3 | failed (0 tests) | 498.2s |
| 2/3 | package.json, src/ledger.mjs, tests/ledger.test.js | not counted: independent test failed | 0 | 1 | failed (0 tests) | 480.1s |
| 3/3 | src/ledger.mjs, tests/ledger.test.js, README.md | not counted: empty slice — no new source or test line written (5s budget ended before verification) | 0 | 3 | failed (0 tests) | 48s |

The prompt never got a test file written, so every repair parsed
`tests/ledger.test.js` runtime with 0 tests. Files: package.json 7,
src/ledger.mjs 151.

**p5** — `/tmp/r32live/ws/p5`, exit 1, partial, 192 lines

| Slice | Files it will create/change | Outcome | Lines | Repairs | Test result | Time |
|---|---|---|---|---|---|---|
| 1/3 | package.json, src/shortener.mjs, tests/shortener.test.js | not counted: independent test failed | 0 | 2 | failed (4 tests, 4 failed) | 500.8s |
| 2/3 | package.json, src/shortener.mjs, tests/shortener.test.js | not counted: independent test failed | 0 | 3 | failed (1 test, 1 failed) | 301.8s |
| 3/3 | src/shortener.mjs, tests/shortener.test.js | not counted: empty slice — no new source or test line written (3s budget ended before verification) | 0 | 3 | failed (1 test, 1 failed) | 22.8s |

Repair failures parsed: `tests/shortener.test.js:6` runtime (4 tests, 4
failed) on slice 1; `src/shortener.mjs:72` syntax (1 test, 1 failed) on slices
2 and 3. Files: package.json 5, src/shortener.mjs 86,
tests/shortener.test.js 101.

### Counted slices, repair counts and lines

| Prompt | Counted slices | Counted lines | Repairs | Attempted workspace lines |
|---|---|---|---|---|
| p1 | 0 | 0 | 6 | 321 |
| p2 | 0 | 0 | 7 | 250 |
| p3 | 0 | 0 | 7 | 376 |
| p4 | 0 | 0 | 7 | 158 |
| p5 | 0 | 0 | 8 | 192 |
| **Total** | **0** | **0** | **35** | **1,297** |

Repairs printed 35 lines. Parsed failure kinds: syntax (p2 test file; p5 source
file), assertion (p3 expected/actual), runtime (p1 test helper; p4 missing test
file; p5 assertion helper). None ended with a passing independent test on the
final attempt, so no slice counted.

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

Round 32 route tables (saved reports, normal verbosity):

- **p1**: 27 route rows. flm/auto 12 steps (24.8s mean), horde L3-8B 2,
  horde Qwen 1, horde G4 MeroMero 1, kilo/particle 2, kilo/flint 1. Failures:
  apiaifree 429, abliteratedai 403 capped, vireonix 502, BlockRun 429 (poolside
  and minimax), horde queue timeouts/worker demotion, flm/horde stalls, kilo
  stalls, build wall-clock stop.
- **p2**: 32 route rows. flm/auto 20 steps (14.3s mean), horde L3-8B 1,
  blockrun nemotron 1, blockrun poolside 2. Failures: apiaifree 429,
  abliteratedai 403 capped, vireonix 502, blockrun 429, invalid tool calls,
  build wall-clock stop, provider 503/stalls.
- **p3**: 35 route rows. flm/auto 13 steps (18.1s mean), horde/Qwen 6 (10.1s),
  kilo/flint 5, kilo/particle 1, horde G4 MeroMero 1 (82.7s). Failures:
  apiaifree 429, abliteratedai 403 capped, vireonix 502, horde queue timeout,
  stalls.
- **p4**: 40 route rows. flm/auto 24 steps (14.9s mean), horde gemma 8,
  horde/Qwen 2, horde G4 MeroMero 1. Failures: apiaifree 429, abliteratedai
  403 capped, blockrun 429, horde/G4 stalls, invalid tool calls, provider
  busy.
- **p5**: 34 route rows. horde L3-8B 14 steps (8.8s mean), flm/auto 10
  (16.3s), inferway/qwen 1, horde Qwen 1. Failures: apiaifree 429,
  abliteratedai 403 capped, blockrun 429, flm 429, vireonix 502, stalls,
  invalid tool calls.

Honest cap/gate statement: the zero-wait cap/gate movement from round 30 held
again (429/403/502 moved on with short waits, e.g. p1/p2 step 1 and the
abliteratedai 403s). The failures this round are concrete code failures plus
provider stalls: p1 repair parsed `assertStrict is not a function` at
`tests/shortener.test.js:8` and repeated it; p2 kept a syntax error at
`tests/site.test.js:11`; p3 kept an assertion mismatch at
`tests/resolver.test.js:26` (expected `true,`, actual `false,`); p4 wrote no
test file; p5 first hit a runtime failure at `tests/shortener.test.js:6`, then
a syntax error at `src/shortener.mjs:72`. Slow routes also consumed most slice
budgets before repairs could finish.

### Line total toward 20,000

- Prior running total: **7,944 lines** (round 31).
- Round 32 counted lines: **0**.
- Running total: **7,944 / 20,000** (**39.7%**; **12,056 short**).
- Attempted workspace lines this round: **1,297**.

## Regression tests and full suite

New `tests/round32-repair-green-2026-12-30.test.mjs` is registered in
`package.json`. It covers syntax, assertion (standard `actual`/`expected` and
custom `expected ... but got ...`) and runtime failure parsing, repair prompt
top instructions, the one-line repair output, added-line/file-change helpers,
empty-slice reasons and repair count/file lists in the `Slices:` summary.
`tests/round31-green-slices-2026-12-30.test.mjs` was updated for the Round 32
slice prompt title and the new `repairs` and `files` fields in the summary.

`node --check` passed on every edited `.js`/`.mjs` file (`lib/slices.mjs`,
`bin/termux-code.mjs`, both test files).

Full suite (fresh temp HOME `/tmp/r32full3`, loopback Venice endpoint):

```
HOME=/tmp/r32full3 env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/r32full3 \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
ℹ tests 5256
ℹ pass 5256
ℹ fail 0
```

An earlier full-suite run under live load hit one timing race in
`tests/round27-finish-green-2026-12-30.test.mjs` (1s budget test expected
`Step: N` before the budget line); the same test passed alone and the rerun
above was green. `benchmarks/pentest-report.md` was rewritten by the suite and
reverted with `git checkout -- benchmarks/pentest-report.md`.

## HOME hash

- Before and after: `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`
- Real HOME was not touched; all live runs and suite runs used temp HOMEs
  (`/tmp/r32live/home-p1..p5`, `/tmp/r32full3`, `/tmp/r32f2`).

## Remaining partial work

- **Target not met:** 0 counted slices and 0 counted lines vs 1,000 target.
  Running total stays 7,944/20,000 (12,056 short).
- **Repair loop is implemented and ran live:** 35 repair steps printed with
  parsed file, line, kind and result, including syntax-first instructions and
  expected/actual for assertions. No final independent test passed this batch.
- **Real causes:** models repeated the same broken test helper (p1), syntax
  error (p2), assertion mismatch (p3), did not write a test file (p4), and hit
  a runtime then syntax error (p5); slow provider routes and stalls also ate
  slice budgets before later repair steps could run.
- **All 5 prompts:** exit 1 partial because final tests failed and deliverables
  were missing; empty slices were reported with their real reasons and file
  lists.
- **No new service or key was added;** routes were the same keyless providers
  as round 30.
