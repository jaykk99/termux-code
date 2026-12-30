# GLM 5.3 Flash and DeepSeek V4.1 Flash: keyless 200/day check (2026-12-28)

Owner brief: `briefs/termux-code-more-glm-deepseek-usage.md`.
Target: 200 real keyless requests per day for EACH of GLM 5.3 Flash and DeepSeek V4.1 Flash.
Rules kept: no API keys, no signup, no local weights, no provider-cap bypass, no IP/session rotation, no change to refusal, censorship or safety logic. Every provider cap is respected.

## Honest result

| Model | Confirmed keyless capacity per day (counted once, never split) | Target | Honest result |
| --- | ---: | ---: | --- |
| GLM 5.3 Flash | 120 | 200 | **80 short of 200/day.** 20 AbliteratedAI (assigned GLM) + 100 GrexLabs (assigned GLM). Vireonix `vireonix/auto` (20/20 answered live) and AI Horde GLM Steam (1/1 answered live) are real keyless routes but are NOT counted: Vireonix auto does not guarantee GLM, and Horde GLM Steam is one volunteer worker in a long low-priority queue. No other real keyless GLM source was found. |
| DeepSeek V4.1 Flash | 2,910 on paper by provider rate | 200 | **Meets 200/day on paper only, if OVH actually answers.** freeseek 30/day + OVH 2,880/day by rate ceiling (2 requests/minute, no daily cap advertised, no auth header). Live from this cloud VM: **0 answered** (freeseek HTTP 402 pool out of credit; OVH HTTP 429 rate limit). AbliteratedAI and GrexLabs shared allowances are assigned once to GLM and are NOT counted for DeepSeek. |

Allocation choice: AbliteratedAI's 20/day and GrexLabs' 100/day are each shared across their two model ids. This table assigns each shared allowance ONCE, to GLM 5.3 Flash, so the same allowance is never counted for both models. That gives GLM 120 confirmed and DeepSeek 2,910 (by rate). If the owner assigns the shared 120 to DeepSeek instead, DeepSeek is 3,030 on paper and GLM has 0 confirmed; the shared allowance is never split across both models.

Shared allowances are tracked under one provider counter and per-model usage is attributed to the assigned model; `/routes usage` and `/model-info` show the rule.

## What was wired in

- **freeseek** (`freeseek/deepseek-flash`, keyless PoW enrolment):
  - `lib/freeseek.mjs` implements the brief exactly: `POST /v1/anon/challenge` -> solve decimal-string nonce where `sha256("<challenge>:<nonce>")` has `difficulty` leading zero bits -> `POST /v1/anon/token` -> one bearer token `dsf_...` per install, stored 0600 at `~/.termux-code/freeseek-token.json` (or `TERMUX_CODE_FREESEEK_TOKEN_FILE`), valid 7 days, auto-renew on expiry, existing valid token reused (no extra token minting, no outsourced PoW).
  - Chat uses `Authorization: Bearer <token>`, model `deepseek-flash`, max output capped at 4096, payload compacted to the 128 KB body limit.
  - Limits: 30 requests, 60,000 input and 20,000 output tokens per UTC day per enrolment; quota readable with `GET /v1/anon/quota` (`fetchFreeseekQuota`).
  - HTTP 402 `free_tier_exhausted` is a short park ("pool out of credit"), never a daily cap. Live check: first call 402, next 19 direct calls were refused locally with 0 provider requests.
- **Vireonix** (`vireonix/auto`, keyless):
  - Honest label says `vireonix/auto`, auto router, pool includes GLM per owner brief, live `/v1/models` says "MiniMax M3.1 Flash with M3 fallback; suitable requests use local models", **not always GLM**.
  - Limits shown: 20,000,000 input / 200,000 output tokens per IP per hour, no daily request cap. Rolling-hour local token counters enforce the reported hourly limit.
  - HTTP 429 uses Retry-After / `x-ratelimit-reset` headers for a short cooldown (never a day cap); header parse in `retryAfterSecondsFromHeaders`.
