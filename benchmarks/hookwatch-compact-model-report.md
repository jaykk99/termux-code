# HookWatch compact fallback live model report

- Run: 2026-12-21T19:21:57.251Z to 2026-12-21T19:33:57.704Z
- Prompt file: `benchmarks/hookwatch-prompt-compact.txt` — 2845 characters, SHA-256 `ce71e927f579bb2d7ec573426501b1cd57c49ad14661f651ab2e47eebbea0815`
- Prompt: compact HookWatch fallback prompt used when the 100k main run hits crowded routes. Every model received the same bytes.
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
| `freeai/free-ai` | PARTIAL | 9/11 core (12/14 checks) | fail (exit 1) | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/Qwen/Qwen3.8-Flash-Next[0m \| [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (31.7s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/Qwen/Qwen3.8-Flash-Next[0m |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | PARTIAL | 3/11 core (3/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (15.1s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 15s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (43.8s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (43.4s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (11.6s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] horde/any failed (21.8s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/L3-Super-Nova-RP-8B at once \| [2m [chain] horde/any failed (46.6s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (22.2s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls after 31s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | PARTIAL | 1/11 core (1/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS at once \| [work] Horde worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | [object Object] |
| `horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | [object Object] |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 6/11 core (8/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (59.1s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/Rocinante-X-12B returned an empty generation; retrying once on the same worker |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/any failed: other — [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [2m [chain] horde/any failed (240.1s): Route wait limit reached (240s) for horde/any. — trying the next route[0m |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (53.5s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m \| [work] Provider walk failed (invalid tool calls: 1; empty reply: 1; stalled: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (120.4s): unusable reply after the delivery retry — trying the next route[0m \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/L3-Super-Nova-RP-8B at once |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed (11.6s): cancelled: sibling won — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen3.8-Flash-Next failed (33.9s): cancelled: sibling won — trying the next route[0m \| [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.4s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m |
| `horde/koboldcpp/demigod-goliath-120b` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to aphrodite/TheDrummer/Skyfall-31B-v4.2 at once \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (81.5s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker |
| `horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED` | PARTIAL | 4/11 core (7/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (41.8s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | PARTIAL | 4/11 core (4/14 checks) | fail (exit 1) | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 collapsed into repeating itself; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-31B-it-heretic at once |
| `horde/any` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (21.7s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker |

## Deliverable detail

### freeai/free-ai — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, CLI entrypoint
- Tests: `node --test test.mjs` exit 1: ▶ HookWatch ✖ captures a POST /hook/:source (6.672203ms) ✖ marks HMAC valid when signature matches (2.238486ms) ✖ marks HMAC invalid when signature does not match (1.030539ms) ✖ marks HMAC absent when no header (1.018353ms) ✖ GET /events returns all events (1.220543ms) ✖ GET /events?signature=invalid returns only invalid events (0.802202ms) ✖ replay retries up to 3 times with exponential backoff (1.026518ms) ✖ replay blocks loopback target URLs (1.865289ms) ✖ HookWatch (17.264065ms) ℹ tests 8 ℹ
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/Qwen/Qwen3.8-Flash-Next[0m \| [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (31.7s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/Qwen/Qwen3.8-Flash-Next[0m
- Files (4): RESEARCH.md, index.html, server.mjs, test.mjs

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (15.1s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 15s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call
- Files (1): server.mjs

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (43.8s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (43.4s): unusable reply — trying the next route[0m
- Files (1): server.mjs

### horde/koboldcpp/gemma-4-31B-it-heretic — FAIL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (11.6s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] horde/any failed (21.8s): unusable reply — trying the next route[0m

### horde/koboldcpp/mini-magnum-12b-v1.1 — FAIL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/L3-Super-Nova-RP-8B at once \| [2m [chain] horde/any failed (46.6s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (22.2s): unusable reply — trying the next route[0m

### horde/koboldcpp/L3-Super-Nova-RP-8B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls after 31s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker
- Files (2): index.html, server.mjs

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS at once \| [work] Horde worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B replayed the prompt instead of answering; retrying once on the same worker
- Files (2): index.html, server.mjs

### horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS — FAIL
- Outcome: `{"status":"blocked","reason":"model_not_found","toolResults":0}`, ok=false, exit=2, 2.9s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: [object Object]

### horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0 — FAIL
- Outcome: `{"status":"blocked","reason":"model_not_found","toolResults":0}`, ok=false, exit=2, 2.9s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: [object Object]

### horde/Qwen/Qwen4-35B-A3B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: RESEARCH.md, README.md, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (59.1s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/Rocinante-X-12B returned an empty generation; retrying once on the same worker
- Files (2): index.html, server.mjs

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":3}`, ok=false, exit=1, 457.7s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/any failed: other — [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [2m [chain] horde/any failed (240.1s): Route wait limit reached (240s) for horde/any. — trying the next route[0m
- Route trace: horde/Qwen/Qwen3.8-Flash-Next=used; horde/any=used; horde/any=failed(other)

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (53.5s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m \| [work] Provider walk failed (invalid tool calls: 1; empty reply: 1; stalled: 1); retrying the chain in 5s (re-walk 1/2)
- Files (1): server.mjs

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — FAIL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (120.4s): unusable reply after the delivery retry — trying the next route[0m \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/L3-Super-Nova-RP-8B at once

### horde/MiMo-V2.6-Distill-Qwen-9B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed (11.6s): cancelled: sibling won — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen3.8-Flash-Next failed (33.9s): cancelled: sibling won — trying the next route[0m \| [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.4s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m
- Files (2): index.html, server.mjs

### horde/koboldcpp/demigod-goliath-120b — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to aphrodite/TheDrummer/Skyfall-31B-v4.2 at once \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (81.5s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [work] Horde worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 replayed the prompt instead of answering; retrying once on the same worker
- Files (1): server.mjs

### horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, local persistence, replay + retry/backoff, SSRF guard / ssrf_blocked, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, HMAC verification, dark web UI, CLI entrypoint, test file
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (41.8s): unusable reply — trying the next route[0m
- Files (1): server.mjs

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, test file
- Missing: RESEARCH.md, README.md, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: `node --test test.mjs test.spec.mjs` exit 1: file:///tmp/hookwatch-live-1797880916846/horde__koboldcpp_Qwen3.5-35B-A3B-heretic-v2/hookwatch/test.mjs:33 const events = fs.readFileSync('hookwatch/data/events.jsonl', 'utf8').split(' ^ SyntaxError: Invalid or unexpected token at compileSourceTextModule (node:internal/modules/esm/utils:319:16) at ModuleLoader.moduleStrategy (node:internal/modules/esm/translators:89:18) at #translate (node:internal/modules/esm/loader:438:20) at afterLoad (node:internal/modules/esm/loader:506:29) at ModuleLoader.
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 collapsed into repeating itself; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-31B-it-heretic at once
- Files (4): index.html, server.mjs, test.mjs, test.spec.mjs

### horde/any — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, local persistence, HMAC verification, replay + retry/backoff
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (21.7s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS replayed the prompt instead of answering; retrying once on the same worker
- Files (2): index.html, server.mjs

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on with per-model route timeouts (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Each model has its own context cap, timeout, retry count and tool-call repair budget. Empty/truncated/invalid replies retry per-model then move to the next eligible worker; queue timeouts try the next worker; workers that keep failing are marked bad for the session and skipped; horde/any is the general same-provider fallback.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

