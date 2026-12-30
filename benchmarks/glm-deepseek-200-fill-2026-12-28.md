# GLM 5.3 Flash and DeepSeek V4.1 Flash: 200/day keyless fill (2026-12-28)

Owner brief: `briefs/termux-code-200-per-day-fill.md` (attached).
Target: 200 real keyless requests per day EACH for GLM 5.3 Flash and DeepSeek V4.1 Flash.
Rules kept: no API keys, no signup, no local weights, no bypassing any provider cap or rate limit, no IP/session rotation, no refusal/censorship/safety logic touched, no working route removed, worker not deployed. Pushed to `main` only via `cloud_git`, confirmed with `git ls-remote`.

## Honest result

| Model | Real source plan / caps | Live proof from this VM | Left to 200 |
| --- | --- | --- | --- |
| GLM 5.3 Flash | AbliteratedAI GLM 20/day + GrexLabs GLM 100/day (shared pools: one provider-level cap total across GLM + DeepSeek) = 120 confirmed caps; AI Horde GLM Steam (`horde-glm-steam`) filler has no fixed daily cap and is counted only for real usable answers; Vireonix auto never counted | **6/6 live Horde GLM Steam answers** (`OK`, separate job ids, 3 at a time, 151-228s each). Faster sources from this VM: AbliteratedAI 403 `trial_verification_required` (212ms), GrexLabs Cloudflare 403 (528ms), both parked. GLM used 2->8 (1 AB + 1 Grex failed reservation + 6 real Horde answers); Horde own row = 6 | **192** (196 below the 120 fixed caps plus Horde filler can fill only 80 of the 200 target at ~2.5-3.8 min per call with one worker; the two 100/20 shared caps need the owner's phone steps to be usable at full size) |
| DeepSeek V4.1 Flash | Plan lists AbliteratedAI DS 20/day + GrexLabs DS 100/day + freeseek 30/day (first 150) + OVH 2,880/day by 2/min rate ceiling = 3,030/day on paper; OVH paced at least 30s between calls | **0 real DeepSeek answers in the batch.** AbliteratedAI DS 403 `trial_verification_required`, GrexLabs Cloudflare 403, freeseek 402 `free_tier_exhausted` (3.1s, parked briefly), OVH 429 (702ms) with `x-ratelimit-limit-year: 1`, `x-ratelimit-remaining-year: 0`, `Retry-After: 275943s` -> **the VM IP's yearly anonymous OVH allowance was already consumed**; the app parks OVH until `2027-01-01T00:00:00.935Z` and does not burst. 3 local attempts counted (`freeseek` 1 + `OVH` 2), 197 left | **197** on this VM; needs phone steps (see below). The 13:41 brief probe got OVH 200 in 803ms, but at 19:20 UTC the response headers showed the yearly allowance for this IP is spent until 2027-01-01. No cap bypass was attempted. |

Honest caveat on OVH: the brief's 2/min (2,880/day by rate) is still the rate design and the code paces that way, but live headers on 2026-12-28 19:20 UTC from this VM reported a **yearly limit of 1 with remaining 0** and `retry-after: 275943`. The 2,880/day figure is therefore only a rate ceiling when the IP still has allowance; this VM IP does not today.

## What was built

- **`lib/model-daily-plan.mjs`** (new):
  - `dailyPlan` / `dailyPlanSync` for `glm` and `deepseek`: shows used today, each real source with its cap, and what is left to 200.
  - GLM order: AbliteratedAI GLM (20/day) -> GrexLabs GLM (100/day) -> AI Horde GLM Steam filler only when both faster GLM sources are used up (capped/cooling/pool-empty/blocked) and GLM used today is under 200.
  - Horde filler: exact `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` strict pin, anonymous `0000000000` submit (no fake kudos, no key), up to **3 concurrent** jobs (hard max), each call gets its own Horde job id; ledger `~/.termux-code/horde-glm-filler.json` records job ids idempotently. Same usable-answer checks as other routes (`isUnusableReply` + no truncated/empty/placeholder/garbled; Horde poll also rejects prompt echo/degenerate/truncated). Only a real usable Horde answer calls `recordHordeGlmAnswer` -> own `horde-glm-steam` row. Duplicate job id never counts twice; unusable answers never count.
  - DeepSeek order: AbliteratedAI DS + GrexLabs DS + freeseek first (the first 150) -> OVH last. `reserveOvhPaced` spaces OVH calls at least 30s apart (2/min, rolling), waits for a slot instead of bursting, respects cooldowns, and respects the provider's full Retry-After (up to 7 days; long OVH yearly rest is not shrunk into a burst).
  - `runDailyFillBatch` executes the plan with real calls; `scripts/glm-deepseek-fill.mjs` is the CLI runner (`--family glm|deepseek|both`, `--count`, `--glm-count`, `--ds-count`, `--concurrency`, `--pace-ms`, `--horde-budget-ms`, `--out`).
- **`lib/no-signup-routes.mjs`**:
  - Added dedicated `horde-glm-steam` provider counter (`dailyRequests: null`, `maxParallel: 3`, `fillerOnly: true`).
  - Added `recordNoSignupAnswer` so Horde requests are counted only after a real qualified answer, never at submit time.
  - `reserveNoSignupCall` rate-limit replies now include `retryAfterMs` (from cooldown or oldest minute slot) for pacing.
- **`lib/model-capacity.mjs`**:
  - Per-model rows: `used`, `leftToTarget`, `dailyTotal` (finite confirmed caps), `shortfall`, `fillerUsed`, sources.
  - Shared AbliteratedAI/GrexLabs rows appear for both models (each model counts only its own model-id requests; the provider-level cap is one shared pool total). `GLM total` now includes its own model-id rows plus **real Horde answers** in `horde-glm-steam`; DeepSeek excludes Horde. Vireonix `auto` is `counted: false`, `confirmed: false`, `capacityPerDay: null` and never enters either model total.
  - `/routes usage` shows for each model: used today, left to 200, confirmed caps, filler count, every real source with cap/limit/status, fill plan, OVH 30s pacing, and the shared-pool rule.
  - OVH live yearly-limit probe is recorded in its row note/limit.
- **`lib/model-info.mjs`**: free-route line updated for Horde filler, 30s OVH pacing, shared pools and uncounted Vireonix.
- **Tests**:
  - New `tests/glm-deepseek-200-fill-2026-12-28.test.mjs` (7 tests): GLM filler eligibility/200 stop, Horde real-answer-only/idempotent counting, max-3 concurrency + separate job ids + unusable rejection, DeepSeek order + OVH 30s pacing, DeepSeek paced fill executor, long OVH Retry-After respected without burst, `/routes usage` rows/sums/Vireonix never counted.
  - Updated `tests/freeseek-vireonix-capacity-2026-12-28.test.mjs` for the new counters/rows.
  - Added new test file to `package.json` `testFiles`.

## Live proof (2026-12-28, UTC, VM IP, isolated temp HOME)

Proof dir: `/tmp/tc-proof/fill-2026-12-28` (fresh `caps.json`, fresh Horde ledger, fresh freeseek token; `AIHORDE_API_KEY` unset; no keys used).

### Before (fresh proof state)

```
GLM today: 0 used, 200 left to 200 (confirmed caps 120/day; Horde GLM Steam real answers counted 0, no fixed daily cap; ...)
GLM 5.3 Flash: 0 used today · 200 left to 200 · confirmed caps 120/day
  [glm] AbliteratedAI public trial — used 0 today for glm · cap 20/day ...
  [glm] GrexLabs free (GLM/DeepSeek) — used 0 today for glm · cap 100/day ...
  [glm] AI Horde GLM Steam 320B (horde-glm-steam) — used 0 today · cap no fixed daily cap (filler; counted real answers only) ...
DeepSeek V4.1 Flash: 0 used today · 200 left to 200 · confirmed caps 3,030/day
```

### Faster GLM sources tried first (as the plan requires)

```
[prep] abliteratedai fail 212ms AbliteratedAI public trial (no signup) 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground ..."}}
[prep] grexlabs fail 528ms GrexLabs free fallback (no signup) returned a Cloudflare challenge page (HTTP 403) ...
```

Both are parked in the proof state (`status: daily cap reached` / `blocked`). Usage before Horde:

```
GLM today: 2 used, 198 left to 200 (confirmed caps 120/day; Horde GLM Steam real answers counted 0, no fixed daily cap; ...)
  [glm] AI Horde GLM Steam 320B (horde-glm-steam) — used 0 today ...
```

### Horde GLM Steam live filler batch (6 calls, concurrency 3, anonymous)

Command:
`env -u AIHORDE_API_KEY HOME=/tmp/tc-proof/fill-2026-12-28 TERMUX_CODE_NO_SIGNUP_CAPS_FILE=/tmp/tc-proof/fill-2026-12-28/caps.json node scripts/glm-deepseek-fill.mjs --family glm --count 6 --concurrency 3 --horde-budget-ms 300000 --out /tmp/tc-proof/fill-2026-12-28/glm.json`

All 6 calls returned a real answer from the exact Horde GLM Steam worker id (anonymous, no fake kudos, 3 submitted at a time in two waves):

| # | Horde job id | Answer | Latency |
| ---: | --- | --- | ---: |
| 1 | `543bece6-6230-4646-b873-4fca83fab3f8` | `OK` | 151,146 ms |
| 2 | `309d2699-3d4a-4a10-b92f-c486f77cce8a` | `OK` | 151,247 ms |
| 3 | `d09f8b18-6bdf-4695-9624-e157c77fd1fa` | `OK` | 152,066 ms |
| 4 | `ca9ed4a5-4945-43f4-a155-c88f3e1c7b9d` | `OK` | 228,203 ms |
| 5 | `812bb29d-14f9-44e2-8a70-0d70ea7d7d66` | `OK` | 227,964 ms |
| 6 | `01d40a74-fcda-4444-a00b-1610a803ff8e` | `OK` | 227,615 ms |

- Every answer recorded `servedModel`/worker `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`; ledger has 6 counted entries, one per job id.
- Batch result: `6/6 answered`, `used 2->8`, `left 192`.
- Horde's own queue/worker status at run time: 1 worker, ~4,020 queued, eta ~245-305s; the long low-priority queue is real (each call took 2.5-3.8 min).

### After: `/routes usage` rows

```
GLM today: 8 used, 192 left to 200 (confirmed caps 120/day; Horde GLM Steam real answers counted 6, no fixed daily cap; 80 short by fixed caps, filler covers when faster GLM sources are used up/parked); ...
GLM 5.3 Flash: 8 used today · 192 left to 200 · confirmed caps 120/day · 80 short by fixed caps · filler real answers counted 6, no fixed daily cap · uncounted: Vireonix vireonix/auto (uncounted: MiniMax M3.1 Flash auto router)
  [glm] AbliteratedAI public trial — used 1 today for glm · shared pool total 1/20 across both models · cap 20/day ... · status: daily cap reached ...
  [glm] GrexLabs free (GLM/DeepSeek) — used 1 today for glm · shared pool total 1/100 across both models · cap 100/day ... · status: blocked (resumes in 53m) ...
  [glm] Vireonix vireonix/auto (uncounted: MiniMax M3.1 Flash auto router) — used 0 today (not counted) · cap uncounted (never counted toward either model) ... · status: not counted
  [glm] AI Horde GLM Steam 320B (horde-glm-steam) — used 6 today · cap no fixed daily cap (filler; counted real answers only) ... · status: ready
```

(2 of the 8 GLM "used" are local reservations for the two failed faster-source attempts, not answers; all 6 Horde entries are real answers. Shared rows count attempts as before.)

### DeepSeek live batch

Command: `node scripts/glm-deepseek-fill.mjs --family deepseek --count 4 --pace-ms 30000 ...` in the same proof state.

```
[fill] fail freeseek/deepseek-flash 3081ms freeseek: pool out of credit (free tier exhausted) (HTTP 402); parked briefly
[fill] fail ovh/DeepSeek-V4.1-Flash-1017 702ms OVH AI Endpoints (no key) 429: {"message":"API rate limit exceeded",...}
[fill] deepseek done: 0/4 answered, used 2->3, left 197
```

OVH raw header probe from this VM at 19:20:57 UTC:

```
HTTP/2 429
ratelimit-remaining: 0
x-ratelimit-remaining-year: 0
x-ratelimit-limit-year: 1
retry-after: 275943
ratelimit-reset: 275943
ratelimit-limit: 1
{"message":"API rate limit exceeded",...}
```

The app result recorded `retryAfterSeconds: 275629` and parked OVH until `2027-01-01T00:00:00.935Z`. After that, the daily plan had no available DeepSeek source and did **not** send three more OVH calls into the cap: the 4-call burst was deliberately not attempted because the provider's Retry-After is multi-day (rate/yearly cap respected). Final DeepSeek rows:

```
DeepSeek today: 3 used, 197 left to 200 (confirmed caps 3,030/day by provider; other DeepSeek sources cover first 150, OVH 2/min paced after)
  [deepseek] AbliteratedAI public trial — used 0 today for deepseek · shared pool total 1/20 across both models · cap 20/day · status: daily cap reached
  [deepseek] GrexLabs free (GLM/DeepSeek) — used 0 today for deepseek · shared pool total 1/100 across both models · cap 100/day · status: blocked
  [deepseek] freeseek deepseek-flash — used 1 today · cap 30/day · status: pool out of credit (parked briefly)
  [deepseek] OVH AI Endpoints DeepSeek — used 2 today · cap 2,880/day by rate (paced 30s between calls) ... · status: cooldown
```

The 3 DeepSeek "used" are local reservations for the failed freeseek and OVH attempts (2 OVH probes across the two runs); **0 real DeepSeek answers this batch**.

## Tests

Focused run (new + updated capacity tests + no-signup routes):

```
env -u TMUX -u TMUX_PANE VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test tests/glm-deepseek-200-fill-2026-12-28.test.mjs tests/freeseek-vireonix-capacity-2026-12-28.test.mjs tests/no-signup-routes.test.mjs
# 24 tests, 24 pass, 0 fail
```

Full suite (same command as last job, interactive terminal, log `/tmp/tc-proof/full-suite-fill.log`):

```
env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result: **4937 tests, 631 suites, 4937 pass, 0 fail, exit 0** (472 s; log `/tmp/tc-proof/full-suite-fill2.log`). One earlier full run failed only a legacy phrase check in `tests/more-usage-routes-2026-12-28.test.mjs` (`GLM Steam low priority` wording in `FREE_ROUTE_ORDER_LINE`); the wording was restored, focused tests passed 19/19, and the full suite was run again clean. `benchmarks/pentest-report.md` was regenerated by the suite and reverted before commit as required.

## What remains for the owner (phone steps)

1. **AbliteratedAI Playground check**: open `https://abliteratedai.io/playground` on the phone from the phone IP and complete the one-time trial check. This VM got `403 trial_verification_required` for GLM and DeepSeek (only raw GLM probe earlier got 200; the app plan still parks it on 403). After verification the 20/day/IP shared pool is usable for both models; no bypass attempted.
2. **GrexLabs from the phone IP**: this VM still gets Cloudflare 403 (`Just a moment...`). Run on the phone IP to use its 100/day shared GLM/DeepSeek pool. Cache TTL is 1 h; after switching networks delete `~/.termux-code/grex-reachability.json` only if the probe is stale.
3. **GLM 200/day with Horde filler**: the Horde GLM Steam filler works live (6/6 real answers) and counts honestly in `horde-glm-steam`; together with the 120 fixed caps it can reach 200, but each call is ~2.5-3.8 min on one volunteer worker/low-priority queue, so filling 80/day via Horde takes hours of queue. The phone AB + Grex steps are still needed for the reliable 120 and to keep the fast lanes available; a new keyless GLM source would be needed for a fast, fully predictable 200.
4. **DeepSeek 200/day**: same phone steps for AbliteratedAI (20) + GrexLabs (100), plus freeseek (30; its shared pool currently returns 402 "out of credit" — works when donors top it up; phone auto-enrols one PoW token), plus OVH (2/min paced 30s; **this VM IP's OVH yearly anonymous allowance is spent**, `x-ratelimit-limit-year: 1`, remaining 0, retry-after until 2027-01-01; use the phone IP for a fresh allowance). First 150 are covered by AB + Grex + freeseek; OVH paced 2/min covers the last 50 in ~25 min when its allowance is available.
5. **Vireonix**: no phone step; it answered, but `/v1/models` says MiniMax M3.1 Flash/M3 fallback, so it is **never counted** toward GLM or DeepSeek.