- **GrexLabs reachability probe** (`lib/grex-reachability.mjs`):
  - Probes `GET https://www.grexlabs.in/api/v1/models` from wherever the app runs, caches the result with a TTL (reachable 6 h, blocked 1 h, error 5 min) beside the no-signup caps file (`~/.termux-code/grex-reachability.json`).
  - A blocked host is skipped fast without spending a request count; a chat Cloudflare 403 also records the blocked state. From this VM: probe HTTP 200, chat Cloudflare 403, first call 531 ms, next 19 calls skipped locally (median 1 ms), 0 answered, `capped:false`, `blocked:true`, request count 1.
- **Horde GLM Steam**: `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` stays allowlisted and low-priority in the Horde preferred order; live Horde worker rows supply it when the worker is online (no static offline row is shown when no worker is online), and the capacity table lists it as uncounted/uncertain with its live long-queue note.
- **Per-model daily counters and capacity sum**:
  - Every no-signup provider record now tracks `models[modelId]` requests/tokens/input/output beside the provider counter; `reserveNoSignupCall(..., {modelId})` and `recordNoSignupUsage(..., {modelId})` fill it so the app spreads calls and stops at each source's cap.
  - `lib/model-capacity.mjs`: confirmed source allocation (AbliteratedAI 20 -> GLM, GrexLabs 100 -> GLM, freeseek 30 -> DeepSeek, OVH 2,880 by rate -> DeepSeek; Vireonix auto and Horde GLM Steam listed as uncertain/uncounted). DeepSeek total 2,910, GLM total 120, GLM shortfall 80.
  - `/routes usage` (and `/routes`) prints the per-source table with today's counts, limits, live state (ready / pool out of credit / blocked / cooldown / daily cap) and the honest shortfall. `/models` and mid-task `/models` also print the one-line capacity summary.
  - `/model-info` and the end-of-task report (`lib/task-report.mjs`) print the required line:
    `GLM today: X/120, DeepSeek today: Y/2910 — GLM short 80 of 200 confirmed; vireonix/auto and Horde GLM Steam are uncounted/uncertain; DeepSeek meets 200 on paper by OVH 2/min rate (shared pools assigned once to GLM; never split)`.
- **Route order** (model list, failover plan, task routing, preflight, docs/help): AbliteratedAI uncensored DS/GLM -> GrexLabs GLM/DS -> `vireonix/auto` -> OVH DeepSeek (no auth, 2/min) -> freeseek DeepSeek -> existing general keyless routes -> Horde GLM Steam low priority -> Venice Guest pin-only last resort.
- No existing route was removed or weakened; no safety/refusal code was touched.

## Per-source real limits and live request counts from this VM

Cloud VM IP: `2026-12-28` UTC. Prompt for short calls: `Reply with only: OK`.

### GLM 5.3 Flash sources

