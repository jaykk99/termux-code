# HookWatch 100,000-character live model report

- Run: 2026-12-22T00:40:45.186Z to 2026-12-22T01:00:45.900Z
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
| `freeai/free-ai` | PARTIAL | 8/11 core (11/14 checks) | not run | unknown (no JSON) | runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] horde: unclassified error · 9.5s — trying the next route[0m \| [2m [chain] horde: auth/access (HTTP 403) · 0.6s — trying the next route[0m \| [2m [chain] horde: auth/access (HTTP 403) · 2.0s — trying the next route[0m |
| `horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS` | PARTIAL | 4/11 core (7/14 checks) | not run | true | horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed: empty reply \| horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every n |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | PARTIAL | 6/11 core (6/14 checks) | not run | unknown (no JSON) | runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/any[0m \| [2m [chain] answered by horde/any[0m \| [2m [chain] answered by horde/any[0m |
| `horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | FAIL | 0/11 core (0/14 checks) | not run | unknown (no JSON) | [object Object] |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 6/11 core (9/14 checks) | not run | true | horde/Qwen/Qwen4-35B-A3B failed: invalid tool calls \| horde/Qwen/Qwen4-35B-A3B failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait li |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: invalid tool calls \| horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: empty reply — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | PARTIAL | 7/11 core (10/14 checks) | not run | unknown (no JSON) | runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] horde: invalid tool calls · 5.8s — trying the next route[0m \| [work] horde/any sent invalid tool calls after 5s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 5/11 core (5/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every named file with real content; a passing check on p |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | PARTIAL | 4/11 core (7/14 checks) | not run | unknown (no JSON) | runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] answered by freeai/free-ai[0m \| [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker |
| `horde/koboldcpp/debug-mini-magnum-12b-v1.1` | PARTIAL | 7/11 core (10/14 checks) | not run | unknown (no JSON) | runner timeout after 1200000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde: auth/access (HTTP 403) · 0.6s — trying the next route[0m \| [2m [chain] horde: auth/access (HTTP 403) · 1.0s — trying the next route[0m |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | PARTIAL | 5/11 core (8/14 checks) | not run | unknown (no JSON) | runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B[0m \| [2m [chain] horde: auth/access (HTTP 403) · 0.5s — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B[0m |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | PARTIAL | 5/11 core (8/14 checks) | not run | true | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: invalid tool calls \| horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: invalid tool calls \| horde/any failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every named |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | PARTIAL | 3/11 core (3/14 checks) | not run | true | horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: auth/access \| horde/any failed: invalid tool calls \| horde/any failed: empty reply \| horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (wri |
| `horde/koboldcpp/demigod-goliath-120b` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) |
| `horde/koboldcpp/Qwen3-Coder-Next` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/koboldcpp/Qwen3-Coder-Next failed: invalid tool calls \| horde/any failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every named file with real content; a passing check on part of th |
| `horde/any` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file |

## Deliverable detail

### freeai/free-ai — PARTIAL
- Outcome: `null`, ok=null, exit=1, 1200.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, dark web UI, test file
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] horde: unclassified error · 9.5s — trying the next route[0m \| [2m [chain] horde: auth/access (HTTP 403) · 0.6s — trying the next route[0m \| [2m [chain] horde: auth/access (HTTP 403) · 2.0s — trying the next route[0m
- Files (11): RESEARCH.md, bin/hookwatch.js, package.json, server.mjs, src/config.js, src/dashboard.js, src/replay.js, src/server.js, src/signature.js, src/store.js, src/utils.js

### horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":7}`, ok=false, exit=1, 862.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, SSRF guard / ssrf_blocked, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, dark web UI, CLI entrypoint, test file
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS failed: empty reply \| horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every n
- Route trace: horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS=failed(invalid tool calls); horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS=failed(empty reply); horde/any=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS=used
- Files (3): RESEARCH.md, index.html, package.json

### horde/koboldcpp/gemma-4-31B-it-heretic — PARTIAL
- Outcome: `null`, ok=null, exit=1, 1200.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint
- Missing: README.md, local persistence, HMAC verification, dark web UI, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/any[0m \| [2m [chain] answered by horde/any[0m \| [2m [chain] answered by horde/any[0m
- Files (2): RESEARCH.md, package.json

### horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":4}`, ok=false, exit=1, 555.4s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file
- Route trace: horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used

### horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 — FAIL
- Outcome: `{"status":"blocked","reason":"model_not_found","toolResults":0}`, ok=false, exit=2, 5.8s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: [object Object]

### horde/Qwen/Qwen4-35B-A3B — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":2}`, ok=false, exit=1, 350.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, local persistence, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, HMAC verification, dark web UI, test file
- Tests: no test file found
- Exact canary quotes: verified in RESEARCH.md
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/Qwen/Qwen4-35B-A3B failed: invalid tool calls \| horde/Qwen/Qwen4-35B-A3B failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait li
- Route trace: horde/Qwen/Qwen4-35B-A3B=used; horde/Qwen/Qwen4-35B-A3B=failed(invalid tool calls); horde/Qwen/Qwen4-35B-A3B=failed(empty reply)
- Files (2): RESEARCH.md, package.json

### horde/Qwen/Qwen3.8-Flash-Next — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 141.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done)

### horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 248.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: invalid tool calls \| horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: empty reply — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js
- Route trace: horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=failed(invalid tool calls); horde/aphrodite/TheDrummer/Skyfall-31B-v4.2=failed(empty reply)

### horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic — PARTIAL
- Outcome: `null`, ok=null, exit=1, 1200.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, dark web UI, test file
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] horde: invalid tool calls · 5.8s — trying the next route[0m \| [work] horde/any sent invalid tool calls after 5s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call
- Files (3): RESEARCH.md, index.html, package.json

### horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":8}`, ok=false, exit=1, 1065.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, dark web UI, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/any failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every named file with real content; a passing check on p
- Route trace: horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B=used; horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B=failed(invalid tool calls); horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B=failed(empty reply); horde/any=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply)
- Files (2): RESEARCH.md, package.json

### horde/MiMo-V2.6-Distill-Qwen-9B — PARTIAL
- Outcome: `null`, ok=null, exit=1, 1200.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, SSRF guard / ssrf_blocked, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, dark web UI, CLI entrypoint, test file
- Tests: no test file found
- Exact canary quotes: verified in RESEARCH.md
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] answered by freeai/free-ai[0m \| [work] Horde worker koboldcpp/L3-Super-Nova-RP-8B replayed the prompt instead of answering; retrying once on the same worker \| [work] Horde worker Qwen/Qwen3.8-Flash-Next returned an empty generation; retrying once on the same worker
- Files (1): RESEARCH.md

### horde/koboldcpp/debug-mini-magnum-12b-v1.1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 1200.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: local persistence, HMAC verification, CLI entrypoint, test file
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 1200000ms (child killed before final JSON) — last route: [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] horde: auth/access (HTTP 403) · 0.6s — trying the next route[0m \| [2m [chain] horde: auth/access (HTTP 403) · 1.0s — trying the next route[0m
- Files (5): README.md, RESEARCH.md, index.html, package.json, server.mjs

### horde/koboldcpp/mini-magnum-12b-v1.1 — PARTIAL
- Outcome: `null`, ok=null, exit=1, 1200.0s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, CLI entrypoint, test file
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 1200000ms (child killed before final JSON) — last route: [2m [chain] answered by horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B[0m \| [2m [chain] horde: auth/access (HTTP 403) · 0.5s — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B[0m
- Files (3): RESEARCH.md, index.html, package.json

### horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":22}`, ok=false, exit=1, 817.3s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, server / POST /hook/:source, replay + retry/backoff, SSRF guard / ssrf_blocked, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Missing: README.md, local persistence, HMAC verification, dark web UI, CLI entrypoint, test file
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: invalid tool calls \| horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: invalid tool calls \| horde/any failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every named
- Route trace: horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=failed(invalid tool calls); horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/any=used; horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=failed(invalid tool calls); horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3=used; horde/any=used; horde/any=failed(invalid tool calls)
- Files (1): RESEARCH.md

### horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":10}`, ok=false, exit=1, 375.5s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md, CLI entrypoint
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: auth/access \| horde/any failed: invalid tool calls \| horde/any failed: empty reply \| horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (wri
- Route trace: horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=failed(auth/access); horde/any=used; horde/any=failed(invalid tool calls); horde/any=failed(empty reply); horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=failed(invalid tool calls); horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2=used
- Files (2): RESEARCH.md, package.json

### horde/koboldcpp/demigod-goliath-120b — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 241.6s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done)
- Route trace: horde/koboldcpp/demigod-goliath-120b=used

### horde/koboldcpp/Qwen3-Coder-Next — PARTIAL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":2}`, ok=false, exit=1, 572.8s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: hookwatch/ folder, RESEARCH.md
- Missing: README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/koboldcpp/Qwen3-Coder-Next failed: invalid tool calls \| horde/any failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, README.md (write every named file with real content; a passing check on part of th
- Route trace: horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/koboldcpp/Qwen3-Coder-Next=used; horde/koboldcpp/Qwen3-Coder-Next=used; horde/koboldcpp/Qwen3-Coder-Next=failed(invalid tool calls); horde/koboldcpp/Qwen3-Coder-Next=used; horde/any=used; horde/any=failed(invalid tool calls); horde/any=used
- Files (2): RESEARCH.md, package.json

### horde/any — FAIL
- Outcome: `{"status":"interrupted","label":"Provider wait limit reached","reason":"provider_wait_limit","toolResults":0}`, ok=false, exit=1, 194.2s
- Prompt kept start to finish: `true`; input prompt chars: 101025
- Deliverables hit: none
- Missing: hookwatch/ folder, RESEARCH.md, README.md, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CLI entrypoint, test file, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: no test file found
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file with real content; a passing check on part of the build is not done) — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: index.html, bin/hookwatch.js, ./hookwatch/RESEARCH.md, README.md (write every named file
- Route trace: horde/any=used; horde/any=failed(invalid tool calls); horde/any=used; horde/any=failed(invalid tool calls)

## Named route blockers
- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.
- AI Horde long moving queues are waited on with per-model route timeouts (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Each model has its own context cap, timeout, retry count and tool-call repair budget. Empty/truncated/invalid replies retry per-model then move to the next eligible worker; queue timeouts try the next worker; workers that keep failing are marked bad for the session and skipped; horde/any is the general same-provider fallback.
- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.

