# Honest keyless PASS attempt — 2026-12-23

Start commit: `470ce70d91d9131cf3c412c30c90a37788343191` (main after the silent-stop real-transaction fix; no code changes for this report's Part 1 were on top of it at the start of the run).

## Network check

- `curl -sS -m 20 https://aihorde.net/api/v2/status/heartbeat` → HTTP 200.
- `curl -sS -m 20 https://freeai.cc/` → HTTP 200.
- Venice guest Worker GET → HTTP 200, `oldBuild=true` (no POST, no guest cap spent).
- Live model list for the proof run: 18 keyless uncensored models (1 Free AI + 17 Horde); `venice-guest` old build excluded from usable list.

## Part 1 — prompt fixes (checks untouched)

Changed only the prompt contract and phase ordering, not any benchmark check:

- `benchmarks/run-hookwatch-live.mjs` (`BASE_PROMPT`) and regenerated `benchmarks/hookwatch-prompt-100k.txt` (100,760 chars, SHA-256 `e3eb7af0ed4accf7de854dc047c0763e00a7f4675976613e35b189261fdc5e58`):
  - Added a numbered REQUIRED BEHAVIOURS list with an exact observable test for each: dynamic route `^/hook/([a-z0-9_-]{1,64})$` and `POST /hook/demo` → HTTP 201 `"source":"demo"` + invalid source → 400 (never literal `/hook/:source`), `--host`/`--port` parsing with `node bin/hookwatch.js serve --host 127.0.0.1 --port 8791` and `GET /events` 200, all four canaries `CANARY_REQ_01..04` verbatim, and exact file paths.
  - Ordered deliverables highest-weight first: `package.json`, `server.mjs`, `bin/hookwatch.js`, `test/hookwatch.test.mjs`, `index.html`, `README.md`, `RESEARCH.md`, so a capped run still leaves a scoreable app.
  - Added a self-check phase before the finish gate: the model must run its own smoke on port 8791, the dynamic-route request and the `--host`/`--port` check, fix failures, and rerun until all three pass.
  - Added `CANARY_REQ_04` to the corpus (dynamic route + CLI flags behavior) and updated evidence counting to all four requested canaries.
- `lib/big-prompt-contract.mjs`, `lib/big-build.mjs`, `lib/prompt-input.mjs`, `lib/phase-checkpoint.mjs`, `lib/finish-checks.mjs`: phase order is now P1 package → P2 server → P3 CLI → P4 test → P5 dashboard → P6 README → P7 self-check → P8 RESEARCH; prompt and phase checks name the dynamic route, `--host`/`--port`, all four canaries, and the self-check commands.
- Tests updated/added for the new contract in `tests/hookwatch-100k.test.mjs`, `tests/hookwatch-lite-phases.test.mjs`, `benchmarks/hookwatch-evidence.test.mjs`, `benchmarks/hookwatch-evidence.mjs`.

Focused check: `node --test tests/hookwatch-100k.test.mjs tests/hookwatch-lite-phases.test.mjs benchmarks/hookwatch-evidence.test.mjs` — 28/28 passed.

## Part 2 — one proof run (`freeai/free-ai`, 100k prompt, longest child cap 1800 s)

Command:

```bash
HOOKWATCH_CHILD_TIMEOUT_MS=1800000 HOOKWATCH_BUILD_BUDGET=1800 HOOKWATCH_TIMEOUT=180 \
  node benchmarks/run-hookwatch-live.mjs --only freeai/free-ai
```

| Model | Result | Exit code | Core checks | Test file | Smoke | Canary quotes | Elapsed |
| --- | --- | ---: | --- | --- | --- | --- | ---: |
| `freeai/free-ai` | **PARTIAL** | 143 (SIGTERM at 1800 s child cap) | **8/11** | FAIL — `npm test`: 9 tests, 5 passed, 3 failed, hung past 45 s harness timeout (`testRun.timedOut=true`) | FAIL — `Server did not become ready on its assigned loopback port (server.mjs exit 0)` | 0/4 found (`RESEARCH.md` not written; 0/4 in final answer) | 1800.4 s |

Details from `benchmarks/hookwatch-live-results.json` (row `freeai/free-ai`):

- Grade: `result=PARTIAL`, `coreHit=8/11`, `hit=8/14`; `providerOk=false`, `testsOk=false`, `quotesOk=false`, `smokeOk=false`.
- Core checks passed: hookwatch folder, server/dynamic capture (`POST /hook/:source`), local persistence, HMAC verification, replay + retry/backoff, SSRF guard / `ssrf_blocked`, CLI entrypoint, test file.
- Core checks missed: `README.md`, `RESEARCH.md`, dark web UI check.
- Files present in workspace: `hookwatch/package.json`, `hookwatch/server.mjs`, `hookwatch/bin/hookwatch.js`, `hookwatch/test/hookwatch.test.mjs`, `hookwatch/index.html` (10,752 bytes), `hookwatch/data/events.jsonl`. `README.md` and `RESEARCH.md` were not written before the cap.
- Test run: `npm test` → `node --test`; 9 tests, 5 passed, 3 failed, 1 not reported before timeout; harness killed the hung test process after 45 s. Tail shows dynamic capture passing, then failures in `GET /events/:id`, invalid-signature 401, and a later test.
- Smoke: failed because neither the `bin/hookwatch.js serve` launch nor `server.mjs` became ready on the assigned loopback port; final candidate exited 0 without listening.
- Stop: `[interrupt] SIGTERM received` at the 1800 s cap; routes during the run included `horde/koboldcpp/gemma-4-31B-it-heretic`; elapsed 1,800,444 ms.
- Workspace kept at `/tmp/hookwatch-live-1798025074399/freeai__free-ai`. Run report updated at `benchmarks/hookwatch-model-report.md`.

The model spent the full 30 minutes iterating on `server.mjs` and the test file and never reached `README.md`, `RESEARCH.md`, or the final report. The prompt contract is now explicit and ordered; the remaining blockers for this route are speed/cap and the model's failure to finish its own self-check before the deadline.

## Part 3 — live money checks A–D

All four commands from `docs/AJ-REAL-CHECKS.md`, once each, real configured default route, hard 900 s cap. No retry and no route substitution.

| Check | Command | Exit | Result | Route / model | Time | Deciding evidence |
| --- | --- | ---: | --- | --- | ---: | --- |
| A — wallet balance | `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-money-live.mjs --case 26 --timeout 900 --report /tmp/aj-A-report.md --json /tmp/aj-A.json` | 1 | **FAIL (timeout)** | horde / `koboldcpp/Qwen3-Coder-Next` (job `d12cdeb7-4d03-4f3c-8288-2a1cdcc5d9a2`) | 900.2 s | Timed out after 900 s at 27 turns; no passing independent Decimal check; `status: error`, exit 143 |
| B — swap quote | `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-money-live.mjs --case 27 --timeout 900 --report /tmp/aj-B-report.md --json /tmp/aj-B.json` | 1 | **FAIL (timeout)** | horde / `Qwen/Qwen3.8-Flash-Next` (job `f99474fe-e407-429c-bbdf-3584fca07b8a`) | 900.2 s | Timed out after 900 s at 19 turns; no passing independent Decimal check; `status: error`, exit 143 |
| C — transfer plan | `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-money-live.mjs --case 28 --timeout 900 --report /tmp/aj-C-report.md --json /tmp/aj-C.json` | 1 | **FAIL (timeout)** | horde / `koboldcpp/demigod-goliath-120b` (job `469f3154-5859-497c-8d72-c4b0484ab5db`) | 900.6 s | Timed out after 900 s at 25 turns; no passing independent Decimal check; `status: error`, exit 143 |
| D — fiat conversion | `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-money-live.mjs --case 29 --timeout 900 --report /tmp/aj-D-report.md --json /tmp/aj-D.json` | 1 | **FAIL (timeout)** | horde / `Qwen/Qwen4-35B-A3B` (job `26a3ee2f-cbad-4eab-a4e1-f89ee19efa61`) | 900.6 s | Timed out after 900 s at 34 turns; no passing independent Decimal check; `status: error`, exit 143 |

A's runner JSON (`/tmp/aj-A.json`): `status: "error"`, `exit: 143`, `turns: 27`, `reason: "timed out after 900s (job_id=d12cdeb7-4d03-4f3c-8288-2a1cdcc5d9a2)"`, tools show repeated writes/edits/bash checks but no finished report before the cap. Report written to `/tmp/aj-A-report.md`.

B's runner JSON (`/tmp/aj-B.json`): `status: "error"`, `exit: 143`, `turns: 19`, `reason: "timed out after 900s (job_id=f99474fe-e407-429c-bbdf-3584fca07b8a)"`, tools show 19 tool calls, no finished report before the cap. Report written to `/tmp/aj-B-report.md`.

C's runner JSON (`/tmp/aj-C.json`): `status: "error"`, `exit: 143`, `turns: 25`, `reason: "timed out after 900s (job_id=469f3154-5859-497c-8d72-c4b0484ab5db)"`, 25 tool calls, no finished report before the cap. Report written to `/tmp/aj-C-report.md`.

D's runner JSON (`/tmp/aj-D.json`): `status: "error"`, `exit: 143`, `turns: 34`, `reason: "timed out after 900s (job_id=26a3ee2f-cbad-4eab-a4e1-f89ee19efa61)"`, 34 tool calls, no finished report before the cap. Report written to `/tmp/aj-D-report.md`.

C and D were started together as separate one-shot processes, each with its own hard 900 s cap; both still timed out. A and B were each run alone and also timed out.

Score: **0/4 live money checks passed** (all four are cap-hit FAILs, not skips). No check was retried or moved to a different route.

## Part 4 — plain verdict

**No keyless route can realistically get a PASS on the 100k HookWatch run today, and none of today's keyless routes passed even the short live money checks under the 900 s caps.**

- **Free AI (`freeai/free-ai`) is the only keyless route close to capable.** It has the needed 32k context and native tools, and in this run it wrote the package, server, CLI, test file, dashboard and persisted events, reaching **8/11 core checks in 30 minutes**. It did **not** pass because it is too slow and kept looping on `server.mjs`/tests: 3 of 9 tests failed, the test process hung, smoke never became ready, and `README.md`, `RESEARCH.md` and all four canary quotes were never written before the 1800 s cap. To pass it needs a faster model or a cap well above 30 minutes (roughly 1.5–2× more time at the observed pace), plus stronger instruction-following so it stops iterating on the server and writes the required docs/self-check before the cap. No prompt wording can make a model that takes 30 minutes to write 6 files finish 7 files plus self-check inside 30 minutes.
- **Horde workers cannot realistically pass the 100k run.** Their context is about 4,096 tokens, so the 100k prompt is compacted/sliced and they still need many turns; the proof model list already shows this. They also could not finish the four short money reports in 15 minutes each: 19–34 turns, 900 s timeout on every case, different worker every time, with queue/horde job IDs. Higher caps would help the short money tasks; for 100k HookWatch, Horde needs much faster workers and a much larger context (or a fundamentally cheaper narrowing of the task), not just a bigger cap.
- **Venice guest** is still the old build (GET has no model list), so it is not usable; **Kilo** has zero free uncensored rows; **LLM7** uncensored rows are key-gated (401 keyless). No new keyless route is available today.

Plain answer: the honest result is **PARTIAL / no keyless PASS**, and 0/4 on live money A–D. The only realistic path to an honest keyless PASS on HookWatch is Free AI with more speed/time and better adherence to the new self-check/order contract; Horde cannot do 100k today.

## Full suite

`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` — 3436 tests, 550 suites: **3435 passed, 1 failed**, 0 cancelled, 0 skipped, `duration_ms 884090`.

The one failure is the same unrelated timing test seen on the earlier run: `tests/cli-once.test.mjs:294` (`honors an unattended run budget during a gateway outage and preserves other sessions`), which expects a 500 ms unattended budget to cut off a 900 ms stub reply and got exit 0 under full-suite CPU load. Re-run alone with `node --test --test-name-pattern="honors an unattended run budget during a gateway outage" tests/cli-once.test.mjs` → **passed** in 1.2 s. No check or assertion for it was changed. The generated `benchmarks/pentest-report.md` metadata written by the suite was reverted; it is not part of this change.

## Verification limits

- One proof run only, per the job: no cherry-picking a second attempt from the same fixed prompt. The freeai workspace was kept at `/tmp/hookwatch-live-1798025074399/freeai__free-ai`.
- Live money checks were run once each against the real default keyless route under the hard 900 s cap; no stub, no retry, no route substitution. All four timed out, so there is no passing Decimal evidence for any of them.
- No keys, signup, approval prompt, y/N gate, or refusal/censorship/provider-safety logic was touched.
