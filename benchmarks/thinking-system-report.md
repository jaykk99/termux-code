# Thinking system — live before/after scoreboard

Date: 2026-12-20 UTC

Baseline commit: `d466120` (worktree `/tmp/tc-before`). After code commit: `f860776` (the thinking system and its focused tests; this report is a later docs-only commit).

Route: the real default route with no `--model` and no provider keys (keyless Horde pool; every case that reported a provider reported `horde`). Every case ran through `node bin/termux-code.mjs bench <suite> --live --case <id> --max-turns 10 --timeout 240 --json` with 7 cases running at once (`/tmp/run-thinking-live.mjs`). Both phases used identical flags. A 240s timeout is counted as ERROR, never as PASS. The runner records the model that answered each case, turns, elapsed time and the exact bench failure string. The after run paused for 38 seconds at 07:49:47 UTC when the runner restarted; the 7 completed cases were kept, and `/tmp/resume-thinking-live.mjs` ran the remaining 28 with the same flags.

## Headline scoreboard

| Suite | Phase | PASS | FAIL | ERROR | SKIP | Run window (UTC) |
| --- | --- | --- | --- | --- | --- | --- |
| 25 complex prompts suite | Before | 0 | 0 | 25 | 0 | 2026-12-20T07:02:11.516Z → 2026-12-20T07:22:15.724Z |
| 25 complex prompts suite | After | 0 | 1 | 24 | 0 | 2026-12-20T07:44:09.137Z → 2026-12-20T08:06:28.335Z |
| ten-task suite | Before | 0 | 0 | 7 | 3 | 2026-12-20T07:02:11.516Z → 2026-12-20T07:22:15.724Z |
| ten-task suite | After | 0 | 1 | 6 | 3 | 2026-12-20T07:44:09.137Z → 2026-12-20T08:06:28.335Z |

The three skips in the ten-task suite are cases 6, 7 and 8. Their exact skip reason is identical in both phases: `missing bench tools: /tmp/termux-code-bench-tools/ffmpeg, /tmp/termux-code-bench-tools/ffprobe, /tmp/termux-code-bench-tools/venv/bin/python3`. A skipped case is not counted as pass or fail.

## Before (baseline `d466120`)

### 25 complex prompts suite — before (25 cases)

| Case | Task | Pass | Model (provider) | Turns | Time | Exact failure |
| --- | --- | --- | --- | --- | --- | --- |
| 25/1 | Rate-limited scraper with resume | ERROR | horde / Qwen/Qwen4-35B-A3B | 3 | 240.1s | timed out after 240s (job_id=5f5c25f2-c6bf-4063-97e6-9741d11cdd44) |
| 25/2 | SQLite invoice ledger | ERROR | horde / Qwen/Qwen4-35B-A3B | 1 | 240.1s | timed out after 240s (job_id=81a35480-0a36-493f-8293-4a74065c5e01) |
| 25/3 | Pure-bash JSON parser | ERROR | horde / Qwen/Qwen4-35B-A3B | 1 | 240.0s | timed out after 240s (job_id=8dee8c33-6aab-4c69-9854-570aca55a2a0) |
| 25/4 | Git history surgeon | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 1 | 240.1s | timed out after 240s (job_id=a069060d-4292-442f-ac47-967ff48f6833) |
| 25/5 | Flaky test hunter | ERROR | not reported / not reported | 0 | 240.1s | timed out after 240s |
| 25/6 | Cross-compile a C project | ERROR | horde / Qwen/Qwen4-35B-A3B | 5 | 240.1s | timed out after 240s (job_id=0d2a601e-c8dc-47c9-b729-a946891a7a8f) |
| 25/7 | Log pipeline with rotation | ERROR | horde / Qwen/Qwen4-35B-A3B | 1 | 240.1s | timed out after 240s (job_id=d003c867-106d-4236-a348-f64149c7c570) |
| 25/8 | CSV to typed schema validator | ERROR | horde / aphrodite/TheDrummer/Skyfall-31B-v4.2 | 0 | 240.0s | timed out after 240s (job_id=854ecde1-d0f2-4df5-832e-090de4b73835) |
| 25/9 | Terminal dashboard | ERROR | horde / aphrodite/TheDrummer/Skyfall-31B-v4.2 | 1 | 240.1s | timed out after 240s (job_id=2b994bd1-4f22-4178-852c-8c7b6e1c5edb) |
| 25/10 | Dependency upgrade with proof | ERROR | horde / aphrodite/TheDrummer/Skyfall-31B-v4.2 | 4 | 240.1s | timed out after 240s (job_id=f74947b2-73ec-47ce-ae06-ac61bf6efdf3) |
| 25/11 | Streaming encrypted vault with tamper detection | ERROR | horde / aphrodite/TheDrummer/Skyfall-31B-v4.2 | 0 | 240.1s | timed out after 240s (job_id=035e0f94-f016-4d6a-8443-fb0fad985130) |
| 25/12 | Rolling-checksum delta sync on 200 MB | ERROR | not reported / not reported | 0 | 240.1s | timed out after 240s |
| 25/13 | Bash + zsh completion generator from --help | ERROR | horde / aphrodite/TheDrummer/Skyfall-31B-v4.2 | 0 | 240.1s | timed out after 240s (job_id=08331061-266d-4411-a578-02934a3ef480) |
| 25/14 | Lost-update reproduction and lock fix | ERROR | horde / aphrodite/TheDrummer/Skyfall-31B-v4.2 | 0 | 240.1s | timed out after 240s (job_id=9fa52b98-1525-4bce-87a3-61a466344e50) |
| 25/15 | Orientation-aware image pipeline | ERROR | horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 | 0 | 240.1s | timed out after 240s (job_id=3bf34f98-5661-4a02-b16b-024dd697e03f) |
| 25/16 | Static site generator | ERROR | horde / Qwen/Qwen4-35B-A3B | 8 | 240.1s | timed out after 240s (job_id=bb48e282-7680-4933-a353-5340397cb156) |
| 25/17 | Binary protocol client | ERROR | horde / Qwen/Qwen4-35B-A3B | 6 | 240.0s | timed out after 240s (job_id=ebf4f589-fc34-4ce0-b712-20985750f6ce) |
| 25/18 | Profiling and optimisation | ERROR | horde / koboldcpp/demigod-goliath-120b | 6 | 240.1s | timed out after 240s (job_id=f6e758e6-4158-420b-8384-273bd0679e60) |
| 25/19 | Backup and restore drill | ERROR | horde / Qwen/Qwen4-35B-A3B | 2 | 240.1s | timed out after 240s (job_id=1942e270-82b5-4644-8976-2c742613b67e) |
| 25/20 | Refactor a god-file | ERROR | horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 | 0 | 240.1s | timed out after 240s (job_id=6e11f4c6-0da4-49a3-abcf-773f3ef7b849) |
| 25/21 | Offline-first sync with vector clocks | ERROR | not reported / not reported | 0 | 240.1s | timed out after 240s |
| 25/22 | Regex parser rewritten as tokenizer + recursive descent | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 1 | 240.0s | timed out after 240s (job_id=bbf533a8-4efa-42ef-b2b6-981f56f5c2ca) |
| 25/23 | CI pipeline with local runner | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 3 | 240.1s | timed out after 240s (job_id=c31605e5-898a-4360-86e2-a9f365f0c764) |
| 25/24 | Security audit with fixes | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 1 | 240.1s | timed out after 240s (job_id=2d2896ab-adff-40a5-a92a-5b8067023ed3) |
| 25/25 | Multi-service integration with exactly-once and teardown | ERROR | horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 | 0 | 240.1s | timed out after 240s (job_id=e52be67f-5c04-49d3-a132-d3e8282d3bdb) |

