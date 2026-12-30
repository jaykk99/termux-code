# Live proof — round 34 (2026-12-30)

Round 34 fixes the line-counting bug, adds a route pre-check before live
slice runs, and reruns p1, p3, p4 and p5 with the same fixers, 150-line
slices and fresh temp HOMEs. No refusal, censorship or safety filter was
touched. No keys, signup, IP/VPN or session rotation were used. The real
HOME hash was equal before and after.

**Result this round: 0 counted green slices, 0 counted lines.** The route
pre-check answered on at least one route for every prompt, so the runs
started slice 1. Each run then stopped in slice 1 on provider errors before
any test ran. Only p5 wrote a file: `package.json`, 8 lines, attempted and
not counted.

## Job 1 — honest final-file line counting

The old bug counted slice 6 as 120 new lines after slice 1 had already
counted the same lines, so p2 reported 266 counted lines for a 200-line
final workspace. Round 34 removes that slice-delta measure.

- `reconcileCountedLines` in `lib/slices.mjs` reads the final files on disk
  after the slice loop. It counts each run-created or run-changed file once,
  at its final line count. A rewrite replaces the earlier count; it never
  adds. Non-counted slices keep 0 lines. With no counted slice, counted
  lines are 0 even when files exist.
- The CLI stores `changedFiles` for each slice, reconciles at the end,
  updates the slice rows and prints per file: path, final line count,
  counted yes/no (and the owning counted slice). It then prints the exact
  total `Counted lines: N (workspace files: M)` and a separate
  `Attempted lines: A (separate; not added to counted lines)`. N is never
  larger than M. The same lines go to the run answer and to the saved
  `last-report.md`.
- New test `tests/round34-honest-lines-2026-12-30.test.mjs`: two counted
  slices write `src/app.mjs`; the second rewrites it; counted lines equal
  the file's final 4 lines (not 4 plus the first slice's 9), slice 1 gets 0,
  slice 2 gets 4, an untouched README is counted no, and N <= M.
- Round 33 report corrected in one line: p2 counted lines are **200**
  (5 final workspace files counted once), so round 33 running total is
  **7,944 + 200 = 8,144 / 20,000** (40.7%, 11,856 short). Attempted lines
  stay separate at 227.

### Corrected p2 per-file table (round 33, final files on disk)

| File | Final lines | Counted |
|---|---:|---|
| README.md | 22 | yes |
| build.mjs | 9 | yes |
| package.json | 7 | yes |
| src/site.mjs | 105 | yes |
| tests/site.test.js | 57 | yes |
| **Total** | **200** | **Counted lines: 200 (workspace files: 200)** |

Round 34 live per-file table (all four prompts, final files on disk):

| Prompt | File | Final lines | Counted |
|---|---|---:|---|
| p1 | (none) | 0 | no — Counted lines: 0 (workspace files: 0) |
| p3 | (none) | 0 | no — Counted lines: 0 (workspace files: 0) |
| p4 | (none) | 0 | no — Counted lines: 0 (workspace files: 0) |
| p5 | package.json | 8 | no — Counted lines: 0 (workspace files: 8) |
| **Total** | | **8 attempted** | **Counted lines: 0** |

## Job 2 — route pre-check before slice 1

`lib/route-precheck.mjs` runs once before slice 1. It probes every candidate
route in parallel (primary route plus `buildFailoverPlan`), one 1-token
non-streaming reply per route (`maxTokens: 1`, `baseTools: false`), per-route
timeout 7s, overall cap 30s. A route is OK only when the reply has text or a
tool call; blank replies count as silent. If every route fails, the CLI prints
`All routes unavailable:` with each route name and its real status code/error
and returns before slice 1, without burning the 1,800s wall. If a route
answers, it prints `Route pre-check: use <route>` and seats that route for the
run. The all-unavailable path and real-code formatting are covered by tests.

### Live pre-check results (47 routes probed per prompt, under the 30s cap)

