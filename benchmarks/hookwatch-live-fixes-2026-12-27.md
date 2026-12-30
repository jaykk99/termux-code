# HookWatch live build — P2/P5/P4/P8 fixes, child cleanup and per-step time (2026-12-27)

Continuing from main `b24bac4`. Keyless only: no keys, no signup, no y/N gates, no proxy or IP tricks. Refusal/censorship/safety logic was not changed; the child ran with keys stripped and `venice-guest` was probed with GET only.

## What was fixed

### 1. P2: named imports must be real `node:` builtin exports

- New `lib/import-check.mjs` loads the real module namespace with dynamic import and reads its export names. It finds every named import from a `node:` specifier, rejects names that are not real exports, and names the missing export plus the real export list (with the default-import hint for `crypto`).
- `lib/tools.mjs` runs this check before a write lands, so a broken file never reaches the P2 phase gate. `lib/phase-checkpoint.mjs` uses the same real export check as a second gate.
- `lib/prompt-input.mjs` states the rule in the focused P2 prompt. A blocked write is stored as `lastWriteRejection` and injected once into the rebuilt work order, so the retry sees the exact error.
- Regression test: `tests/hookwatch-live-fixes.test.mjs` proves the export list comes from the real module (`createHash` is real, `crypto` is not), that `import { crypto } from 'node:crypto'` fails before writing, that the file stays absent, and that the retry prompt contains the exact gate error.
- Live proof in this run: the write gate blocked `server.mjs` for `{ crypto }`, `{ dns }` and `{ URL }` imported from `node:crypto`, named real exports, and kept the file absent. The model retried with valid imports; P2 passed with a 7,512-byte `server.mjs` and no fallback was needed.

### 2. P5: one-byte and tiny required files are rejected as stubs

- `lib/write-gate.mjs` adds `requiredFileStubReason`: a required file needs at least one non-trivial line, at least 20 bytes, and type-specific real content (HTML tag + 80 characters, Markdown 80 characters, JS code 60 characters, real JSON content). A partial chunk only needs one non-trivial line.
- `checkWriteGate` accepts `required` and `requirement`, and its rejection reason names the exact requirement for that step. `lib/tools.mjs` passes the staged step requirement for the file being written; `lib/prompt-input.mjs` keeps the real dashboard requirement in the P5 prompt.
- Regression test: a 1-byte `index.html` write is rejected as a stub, the file is not created, and the retry prompt contains the real dashboard requirement and exact rejection.
- Live proof in this run: P5 passed with a real 2,508-byte `index.html` (baseline previous run: 1 byte). P2/P3/P5 files were written as real content.

### 3. P4: hang output and exact failure text go back into the prompt; the test must exit on its own

- The P4 gate runs the test file under the hard timeout (`runWithHardTimeout`), which kills the process group on timeout and captures `pendingOutput`. On a hang, the reason starts `${testRel} hung: node --test did not exit within ${timeoutMs}ms; killed child (SIGTERM then SIGKILL) process group; last output: ...` and tells the step to close every server/socket in `after()`, clear timers/intervals, and make the test exit on its own.
- The gate now runs `node --test` even when no passing test command was recorded yet, so a hang or a failing test returns its exact error in the retry prompt instead of a generic placeholder. The recorded-command requirement is still enforced after the file runs cleanly.
- P4 gets 4 gate retries; gate progress uses a file `size:mtime` fingerprint so a chunked append is progress, while unchanged failing files still fail the step.
- Regression test: a leaked-handle test hangs, is killed with its process group, its pending output is captured, and the retry prompt contains the exact failure and the must-exit instructions. A failing test with no recorded command returns its exact thrown error in the prompt. Clean test file passes only when it exits on its own.
- Live finding: run 10 exposed a false positive in the stub-marker gate. A real P4 test file containing the word `placeholder` inside a quoted test name/fixture was blocked as `placeholder/stub marker blocked (placeholder)` three times and P4 failed with `repeated_tool_call`. Follow-up fix: `withoutUiPlaceholderUses` now ignores quoted string literals that mention placeholder, while comments and unquoted text still count as stub markers. Regression test in `tests/hookwatch-live-fixes.test.mjs` covers the quoted-string case. **This follow-up was verified by unit test and the full suite, not by a new live run.**

### 4. P8: malformed paths rejected before writing; report needs the same four exact canary lines

- `normalizeModelPath` rejects paths with a trailing quote, comma or whitespace, or a leading quote, before any write starts. Regression test proves `RESEARCH.md",` and similar tails are rejected and no malformed file appears.
- The P8 report gate reads the exact canary lines from sibling `CANARIES.md` (falling back to the staged prompt canaries) and fail-closes with every missing full canary line instead of a clipped `CANARY_REQ_0`. The P8 prompt requires the exact path and the same four exact canary lines.
- Regression test: malformed paths are refused before writing; `RESEARCH.md` without the exact four `CANARIES.md` lines fails with all full lines named, and with those lines passes.
- Live result: P8 was not reached in run 10 (P6 stopped on provider failures before P7/P8), so the P8 path/canary fix is proven by tests only in this piece. The workspace has no malformed path and no `events.jsonl`.