| Source | Real limit (provider-reported) | Requests answered in this run | Counted daily total |
| --- | --- | ---: | ---: |
| AbliteratedAI public trial, GLM id `glm-5.3-flash-abliterated` (shared 20/day assigned GLM) | 20 requests/UTC day per IP, shared across both uncensored ids, after owner's one-time Playground check; resets 00:00 UTC | **1 answered** early raw GLM probe (`HTTP 200`, model `glm-5.3-flash-abliterated-vip`, content `ok`, usage 37/3/40, cost `$0.000006`); later 2 short app calls got HTTP 403 `trial_verification_required` (VM IP trial block; 0/2) | 20/day |
| GrexLabs free, GLM id `zhipu/glm-5.3:free` (shared 100/day assigned GLM) | 100 requests/UTC day per IP, 60/min, shared across the free ids; resets 00:00 UTC | **0 answered** (1 chat attempt HTTP 403 Cloudflare challenge 531 ms, then 19 local blocked skips; `/api/v1/models` probe HTTP 200 from VM) | 100/day |
| Vireonix `vireonix/auto` (pool includes GLM, not always GLM) | 20,000,000 input / 200,000 output tokens per IP per hour; no daily request cap advertised; auto selects per request | **20/20 short calls answered**, median 347 ms, worst 1,351 ms; no 429s; all samples `OK` | Uncounted (0): not guaranteed GLM; live `/v1/models` says MiniMax M3.1 Flash + M3 fallback and local models |
| AI Horde `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | No fixed daily cap advertised; anonymous low-priority queue; probe showed 1 worker, 4,058 queued, jobs 7, eta 201 s, performance 20.1 | **1/1 answered** (submitted job `69151183-0ac4-40ee-adc0-e2b0bfa66e27`; poll: `done:true`, `finished:1`, `state:"ok"`, worker `Idunno`, model exact GLM Steam id) | Uncounted (0): long queue and no daily guarantee |
| **GLM total** | | **22 live answers in run (1 AbliteratedAI + 20 Vireonix auto + 1 Horde; only 1 is from a confirmed counted GLM source)** | **120/day confirmed; 80 short of 200** |

### DeepSeek V4.1 Flash sources

| Source | Real limit (provider-reported) | Requests answered in this run | Counted daily total |
| --- | --- | ---: | ---: |
| AbliteratedAI uncensored DeepSeek id (shared 20/day assigned GLM) | 20 requests/UTC day per IP, shared across both ids | **0 answered** (1 app short call HTTP 403 `trial_verification_required`) | 0 (shared allowance assigned to GLM once; never split) |
| GrexLabs DeepSeek id (shared 100/day assigned GLM) | 100 requests/UTC day per IP, shared free ids | **0 answered** (shared source: chat blocked Cloudflare 403 from VM, probe HTTP 200) | 0 (shared allowance assigned to GLM once; never split) |
| freeseek `deepseek-flash` | 30 requests, 60,000 input and 20,000 output tokens per UTC day per enrolment; 4,096 max output; 128 KB body | **0 answered** (1 chat attempt HTTP 402 `free_tier_exhausted` pool out of credit, 388 ms; quota read `used.requests:0`, `limits.requests:30`, resets `2026-12-29T00:00:00Z`) | 30/day (when shared pool has credit) |
| OVH `DeepSeek-V4.1-Flash-1017` (no Authorization header) | 2 requests/minute per IP per model, no daily cap advertised -> 2,880/day rate ceiling | **0 answered** (2 calls spaced 61 s: first HTTP 429 `API rate limit exceeded` 691 ms; second app 429 `Upstream 429 rate limit; retry-after: 239` 17 ms) | 2,880/day by rate ceiling, not a live-answered count |
| Vireonix `vireonix/auto` | hourly token limits above; auto selects | 20/20 short calls answered | Uncounted (0): not dedicated DeepSeek, auto selects |
| **DeepSeek total** | | **0 confirmed DeepSeek answers from this VM (20 Vireonix auto answers are not guaranteed DeepSeek)** | **2,910/day on paper; meets 200/day only if OVH answers (and freeseek pool has credit); 0 live answers from this VM** |

### 20-short-call check per new route

Each route: 20 consecutive requests, same VM IP, local cap state respected.

| Route | Success | Failure causes | Median | Worst |
| --- | ---: | --- | ---: | ---: |
| Vireonix `vireonix/auto` | 20/20 | none | 347 ms | 1,351 ms |
| freeseek `deepseek-flash` | 0/20 | 1x provider HTTP 402 `free_tier_exhausted` (pool out of credit), then 19x local `NO_SIGNUP_POOL_EMPTY` park (0 provider calls); `requests:1`, `poolEmpty:true`, `capped:false` | 6 ms | 212 ms |
| GrexLabs `zhipu/glm-5.3:free` | 0/20 | 1x Cloudflare challenge HTTP 403, then 19x local blocked skip (`GREX_BLOCKED`, 0 provider calls); `requests:1`, `blocked:true`, `capped:false` | 1 ms | 531 ms |

OVH was not called 20 times because its cap is 2/minute; it was checked with 2 calls spaced 61 seconds, 0 answered. AbliteratedAI was checked with short calls and hit the VM IP trial verification block; no bypass was attempted.

## Live evidence

### Vireonix

`GET https://vireonix.ai/v1/models` returned only `auto` with description:
> Automatically selects the best available model for each task based on complexity, coding, Q&A quality, and speed. Cloud requests use MiniMax M3.1 Flash with M3 fallback; suitable requests use local models.

