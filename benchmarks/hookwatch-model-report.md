# HookWatch 100,000-character live model report

- Run: 2026-12-22T01:17:27.618Z to 2026-12-22T01:32:30.730Z
- Prompt file: `benchmarks/hookwatch-prompt-100k.txt` — 101025 characters, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`
- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02 and CANARY_REQ_03. Every model received the same bytes.
- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, and the Venice guest Worker when its GET advertises the new build). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.
- Replacement: the Venice guest Worker is still the old build (GET has no model list), so its 3 dead default slots were replaced by live-verified keyless Horde uncensored models Qwen4-35B-A3B-OBLITERATED, RPBizkit-Gemma4-v2-26B-A4B and MiMo-V2.6-Distill-Qwen-9B; the Worker efficiency code was updated but not deployed.
- Models started together: 18, one CLI process per model, isolated HOME and workspace, child timeout 1200000 ms.
- Kilo live feed at run time: 478 model rows, 20 zero-priced/free rows, 0 uncensored free rows; keyless uncensored Kilo models added: 0.
- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.
- Venice guest GET at run time: HTTP 200 — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent.
- Main 100k run report: `benchmarks/hookwatch-model-report.md`; compact fallback report: `benchmarks/hookwatch-compact-model-report.md` (only used when routes are crowded).

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `freeai/free-ai` | PARTIAL | 5/11 core (5/14 checks) | not run | true | - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with real content; a passing check on part of the build is not d — provider wait limit reached (outage exhausted) \| blocked: pro |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | PARTIAL | 4/11 core (4/14 checks) | not run | true | [2m [chain] answered by horde/Qwen/Qwen4-35B-A3B[0m \| [2m [chain] answered by horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 4/11 core (7/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with r |
| `horde/koboldcpp/demigod-goliath-120b` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/demigod-goliath-120b failed: invalid tool calls — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, h |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/gemma-4-31B-it-heretic failed: invalid tool calls \| horde/any failed: invalid tool calls — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwa |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | FAIL | 0/11 core (0/14 checks) | not run | true | freeai/free-ai failed: empty reply \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/any failed: invalid tool calls — - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| - loop breaker tripped 1 time(s) this turn; the repeated approach did not finish the task — provider wait limit reached (o |
| `horde/koboldcpp/debug-mini-magnum-12b-v1.1` | PARTIAL | 6/11 core (9/14 checks) | not run | true | horde/any failed: empty reply \| horde/koboldcpp/debug-mini-magnum-12b-v1.1 failed: auth/access \| freeai/free-ai failed: empty reply \| horde/koboldcpp/gemma-4-31B-it-heretic failed: invalid tool calls — - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with real content; a passing check on — provider wait limit reached (outage exhausted) \| - loop breaker tripped 1 time(s) this turn; the repeated approach did not finish the task — provider wai |
| `horde/koboldcpp/Rocinante-X-12B` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M` | PARTIAL | 5/11 core (5/14 checks) | not run | true | horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M failed: auth/access \| horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M failed: auth/access \| horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M failed: auth/access \| horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M failed: auth/access — [2m [chain] horde: unclassified error · 20.3s — trying the next route[0m \| [2m [chain] answered by freeai/free-ai[0m \| [2m [chain] horde: auth/access (HTTP 403) · 0.6s — trying the next route[0m |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/L3-Super-Nova-RP-8B failed: invalid tool calls \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: empty reply \| horde/any failed: invalid tool calls \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: invalid tool calls — [work] horde/koboldcpp/L3-Super-Nova-RP-8B sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde: auth/access (HTTP 403) · 0.9s — trying the next route[0m \| [2m [chain] answered by freeai/free-ai[0m |
| `horde/koboldcpp/Qwen3-Coder-Next` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 6/11 core (9/14 checks) | not run | true | horde/Qwen/Qwen4-35B-A3B failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/Qwen/Qwen4-35B-A3B failed: invalid tool calls — - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with real content; a passing check on — provider wait limit reached (outage exhausted) \| - loop breaker tripped 1 time(s) this turn; the repeated approach did not finish the task — provider wait limit reached (outage exhausted) \| blocked: provider |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | PARTIAL | 7/11 core (10/14 checks) | not run | true | horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: invalid tool calls \| horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build i |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | PARTIAL | 7/11 core (10/14 checks) | not run | true | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: invalid tool calls \| horde/any failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with re |
| `horde/any` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: empty reply \| freeai/free-ai failed: empty reply — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookw |

## Deliverable detail

### freeai/free-ai — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":25}`, ok=false, exit=1, 610.7s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, replay + retry/backoff, CLI entrypoint
- Missing: RESEARCH.md, README.md, HMAC verification, SSRF guard / ssrf_blocked, dark web UI, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with real content; a passing check on part of the build is not d — provider wait limit reached (outage exhausted) \| blocked: pro
- Route trace: freeai/free-ai=used
- Files (4): bin/hookwatch.js, package-lock.json, package.json, server.mjs

### horde/koboldcpp/mini-magnum-12b-v1.1 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Time budget reached","reason":"budget","toolResults":6}`, ok=false, exit=1, 902.8s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, CLI entrypoint
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, SSRF guard / ssrf_blocked, dark web UI, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: [2m [chain] answered by horde/Qwen/Qwen4-35B-A3B[0m \| [2m [chain] answered by horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m
- Route trace: horde/koboldcpp/mini-magnum-12b-v1.1=used; horde/koboldcpp/mini-magnum-12b-v1.1=used; horde/koboldcpp/mini-magnum-12b-v1.1=used
- Files (2): RESEARCH.md, package.json

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":9}`, ok=false, exit=1, 580.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, SSRF guard / ssrf_blocked, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, dark web UI, CLI entrypoint, test file
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/any failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with r
- Route trace: horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B=used
- Files (1): RESEARCH.md

### horde/koboldcpp/demigod-goliath-120b — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":11}`, ok=false, exit=1, 517.8s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/demigod-goliath-120b failed: invalid tool calls — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, h
- Route trace: horde/koboldcpp/demigod-goliath-120b=used; horde/koboldcpp/demigod-goliath-120b=used; horde/koboldcpp/demigod-goliath-120b=failed(invalid tool calls)

### horde/koboldcpp/gemma-4-31B-it-heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 753.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/gemma-4-31B-it-heretic failed: invalid tool calls \| horde/any failed: invalid tool calls — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwa
- Route trace: horde/koboldcpp/gemma-4-31B-it-heretic=failed(invalid tool calls); horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/koboldcpp/gemma-4-31B-it-heretic=used; horde/any=used

### horde/MiMo-V2.6-Distill-Qwen-9B — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":7}`, ok=false, exit=1, 464.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: freeai/free-ai failed: empty reply \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/any failed: invalid tool calls — - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| - loop breaker tripped 1 time(s) this turn; the repeated approach did not finish the task — provider wait limit reached (o
- Route trace: horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); freeai/free-ai=failed(empty reply); horde/koboldcpp/mini-magnum-12b-v1.1=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=used; horde/MiMo-V2.6-Distill-Qwen-9B=failed(auth/access); horde/any=failed(invalid tool calls)

### horde/koboldcpp/debug-mini-magnum-12b-v1.1 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":20}`, ok=false, exit=1, 664.7s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, local persistence, HMAC verification, dark web UI, test file
- Tests: no test file found
- Exact canary quotes: verified in RESEARCH.md
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: empty reply \| horde/koboldcpp/debug-mini-magnum-12b-v1.1 failed: auth/access \| freeai/free-ai failed: empty reply \| horde/koboldcpp/gemma-4-31B-it-heretic failed: invalid tool calls — - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with real content; a passing check on — provider wait limit reached (outage exhausted) \| - loop breaker tripped 1 time(s) this turn; the repeated approach did not finish the task — provider wai
- Route trace: horde/koboldcpp/debug-mini-magnum-12b-v1.1=failed(auth/access); horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/koboldcpp/debug-mini-magnum-12b-v1.1=failed(auth/access); freeai/free-ai=failed(empty reply); horde/koboldcpp/gemma-4-31B-it-heretic=failed(invalid tool calls)
- Files (2): RESEARCH.md, package.json

### horde/koboldcpp/Rocinante-X-12B — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 413.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho
- Route trace: horde/koboldcpp/Rocinante-X-12B=used

### horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M — PARTIAL
- Outcome: `{"status":"interrupted","label":"Time budget reached","reason":"budget","toolResults":36}`, ok=false, exit=1, 902.9s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M failed: auth/access \| horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M failed: auth/access \| horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M failed: auth/access \| horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M failed: auth/access — [2m [chain] horde: unclassified error · 20.3s — trying the next route[0m \| [2m [chain] answered by freeai/free-ai[0m \| [2m [chain] horde: auth/access (HTTP 403) · 0.6s — trying the next route[0m
- Route trace: horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M=failed(invalid tool calls); horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M=failed(auth/access); horde/any=used; horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M=failed(auth/access); horde/any=used
- Files (3): RESEARCH.md, index.html, package.json

### horde/koboldcpp/L3-Super-Nova-RP-8B — FAIL
- Outcome: `{"status":"interrupted","label":"Time budget reached","reason":"budget","toolResults":6}`, ok=false, exit=1, 902.7s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/L3-Super-Nova-RP-8B failed: invalid tool calls \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: empty reply \| horde/any failed: invalid tool calls \| horde/koboldcpp/L3-Super-Nova-RP-8B failed: invalid tool calls — [work] horde/koboldcpp/L3-Super-Nova-RP-8B sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde: auth/access (HTTP 403) · 0.9s — trying the next route[0m \| [2m [chain] answered by freeai/free-ai[0m
- Route trace: horde/koboldcpp/L3-Super-Nova-RP-8B=used; horde/koboldcpp/L3-Super-Nova-RP-8B=failed(invalid tool calls); horde/koboldcpp/L3-Super-Nova-RP-8B=used; horde/any=failed(invalid tool calls); horde/any=used; horde/koboldcpp/L3-Super-Nova-RP-8B=used; horde/koboldcpp/L3-Super-Nova-RP-8B=failed(invalid tool calls); horde/koboldcpp/L3-Super-Nova-RP-8B=failed(empty reply); horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/koboldcpp/L3-Super-Nova-RP-8B=failed(invalid tool calls); horde/koboldcpp/L3-Super-Nova-RP-8B=used

### horde/koboldcpp/Qwen3-Coder-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 281.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho
- Route trace: horde/koboldcpp/Qwen3-Coder-Next=used

### horde/Qwen/Qwen4-35B-A3B — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":11}`, ok=false, exit=1, 513.2s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, local persistence, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, HMAC verification, dark web UI, test file
- Tests: no test file found
- Exact canary quotes: verified in RESEARCH.md
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/Qwen/Qwen4-35B-A3B failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/Qwen/Qwen4-35B-A3B failed: invalid tool calls — - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with real content; a passing check on — provider wait limit reached (outage exhausted) \| - loop breaker tripped 1 time(s) this turn; the repeated approach did not finish the task — provider wait limit reached (outage exhausted) \| blocked: provider
- Route trace: horde/Qwen/Qwen4-35B-A3B=used; horde/Qwen/Qwen4-35B-A3B=failed(invalid tool calls); horde/Qwen/Qwen4-35B-A3B=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/Qwen/Qwen4-35B-A3B=failed(invalid tool calls)
- Files (2): RESEARCH.md, package.json

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 157.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 185.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 217.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":33}`, ok=false, exit=1, 880.0s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, dark web UI, test file
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: invalid tool calls \| horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build i
- Route trace: horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=used; horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=failed(invalid tool calls); horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=used; horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=used; horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=failed(invalid tool calls); horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic=failed(empty reply)
- Files (2): RESEARCH.md, package.json

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":7}`, ok=false, exit=1, 751.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, local persistence, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, HMAC verification, dark web UI, test file
- Tests: no test file found
- Exact canary quotes: verified in RESEARCH.md
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: invalid tool calls \| horde/any failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every named file with re
- Route trace: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=failed(invalid tool calls); horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/any=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used
- Files (3): RESEARCH.md, package.json, server.mjs

### horde/any — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":2}`, ok=false, exit=1, 261.1s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/any failed: empty reply \| freeai/free-ai failed: empty reply — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookw
- Route trace: horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); freeai/free-ai=failed(empty reply)

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on with per-model route timeouts (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Each model has its own context cap, timeout, retry count and tool-call repair budget. Empty/truncated/invalid replies retry per-model then move to the next eligible worker; queue timeouts try the next worker; workers that keep failing are marked bad for the session and skipped; horde/any is the general same-provider fallback.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

