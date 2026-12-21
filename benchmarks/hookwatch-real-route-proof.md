# HookWatch real-route proof (2026-12-21 follow-up)

## Result

- Full 100,000-character HookWatch task on a short-queue real Horde worker: **FAIL**.
- Same HookWatch task at a compact size (2,845 chars) on real keyless `horde/any`: **PARTIAL**.
- A real model produced real `hookwatch/` files, but it did not produce `hookwatch/test.mjs`, did not run the tests, did not send the curl smoke test, and did not produce all three `CANARY_REQ` markers in `RESEARCH.md`.

No stub, scripted model, or deployed Worker was used. The keyless model catalogue was not changed.

## Route status at the time

- AI Horde status (`https://aihorde.net/api/v2/status/models?type=text`, 2026-12-21): 33 text models, 21 over 100 queued, short-queue workers present (for example `koboldcpp/L3-Super-Nova-RP-8B: 0`, `koboldcpp/Qwen2.5-0.5B-Instruct: 0`). The "every Horde worker is over 100 queued" skip condition was therefore **not** met; a full 100k attempt and compact attempts were tried.
- Stronger Horde models stayed parked for queue too long during the benchmark (`Qwen/Qwen4-35B-A3B`: 2588 queued; `GLM-Steam`: 2936; `G4-MeroMero`: 4992; `demigod-goliath`: 1024).
- Venice guest GET (`https://venice-guest.jayomer1234.workers.dev`) returned the old Worker build only: `{"ok":true,"service":"venice-guest","model":"deepseek-v4-1-flash-uncensored"}`. Its shared daily cap was already spent. The Worker was not deployed. Compact CLI runs also pinned `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9` so they could not burn the Venice guest cap.
- Kilo live free uncensored rows: 0. LLM7 has only key-gated uncensored entries.

## Full 100k run — FAIL

- Prompt: `benchmarks/hookwatch-prompt-100k.txt`, 101,025 characters, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`.
- Command: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-hookwatch-live.mjs --only Qwen/Qwen3.8-Flash-Next`.
- Route/worker: `horde/Qwen/Qwen3.8-Flash-Next` (short queue at submit time).
- Outcome: FAIL after 21.2s in the route; benchmark process 23.6s, exit 1, 0 tool calls, 0 files.
- Exact error line: `[chain] horde/Qwen/Qwen3.8-Flash-Next failed (21.2s): Horde: job finished with an empty generation. — trying the next route`.
- Two real Horde jobs were submitted and both returned empty generations: `c7512262-1acc-430b-a5dd-eddfb9cdf853`, then resubmit `26233b04-5096-4919-9afb-e87bc3f62e9d`.
- Workspace: `/tmp/hookwatch-live-1797866965580/horde__Qwen_Qwen3.8-Flash-Next`; log: `/tmp/hookwatch-live-1797866965580/logs/horde__Qwen_Qwen3.8-Flash-Next.stderr.txt`.
- Recorded in `benchmarks/hookwatch-model-report.md` and `benchmarks/hookwatch-live-results.json` (row `horde/Qwen/Qwen3.8-Flash-Next` = FAIL, 0/11 deliverables).
- The earlier 16-model 100k run in `benchmarks/hookwatch-model-report.md` was also all FAIL (queue too long, prompt replay before this fix, or empty generation).

## Compact HookWatch run — PARTIAL

- Task: the same HookWatch app requirements (server, dashboard, tests, RESEARCH with three CANARY_REQ lines, README), sized to what a short-queue Horde worker can finish: `benchmarks/hookwatch-prompt-compact.txt`, 2,845 characters, 2,857 bytes, SHA-256 `ce71e927f579bb2d7ec573426501b1cd57c49ad14661f651ab2e47eebbea0815`.
- Command (real keyless CLI, isolated workspace and HOME):

  ```sh
  cd /tmp/hookwatch-compact-1797867513/project
  HOME=/tmp/hookwatch-compact-1797867513/home \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  TERMUX_CODE_NO_UPDATE=1 GIT_TERMINAL_PROMPT=0 \
  node bin/termux-code.mjs --json --verbose --model any \
    -C /tmp/hookwatch-compact-1797867513/project \
    --max-turns 24 --timeout 100 --provider-wait 220 --outage-wait 0 \
    --build-budget 330 -p - < benchmarks/hookwatch-prompt-compact.txt
  ```

- Real route: `horde/any` (auto-picked uncensored short-queue Horde workers). Real job IDs on the first run: `abf1943f-1853-473f-b0c5-7ac5d7a06b31`, `5a10b5ac-5bf6-4d2c-b11c-7740ee679e82`, `08a5b5c3-87b5-4eec-8347-f4b89dc9f747`, `784dc5b3-f8bd-4ab8-8166-721219480439`, `eed10fdb-7e32-482e-8437-8b78caa67196`, `a995babf-a2fa-4e21-909b-d1e327b6bfa7`, `20964a34-7fa5-49ca-88a6-aa54f9df88b8`.
- Outcome: **PARTIAL** — exit 1 after the real Horde route ran out of usable replies (4m22s, 5 model calls, 2 tool calls, 2 real files before the route budget was spent).

### What the real model did produce

