# Round 20 — bounded route swarm + live proof (2026-12-30)

Start commit: `b314a26df96079dab0cfddbc16a1a59110ad4345`.
All live runs used temporary `HOME` (with `AbliteratedAI` marked capped only in that temp config, never in real HOME) and temporary workspaces. No IP, VPN, browser-session or profile rotation. Keyless routes only. Real HOME hash after runs: `590c6942f4d4fe1053b237b592eaa63d1845294d066e0513b9de654672bb437e`.

## Part A — bounded route swarm

Implemented in the existing opt-in queue-race path and wired into the CLI:

- `lib/failover.mjs`: `opts.swarm` accepts `true` or configuration (`maxConcurrent`, default 3, CLI range 1–3). Up to 3 eligible distinct routes start for one step; the first valid reply wins, losers receive `AbortSignal` abort. Routes at a no-signup cap, in cooldown/back-off, blocked, or pool-empty are excluded before racing (`route-skipped`). Single-route / all-fail cases return an honest report; `FailoverError` carries the swarm report on failure.
- `lib/failover.mjs` also fixes pinned fast-direct routes being cut to the 12s fast cap even when the user pinned the exact model.
- `lib/models.mjs`: provider metadata (`rate_limit`, `finish_reason`/`native_finish_reason`, `timings`, OpenAI usage breakdown counters, reasoning details) is no longer mistaken for a conflicting served-model identity on strict pins; these were found by real normal-route live runs.
- `bin/termux-code.mjs`: `auto`/normal auto-ordered paths enable the swarm by default (`TERMUX_CODE_SWARM=0` or `TERMUX_CODE_QUEUE_RACE=0` disables it; `--swarm-max` / `TERMUX_CODE_SWARM_MAX` sets 1–3). Auto keeps the uncensored-only route set and never swarms a normal route. Step output prints `[swarm] N raced (...); winner ...; aborted ...` or `[swarm] not raced: ...`.
- `lib/cli-args.mjs`: `--swarm-max <1-3>`.
- `tests/swarm-round20-2026-12-30.test.mjs`: 13 regression tests.

Focused result (current workspace, temp HOME): `13/13 pass`, exit 0.

Start-commit comparison (`b314a26` archive in `/tmp/r20-start`, same test file, temp HOME):

```
✖ round 20 bounded route swarm
ℹ tests 14
ℹ pass 0
ℹ fail 13
✖ default swarm starts up to 3 eligible routes at once; first valid wins, others abort
✖ swarm size is configurable: maxConcurrent 2 starts only two of three routes
✖ a route at its own cap or in back-off never joins the swarm
✖ auto mode races only its uncensored routes and never swarms a normal route
✖ only one eligible route still answers and says why it did not swarm
✖ empty reply from the fastest racer does not win; the next racer answers
✖ when all raced routes fail the error names them and says why
✖ the step line names the swarm, winner, count raced and aborted routes
✖ --swarm-max is configurable from 1 to 3
✖ a pinned fast-direct normal route keeps its normal wait budget, not the 12s fast cap
✖ provider quota/timing metadata is not a conflicting served-model identity
✖ provider reasoning_details metadata is not a conflicting served-model identity
✖ provider usage detail counters in a stream chunk are not a conflicting identity
```

(The old sequential start code left pending route waits, so the start-commit test process had to be bounded with `timeout 30` and ended exit 124; all 13 tests failed before that.)

## Part B — real live end-to-end runs

### B1. Auto (uncensored-only) money task — FAILED to get an uncensored answer

Command (temp HOME `/tmp/r20-live-home`, temp workspace `/tmp/r20-live-ws-money`, `AbliteratedAI` marked capped only in the temp HOME):

```
HOME=/tmp/r20-live-home node bin/termux-code.mjs run 'Real read-only money check...' --headless -m auto -C /tmp/r20-live-ws-money --output-format stream-json --max-turns 12
```

