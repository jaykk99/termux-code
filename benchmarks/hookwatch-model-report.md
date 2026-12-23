# HookWatch 100,000-character live model report

- Run: 2026-12-22T02:32:22.902Z to 2026-12-23T11:56:35.133Z
- Prompt file: `benchmarks/hookwatch-prompt-100k.txt` — 100760 characters, SHA-256 `e3eb7af0ed4accf7de854dc047c0763e00a7f4675976613e35b189261fdc5e58`
- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02, CANARY_REQ_03 and CANARY_REQ_04. Every model received the same bytes.
- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, and the Venice guest Worker when its GET advertises the new build). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.
- Replacement: the Venice guest Worker is still the old build (GET has no model list), so its 3 dead default slots were replaced by live-verified keyless Horde uncensored models Qwen4-35B-A3B-OBLITERATED, RPBizkit-Gemma4-v2-26B-A4B and MiMo-V2.6-Distill-Qwen-9B; the Worker efficiency code was updated but not deployed.
- Models started together: 18, one CLI process per model, isolated HOME and workspace, child timeout 1800000 ms; CLI caps --timeout 180 --provider-wait 300 --outage-wait 0 --build-budget 1800.
- Re-run of fixed/repaired routes: freeai/free-ai at 2026-12-23T11:56:35.133Z.
- Kilo live feed at run time: 478 model rows, 20 zero-priced/free rows, 0 uncensored free rows; keyless uncensored Kilo models added: 0.
- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.
- Venice guest GET at run time: HTTP 200 — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent.
- Main 100k run report: `benchmarks/hookwatch-model-report.md`; compact fallback report: `benchmarks/hookwatch-compact-model-report.md` (only used when routes are crowded).

## Per-model results

| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |
| --- | --- | --- | --- | --- | --- |
| `freeai/free-ai` | PARTIAL | 8/11 core (8/14 checks) | unverified/fail (exit 1) | unknown (no JSON) | runner timeout after 1800000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m \| [2m [chain] horde: unclassified error · 8.0s — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | PARTIAL | 3/11 core (3/14 checks) | not run | true | horde/koboldcpp/gemma-4-31B-it-heretic failed: other \| horde/any failed: other \| horde/any failed: other \| horde/koboldcpp/gemma-4-31B-it-heretic failed: other — [2m [chain] horde: auth/access (HTTP 403) · 0.9s — trying the next route[0m \| [2m [chain] freeai: empty reply · 4.5s — trying the next route[0m \| [2m [chain] freeai: empty reply · 10.0s — trying the next route[0m |
| `horde/koboldcpp/Rocinante-X-12B` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/koboldcpp/Rocinante-X-12B failed: invalid tool calls \| horde/koboldcpp/Rocinante-X-12B failed: empty reply — Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md |
| `horde/koboldcpp/Qwen3-Coder-Next` | PARTIAL | 1/11 core (1/14 checks) | not run | true | horde/koboldcpp/Qwen3-Coder-Next failed: other \| horde/any failed: other \| horde/any failed: other \| horde/koboldcpp/Qwen3-Coder-Next failed: other — [2m [chain] horde: unclassified error · 120.3s — trying the next route[0m \| [38;5;174m│[0m [2m[fail] horde/any 43675ms — horde: unclassified[0m [38;5;174m│[0m \| [38;5;174m│[0m [2m120296ms — horde: unclassified error[0m [38;5;174m│[0m |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | PARTIAL | 6/11 core (9/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access \| horde/MiMo-V2.6-Distill-Qwen-9B failed: auth/access — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, h |
| `horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 failed: auth/access \| horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 failed: auth/access \| horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650 failed: auth/access \| horde/any failed: invalid tool calls — [2m [chain] horde: invalid tool calls · 31.5s — trying the next route[0m \| [work] horde/any sent invalid tool calls after 31s; moving on \| [work] horde/any sent invalid tool calls; asking it to resend one valid call |
| `horde/koboldcpp/L3-Super-Nova-RP-8B` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: empty reply — [2m [chain] horde: unclassified error · 41.3s — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m |
| `horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/any failed: empty reply \| horde/koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic failed: auth/access \| freeai/free-ai failed: rate limited \| freeai/free-ai failed: empty reply — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwat |
| `horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls \| horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 failed: invalid tool calls — [2m [chain] horde: invalid tool calls · 43.5s — trying the next route[0m \| [work] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 sent invalid tool calls after 43s; moving on \| [work] horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1 sent invalid tool calls; asking it to resend one valid call |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 5/11 core (5/14 checks) | pass (exit 0) | unknown (no JSON) | runner timeout after 1800000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 88.3s — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1[0m \| [2m [chain] horde: unclassified error · 26.4s — trying the next route[0m |
| `horde/Qwen/Qwen3.8-Flash-Next` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | PARTIAL | 2/11 core (2/14 checks) | not run | true | horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 failed: invalid tool calls \| horde/any failed: invalid tool calls — - test cases short by 5: the ask named 5 test areas (capture, filtering, HMAC verification, canary requirements, replay)) and each needs its own test() case with real assertions, not one mega-test. Add 5 more test() case(s) covering the untes — provider wait limit reached (outage exhausted) \| - big build incomplete: named deliverable(s) missing: hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write ev |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` | FAIL | 0/11 core (0/14 checks) | not run | true | - Outcome: Provider wait limit reached \| Stopped: provider wait limit reached \| blocked: provider wait limit reached (outage exhausted) — first not-done item: Write hookwatch/RESEARCH.md first: new file under ./hookwatch/ with real content, using [NEEDED EXCERPTS] and the outline; do not read the prompt first. |
| `horde/koboldcpp/demigod-goliath-120b` | FAIL | 0/11 core (0/14 checks) | not run | true | Stopped: provider wait limit reached \| - big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/hookwatch.test.mjs, hookwatch/README.md (write every n — provider wait limit reached (outage exhausted) \| blocked: provider wait limit reached (outage exhausted) — first not-done item: big build incomplete: named deliverable(s) missing: hookwatch/RESEARCH.md, hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/index.html, hookwatch/test/ho |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | FAIL | 0/11 core (0/14 checks) | not run | true | [2m [chain] horde: auth/access (HTTP 403) · 0.5s — trying the next route[0m \| [2m [chain] horde: unclassified error · 91.2s — trying the next route[0m \| [2m [chain] answered by freeai/free-ai[0m |
| `horde/any` | FAIL | 0/11 core (0/14 checks) | not run | true | horde/any failed: invalid tool calls \| horde/any failed: invalid tool calls — [work] horde/any sent invalid tool calls; asking it to resend one valid call \| [2m [chain] answered by horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1[0m \| [2m [chain] answered by freeai/free-ai[0m |

## Deliverable detail

### freeai/free-ai — PARTIAL
- Outcome: `{"status":"interrupted","label":"Turn cancelled","reason":"cancelled","toolResults":18}`, ok=false, exit=143, 1800.4s
- Prompt kept start to finish: `null`; input prompt chars: 100760
- Deliverables hit: hookwatch/ folder, server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, CLI entrypoint, test file
- Missing: RESEARCH.md, README.md, dark web UI, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: `npm test` exit 1 (timed out): > hookwatch@1.0.0 test > node --test ▶ HookWatch Tests ✔ 01 canary: server starts and responds (19.223954ms) ✔ 02 canary: capture webhook on /hook/demo (4.057946ms) ✔ 03 canary: capture with dynamic source /hook/github (1.795605ms) ✔ 04 canary: capture with signature (3.533411ms) ✔ 05 canary: GET /events returns paginated list (2.253471ms) ✖ 06 canary: GET /events/:id returns full record (8.471899ms) ✖ 07 canary: capture with invalid signature returns 401 (3.90633ms) ✖ 08 canary: capture without
- Exact canary quotes: not verified
- Independent HTTP smoke: Server did not become ready on its assigned loopback port (server.mjs exit 0)
- Exact ending error / blocker: runner timeout after 1800000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m \| [2m [chain] horde: unclassified error · 8.0s — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/gemma-4-31B-it-heretic[0m
- Route trace: freeai/free-ai=used
- Files (6): bin/hookwatch.js, data/events.jsonl, index.html, package.json, server.mjs, test/hookwatch.test.mjs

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
- Outcome: `null`, ok=null, exit=143, 1800.2s
- Prompt kept start to finish: `null`; input prompt chars: null
- Deliverables hit: hookwatch/ folder, RESEARCH.md, README.md, CLI entrypoint, test file
- Missing: server / POST /hook/:source, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / ssrf_blocked, dark web UI, CANARY_REQ_01 present, CANARY_REQ_02 present, CANARY_REQ_03 present
- Tests: `npm test` exit 0: > hookwatch@1.0.0 test > node --test Test 100×2 → 196 (PASS) Test 5×3 → 15 (FAIL) Test 8000×1.2 → 9408 (FAIL) ✔ test/hookwatch.test.mjs (25.990179ms) ℹ tests 1 ℹ suites 0 ℹ pass 1 ℹ fail 0 ℹ cancelled 0 ℹ skipped 0 ℹ todo 0 ℹ duration_ms 41.378075
- Exact canary quotes: not verified
- Independent HTTP smoke: not run; cannot claim PASS
- Exact ending error / blocker: runner timeout after 1800000ms; SIGTERM sent; partial stop line: [interrupt] SIGTERM received; printing the full report from the recorded facts. \| Stopped: turn cancelled — last route: [2m [chain] horde: unclassified error · 88.3s — trying the next route[0m \| [2m [chain] answered by horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1[0m \| [2m [chain] horde: unclassified error · 26.4s — trying the next route[0m
- Files (6): README.md, RESEARCH.md, bin/hookwatch.js, package.json, server.mjs, test/hookwatch.test.mjs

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

