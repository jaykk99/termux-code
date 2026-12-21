# HookWatch 100,000-character live model report

- Run: 2026-12-21T19:35:48.045Z to 2026-12-21T19:47:48.448Z
- Prompt file: `benchmarks/hookwatch-prompt-100k.txt` — 101025 characters, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`
- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02 and CANARY_REQ_03. Every model received the same bytes.
- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, and the Venice guest Worker when its GET advertises the new build). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.
- Replacement: the Venice guest Worker is still the old build (GET has no model list), so its 3 dead default slots were replaced by live-verified keyless Horde uncensored models Qwen4-35B-A3B-OBLITERATED, RPBizkit-Gemma4-v2-26B-A4B and MiMo-V2.6-Distill-Qwen-9B; the Worker efficiency code was updated but not deployed.
- Models started together: 18, one CLI process per model, isolated HOME and workspace, child timeout 720000 ms.
- Kilo live feed at run time: 476 model rows, 20 zero-priced/free rows, 0 uncensored free rows; keyless uncensored Kilo models added: 0.
- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.
- Venice guest GET at run time: HTTP 200 — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent.
- Main 100k run report: `benchmarks/hookwatch-model-report.md`; compact fallback report: `benchmarks/hookwatch-compact-model-report.md` (only used when routes are crowded).

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `freeai/free-ai` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/koboldcpp/L3-Super-Nova-RP-8B[0m \| [2m [chain] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed (21.6s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/L3-Super-Nova-RP-8B[0m |
| `horde/Qwen/Qwen3.8-Flash-Next` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: empty reply — [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B sent invalid tool calls after 6s; moving on \| [work] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic replayed the prompt instead of answering; retrying once on the same worker |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/any failed: empty reply \| horde/any failed: invalid tool calls — [work] horde/any sent invalid tool calls after 9s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker |
| `horde/koboldcpp/L3-8B-Stheno-v3.2` | PARTIAL | 3/11 core (3/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen4-35B-A3B replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic at once |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | PARTIAL | 3/11 core (6/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (46.8s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m |
| `horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed (4.7s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS[0m |
| `horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS` | PARTIAL | 3/11 core (6/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (22.2s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 22s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: invalid tool calls \| horde/any failed: auth/access \| horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: auth/access — [2m [chain] horde/any failed (22.9s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (46.8s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next rou |
| `horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (44.3s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 44s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/Qwen/Qwen4-35B-A3B failed: empty reply \| horde/any failed: invalid tool calls \| horde/any failed: empty reply — [work] horde/any sent invalid tool calls after 2s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde/any failed (13.6s): unusable reply after the delivery retry — trying the next route[0m |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: empty reply — [work] Horde worker GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 collapsed into repeating itself; retrying once on the same worker \| [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (233.6s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/L3-8B-Stheno-v3.2 replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/demigod-goliath-120b` | PARTIAL | 3/11 core (3/14 checks) | not run | true | horde/koboldcpp/demigod-goliath-120b failed: empty reply \| horde/koboldcpp/demigod-goliath-120b failed: other — [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (223.5s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (300s): Route wait limit reached (300s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 collapsed into repeating itself; retrying once on the same worker |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls after 14s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde/any failed (227.6s): unusable reply after the delivery retry — trying the next route[0m |
| `horde/any` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (21.8s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 21s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |

## Deliverable detail

### freeai/free-ai — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, replay + retry/backoff
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/koboldcpp/L3-Super-Nova-RP-8B[0m \| [2m [chain] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed (21.6s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/L3-Super-Nova-RP-8B[0m
- Files (1): index.html

### horde/Qwen/Qwen3.8-Flash-Next — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Time budget reached","reason":"budget","toolResults":3}`, ok=false, exit=1, 542.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: empty reply — [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker
- Route trace: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=used; horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=failed(empty reply); horde/any=used; horde/any=used; horde/any=used

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B sent invalid tool calls after 6s; moving on \| [work] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic replayed the prompt instead of answering; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/MiMo-V2.6-Distill-Qwen-9B — FAIL
- Outcome: `{"status":"interrupted","label":"Time budget reached","reason":"budget","toolResults":12}`, ok=false, exit=1, 542.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/any failed: empty reply \| horde/any failed: invalid tool calls — [work] horde/any sent invalid tool calls after 9s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker
- Route trace: horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/any=failed(empty reply); horde/any=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=used

### horde/koboldcpp/L3-8B-Stheno-v3.2 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source
- Missing: README.md, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen4-35B-A3B replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic at once
- Files (1): RESEARCH.md

### horde/koboldcpp/L3-Super-Nova-RP-8B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (46.8s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m
- Files (1): RESEARCH.md

### horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed (4.7s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS[0m
- Files (1): RESEARCH.md

### horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, SSRF guard / ssrf_blocked, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, dark web UI, CLI entrypoint, test file
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (22.2s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 22s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call
- Files (1): RESEARCH.md

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":3}`, ok=false, exit=1, 259.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: invalid tool calls \| horde/any failed: auth/access \| horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: auth/access — [2m [chain] horde/any failed (22.9s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (46.8s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next rou
- Route trace: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=failed(invalid tool calls); horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=used; horde/any=used; horde/any=failed(auth/access); horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=failed(auth/access)

### horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (44.3s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 44s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call
- Files (1): RESEARCH.md

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/Qwen/Qwen4-35B-A3B — PARTIAL
- Outcome: `{"status":"interrupted","label":"Tool calls kept repeating","reason":"repeated_tool_call","toolResults":12}`, ok=false, exit=1, 409.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/Qwen/Qwen4-35B-A3B failed: empty reply \| horde/any failed: invalid tool calls \| horde/any failed: empty reply — [work] horde/any sent invalid tool calls after 2s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde/any failed (13.6s): unusable reply after the delivery retry — trying the next route[0m
- Route trace: horde/Qwen/Qwen4-35B-A3B=used; horde/Qwen/Qwen4-35B-A3B=failed(empty reply); horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/Qwen/Qwen4-35B-A3B=used
- Files (1): RESEARCH.md

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker
- Files (2): RESEARCH.md, index.js

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — FAIL
- Outcome: `{"status":"blocked","label":"No implementation observed","reason":"no_implementation_evidence","toolResults":0}`, ok=false, exit=1, 593.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: empty reply — [work] Horde worker GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 collapsed into repeating itself; retrying once on the same worker \| [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (233.6s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/L3-8B-Stheno-v3.2 replayed the prompt instead of answering; retrying once on the same worker
- Route trace: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=failed(empty reply); horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/any=used; horde/any=used; horde/any=used

### horde/koboldcpp/demigod-goliath-120b — PARTIAL
- Outcome: `{"status":"blocked","label":"Simulation markers remain in changed files","reason":"simulation_unresolved","toolResults":4}`, ok=false, exit=1, 714.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, README.md
- Missing: server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/demigod-goliath-120b failed: empty reply \| horde/koboldcpp/demigod-goliath-120b failed: other — [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (223.5s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (300s): Route wait limit reached (300s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 collapsed into repeating itself; retrying once on the same worker
- Route trace: horde/koboldcpp/demigod-goliath-120b=failed(empty reply); horde/koboldcpp/demigod-goliath-120b=failed(other); horde/any=used; horde/any=used; horde/any=used; horde/any=used
- Files (2): README.md, RESEARCH.md

### horde/koboldcpp/gemma-4-31B-it-heretic — FAIL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls after 14s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde/any failed (227.6s): unusable reply after the delivery retry — trying the next route[0m

### horde/any — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (21.8s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 21s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call
- Files (1): RESEARCH.md

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on with per-model route timeouts (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Each model has its own context cap, timeout, retry count and tool-call repair budget. Empty/truncated/invalid replies retry per-model then move to the next eligible worker; queue timeouts try the next worker; workers that keep failing are marked bad for the session and skipped; horde/any is the general same-provider fallback.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