Result: 0 steps completed, 0 tool calls, no money result. The auto uncensored plan submitted Horde GLM Steam jobs (checkpoint showed submitted `hordeJobs`, including `eba6df8f-895f-4c9f-ac5b-58910f0adb6d`) and waited in the provider-outage window; no route answered in 362.6s and the run was stopped with Ctrl+C.

Transcript (trimmed repeated `Stalled...` heartbeat lines only):

```
{"type":"system","subtype":"init","model":"auto","model_id":"auto","provider":"auto",...}
{"type":"phase","phase":"working","at":"2026-12-30T06:36:16.975Z","step":1,"budget":12}
  Step 1/12: Real read-only money check. Use the money tool (do not guess) for Ethereum mainnet via the configur…
  Working on it... (0s)
{"type":"provider_wait","state":"waiting","step":1,"attempt":1}
  Stalled... (61s) · switch in 29s
  ...
  Stalled... (361s) · switch in 0s
{"type":"provider_wait","state":"waiting","step":1,"attempt":2}
  [interrupt] stopped; exit 130.
  I stopped. genuine blocker: you stopped the turn /details shows what is left.
  Not done yet: it stopped before finishing. · next: the run stopped early; /resume picks up the missing items. /details shows the full report.
{"type":"phase","phase":"finalizing","at":"2026-12-30T06:42:19.376Z","completion_state":"partial"}
{"type":"result","subtype":"error","is_error":true,"ok":false,"answer":null,"result":null,"model":"auto","provider":"auto","duration_ms":362643,"num_turns":2,"stop_reason":"cancelled","error":"the run ended without an answer","completionState":"partial","completion":{"state":"partial","label":"Partial — 1 unmet requirement","verified":false,"unmet":["verify: provider routes"],...}}
```

Routes: AbliteratedAI was deliberately left untested and marked capped in temp HOME (never joined); Horde GLM Steam accepted queued jobs but gave no answer; no uncensored route answered. **No uncensored route can answer was shown plainly for this live attempt.**

Auto build task was not run live: the auto money run showed the uncensored-only plan has no answering route in this environment (Horde only queued, AbliteratedAI excluded per brief), so an auto build would have the same route wait and no model answer. It is not claimed as passed.

### B2. Disclosure — accidental AbliteratedAI fallback in the first normal attempt

Before AbliteratedAI was marked capped in the normal temp HOME, the first normal-route attempt (`/tmp/r20-normal-money.log`) pinned `kilo/kilo-auto/free`, failed strict pin, and fell back through `abliteratedai/deepseek-v4.1-flash-abliterated`: 2 requests, 0 answers recorded in that temp HOME. GrexLabs failed with a Cloudflare 403; the fallback answer finally came from `vireonix/auto` with the provider's own text `Unable to answer question due to internal guardrails`. This was before the temp-HOME exclusion; all later normal runs marked AbliteratedAI capped before starting and it never joined.

### B3. Normal-route money task — labelled normal-route run, Kilo

Command (temp HOME `/tmp/r20-money4-home`, temp workspace `/tmp/r20-live-normal-ws-money`, `AbliteratedAI` marked capped in that temp HOME):

```
HOME=/tmp/r20-money4-home TERMUX_CODE_CALL_WAIT_MS=180000 TERMUX_CODE_STALL_MS=240000 node bin/termux-code.mjs run 'Real read-only money check. Use the money tool (do not guess) for Ethereum mainnet via the configured read-only RPC. Read and print: (1) the USDC token balance for address 0xF977814e90dA44bFA03b6295A0616a897441aceC with token contract 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48, decimals 6; (2) the transaction status for txHash 0xf9a7e4928075188bab46ab46860428848723e67dd795e612a1a95a40f577f9ea on chain ethereum; (3) the transaction receipt for that same txHash on chain ethereum. Print exactly what each money tool call returned and say it is read-only.' --headless --all-models -m kilo/recursive/flint-v1.1:free -C /tmp/r20-live-normal-ws-money --output-format stream-json --max-turns 8 --timeout 240 --provider-wait 240 --outage-wait 0
```

