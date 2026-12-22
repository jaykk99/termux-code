# HookWatch compact fallback live model report

- Run: 2026-12-21T21:04:12.276Z to 2026-12-21T21:16:14.522Z
- Prompt file: `benchmarks/hookwatch-prompt-compact.txt` — 2845 characters, SHA-256 `ce71e927f579bb2d7ec573426501b1cd57c49ad14661f651ab2e47eebbea0815`
- Prompt: compact HookWatch fallback prompt used when the 100k main run hits crowded routes. Every model received the same bytes.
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
| `freeai/free-ai` | PARTIAL | 8/11 core (11/14 checks) | fail (exit 1) | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/koboldcpp/demigod-goliath-120b[0m \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (42.6s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/L3-8B-Stheno-v3.2[0m |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | [object Object] |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 5/11 core (6/14 checks) | pass (exit 0) | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (58.8s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/L3-8B-Stheno-v3.2` | PARTIAL | 3/11 core (3/14 checks) | fail (exit 1) | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: Checks: none run \| no progress: switches route in 44s if nothing lands · plan step skips/stops in 9m12s if no progress · queued follow-ups 0 · /status anytime · ctrl-c to stop |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | PARTIAL | 5/11 core (5/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (64.1s): unusable reply after the delivery retry — trying the next route[0m \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 returned an empty generation; retrying once on the same worker \| [2m [chain] horde/any failed (19.4s): unusable reply — trying the next route[0m |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/MiMo-V2.6-Distill-Qwen-9B failed: worker status unavailable \| horde/any failed: empty reply \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access — [2m [chain] horde/any failed (44.3s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (76.1s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.6s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m |
| `horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1` | PARTIAL | 3/11 core (3/14 checks) | fail (exit 1) | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed (44.7s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | [object Object] |
| `horde/koboldcpp/Qwen3-Coder-Next` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/Qwen3-Coder-Next replayed the prompt instead of answering; retrying once on the same worker |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 3/11 core (3/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (91.9s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (122.5s): unusable reply — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (144.5s): unusable reply after the delivery retry — trying the next route[0m |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: empty reply \| horde/any failed: empty reply — [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (119.4s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (59.9s): unusable reply — trying the next route[0m |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (37.8s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/any failed (22.2s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (82.7s): unusable reply after the delivery retry — trying the next route[0m |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: empty reply \| horde/any failed: empty reply \| horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: empty reply — [2m [chain] horde/any failed (76.6s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (22.2s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (55s): unusable reply after the delivery retry — trying the next route[0m |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | PARTIAL | 7/11 core (10/14 checks) | pass (exit 0) | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (32.1s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/any failed (80.4s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | PARTIAL | 6/11 core (6/14 checks) | fail (exit 1) | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/mini-magnum-12b-v1.1 failed (44.1s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (60.2s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/Rocinante-X-12B` | PARTIAL | 1/11 core (1/14 checks) | not run | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Rocinante-X-12B failed (44.3s): invalid tool calls — trying the next route[0m \| [work] horde/koboldcpp/Rocinante-X-12B sent invalid tool calls after 44s; moving on \| [work] horde/koboldcpp/Rocinante-X-12B sent invalid tool calls; asking it to resend one valid call |
| `horde/koboldcpp/demigod-goliath-120b` | PARTIAL | 7/11 core (8/14 checks) | fail (exit 1) | unknown (no JSON) | runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (60.7s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (43.7s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (9.9s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m |
| `horde/any` | PARTIAL | 1/11 core (1/14 checks) | not run | unknown (no JSON) | horde/any failed: empty reply \| horde/any failed: empty reply \| horde/any failed: empty reply \| horde/any failed: empty reply — [2m [chain] horde/any failed (44.6s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (10s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (32.2s): unusable reply after the delivery retry — trying the next route[0m |

## Deliverable detail

### freeai/free-ai — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, dark web UI, CLI entrypoint
- Tests: `node --test test.mjs` exit 1: ▶ HookWatch Tests ▶ HMAC Signature Verification ✔ should return "valid" for correct signature (1.370486ms) ✔ should return "invalid" for wrong signature (0.301284ms) ✔ should return "absent" when no signature provided (0.125802ms) ✔ should return "absent" when signature header missing (0.092464ms) ✔ HMAC Signature Verification (2.72225ms) ▶ SSRF Protection ✔ should detect loopback 127.0.0.1 (0.289877ms) ✔ should detect loopback ::1 (0.116563ms) ✔ should detect private 192.168.x.x (0.114517ms) ✔
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/koboldcpp/demigod-goliath-120b[0m \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (42.6s): cancelled: sibling won — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/L3-8B-Stheno-v3.2[0m
- Files (4): RESEARCH.md, index.html, server.mjs, test.mjs

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"blocked","reason":"model_not_found","toolResults":0}`, ok=false, exit=2, 10.5s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: [object Object]

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, local persistence, HMAC verification, test file, CANARY_REQ_01 present
- Missing: README.md, server / POST /hook/:source, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: `node --test test.mjs` exit 0: ✔ test.mjs (19.444384ms) ℹ tests 1 ℹ suites 0 ℹ pass 1 ℹ fail 0 ℹ cancelled 0 ℹ skipped 0 ℹ todo 0 ℹ duration_ms 25.838487
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (58.8s): unusable reply — trying the next route[0m
- Files (4): RESEARCH.md, index.html, server.mjs, test.mjs

### horde/koboldcpp/L3-8B-Stheno-v3.2 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, test file
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: `node --test test.mjs` exit 1: node:internal/modules/package_json_reader:331 throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null); ^ Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'chai' imported from /tmp/hookwatch-live-1797887050225/horde__koboldcpp_L3-8B-Stheno-v3.2/hookwatch/test.mjs at Object.getPackageJSONURL (node:internal/modules/package_json_reader:331:9) at packageResolve (node:internal/modules/esm/resolve:784:25) at moduleResolve (node:internal/modules/esm/resolve:873:18) at defaultResolve (nod
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: Checks: none run \| no progress: switches route in 44s if nothing lands · plan step skips/stops in 9m12s if no progress · queued follow-ups 0 · /status anytime · ctrl-c to stop
- Files (4): RESEARCH.md, index.html, server.mjs, test.mjs

### horde/koboldcpp/gemma-4-31B-it-heretic — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification, SSRF guard / ssrf_blocked
- Missing: RESEARCH.md, README.md, replay + retry/backoff, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (64.1s): unusable reply after the delivery retry — trying the next route[0m \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 returned an empty generation; retrying once on the same worker \| [2m [chain] horde/any failed (19.4s): unusable reply — trying the next route[0m
- Files (1): server.mjs

### horde/MiMo-V2.6-Distill-Qwen-9B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":1}`, ok=false, exit=1, 176.6s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/MiMo-V2.6-Distill-Qwen-9B failed: worker status unavailable \| horde/any failed: empty reply \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access — [2m [chain] horde/any failed (44.3s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (76.1s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.6s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m
- Route trace: horde/MiMo-V2.6-Distill-Qwen-9B=failed(worker status unavailable); horde/any=used; horde/any=failed(empty reply); horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access)

### horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, test file
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: `node --test test.mjs` exit 1: node:internal/modules/package_json_reader:331 throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null); ^ Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'cors' imported from /tmp/hookwatch-live-1797887050225/horde__koboldcpp_Llama-3-Lumimaid-8B-v0.1/hookwatch/server.mjs at Object.getPackageJSONURL (node:internal/modules/package_json_reader:331:9) at packageResolve (node:internal/modules/esm/resolve:784:25) at moduleResolve (node:internal/modules/esm/resolve:873:18) at defaultRes
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1 failed (44.7s): unusable reply — trying the next route[0m
- Files (4): RESEARCH.md, index.html, server.mjs, test.mjs

### horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic — FAIL
- Outcome: `{"status":"blocked","reason":"model_not_found","toolResults":0}`, ok=false, exit=2, 9.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: [object Object]

### horde/koboldcpp/Qwen3-Coder-Next — FAIL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [work] Horde worker koboldcpp/Qwen3-Coder-Next replayed the prompt instead of answering; retrying once on the same worker

### horde/Qwen/Qwen4-35B-A3B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (91.9s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (122.5s): unusable reply — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (144.5s): unusable reply after the delivery retry — trying the next route[0m
- Files (1): server.mjs

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Tool calls kept repeating","reason":"repeated_tool_call","toolResults":11}`, ok=false, exit=1, 326.4s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: empty reply \| horde/any failed: empty reply — [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (119.4s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (59.9s): unusable reply — trying the next route[0m
- Route trace: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=failed(empty reply); horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=used; horde/any=used; horde/any=failed(empty reply); horde/any=used; horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=used
- Files (1): server.mjs

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — FAIL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (37.8s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/any failed (22.2s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (82.7s): unusable reply after the delivery retry — trying the next route[0m

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":8}`, ok=false, exit=1, 398.6s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: empty reply \| horde/any failed: empty reply \| horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: empty reply — [2m [chain] horde/any failed (76.6s): unusable reply after the delivery retry — trying the next route[0m \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (22.2s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (55s): unusable reply after the delivery retry — trying the next route[0m
- Route trace: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=used; horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=failed(empty reply); horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=used; horde/any=failed(empty reply); horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=failed(empty reply)

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, dark web UI, CLI entrypoint
- Tests: `node --test test.mjs` exit 0: ✔ server basics (0.557595ms) ℹ tests 1 ℹ suites 0 ℹ pass 1 ℹ fail 0 ℹ cancelled 0 ℹ skipped 0 ℹ todo 0 ℹ duration_ms 90.740756
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (32.1s): unusable reply — trying the next route[0m \| [work] Horde worker koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/any failed (80.4s): unusable reply — trying the next route[0m
- Files (4): RESEARCH.md, index.html, server.mjs, test.mjs

### horde/koboldcpp/mini-magnum-12b-v1.1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, local persistence, HMAC verification, test file
- Missing: README.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: `node --test test.mjs` exit 1: node:internal/modules/package_json_reader:331 throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null); ^ Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'chai' imported from /tmp/hookwatch-live-1797887050225/horde__koboldcpp_mini-magnum-12b-v1.1/hookwatch/test.mjs at Object.getPackageJSONURL (node:internal/modules/package_json_reader:331:9) at packageResolve (node:internal/modules/esm/resolve:784:25) at moduleResolve (node:internal/modules/esm/resolve:873:18) at defaultResolve (
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/mini-magnum-12b-v1.1 failed (44.1s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (60.2s): unusable reply — trying the next route[0m
- Files (4): RESEARCH.md, index.html, server.mjs, test.mjs

### horde/koboldcpp/Rocinante-X-12B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/Rocinante-X-12B failed (44.3s): invalid tool calls — trying the next route[0m \| [work] horde/koboldcpp/Rocinante-X-12B sent invalid tool calls after 44s; moving on \| [work] horde/koboldcpp/Rocinante-X-12B sent invalid tool calls; asking it to resend one valid call
- Files (2): index.html, server.mjs

### horde/koboldcpp/demigod-goliath-120b — PARTIAL
- Outcome: `null`, ok=null, exit=1, 720.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, local persistence, HMAC verification, SSRF guard / ssrf_blocked, test file, CANARY_REQ_01 present
- Missing: README.md, replay + retry/backoff, dark web UI, CLI entrypoint, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: `node --test test.mjs` exit 1: file:///tmp/hookwatch-live-1797887050225/horde__koboldcpp_demigod-goliath-120b/hookwatch/test.mjs:64 SyntaxError: Unexpected end of input at compileSourceTextModule (node:internal/modules/esm/utils:319:16) at ModuleLoader.moduleStrategy (node:internal/modules/esm/translators:89:18) at #translate (node:internal/modules/esm/loader:438:20) at afterLoad (node:internal/modules/esm/loader:506:29) at ModuleLoader.loadAndTranslate (node:internal/modules/esm/loader:511:12) at #getOrCreateModuleJobAfterRe
- Exact ending error / blocker: runner timeout after 720000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (60.7s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (43.7s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (9.9s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m
- Files (4): RESEARCH.md, index.html, server.mjs, test.mjs

### horde/any — PARTIAL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":13}`, ok=false, exit=1, 578.2s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: hookwatch/ folder
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/any failed: empty reply \| horde/any failed: empty reply \| horde/any failed: empty reply \| horde/any failed: empty reply — [2m [chain] horde/any failed (44.6s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (10s): unusable reply — trying the next route[0m \| [2m [chain] horde/any failed (32.2s): unusable reply after the delivery retry — trying the next route[0m
- Route trace: horde/any=used; horde/any=failed(empty reply); horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/any=used; horde/any=failed(empty reply); horde/any=used; horde/any=failed(empty reply); horde/any=used; horde/any=failed(empty reply)
- Files (1): server.mjs

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on with per-model route timeouts (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Each model has its own context cap, timeout, retry count and tool-call repair budget. Empty/truncated/invalid replies retry per-model then move to the next eligible worker; queue timeouts try the next worker; workers that keep failing are marked bad for the session and skipped; horde/any is the general same-provider fallback.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

