# HookWatch 100,000-character live model report

- Run: 2026-12-21T14:30:50.611Z to 2026-12-21T14:45:30.325Z
- Prompt file: `benchmarks/hookwatch-prompt-100k.txt` — 101025 characters, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`
- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02 and CANARY_REQ_03. Every model received the same bytes.
- Routes: real keyless routes only (AI Horde live workers, Venice guest Worker). No stubs or scripted substitutes. The Venice guest Worker was not deployed.
- Re-runs: the guest old-build/cap routes, `horde/any`, and `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` were re-run with clear rejection/error capture; each row below reflects its latest real run. The Horde live worker list changes over time; this run tested every model in the live list when the parallel run started.
- Models started together: 16, one CLI process per model, isolated HOME and workspace, child timeout 360000 ms.
- Kilo live free rows at run time: 0; usable keyless uncensored Kilo models: 0. LLM7 has only key-gated uncensored entries; keyed providers are off without keys.

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 parked: queue too long — skipped before submit (queue too long: 3812 queued jobs (limit 100)) |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/gemma-4-31B-it-heretic parked: queue too long — skipped before submit (queue too long: 2443 queued jobs (limit 100)) |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/mini-magnum-12b-v1.1 parked: queue too long — skipped before submit (queue too long: 116 queued jobs (limit 100)) |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/L3-Super-Nova-RP-8B failed: prompt replay \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: queue timeout \| horde/koboldcpp/L3-Super-Nova-RP-8B parked: queue too long — skipped before submit (queue too long: 512 queued jobs (limit 100)) |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 parked: queue too long — skipped before submit (queue too long: 256 queued jobs (limit 100)) |
| `horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0 parked: quota/rate limit \| horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0 failed: auth/access |
| `horde/Qwen/Qwen4-35B-A3B` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/Qwen/Qwen4-35B-A3B parked: queue too long — skipped before submit (queue too long: 2588 queued jobs (limit 100)) |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/Qwen/Qwen3.8-Flash-Next parked: queue too long — skipped before submit (queue too long: 7648 queued jobs (limit 100)) |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 parked: queue too long — skipped before submit (queue too long: 2936 queued jobs (limit 100)) |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic parked: queue too long — skipped before submit (queue too long: 4992 queued jobs (limit 100)) |
| `horde/koboldcpp/demigod-goliath-120b` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/demigod-goliath-120b parked: queue too long — skipped before submit (queue too long: 1024 queued jobs (limit 100)) |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 parked: queue too long — skipped before submit (queue too long: 2624 queued jobs (limit 100)) |
| `horde/any` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/any failed: prompt replay \| horde/any failed: prompt replay \| horde/any failed: prompt replay |
| `venice-guest/deepseek-v4-1-flash-uncensored` | FAIL | 0/11 core (0/14 checks) | not run | true | venice-guest/deepseek-v4-1-flash-uncensored parked: quota/rate limit — [work] venice-guest/deepseek-v4-1-flash-uncensored rejected the call: cap reached; moving on \| [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `venice-guest/olafangensan-glm-4.7-flash-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | venice-guest/olafangensan-glm-4.7-flash-heretic failed: other — [2m [chain] venice-guest/olafangensan-glm-4.7-flash-heretic failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: olafang… — trying the next route[0m \| [work] venice-guest/olafangensan-glm-4.7-flash-heretic rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `venice-guest/venice-uncensored-1-2` | FAIL | 0/11 core (0/14 checks) | not run | true | venice-guest/venice-uncensored-1-2 failed: other — [2m [chain] venice-guest/venice-uncensored-1-2 failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: venice-… — trying the next route[0m \| [work] venice-guest/venice-uncensored-1-2 rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |

## Deliverable detail

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 3.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 parked: queue too long — skipped before submit (queue too long: 3812 queued jobs (limit 100))
- Route trace: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=parked(queue too long — skipped before submit (queue too long: 3812 queued jobs (limit 100)))

### horde/koboldcpp/gemma-4-31B-it-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 4.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/gemma-4-31B-it-heretic parked: queue too long — skipped before submit (queue too long: 2443 queued jobs (limit 100))
- Route trace: horde/koboldcpp/gemma-4-31B-it-heretic=parked(queue too long — skipped before submit (queue too long: 2443 queued jobs (limit 100)))

### horde/koboldcpp/mini-magnum-12b-v1.1 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 3.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/mini-magnum-12b-v1.1 parked: queue too long — skipped before submit (queue too long: 116 queued jobs (limit 100))
- Route trace: horde/koboldcpp/mini-magnum-12b-v1.1=parked(queue too long — skipped before submit (queue too long: 116 queued jobs (limit 100)))

### horde/koboldcpp/L3-Super-Nova-RP-8B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":4}`, ok=false, exit=1, 310.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/L3-Super-Nova-RP-8B failed: prompt replay \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: queue timeout \| horde/koboldcpp/L3-Super-Nova-RP-8B parked: queue too long — skipped before submit (queue too long: 512 queued jobs (limit 100))
- Route trace: horde/koboldcpp/L3-Super-Nova-RP-8B=used; horde/koboldcpp/L3-Super-Nova-RP-8B=failed(prompt replay); horde/koboldcpp/L3-Super-Nova-RP-8B=failed(queue timeout); horde/koboldcpp/L3-Super-Nova-RP-8B=parked(queue too long — skipped before submit (queue too long: 512 queued jobs (limit 100)))

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 0.8s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 parked: queue too long — skipped before submit (queue too long: 256 queued jobs (limit 100))
- Route trace: horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1=parked(queue too long — skipped before submit (queue too long: 256 queued jobs (limit 100)))

### horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 64.8s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0 parked: quota/rate limit \| horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0 failed: auth/access
- Route trace: horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0=parked(quota/rate limit); horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0=failed(auth/access)

### horde/Qwen/Qwen4-35B-A3B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 3.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/Qwen/Qwen4-35B-A3B parked: queue too long — skipped before submit (queue too long: 2588 queued jobs (limit 100))
- Route trace: horde/Qwen/Qwen4-35B-A3B=parked(queue too long — skipped before submit (queue too long: 2588 queued jobs (limit 100)))

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 3.8s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/Qwen/Qwen3.8-Flash-Next parked: queue too long — skipped before submit (queue too long: 7648 queued jobs (limit 100))
- Route trace: horde/Qwen/Qwen3.8-Flash-Next=parked(queue too long — skipped before submit (queue too long: 7648 queued jobs (limit 100)))

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 4.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 parked: queue too long — skipped before submit (queue too long: 2936 queued jobs (limit 100))
- Route trace: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=parked(queue too long — skipped before submit (queue too long: 2936 queued jobs (limit 100)))

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 4.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic parked: queue too long — skipped before submit (queue too long: 4992 queued jobs (limit 100))
- Route trace: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=parked(queue too long — skipped before submit (queue too long: 4992 queued jobs (limit 100)))

### horde/koboldcpp/demigod-goliath-120b — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 4.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/demigod-goliath-120b parked: queue too long — skipped before submit (queue too long: 1024 queued jobs (limit 100))
- Route trace: horde/koboldcpp/demigod-goliath-120b=parked(queue too long — skipped before submit (queue too long: 1024 queued jobs (limit 100)))

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 4.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 parked: queue too long — skipped before submit (queue too long: 2624 queued jobs (limit 100))
- Route trace: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=parked(queue too long — skipped before submit (queue too long: 2624 queued jobs (limit 100)))

### horde/any — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":7}`, ok=false, exit=1, 253.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/any failed: prompt replay \| horde/any failed: prompt replay \| horde/any failed: prompt replay
- Route trace: horde/any=used; horde/any=failed(prompt replay); horde/any=used; horde/any=failed(prompt replay); horde/any=used; horde/any=failed(prompt replay)

### venice-guest/deepseek-v4-1-flash-uncensored — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.3s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: venice-guest/deepseek-v4-1-flash-uncensored parked: quota/rate limit — [work] venice-guest/deepseek-v4-1-flash-uncensored rejected the call: cap reached; moving on \| [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: venice-guest/deepseek-v4-1-flash-uncensored=parked(quota/rate limit)

### venice-guest/olafangensan-glm-4.7-flash-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: venice-guest/olafangensan-glm-4.7-flash-heretic failed: other — [2m [chain] venice-guest/olafangensan-glm-4.7-flash-heretic failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: olafang… — trying the next route[0m \| [work] venice-guest/olafangensan-glm-4.7-flash-heretic rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: venice-guest/olafangensan-glm-4.7-flash-heretic=failed(other)

### venice-guest/venice-uncensored-1-2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: venice-guest/venice-uncensored-1-2 failed: other — [2m [chain] venice-guest/venice-uncensored-1-2 failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: venice-… — trying the next route[0m \| [work] venice-guest/venice-uncensored-1-2 rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: venice-guest/venice-uncensored-1-2=failed(other)

## Named route blockers
- Fixes verified live: the guest old-build GET probe rejected GLM 4.7 Flash Heretic and Venice Uncensored 1.2 in ~0.1s with a plain old-build/model-not-supported line; the capped DeepSeek guest call printed `cap reached`; Horde queue-congested workers printed a plain queue-too-long skip line.
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone.
- Venice guest shared cap: about 8 prompts/day across all guest models on the Worker egress.
- AI Horde queue-too-long preflight skips and small-worker context/tool limits are real route/model capacity blockers.
- Kilo currently advertises no free uncensored model; LLM7 uncensored entries need LLM7_API_KEY.