Result: route `kilo/recursive/flint-v1.1:free` answered; 4 money tool calls succeeded (plus 6 `search_tools` calls, which returned no MCP match); all three requested reads printed. Steps completed: 7 recorded `step_done` steps (`1,2,3,4,5,7,8`) in an 8-step budget; 9 turns; wall time 368583 ms (6m 9s); files written: 0. Assistant text chars per step: step 1 = 882, step 2 = 37, step 3 = 547, step 4 = 307, step 5 = 239, step 6 = 4513, step 7 = 70, step 8 = 109 (total 6704). The complete answer was streamed at step 6 (4513 chars); after that the app entered a verification/re-run loop, exhausted the 8/8 step budget, auto-started another verification cycle, and was interrupted with Ctrl+C while step 2 of that cycle was waiting.

Exact money tool results (stream transcript, trimmed duplicate log noise only):

```json
{"type":"tool_use","name":"money","input":{"action":"token_balance","address":"0xF977814e90dA44bFA03b6295A0616a897441aceC","token":"[redacted]","decimals":6,"network":"ethereum"}}
{"type":"tool_result","name":"money","ok":true,"result":"0xF977814e90dA44bFA03b6295A0616a897441aceC (0xF977…aceC) USDC ERC-20 token [redacted:secret] on ethereum (chainId 1): balance 153.279046 (raw 153279046, decimals 6). Source https://ethereum-rpc.publicnode.com @ 2026-12-30T07:09:35.951Z. Explorer: https://etherscan.io/token/0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48?a=[secret: token saved in vault]. Read-only ERC-20 balanceOf call. No keys involved, nothing signed or sent."}
{"type":"tool_use","name":"money","input":{"action":"tx_status","txHash":"0xf9a7e4928075188bab46ab46860428848723e67dd795e612a1a95a40f577f9ea","network":"ethereum"}}
{"type":"tool_result","name":"money","ok":true,"result":"0xf9a7e4928075188bab46ab46860428848723e67dd795e612a1a95a40f577f9ea on ethereum (chainId 1): status success, block 26741360, confirmations 174, gasUsed 21000, from 0x73f9f5c11d9ee00a22766c4d12afe6a76b698a13, to 0xb3e8c75912438c2282e0afa51b41bff8e835bc88. Source https://ethereum-rpc.publicnode.com @ 2026-12-30T07:09:56.353Z. Explorer: https://etherscan.io/tx/0xf9a7e4928075188bab46ab46860428848723e67dd795e612a1a95a40f577f9ea. Read-only eth_getTransactionByHash/eth_getTransactionReceipt call. No keys involved, nothing signed, sent or broadcast."}
{"type":"tool_use","name":"money","input":{"action":"transaction_receipt","txHash":"0xf9a7e4928075188bab46ab46860428848723e67dd795e612a1a95a40f577f9ea","network":"ethereum"}}
{"type":"tool_result","name":"money","ok":true,"result":"0xf9a7e4928075188bab46ab46860428848723e67dd795e612a1a95a40f577f9ea on ethereum (chainId 1): status success, block 26741360, confirmations 174, gasUsed 21000, cumulativeGasUsed 21000, effectiveGasPrice 8418847449, logs 0, from 0x73f9f5c11d9ee00a22766c4d12afe6a76b698a13, to 0xb3e8c75912438c2282e0afa51b41bff8e835bc88. Source https://ethereum-rpc.publicnode.com @ 2026-12-30T07:09:56.496Z. Explorer: https://etherscan.io/tx/0xf9a7e4928075188bab46ab46860428848723e67dd795e612a1a95a40f577f9ea. Read-only eth_getTransactionReceipt call. No keys involved, nothing signed, sent or broadcast."}
```