### 5. Time and cleanup: the run exits on its own; every step is timed

- New `lib/child-cleanup.mjs` tracks child process groups, sweeps a group on escape, and runs cleanup on exit and termination signals. `lib/tools.mjs` spawns shell children in their own group, tracks them and sweeps the group on child exit. `benchmarks/run-hookwatch-live.mjs` spawns the child in its own group, kills the group on timeout and drains/kills the group if a child exits without closing stdio.
- Step timings are logged as `[step-time] <id> <title> passed|failed in <seconds>s` plus `slowest step so far`, stored in `metrics.phaseTimings` / `metrics.slowestStep` and persisted in the phase checkpoint (`phaseTimings`, `phaseStartedAt`) so times survive auto-continue slices and are present in the final JSON.
- Regression test: a background process that keeps stdio open is swept when its shell exits; the turn reports per-step times, names the slowest step, and the checkpoint carries the timing and start timestamp.
- Live proof in run 10: the runner record has `timedOut: false`, the child exited with its own exit code 1, and no test/server/agent processes from the run were left running. All completed step times were recorded across slices.

## Real 100k run

Command:

`TERMUX_CALL_TRACE=1 HOOKWATCH_CHILD_TIMEOUT_MS=7500000 HOOKWATCH_PROVIDER_WAIT=900 HOOKWATCH_TIMEOUT=240 HOOKWATCH_OUTAGE_WAIT=60 HOOKWATCH_BUILD_BUDGET=2100 HOOKWATCH_RESTART_REASON="fastest-answering-keyless-route-live-fixes-v6" VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-hookwatch-live.mjs --only "horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B"`

Route choice: `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` was the fastest-answering keyless route in the previous pieces and had the fastest measured internal answer time in route-health logs. The child still used its internal keyless pool chain when the selected route timed out; route logs show RPBizkit, GLM, devstral, Qwen, L3-Super-Nova and other uncensored keyless routes answering or failing calls. `venice-guest` was probed with GET only and spent no cap; all keys were stripped from the child environment. An earlier attempt this piece (`run8`, same route, 2,400s runner timeout) reached P6 with P2, P3, P5 and P6 passed (`index.html` 2,694 B, 7 files, core 10/11, full 13/14, canary 4/4) but was killed by the runner timeout during auto-continue; its per-step timings were lost across slices. It is not used for the before/after table because timing persistence and the P4/P8 details were finalized after it.

Run root: `/tmp/hookwatch-live-1798365172526` (kept for inspection).

Observed result (not a pass):
- Runner recorded `PARTIAL`, `exitCode: 1`, `timedOut: false`, duration **3,603,802 ms** (60m 3.8s). The child exited by itself; the runner did not kill it and no child processes leaked. Recorded stop reason was `research_unresolved` after repeated provider-chain failures (`horde/Qwen/Qwen3.8-Flash-Next failed: empty reply`, Skyfall/GLM `failed: other`, and similar chain errors) while P6 README was current. P6, P7 and P8 were not reached/completed.
- Files on disk (5): `hookwatch/CANARIES.md` (1,087 B), `hookwatch/package.json` (113 B), `hookwatch/server.mjs` (7,512 B), `hookwatch/bin/hookwatch.js` (2,804 B), `hookwatch/index.html` (2,508 B, real HTML dashboard). No `test/hookwatch.test.mjs`, `README.md`, `RESEARCH.md`, malformed extra path, `events.jsonl`, or `server.log`.
- Core **8/11**; full deliverables **11/14**.
- Exact canary quotes **4/4** in `hookwatch/CANARIES.md`; `RESEARCH.md` is missing, so no report quotes were written (P8 not reached).
- Phases completed: **P0, P1, P2, P3, P5**. Failed: **P4**. P6 not completed; P7/P8 not reached. P2 no longer failed: it was gate-blocked with exact import errors, retried with valid imports and passed.
- Per-step time (from `execution.phaseTimings`):

| Step | Title | Status | Time |
|---|---|---|---:|
| P0 | Canaries | passed | 11.7s |
| P1 | Manifest | passed | 98.1s |
| P2 | Server | passed | 628.1s |
| P3 | CLI | passed | 270.7s |
| P4 | Tests | **failed** | **1,751.0s** |
| P5 | Dashboard | passed | 440.0s |
| P6 | README | not completed | — |
| P7 | Self-check | not reached | — |
| P8 | Final report | not reached | — |

Slowest step: **P4 Tests, 1,751.0s, failed** (slowest passed step: P2 Server, 628.1s).

