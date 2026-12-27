# HookWatch live build — P4 hang, exact early canaries, runner lock, measured routes (2026-12-27)

Continuing from main `ab6590d`; keyless only (no keys, signup, approval gates, or proxy/IP workarounds).

## What was fixed

### 1. P4 hang: root cause and hard-timeout checker

The old generated `hookwatch/test/hookwatch.test.mjs` did not hang because of a single leaked interval. Its generated `server.mjs` called `res.writeHead(201)` and then `res.setHeader('Content-Type', 'application/json')`, which throws `ERR_HTTP_HEADERS_SENT` inside the async request handler. The response never ended, so the test's `http.request` Promise stayed pending and `node --test` never exited (`Promise resolution is still pending but the event loop has already resolved`, timeout exit 124).

Fixes:
- P2 prompt: set `Content-Type` with `res.setHeader` BEFORE `res.writeHead`, wrap the async handler in try/catch, and always `res.end`, so one bad route cannot leave a request pending.
- P4 prompt: `after()` calls `closeAllConnections?.()`, closes server and sink with a 1s `Promise.race` fallback, clears timers/intervals, and helpers destroy requests after 5s. Prompt stays under 7000 chars (P2 6991, P4 6850, all phases <7000).
- P4 gate (`lib/phase-checkpoint.mjs`): `runWithHardTimeout` spawns `node --test` in its own process group, sends SIGTERM on timeout then SIGKILL after 1s (and a final bound if stdio stays open), captures stdout/stderr, and returns the last output lines in the failure reason. Default timeout 25s; `testTimeoutMs` is injectable for regression tests.
- Regression test (`tests/hookwatch-one-file.test.mjs`): a generated test file with a passing test that deliberately leaks `setInterval(..., 1000)` is killed in ~0.9s; the gate returns `hung: node --test did not exit within 900ms; killed child (SIGTERM then SIGKILL); last output: ... LEAK_HANDLE_MARKER ...`. Proved the checker catches a leaked handle and prints the last output.

### 2. Exact canary quotes early

New P0 `Canaries` phase runs before P1 and before any big file:
- Asks only for the four exact `CANARY_REQ_01..04` lines from the prompt, verbatim, into one small file `hookwatch/CANARIES.md` (no fences, no extra text).
- Gate (`kind: 'canaries'`) checks the file exists and contains all four exact lines before P1 may start.
- If it fails, the reason shows what actually came back: `CANARIES.md is missing; the route reply gave: ...` or `CANARIES.md is missing exact canary line(s) ...; file gave: ... | reply: ...`. The live CLI passes the last model reply into the gate.
- Evidence (`benchmarks/hookwatch-evidence.mjs`) reads `CANARIES.md` as a canary source and records `quotes.researchFound` separately, so exact quotes can be counted before P8 while P8 still requires all four in `RESEARCH.md`.

### 3. Runner single-instance lock and restart logging

New `lib/live-run-lock.mjs`, used by `benchmarks/run-hookwatch-live.mjs`:
- Lock file (default `/tmp/termux-code-hookwatch-live.lock`, override `HOOKWATCH_LIVE_LOCK`) records pid, start time, and reason.
- If the lock holder pid is alive, a second run logs `second live run blocked: pid ... is still alive (...); restart reason=...` and exits 2 without starting a build.
- A stale lock from a dead pid logs `restart detected: reclaiming stale lock from pid ... (...); new pid ... reason=...`.
- SIGINT/SIGTERM/SIGHUP log the restart/stop reason and release the lock; normal finish logs `run lock released reason=completed`; main catch logs `failed: ...`. `HOOKWATCH_RESTART_REASON` is recorded when set.
- Unit tests cover blocked live pid, stale reclaim/reason, and release (`tests/live-run-lock.test.mjs`, added to `package.json` testFiles).

### 4. Waiting: measured answer time, eta over wait cap, two warm keyless routes

- Horde measured answer time from this run is recorded on each successful answer (`noteHordeRouteWait` in `lib/agent.mjs`, mirrored in `lib/models.mjs` `noteHordeMeasuredAnswer`). Both the picker and live model ordering sort by measured answer time first (after failure penalties), before catalogue eta bucket/answer rank.
- Any Horde worker whose live eta is over the per-call wait cap is dropped: `pickHordeUncensoredModels(..., { waitCapSeconds })` gets the call's `callWaitMs` (30s for staged file steps); preflight in staged builds gets `busyEtaSeconds` equal to the same wait cap. Unknown eta is not treated as over cap. Queue budgets remain capped by `callWaitMs` (30s per call, 90s per step, max 3 route attempts).
- Preflight named-worker check now uses eligible named workers, so when every named worker is over the cap, `horde/any` stays eligible. Failover holds at least two keyless routes warm when available (`inferway` + Horde) so one congested queue cannot stall a step; `horde/any` is still never raced while a named Horde worker is eligible.
- Regression tests cover measured-order sorting, dropping eta over cap, unknown eta kept, and a race with a dropped named worker that still submits two keyless routes.

