# HookWatch 100,000-character live model report

- Run: 2026-12-21T18:10:09.216Z to 2026-12-21T18:16:09.652Z
- Prompt file: `benchmarks/hookwatch-prompt-100k.txt` — 101025 characters, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`
- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02 and CANARY_REQ_03. Every model received the same bytes.
- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, and the Venice guest Worker when its GET advertises the new build). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.
- Replacement: the Venice guest Worker is still the old build (GET has no model list), so its 3 dead default slots were replaced by live-verified keyless Horde uncensored models Qwen4-35B-A3B-OBLITERATED, RPBizkit-Gemma4-v2-26B-A4B and MiMo-V2.6-Distill-Qwen-9B; the Worker efficiency code was updated but not deployed.
- Models started together: 18, one CLI process per model, isolated HOME and workspace, child timeout 360000 ms.
- Kilo live feed at run time: 475 model rows, 20 zero-priced/free rows, 0 uncensored free rows; keyless uncensored Kilo models added: 0.
- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.
- Venice guest GET at run time: HTTP 200 — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent.
- Main 100k run report: `benchmarks/hookwatch-model-report.md`; compact fallback report: `benchmarks/hookwatch-compact-model-report.md` (only used when routes are crowded).

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `freeai/free-ai` | PARTIAL | 3/11 core (3/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/koboldcpp/L3-Super-Nova-RP-8B[0m \| [2m [chain] horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed (21.4s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1[0m |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/gemma-4-31B-it-heretic. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/Rocinante-X-12B` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Rocinante-X-12B failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Rocinante-X-12B. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/L3-Super-Nova-RP-8B failed: other — [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/L3-Super-Nova-RP-8B. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/L3-Super-Nova-RP-8B. — trying the next route[0m |
| `horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS` | PARTIAL | 4/11 core (6/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [work] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.… — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/Qwen/Qwen4-35B-A3B` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (89.5s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/Qwen/Qwen3.8-Flash-Next failed (102.8s): Route wait limit reached (100s) for horde/Qwen/Qwen3.8-Flash-Next. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: stalled — [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45.1s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m \| [work] Provider walk failed (stalled: 1); retrying the chain in 10s (re-walk 2/2) \| [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45.1s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: other — [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (100.1s): Route wait limit reached (100s) for horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (102.4s): Route wait limit reached (100s) for horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3. — trying the next route[0m |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (100s): Route wait limit reached (100s) for horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2. — trying the next route[0m \| [work] Provider walk failed (empty reply: 1; other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (43.8s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: empty reply \| horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: other — [work] Provider walk failed (empty reply: 1; other: 1); retrying the chain in 5s (re-walk 1/2) \| [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B collapsed into repeating itself; retrying once on the same worker \| [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-her… — trying the next route[0m |
| `horde/koboldcpp/demigod-goliath-120b` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/demigod-goliath-120b failed: other — [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/MiMo-V2.6-Distill-Qwen-9B failed: empty reply \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access — [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (39.8s): unusable reply — trying the next route[0m \| [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (40.2s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m |
| `horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed: other — [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED. — trying the next route[0m |
| `horde/any` | PARTIAL | 3/11 core (3/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: now: waiting for a free model reply · last progress 25s ago: step 12 done \| switches route if no progress for 105s · plan step skips/stops in 11m58s if no progress · queued follow-ups 0 · /status anytime · ctrl-c to stop |

## Deliverable detail

### freeai/free-ai — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, local persistence, replay + retry/backoff
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, HMAC verification, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/koboldcpp/L3-Super-Nova-RP-8B[0m \| [2m [chain] horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed (21.4s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1[0m
- Files (2): replay.js, store.js

### horde/koboldcpp/gemma-4-31B-it-heretic — FAIL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/gemma-4-31B-it-heretic. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)

### horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)
- Files (1): RESEARCH.md

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/koboldcpp/Rocinante-X-12B — FAIL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Rocinante-X-12B failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Rocinante-X-12B. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)

### horde/koboldcpp/L3-Super-Nova-RP-8B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 209.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/L3-Super-Nova-RP-8B failed: other — [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/L3-Super-Nova-RP-8B. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/L3-Super-Nova-RP-8B. — trying the next route[0m
- Route trace: horde/koboldcpp/L3-Super-Nova-RP-8B=failed(other)

### horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, SSRF guard / ssrf_blocked, CANARY_REQ_01 present, CANARY_REQ_02 present
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, dark web UI, CLI entrypoint, test file, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [work] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B replayed the prompt instead of answering; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.… — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)
- Files (1): RESEARCH.md

### horde/Qwen/Qwen4-35B-A3B — FAIL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (89.5s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/Qwen/Qwen3.8-Flash-Next failed (102.8s): Route wait limit reached (100s) for horde/Qwen/Qwen3.8-Flash-Next. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 154.7s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: stalled — [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45.1s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m \| [work] Provider walk failed (stalled: 1); retrying the chain in 10s (re-walk 2/2) \| [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45.1s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m
- Route trace: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=failed(stalled)

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":1}`, ok=false, exit=1, 288.4s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: other — [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (100.1s): Route wait limit reached (100s) for horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (102.4s): Route wait limit reached (100s) for horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3. — trying the next route[0m
- Route trace: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=failed(other)

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (100s): Route wait limit reached (100s) for horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2. — trying the next route[0m \| [work] Provider walk failed (empty reply: 1; other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (43.8s): unusable reply — trying the next route[0m
- Files (1): RESEARCH.md

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 209.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: empty reply \| horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: other — [work] Provider walk failed (empty reply: 1; other: 1); retrying the chain in 5s (re-walk 1/2) \| [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B collapsed into repeating itself; retrying once on the same worker \| [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-her… — trying the next route[0m
- Route trace: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=failed(empty reply); horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=failed(other)

### horde/koboldcpp/demigod-goliath-120b — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 209.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/demigod-goliath-120b failed: other — [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m
- Route trace: horde/koboldcpp/demigod-goliath-120b=failed(other)

### horde/MiMo-V2.6-Distill-Qwen-9B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 44.7s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/MiMo-V2.6-Distill-Qwen-9B failed: empty reply \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access — [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (39.8s): unusable reply — trying the next route[0m \| [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (40.2s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m
- Route trace: horde/MiMo-V2.6-Distill-Qwen-9B=failed(empty reply); horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access)

### horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 209.7s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed: other — [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED. — trying the next route[0m
- Route trace: horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED=failed(other)

### horde/any — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, SSRF guard / ssrf_blocked
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: now: waiting for a free model reply · last progress 25s ago: step 12 done \| switches route if no progress for 105s · plan step skips/stops in 11m58s if no progress · queued follow-ups 0 · /status anytime · ctrl-c to stop
- Files (1): RESEARCH.md

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on within the route time budget (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Empty/truncated generations retry once on the same worker, queue timeouts try the next eligible worker, then move to the next eligible worker; bad workers are tried last this session.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