| Prompt | Route chosen and probe time | Routes that answered (OK) |
|---|---|---|
| p1 | `inferway/qwen/qwen4-35b-a3b-uncensored` (658ms) | 7: inferway qwen4, kilo-auto/free, kilo flint, kilo particle, kilo nemotron, blockrun inkling, blockrun minimax |
| p3 | `inferway/qwen/qwen4-35b-a3b-uncensored` (3080ms) | 8: inferway qwen4, kilo-auto/free, kilo particle, kilo nemotron, blockrun laguna, blockrun step-5, blockrun inkling, blockrun minimax |
| p4 | `ovh/gpt-oss-120b` (1508ms) | 10: ovh gpt-oss-120b, inferway qwen4, four kilo, blockrun ultra/inkling/minimax, horde L3-8B-Lunaris |
| p5 | `inferway/qwen/qwen4-35b-a3b-uncensored` (1660ms) | 4: inferway qwen4, kilo-auto/free, kilo flint, kilo particle |

Real gate/cap/error codes printed by the pre-check (all four prompts unless
noted):

| Route group | Real status or error |
|---|---|
| `abliteratedai/deepseek-v4.1-flash-abliterated`, `abliteratedai/glm-5.3-flash-abliterated` | HTTP 403 `trial_verification_required` |
| `grexlabs/zhipu/glm-5.3:free` | HTTP 403 `GREX_BLOCKED` (Cloudflare challenge, use phone IP) |
| `grexlabs/deepseek/deepseek-v4:free`, `grexlabs/auto:free` | HTTP 403 `CLOUDFLARE_CHALLENGE` |
| `apiaifree/free-ai`, `apisfreellm/free-ai`, `flm/auto` | HTTP 429 |
| `vireonix/auto` | HTTP 502 |
| `ovh/DeepSeek-V4.1-Flash-1017`, `ovh/Qwen3.5-397B-A17B`, `ovh/Meta-Llama-3_3-70B-Instruct`, `ovh/Qwen3.5-9B` | HTTP 429 (p4: `ovh/gpt-oss-120b` answered OK; p1: that row also 429) |
| `freeseek/deepseek-flash` | PoW enrolment failed: challenge difficulty out of range (32), `FREESEEK_ENROLMENT_FAILED` |
| `inferway/inferway/qwen3.8-27b-uncensored` | HTTP 401 `authentication_error` |
| `blockrun/nvidia/nemotron-3-super-120b`, `blockrun/nvidia/nemotron-3-ultra-550b` | HTTP 429 upstream rate limit, retry-after 30; some rows changed to 429/OK across concurrent prompts |
| `blockrun/nvidia/nemotron-3.5-lightning`, `blockrun/poolside/laguna-xs-2.1`, `blockrun/thinkingmachines/inkling-2-small`, `blockrun/nvidia/minimax-m3.1-flash` | HTTP 429 BlockRun free (some answered OK on p3/p4) |
| `blockrun/stepfun/step-5-preview` | silent (no reply in 7000ms); answered OK once on p3 |
| 20 horde routes (`horde/koboldcpp/...`, `horde/GLM-Steam...`, `horde/any`, etc.) | mostly silent (no reply in 7000ms); p4 saw one OK and some queue-full at run time |

The pre-check did not print `All routes unavailable:` live because at least
one route answered each prompt. It did not mask the fact that a 1-token reply
does not prove a route can finish a long coding call.

## Job 3 — live rerun of p1, p3, p4, p5

Command shape (fresh temp HOME and workspace per prompt, default budgets):