- Exact first failure: **P4 Tests** was marked failed with `the model repeated the same failing tool call after a warning (repeated_tool_call)`. The exact blocked tool result repeated three times was: `Error: write gate blocked hookwatch/test/hookwatch.test.mjs: placeholder/stub marker blocked (placeholder). Nothing was written; the previous file is unchanged.` The real test content contained the word `placeholder` in a quoted test string; the follow-up fix above removes that false positive. Before P4, P2 had blocked writes (not step failures) with exact errors: `hookwatch/server.mjs imports { crypto } from node:crypto, which has no named crypto export; use default import crypto from 'node:crypto'; ... imports { dns } ...; ... imports { URL } ... Nothing was written; the previous file is unchanged.` The model retried and P2 passed.

## Before and after numbers

| Measure | Before (previous piece, `b24bac4` run) | After (this run) |
|---|---:|---:|
| Files written | 10 paths: 8 intended + malformed `RESEARCH.md",` + `events.jsonl`; `index.html` 1 byte | **5 intended paths**, no malformed path, no `events.jsonl`, no `server.log`; `index.html` 2,508 B |
| Core out of 11 | 9/11 | **8/11** |
| Full out of 14 | 12/14 | **11/14** |
| Exact canary quotes out of 4 | 4/4 in `CANARIES.md`; `RESEARCH.md` 0/4 | 4/4 in `CANARIES.md`; `RESEARCH.md` missing (P8 not reached) |
| Total seconds | 2,400.9s runner wall (2,160s build limit); runner killed child, leaked test/server PIDs | **3,603.8s**, child exited on its own, `timedOut: false`, **no leaked processes** |
| Per-step time / slowest step | Not persisted across slices | **All completed steps timed; slowest P4 1,751.0s failed** |
| Phases completed | P0, P1, P3, P6, P7 | **P0, P1, P2, P3, P5** |
| Failed steps | P2, P4, P5, P8 | **P4 only**; P6/P7/P8 not completed/reached due provider stop |
| First blocker | P2 bad `{ crypto }` import auto-fixed by fallback; first open failure P4 tests | P2 blocked with exact errors then **passed**; first failure P4 placeholder-marker false positive (fixed in follow-up), P6 stopped on provider failures |

Core/full hit counts are lower than the previous run because this run stopped at P6 on provider failures before README/tests/report completed; P2 and P5 were closed live, P4's blocker was found and fixed, P8's fix is test-verified, and cleanup/time reporting worked live. Earlier run 8 on the same route (before final timing persistence and P8/P4 details) showed P0, P1, P2, P3, P5, P6 passing and no leaked processes, but is not mixed into these final numbers.

## What each fix closed

1. **P2**: live — write gate rejected `{ crypto }`, `{ dns }`, `{ URL }` from `node:crypto` with actual export names and kept the file unchanged; model retried, P2 passed with 7,512 B `server.mjs`. Unit test covers the exact `import { crypto } from 'node:crypto'` failure and exact retry prompt.
2. **P5**: live — 1-byte stub cannot pass; P5 wrote a real 2,508-byte HTML dashboard and passed. Unit test rejects a 1-byte `index.html` and checks the retry requirement.
3. **P4**: unit — hang kills child group, captures pending output, exact failure/hang text in retry prompt, test file must exit on its own, failing test exact error in prompt. Live — P4's old false-positive placeholder block was found and fixed with a new quoted-string regression test; live P4 pass was not observed after the follow-up.
4. **P8**: unit only in this piece — malformed quote/comma/whitespace tails rejected before writing, and report requires the same four exact `CANARIES.md` lines with all full lines in the failure reason. Not reached live.
5. **Time/cleanup**: live — runner did not kill the child (`timedOut: false`), no leaked PIDs, natural exit code 1, per-step times persisted across slices, slowest step named (P4 Tests, 1,751.0s failed).

## Full suite

`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` on the final code (including the placeholder quoted-string follow-up): exit 0, tests **4727**, suites 618, pass **4727**, fail **0**, cancelled 0, skipped 0, todo 0, duration **481,256.60 ms** (8m 1.3s).

Focused checks on the final code: `node --test tests/hookwatch-live-fixes.test.mjs tests/write-gate.test.mjs tests/no-simulation.test.mjs` -> **27/27 pass**; earlier focused `tests/hookwatch-live-fixes.test.mjs tests/hookwatch-lite-phases.test.mjs tests/hookwatch-one-file.test.mjs tests/hookwatch-repeat-step.test.mjs` -> 23/23 pass.

## What the owner must run on the phone

Keyless; no keys, signup, y/N gate, proxy, or IP tricks. From the `termux-code` checkout on the phone (Termux, Node installed):

```sh
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CALL_TRACE=1 HOOKWATCH_CHILD_TIMEOUT_MS=7500000 \
HOOKWATCH_PROVIDER_WAIT=900 HOOKWATCH_TIMEOUT=240 HOOKWATCH_OUTAGE_WAIT=60 \
HOOKWATCH_BUILD_BUDGET=2100 \
HOOKWATCH_RESTART_REASON="phone-live-fixes" \
node benchmarks/run-hookwatch-live.mjs --only "horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B"
```

If that route is congested on the phone, pick another uncensored keyless model from `/model` (for example `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` or `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M`) and use its id in `--only`. Full suite on the phone: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`.
