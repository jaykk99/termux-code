# HookWatch 100,000-character live model report

- Run: 2026-12-21T16:33:29.003Z to 2026-12-21T16:39:29.514Z
- Prompt file: `benchmarks/hookwatch-prompt-100k.txt` — 101025 characters, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`
- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02 and CANARY_REQ_03. Every model received the same bytes.
- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, Venice guest Worker). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.
- Models started together: 17, one CLI process per model, isolated HOME and workspace, child timeout 360000 ms.
- Kilo live feed at run time: 474 model rows, 20 zero-priced/free rows, 0 uncensored free rows; keyless uncensored Kilo models added: 0.
- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.
- Venice guest GET at run time: HTTP 200 — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent.
- Main 100k run report: `benchmarks/hookwatch-model-report.md`; compact fallback report: `benchmarks/hookwatch-compact-model-report.md` (only used when routes are crowded).

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `freeai/free-ai` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) |
| `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed: auth/access — [work] Horde worker ShizukaniMini replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed (22.2s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m |
| `horde/Qwen/Qwen4-35B-A3B` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/Qwen/Qwen4-35B-A3B parked: queue too long — skipped before submit (queue too long: 7944 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/Qwen/Qwen3.8-Flash-Next parked: queue too long — skipped before submit (queue too long: 8930 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 parked: queue too long — skipped before submit (queue too long: 9977 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 parked: queue too long — skipped before submit (queue too long: 3868 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 parked: queue too long — skipped before submit (queue too long: 1888 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic parked: queue too long — skipped before submit (queue too long: 4896 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/koboldcpp/demigod-goliath-120b` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/demigod-goliath-120b parked: queue too long — skipped before submit (queue too long: 512 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/gemma-4-31B-it-heretic parked: queue too long — skipped before submit (queue too long: 7966 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/mini-magnum-12b-v1.1 parked: queue too long — skipped before submit (queue too long: 3330 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/any` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) |
| `venice-guest/deepseek-v4-1-flash-uncensored` | FAIL | 0/11 core (0/14 checks) | not run | true | venice-guest/deepseek-v4-1-flash-uncensored parked: quota/rate limit — [work] venice-guest/deepseek-v4-1-flash-uncensored rejected the call: cap reached; moving on \| [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `venice-guest/olafangensan-glm-4.7-flash-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | venice-guest/olafangensan-glm-4.7-flash-heretic failed: other — [2m [chain] venice-guest/olafangensan-glm-4.7-flash-heretic failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: olafang… — trying the next route[0m \| [work] venice-guest/olafangensan-glm-4.7-flash-heretic rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `venice-guest/venice-uncensored-1-2` | FAIL | 0/11 core (0/14 checks) | not run | true | venice-guest/venice-uncensored-1-2 failed: other — [2m [chain] venice-guest/venice-uncensored-1-2 failed (0.2s): Venice guest Worker is an old build (GET has no model list); model not supported: venice-… — trying the next route[0m \| [work] venice-guest/venice-uncensored-1-2 rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |

## Deliverable detail

### freeai/free-ai — FAIL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON)

### horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 11.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M=parked(quota/rate limit)

### horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 11.7s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS=parked(quota/rate limit)

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":2}`, ok=false, exit=1, 58.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed: auth/access — [work] Horde worker ShizukaniMini replayed the prompt instead of answering; retrying once on the same worker \| [2m [chain] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed (22.2s): Horde 403 (NoEligibleWorker): No online worker can serve this request. — trying the next route[0m
- Route trace: horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1=used; horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1=failed(auth/access)

### horde/Qwen/Qwen4-35B-A3B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/Qwen/Qwen4-35B-A3B parked: queue too long — skipped before submit (queue too long: 7944 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/Qwen/Qwen4-35B-A3B=parked(queue too long — skipped before submit (queue too long: 7944 queued jobs (limit 100)))

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/Qwen/Qwen3.8-Flash-Next parked: queue too long — skipped before submit (queue too long: 8930 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/Qwen/Qwen3.8-Flash-Next=parked(queue too long — skipped before submit (queue too long: 8930 queued jobs (limit 100)))

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.2s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 parked: queue too long — skipped before submit (queue too long: 9977 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=parked(queue too long — skipped before submit (queue too long: 9977 queued jobs (limit 100)))

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 parked: queue too long — skipped before submit (queue too long: 3868 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=parked(queue too long — skipped before submit (queue too long: 3868 queued jobs (limit 100)))

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.2s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 parked: queue too long — skipped before submit (queue too long: 1888 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=parked(queue too long — skipped before submit (queue too long: 1888 queued jobs (limit 100)))

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic parked: queue too long — skipped before submit (queue too long: 4896 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=parked(queue too long — skipped before submit (queue too long: 4896 queued jobs (limit 100)))

### horde/koboldcpp/demigod-goliath-120b — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/demigod-goliath-120b parked: queue too long — skipped before submit (queue too long: 512 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/demigod-goliath-120b=parked(queue too long — skipped before submit (queue too long: 512 queued jobs (limit 100)))

### horde/koboldcpp/gemma-4-31B-it-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/gemma-4-31B-it-heretic parked: queue too long — skipped before submit (queue too long: 7966 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/gemma-4-31B-it-heretic=parked(queue too long — skipped before submit (queue too long: 7966 queued jobs (limit 100)))

### horde/koboldcpp/mini-magnum-12b-v1.1 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/mini-magnum-12b-v1.1 parked: queue too long — skipped before submit (queue too long: 3330 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/mini-magnum-12b-v1.1=parked(queue too long — skipped before submit (queue too long: 3330 queued jobs (limit 100)))

### horde/any — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON)
- Files (1): RESEARCH.md

### venice-guest/deepseek-v4-1-flash-uncensored — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 11.4s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: venice-guest/deepseek-v4-1-flash-uncensored parked: quota/rate limit — [work] venice-guest/deepseek-v4-1-flash-uncensored rejected the call: cap reached; moving on \| [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: venice-guest/deepseek-v4-1-flash-uncensored=parked(quota/rate limit)

### venice-guest/olafangensan-glm-4.7-flash-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 10.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: venice-guest/olafangensan-glm-4.7-flash-heretic failed: other — [2m [chain] venice-guest/olafangensan-glm-4.7-flash-heretic failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: olafang… — trying the next route[0m \| [work] venice-guest/olafangensan-glm-4.7-flash-heretic rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: venice-guest/olafangensan-glm-4.7-flash-heretic=failed(other)

### venice-guest/venice-uncensored-1-2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 11.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: venice-guest/venice-uncensored-1-2 failed: other — [2m [chain] venice-guest/venice-uncensored-1-2 failed (0.2s): Venice guest Worker is an old build (GET has no model list); model not supported: venice-… — trying the next route[0m \| [work] venice-guest/venice-uncensored-1-2 rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: venice-guest/venice-uncensored-1-2=failed(other)

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde queue-too-long preflight skips (queued > 100 or eta > 60s), empty/truncated worker generations and small-worker context/tool limits are real capacity blockers. Empty/truncated generations now retry once on the same worker, then move to the next eligible worker at once, and bad workers are tried last this session.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