`GET https://vireonix.ai/api/limits` returned HTTP 200:
```json
{"limits":{"input":100,"output":100,"unit":"percent"},"remaining":{"input":100,"output":100,"overall":100,"unit":"percent","resets_at":"2026-12-28T16:23:37.158Z"},"model_rates":{"auto":{"burn_rate":1,"input_tokens_per_hour":20000000,"output_tokens_per_hour":200000}}}
```
Raw keyless chat earlier returned HTTP 200, `model:"auto"`, content `def add(a, b): return a + b`, usage 55 tokens (`/tmp/gd-probes/vir2.json`); another simple call returned `ok`. App live loop: 20/20 answered, median 347 ms, worst 1,351 ms, samples `OK` at 680/389/296 ms. No Authorization header sent.

### AbliteratedAI

Early raw GLM probe returned HTTP 200:
```json
{"id":"chatcmpl-f05c22a9d109","object":"chat.completion","model":"glm-5.3-flash-abliterated-vip","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":37,"completion_tokens":3,"total_tokens":40,"cost":0.000006}}
```
Later app short calls from this VM:
```
GLM 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground or use a personal API key."}}
DeepSeek 403: same trial_verification_required body
```
The public trial shares three short requests per IP before verification; after that this VM IP gets verification required (same as the earlier 2026-12-28 benchmark note). No bypass was tried. The fixed public bearer is sent by the registry; no user key is asked or used.

### GrexLabs

`GET https://www.grexlabs.in/api/v1/models` returns HTTP 200 from this VM. Chat `POST https://www.grexlabs.in/api/v1/chat/completions` returns HTTP 403 Cloudflare challenge (`Just a moment...` HTML page). App first call: 531 ms, `CLOUDFLARE_CHALLENGE`; cached blocked; next call 5 ms `GREX_BLOCKED`; 20-call loop: 1 provider request (`requests:1`), 19 local skips, `capped:false`, `blocked:true`, blocked until +1 h. Phone IP may pass; the probe runs from wherever the app runs.

### freeseek

PoW enrolment this run:
- `POST https://freeseek.1lm.io/v1/anon/challenge` -> HTTP 200 `{challenge, difficulty:20, algorithm:"sha256-leading-zero-bits", ...}`.
- Nonce solved locally in Node (decimal string; `sha256("<challenge>:<nonce>")` has 20 leading zero bits; verified). One token `dsf_...` obtained for subject `vcF3QlXYaCnaBLYwCwznxA`, tier `anon`; no extra tokens minted and no outsourced PoW.
- `GET https://freeseek.1lm.io/v1/anon/quota` -> HTTP 200:
```json
{"subject":"vcF3QlXYaCnaBLYwCwznxA","tier":"anon","used":{"requests":0,"input_tokens":0,"output_tokens":0,"spent_usd":0},"limits":{"requests":30,"input_tokens":60000,"output_tokens":20000},"resets_at":"2026-12-29T00:00:00Z"}
```
- Chat `POST https://freeseek.1lm.io/v1/chat/completions` model `deepseek-flash` -> HTTP 402:
```json
{"error":{"message":"the free tier has run out of credit. Set DEEPSEEK_API_KEY to your own key — https://platform.deepseek.com/api_keys — and it will be used instead","type":"free_tier_exhausted"}}
```
- App handling: HTTP 402 parks the route (`poolEmpty:true`, `capped:false`, reason `pool out of credit (free tier exhausted); parked briefly`, 30 min park); 20-call loop: 1 provider request (212 ms) then 19 local parked refusals (median 6 ms), 0 answered. No provider cap was bypassed.