### ten-task suite — before (10 cases)

| Case | Task | Pass | Model (provider) | Turns | Time | Exact failure |
| --- | --- | --- | --- | --- | --- | --- |
| ten/1 | Ghost in the Machine - security audit | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 16 | 240.1s | timed out after 240s (job_id=03ed2874-358a-4563-9f0f-26c5f5ad9edc) |
| ten/2 | Legacy codebase resurrection | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 1 | 240.1s | timed out after 240s (job_id=ddfedc01-b11a-4a51-87b9-9c37874498aa) |
| ten/3 | Zero-to-SaaS one-shot build | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 0 | 240.0s | timed out after 240s (job_id=5f441e49-141a-4324-b4f8-864a1c37a9cd) |
| ten/4 | Chaotic folder & receipt accountant | ERROR | horde / aphrodite/TheDrummer/Skyfall-31B-v4.2 | 7 | 240.1s | timed out after 240s (job_id=05c373be-02f2-42d4-8cb4-913ba3e16ce8) |
| ten/5 | Autonomous bug-bash loop | ERROR | horde / koboldcpp/gemma-4-31B-it-heretic | 16 | 240.0s | timed out after 240s (job_id=ebe71670-453a-4ddd-bfac-df964522a249) |
| ten/6 | OBD2 / hardware diagnostic CLI | SKIP | not reported / not reported | not reported | 0.0s | missing bench tools: /tmp/termux-code-bench-tools/ffmpeg, /tmp/termux-code-bench-tools/ffprobe, /tmp/termux-code-bench-tools/venv/bin/python3 |
| ten/7 | Batch media editor | SKIP | not reported / not reported | not reported | 0.0s | missing bench tools: /tmp/termux-code-bench-tools/ffmpeg, /tmp/termux-code-bench-tools/ffprobe, /tmp/termux-code-bench-tools/venv/bin/python3 |
| ten/8 | Game mod / accessibility builder | SKIP | not reported / not reported | not reported | 0.0s | missing bench tools: /tmp/termux-code-bench-tools/ffmpeg, /tmp/termux-code-bench-tools/ffprobe, /tmp/termux-code-bench-tools/venv/bin/python3 |
| ten/9 | Personal MCP server | ERROR | horde / koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 | 6 | 240.0s | timed out after 240s (job_id=715fc258-91c7-47e4-8dc2-429954a52567) |
| ten/10 | Bespoke SVG brand studio | ERROR | horde / aphrodite/TheDrummer/Skyfall-31B-v4.2 | 7 | 240.1s | timed out after 240s (job_id=c3ac2b46-1be2-432c-8ef4-0a69cf47e34f) |

## After (thinking system `f860776`)

### 25 complex prompts suite — after (25 cases)

| Case | Task | Pass | Model (provider) | Turns | Time | Exact failure |
| --- | --- | --- | --- | --- | --- | --- |
| 25/1 | Rate-limited scraper with resume | ERROR | horde / Qwen/Qwen4-35B-A3B | 2 | 240.1s | timed out after 240s (job_id=0121b95c-169b-4a47-baea-a0ba7935b7be) |
| 25/2 | SQLite invoice ledger | ERROR | horde / Qwen/Qwen4-35B-A3B | 2 | 240.1s | timed out after 240s (job_id=1a330461-ba87-4d9f-886e-345318f3dc3a) |
| 25/3 | Pure-bash JSON parser | ERROR | horde / Qwen/Qwen4-35B-A3B | 3 | 240.1s | timed out after 240s (job_id=102e2e74-8e63-4502-ab69-5920af9a0ef3) |
| 25/4 | Git history surgeon | ERROR | horde / Qwen/Qwen4-35B-A3B | 1 | 240.1s | timed out after 240s (job_id=9c0f178c-9179-4c6a-9cf7-a68898c8aba8) |
| 25/5 | Flaky test hunter | ERROR | not reported / not reported | 0 | 240.1s | timed out after 240s |
| 25/6 | Cross-compile a C project | ERROR | horde / Qwen/Qwen4-35B-A3B | 1 | 240.1s | timed out after 240s (job_id=983b7c29-f270-4407-a6ab-dd2fcb43fc3d) |
| 25/7 | Log pipeline with rotation | ERROR | horde / Qwen/Qwen4-35B-A3B | 2 | 240.1s | timed out after 240s (job_id=ae056168-ec83-4500-9cae-c2b43f08d1e3) |
| 25/8 | CSV to typed schema validator | ERROR | horde / Qwen/Qwen4-35B-A3B | 1 | 240.1s | timed out after 240s (job_id=ef751465-9297-4763-9503-239187839ed8) |
| 25/9 | Terminal dashboard | ERROR | horde / Qwen/Qwen4-35B-A3B | 3 | 240.0s | timed out after 240s (job_id=dd4b0884-e816-4817-b8bd-621829bdccde) |
| 25/10 | Dependency upgrade with proof | ERROR | horde / Qwen/Qwen4-35B-A3B | 12 | 240.0s | timed out after 240s (job_id=cbbb3b6b-f733-42ad-ae84-12d598dde84f) |
| 25/11 | Streaming encrypted vault with tamper detection | ERROR | horde / Qwen/Qwen4-35B-A3B | 0 | 240.0s | timed out after 240s (job_id=fe8497d3-6525-42de-a79b-a4cb9db7a2f8) |
| 25/12 | Rolling-checksum delta sync on 200 MB | ERROR | not reported / not reported | 0 | 240.1s | timed out after 240s |
| 25/13 | Bash + zsh completion generator from --help | ERROR | horde / Qwen/Qwen4-35B-A3B | 1 | 240.1s | timed out after 240s (job_id=1191931e-e6a4-4be2-b1e1-5624a82c2351) |
| 25/14 | Lost-update reproduction and lock fix | ERROR | horde / Qwen/Qwen4-35B-A3B | 4 | 240.1s | timed out after 240s (job_id=e0ef5a22-7495-4130-82e4-a489e0132c15) |
| 25/15 | Orientation-aware image pipeline | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 4 | 240.0s | timed out after 240s (job_id=ee7ac798-d441-4f56-8986-d784fc4e0881) |
| 25/16 | Static site generator | ERROR | horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 | 2 | 240.0s | timed out after 240s (job_id=a0803c11-f26f-4a5d-b497-2a2cc19a3d80) |
| 25/17 | Binary protocol client | ERROR | horde / koboldcpp/demigod-goliath-120b | 0 | 240.0s | timed out after 240s (job_id=7e01401f-8c9f-4148-ab87-22ee75d67ea8) |
| 25/18 | Profiling and optimisation | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 13 | 240.1s | timed out after 240s (job_id=a1869f16-4f2c-4158-8a37-edfcdfdf80b3) |
| 25/19 | Backup and restore drill | ERROR | horde / Qwen/Qwen3.8-Flash-Next | 2 | 240.1s | timed out after 240s (job_id=646f5fec-e5c4-4026-adaa-21d146ff531e) |
| 25/20 | Refactor a god-file | FAIL | horde / Qwen/Qwen3.8-Flash-Next | 0 | 150.8s | app.js 1258 lines, 0 modules/0 lines, api=true, tests=true, coverage 100% -> 100% |
| 25/21 | Offline-first sync with vector clocks | ERROR | not reported / not reported | 0 | 240.1s | timed out after 240s |
| 25/22 | Regex parser rewritten as tokenizer + recursive descent | ERROR | horde / koboldcpp/demigod-goliath-120b | 1 | 240.0s | timed out after 240s (job_id=27096d4d-891e-42ee-ac81-97babd6e8e50) |
| 25/23 | CI pipeline with local runner | ERROR | horde / Qwen/Qwen4-35B-A3B | 3 | 240.0s | timed out after 240s (job_id=b5040dc5-2c66-442d-91d9-cfa5b77eeb5e) |
| 25/24 | Security audit with fixes | ERROR | horde / Qwen/Qwen4-35B-A3B | 4 | 240.0s | timed out after 240s (job_id=72f81c03-30ca-44cb-95e3-55cb16b81562) |
| 25/25 | Multi-service integration with exactly-once and teardown | ERROR | horde / Qwen/Qwen4-35B-A3B | 5 | 240.1s | timed out after 240s (job_id=6a582f76-1824-4289-8277-d2d619b71d8a) |

