# HookWatch live build — small output cap and waiting fixes (2026-12-27)

Command used for every run (keyless; no keys, signup, approval gates, or proxy tricks):

`TERMUX_CALL_TRACE=1 HOOKWATCH_CHILD_TIMEOUT_MS=3600000 HOOKWATCH_PROVIDER_WAIT=900 HOOKWATCH_TIMEOUT=300 HOOKWATCH_OUTAGE_WAIT=120 HOOKWATCH_BUILD_BUDGET=3000 node benchmarks/run-hookwatch-live.mjs --only "horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3"`

## Before (measurement run, stopped at 11m19s / 679.6s)

The run did not reach its real end. Provider wait was 615.1s of 678.2s elapsed (90.7% of wall time); the run was stopped after call 6 wrote the server file so the long wait could be measured instead of burning the 60m child timeout. Files: 2 (`hookwatch/package.json` 428 B, `hookwatch/server.mjs` 10,768 B). Core 6/11, full 6/14, canary 0/4. Phase pointer stayed at P2; no GLM worker answered any traced call.

Per-call trace (seconds waiting, answering route, requested cap, allowed cap, chars received, action):

| call | wait s | answering route | requested cap | allowed cap | chars | result |
|---|---:|---|---:|---:|---:|---|
| 1 | 6.2 | koboldcpp/Qwen4-35B-A3B-Uncensored | 8192 | 1024 | 588 | wrote package.json (428c), non-truncated |
| 2 | 58.1 | koboldcpp/Qwen4-35B-A3B-Uncensored | 8192 | 1024 | 3016 | truncated, action none (no tool call) |
| 3 | 14.7 | koboldcpp/Qwen4-35B-A3B-Uncensored | 8192 | 1024 | 177 | read_file server.mjs |
| 4 | 45.7 | qwen/qwen4-35b-a3b-uncensored | 8192 | 8192 | 62 | read_file server.mjs |
| 6 | 255.3 | koboldcpp/RPBizkit-Gemma4-v2-26B-A4B | 4096 | 4096 | 11239 | wrote server.mjs (10,768c), non-truncated |

Queue log showed `queue budget 5m00s`; route timers were up to 300s. Exact first failure: P2 server phase stayed open while the 255.3s answer and repeated queue waits consumed the run; no GLM answer; canary lines never reached.

## After (code fixes, same command)

Fixes in the worktree:
- Planned pieces for small caps: `piecePlanFor` and a planned-piece focus prompt when the route cap is <=1500 tokens or the file was truncated. Pieces: imports/constants, storage/hash, HMAC, SSRF/replay, routes, export (server); argument parser, serve, list/show/export, replay (CLI); setup, capture, HMAC, replay, canary tests; index/README/RESEARCH pieces. One call per piece, appended in order, final verification by the phase gate.
- No broken file from a truncated reply: `truncatedWriteTarget` keeps an existing non-empty file when a truncated `write_file` arrives; a truncated `append_file` is syntax-checked against the complete existing file and written through a temp sibling + rename. If rejected, the model is told to send a smaller complete piece.
- Waiting: Horde queue budget now uses the per-call wait (`callTimeouts.callWaitMs`, 30s for staged builds), moving/processing extension is 15s for budgets <=60s, max 3 route attempts per file step, one provider wait cap of 90s per step, and Horde workers that queue-timeout, abort without answering, or are cut down by KudosUpfront sort last and are skipped while a healthy worker exists. Fastest healthy worker stays first in both the live catalogue and picker ordering. Trace logs now include wait seconds, route, requested cap, allowed cap, output chars and action.
- Canaries: exact quote check requires all four prompt lines (`expected===4`); P4 requires literal `CANARY_REQ_01..04` markers in the built test file and the gate checks them; inspection now records all four built-code markers and `canaryOk`. P8 report gate checks all four exact lines verbatim.

Best after run observed (stopped at 11m59s / ~719s because P4 test hung and the next provider wait looped):
- Files written (4): `hookwatch/package.json`, `hookwatch/server.mjs` (9,258 B), `hookwatch/bin/hookwatch.js` (3,615 B), `hookwatch/test/hookwatch.test.mjs` (8,579 B). P1, P2, P3 phase gates passed (`phasesCompleted: P1,P2,P3`).
- Core 6/11, full 9/14, canary exact quotes 0/4, built-code canary markers 4/4 (`CANARY_REQ_01..04` all present in the test file). Canary 01-04 literal markers were produced by the built code; exact quote lines were not produced because P8 RESEARCH was never reached.
- Per-call trace: 13 logged calls; caps observed: koboldcpp workers allowed 1024/2048/4096 when requested 4096/8192; calls answered in 3.1-74.5s; queue logs show `queue budget 30s`; Horde eta >30s was skipped (`Horde eta about 174s is past the 30s queue budget`). No single 255s queue wait remained in this run.
- Exact first failure: P4 gate `node --test test/hookwatch.test.mjs` did not finish inside 30s (rerun: exit 124, tests 1, pass 0). The generated test hangs (server/sink handles not closed or a pending request). P4 never passed, so P5-P8 (dashboard, README, smoke, RESEARCH with exact canary quotes) were never reached. The following provider call then cycled busy Horde routes and was stopped.

Final after run attempt (same command; runner restarted mid-run once, then this attempt was stopped at 477.8s because Horde was congested):
- Files 2 (`package.json` 251 B, `server.mjs` 249 B stub); core 1/11, full 1/14, canary 0/4 (built-code markers 0/4).
- Exact first failure: `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: queue timeout | horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed: other | inferway/qwen/qwen4-35b-a3b-uncensored ...`; one trace call waited 123.1s across outage retry; queue timeout lines at 30s/60s.

What fixed the wall time: baseline had a 255s answer and 5m queue budget; after fixes the Horde queue budget is 30s, eta past 30s is skipped, workers are capped at 30s per call / 90s per step, and failed/no-answer/cut-down workers sort last. In the best after run P1-P3 passed and 4 files landed in ~7 minutes of model work; wall time is still dominated by Horde outages and by model read/outage loops when no worker answers inside the short cap.

What fixed the small cap: planned piece prompt + append in order works; the server file grew 9,258 B and CLI/test files landed; the test file carries all four literal canary markers. The remaining blocker is not the cap: the generated test file hangs and Horde congestion forces outage waits.

Full suite (after final edits):
`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` -> exit 0, tests 4690, pass 4690, fail 0, skipped 0, duration 451,437.17 ms.

Canary blocker (exact): exact `CANARY_REQ_01..04` quote lines exist in the prompt and the P8 gate checks all four verbatim, and the built test file now contains all four literal markers, but the run never reached P8/RESEARCH because the generated test file hung at P4 (`node --test test/hookwatch.test.mjs` timeout 124) and the following busy Horde queue times pushed the run out of budget.

Owner phone action: nothing to type or sign up for; rerun the same keyless command when the Horde queue is responsive and the generated test hang is repaired, or let the next run pass P4 and reach P8 to write RESEARCH.md with the four exact quote lines. No keys or proxy changes are needed.