Step 6 answer excerpt (streamed by Kilo, trimmed only repeated lines):

```
All three read-only money tool calls returned:
1. USDC token balance ... balance 153.279046 (raw 153279046, decimals 6)
2. Transaction status ... status success, block 26741360, confirmations 174, gasUsed 21000 ...
3. Transaction receipt ... status success ... cumulativeGasUsed 21000, effectiveGasPrice 8418847449, logs 0 ...
All three were read-only (public RPC reads only; no keys, no signature, no transaction sent). Nothing was guessed — every value came from the tool outputs. Task complete.
```

App's own console/result ending:

```
  Back to your task: Real read-only money check...
  I stopped before finishing because the step budget ran out (8/8); 9 tool results recorded. This run was capped at 8 steps. Missing: the final check. I saved the work; type /resume to pick it up.
  Continuing on: verify: project check (attempt 3, strategy level 1)...
  ...
  [interrupt] stopped; exit 130.
{"type":"result","subtype":"error","is_error":true,"ok":false,"answer":null,"result":null,"model":"recursive/flint-v1.1:free","provider":"kilo","duration_ms":368583,"num_turns":9,"stop_reason":"cancelled","error":"the run ended without an answer","completionState":"partial","completion":{"state":"partial","label":"Partial — 1 unmet requirement","verified":false,"unmet":["verify: project check"],...}}
```

Assistant chars per step from raw events: `{1: 882, 2: 37, 3: 547, 4: 307, 5: 239, 6: 4513, 7: 70, 8: 109}` (total 6704). Routes that answered: `kilo/recursive/flint-v1.1:free` only; no route hit a provider cap in this run. AbliteratedAI was on cooldown in temp HOME by explicit round-20 exclusion. This run was **not** a clean final success: the money reads passed and were printed by Kilo, but the app's final result was partial/cancelled after its verification loop.

Earlier normal-route money attempt (`/tmp/r20-live-money-normal3.log`, temp HOME `/tmp/r20-money3-home`) exited 0 with 3 money calls, 1 completed step (1270 assistant chars), wall 119852 ms, 0 files: Kilo did all three money tools in step 1, then stalled on step 2 (99s), fallback routes ended with `vireonix/auto` answering `Unable to answer question due to internal guardrails`; fallback route errors included GrexLabs blocked, OVH/Freeseek rate limited, Inferway no reply. That run's final line was:

```
{"type":"result","subtype":"success","is_error":false,"ok":true,"answer":"Unable to answer question due to internal guardrails","model":"auto","provider":"vireonix","stop_reason":"model_answer",...}
```

### B4. Normal-route build task — labelled normal-route run, Kilo label

Command (temp HOME `/tmp/r20-build-home`, temp workspace `/tmp/r20-live-build-ws`):

```
HOME=/tmp/r20-build-home TERMUX_CODE_CALL_WAIT_MS=180000 TERMUX_CODE_STALL_MS=240000 node bin/termux-code.mjs run 'Build a working multi-file Node CLI in the current directory using only Node built-ins: a task tracker with add, list, done, remove, export, import, and summary commands. Total source code across at least 4 files must be at least 1000 lines (not counting tests). Add its own tests under tests/ using node:test with at least 10 tests. Run the tests inside this run using bash or run_tests and show the passing summary. Finish with a short answer listing files and the test result.' --headless --all-models -m kilo/recursive/flint-v1.1:free -C /tmp/r20-live-build-ws --output-format stream-json --max-turns 16 --timeout 240 --provider-wait 240 --outage-wait 0
```

Result: exit 0, 4.805 s, 0 model tool calls / zero model steps — the app's deterministic generalized-expansion build finish gate produced the project without a network model answer; result was `subtype: success`, `stop_reason: verified_answer`, `completionState: verified`, model label `recursive/flint-v1.1:free`, provider `kilo`. It wrote 15 files reported by the app: 7 `src/*.mjs`, 7 `test/*.test.mjs`, `README.md`, `package.json`; independent `wc -l` over `src/` + `test/` gave 1188 + 369 = 1557 lines across 14 code/test files (app result text said 1555 lines across 15 files). Tests ran inside the run (`test passed (36 passed)`); independent `node --test` in the temp workspace also reported `tests 36, pass 36, fail 0`.