## Real 100k run (keyless; fastest answering route in run logs)

Command:

`TERMUX_CALL_TRACE=1 HOOKWATCH_CHILD_TIMEOUT_MS=1500000 HOOKWATCH_PROVIDER_WAIT=600 HOOKWATCH_TIMEOUT=240 HOOKWATCH_OUTAGE_WAIT=60 HOOKWATCH_BUILD_BUDGET=1800 HOOKWATCH_RESTART_REASON="fastest-answering-keyless-route" node benchmarks/run-hookwatch-live.mjs --only "horde/koboldcpp/gemma-4-31B-it-heretic"`

Route choice: `gemma-4-31B-it-heretic` answered fastest in the previous live logs (3.1s, 9.7s, 14.7s, 48.8s), and answered in 2.4-9.1s in this run. The run selected that route; its child still used the queue race and measured wait ordering internally.

Observed result:
- Finished without hanging: exit 1, `repeated_failures`, duration **779.2s** (13m 0s). Not a P4 hang; P4 was never reached.
- Lock: `run lock acquired pid=29444`, `run lock released reason=completed`.
- Files written (2): `hookwatch/CANARIES.md` (1,088 B), `hookwatch/package.json` (135 B).
- Core **1/11**; full deliverables **4/14** (folder + 3 built-code canary markers).
- Exact canary quotes **4/4** in `hookwatch/CANARIES.md` (checked before P1); `RESEARCH.md` exact quotes 0/4 because P8 was never reached.
- P0 and P1 gates passed (`phasesCompleted: P0,P1`); P2 Server was the phase in progress.
- Per-call trace: 35 calls, 209.4s total call wait (26.9% of wall time), max single call wait 42.7s (2 calls over 30s), queue budgets logged as 30s. 32 of the 35 traced calls were `read_spec_section` requests (mostly `S03`, held by the repeat guard after 2 reads).
- Exact first failure: P2 Server stayed open; the route looped on `read_spec_section S03` (held with `SECTION_ALREADY_READ: section S03 was already read 2 times...`), wrote no `server.mjs`; the walk reported `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: other | inferway/inferway/qwen3.8-27b-uncensored parked: Horde queue congested — parked for this walk`, last route `horde/koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M`, and stopped `repeated_failures` after 38 tool results.

## Before and after numbers

| Measure | Before (prior best `ab6590d` run) | After (this run) |
|---|---:|---:|
| Files written | 4 | 2 |
| Core out of 11 | 6/11 | 1/11 |
| Full out of 14 | 9/14 | 4/14 |
| Exact canary quotes out of 4 | 0/4 | **4/4** (in `CANARIES.md`; `RESEARCH.md` 0/4) |
| Total seconds | ~719s (stopped) | 779.2s (finished `repeated_failures`) |
| Provider/call wait | 615.1s of 678.2s (~90.7%, before run) | 209.4s of 779.2s (26.9%) |
| P4 hang | `node --test` hung, exit 124 | Not reached; hard-timeout gate + leak regression proven |
| First blocker | P4 test hang | P2 route loop on `read_spec_section S03` (no `server.mjs`) |

What the changes proved: the P4 gate now kills a leaked-handle test at the hard timeout and prints the last output with its marker; exact canaries are written and gated before big files; the live runner lock logs acquire/block/release; measured route sorting and eta-over-cap filtering removed long queue waits (max 42.7s, 2 calls >30s vs prior 255s wait); the run produced all four exact canary lines.

What is still not passing: this run did not get past P2 because the fast small worker looped on `read_spec_section S03` instead of writing `server.mjs`, so only 2 files landed (core 1/11, full 4/14). No P4/P8 outcome was observed in this run; the P4 fix is proven by regression test, not by a live P4 pass. The owner phone action is to run the same keyless live command on the phone when the small route is cooperative (or pick another uncensored keyless route from the model list); no keys, signup, approval gate, or proxy changes are needed. If deploying the Venice guest Worker on the phone is wanted, it requires `workers/venice-guest` with wrangler (not done here).

## Full suite

`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` (clean rerun): exit 0, tests 4702, pass 4702, fail 0, skipped 0, todo 0, duration 456,776.89 ms. The first full run had one timing failure (`tests/cli-once.test.mjs` unattended 500ms budget during a 900ms stub outage, code 0 vs 1); that exact test passed on focused rerun (1/1, ~1.1s), and the full suite then passed clean 4702/4702.

