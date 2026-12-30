# Live proof — round 31 (2026-12-30)

Round 31 splits each live prompt into 3 plan-time slices, budgets each slice
separately (480s per slice, 1,800s overall wall, both settable and printed at
start), saves state when a slice hits its budget, and counts each slice that
ends `done/verified` with a real passing test and code written in that slice.
No refusal, censorship or safety filter was touched, and `workers/` was not
edited. No keys, signup, IP/VPN or session rotation were used. Live runs and
the full suite used fresh temp HOMEs; the real HOME hash was equal before and
after.

**Result this round: 1 counted green slice (p3 slice 1), 224 counted lines.**
Target was 1,000 counted lines from green slices. **0 of 5 prompts fully
verified**; all 5 exited 1 partial after their slices ended.

## Job 1 — plan-time slices (3 slices)

- New `lib/slices.mjs` builds a 3-slice plan from the prompt: named source/test
  files and exports are grouped into slice 1 (core API/first test), slice 2
  (extend API/tests), slice 3 (CLI, full tests, docs). It strips the original
  `Only create these... files:` / `Create exactly... files:` wording from each
  slice prompt (`Final task uses these files:`) so the finish gate only requires
  the current slice files, and adds README only to the last slice when asked.
- Each slice ends with code written and an independent `node --test <testFile>`
  re-run by the CLI. A slice counts only when the turn ends `done/verified`,
  the independent test exits 0 with at least one passing test and no failures,
  source/test code was written/changed in that slice, and new deliverable lines
  exist. Counted lines are net new deliverable lines since the last counted
  slice, so failed-slice work is not counted until a later slice is green.
- The `Slices:` summary prints after the run with slice, outcome, lines and test
  result, and is appended to `.termux-code/last-report.md` and the normal task
  summary.
- If any slice is not counted, the overall result is `incomplete` / verification
  failed (non-zero exit), while counted slices remain recorded in the summary.

## Job 2 — per-slice budget and wall clock

- CLI flags `--slice-budget <s>` and `--overall-wall <s>` (5–3600s / 5–14400s)
  and env `TERMUX_CODE_SLICE_BUDGET_MS` / `TERMUX_CODE_OVERALL_WALL_MS`; defaults
  are 480s per slice and 1,800s overall. Start prints:
  `Slices: 3 planned · per-slice budget 8m · overall wall 30m` and the three
  `Plan slice N/3: ...` lines. Every live prompt printed this line before work.
- A slice that hits its budget saves state, prints where it stopped
  (`Slice N/3 not counted: ... state saved; continuing to next slice`), and the
  run continues only while overall wall remains. The build budget timer is
  paused after the slice loop.

## Job 3 — same 5 keyless live prompts

Command shape (fresh temp HOME and workspace per prompt, default budgets):

