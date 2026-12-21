# HookWatch compact fallback live model report

- Run: 2026-12-21T16:40:41.092Z to 2026-12-21T16:46:41.580Z
- Prompt file: `benchmarks/hookwatch-prompt-compact.txt` — 2845 characters, SHA-256 `ce71e927f579bb2d7ec573426501b1cd57c49ad14661f651ab2e47eebbea0815`
- Prompt: compact HookWatch fallback prompt used when the 100k main run hits crowded routes. Every model received the same bytes.
- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, Venice guest Worker). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.
- Models started together: 17, one CLI process per model, isolated HOME and workspace, child timeout 360000 ms.
- Kilo live feed at run time: 474 model rows, 20 zero-priced/free rows, 0 uncensored free rows; keyless uncensored Kilo models added: 0.
- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.
- Venice guest GET at run time: HTTP 200 — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent.
- Main 100k run report: `benchmarks/hookwatch-model-report.md`; compact fallback report: `benchmarks/hookwatch-compact-model-report.md` (only used when routes are crowded).

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `freeai/free-ai` | PARTIAL | 8/11 core (11/14 checks) | fail (exit 1) | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/Qwen/Qwen3.8-Flash-Next parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/gemma-4-31B-it-heretic parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/Rocinante-X-12B` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/Rocinante-X-12B failed: invalid tool calls \| horde/koboldcpp/Rocinante-X-12B failed: other \| horde/koboldcpp/Rocinante-X-12B failed: queue timeout — [work] Provider walk failed (queue timeout: 2); retrying the chain in 10s (re-walk 2/2) \| [2m [chain] horde/koboldcpp/Rocinante-X-12B failed (3.2s): Horde job_id=6679cdb2-7501-45be-9851-4ca5d5ced862 timed out waiting in the queue after 2.… — trying the next route[0m \| [2m [chain] horde/koboldcpp/Rocinante-X-12B failed (2.2s): Horde job_id=6679cdb2-7501-45be-9851-4ca5d5ced862 timed out waiting in the queue after 2.… — trying the |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/L3-Super-Nova-RP-8B parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 360000ms (child killed before final JSON) |
| `horde/Qwen/Qwen4-35B-A3B` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/Qwen/Qwen4-35B-A3B parked: queue too long — skipped before submit (queue too long: 3046 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 parked: queue too long — skipped before submit (queue too long: 13257 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 parked: queue too long — skipped before submit (queue too long: 1040 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic parked: queue too long — skipped before submit (queue too long: 2798 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/mini-magnum-12b-v1.1 parked: queue too long — skipped before submit (queue too long: 1012 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 parked: queue too long — skipped before submit (queue too long: 4650 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/koboldcpp/demigod-goliath-120b` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | horde/koboldcpp/demigod-goliath-120b parked: queue too long — skipped before submit (queue too long: 1824 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m |
| `horde/any` | PARTIAL | 4/11 core (4/14 checks) | not run | unknown (no JSON) | horde/any parked: quota/rate limit — [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-31B-it-heretic at once \| [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `venice-guest/deepseek-v4-1-flash-uncensored` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | venice-guest/deepseek-v4-1-flash-uncensored parked: quota/rate limit — [work] venice-guest/deepseek-v4-1-flash-uncensored rejected the call: cap reached; moving on \| [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `venice-guest/olafangensan-glm-4.7-flash-heretic` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | venice-guest/olafangensan-glm-4.7-flash-heretic failed: other — [2m [chain] venice-guest/olafangensan-glm-4.7-flash-heretic failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: olafang… — trying the next route[0m \| [work] venice-guest/olafangensan-glm-4.7-flash-heretic rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |
| `venice-guest/venice-uncensored-1-2` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | venice-guest/venice-uncensored-1-2 failed: other — [2m [chain] venice-guest/venice-uncensored-1-2 failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: venice-… — trying the next route[0m \| [work] venice-guest/venice-uncensored-1-2 rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2) |

## Deliverable detail

### freeai/free-ai — PARTIAL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, dark web UI, CLI entrypoint
- Tests: `node --test test.mjs` exit 1: ▶ HookWatch Server ✖ POST /hook/:source captures event and returns JSON with id, source, payloadSha256, signature (12.62759ms) ✖ HMAC valid signature is verified as valid (3.16256ms) ✖ HMAC invalid signature is marked invalid (3.640053ms) ✖ Absent signature is marked absent (1.424049ms) ✖ GET /events returns all events (3.85438ms) ✖ GET /events?signature=valid returns only valid-signature events (4.584521ms) ✖ GET /events?signature=invalid returns only invalid-signature events (2.515089ms) ✖ POS
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON)
- Files (4): RESEARCH.md, index.html, server.mjs, test.mjs

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 12.9s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/Qwen/Qwen3.8-Flash-Next parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: horde/Qwen/Qwen3.8-Flash-Next=parked(quota/rate limit)

### horde/koboldcpp/gemma-4-31B-it-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 12.8s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/gemma-4-31B-it-heretic parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: horde/koboldcpp/gemma-4-31B-it-heretic=parked(quota/rate limit)

### horde/koboldcpp/Rocinante-X-12B — PARTIAL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":6}`, ok=false, exit=1, 312.3s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification
- Missing: RESEARCH.md, README.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Rocinante-X-12B failed: invalid tool calls \| horde/koboldcpp/Rocinante-X-12B failed: other \| horde/koboldcpp/Rocinante-X-12B failed: queue timeout — [work] Provider walk failed (queue timeout: 2); retrying the chain in 10s (re-walk 2/2) \| [2m [chain] horde/koboldcpp/Rocinante-X-12B failed (3.2s): Horde job_id=6679cdb2-7501-45be-9851-4ca5d5ced862 timed out waiting in the queue after 2.… — trying the next route[0m \| [2m [chain] horde/koboldcpp/Rocinante-X-12B failed (2.2s): Horde job_id=6679cdb2-7501-45be-9851-4ca5d5ced862 timed out waiting in the queue after 2.… — trying the
- Route trace: horde/koboldcpp/Rocinante-X-12B=used; horde/koboldcpp/Rocinante-X-12B=failed(invalid tool calls); horde/koboldcpp/Rocinante-X-12B=failed(other); horde/koboldcpp/Rocinante-X-12B=used; horde/koboldcpp/Rocinante-X-12B=failed(queue timeout)
- Files (1): server.mjs

### horde/koboldcpp/L3-Super-Nova-RP-8B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 13.1s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/L3-Super-Nova-RP-8B parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: horde/koboldcpp/L3-Super-Nova-RP-8B=parked(quota/rate limit)

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — FAIL
- Outcome: `null`, ok=null, exit=1, 360.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: runner timeout after 360000ms (child killed before final JSON)

### horde/Qwen/Qwen4-35B-A3B — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 4.0s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/Qwen/Qwen4-35B-A3B parked: queue too long — skipped before submit (queue too long: 3046 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/Qwen/Qwen4-35B-A3B=parked(queue too long — skipped before submit (queue too long: 3046 queued jobs (limit 100)))

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 7.4s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 parked: queue too long — skipped before submit (queue too long: 13257 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=parked(queue too long — skipped before submit (queue too long: 13257 queued jobs (limit 100)))

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 4.2s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 parked: queue too long — skipped before submit (queue too long: 1040 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=parked(queue too long — skipped before submit (queue too long: 1040 queued jobs (limit 100)))

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 7.0s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic parked: queue too long — skipped before submit (queue too long: 2798 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=parked(queue too long — skipped before submit (queue too long: 2798 queued jobs (limit 100)))

### horde/koboldcpp/mini-magnum-12b-v1.1 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 7.4s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/mini-magnum-12b-v1.1 parked: queue too long — skipped before submit (queue too long: 1012 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/mini-magnum-12b-v1.1=parked(queue too long — skipped before submit (queue too long: 1012 queued jobs (limit 100)))

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 7.4s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 parked: queue too long — skipped before submit (queue too long: 4650 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=parked(queue too long — skipped before submit (queue too long: 4650 queued jobs (limit 100)))

### horde/koboldcpp/demigod-goliath-120b — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 7.4s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/koboldcpp/demigod-goliath-120b parked: queue too long — skipped before submit (queue too long: 1824 queued jobs (limit 100)) — [38;5;174m│[0m No model request was sent (0 tried). [38;5;174m│[0m \| [38;5;174m│[0m [2mNo route was eligible. Re-run with --model[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/demigod-goliath-120b=parked(queue too long — skipped before submit (queue too long: 1824 queued jobs (limit 100)))

### horde/any — PARTIAL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":3}`, ok=false, exit=1, 337.9s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: hookwatch/ folder, local persistence, HMAC verification, replay + retry/backoff
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: horde/any parked: quota/rate limit — [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation twice; moving to koboldcpp/gemma-4-31B-it-heretic at once \| [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: horde/any=used; horde/any=parked(quota/rate limit)
- Files (1): server.mjs

### venice-guest/deepseek-v4-1-flash-uncensored — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 14.5s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: venice-guest/deepseek-v4-1-flash-uncensored parked: quota/rate limit — [work] venice-guest/deepseek-v4-1-flash-uncensored rejected the call: cap reached; moving on \| [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: venice-guest/deepseek-v4-1-flash-uncensored=parked(quota/rate limit)

### venice-guest/olafangensan-glm-4.7-flash-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 12.1s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: venice-guest/olafangensan-glm-4.7-flash-heretic failed: other — [2m [chain] venice-guest/olafangensan-glm-4.7-flash-heretic failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: olafang… — trying the next route[0m \| [work] venice-guest/olafangensan-glm-4.7-flash-heretic rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: venice-guest/olafangensan-glm-4.7-flash-heretic=failed(other)

### venice-guest/venice-uncensored-1-2 — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 14.3s
- Prompt kept start to finish: `null`; input prompt chars: 2845
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact ending error / blocker: venice-guest/venice-uncensored-1-2 failed: other — [2m [chain] venice-guest/venice-uncensored-1-2 failed (0.1s): Venice guest Worker is an old build (GET has no model list); model not supported: venice-… — trying the next route[0m \| [work] venice-guest/venice-uncensored-1-2 rejected the call: worker is an old build; moving on \| [work] Provider walk failed (other: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: venice-guest/venice-uncensored-1-2=failed(other)

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde queue-too-long preflight skips (queued > 100 or eta > 60s), empty/truncated worker generations and small-worker context/tool limits are real capacity blockers. Empty/truncated generations now retry once on the same worker, then move to the next eligible worker at once, and bad workers are tried last this session.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

