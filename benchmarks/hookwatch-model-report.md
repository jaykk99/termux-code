# HookWatch 100,000-character live model report

- Run: 2026-12-22T02:32:22.902Z to 2026-12-22T10:45:48.745Z
- Prompt file: `benchmarks/hookwatch-prompt-100k.txt` — 101025 characters, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`
- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02 and CANARY_REQ_03. Every model received the same bytes.
- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, and the Venice guest Worker when its GET advertises the new build). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.
- Replacement: the Venice guest Worker is still the old build (GET has no model list), so its 3 dead default slots were replaced by live-verified keyless Horde uncensored models Qwen4-35B-A3B-OBLITERATED, RPBizkit-Gemma4-v2-26B-A4B and MiMo-V2.6-Distill-Qwen-9B; the Worker efficiency code was updated but not deployed.
- Models started together: 18, one CLI process per model, isolated HOME and workspace, child timeout 1800000 ms.
- Re-run of fixed/repaired routes: horde/koboldcpp/Qwen3-Coder-Next at 2026-12-22T10:45:48.745Z.
- Kilo live feed at run time: 480 model rows, 20 zero-priced/free rows, 0 uncensored free rows; keyless uncensored Kilo models added: 0.
- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.
- Venice guest GET at run time: HTTP 200 — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent.
- Main 100k run report: `benchmarks/hookwatch-model-report.md`; compact fallback report: `benchmarks/hookwatch-compact-model-report.md` (only used when routes are crowded).

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `freeai/free-ai` | FAIL | 0/11 core (0/14 checks) | not run | true | freeai/free-ai parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2) |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | PARTIAL | 3/11 core (3/14 checks) | not run | true | horde/koboldcpp/gemma-4-31B-it-heretic failed: other \| horde/any failed: other \| horde/any failed: other \| horde/koboldcpp/gemma-4-31B-it-heretic failed: other — [2m [chain] horde: auth/access (HTTP 403) · 0.9s — trying the next route[0m \| [2m [chain] freeai: empty reply · 4.5s — trying the next route[0m \| [2m [chain] freeai: empty reply · 10.0s — trying the next route[0m |
| `horde/koboldcpp/Rocinante-X-12B` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/Rocinante-X-12B failed: invalid tool calls \| horde/koboldcpp/Rocinante-X-12B failed: empty reply — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md |
| `horde/koboldcpp/Qwen3-Coder-Next` | PARTIAL | 1/11 core (1/14 checks) | not run | true | horde/koboldcpp/Qwen3-Coder-Next failed: other \| horde/any failed: other \| horde/any failed: other \| horde/koboldcpp/Qwen3-Coder-Next failed: other — [2m [chain] horde: unclassified error · 120.3s — trying the next route[0m \| [38;5;174m│[0m [2m[fail] horde/any 43675ms — horde: unclassified[0m [38;5;174m│[0m \| [38;5;174m│[0m [2m120296ms — horde: unclassified error[0m [38;5;174m│[0m |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | PARTIAL | 6/11 core (9/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, h |
| `horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 failed: auth/access \| horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 failed: auth/access \| horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 failed: auth/access \| horde/any failed: invalid tool calls — [2m [chain] horde: invalid tool calls · 31.5s — trying the next route[0m \| [work] horde/any sent invalid tool calls after 31s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: empty reply — [2m [chain] horde: unclassified error · 41.3s — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m |
| `horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/any failed: empty reply \| horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic failed: auth/access \| freeai/free-ai failed: rate limited \| freeai/free-ai failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwat |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed: invalid tool calls — [2m [chain] horde: invalid tool calls · 43.5s — trying the next route[0m \| [work] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 sent invalid tool calls after 43s; moving on \| [work] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 sent invalid tool calls; asking it to resend one valid call |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 3/11 core (3/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls — [2m [chain] horde: invalid tool calls · 15.3s — trying the next route[0m \| [work] horde/any sent invalid tool calls after 15s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: invalid tool calls \| horde/any failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write ev |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | - Outcome: Provider wait limit reached \| Stopped: provider wait limit reached \| blocked: provider wait limit reached (outage exhausted) — first not-done item: Write hookwatch/RESEARCH.md first: new file under ./hookwatch/ with real content, using [NEEDED EXCERPTS] and the outline; do not read the prompt first. |
| `horde/koboldcpp/demigod-goliath-120b` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | FAIL | 0/11 core (0/14 checks) | not run | true | [2m [chain] horde: auth/access (HTTP 403) · 0.5s — trying the next route[0m \| [2m [chain] horde: unclassified error · 91.2s — trying the next route[0m \| [2m [chain] answered by freeai/free-ai[0m |
| `horde/any` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls — [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] answered by horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1[0m \| [2m [chain] answered by freeai/free-ai[0m |

## Deliverable detail

### freeai/free-ai — FAIL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":0}`, ok=false, exit=1, 6.3s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: freeai/free-ai parked: quota/rate limit — [work] Provider walk failed (quota/rate limit: 1); retrying the chain in 5s (re-walk 1/2)
- Route trace: freeai/free-ai=parked(quota/rate limit)

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 135.3s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho

### horde/koboldcpp/gemma-4-31B-it-heretic — PARTIAL
- Outcome: `{"status":"interrupted","label":"Time budget reached","reason":"budget","toolResults":110}`, ok=false, exit=1, 900.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, CLI entrypoint
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/gemma-4-31B-it-heretic failed: other \| horde/any failed: other \| horde/any failed: other \| horde/koboldcpp/gemma-4-31B-it-heretic failed: other — [2m [chain] horde: auth/access (HTTP 403) · 0.9s — trying the next route[0m \| [2m [chain] freeai: empty reply · 4.5s — trying the next route[0m \| [2m [chain] freeai: empty reply · 10.0s — trying the next route[0m
- Route trace: horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=failed(other); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/koboldcpp/gemma-4-31B-it-heretic=failed(other); horde/any=used
- Files (3): RESEARCH.md, index.html, package.json

### horde/koboldcpp/Rocinante-X-12B — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 145.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/Rocinante-X-12B failed: invalid tool calls \| horde/koboldcpp/Rocinante-X-12B failed: empty reply — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md
- Route trace: horde/koboldcpp/Rocinante-X-12B=failed(invalid tool calls); horde/koboldcpp/Rocinante-X-12B=failed(empty reply)

### horde/koboldcpp/Qwen3-Coder-Next — PARTIAL
- Outcome: `{"status":"interrupted","label":"Model provider failed","reason":"provider_error","toolResults":3}`, ok=false, exit=1, 497.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder
- Missing: RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/Qwen3-Coder-Next failed: other \| horde/any failed: other \| horde/any failed: other \| horde/koboldcpp/Qwen3-Coder-Next failed: other — [2m [chain] horde: unclassified error · 120.3s — trying the next route[0m \| [38;5;174m│[0m [2m[fail] horde/any 43675ms — horde: unclassified[0m [38;5;174m│[0m \| [38;5;174m│[0m [2m120296ms — horde: unclassified error[0m [38;5;174m│[0m
- Route trace: horde/koboldcpp/Qwen3-Coder-Next=failed(other); horde/any=used; horde/koboldcpp/Qwen3-Coder-Next=failed(other); horde/any=used; horde/any=failed(other); horde/koboldcpp/Qwen3-Coder-Next=used; horde/any=failed(other); horde/koboldcpp/Qwen3-Coder-Next=failed(other)
- Files (1): package.json

### horde/MiMo-V2.6-Distill-Qwen-9B — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":28}`, ok=false, exit=1, 852.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, dark web UI, CLI entrypoint, test file
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, h
- Route trace: horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); freeai/free-ai=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=failed(invalid tool calls); horde/any=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access)
- Files (3): RESEARCH.md, index.html, package.json

### horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Time budget reached","reason":"budget","toolResults":26}`, ok=false, exit=1, 903.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 failed: auth/access \| horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 failed: auth/access \| horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 failed: auth/access \| horde/any failed: invalid tool calls — [2m [chain] horde: invalid tool calls · 31.5s — trying the next route[0m \| [work] horde/any sent invalid tool calls after 31s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call
- Route trace: horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650=failed(auth/access); freeai/free-ai=failed(rate limited); freeai/free-ai=used; horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650=used; horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650=failed(auth/access); horde/any=failed(invalid tool calls)
- Files (3): RESEARCH.md, index.html, package.json

### horde/koboldcpp/L3-Super-Nova-RP-8B — PARTIAL
- Outcome: `{"status":"blocked","label":"Finish check failed: a named deliverable is missing or invalid","reason":"finish_check_failed","toolResults":30}`, ok=false, exit=1, 741.7s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/any failed: empty reply — [2m [chain] horde: unclassified error · 41.3s — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m
- Route trace: horde/any=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/koboldcpp/L3-Super-Nova-RP-8B=used
- Files (1): RESEARCH.md

### horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":3}`, ok=false, exit=1, 270.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: empty reply \| horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic failed: auth/access \| freeai/free-ai failed: rate limited \| freeai/free-ai failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwat
- Route trace: horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic=used; horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic=failed(invalid tool calls); horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic=failed(auth/access); horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic=failed(auth/access); freeai/free-ai=failed(rate limited); freeai/free-ai=failed(empty reply)
- Files (1): RESEARCH.md

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Tool calls kept repeating","reason":"repeated_tool_call","toolResults":49}`, ok=false, exit=1, 773.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed: invalid tool calls — [2m [chain] horde: invalid tool calls · 43.5s — trying the next route[0m \| [work] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 sent invalid tool calls after 43s; moving on \| [work] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 sent invalid tool calls; asking it to resend one valid call
- Route trace: horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1=used; horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1=failed(invalid tool calls); horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1=used
- Files (4): RESEARCH.md, index.html, package.json, server.mjs

### horde/Qwen/Qwen4-35B-A3B — PARTIAL
- Outcome: `{"status":"interrupted","label":"Time budget reached","reason":"budget","toolResults":13}`, ok=false, exit=1, 903.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, CLI entrypoint
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls — [2m [chain] horde: invalid tool calls · 15.3s — trying the next route[0m \| [work] horde/any sent invalid tool calls after 15s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call
- Route trace: horde/Qwen/Qwen4-35B-A3B=failed(invalid tool calls); horde/Qwen/Qwen4-35B-A3B=used; horde/any=failed(invalid tool calls); horde/any=used; horde/Qwen/Qwen4-35B-A3B=used; horde/Qwen/Qwen4-35B-A3B=failed(invalid tool calls); horde/Qwen/Qwen4-35B-A3B=failed(empty reply); horde/any=failed(invalid tool calls); horde/any=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=failed(invalid tool calls)
- Files (3): RESEARCH.md, index.html, package.json

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 139.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 131.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":15}`, ok=false, exit=1, 523.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: invalid tool calls \| horde/any failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write ev
- Route trace: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=failed(invalid tool calls); horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/any=used; horde/any=failed(invalid tool calls)
- Files (2): RESEARCH.md, package.json

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 419.3s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: - Outcome: Provider wait limit reached \| Stopped: provider wait limit reached \| blocked: provider wait limit reached (outage exhausted) — first not-done item: Write hookwatch/RESEARCH.md first: new file under ./hookwatch/ with real content, using [NEEDED EXCERPTS] and the outline; do not read the prompt first.
- Route trace: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=used

### horde/koboldcpp/demigod-goliath-120b — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 246.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho
- Route trace: horde/koboldcpp/demigod-goliath-120b=used

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — FAIL
- Outcome: `{"status":"interrupted","label":"Tool calls kept repeating","reason":"repeated_tool_call","toolResults":13}`, ok=false, exit=1, 238.2s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: [2m [chain] horde: auth/access (HTTP 403) · 0.5s — trying the next route[0m \| [2m [chain] horde: unclassified error · 91.2s — trying the next route[0m \| [2m [chain] answered by freeai/free-ai[0m
- Route trace: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=used

### horde/any — FAIL
- Outcome: `{"status":"interrupted","label":"Time budget reached","reason":"budget","toolResults":36}`, ok=false, exit=1, 903.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls — [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] answered by horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1[0m \| [2m [chain] answered by freeai/free-ai[0m
- Route trace: horde/any=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=failed(invalid tool calls); horde/any=used

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on with per-model route timeouts (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Each model has its own context cap, timeout, retry count and tool-call repair budget. Empty/truncated/invalid replies retry per-model then move to the next eligible worker; queue timeouts try the next worker; workers that keep failing are marked bad for the session and skipped; horde/any is the general same-provider fallback.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

