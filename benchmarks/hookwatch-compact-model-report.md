# HookWatch compact fallback live model report

- Run: 2026-12-21T18:16:39.601Z to 2026-12-21T18:22:40.064Z
- Prompt file: `benchmarks/hookwatch-prompt-compact.txt` — 2845 characters, SHA-256 `ce71e927f579bb2d7ec573426501b1cd57c49ad14661f651ab2e47eebbea0815`
- Prompt: compact HookWatch fallback prompt used when the 100k main run hits crowded routes. Every model received the same bytes.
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
| `freeai/free-ai` | PARTIAL | 7/11 core (7/14 checks) | fail (exit 1) | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.8s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (100s): race route horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 timed out after 100000ms in queue/… — trying the next route[0m |
| `horde/Qwen/Qwen4-35B-A3B` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (59.1s): unusable reply — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (43.9s): unusable reply — trying the next route[0m |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/Qwen/Qwen3.8-Flash-Next failed: other \| horde/Qwen/Qwen3.8-Flash-Next failed: empty reply \| horde/Qwen/Qwen3.8-Flash-Next failed: other — [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/Qwen/Qwen3.8-Flash-Next failed (43.7s): unusable reply — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen3.8-Flash-Next failed (100s): Route wait limit reached (100s) for horde/Qwen/Qwen3.8-Flash-Next. — trying the next route[0m |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: stalled — [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45.7s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m \| [work] Provider walk failed (stalled: 1); retrying the chain in 10s (re-walk 2/2) \| [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45.1s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: other — [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (100.1s): Route wait limit reached (100s) for horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (100.1s): Route wait limit reached (100s) for horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3. — trying the next route[0m |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (89.5s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (100s): Route wait limit reached (100s) for horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-her… — trying the next route[0m \| [work] Provider walk failed (empty reply: 1; other: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 5/11 core (5/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (31.4s): unusable reply — trying the next route[0m |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (100.2s): Route wait limit reached (100s) for horde/koboldcpp/gemma-4-31B-it-heretic. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access — [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.8s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [work] horde/koboldcpp/mini-magnum-12b-v1.1 sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde/koboldcpp/mini-magnum-12b-v1.1 failed (46.5s): unusable reply after the delivery retry — trying the next route[0m \| [work] Provider walk failed (invalid tool calls: 1; empty reply: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/L3-8B-Stheno-v3.2` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/L3-8B-Stheno-v3.2 failed: other — [2m [chain] horde/koboldcpp/L3-8B-Stheno-v3.2 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/L3-8B-Stheno-v3.2. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/L3-8B-Stheno-v3.2 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/L3-8B-Stheno-v3.2. — trying the next route[0m |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/L3-Super-Nova-RP-8B failed: other \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: empty reply \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: other — [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (44s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (100s): Route wait limit reached (100s) for horde/koboldcpp/L3-Super-Nova-RP-8B. — trying the next route[0m |
| `horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heret… — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed: other — [2m [chain] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.… — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed (100.2s): Route wait limit reached (100s) for horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.… — trying the next route[0m |
| `horde/koboldcpp/demigod-goliath-120b` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/demigod-goliath-120b failed: other — [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m |
| `horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed: other — [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (100.2s): Route wait limit reached (100s) for horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED. — trying the next route[0m |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: empty reply \| horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: other — [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (100s): Route wait limit reached (100s) for horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2. — trying the next route[0m \| [work] Provider walk failed (empty reply: 1; other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2. — trying the next route[0m |
| `horde/any` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (9.9s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 9s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |

## Deliverable detail

### freeai/free-ai — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, test file
- Missing: RESEARCH.md, README.md, dark web UI, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: `node --test test.mjs` exit 1: file:///tmp/hookwatch-live-1797876999174/freeai__free-ai/hookwatch/test.mjs:8 const DATA_DIR = join(__dirname, "test_data"); ^ ReferenceError: __dirname is not defined in ES module scope at file:///tmp/hookwatch-live-1797876999174/freeai__free-ai/hookwatch/test.mjs:8:23 at ModuleJob.run (node:internal/modules/esm/module_job:561:25) at async node:internal/modules/esm/loader:647:26 at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5) Node.js v24.22.1 ✖ test.mjs (84.04125
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.8s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m \| [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (100s): race route horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 timed out after 100000ms in queue/… — trying the next route[0m
- Files (3): index.html, server.mjs, test.mjs

### horde/Qwen/Qwen4-35B-A3B — FAIL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (59.1s): unusable reply — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen4-35B-A3B failed (43.9s): unusable reply — trying the next route[0m

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 212.6s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/Qwen/Qwen3.8-Flash-Next failed: other \| horde/Qwen/Qwen3.8-Flash-Next failed: empty reply \| horde/Qwen/Qwen3.8-Flash-Next failed: other — [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/Qwen/Qwen3.8-Flash-Next failed (43.7s): unusable reply — trying the next route[0m \| [2m [chain] horde/Qwen/Qwen3.8-Flash-Next failed (100s): Route wait limit reached (100s) for horde/Qwen/Qwen3.8-Flash-Next. — trying the next route[0m
- Route trace: horde/Qwen/Qwen3.8-Flash-Next=failed(other); horde/Qwen/Qwen3.8-Flash-Next=failed(empty reply); horde/Qwen/Qwen3.8-Flash-Next=failed(other)

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 158.4s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: stalled — [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45.7s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m \| [work] Provider walk failed (stalled: 1); retrying the chain in 10s (re-walk 2/2) \| [2m [chain] horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed (45.1s): Stalled: no token or tool progress from horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 (hord… — trying the next route[0m
- Route trace: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=failed(stalled)

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 212.9s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: other — [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (100.1s): Route wait limit reached (100s) for horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed (100.1s): Route wait limit reached (100s) for horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3. — trying the next route[0m
- Route trace: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=failed(other)

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, SSRF guard / ssrf_blocked
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (89.5s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed (100s): Route wait limit reached (100s) for horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-her… — trying the next route[0m \| [work] Provider walk failed (empty reply: 1; other: 1); retrying the chain in 5s (re-walk 1/2)
- Files (1): server.mjs

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification, SSRF guard / ssrf_blocked
- Missing: RESEARCH.md, README.md, replay + retry/backoff, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B failed (31.4s): unusable reply — trying the next route[0m
- Files (1): server.mjs

### horde/koboldcpp/gemma-4-31B-it-heretic — FAIL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/koboldcpp/gemma-4-31B-it-heretic failed (100.2s): Route wait limit reached (100s) for horde/koboldcpp/gemma-4-31B-it-heretic. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)

### horde/MiMo-V2.6-Distill-Qwen-9B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 8.1s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access — [2m [chain] horde/MiMo-V2.6-Distill-Qwen-9B failed (0.8s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m
- Route trace: horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access)

### horde/koboldcpp/mini-magnum-12b-v1.1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, SSRF guard / ssrf_blocked
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [work] horde/koboldcpp/mini-magnum-12b-v1.1 sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde/koboldcpp/mini-magnum-12b-v1.1 failed (46.5s): unusable reply after the delivery retry — trying the next route[0m \| [work] Provider walk failed (invalid tool calls: 1; empty reply: 1); retrying the chain in 5s (re-walk 1/2)
- Files (1): server.mjs

### horde/koboldcpp/L3-8B-Stheno-v3.2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":1}`, ok=false, exit=1, 254.0s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/L3-8B-Stheno-v3.2 failed: other — [2m [chain] horde/koboldcpp/L3-8B-Stheno-v3.2 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/L3-8B-Stheno-v3.2. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/L3-8B-Stheno-v3.2 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/L3-8B-Stheno-v3.2. — trying the next route[0m
- Route trace: horde/koboldcpp/L3-8B-Stheno-v3.2=used; horde/koboldcpp/L3-8B-Stheno-v3.2=failed(other)

### horde/koboldcpp/L3-Super-Nova-RP-8B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 264.7s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/L3-Super-Nova-RP-8B failed: other \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: empty reply \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: other — [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (44s): unusable reply — trying the next route[0m \| [2m [chain] horde/koboldcpp/L3-Super-Nova-RP-8B failed (100s): Route wait limit reached (100s) for horde/koboldcpp/L3-Super-Nova-RP-8B. — trying the next route[0m
- Route trace: horde/koboldcpp/L3-Super-Nova-RP-8B=used; horde/koboldcpp/L3-Super-Nova-RP-8B=failed(other); horde/koboldcpp/L3-Super-Nova-RP-8B=failed(empty reply); horde/koboldcpp/L3-Super-Nova-RP-8B=failed(other)

### horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS — FAIL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heret… — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 212.2s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed: other — [2m [chain] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.… — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed (100.2s): Route wait limit reached (100s) for horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.… — trying the next route[0m
- Route trace: horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1=failed(other)

### horde/koboldcpp/demigod-goliath-120b — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":1}`, ok=false, exit=1, 310.2s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/demigod-goliath-120b failed: other — [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/demigod-goliath-120b failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/demigod-goliath-120b. — trying the next route[0m
- Route trace: horde/koboldcpp/demigod-goliath-120b=used; horde/koboldcpp/demigod-goliath-120b=failed(other)

### horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 214.0s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed: other — [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (100.2s): Route wait limit reached (100s) for horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED. — trying the next route[0m \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED. — trying the next route[0m
- Route trace: horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED=failed(other)

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":2}`, ok=false, exit=1, 269.0s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: empty reply \| horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: other — [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (100s): Route wait limit reached (100s) for horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2. — trying the next route[0m \| [work] Provider walk failed (empty reply: 1; other: 1); retrying the chain in 5s (re-walk 1/2) \| [2m [chain] horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed (100.1s): Route wait limit reached (100s) for horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2. — trying the next route[0m
- Route trace: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=used; horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=failed(empty reply); horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=failed(other)

### horde/any — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON) — last route: [2m [chain] horde/any failed (9.9s): invalid tool calls — trying the next route[0m \| [work] horde/any sent invalid tool calls after 9s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call
- Files (1): server.mjs

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on within the route time budget (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Empty/truncated generations retry once on the same worker, queue timeouts try the next eligible worker, then move to the next eligible worker; bad workers are tried last this session.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