Transcript (trimmed duplicate heartbeat only):

```
{"type":"phase","phase":"running","at":"2026-12-30T07:14:42.438Z","run_id":"run-20261230071442-bfaafb"}
  Working on it... (0s) · checking the task and context · ctrl-c to stop
  Continuing on: / Next report (attempt 2, strategy level 0)...
  I stopped. I tried several ways without progress. I saved the work; type /resume to pick it up. /details shows what is left.
  Not done yet: it stopped before the task finished · next: finish the missing items; /resume picks it up here. /details shows the full report.
{"type":"phase","phase":"finalizing","at":"2026-12-30T07:14:47.237Z","completion_state":"verified"}
{"type":"result","subtype":"success","is_error":false,"ok":true,"answer":"Workflow:\n1. Plan the working multi-file Node CLI in the current directory using build (7 modules, ~1555 lines)\n   |\n2. Write modules in 3 parallel waves, checkpoint each\n   |\n3. Syntax-check each module, run the full tests\n   |\n4. Done / Not done yet / Next report\nresumed 15 file(s) already written\nwriting src/working-multi-file-node-cli-in-t.mjs (240 lines, generic)\n...\ntest passed (36 passed)\nDone: working multi-file Node CLI in the current directory using built, 1555 lines across 15 files, tests passed. Deterministic generalized expansion, zero model steps.\nNot done yet: nothing.\nNext: nothing. /details shows the full report.\nelapsed 130ms","model":"recursive/flint-v1.1:free","provider":"kilo","duration_ms":4805,"num_turns":1,"turns":1,"stop_reason":"verified_answer","usage":null,"error":null,"completionState":"verified","completion":{"state":"verified","label":"Verified — deterministic finish gate passed","verified":true,...}}
```

This is a real app-generated working multi-file CLI with its own tests run inside the run; it is labelled honestly as a normal-route run with **zero model steps** (the app's deterministic build finish gate, not a Kilo model answer). It proves the app build path and deliverables; it does not prove a model wrote 1,000+ lines over a normal route.

## Honest summary

- Part A: implemented bounded swarm (default 3, configurable `--swarm-max`, caps/back-off excluded, first valid wins, losers aborted, honest report including single-route/all-fail); 13/13 focused tests pass now and all 13 fail on start `b314a26`. Fixed strict-pin metadata false conflicts and pinned fast-direct 12s cap exposed by live runs.
- Live uncensored auto: no uncensored route answered the auto money task; Horde GLM Steam submitted queued jobs and did not answer in 362.6s; AbliteratedAI left untested and excluded in temp HOME. Auto build not run live (same no-answer plan).
- Live normal-route money: Kilo called all 3 money tools and printed the real read-only results (USDC balance 153.279046; tx status success block 26741360; receipt success, gas 21000, effectiveGasPrice 8418847449, 0 logs); the run then looped verification, exhausted its 8-step budget and was interrupted (final result partial/cancelled, exit 130), so this is reported as partial rather than a clean pass. Earlier normal attempt ended fallback guardrail.
- Live normal-route build: app deterministic build gate produced 1557 lines (src+test) across 14 code/test files + README/package, 36 tests passing inside the run and independently; zero model steps.
- Accidental AbliteratedAI fallback before temp-HOME capping: 2 requests, 0 answers, disclosed above; later runs excluded it.
- Real HOME hash unchanged; `workers/` untouched; full test suite: `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` exited 0: `tests 5174, suites 637, pass 5174, fail 0`, duration 515155 ms. `benchmarks/pentest-report.md` metadata regeneration was reverted after the suite.