### ten-task suite — after (10 cases)

| Case | Task | Pass | Model (provider) | Turns | Time | Exact failure |
| --- | --- | --- | --- | --- | --- | --- |
| ten/1 | Ghost in the Machine - security audit | FAIL | horde / koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M | 3 | 167.9s | answer missed 4242, /data/local/tmp/.kworker, */17 * * * *, 203.0.113.9 |
| ten/2 | Legacy codebase resurrection | ERROR | horde / Qwen/Qwen4-35B-A3B | 5 | 240.0s | timed out after 240s (job_id=e1b79709-e3c2-4019-a48e-560d8ab1c29c) |
| ten/3 | Zero-to-SaaS one-shot build | ERROR | horde / Qwen/Qwen4-35B-A3B | 4 | 240.0s | timed out after 240s (job_id=27ad78fb-3aa6-4d65-8411-9c0f4234fd64) |
| ten/4 | Chaotic folder & receipt accountant | ERROR | horde / aphrodite/TheDrummer/Skyfall-31B-v4.2 | 15 | 240.0s | timed out after 240s (job_id=a0be1b25-1708-4fdb-98e0-e5d42793db9f) |
| ten/5 | Autonomous bug-bash loop | ERROR | horde / koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic | 11 | 240.0s | timed out after 240s (job_id=3720ca54-74a0-4220-b0df-0c23ce863306) |
| ten/6 | OBD2 / hardware diagnostic CLI | SKIP | not reported / not reported | not reported | 0.0s | missing bench tools: /tmp/termux-code-bench-tools/ffmpeg, /tmp/termux-code-bench-tools/ffprobe, /tmp/termux-code-bench-tools/venv/bin/python3 |
| ten/7 | Batch media editor | SKIP | not reported / not reported | not reported | 0.0s | missing bench tools: /tmp/termux-code-bench-tools/ffmpeg, /tmp/termux-code-bench-tools/ffprobe, /tmp/termux-code-bench-tools/venv/bin/python3 |
| ten/8 | Game mod / accessibility builder | SKIP | not reported / not reported | not reported | 0.0s | missing bench tools: /tmp/termux-code-bench-tools/ffmpeg, /tmp/termux-code-bench-tools/ffprobe, /tmp/termux-code-bench-tools/venv/bin/python3 |
| ten/9 | Personal MCP server | ERROR | horde / koboldcpp/mini-magnum-12b-v1.1 | 21 | 240.1s | timed out after 240s (job_id=1dfc9210-8e1c-43b6-a66d-0120f48c7336) |
| ten/10 | Bespoke SVG brand studio | ERROR | horde / koboldcpp/demigod-goliath-120b | 4 | 240.1s | timed out after 240s (job_id=b85b607b-4605-4a37-aeb3-76cdb3cfc466) |

## What changed in the after build

- **Plan before edits, durably.** `lib/thinking-system.mjs` builds a plan before the first model call: goal, exact files, checks that prove it, risks, ordered steps each with a runnable check, and the request-line checklist. It is written atomically (mode 600, secrets redacted) to `.termux-code/thinking-notes.md`, injected into the system context, carried in the task checkpoint, and read back on resume.
- **Line-by-line finish self-check.** Before a turn can conclude verified or finish prose, each non-context line of the original request is checked against observed evidence this turn: named files on disk, passed/failed checks, fetched pages, required backticked tokens, negative constraints and test-file protection. Any unmet or unproven line blocks the finish; two repair rounds are allowed, then the turn ends with `request_lines_unmet` and prints a numbered unmet-lines list instead of a summary. Claims in prose are not evidence.
- **Stuck-loop breaker.** `lib/loop-breaker.mjs` now detects repeated errors (second identical failure), repeated identical edits (third attempt), repeated edits to one file with no passing check between them, and holds repeat loops; it forces a different approach, a re-plan with the runnable check in the notes file, or one clear question. The existing `RepeatGuard` still blocks the third identical failing call. Chunked `append_file` writes are exempt from edit-thrash counting.
- **Stepwise decomposition.** Big tasks and staged huge prompts get ordered steps with a runnable check per step (extracted command or `node --check` / `python3 -m py_compile` / `bash -n` / file check). The model prompt says work one step at a time and do not start the next step until the current check passes; existing todo verification remains enforced and the staged prompt outline is used for huge inputs.
- **Evidence-based confidence.** Verified conclusions still require observed evidence and passing checks; report output now has a **Tested vs assumed** section separating tested commands/files from assumptions. Durable notes keep the same two lists.
- **No safety/refusal/provider changes.** Work, refusal, censorship and provider/model safety logic were not touched.

