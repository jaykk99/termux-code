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
