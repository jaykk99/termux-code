# Provider swarm baseline (measured 2026-12-22, before edits)

Commit measured: `ba32a4c` on `main`. Real keyless route (AI Horde, no keys,
`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9` so the guest cap is untouched).
No stub, scripted or fixture model.

## How one task uses providers today (file:line)

- One assistant step walks the chain in `runFailoverTurn`
  (`bin/termux-code.mjs:1182`) -> `completeWithFailover`
  (`lib/failover.mjs:1450`). The chain is built by `buildFailoverPlan`, then
  reordered by `orderRoutes` (`lib/task-routing.mjs:322`), seat stickiness,
  `freshSuccess` and `RouteHealth` health scores (`lib/failover.mjs:1630+`).
- Steps are mostly serial: `completeFor` (`bin/termux-code.mjs:10836`) calls
  `withProviderWaitLimit` -> `retryChainWalk` -> one `completeForUnderLimit`
  (`bin/termux-code.mjs:10519`) per step. Tool calls run one at a time in the
  turn loop. Independent checks/reads are not fanned out by providers.
- Two Horde routes are submitted at once by the opt-in queue race
  (`bin/termux-code.mjs:10578-10641`, `lib/queue-race.mjs:456`): fixed
  `maxConcurrent: 2`, one global race at a time (`RaceBudget`), losers abort
  locally and delete their Horde job. Every racer gets its own full prompt
  (`prepareMessages` in `completeOne`, `bin/termux-code.mjs:10686-10700`);
  there is no shared compact prompt across racers.
- Per-route wait: `routeTimeoutMsFor` (`lib/failover.mjs:1247`) and
  `stallMsForRoute` (`lib/failover.mjs:1300`) feed `startRouteBudget`
  (`lib/failover.mjs:1399`) -> `startStallBudget` (`lib/stall.mjs:113`).
  Horde polls run in `pollHordeJob` (`lib/agent.mjs:1090`) and report
  processing/queue status via `noteQueueStatus` (`lib/failover.mjs:2683`).
- Busy provider stall today: `startStallBudget` grants **one** generation
  extension on `processing: true` (`lib/stall.mjs:192`). After that timer
  fires and `stallNarrationLine` (`lib/stall.mjs:239`) says
  “Stuck on …”. This is the stall bug.
- Health today: `RouteHealth` (`lib/first-attempt.mjs:171`) scores first
  attempt success per route+task kind with latency/eta EMAs. It has no
  live “usable right now” bit per route, no time-to-first-token record, no
  processing flag and no per-route learned hedge window. `FailureTracker`
  keeps provider cooldowns/parks in memory.
- Planner, main agent, subagents and internal summarizer all call the same
  `completeFor` closure (`bin/termux-code.mjs:10836`), so they share
  `models` (`listModels`) and the session tracker. Subagents use
  `resolveAgentModel` (`runSubagent`, `bin/termux-code.mjs:10750+`), which
  can pin a named agent to one model. The money lane is deterministic fast
  lane; error repair is a normal model step with error text.
- Provider wait is shown in logs (`[waiting]` / verbose lines) but is not
  recorded as a separate ledger total in the report. Elapsed wall time mixes
  app time and provider wait.

## Real baseline run (before any edit)

Command (exit 124 = 220s timeout kill; run did not finish):

```
mkdir -p /tmp/swarm-before /tmp/swarm-home-before
cd /tmp/swarm-before
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 HOME=/tmp/swarm-home-before \
  timeout 220 node <repo>/bin/termux-code.mjs \
  -p "Use the bash tool to run: printf 'hello swarm\n' > hello.txt; wc -l < hello.txt. Then reply with exactly DONE." \
  --verbose --output-format json > /tmp/swarm-before.log 2>&1
```

Task: one simple bash write + `wc -l`, then reply `DONE`.

Measured numbers (from `/tmp/swarm-before.log`, 304 lines):

| Measure | Value |
|---|---:|
| Elapsed wall time | 220s (timeout kill, exit 124) |
| Time to first action (bash tool) | ~19s (first queue at 2s, tool before total 20s) |
| Provider wait | ~218s (nearly all wall time; app/tool time ~2s) |
| Horde jobs submitted | 20 (19 submitted + 1 resubmitted after prompt replay) |
| Distinct routes used | 7 |
| Route failures / model switches | 10 / 10 |
| Accepted model calls | 3 (1 useful tool call, 2 extra ls probes) |
| Wasted provider jobs | 17 of 20 (10 failed attempts, 9 picked jobs, only 3 replies used; 1 resubmit duplicated) |
| Interruptions | 1 (`timeout 220` SIGTERM; turn cancelled) |
| Independent pass | 0 (no DONE answer, project check missing; `hello.txt` written) |
| False success | 0 (report says Not done: missing verify) |

Observed line examples:

```
[work] Queued on Horde for horde/koboldcpp/gemma-4-31B-it-heretic; queue budget 3m00s
[chain] horde: unclassified error · 6.2s — trying the next route
[switch] Previous model failed; switching to the next model and continuing from the saved checkpoint.
Time: 22s · Steps: 1 tool call · Model calls: 3
Routes: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic.i1-IQ4_X ×2
Not done: missing verify: project check
```

Failed route counts: demigod-goliath-120b ×2, L3-8B-Lunaris ×3,
gemma-4-31B-heretic ×1, G4-MeroMero ×1, Qwen4-OBLITERATED ×1,
RPBizkit-Gemma4 ×2. The same worker was retried as a race partner and
resubmitted after a replay, and the run spent ~3.5 minutes for one
trivial file write.
