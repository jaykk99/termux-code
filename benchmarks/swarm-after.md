# Provider swarm after-change measurement (2026-12-22)

Baseline: `benchmarks/swarm-baseline.md` (commit `ba32a4c`).
After code: same real keyless AI Horde task, same prompt, same `timeout 220`,
same isolated workspace, `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`, no keys.

## Real keyless before/after (same task)

Task: `Use the bash tool to run: printf 'hello swarm\n' > hello.txt; wc -l < hello.txt. Then reply with exactly DONE.`

| Measure | Before (`ba32a4c`) | After (swarm pool) | Change |
|---|---:|---:|---|
| Time to first action (bash) | ~19s | 14.3s (reported by ProviderTiming) | -4.7s (-25%) |
| Elapsed wall time | 220s timeout kill | 219.8s timeout kill | same (neither run passed) |
| Provider wait | ~218s | 218.1s | same |
| App time | ~2s | 1.7s | -0.3s |
| Model/route switches (`[switch]`) | 10 | 2 | -8 |
| Chain failures (`[chain]`) | 10 | 5 | -5 |
| Horde job lines | 20 (19 submit + 1 resubmit) | 22 (17 submit + 5 resubmit) | +2 (honest: worse) |
| ProviderTiming route calls / wasted | not recorded | 18 / 5 | new ledger |
| Accepted model calls / tool calls | 3 / 1 | 5 / 2 | model variance |
| Independent pass | 0 | 0 | neither run passed |
| Interruptions | 1 (timeout SIGTERM) | 1 (timeout SIGTERM; ProviderTiming counts SIGINT only = 0) | same |
| False success | 0 | 0 | none; report says Not done: missing verify |

After report lines (real run `/tmp/swarm-after2.log`, exit 124 timeout):

```
Time: 2m38s · Steps: 2 tool calls · Model calls: 5
Provider wait: 218.1s · app: 1.7s · elapsed: 219.8s · route calls: 18 (wasted: 5) · first action: 14.3s · interruptions: 0 · false success: 0
Not done: missing verify: project check
```

Honest reading: the same task failed on both sides because the small Horde
models did not finish the check, and the after run's Horde job count was
slightly worse under model variance. The real improvements shown are time to
first action, clean race-loser handling (10 -> 2 switches), chain failures
(10 -> 5), and a real provider-wait/app-time split in the report. Clean races
no longer log cancelled losers as failed routes.

## Busy-provider stall fix

- `lib/stall.mjs`: processing routes get bounded repeated extensions
  (`maxProcessingExtensions`, default 4) instead of one extension; each
  extension needs a recent processing report; the hard ceiling still bounds
  the step. The narration line is calm (`Still waiting on ...` / `No new
  output from ...`); it never says "Stuck on".
- `lib/agent.mjs` `pollHordeJob`: repeated bounded extensions while Horde
  keeps reporting `processing: true` and the deadline nears.
- Deterministic proof: `tests/provider-swarm.test.mjs` "a busy route reporting
  processing gets repeated extensions and finishes without a false stall"
  (one call, no route-stalled event) and `tests/stall.test.mjs` busy route
  bounded extension test.
- Real Horde run above stayed on a busy worker through repeated polls without a
  "Stuck on" line; the run was still killed by the external 220s timeout, not
  by the stall watchdog.

## What changed

- `lib/provider-swarm.mjs`: live per-route `SwarmHealth` (usable-now,
  success rate, first-token and full-answer EMA, processing flag, learned
  hedge window), `SharedPromptCache`, `fanOutTasks`, swarm repair context and
  `ProviderTiming` (provider wait separate from app time).
- `lib/failover.mjs`: live health orders the walk, records every outcome,
  skips health strikes for cleanly cancelled race losers, attaches the real
  error to the next repairing route within a bounded repair budget, and
  passes processing status to the stall watchdog.
- `lib/queue-race.mjs`: dynamic learned hedge window, starts a second route
  only after the lead's window with no first token, leaves a busy lead
  running, cancels losers cleanly after a win, and preflight/order uses live
  swarm health.
- `bin/termux-code.mjs`: one shared swarm health/timing pool for planner,
  main agent, subagents, internal calls and error repair; one shared prepared
  prompt per step; subagents no longer pinned to an agent model; report line
  shows provider wait apart from app time.
- `lib/stall.mjs`, `lib/agent.mjs`: route-aware busy waiting.
- `lib/task-report.mjs`: `Provider wait: ... · app: ...` report line.

## Real busy-route processing proof

Real keyless run `/tmp/swarm-busy2.log`, `TERMUX_CODE_STALL_MS=5000` (5s stall
watchdog), prompt asking a real Horde worker for integers 1..250 plus DONE:

- Lead `horde/koboldcpp/Qwen3-Coder-Next` queued with no worker; after the
  learned hedge window, `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` was
  submitted while the lead was still waiting.
- The RPBizkit worker picked up the job and generated for about 21s (well past
  the 5s stall window), then returned the complete answer. The run exited 0
  with no `Stuck on` line and no route switch for the busy worker.
- Report line: `Provider wait: 30.2s · app: 0.2s · elapsed: 30.4s · route calls:
  2 (wasted: 1) · first action: n/a · interruptions: 0 · false success: 0`.
- The queued lead timed out its 30s race slot and was reported once as a chain
  failure (the honest wasted call); the busy worker itself was not cancelled.

## Tests and checks

- `node --test tests/provider-swarm.test.mjs tests/stall.test.mjs tests/queue-race.test.mjs`:
  54 pass, 0 fail, exit 0.
- `node --test tests/provider-swarm.test.mjs tests/stall.test.mjs tests/queue-race.test.mjs tests/all-routes-consistency.test.mjs tests/research-verify-stall.test.mjs`:
  80 pass, 0 fail, exit 0.
- `node --test tests/failover.test.mjs tests/horde.test.mjs tests/build-state-79.test.mjs`:
  238 pass, 0 fail, exit 0.
- `node --test tests/subagents.test.mjs tests/agents.test.mjs tests/task-report.test.mjs tests/cli-turn.test.mjs tests/task-routing.test.mjs tests/first-attempt.test.mjs`:
  172 pass, 0 fail, exit 0.
- Full suite `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`:
  3273 tests, 541 suites, 3273 pass, 0 fail, 0 cancelled, 0 skipped, exit 0
  (657.2s, `/tmp/swarm-full3.log`). Two earlier full attempts had one failure
  each: a strict metrics snapshot fixed by making `swarmTiming` non-enumerable,
  and the known 50s PTY `/model` timeout flake in `tests/model-switch.test.mjs`,
  which passes when run alone (44.6s) and passed in the final full run.

## Not run / honest gaps

- The full 18-model 100k HookWatch live run (12-hour wall time in the existing
  report) was not repeated for this change. Existing pre-change results are in
  `benchmarks/hookwatch-model-report.md`: 18 models, 0 PASS, 8 PARTIAL, 10
  FAIL on the exact 100k prompt; compact fallback: 0 PASS, 11 PARTIAL, 7 FAIL.
  These are not claimed as after results.
- The real 79-module build and full scorecard live runs were not repeated; their
  deterministic regression suites (`tests/build-state-79.test.mjs`,
  scorecard tests) run in the full suite.
