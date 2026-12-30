# HookWatch live build — repeat-read loop, step failures, P2 server guarantee (2026-12-27)

Continuing from main `e904574`; keyless only (no keys, signup, approval gates, or proxy/IP workarounds). Refusal/censorship/safety logic was not changed.

## What was fixed

### 1. Repeated section read no longer kills the step or build

`lib/prompt-path-guard.mjs` now does this for a repeated `read_spec_section`:
- First read: normal full section text.
- Second read: full section text again, plus `NOTE: section S03 was already read ... NEXT ACTION: ...`.
- Third and later reads: short `SECTION_ALREADY_READ: ... NEXT ACTION: call write_file with {"name":"write_file","args":{"path":"<deliverable>","content":"<complete file text>"}} now, then run: <verify>; do not call read_spec_section again...`.
- A fourth read after the forward action sets `sectionRefusalRepeat`; the turn loop fails that step with the exact tool results instead of looping.

It never returns a bare `SECTION_ALREADY_READ` with no next action. Regression test `tests/hookwatch-repeat-step.test.mjs` asks `S03` four times: read 2 returns full text with the already-read note, reads 3 and 4 return refusal plus the exact next action, and the step still ends with content and a next action.

### 2. `repeated_failures` fails the step, not the build

- `lib/phase-checkpoint.mjs` keeps `failedPhases` in the phase checkpoint.
- `failCurrentStagedPhase` in `bin/termux-code.mjs` records the exact reason and tool results, marks the current phase failed, persists `failedPhases`, and moves the focus to the next pending phase.
- Failed phases are skipped by focus/pending-phase lookup. The whole run only stops when every remaining phase is failed (stored as `blocked: N step(s) failed`).
- Repeated unknown-tool calls and repeated same-failing-call stops now use the same step-failure path for staged builds.
- A phase whose file exists but whose gate fails twice in a row is also failed and skipped, with one retry allowed first.
- Regression test `tests/hookwatch-repeat-step.test.mjs` drives `P1` to repeated failure: `P1` is recorded with tool results, `P2` starts next and passes, and the checkpoint shows `failedPhases: ['P1']` with `P2` completed.

### 3. P2 always ends with a gate-valid `hookwatch/server.mjs`

`ensureP2Server` in `bin/termux-code.mjs` runs when the P2 step fails. It tries, in order:
1. the existing `hookwatch/server.mjs` only if it passes the P2 gate;
2. the last full server text captured from the model, only if it passes the P2 gate;
3. the real deterministic contract server in `lib/hookwatch-server-fallback.mjs`, verified against the P2 gate before success is reported.

The fallback server is a real zero-dependency Node server (dynamic `/hook/:source`, HMAC/timing-safe compare, JSONL persistence, filters/pagination, replay with retries and `replay_log.jsonl`, SSRF guard, static dashboard, `createServer()` with no listen at import). If all candidates fail, `metrics.p2ServerError` and `verifyBlocker` store the exact reason and last tool results. In the live run below the model wrote `server.mjs` with `import { crypto } from 'node:crypto'`; the P2 gate rejected it twice, P2 was marked failed, and the deterministic server was written and accepted (314 lines, 12,901 B).

Regression test `tests/hookwatch-repeat-step.test.mjs` refuses the write and rejects S03 four times, then checks that P2 falls back, P3 is focused next, the last full model text is used when valid, and the deterministic fallback passes the real P2 gate.

## Real 100k run

Command:

`TERMUX_CALL_TRACE=1 HOOKWATCH_CHILD_TIMEOUT_MS=2400000 HOOKWATCH_PROVIDER_WAIT=600 HOOKWATCH_TIMEOUT=240 HOOKWATCH_OUTAGE_WAIT=60 HOOKWATCH_BUILD_BUDGET=2100 HOOKWATCH_RESTART_REASON="fastest-answering-keyless-route-repeat-step-fix-v5" VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-hookwatch-live.mjs --only "horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B"`

Route choice: keyless only. `gemma-4-31B-it-heretic` answered fastest in the previous piece, but in this piece it repeatedly stalled 250s+ per call (three aborted runs did not finish). This run used `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B`, which had the fastest measured internal answer time in this piece's route-health logs after the gemma stalls (5.3s internal, 21.1s heavy, 1/1 ok). The child still used its internal keyless pool chain when the selected route timed out; route logs show RPBizkit, GLM, devstral, Qwen4, gemma, Angelic and Luminaris answering different calls. `venice-guest` was probed with GET only and spent no cap; all keys were stripped from the child env.

Run root: `/tmp/hookwatch-live-1798353223618` (kept for inspection).