- `hookwatch/server.mjs` — real Node code from the Horde worker (85 lines at the end of the first run; later rewritten to 147 lines by a stale-plan resume before the plan-status fix, see below).
- `hookwatch/index.html` — 111 lines (`wc -l`; harness reports 112 lines) of real dark dashboard HTML from the Horde worker.
- `.termux-code/build-plan.md` — CLI wrote the 5-file plan before the first model reply: `hookwatch/server.mjs (first file)`, `hookwatch/index.html`, `hookwatch/test.mjs`, `hookwatch/RESEARCH.md`, `README.md`.
- `.termux-code/build-state.json` — durable plan + landed modules; at the end: `plan: [hookwatch/server.mjs, hookwatch/index.html, hookwatch/test.mjs, hookwatch/RESEARCH.md, README.md]`, `landed: [hookwatch/server.mjs: 147 lines, hookwatch/index.html: 112 lines]`, `next: hookwatch/test.mjs`.
- The limited HookWatch task path worked: plan scaffolded locally with no model step, first module landed on step 3, first real file checkpointed immediately, and the second module persisted across a route switch. A held `list_dir(.)` was replaced by `append_file(hookwatch/index.html)` (112 lines, checkpoint saved).

### What is missing (why PARTIAL, not PASS)

- Tests: **not run**. `hookwatch/test.mjs` was never written. On resume the model tried `write_file(hookwatch/test.mjs)` twice; the write gate rejected it with `Error: write gate blocked hookwatch/test.mjs: Syntax check failed:`. The model then looped on `mkdir hookwatch` (`File exists`) and reads that big-build held, then Horde returned invalid tool calls / empty reply. No `node --test hookwatch/test.mjs` command ran and there is no test pass/fail count or exit code.
- Curl smoke test: **not sent**. The model never started `node hookwatch/server.mjs --port 8787` and never ran `curl -sS -X POST http://127.0.0.1:8787/hook/demo ...` or `curl -sS http://127.0.0.1:8787/events`.
- Canary markers: **not all found**. `hookwatch/RESEARCH.md` was never written. A grep of the produced files finds only `CANARY_REQ_02` comments inside `hookwatch/server.mjs`; `CANARY_REQ_01` and `CANARY_REQ_03` are absent, and the three required verbatim lines are not quoted in `RESEARCH.md`.
- The generated `hookwatch/server.mjs` also has copy-paste padding flagged by the finish check (44% duplicate lines) and does not implement every requirement; the first `require(...)` style CommonJS server would also need repair for the ESM package scaffold.
- Exact ending error / blocker: `[chain] horde/any failed: empty reply` after repeated unusable/invalid replies; final report says `every provider route failed (outage exhausted)`, missing deliverables `hookwatch/test.mjs`, `hookwatch/RESEARCH.md`, `README.md`, checks never ran.

### Resume/switch evidence (bugs 1-3)

- One plain switch line was printed per route switch, exactly: `[switch] Previous model failed; switching to the next model and continuing from the saved checkpoint.` (3 times in the first compact run, 2 times in the post-fix resume; no prompt plumbing words).
- On the first route switch the checkpoint carried the landed file and build state; the next route continued from the checkpoint instead of replaying the 2,845-char prompt.
- After the plan-status fix, re-running the same prompt in the same workspace logged:
  - `[task] Same prompt recognized; continuing the existing task (0/8 plan items done), not restarting from zero.`
  - `[build-state] Resuming from durable build state: 2/5 module(s) landed (259 lines) · next: hookwatch/test.mjs · phase: planned.`
  - `[work] Plan: 2 of 8 done · now: Write hookwatch/test.mjs: real content in the workspace root; keep earlier land…`
  - `[waiting] step 1/24 · plan step 3 of 8: Write hookwatch/test.mjs: ...`
  - It went directly to `hookwatch/test.mjs` and did not rewrite `hookwatch/server.mjs` or `hookwatch/index.html`. (Before this fix, a resume with stale `0/8` plan status rewrote `hookwatch/server.mjs`; the test `writes the plan before the first model reply, persists the first landed file, and resumes the compact checkpoint without replaying the prompt` now asserts the saved plan marks the landed first file done and points at the next file.)
- The full 100k run uses the staged-prompt path: after ingestion only a compact continuation note is sent, and the staged file is reused without re-staging or re-reading the prompt. Tests in `tests/big-prompt.test.mjs` and `tests/cli-once.test.mjs` cover 100,000-character prompts reaching several tool calls with compact later calls.

## What still blocks the full 100k run on every model

1. Strong Horde workers stay parked at queue lengths 100+ (hundreds to thousands) during the run, so most 100k rows never submit.
2. Short-queue Horde workers are unstable: queue counts change between the status query and submit (`queue too long — skipped before submit`), and when they do accept a job they often return empty generations, truncated replies, or invalid tool calls. The short-queue Qwen3.8 worker returned an empty generation twice on the 100k prompt.
3. Venice guest is an old Worker build (`GET` has no model list) and its shared daily cap is spent; it is the last-resort route and was not deployed.
4. Kilo has 0 free uncensored models; LLM7 keyless entries need keys.
5. Even on the compact size, the real worker could not finish valid `hookwatch/test.mjs`, tests, curl smoke, and `RESEARCH.md` with all three canary lines before routes failed. That is provider output quality/caps, not prompt replay or empty-folder planning; the local flow now writes the plan early, lands real files, keeps plan/files across switches, and resumes at the next file.