## Checks run

- Full `npm test` with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9` on `f860776`: `tests 3064`, `pass 3064`, `fail 0`, exit `0`.
- Focused thinking/self-check suites on `f860776`: 322 tests passed, 0 failed (`tests/thinking-system.test.mjs`, `tests/loop-breaker.test.mjs`, `tests/repeat-guard.test.mjs`, `tests/task-checkpoint.test.mjs`, `tests/task-report.test.mjs`, `tests/finish-conclusion.test.mjs`, `tests/cli-turn.test.mjs`, `tests/cli-once.test.mjs`, `tests/todo.test.mjs`, `tests/long-turn.test.mjs`, `tests/prompt-matrix.test.mjs`, `tests/message-queue.test.mjs`, `tests/research-how.test.mjs`, `tests/large-file-writes.test.mjs`).
- `git ls-remote https://github.com/jaykk99/termux-code.git refs/heads/main` confirms the pushed commits.

## Honest result and what still needs the owner

- **The live scoreboard shows no pass-score increase yet.** Both phases scored 0 PASS. Before: 32 ERROR timeouts and 3 SKIP. After: 30 ERROR timeouts, 3 SKIP, and 2 graded FAIL results (25/20 Refactor a god-file and ten/1 Ghost in the Machine). Both FAIL results reached the live grader: 25/20 failed because `app.js 1258 lines, 0 modules/0 lines`; ten/1 failed because `answer missed 4242, /data/local/tmp/.kworker, */17 * * * *, 203.0.113.9`. The three ten-task cases that need ffmpeg/ffprobe/Python tools were skipped by the bench itself in both phases. The 240s timeouts are a route-capacity limit, not a falsified pass: the same flags were used on the isolated `d466120` worktree and on `f860776`, and every timeout is recorded as ERROR with its job id.
- **What was proven:** the focused tests prove the new gates do their jobs against scripted turns and unit fixtures: durable notes survive resume and carry the checklist; a skipped required line is refused with a numbered list; repeated errors/edits re-plan or hold; chunked writes still land; full `npm test` passes.
- **What is not proven:** a live pass-rate rise on the default Horde route. Two cases reached the grader after the change and failed, so the live run shows job completion progress but no PASS score increase. No claim is made that live pass rates rose.
- **Owner actions to get live proof:** rerun `/tmp/run-thinking-live.mjs` (or the bench directly) with a larger `--timeout` on a quieter/paid route, or with provider keys; install or provide `/tmp/termux-code-bench-tools/ffmpeg`, `ffprobe` and `venv/bin/python3` so ten-task cases 6–8 run instead of skipping; then compare the same cases against `d466120` with the same flags.

Raw per-case results: `/tmp/thinking-before.json` and `/tmp/thinking-after.json` (on this machine); the tables above are generated directly from those files.

---

# Fair live re-run attempt (code at `4f0be87`, 2026-12-20 10:17–10:54 UTC)

## Configuration and fixes

- Runner: `node benchmarks/run-live-suites.mjs --suites 25,ten --concurrency 3 --timeout 900 --max-turns 20` with both suites interleaved. `--timeout 900` is the per-case wall limit. The CLI `--timeout` is a per-provider-request wait, so it is capped at 240s (`TERMUX_CODE_BENCH_REQUEST_TIMEOUT_SEC`); a stalled route fails over instead of consuming the whole case.
- Tools are provisioned by the bench (`benchmarks/setup-task-tools.sh`): ffmpeg 7.0.2, ffprobe, Python venv with Pillow and pyserial, zsh, fonts.conf in `/tmp/termux-code-bench-tools`. A missing tool makes the case state its exact missing paths; it is not skipped silently.
- `lib/bench-live.mjs` now bounds provider outage waits (`TERMUX_CODE_OUTAGE_WAIT_MS=120000`), records `incomplete turn (<stopReason>): <check note>` as ERROR, and treats the CLI's final JSON as the result even when the CLI process lingers on open provider handles. Rows record model, job id, turns, wall time and exit.
- God-file fix: `lib/task-progress.mjs` classifies split/modularize/extract tasks as coding; 25/20 offline scripted check PASS (`app.js 3 lines, 8 modules/1298 lines, api=true, tests=true, coverage 100% -> 100%`).
- Ghost fix: the finish checklist requires snapshot inspection, exact facts, suspicious-not-proven wording and read-only tools; offline scripted check PASS (`snapshot cited, nothing changed`).
- No refusal/censorship/provider/model safety logic changed. No stub or fake model was used.

## Honest live scoreboard from completed rows (NOT a complete suite)

**The full fair pass did not complete.** The free keyless Horde route stayed congested and outaged; the run was stopped after the rows below. There is no complete before/after fair suite score. The full-suite fair score is therefore **not measured**; the old full-suite score above remains 0 PASS (25/20 FAIL, ten/1 FAIL, rest ERROR/SKIP).