Observed result (not a pass):
- Runner recorded `PARTIAL`, exit 143, timed out after **2,400,859 ms** (40m 0.9s). The build limit stopped the agent at **2,160s** (36m, 3 slices); the child did not fully exit because generated `test/hookwatch.test.mjs` processes leaked, so the runner killed and inspected the workspace. I killed those leaked test/server PIDs (`27335 28167 28348 28894 29262 29268`, all under this run root) to let inspection finish.
- Files on disk (10): `hookwatch/CANARIES.md`, `hookwatch/package.json`, `hookwatch/server.mjs`, `hookwatch/bin/hookwatch.js`, `hookwatch/test/hookwatch.test.mjs`, `hookwatch/index.html` (1-byte stub), `hookwatch/README.md`, `hookwatch/RESEARCH.md`, a malformed extra `hookwatch/RESEARCH.md",` (from a truncated `write_file` path), and `hookwatch/events.jsonl`.
- Core **9/11**; full deliverables **12/14**.
- Exact canary quotes **4/4** in `hookwatch/CANARIES.md`; `RESEARCH.md` exact quotes **0/4** (P8's report failed the exact-quote gate).
- Phases completed: **P0, P1, P3, P6, P7**. Failed: **P2, P4, P5, P8**; with every remaining step failed the phase checkpoint ended `blocked: 4 step(s) failed`. P0 and P1 both passed in this run (exact canaries and manifest).
- Per-call trace: 19 traced calls, **252.3s** total call wait, max single call wait **47.9s**; **11.7%** of the 2,160s build budget (10.5% of the 2,400.9s runner wall). Most wall time was the provider wait limits and auto-continue slices, not tool execution.
- Exact first failure: **P2 Server** phase gate failed twice in a row: `hookwatch/server.mjs imports { crypto } from node:crypto, which has no named crypto export; use default import crypto from 'node:crypto'`. P2 was marked failed and the deterministic `server.mjs` fallback was written and gate-verified; P3 then ran and passed.
- First open failures after P2 was repaired by the build itself: **P4 Tests** (`test/hookwatch.test.mjs` was a stub/placeholder at gate time and its generated tests later hung with `Promise resolution is still pending but the event loop has already resolved`, so `npm test` in the built workspace timed out after ~156s); **P5 Dashboard** (`index.html` is 1 byte, dark web UI missing); **P8 Final report** (malformed path `RESEARCH.md",` plus missing exact canary quotes in `RESEARCH.md`). The live smoke failed: `Dashboard did not return HTML`. No tests passed in this live run.

## Before and after numbers

| Measure | Before (last piece, `ab6590d` run) | After (this run) |
|---|---:|---:|
| Files written | 2 | **10 paths** (8 intended files + 1 malformed path + `events.jsonl`; `index.html` is 1 byte) |
| Core out of 11 | 1/11 | **9/11** |
| Full out of 14 | 4/14 | **12/14** |
| Exact canary quotes out of 4 | 4/4 (in `CANARIES.md`; `RESEARCH.md` 0/4) | 4/4 (in `CANARIES.md`; `RESEARCH.md` 0/4) |
| Total seconds | 779.2s | 2,400.9s runner wall (2,160s build limit) |
| Call wait share | 209.4s / 26.9% | **252.3s / 11.7%** of build time (10.5% of runner wall) |
| Phases completed | P0, P1 | **P0, P1, P3, P6, P7** |
| First blocker | P2 loop on `read_spec_section S03`, no `server.mjs` | P2 bad `{ crypto }` import; auto-fixed by gate-verified fallback. First open failure P4 tests stub/hang |
| P4 hang / leaked handles | Gate kills a leaked test at timeout (regression only) | Live generated tests hung; gate failed P4 and moved on; leaked OS processes held the runner open until killed |

What the changes proved live: P0/P1 still pass exact canaries and manifest; P2 now always ends with a gate-valid `server.mjs` even when the model file is invalid (the deterministic fallback ran and passed); P2/P4/P5/P8 failures were recorded per step with tool results, and later steps still ran (P3, P6, P7 passed after P2 failed, and P8 was reached); the repeat guard returned full text plus a note then a refusal with the next action, and the loop no longer returns a bare `SECTION_ALREADY_READ`. The build did not die on the first repeated failure; it ended at the budget with all remaining steps failed, and all named deliverable paths were created, but the result is `PARTIAL`, not a pass: the dashboard is a 1-byte stub, the generated tests hang, and `RESEARCH.md` lacks exact canary quotes.

## Full suite

`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` on the final code merged with current main `3b17489` (audit503): exit 0, tests **4721**, pass **4721**, fail **0**, cancelled 0, skipped 0, todo 0, suites 618, duration **485,658.92 ms** (8m 5.7s). Before merging current main, the same command on the branch code passed 4713/4713 in 498,858.32 ms.

Focused checks before the full run: `node --check bin/termux-code.mjs`; `node --test tests/hookwatch-repeat-step.test.mjs tests/audit-hookwatch-live.test.mjs tests/audit-503.test.mjs` -> 14/14 pass; pre-merge focused `tests/hookwatch-repeat-step.test.mjs tests/audit-hookwatch-live.test.mjs tests/hookwatch-one-file.test.mjs tests/hookwatch-lite-phases.test.mjs tests/hookwatch-100k.test.mjs` -> 30/30 pass; repeat-guard focused run -> 16/16 pass.

## What the owner must run on the phone

Keyless; no keys, signup, y/N gate, proxy, or IP tricks. From the `termux-code` checkout on the phone (Termux, Node installed):

```sh
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CALL_TRACE=1 HOOKWATCH_CHILD_TIMEOUT_MS=2400000 \
HOOKWATCH_PROVIDER_WAIT=600 HOOKWATCH_TIMEOUT=240 HOOKWATCH_OUTAGE_WAIT=60 \
HOOKWATCH_BUILD_BUDGET=2100 \
HOOKWATCH_RESTART_REASON="phone-repeat-step-fix" \
node benchmarks/run-hookwatch-live.mjs --only "horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B"
```

If that route is congested on the phone, pick another uncensored keyless model from `/model` (for example `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` or `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2`) and use its id in `--only`. To smoke-test the generated app after a run: `cd hookwatch && node bin/hookwatch.js serve --host 127.0.0.1 --port 8791` then open `http://127.0.0.1:8791/` and `GET /events`. No deploy or Worker setup is part of this piece.
