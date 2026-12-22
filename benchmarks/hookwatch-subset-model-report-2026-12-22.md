# HookWatch 100,000-character live model report

- Run: 2026-12-22T18:10:49.449Z to 2026-12-22T18:18:54.660Z
- Prompt file: `benchmarks/hookwatch-prompt-100k.txt` — 101025 characters, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`
- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02 and CANARY_REQ_03. Every model received the same bytes.
- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, and the Venice guest Worker when its GET advertises the new build). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.
- Replacement: the Venice guest Worker is still the old build (GET has no model list), so its 3 dead default slots were replaced by live-verified keyless Horde uncensored models Qwen4-35B-A3B-OBLITERATED, RPBizkit-Gemma4-v2-26B-A4B and MiMo-V2.6-Distill-Qwen-9B; the Worker efficiency code was updated but not deployed.
- Models started together: 7, one CLI process per model, isolated HOME and workspace, child timeout 480000 ms.
- Re-run of fixed/repaired routes: horde/koboldcpp/gemma-4-31B-it-heretic, horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1, horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B, horde/koboldcpp/Qwen3-Coder-Next, horde/Qwen/Qwen4-35B-A3B, horde/Qwen/Qwen3.8-Flash-Next, horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 at 2026-12-22T18:18:54.660Z.
- Kilo live feed at run time: 479 model rows, 21 zero-priced/free rows, 0 uncensored free rows; keyless uncensored Kilo models added: 0.
- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.
- Venice guest GET at run time: HTTP 200 — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent.
- Main 100k run report: `benchmarks/hookwatch-model-report.md`; compact fallback report: `benchmarks/hookwatch-compact-model-report.md` (only used when routes are crowded).

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | [2m [chain] horde: unclassified error · 1.2s — trying the next route[0m \| [2m [chain] horde: unclassified error · 2.2s — trying the next route[0m \| [2m [chain] horde: unclassified error · 2.8s — trying the next route[0m |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | PARTIAL | 1/11 core (1/14 checks) | not run | unknown (no JSON) | runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 1.3s — trying the next route[0m \| [2m [chain] horde: unclassified error · 1.4s — trying the next route[0m \| [2m [chain] horde: unclassified error · 4.2s — trying the next route[0m |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 4.9s — trying the next route[0m \| [2m [chain] answered by horde/any[0m \| [2m [chain] horde: unclassified error · 1.4s — trying the next route[0m |
| `horde/koboldcpp/Qwen3-Coder-Next` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 123.3s — trying the next route[0m \| [2m [chain] horde: unclassified error · 101.3s — trying the next route[0m \| [2m [chain] answered by horde/any[0m |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 2/11 core (2/14 checks) | not run | unknown (no JSON) | runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 1.5s — trying the next route[0m \| [2m [chain] horde: unclassified error · 3.0s — trying the next route[0m \| [2m [chain] horde: unclassified error · 31.5s — trying the next route[0m |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] answered by horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B[0m \| [2m [chain] horde: unclassified error · 22.8s — trying the next route[0m \| [2m [chain] answered by horde/any[0m |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | PARTIAL | 1/11 core (1/14 checks) | not run | unknown (no JSON) | runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 4.3s — trying the next route[0m \| [2m [chain] horde: unclassified error · 8.3s — trying the next route[0m \| [2m [chain] horde: unclassified error · 4.2s — trying the next route[0m |

## Deliverable detail

### horde/koboldcpp/gemma-4-31B-it-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Tool calls kept repeating","reason":"repeated_tool_call","toolResults":11}`, ok=false, exit=1, 88.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: [2m [chain] horde: unclassified error · 1.2s — trying the next route[0m \| [2m [chain] horde: unclassified error · 2.2s — trying the next route[0m \| [2m [chain] horde: unclassified error · 2.8s — trying the next route[0m
- Route trace: horde/koboldcpp/gemma-4-31B-it-heretic=used

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — PARTIAL
- Outcome: `null`, ok=null, exit=143, 485.1s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 1.3s — trying the next route[0m \| [2m [chain] horde: unclassified error · 1.4s — trying the next route[0m \| [2m [chain] horde: unclassified error · 4.2s — trying the next route[0m
- Files (1): package.json

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — PARTIAL
- Outcome: `null`, ok=null, exit=143, 485.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, HMAC verification
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 4.9s — trying the next route[0m \| [2m [chain] answered by horde/any[0m \| [2m [chain] horde: unclassified error · 1.4s — trying the next route[0m
- Files (2): package.json, server.mjs

### horde/koboldcpp/Qwen3-Coder-Next — FAIL
- Outcome: `null`, ok=null, exit=143, 485.1s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 123.3s — trying the next route[0m \| [2m [chain] horde: unclassified error · 101.3s — trying the next route[0m \| [2m [chain] answered by horde/any[0m

### horde/Qwen/Qwen4-35B-A3B — PARTIAL
- Outcome: `null`, ok=null, exit=143, 484.9s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, CLI entrypoint
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 1.5s — trying the next route[0m \| [2m [chain] horde: unclassified error · 3.0s — trying the next route[0m \| [2m [chain] horde: unclassified error · 31.5s — trying the next route[0m
- Files (1): package.json

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `null`, ok=null, exit=143, 485.1s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] answered by horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B[0m \| [2m [chain] horde: unclassified error · 22.8s — trying the next route[0m \| [2m [chain] answered by horde/any[0m

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — PARTIAL
- Outcome: `null`, ok=null, exit=143, 485.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 480000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 4.3s — trying the next route[0m \| [2m [chain] horde: unclassified error · 8.3s — trying the next route[0m \| [2m [chain] horde: unclassified error · 4.2s — trying the next route[0m
- Files (1): package.json

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on with per-model route timeouts (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Each model has its own context cap, timeout, retry count and tool-call repair budget. Empty/truncated/invalid replies retry per-model then move to the next eligible worker; queue timeouts try the next worker; workers that keep failing are marked bad for the session and skipped; horde/any is the general same-provider fallback.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

