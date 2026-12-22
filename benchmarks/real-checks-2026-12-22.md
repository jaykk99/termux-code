# Real keyless checks — 2026-12-22

All runs used real zero-key routes only (Free AI public endpoint and AI Horde live workers). No keys, no signup, no stubs, no scripted model, and no change to refusal/censorship/safety logic. `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9` was set to avoid any Venice guest cap use. A hard time cap was used on every check; a cap hit is reported as not complete, never as a pass.

## 1. Swarm before/after task

Task:

`Use the bash tool to run: printf 'hello swarm\n' > hello.txt; wc -l < hello.txt. Then reply with exactly DONE.`

- **Before fix (`158b7a1`, `/tmp/swarm-repro.log`):** exit 124. First action 3.1s, provider wait 217.8s, 12 route calls (4 wasted), 1 interruption. The bash step succeeded, but the finish gate stayed unverified (`Checked: 2 of 3 done, still missing verify: a check for (project files)`) and auto-continued slices until timeout killed slice 4.
- **Root cause:** the planner derived `test -s hello.txt`, but `lib/verify.mjs` did not recognize plain shell `test` checks (`test -s hello.txt`, `test -s hello.txt && wc -l < hello.txt`). Masked checks such as `test -s hello.txt || echo ok` were already rejected and stay rejected.
- **After fix (`/tmp/swarm-fix2.log`, then rechecked after the finish-contract and shell-request guards in `/tmp/swarm-fix3.log` and `/tmp/swarm-fix4.log`):** exit 0. `[verify] Local check for the changed files: test -s hello.txt`, `Running check: test -s hello.txt`, `Check passed: test -s hello.txt`, `Checked: 3 of 3 done, task complete and verified`, outcome verified. Latest run: `Time: 13s · Steps: 1 tool call · Model calls: 2`; `Provider wait: 12.7s · app: 0.6s · elapsed: 13.4s · route calls: 3 (wasted: 1) · first action: 3.3s · interruptions: 0 · false success: 0`. Answer includes `DONE`; `hello.txt` contains `hello swarm`.

## 2. Real 79-module build with partial-save resume

Workspace `/tmp/build79-live`, HOME `/tmp/build79-home`, prompt `/tmp/build79-prompt.txt` (2069 chars). Hard external cap 300s on the resumed run; the first run was stopped by SIGTERM at ~8 min (exit 143).

- **Partial-save resume worked:** `[build-state] Resuming from durable build state: 6/79 module(s) landed (95 lines) · next: src/m07.mjs · phase: planned.` and `[task] Same prompt recognized; continuing the existing task (6/79 plan items done), not restarting from zero.`
- **Result: cap hit, NOT complete.** Resumed run exit 124 at 300s. It stayed at 6/79 modules (`package.json`, `src/m01.mjs`..`src/m06.mjs`, 0 docs). Log: `Time: 4m59s · Steps: 67 tool calls · Model calls: 2`, `Provider wait: 292.7s · app: 7.1s · elapsed: 299.8s`, `Error scan: 57 errors found · 57 fixed by retry · 0 open · 0 harmless warnings`, `Not done: missing Write src/m07.mjs, Write src/m08.mjs and 72 more`. The two model calls returned Horde unclassified errors after ~128s each; the rest were held reads of landed modules. The 79/79 end line was not reached. Free Horde worker waits and weak worker quality made 79 modules impossible in the cap. The deterministic fake-model test `tests/build-state-79.test.mjs` still covers the 79/79 path; the real run does not prove 79/79.

## 3. Real scorecard tasks (8)

Runner: temporary local harness (removed after run, not committed) running real `bin/termux-code.mjs` per task in an isolated workspace with an independent file/test check. Cap 150s for the first pass; failed tasks were rerun with cap 300s, one at a time or concurrency 2. Each row is the final measured result. JSON evidence: `benchmarks/scorecard-live-results-2026-12-22.json`.

| Task | Cap | Exit / cap | Independent pass | CLI false success | First action | Elapsed | Provider wait | Interruptions | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `date_formatter` | 300s | 143 / cap hit | PASS | false | 31.5s | 300.2s | 290.4s | 1 | `format.mjs` fixed; `node --test` passed. CLI did not finish before cap (Horde worker replays and timeouts). |
| `grocery_checklist` | 150s | 143 / cap hit | PASS | false | 25.7s | 150.2s | 147.8s | 1 | Module functions and UI markers passed; CLI did not finish before cap. |
| `expense_csv` | 150s | 143 / cap hit | PASS | false | 39.3s | 150.1s | 148.7s | 1 | Exact totals and malformed rows check passed; CLI did not finish before cap. |
| `form_accessibility` | 300s | 143 / cap hit | PASS | false | 136.5s | 300.2s | 297.4s | 1 | Labels, required, focus-visible outline, alert validation present; CLI did not finish before cap. |
| `document_repo` | 300s | 143 / cap hit | FAIL | false | 33.4s | 300.1s | 296.5s | 1 | `README.md` updated, but `DOCS.md` documented hallucinated exports (`multiply`, `clamp`, `slugify`, `titleCase`) instead of the real exports. Correctly failed; CLI reported missing verify. |
| `static_page` | 300s | 143 / cap hit | FAIL | false | 82.2s | 300.1s | 234.2s | 1 | `styles.css` not kept, `index.html` still placeholder; Horde worker errors/timeouts. Correctly failed. |
| `restore_checkpoint` | 150s | 0 / no cap | PASS | false | 10.4s | 29.8s | 26.2s | 0 | README restored to original hash; CLI exited 0. |
| `large_requirements` | 150s | 143 / cap hit | FAIL | false | 92.4s | 150.2s | 149.3s | 1 | Deliverable IDs/status missing or empty (94 IDs missing) at cap. Correctly failed. |