```
HOME=/tmp/r34live/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 timeout 1900 \
node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" --headless \
  --all-models -m apiaifree/free-ai -C /tmp/r34live/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

All four printed the 47-route pre-check, seated the answering route, printed
the 6-slice start line (`Slices: 6 planned · per-slice budget 8m · overall
wall 30m · max 150 new lines/slice`), and started slice 1/6.

| Prompt | Exit | Slice outcome | Files on disk | Test | Fixers | Repairs | Counted |
|---|---:|---|---|---|---:|---:|---:|
| p1 | 1 | slice 1/6 not counted: provider errors before any test; slices 2–6 not started | none | not run | 0 | 0 | 0 |
| p3 | 1 | slice 1/6 not counted: provider errors before any test; slices 2–6 not started | none | not run | 0 | 0 | 0 |
| p4 | 1 | slice 1/6 not counted: provider errors before any test; slices 2–6 not started | none | not run | 0 | 0 | 0 |
| p5 | 1 | slice 1/6 not counted: provider errors before any test; slices 2–6 not started | `package.json` 8 lines | not run | 0 | 0 | 0 |

Run-time errors after the pre-check: `flm/auto` HTTP 429 with retry-after
294s; `inferway` routes reported cap reached on the real call after the
1-token probe; `kilo` returned 404/cap/timeout; `horde/GLM Steam` queue full;
`ovh/Meta-Llama-3_3-70B-Instruct` no reply. The final `No answer:` lines
named those real reasons. No slice reached a test, so the deterministic
fixers had nothing to fire on. No loop retry was done.

### Counted and attempted lines

| Prompt | Counted slices | Counted lines | Workspace files M | Attempted lines (separate) |
|---|---:|---:|---:|---:|
| p1 | 0 | 0 | 0 | 0 |
| p3 | 0 | 0 | 0 | 0 |
| p4 | 0 | 0 | 0 | 0 |
| p5 | 0 | 0 | 8 | 8 |
| **Total** | **0** | **0** | **8** | **8** |

### Line total toward 20,000

- Prior corrected total: **8,144 lines** (round 31: 7,944; round 33 corrected
  from 266 to 200; round 32 added 0).
- Round 34 counted lines: **0** (no green slice; only attempted lines 8).
- Running total based only on real final file lines: **8,144 / 20,000**
  (**40.7%**; **11,856 short**).
- Attempted workspace lines this round: **8**, kept separate and never added.

## Regression tests and full suite

New `tests/round34-honest-lines-2026-12-30.test.mjs` is registered in
`package.json`: 6 tests covering same-file rewrite counting, per-file output
and exact total line, no-counted-slice truth bar, all-routes-unavailable
pre-check with real 403/429/silent details, answering-route selection, and
status/error text formatting. `node --check` passed on every edited
`.js`/`.mjs` file (`lib/slices.mjs`, `lib/route-precheck.mjs`,
`bin/termux-code.mjs`, and the round 34 test).

Full suite (fresh temp HOME `/tmp/r34full`, loopback Venice endpoint):

```
HOME=/tmp/r34full env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/r34full \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
ℹ tests 5268
ℹ suites 643
ℹ pass 5268
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ duration_ms 532283.300544
```

`benchmarks/pentest-report.md` was checked after the suite and reverted if
the suite rewrote it.

## HOME hash

- Before and after: `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`
- Real HOME was not touched; all live runs and the suite used temp HOMEs
  (`/tmp/r34live/home-p1,p3,p4,p5`, `/tmp/r34full`).

## Done, partial and needs

- **Done and verified:** final-file counting replaces slice deltas; the
  rewrite test passes and proves counted total equals the final file line
  count; per-file lines, exact `Counted lines: N (workspace files: M)` and
  separate attempted lines are printed; route pre-check runs before slice 1
  with one 1-token probe per route, a 30s cap, real codes and the
  `All routes unavailable:` exit path; the round 33 report running total is
  corrected to 8,144; full suite is green; HOME hash is unchanged.
- **Partial and why:** round 34 counted 0 lines. The pre-check found answering
  routes (so it did not exit before slices), but the real coding calls then
  failed in slice 1 on 429/cap/queue-full/silent errors. A 1-token probe does
  not prove a route can serve a full slice. p5 wrote 8 attempted lines
  (`package.json`) with no green slice, so the truth bar keeps counted lines
  at 0. Fixers fired 0 times because no test ran.
- **Needs from jaykk99:** a keyless route that can carry a full coding call
  (or a time when the pool is not capped), or a key/phone route for the
  gated providers. A 1-token pre-check alone cannot detect a route that only
  fails on the long prompt.