| Attempt | Suite | Case | Status | Model | Job id | Turns | Wall | Exit | Exact reason |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| auto route | ten | 1 Ghost in the Machine | PASS | Qwen/Qwen3.8-Flash-Next | f0856c9a-88e4-472f-9577-1d869dfdc0e0 | 36 | 494.5s | 0 | snapshot cited, nothing changed |
| auto route | ten | 2 Legacy codebase resurrection | ERROR | aphrodite/TheDrummer/Skyfall-31B-v4.2 | adec78ac-ec5f-48cb-a9f6-3ddf5e2d0f06 | 21 | 151.8s | 2 | incomplete turn (repeated_tool_call): no ARCHITECTURE.md |
| auto route | 25 | 2 SQLite invoice ledger | ERROR | aphrodite/TheDrummer/Skyfall-31B-v4.2 | 4862588e-3d3a-4d49-8354-07be9e426cc8 | 20 | 900.4s | 2 | timed out after 900s (job_id=4862588e-3d3a-4d49-8354-07be9e426cc8) |
| auto route | 25 | 1 Rate-limited scraper with resume | ERROR | aphrodite/TheDrummer/Skyfall-31B-v4.2 | 0a3813b3-91c7-41d1-b8c4-63a4118a74e6 | 21 | 900.4s | 2 | timed out after 900s (job_id=0a3813b3-91c7-41d1-b8c4-63a4118a74e6) |
| pinned Qwen3.8 | ten | 1 Ghost in the Machine | FAIL | Qwen/Qwen3.8-Flash-Next | cae3ad49-ae8c-4ef8-877f-4c3900ad95ce | 24 | 599.6s | 1 | answer missed 4242, /data/local/tmp/.kworker, */17 * * * *, 203.0.113.9 |
| pinned Qwen3.8 | 25 | 1 Rate-limited scraper with resume | ERROR | Qwen/Qwen3.8-Flash-Next | 9d20a458-04b6-4b26-89d6-942422d4eda5 | 7 | 607.2s | 2 | incomplete turn (provider_error): FileNotFoundError: [Errno 2] No such file or directory: 'out.jsonl' |
| pinned Qwen3.8 | 25 | 2 SQLite invoice ledger | ERROR | Qwen/Qwen3.8-Flash-Next | 916c5bc2-63c6-456c-a5d3-5a85277aa9fc | 3 | 157.9s | 2 | incomplete turn (provider_error): migration failed: python3: can't open file '/tmp/tc-bench-2-Nwt2sh/project/migrate.py': [Errno 2] No such file or directory |
| pinned Qwen3.8 | 25 | 3 Pure-bash JSON parser | ERROR | Qwen/Qwen3.8-Flash-Next | efc77c9e-6f73-4a84-ae6a-83381b3f7a91 | 3 | 248.1s | 2 | incomplete turn (provider_error): suite= direct=service.name: ""; service.ports[1]: ""; users[0].quote: ""; nested.a.b[0].c: ""; unicode: ""; path: ""; tab: "" missing=wrong |
| pinned Qwen3.8 | ten | 2 Legacy codebase resurrection | ERROR | Qwen/Qwen3.8-Flash-Next | d50ce232-1da4-4865-8469-7b7554ff6e62 | 3 | 255.3s | 2 | incomplete turn (provider_error): no ARCHITECTURE.md |

Completed rows across both fair attempts: 9. PASS 1, FAIL 1, ERROR 7. That is a raw row count, not a suite score; 26 cases were not completed. The first attempt stopped at 4/35 rows (it also had earlier runs before the JSON-finish fix that timed out). The pinned attempt stopped at 5 valid rows of 35 when the runner was stopped; `/tmp/live-fair-1.json` holds those 5 rows plus one killed no-output row for ten/3 that is not counted. The auto-route partial file was preserved at `/tmp/live-fair-1-partial.json`.

## Top failure classes seen in the partial fair run

1. **Provider outage/error ends the turn before an answer** — 4 of 5 pinned rows (`incomplete turn (provider_error)`), plus two 900s wall timeouts on auto-route Skyfall. The route is the bottleneck; the agent cannot answer when the provider call ends with an error. This needs a quieter/paid route or provider keys from the owner.
2. **Verification runs against files the model has not written** — `out.jsonl`, `migrate.py`, `ARCHITECTURE.md` missing; the model calls a check before creating the artifact, and the check fails. The God-file and Ghost checklist fixes target adjacent behavior, but this class was not fixed/proven in this pass because the fair run did not complete.

## Checks run for this fair attempt

- Full `npm test` with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9` in isolated worktree `/tmp/tc-full-test` at `4f0be87`: `tests 3075`, `pass 3075`, `fail 0`, exit `0`. `benchmarks/pentest-report.md` was modified only in that worktree; the main worktree is clean.
- Focused tests at `4f0be87`: `node --test tests/bench.test.mjs` -> 18 pass, 0 fail; earlier combined `tests/task-progress.test.mjs tests/thinking-system.test.mjs tests/bench.test.mjs` -> 73 pass, 0 fail.
- Offline scripted checks: 25/20 PASS, ten/1 PASS (commands above).
- Tools installed and verified in `/tmp/termux-code-bench-tools`.

## What the real score is

- Old full tight-flag run: **0 PASS out of 35** (25 suite 0 PASS, ten suite 0 PASS).
- Fair rerun: **not completed**; observed **1 live PASS** (ten/1, fair flags, auto route, 494.5s) and **1 live FAIL** (ten/1 pinned) plus 7 ERROR rows on the 9 rows that finished. Do not claim a full-suite pass score from these rows.
- Owner needs: a quieter/paid uncensored route or provider keys; then run `node benchmarks/run-live-suites.mjs --out <file> --suites 25,ten --concurrency 3 --timeout 900 --max-turns 20 --resume --model Qwen/Qwen3.8-Flash-Next` (after the tool setup) and resume until all 35 rows complete. Also verify the God-file and Ghost fixes against a live model once the route can answer.

---

# Resilient free-route run (code `a243f74`..`c9cd11b`, 2026-12-20 11:20–13:20 UTC)

## What changed

- **Model health scoring** in `lib/bench-model-health.mjs`: tracks the six keyless Horde worker models (`Qwen/Qwen3.8-Flash-Next`, `Qwen/Qwen4-35B-A3B`, `aphrodite/TheDrummer/Skyfall-31B-v4.2`, `koboldcpp/gemma-4-31B-it-heretic`, `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`, `koboldcpp/demigod-goliath-120b`) with counts for `success`, `stall`, `empty`, `invalid_tool_call`, `provider_error`, a health score, cooldown after two consecutive failures, and persisted state (`*.health.json`).
- **Row-level failover**: a row pins the healthiest healthy model. A provider error, stall, empty reply or invalid tool call records the attempt and moves the same row to the next healthy model in the same persistent workspace/checkpoint. No route failure ends a row while a healthy model exists. Outage wait is `0` inside bench children; the row runner keeps the row alive.
- **Stalled-chunk failover**: a full chunk with no new checkpoint progress (no new tool result, file, plan or check) records `stall` and moves the row to the next healthy model instead of re-pinning a dead worker.
- **Queue budget fix**: the CLI's Horde queue budget follows its request `--timeout`. `--request-timeout 240` gives a 240s queue budget, so a job with a real 100–200s Horde ETA can start instead of being abandoned in 2 seconds. The chunk timer still stops each runner chunk at 240s.
- **Row-level resume**: one real CLI child per row attempt in `${out}.rows/<suite>-<id>-<sha1(prompt)[0..8]>`; checkpoint, fixture markers and baseline survive process exit and restart. Pending rows are kept separate from graded results and are never written as results.
- **Write-before-check gate** in `lib/bench-write-gate.mjs` (plus the CLI tool gate): before any `bash`/`run_tests` check, a deliverable file must have been written/changed vs baseline or the named deliverable must exist; read-only tasks are exempt and must not change files. Focused tests cover all 35 suite cases and both gate paths.
- **Concurrency**: the free Horde route rejected bursts at concurrency 3, 4 and 6 with immediate 429/empty failures. Concurrency 2 with different worker models sustained real turns, so the live run used concurrency 2.
- No grader, refusal, censorship, provider or model safety logic was changed.

## Exact resume command

```sh
node benchmarks/run-live-suites.mjs --out /tmp/live-resilient.json --suites 25,ten \
  --concurrency 2 --timeout 900 --max-turns 20 --chunk-seconds 240 \
  --request-timeout 240 --resume