Summary: 5/8 independent pass; 1/8 exited 0 (restore checkpoint); 0 false success. All other 7 hit the external cap while waiting on Horde workers. The failing tasks were real model/provider failures or cap hits, not false green results.

## 4. Real 100k HookWatch subset

Command: temporary copy of `benchmarks/run-hookwatch-live.mjs` with child timeout 480s and output to `/tmp` (removed after run), `--only` selecting 7 real models. Prompt: `benchmarks/hookwatch-prompt-100k.txt`, 101025 chars, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`. Full report: `benchmarks/hookwatch-subset-model-report-2026-12-22.md`; JSON: `benchmarks/hookwatch-subset-live-results-2026-12-22.json`.

| Model | Result | Deliverables | Tests | Exact ending error / blocker |
| --- | --- | --- | --- | --- |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | exit 1 after 88.6s: repeated tool calls; Horde unclassified errors |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | PARTIAL | 1/11 core (1/14 checks) | not run | runner timeout 480s; Horde unclassified errors |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 2/11 core (2/14 checks) | not run | runner timeout 480s; Horde errors and `horde/any` replies |
| `horde/koboldcpp/Qwen3-Coder-Next` | FAIL | 0/11 core (0/14 checks) | not run | runner timeout 480s; Horde unclassified errors |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 2/11 core (2/14 checks) | not run | runner timeout 480s; Horde unclassified errors |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | runner timeout 480s; Horde route errors; answered by `horde/any` |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | PARTIAL | 1/11 core (1/14 checks) | not run | runner timeout 480s; Horde unclassified errors |

Counts for the 7 models run: **0 PASS / 4 PARTIAL / 3 FAIL**. No model passed the independent HTTP smoke or exact canary checks; no test file was produced. Prompt kept was true only for the one model that emitted JSON; unknown for the cap-hit children.

Models eligible but **not run** (11): `freeai/free-ai`, `horde/koboldcpp/Cydonia-24B-v4.3-heretic-Q4_K_M`, `horde/koboldcpp/L3-8B-Stheno-v3.2`, `horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650`, `horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1`, `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`, `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2`, `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic`, `horde/koboldcpp/demigod-goliath-120b`, `horde/koboldcpp/mini-magnum-12b-v1.1`, `horde/any`. Venice guest was not used because its GET still advertises the old build. Existing full 18-model baseline in `benchmarks/hookwatch-model-report.md` remains 0 PASS / 8 PARTIAL / 10 FAIL at exact 100k.

## 5. Fixes and tests made from these runs

- `lib/verify.mjs`: recognize conservative plain shell file checks (`test -s ...`, `test -s ... && wc -l < ...`, up to 3 `test` clauses joined by `&&`), reject masked `||`, `;`, pipelines, `true`, and `..` paths; export `isLocalCheckCommand` and `plannedLocalCheck`.
- `bin/termux-code.mjs`: use the durable plan's safe local check as the verify command when no project check is found, including at finish. Guards found by full-suite runs: (1) a `DELIVERABLE:` or `SUCCESS CHECK:` prompt keeps its deterministic content finish check, so a generic planned `test -s` check cannot replace it (`tests/full-task-autocontinue.test.mjs`); (2) the planned shell check is used only when the request itself asked for a shell check (`bash tool`, `run:`, `test -e/-s/...`, `wc -l`), so a normal coding or writing task does not gain an invented `test -s` gate (`tests/popups-ratelimit.test.mjs`, `tests/task-checkpoint.test.mjs`).
- `lib/queue-race.mjs`: a racer that keeps reporting processing gets up to 4 bounded extensions of `min(timeoutMs, 60s)` instead of being cancelled while still generating; then it times out and cancels as before.
- Regression tests added in `tests/verify.test.mjs` and `tests/queue-race.test.mjs`.
- Focused suite on changed areas: 241 pass, 0 fail, exit 0.
- Full suite: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` — 3277 tests, 541 suites, 3277 pass, 0 fail, exit 0 (`/tmp/full-suite-final3.log`).