### OVH DeepSeek

App keyless calls (no Authorization header) spaced 61 s:
```
call 1: 691 ms, HTTP 429 {"message":"API rate limit exceeded","request_id":"b5aecc219225b34c87315e6df98a9237"}
call 2: 17 ms, local upstream park: Upstream 429 rate limit; retry-after: 239
```
0 answered from this VM. Limit 2 requests/minute per IP per model, no advertised daily cap -> 2,880/day rate ceiling; a phone IP that actually answers is what makes the DeepSeek paper total real.

### AI Horde GLM Steam

Queue/worker probe for `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`: `count:1`, `queued:4058`, `jobs:7`, `eta:201`, `performance:20.1`.
Submit `POST https://aihorde.net/api/v2/generate/text/async` -> HTTP 202 `{"id":"69151183-0ac4-40ee-adc0-e2b0bfa66e27","kudos":3.0}`.
Poll result:
```json
{"generations":[{"text":"\n\nWhat exactly does \"ok\" mean in an AI context?What exactly does","worker_id":"cd9e33dd-b2e8-4c3d-97dd-312624a8fdb1","worker_name":"Idunno","model":"GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3","state":"ok"}],"finished":1,"done":true,"faulted":false,"kudos":3.0}
```
1 real keyless GLM answer from the exact GLM Steam model. Queue wait was long (submitted 15:28 UTC, finished by 15:50 UTC when polled; finished job status later expired). No fixed daily cap; not counted toward 200/day.

### Extra real keyless source probes for the GLM shortfall

Probed from this VM after the confirmed GLM sum came to 120 < 200. Exact curl and replies:

OrcaRouter (`z-ai/glm-5.3-flash-free`):
```bash
curl -sS -m 25 -w 'HTTP %{http_code}\n' https://api.orcarouter.ai/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"z-ai/glm-5.3-flash-free","messages":[{"role":"user","content":"Reply with exactly: ok"}],"max_tokens":8,"stream":false}'
```
```
HTTP 401
{"error":{"code":"","message":"Invalid API key (request id: 202612281553234898559298268d9d6oETDxMMq)","type":"orcarouter_api_error"}}
```

BazaarLink (`glm-5.3-flash`):
```bash
curl -sS -m 25 -w 'HTTP %{http_code}\n' https://api.bazaarlink.ai/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"glm-5.3-flash","messages":[{"role":"user","content":"Reply with exactly: ok"}],"max_tokens":8,"stream":false}'
```
```
HTTP 401
{"error":{"message":"Missing API key. Use: Authorization: Bearer sk-bl-...","type":"invalid_request_error","code":401}}
```

LLMTR (`zai/glm-5.3-flash`):
```bash
curl -sS -m 25 -w 'HTTP %{http_code}\n' https://llmtr.com/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"zai/glm-5.3-flash","messages":[{"role":"user","content":"Reply with exactly: ok"}],"max_tokens":8,"stream":false}'
```
```
HTTP 401
{"error":{"message":"Missing API key","type":"auth_error"}}
```

free.ai `auto` (other free auto ids were checked; no GLM ids in its free list):
```bash
curl -sS -m 25 -w 'HTTP %{http_code}\n' https://api.apillmfree.com/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"Reply with exactly: ok"}],"max_tokens":8,"stream":false}'
```
```
HTTP 200
{"id":"chatcmpl-bac41a402ae0c6bddad3b27e","object":"chat.completion","model":"free-ai","choices":[{"index":0,"message":{"role":"assistant","content":"OK"}}],...}
```
`free-ai` auto answered but is not a dedicated GLM/DeepSeek id and its free list has no GLM id; not added as GLM capacity. Earlier candidates (NaraRouter, AetherComputee, Gonka, Inferbase, HackRouter, Moark, Runcrate, BF16, TokenHarbor, Inferaft, dl.new, OakLM; plus brief dead ends not re-probed) all returned HTTP 401 or paid-only/no GLM. No extra real keyless GLM capacity was found; the honest shortfall is 80/day.

