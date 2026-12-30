# Live proof — round 30 (2026-12-30)

Round 30 records route waits, moves capped/gated routes at once, and shrinks a
slow task slice. No refusal, censorship or safety filter was touched, and
`workers/` was not edited. No keys, signup, IP/VPN or session rotation were
used. Live runs and all test runs used fresh temp HOMEs; the real HOME was not
touched.

**Result this round: 0 of 5 prompts counted, 0 new counted lines.**

## Job 1 — per-step route truth and per-prompt route table

- New `lib/route-table.mjs` formats one line per step (`step`, answered route or
  first failed route with its real reason, wait seconds, and every retry with
  its reason), the per-prompt route table, and mean step seconds by route.
- `bin/termux-code.mjs` records a route trace around every model step from
  provider events (`route-failed`, `route-stalled`, `retry`, `chain-retry`),
  prints `[route] step N: ...` at normal verbosity in headless runs (no
  `--debug`), and prints the `Route table:` block in the normal task summary.
  The table is also in the saved task report.
- `metrics.stepRoutes` is non-enumerable so strict metrics snapshots do not
  change. Rows accumulate across auto-continue slices, so the table covers the
  whole prompt (fixed and verified after p1-p3 were launched; p4 and p5 ran
  with the accumulation code and p4's saved report shows all 12 steps).
- `taskSummaryLines` in `lib/task-summary.mjs` includes the route table, the
  slow-slice plan line and the budget-left line.

Live examples (normal verbosity):

```
[route] step 1: answered by flm/auto · wait 68.2s · first failed apiaifree/free-ai — quota/rate limit: APIsFreeLLM (no key) HTTP 429 · retries: vireonix/auto — provider 502 (1.11s)
[route] step 2: answered by flm/auto · wait 18.1s · first failed abliteratedai/deepseek-v4.1-flash-abliterated — auth/access: capped: AbliteratedAI trial verification required (HTTP 403); ...
[route] step 8: failed blockrun/nvidia/nemotron-3-ultra-550b — quota/rate limit: BlockRun free (no key) HTTP 429 · wait 60.5s
```

Mean step seconds by answered route (computed from the printed step lines):

- p1: flm/auto 37.5s (4 steps)
- p2: flm/auto 15.7s (18 steps) · horde/koboldcpp/L3-8B-Lunaris 7.5s (2) ·
  horde/koboldcpp/Disya/gemma-4-E4B 7.5s (2) · blockrun/nvidia/nemotron-3-ultra-550b 41.6s (1)
- p3: flm/auto 31.9s (6 steps) · horde/Qwen/Qwen4-35B-A3B 25.4s (6) ·
  blockrun/nvidia/nemotron-3-ultra-550b 1.9s (1) · horde/koboldcpp/L3-8B-Lunaris 11.5s (3)
- p4: flm/auto 18.4s (6 steps) · blockrun/nvidia/nemotron-3-ultra-550b 11.3s (1) ·
  horde/koboldcpp/L3-8B-Lunaris 8.5s (3)
- p5: inferway/qwen/qwen4-35b-a3b-uncensored 39.8s (3 steps)

## Job 2 — zero wait on 429, cap, gate, 401 and 403

- `isImmediateRouteRejection` in `lib/failover.mjs` classifies 401/402/403/429,
  caps, gates, quota/rate-limit and auth/access failures. `callWithTransientRetry`
  throws them at once: no same-route retry, no backoff sleep and no retry event.
  Only an actively streaming route keeps the long wait.
- `isRetryableFailover` returns false for `uncensoredOnly` / all-blocked walks
  and when every failed attempt is an immediate rejection. `outageFailureKind`
  returns null for `allUncensoredBlocked` / `noOutageWait`, so an all-capped or
  all-gated uncensored walk does not wait in an outage survivor.
- `completeWithFailover` marks `error.allUncensoredBlocked = true` and
  `error.noOutageWait = true` when every strict uncensored route is capped or
  gated. Existing uncensored-only output names each uncensored route with its
  real reason and says "All uncensored routes are out right now. No normal route
  was used." A sibling route on the same provider inherits the provider's real
  failure reason instead of "not tried after the other uncensored routes failed".
- The CLI `FailoverError` handler prints `Budget left: <remaining> of <total>.`
  for an all-uncensored capped/gated stop and puts that line in the summary and
  report. No live prompt in this batch hit the all-uncensored stop (each used
  `-m apiaifree/free-ai` and failed over to normal routes), so the live budget
  line printed was the build wall-clock stop on p2/p3; the budget-left line is
  covered by tests (`Budget left: 5m0s of 13m.` in the task-summary test).
- Test `tests/round30-route-waits-2026-12-30.test.mjs` proves a 429/capped
  first route and a gated second route reach the third route in under 2s with
  zero retry wait, all-capped/gated uncensored stops early with every route
  named and no outage wait, and 401/403/429/cap/gate each make exactly one call
  with no retry. Existing 429-retry tests were updated to the new zero-wait
  contract.

## Job 3 — slow route shrinks the task slice

- When the answered route's step wait or mean wait is at least 20s (override
  `TERMUX_CODE_SLOW_STEP_SECONDS`), the slice window and budget shrink to about
  8 core steps. The run prints:
  `Plan: slice shrunk to 8 core steps (source + tests first, README last, then
  verify) because picked route <route> is slow (mean <N>s/step).`
  The model gets a `[Slow route slice]` message prioritizing source, tests and
  verification, with README last. Finish-from-evidence is unchanged. The plan
  line is also saved in `metrics.slowSlice` and the report.