```
HOME=/tmp/r31live/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 timeout 1900 \
node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" --headless \
  --all-models -m apiaifree/free-ai -C /tmp/r31live/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

All 5 printed `Slices: 3 planned · per-slice budget 8m · overall wall 30m`.
The runs were launched together, so provider routes were shared across the
five processes.

### Slice tables

**p1** — workspace `/tmp/r31live/ws/p1`, exit 1, partial, 305 lines

| Slice | Outcome | Lines | Test result | Time | Reason |
|---|---|---|---|---|---|
| 1/3 | not counted | 0 | failed (13 tests, 13 failed) | 211.6s | `step_budget` |
| 2/3 | not counted | 0 | failed (13 tests, 13 failed) | 80.8s | `provider_error` |
| 3/3 | not counted | 0 | failed (13 tests, 13 failed) | 22.7s | `provider_error` |

Independent `node --test tests/shortener.test.js`: 13 tests, 0 pass, 13 fail.
Files: package.json 7, src/shortener.mjs 168, tests/shortener.test.js 130.

**p2** — workspace `/tmp/r31live/ws/p2`, exit 1, partial, 318 lines

| Slice | Outcome | Lines | Test result | Time | Reason |
|---|---|---|---|---|---|
| 1/3 | not counted | 0 | failed (1 test, 1 failed) | 285.6s | `provider_error` |
| 2/3 | not counted | 0 | failed (1 test, 1 failed) | 138.5s | request failed / provider error |
| 3/3 | not counted | 0 | failed (1 test, 1 failed) | 440.3s | `budget` (8m slice ended before verification) |

Independent `node --test tests/site.test.js`: 1 test, 0 pass, 1 fail
(`SyntaxError: Invalid or unexpected token`).
Files: package.json 5, src/site.mjs 203, tests/site.test.js 110.

**p3** — workspace `/tmp/r31live/ws/p3`, exit 1, partial, 279 lines

| Slice | Outcome | Lines | Test result | Time | Reason |
|---|---|---|---|---|---|
| 1/3 | **counted (done/verified)** | **224** | **passed (1 test)** | 50.5s | — |
| 2/3 | not counted | 0 | passed (1 test) | 52.2s | no source or test code written in this slice |
| 3/3 | not counted | 0 | passed (1 test) | 21.2s | `verified_answer`, no code written |

Independent `node --test tests/resolver.test.js`: 1 test, 1 pass, 0 fail.
Files: package.json 7, src/resolver.mjs 216, tests/resolver.test.js 56.
The prompt overall is partial because README.md is missing.

**p4** — workspace `/tmp/r31live/ws/p4`, exit 1, partial, 123 lines

| Slice | Outcome | Lines | Test result | Time | Reason |
|---|---|---|---|---|---|
| 1/3 | not counted | 0 | failed (1 test, 1 failed) | 191.1s | request failed / provider error |
| 2/3 | not counted | 0 | failed (1 test, 1 failed) | 84.7s | request failed / provider error |
| 3/3 | not counted | 0 | failed (1 test, 1 failed) | 71.9s | request failed / provider error |

Independent `node --test tests/ledger.test.js`: 1 test, 0 pass, 1 fail
(`SyntaxError: Unexpected reserved word`).
Files: package.json 7, src/ledger.mjs 51, tests/ledger.test.js 65.

**p5** — workspace `/tmp/r31live/ws/p5`, exit 1, partial, 172 lines

| Slice | Outcome | Lines | Test result | Time | Reason |
|---|---|---|---|---|---|
| 1/3 | not counted | 0 | failed (1 test, 1 failed) | 261.0s | `step_budget` |
| 2/3 | not counted | 0 | failed (1 test, 1 failed) | 117.5s | request failed / provider error |
| 3/3 | not counted | 0 | failed (1 test, 1 failed) | 290.3s | repair budget spent after 2 of 3 steps |

Independent `node --test tests/shortener.test.js`: 1 test, 0 pass, 1 fail
(`expected "invalid url ok false" but got true`).
Files: package.json 7, src/shortener.mjs 114, tests/shortener.test.js 51.

### Counted slices and lines

| Prompt | Counted slices | Counted lines | Attempted workspace lines |
|---|---|---|---|
| p1 | 0 | 0 | 305 |
| p2 | 0 | 0 | 318 |
| p3 | 1 (slice 1/3) | 224 | 279 |
| p4 | 0 | 0 | 123 |
| p5 | 0 | 0 | 172 |
| **Total** | **1** | **224** | **1,197** |

Target: 1,000 counted lines from green slices. Result: **224 counted lines
(22.4% of target)**, 1 counted slice, 14 slices not counted.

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

Round 31 route tables (saved reports, normal verbosity):

- **p1**: 11 route rows. flm/auto 9 steps (15.5s mean). Step 1 first failed
  apiaifree/free-ai HTTP 429, retry vireonix/auto 502 (1.07s); step 2
  abliteratedai 403 capped; steps 10–11 failed: blockrun HTTP 429 and GrexLabs
  HTTP 403 Cloudflare challenge.
- **p2**: 15 route rows. flm/auto 6 steps (30.2s mean), kilo/recursive/flint
  1 step, kilo/nvidia/nemotron-3.5-lightning 5 steps (33.5s mean), horde G4
  MeroMero 2 steps. Failures: apiaifree 429, abliteratedai 403 capped,
  blockrun 429, kilo unknown served model, kilo stalls/rate limits, horde worker
  demotion, flm stall.
- **p3**: 5 route rows. flm/auto 5 steps (14.2s mean); step 1 apiaifree 429 then
  vireonix 502; step 2 abliteratedai 403 capped. Slice 2/3 wrote no code, so
  only 5 route rows total.
- **p4**: 7 route rows. flm/auto 4 steps (9.71s mean); step 1 apiaifree 429 then
  vireonix 502; step 2 abliteratedai 403 capped; steps 5–7 failed: horde stall
  60s, blockrun 429 x2.
- **p5**: 22 route rows. inferway/qwen 2 steps (5.21s mean), flm/auto 3 steps
  (26.8s mean), kilo/nvidia 1 step, horde Gemma 6 steps, horde Qwen 4 steps,
  kilo/particle 3 steps, horde L3-8B-Lunaris 2 steps. Failures: apiaifree 429,
  vireonix 502, inferway empty reply/stall, horde invalid tool calls, flm no
  tool call, kilo rate limits.

Honest cap/gate statement: the zero-wait cap/gate movement from round 30 held
in this batch (429/403/502 moved on quickly, e.g. p3 step 1 and p4 step 1),
but provider waits, stalls, empty replies, syntax-error test files and missing
deliverables still consumed most slice budgets. Only p3 slice 1 reached
`done/verified` with a real passing test; all other slices stopped on
`provider_error`, `step_budget`, `budget`, repair budget or "no code written".

### Line total toward 20,000

- Prior running total: **7,720 lines**.
- Round 31 counted lines: **224** (1 green slice: p3 slice 1).
- Running total: **7,944 / 20,000** (**39.7%**; **12,056 short**).
- Attempted workspace lines this round: **1,197**.

## Regression tests and full suite

New `tests/round31-green-slices-2026-12-30.test.mjs` (registered in
`package.json`) covers slice planning from prompt files/exports, prompt file
list sanitizing, budget resolution and CLI flags `--slice-budget` /
`--overall-wall`, added-line counting between snapshots, `node:test` output
parsing, `Slices:` summary formatting and its task-summary lines.

`node --check` passed on every edited `.js`/`.mjs` file (`lib/slices.mjs`,
`lib/cli-args.mjs`, `lib/task-summary.mjs`, `bin/termux-code.mjs`, and the test
file).

One round-30 test assertion in `tests/cli-turn.test.mjs` pinned `wait 0.00s`
for step 1; on a real run the route line printed `wait 0.01s`. The assertion
now accepts `wait 0.0Xs` while still requiring the per-step route line format;
the route-line truth itself is unchanged.

Full suite (fresh temp HOME `/tmp/r31full3`, loopback Venice endpoint):

```
HOME=/tmp/r31full3 env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/r31full3 \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
ℹ tests 5251
ℹ pass 5251
ℹ fail 0
```

`benchmarks/pentest-report.md` was rewritten by the suite and reverted with
`git checkout -- benchmarks/pentest-report.md`.

## HOME hash

- Before and after: `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`
- Real HOME was not touched; all live runs and suite runs used temp HOMEs
  (`/tmp/r31live/home-p1..p5`, `/tmp/r31full3`, `/tmp/r31f3`).

## Remaining partial work

- **Target not met:** 224 counted lines from 1 green slice vs 1,000 target.
  Running total is 7,944/20,000 (12,056 short).
- **Slices 2–3 of p3:** test passed but the model wrote no source/test code in
  those slices, so they are not counted. Slices must write code to count.
- **p1, p2, p4, p5:** no slice green. Real causes: provider errors/request
  failures, step/slice budget exhaustion and independent test failures
  (13/13 failed on p1; syntax errors on p2 and p4; URL validation assertion on
  p5).
- **All 5 prompts:** overall exit 1 partial because final deliverables were
  missing (README/build/index files) or verification did not complete; counted
  slice p3 slice 1 remains recorded in its report and `Slices:` summary.
- **No new service or key was added;** routes were the same keyless providers
  as round 30.