## What remains open and phone-only steps

1. **AbliteratedAI (20/day, GLM counted):** open `https://abliteratedai.io/playground` on the phone and do the one-time Playground check from the phone IP; after that the 20/day/IP trial is available subject to credit. This VM IP gets `403 trial_verification_required`. The app never bypasses this.
2. **GrexLabs (100/day, GLM counted):** run from the phone IP. On a blocked IP the probe caches blocked for 1 hour and skips fast; to retry sooner after changing network, wait for the TTL or delete `~/.termux-code/grex-reachability.json` (or set `TERMUX_CODE_GREX_REACHABILITY=reachable` only after proving the phone IP really passes). From this VM `/api/v1/models` is 200 but chat is Cloudflare 403.
3. **freeseek (30/day, DeepSeek counted):** first use on the phone auto-enrols once (`~/.termux-code/freeseek-token.json`, 0600, valid 7 days, auto-renews) and needs no action beyond that. The shared pool is currently out of credit (HTTP 402); the app parks it briefly and retries later. It works when donors top up the pool. Do not mint extra tokens or outsource the PoW.
4. **OVH DeepSeek (2/min, up to 2,880/day by rate, DeepSeek counted):** the app enforces 2 requests/minute and respects 429 retry-after; space requests and try from the phone IP, where it may answer. This makes the 2,910/day paper sum real only when OVH answers. A bearer header is not sent (it gives 403).
5. **Vireonix `vireonix/auto` (uncounted):** no phone step needed; it answered 20/20 from this VM. It is not guaranteed GLM, so it cannot be counted as GLM capacity; the app shows its real status and Retry-After cooldown. `GET https://vireonix.ai/api/limits` shows remaining hourly token budget.
6. **AI Horde GLM Steam (uncounted):** optional low-priority extra; one volunteer worker and long queue. It answered 1/1 in this run; no fixed daily guarantee.
7. **GLM shortfall:** 80 requests/day are still missing under the no-split rule. The only live evidence beyond the 120 counted is Vireonix auto (not guaranteed GLM) and Horde GLM Steam (long queue, no daily guarantee). To close 80/day honestly needs either a new real keyless GLM source or the owner's phone passing GrexLabs plus keeping AbliteratedAI verified (that only restores the already-counted 120, not 200).

## Checks

- New test file `tests/freeseek-vireonix-capacity-2026-12-28.test.mjs` (5 tests): PoW solve/verify, one enrolment + reuse + auto-renew, token file 0600; freeseek bearer/model/4096 cap/402 pool park not day cap/next call local; Vireonix keyless label + Retry-After cooldown + failover; GrexLabs blocked cache skip without provider call + snapshot; capacity sums (GLM 5/120 today, DeepSeek 3/2910, shared assigned once, Vireonix/Horde uncounted, `/routes usage`, `/model-info`, task report line). Passed 5/5.
- Focused affected tests: defaults-guard, audit3-core, more-usage-routes, owner-status, uncensored-routes, no-signup-routes, task-routing, queue-race, provider-diagnostics, task-report, module-imports, all-routes-consistency, commands, cli-turn, fast-routes-and-task-proofs — all passed in focused runs.
- Full suite `TMUX_TMPDIR=/tmp/tmux-full VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`: **4901/4901 pass, 0 fail, exit 0** (630 suites, 460.8 s). The earlier full run had 3 failures caused only by old test expectations (a Horde offline row and the old route order in no-signup tests); those were fixed and the final rerun is fully green.
- `benchmarks/pentest-report.md` was not modified by this change.