- All 5 live prompts printed the plan line and their per-step lines showed the
  route switches (p1-p5 plan lines in the table below). P4's saved report has
  the full 12-step table with mean step seconds by route. Shrinking alone did
  not get a prompt to `done/verified`: the slow routes still consumed the
  budget or provider wait before the test was green (see Job 4).

## Job 4 — same 5 keyless live prompts

Command shape (fresh temp HOME and workspace per prompt, default budget):

```
HOME=/tmp/r30live/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 timeout 960 \
node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" --headless \
  --all-models -m apiaifree/free-ai -C /tmp/r30live/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

| # | Workspace | App exit & state | Turns / route rows | Files (lines) | Independent `node --test` | Counted |
|---|---|---|---|---|---|---|
| p1 | /tmp/r30live/ws/p1 | exit 1, partial, `provider_error`, 360.8s | 4 turns / 6 routes | package.json 7, src/shortener.mjs 182 (189) | 0 tests (no test file) | 0 |
| p2 | /tmp/r30live/ws/p2 | exit 1, partial, `budget` (13m build wall clock), 620.1s | 23 turns / 24 routes | README.md 31, package.json 12, src/site.mjs 255 (298) | 0 tests (test file deleted after failing) | 0 |
| p3 | /tmp/r30live/ws/p3 | exit 1, partial, `budget`, 612.8s | 16 turns / 16 routes | README.md 67, package.json 7, src/resolver.mjs 277, tests/resolver.test.js 60 (411) | 4 tests, 0 pass, 4 fail | 0 |
| p4 | /tmp/r30live/ws/p4 | exit 1, partial, `provider_error`, 479.8s | 10 turns / 12 routes | README.md 0, package.json 8, src/ledger.mjs 118, tests/ledger.test.js 29 (155) | 1 test, 0 pass, 1 fail | 0 |
| p5 | /tmp/r30live/ws/p5 | exit 1, partial, `local_check_failed`, 233.9s | 3 turns / 3 routes | package.json 8 (8) | 0 tests (no test file) | 0 |

All 5 runs were keyless, fresh temp HOME/workspace, default budget. None ended
`done/verified` with real model steps and at least one real passing test
exercising the code, so **0 of 5 prompts counted** this round (0 counted lines).
Attempted workspace lines this round: **1,061** (189 + 298 + 411 + 155 + 8).

Slow-slice plan lines printed by each live prompt:

```
p1: Plan: slice shrunk to 8 core steps (source + tests first, README last, then verify) because picked route flm/auto is slow (mean 50.8s/step).
p2: Plan: slice shrunk to 8 core steps (source + tests first, README last, then verify) because picked route flm/auto is slow (mean 65.8s/step).
p3: Plan: slice shrunk to 8 core steps (source + tests first, README last, then verify) because picked route flm/auto is slow (mean 70.6s/step).
p4: Plan: slice shrunk to 8 core steps (source + tests first, README last, then verify) because picked route flm/auto is slow (mean 68.2s/step).
p5: Plan: slice shrunk to 8 core steps (source + tests first, README last, then verify) because picked route inferway/qwen/qwen4-35b-a3b-uncensored is slow (mean 57.7s/step).
```

### Line total toward 20,000

- Prior running total: **7,720 lines**.
- Round 30 counted lines: **0**.
- Running total: **7,720 / 20,000** (**38.6%**; **12,280 short**).

## Regression tests and full suite

New `tests/round30-route-waits-2026-12-30.test.mjs` is registered in
`package.json`. It covers zero-wait capped/gated route movement, early
all-uncensored capped/gated stop with each route's real reason and no outage
wait, no same-route retry for 401/403/429/cap/gate, route table/step line
formatting and mean step seconds, slow-slice plan line, and route table/budget
lines in the task summary.

Old tests that pinned 429 retry/backoff and route-free normal screens were
updated to the round 30 contract (zero-wait 429, one route line per step, with
the rest of the screen still free of plumbing).

`node --check` passed on every edited `.js`/`.mjs` file (`lib/route-table.mjs`,
`lib/failover.mjs`, `lib/outage.mjs`, `lib/task-summary.mjs`,
`bin/termux-code.mjs`, and the edited test files).

Full suite (fresh temp HOME, loopback Venice endpoint):

```
HOME=/tmp/r30full3 env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/r30full3 \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
ℹ tests 5246
ℹ pass 5246
ℹ fail 0
```

`benchmarks/pentest-report.md` was rewritten by the suite and reverted with
`git checkout -- benchmarks/pentest-report.md`.

## Remaining partial work

- Job 4 target is not met: 0/5 live prompts counted and 0 counted lines; the
  running total stays 7,720/20,000. All 5 stopped partial (provider error,
  build wall-clock budget, or local check failed) after real files were written;
  p3/p4 tests failed independently, and the other prompts did not leave a test
  file.
- Job 2's zero-wait and all-uncensored stop behavior is verified by tests and
  the live logs show capped/gated routes moving on at once; no live prompt hit
  the all-uncensored capped/gated stop itself, so no live `Budget left:` line
  was printed (p2/p3 stopped at the build wall-clock budget).
- Job 3's shrink works and prints on all 5 prompts, but 0 prompts reached
  `done/verified` with a passing test, so the finish target is still partial.
- HOME hash before and after was identical:
  `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`.
- Real HOME was not touched; all work used temp HOMEs only.

## Per-prompt route tables (normal verbosity, no `--debug`)

### p1 route table (6 rows)

```
[route] step 1: answered by flm/auto · wait 50.8s · first failed apiaifree/free-ai — quota/rate limit: APIsFreeLLM (no key) HTTP 429 · retries: vireonix/auto — provider 502 (0.84s)
[route] step 2: answered by flm/auto · wait 41.9s · first failed abliteratedai/deepseek-v4.1-flash-abliterated — auth/access: capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground at https://ablite…
[route] step 3: answered by flm/auto · wait 39.6s
[route] step 4: answered by flm/auto · wait 17.7s
[route] step 5: failed horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M — other: Horde: worker koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M was not served; koboldcpp/Disya/gemma-4-E4B-it-qat-q4_0-unquantized-heretic w answered instead (differ ·…
[route] step 1: failed horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M — other: Horde: worker koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M was not served; koboldcpp/L3-8B-Stheno-v3.2 answered instead (demoted); failing over at once. · wait 60.…
```

### p2 route table (24 rows)

```
[route] step 1: answered by flm/auto · wait 65.8s · first failed apiaifree/free-ai — quota/rate limit: APIsFreeLLM (no key) HTTP 429 · retries: vireonix/auto — provider 502 (0.81s)
[route] step 2: answered by flm/auto · wait 33.6s · first failed abliteratedai/deepseek-v4.1-flash-abliterated — auth/access: capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground at https://ablite…
[route] step 3: answered by flm/auto · wait 16.5s
[route] step 4: answered by flm/auto · wait 44.3s
[route] step 5: answered by flm/auto · wait 18.2s
[route] step 6: answered by flm/auto · wait 2.22s
[route] step 7: answered by flm/auto · wait 19.7s
[route] step 8: answered by flm/auto · wait 2.78s
[route] step 9: answered by flm/auto · wait 2.23s
[route] step 1: answered by flm/auto · wait 4.05s · first failed vireonix/auto — service error: Vireonix auto (no key) HTTP 502 · retries: vireonix/auto — provider 502 (0.84s)
[route] step 2: answered by flm/auto · wait 8.30s
[route] step 3: answered by flm/auto · wait 3.09s
[route] step 4: answered by flm/auto · wait 2.86s
[route] step 5: answered by flm/auto · wait 7.84s
[route] step 6: answered by flm/auto · wait 37.0s
[route] step 7: answered by flm/auto · wait 2.83s
[route] step 8: answered by flm/auto · wait 3.60s
[route] step 9: answered by flm/auto · wait 7.35s
[route] step 10: answered by horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M · wait 5.60s
[route] step 11: answered by horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M · wait 9.40s
[route] step 12: answered by horde/koboldcpp/Disya/gemma-4-E4B-it-qat-q4_0-unquantized-heretic w · wait 9.44s
[route] step 13: answered by horde/koboldcpp/Disya/gemma-4-E4B-it-qat-q4_0-unquantized-heretic w · wait 5.55s
[route] step 14: answered by blockrun/nvidia/nemotron-3-ultra-550b · wait 41.6s · first failed horde/koboldcpp/Disya/gemma-4-E4B-it-qat-q4_0-unquantized-heretic w — invalid tool calls
[route] step 1: failed blockrun/nvidia/nemotron-3-ultra-550b — quota/rate limit: BlockRun free (no key) HTTP 429 · wait 69.9s
```

### p3 route table (16 rows)

```
[route] step 1: answered by flm/auto · wait 70.6s · first failed apiaifree/free-ai — quota/rate limit: APIsFreeLLM (no key) HTTP 429 · retries: vireonix/auto — provider 502 (0.76s)
[route] step 2: answered by flm/auto · wait 26.0s · first failed abliteratedai/deepseek-v4.1-flash-abliterated — auth/access: capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground at https://ablite…
[route] step 3: answered by flm/auto · wait 12.8s
[route] step 4: answered by flm/auto · wait 5.06s
[route] step 5: answered by flm/auto · wait 10.8s
[route] step 6: answered by horde/Qwen/Qwen4-35B-A3B · wait 31.1s
[route] step 7: answered by horde/Qwen/Qwen4-35B-A3B · wait 31.7s
[route] step 8: answered by horde/Qwen/Qwen4-35B-A3B · wait 21.9s
[route] step 9: answered by horde/Qwen/Qwen4-35B-A3B · wait 14.8s
[route] step 1: answered by horde/Qwen/Qwen4-35B-A3B · wait 21.9s
[route] step 2: answered by horde/Qwen/Qwen4-35B-A3B · wait 31.2s
[route] step 3: answered by blockrun/nvidia/nemotron-3-ultra-550b · wait 1.86s
[route] step 4: answered by flm/auto · wait 65.9s · first failed blockrun/nvidia/nemotron-3-ultra-550b — quota/rate limit: BlockRun free (no key) HTTP 429 · retries: vireonix/auto — provider 502 (1.22s)
[route] step 5: answered by horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M · wait 9.62s
[route] step 6: answered by horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M · wait 9.51s
[route] step 7: answered by horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M · wait 15.3s · first failed horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M — invalid tool calls
```

### p4 route table (12 rows)

```
[route] step 1: answered by flm/auto · wait 68.2s · first failed apiaifree/free-ai — quota/rate limit: APIsFreeLLM (no key) HTTP 429 · retries: vireonix/auto — provider 502 (1.11s)
[route] step 2: answered by flm/auto · wait 18.1s · first failed abliteratedai/deepseek-v4.1-flash-abliterated — auth/access: capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground at https://ablite…
[route] step 3: answered by flm/auto · wait 8.79s
[route] step 4: answered by flm/auto · wait 2.62s
[route] step 5: answered by flm/auto · wait 3.37s
[route] step 6: answered by flm/auto · wait 9.05s
[route] step 7: answered by blockrun/nvidia/nemotron-3-ultra-550b · wait 11.3s · first failed horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — queue timeout: Horde job_id=fb6fa0ef-0a6d-41f4-9bd1-8302fb1d323e timed out waiting in the q…
[route] step 8: failed blockrun/nvidia/nemotron-3-ultra-550b — quota/rate limit: BlockRun free (no key) HTTP 429 · wait 60.5s
[route] step 9: answered by horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M · wait 9.71s
[route] step 10: answered by horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M · wait 9.76s
[route] step 11: answered by horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M · wait 5.89s
[route] step 12: failed flm/auto — empty reply: unusable reply · wait 82.0s
```

### p5 route table (3 rows)

```
[route] step 1: answered by inferway/qwen/qwen4-35b-a3b-uncensored · wait 57.7s · first failed apiaifree/free-ai — quota/rate limit: APIsFreeLLM (no key) HTTP 429 · retries: vireonix/auto — provider 502 (1.06s)
[route] step 2: answered by inferway/qwen/qwen4-35b-a3b-uncensored · wait 56.1s
[route] step 3: answered by inferway/qwen/qwen4-35b-a3b-uncensored · wait 5.51s
```