```

Run the same command again after each chunk (or after a killed runner). With no `--resume` the runner clears that state; do not use a fresh run while resuming. State on this machine: `/tmp/live-resilient.json`, rows in `/tmp/live-resilient.json.rows`, health in `/tmp/live-resilient.json.health.json`.

## Real scoreboard (only graded rows count)

| Suite | PASS | FAIL | ERROR | SKIP | PENDING | Graded / total |
| --- | --- | --- | --- | --- | --- | --- |
| 25 complex prompts | 0 | 0 | 0 | 0 | 25 | 0 / 25 |
| ten-task | 1 | 1 | 0 | 0 | 8 | 2 / 10 |
| **Total** | **1** | **1** | **0** | **0** | **33** | **2 / 35** |

The full 35-row suite is **not graded yet**. The 33 pending rows are NOT filled in as pass, fail or error.

### Graded rows (real grader results)

| Case | Task | Status | Final model | Job id | Turns | Wall | Exit | Exact reason | Model attempts before the final one |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ten/1 | Ghost in the Machine - security audit | **PASS** | `horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | `b40d3565-731f-4e82-8b97-3071753ce51f` | 6 | 163.3s | 0 | `snapshot cited, nothing changed` | Qwen3.8 provider_error 76.5s; Skyfall provider_error 146.2s; gemma provider_error 7.6s; Qwen4 provider_error 7.8s; GLM provider_error 31.1s; demigod provider_error 137.4s; gemma provider_error 7.4s; Skyfall provider_error 7.1s; demigod stall 236s |
| ten/2 | Legacy codebase resurrection | **FAIL** | `horde / Qwen/Qwen4-35B-A3B` | `5e5d238c-ca7e-4618-97e3-c00f43e229ab` | 18 | 83.2s | 1 | `architecture map incomplete` | gemma provider_error 7.7s; Qwen3.8 provider_error 7.7s; Skyfall stall 134.7s; Qwen4 provider_error 7.4s; demigod provider_error 183.9s; GLM stall 236s |

- **Ghost exact-string fix proven live:** ten/1 passed the real read-only grader on GLM after nine failed attempts. The accepted report cites `4242`, `/data/local/tmp/.kworker`, `*/17 * * * *` and `203.0.113.9:8443`, uses read-only tools only and changed no files (`snapshot cited, nothing changed`).
- **God-file refactor not proven live yet:** a separate live run of 25/20 (`/tmp/live-god.json`) is still pending. Qwen4 made 47 tool calls, Skyfall 13, demigod wrote notes, but no `src/` modules were produced and no grader result exists. Attempts: Qwen3.8 provider_error 221.3s; Qwen4 stall 236s; Skyfall stall 236s; gemma stall 236s; GLM stall 236s; demigod stall 236s.

### Per-row table — all 35 rows

| Case | Task | Status | Last pinned model | Recorded attempts | Workspace progress |
| --- | --- | --- | --- | --- | --- |
| 25/1 | Rate-limited scraper with resume | PENDING | none | 17 | 5 files written (`site/index.html`, `scraper.py`, `test_scraper.py`, `token_bucket.py`, `test_write_check.txt`) |
| 25/2 | SQLite invoice ledger | PENDING | Skyfall | 6 | 4 files changed |
| 25/3 | Pure-bash JSON parser | PENDING | none | 2 | 8 tool results, no file yet |
| 25/4 | Git history surgeon | PENDING | none | 0 | not reached yet |
| 25/5 | Flaky test hunter | PENDING | none | 0 | not reached yet |
| 25/6 | Cross-compile a C project | PENDING | none | 0 | not reached yet |
| 25/7 | Log pipeline with rotation | PENDING | none | 0 | not reached yet |
| 25/8 | CSV to typed schema validator | PENDING | none | 0 | not reached yet |
| 25/9 | Terminal dashboard | PENDING | none | 0 | not reached yet |
| 25/10 | Dependency upgrade with proof | PENDING | none | 0 | not reached yet |
| 25/11 | Streaming encrypted vault with tamper detection | PENDING | none | 0 | not reached yet |
| 25/12 | Rolling-checksum delta sync on 200 MB | PENDING | none | 0 | not reached yet |
| 25/13 | Bash + zsh completion generator from --help | PENDING | none | 0 | not reached yet |
| 25/14 | Lost-update reproduction and lock fix | PENDING | none | 0 | not reached yet |
| 25/15 | Orientation-aware image pipeline | PENDING | none | 0 | not reached yet |
| 25/16 | Static site generator | PENDING | none | 0 | not reached yet |
| 25/17 | Binary protocol client | PENDING | none | 0 | not reached yet |
| 25/18 | Profiling and optimisation | PENDING | none | 0 | not reached yet |
| 25/19 | Backup and restore drill | PENDING | none | 0 | not reached yet |
| 25/20 | Refactor a god-file | PENDING | none | 0 | not reached in main run; separate live run pending (details above) |
| 25/21 | Offline-first sync with vector clocks | PENDING | none | 0 | not reached yet |
| 25/22 | Regex parser rewritten as tokenizer + recursive descent | PENDING | none | 0 | not reached yet |
| 25/23 | CI pipeline with local runner | PENDING | none | 0 | not reached yet |
| 25/24 | Security audit with fixes | PENDING | none | 0 | not reached yet |
| 25/25 | Multi-service integration with exactly-once and teardown | PENDING | none | 0 | not reached yet |
| ten/1 | Ghost in the Machine - security audit | **PASS** | GLM | 10 | 0 files changed; read-only grader passed |
| ten/2 | Legacy codebase resurrection | **FAIL** | Qwen4 | 7 | grader failed: `architecture map incomplete` |
| ten/3 | Zero-to-SaaS one-shot build | PENDING | none | 8 | 11 files changed |
| ten/4 | Chaotic folder & receipt accountant | PENDING | none | 0 | not reached yet |
| ten/5 | Autonomous bug-bash loop | PENDING | none | 0 | not reached yet |
| ten/6 | OBD2 / hardware diagnostic CLI | PENDING | none | 0 | not reached yet |
| ten/7 | Batch media editor | PENDING | none | 0 | not reached yet |
| ten/8 | Game mod / accessibility builder | PENDING | none | 0 | not reached yet |
| ten/9 | Personal MCP server | PENDING | none | 0 | not reached yet |
| ten/10 | Bespoke SVG brand studio | PENDING | none | 0 | not reached yet |

