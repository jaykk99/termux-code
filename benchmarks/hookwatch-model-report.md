# HookWatch 100,000-character live model report

- Run: 2026-12-21T20:51:32.421Z to 2026-12-21T21:03:32.825Z
- Prompt file: `benchmarks/hookwatch-prompt-100k.txt` — 101025 characters, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`
- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02 and CANARY_REQ_03. Every model received the same bytes.
- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, and the Venice guest Worker when its GET advertises the new build). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.
- Replacement: the Venice guest Worker is still the old build (GET has no model list), so its 3 dead default slots were replaced by live-verified keyless Horde uncensored models Qwen4-35B-A3B-OBLITERATED, RPBizkit-Gemma4-v2-26B-A4B and MiMo-V2.6-Distill-Qwen-9B; the Worker efficiency code was updated but not deployed.
- Models started together: 18, one CLI process per model, isolated HOME and workspace, child timeout 720000 ms.
- Kilo live feed at run time: 478 model rows, 20 zero-priced/free rows, 0 uncensored free rows; keyless uncensored Kilo models added: 0.
- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.
- Venice guest GET at run time: HTTP 200 — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent.
- Main 100k run report: `benchmarks/hookwatch-model-report.md`; compact fallback report: `benchmarks/hookwatch-compact-model-report.md` (only used when routes are crowded).

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `freeai/free-ai` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed (51.9s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (5.6s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/Qwen/Qwen3.8-Flash-Next[0m |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 3/11 core (3/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Queued on Horde for horde/Qwen/Qwen4-35B-A3B; queue budget 3m00s \| [2m [horde] job_id=aecf33e5-72e9-47d7-bee7-9a8005439390 submitted on horde/Qwen/Qwen4-35B-A3B[0m |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/Qwen/Qwen3.8-Flash-Next failed: empty reply \| horde/any failed: empty reply \| horde/any failed: empty reply — [2m [chain] horde/any failed (143.5s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (32.2s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (63.9s): unusable reply after the delivery retry — trying the next route[0m |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (22.2s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 22s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |
| `horde/koboldcpp/L3-8B-Stheno-v3.2` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/L3-8B-Stheno-v3.2 failed (173.6s): invalid tool calls — trying the next route[0m \| [work] horde/koboldcpp/L3-8B-Stheno-v3.2 sent invalid tool calls after 2m53s; moving on \| [work] horde/koboldcpp/L3-8B-Stheno-v3.2 sent invalid tool calls; asking it to resend one valid call |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (21.8s): unusable reply — trying the next route[0m \| [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.5s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m |
| `horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed: stalled — [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/RPBizkit-Gemma4-v2-26B-A4B at once \| [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| now: retrying the same step: that worker sent back nothing usable, retrying once on it · last progress 1m01s ago: step 8 done \| [work] Horde worker koboldcpp/gemma-4-31B-it-heretic replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (36.9s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (31.5s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (59.7s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (119.9s): unusable reply after the delivery retry — trying the next route[0m \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-31B-it-heretic at once \| [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (16.1s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic[0m |
| `horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic` | PARTIAL | 3/11 core (3/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic sent invalid tool calls after 34s; moving on \| [work] horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS` | PARTIAL | 3/11 core (6/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-31B-it-heretic replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/L3-8B-Stheno-v3.2 replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/Qwen3-Coder-Next` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-31B-it-heretic at once \| [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 collapsed into repeating itself; retrying once on the same worker |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | PARTIAL | 3/11 core (3/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (137.2s): invalid tool calls — trying the next route[0m \| [work] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 sent invalid tool calls after 2m17s; moving on \| [work] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 sent invalid tool calls; asking it to resend one valid call |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: Checks: none run \| no progress: switches route in 0s if nothing lands · plan step skips/stops in 9m43s if no progress · queued follow-ups 0 · /status anytime · ctrl-c to stop |
| `horde/koboldcpp/demigod-goliath-120b` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/koboldcpp/demigod-goliath-120b failed: invalid tool calls \| horde/any failed: auth/access \| horde/koboldcpp/demigod-goliath-120b failed: auth/access — [work] Horde worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/any failed (71.7s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (10.2s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m |
| `horde/any` | PARTIAL | 2/11 core (2/14 checks) | not run | true | blocked: prompt read loop repeated (invented path or off-contract section); stopped instead of looping — first not-done item: Run the tests and smoke check named by the request; fix failures before the final report. \| Time: 2m13s · Steps: 8 tool calls · Model calls: 8 |

## Deliverable detail

### freeai/free-ai — FAIL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed (51.9s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (5.6s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/Qwen/Qwen3.8-Flash-Next[0m

### horde/Qwen/Qwen4-35B-A3B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, HMAC verification
- Missing: README.md, server / POST /hook/:source, local persistence, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Queued on Horde for horde/Qwen/Qwen4-35B-A3B; queue budget 3m00s \| [2m [horde] job_id=aecf33e5-72e9-47d7-bee7-9a8005439390 submitted on horde/Qwen/Qwen4-35B-A3B[0m
- Files (1): RESEARCH.md

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":6}`, ok=false, exit=1, 480.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/Qwen/Qwen3.8-Flash-Next failed: empty reply \| horde/any failed: empty reply \| horde/any failed: empty reply — [2m [chain] horde/any failed (143.5s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (32.2s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (63.9s): unusable reply after the delivery retry — trying the next route[0m
- Route trace: horde/Qwen/Qwen3.8-Flash-Next=failed(empty reply); horde/Qwen/Qwen3.8-Flash-Next=used; horde/any=failed(empty reply); horde/any=used; horde/any=failed(empty reply)

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (22.2s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 22s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call
- Files (1): RESEARCH.md

### horde/koboldcpp/L3-8B-Stheno-v3.2 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/L3-8B-Stheno-v3.2 failed (173.6s): invalid tool calls — trying the next route[0m \| [work] horde/koboldcpp/L3-8B-Stheno-v3.2 sent invalid tool calls after 2m53s; moving on \| [work] horde/koboldcpp/L3-8B-Stheno-v3.2 sent invalid tool calls; asking it to resend one valid call
- Files (1): RESEARCH.md

### horde/koboldcpp/L3-Super-Nova-RP-8B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (21.8s): unusable reply — trying the next route[0m \| [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.5s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m
- Files (1): RESEARCH.md

### horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Tool calls kept repeating","reason":"repeated_tool_call","toolResults":9}`, ok=false, exit=1, 663.4s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed: stalled — [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/RPBizkit-Gemma4-v2-26B-A4B at once \| [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic replayed the prompt instead of answering; retrying once on the same worker
- Route trace: horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1=used; horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1=failed(stalled); horde/any=used; horde/any=used
- Files (1): RESEARCH.md

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| now: retrying the same step: that worker sent back nothing usable, retrying once on it · last progress 1m01s ago: step 8 done \| [work] Horde worker koboldcpp/gemma-4-31B-it-heretic replayed the prompt instead of answering; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (36.9s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (31.5s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/koboldcpp/gemma-4-31B-it-heretic — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (59.7s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (119.9s): unusable reply after the delivery retry — trying the next route[0m \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/MiMo-V2.6-Distill-Qwen-9B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-31B-it-heretic at once \| [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (16.1s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic[0m
- Files (1): RESEARCH.md

### horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source
- Missing: README.md, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic sent invalid tool calls after 34s; moving on \| [work] horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic replayed the prompt instead of answering; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-31B-it-heretic replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/L3-8B-Stheno-v3.2 replayed the prompt instead of answering; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/koboldcpp/Qwen3-Coder-Next — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-31B-it-heretic at once \| [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 collapsed into repeating itself; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, local persistence
- Missing: README.md, server / POST /hook/:source, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (137.2s): invalid tool calls — trying the next route[0m \| [work] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 sent invalid tool calls after 2m17s; moving on \| [work] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 sent invalid tool calls; asking it to resend one valid call
- Files (1): RESEARCH.md

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — FAIL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: Checks: none run \| no progress: switches route in 0s if nothing lands · plan step skips/stops in 9m43s if no progress · queued follow-ups 0 · /status anytime · ctrl-c to stop

### horde/koboldcpp/demigod-goliath-120b — PARTIAL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":13}`, ok=false, exit=1, 626.7s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/demigod-goliath-120b failed: invalid tool calls \| horde/any failed: auth/access \| horde/koboldcpp/demigod-goliath-120b failed: auth/access — [work] Horde worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/any failed (71.7s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (10.2s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m
- Route trace: horde/koboldcpp/demigod-goliath-120b=used; horde/koboldcpp/demigod-goliath-120b=failed(invalid tool calls); horde/koboldcpp/demigod-goliath-120b=used; horde/any=used; horde/any=failed(auth/access); horde/koboldcpp/demigod-goliath-120b=failed(auth/access)
- Files (1): RESEARCH.md

### horde/any — PARTIAL
- Outcome: `{"status":"interrupted","label":"Tool calls kept repeating","reason":"repeated_tool_call","toolResults":8}`, ok=false, exit=1, 136.2s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: blocked: prompt read loop repeated (invented path or off-contract section); stopped instead of looping — first not-done item: Run the tests and smoke check named by the request; fix failures before the final report. \| Time: 2m13s · Steps: 8 tool calls · Model calls: 8
- Route trace: horde/any=used
- Files (1): RESEARCH.md

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on with per-model route timeouts (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Each model has its own context cap, timeout, retry count and tool-call repair budget. Empty/truncated/invalid replies retry per-model then move to the next eligible worker; queue timeouts try the next worker; workers that keep failing are marked bad for the session and skipped; horde/any is the general same-provider fallback.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