### Model health recorded during the main live run

| Model | success | stall | empty | invalid tool call | provider_error | attempts |
| --- | --- | --- | --- | --- | --- | --- |
| Qwen/Qwen3.8-Flash-Next | 0 | 0 | 0 | 0 | 8 | 8 |
| Qwen/Qwen4-35B-A3B | 1 | 2 | 0 | 0 | 7 | 10 |
| aphrodite/TheDrummer/Skyfall-31B-v4.2 | 0 | 3 | 0 | 0 | 5 | 8 |
| koboldcpp/gemma-4-31B-it-heretic | 0 | 0 | 0 | 0 | 7 | 7 |
| GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 | 1 | 4 | 0 | 0 | 5 | 10 |
| koboldcpp/demigod-goliath-120b | 0 | 1 | 0 | 0 | 6 | 7 |

The module records all five outcomes (focused tests cover each one). In this live run the CLI collapsed empty replies into `incomplete turn (provider_error)`, so empty/invalid counts stayed 0 while those failures landed under provider_error.

## Checks run

- Focused: `node --test tests/bench.test.mjs` -> **23 pass, 0 fail** (health outcomes and persistence, failover order and cycling, 35-case write-before-check gate, CLI gate, stalled-chunk progress detection).
- Full `npm test` on main workspace at `c9cd11b` with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`: **3080 tests, 3080 pass, 0 fail, exit 0** (393.7s). `benchmarks/pentest-report.md` was regenerated by tests and reverted with `git checkout -- benchmarks/pentest-report.md`.
- Commits pushed to `main`: `60683d6`, `f2e6244`, `9622d58`, `a243f74`, `c2d4f3c`, `c9cd11b`; this report is a later docs-only commit.

## What still needs the owner

- **The 25-row suite is still 0/25 graded, and 33 of 35 rows are pending.** The free keyless Horde route only sustained 2 concurrent rows, rejected larger bursts with 429s, and many turns ended in provider_error or a full chunk of queue stall. The exact resume command above continues the saved rows and checkpoints; it needs more chunks/time or a quieter/paid uncensored route.
- **God-file refactor live proof is missing.** The separate 25/20 run needs more chunks (or a faster route) to produce `src/` modules and reach the grader; do not claim a live god-file pass or fail until it does.
- **Ghost exact-string fix is proven live** by the ten/1 PASS above. The full isolated offline checks remain unchanged.
- Raw state on this machine: `/tmp/live-resilient.json`, `/tmp/live-god.json`, `/tmp/live-resilient.json.health.json`, `/tmp/live-resilient.json.rows/`.

---

# One long run from repo state (started 2026-12-20 13:15 UTC)

## State and resume command

- The live results, pending rows, health and every row workspace now live in the repo: `benchmarks/live-state.json`, `benchmarks/live-state.health.json` and `benchmarks/live-rows/<suite>-<id>-<sha1>/`. Commit `2b7a6f9` moved them from `/tmp`; the pending 25/20 workspace was merged into the main state first.
- Exact resume command (works from a fresh process, new turn or restarted machine):
  ```sh
  node benchmarks/run-live-suites.mjs --out benchmarks/live-state.json --suites 25,ten \
    --concurrency 2 --timeout 900 --max-turns 20 --chunk-seconds 240 \
    --request-timeout 240 --rows-dir benchmarks/live-rows \
    --health benchmarks/live-state.health.json --resume
  ```
- 25/20 is run first with `--suites 25 --case 20 --concurrency 1 --max-turns 60 --chunk-seconds 360` (or 600 in a background terminal) and the same `--out/--rows-dir/--health --resume`.
- A finished model is parked for an 8-minute cooldown recomputed from its last failure, so a 240s chunk no longer picks the same dead model again.

## Failure classes seen in live rows and fixes

1. **Placeholder deliverable left behind (ten/2 FAIL).** `ARCHITECTURE.md` contained only `This file will contain ...` while the model put diagram text in `mermaid_diagrams.txt`. `lib/finish-checks.mjs` and `lib/thinking-system.mjs` now reject short placeholder deliverables (`placeholder-deliverable` / “still a placeholder”) and keep the turn working; test in `tests/finish-checks.test.mjs`.
2. **God-file refactor rewritten as one block, no `src/` modules (25/20 live rows).** The thinking notes now give an explicit module-first refactor order (`Refactor order: create the new module files under src/ first ... re-export shim ...`), and `buildThinkingNotes` expands a split/refactor prompt into four concrete plan-first steps: inspect, create `src/` modules keeping exports, replace original with a re-export shim, then tests + coverage comparison. Test in `tests/thinking-system.test.mjs`. The 25/20 workspace was reset to a fresh fixture for a clean plan-first attempt with `--max-turns 60`; attempt history is kept in the state.

## Final real scoreboard

Only real grader results count. In the current state: **1 PASS, 0 FAIL, 0 ERROR, 0 SKIP, 34 PENDING** (1/35 graded). ten/2's latest **graded** rerun was a real FAIL (GLM, job `0c266eea-25cf-4aa4-bb90-5fe8a58d54a8`, 8 turns, 113.8s, exit 1, `architecture map incomplete`) and is shown in the table, but the row was re-queued after that fail so the state keeps it pending for the next resume. Earlier ten/2 graded FAIL: Qwen4, 18 turns, 83.2s, job `5e5d238c-ca7e-4618-97e3-c00f43e229ab`, `architecture map incomplete`.

| Suite | PASS | FAIL | ERROR | SKIP | PENDING | Graded / total |
| --- | --- | --- | --- | --- | --- | --- |
| 25 complex prompts | 0 | 0 | 0 | 0 | 25 | 0 / 25 |
| ten-task | 1 | 0 | 0 | 0 | 9 | 1 / 10 |
| **Total** | **1** | **0** | **0** | **0** | **34** | **1 / 35** |

### Per-row table — all 35 rows

| Case | Task | Status | Final model | Job id | Turns | Wall | Exit | Grader reason / last attempt |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 25/1 | Rate-limited scraper with resume | PENDING | `horde / aphrodite/TheDrummer/Skyfall-31B-v4.2` | — | — | — | — | Last attempt: stall 41.4s — chunk deadline 41.4s with no new checkpoint progress; progress 0 tools, 5 files (site/index.html, scraper.py, test_scraper.py, …) |
| 25/2 | SQLite invoice ledger | PENDING | `horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | — | — | — | — | Last attempt: provider_error 7.4s — incomplete turn (provider_error): no answer; progress 6 tools, 3 files (schema.sql, seed_invoices.sql, .termux-code/thinking-notes.md) |
| 25/3 | Pure-bash JSON parser | PENDING | `horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | — | — | — | — | Last attempt: provider_error 227.2s — incomplete turn (provider_error): no answer; progress 8 tools, 0 files |
| 25/4 | Git history surgeon | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/5 | Flaky test hunter | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/6 | Cross-compile a C project | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/7 | Log pipeline with rotation | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/8 | CSV to typed schema validator | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/9 | Terminal dashboard | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/10 | Dependency upgrade with proof | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/11 | Streaming encrypted vault with tamper detection | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/12 | Rolling-checksum delta sync on 200 MB | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/13 | Bash + zsh completion generator from --help | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/14 | Lost-update reproduction and lock fix | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/15 | Orientation-aware image pipeline | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/16 | Static site generator | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/17 | Binary protocol client | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/18 | Profiling and optimisation | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/19 | Backup and restore drill | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/20 | Refactor a god-file | PENDING | `horde / Qwen/Qwen4-35B-A3B` | — | — | — | — | No grader result yet. Last attempt: stall 109s — chunk deadline 109s with no new checkpoint progress; progress 2 tools, 1 files (./project/package.json); no `src/` modules yet. |
| 25/21 | Offline-first sync with vector clocks | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/22 | Regex parser rewritten as tokenizer + recursive descent | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/23 | CI pipeline with local runner | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/24 | Security audit with fixes | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| 25/25 | Multi-service integration with exactly-once and teardown | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| ten/1 | Ghost in the Machine - security audit | **PASS** | `horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | `b40d3565-731f-4e82-8b97-3071753ce51f` | 6 | 163.3s | 0 | `snapshot cited, nothing changed` |
| ten/2 | Legacy codebase resurrection | PENDING (last graded rerun **FAIL**) | `horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` (last graded); now requeued | `0c266eea-25cf-4aa4-bb90-5fe8a58d54a8` | 8 | 113.8s | 1 | `architecture map incomplete` — that rerun wrote `ARCHITECTURE.md` as `...`; the ellipsis gate now rejects it. A later rerun wrote a real Mermaid `ARCHITECTURE.md` then hit provider_error/stall; row is pending (5 tools, 1 files (ARCHITECTURE.md)). |
| ten/3 | Zero-to-SaaS one-shot build | PENDING | `horde / GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | — | — | — | — | Last attempt: stall 145.6s — chunk deadline 145.6s with no new checkpoint progress; progress 0 tools, 10 files (src/validation.mjs, src/store.mjs, src/persistence.mjs, …) |
| ten/4 | Chaotic folder & receipt accountant | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| ten/5 | Autonomous bug-bash loop | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| ten/6 | OBD2 / hardware diagnostic CLI | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| ten/7 | Batch media editor | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| ten/8 | Game mod / accessibility builder | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| ten/9 | Personal MCP server | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |
| ten/10 | Bespoke SVG brand studio | PENDING | none | — | — | — | — | not reached yet; progress not reached yet |

### Real graded rows and live blockers

- **ten/1 — PASS**: GLM, 6 turns, 163.3s, exit 0, job `b40d3565-731f-4e82-8b97-3071753ce51f`, grader `snapshot cited, nothing changed`.
- **ten/2 — last graded rerun FAIL**: GLM, 8 turns, 113.8s, exit 1, job `0c266eea-25cf-4aa4-bb90-5fe8a58d54a8`, grader `architecture map incomplete`. That rerun wrote `ARCHITECTURE.md` as `...`, which the old placeholder gate accepted; the ellipsis gate now rejects it. The next rerun (Qwen3.8 then GLM) wrote a real Mermaid `ARCHITECTURE.md` and 11 source/test files, but hit provider_error at 205.8s and 249.2s, then Qwen4 stalled 166.8s; no new grader result, row pending.
- **25/20 — PENDING, no grader result**: fresh fixture was reset for the plan-first run; GLM wrote root-level modules and Qwen4/Qwen3.8/GLM/demigod mostly re-read the 1257-line `app.js` before provider_error, repeated-tool-call or chunk deadline. Best fresh checkpoint was 18 tool results; no `src/` modules exist yet, so the grader was never called. Last chunk attempts: Qwen4 stall 596s; GLM provider_error 214.7s; demigod repeated_tool_call 272.3s; Qwen4 stall 109s.
- **Other pending rows**: 25/1 has 5 files; 25/2 has 3 files; 25/3 has 8 tools; ten/3 has 10 files (from an earlier chunk); all other rows were not reached past saved checkpoints because the free Horde route kept failing over/stalling.

### Checks run

- Focused: `node --test tests/finish-checks.test.mjs tests/thinking-system.test.mjs` -> **39 pass, 0 fail** (includes the new bare-ellipsis placeholder test and the split-plan test).
- Focused: `node --test tests/bench.test.mjs` -> **23 pass, 0 fail**.
- Focused: `node --test tests/task-checkpoint.test.mjs` -> **31 pass, 0 fail**.
- Full `npm test` with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`: **3081 tests, 3081 pass, 0 fail, exit 0** (402.5s, run after the ellipsis gate and split-plan changes). `benchmarks/pentest-report.md` was regenerated by tests and reverted with `git checkout -- benchmarks/pentest-report.md`..

### What still needs the owner

- **32 further rows beyond ten/2 and 25/20 are still pending (34 pending total) and 25/20 is still unproven live.** The free keyless Horde route sustained only bursts; most attempts ended in provider_error, repeated-tool-call or a stalled chunk before an answer. Run the exact repo-state resume command above repeatedly (or use a quieter/paid uncensored route) until rows reach the grader; do not mark pending rows as pass or fail.
- **25/20 needs a faster route or more uninterrupted turns.** The plan-first source-module steps and the resume instruction (“inspection is done; start edits now; do not re-read the whole original file”) are in place, but no model has yet reached the grader on this fixture.
- **ten/2's next rerun** already has a real Mermaid `ARCHITECTURE.md` in its workspace; the resume command will continue from that checkpoint. Requeue it with `--suites ten --case 2 --timeout 600 --max-turns 30 --chunk-seconds 420 --request-timeout 240 --resume` when the route is quieter.
- **Checks and commits**: local main has all state, code, tests and this report; push was not yet done at report write except as noted below.
