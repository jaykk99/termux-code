# GLM 5.3 Flash + DeepSeek V4.1 Flash 200/day — round 2 (2026-12-28 brief)

Repo: `jaykk99/termux-code`, branch `main`.
Base SHA: `7e48c59f6284ca2db85f74288fc40d41226a7a18`.

## Measured result (real answers only, snapshot 2026-12-29 02:16 UTC)

| Model | Day count | Left to 200 | Real-answer sources | Notes |
| --- | ---: | ---: | --- | --- |
| GLM 5.3 Flash | **85** | **115** | AbliteratedAI 3 + AI Horde GLM Steam 82 | Horde filler was still running in background. Not yet at the 100 Horde-call target. |
| DeepSeek V4.1 Flash | **0** | **200** | none | OVH got HTTP 429 on the single live attempt and parked until the provider reset. |

`/routes usage --json` at the snapshot:

```json
{
  "day": "2026-12-29",
  "glm": { "label": "GLM 5.3 Flash", "used": 85, "usedToday": 85, "leftTo200": 115, "leftToTarget": 115, "target": 200, "realAnswersOnly": true },
  "deepseek": { "label": "DeepSeek V4.1 Flash", "used": 0, "usedToday": 0, "leftTo200": 200, "leftToTarget": 200, "target": 200, "realAnswersOnly": true }
}
```

`/routes usage` printed `GLM today: 85 used, 115 left to 200` and
`DeepSeek today: 0 used, 200 left to 200`. Vireonix `vireonix/auto` had 1
uncounted call and is never counted toward either model.

Horde ledger at the snapshot: `horde-glm-steam` requests 82, answers 82
(GLM Steam model row 82/82). OVH ledger: requests 1, answers 0.

## Task-by-task changes

1. **OVH as a real paced DeepSeek route.** Added `lib/ovh-pacing.mjs` and wired
   it through `lib/no-signup-routes.mjs`, `lib/model-daily-plan.mjs`,
   `lib/agent.mjs`, and `lib/failover.mjs`.
   - Base URL `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1`, model
     `DeepSeek-V4.1-Flash-1017`, no auth header (`auth: none`).
   - 2/min per IP enforced by pacing calls at least **31 s apart**
     (`OVH_PACE_DEFAULT_MS = 31_000`) in the failover precheck, the daily plan,
     and direct `agent.complete`.
   - Short 429s retry with backoff; any 429 that names a reset window parks OVH
     for the full `Retry-After` (up to 7 days) with a plain reason. Failover
     `[call]`/`[provider-error]` and `/routes usage` surface why it is parked.
2. **Live OVH proof: 0/6 answered (honest shortfall).** One real app prompt was
   sent through OVH. It returned HTTP 429; OVH spent 1 request, 0 answers, and
   parked. The attempt captured:

   ```
   [quota] ovh: quota/rate limit (HTTP 429) · 1.1s — skipping that provider for now.
   [provider-error] route=ovh/DeepSeek-V4.1-Flash-1017 http=429 kind=quota/rate limit message=OVH AI Endpoints (no key) HTTP 429
   ```

   `/routes usage` why line:

   ```
   status: cooldown · why: rate-limited (HTTP 429; Retry-After 256273s; parked until 2027-01-01T00:00:00.119Z; provider cap respected, never bypassed)
   ```

   The fallback answered through `vireonix/auto` (uncounted guardrail text), so
   there is no `[call] route=ovh/...` answer line to show. I did **not** retry
   OVH, switch IPs, or bypass the cap. Only 1 of the 6–8 allowed OVH calls was
   spent. The 6-prompt 31 s-apart end-to-end proof still needs a fresh IP/phone
   after the reset.
3. **Horde GLM filler until 200 or queue refusal.** `runHordeGlmFillerLoop` runs
   background slices (max 3 concurrent, separate Horde job IDs, anonymous, no
   fake kudos), re-admits the GLM Steam worker after transient
   `provider_error`/unusable replies (`reAdmitHordeWorker`), counts only usable
   real answers, and stops immediately on a queue refusal. The CLI supports
   `--until-done`.
   - Live-discovered fix: Horde's GLM Steam queue ETA passed the old 300 s
     per-call queue budget, so every slice was abandoned after its 10 s grace
     and re-queued fresh jobs. Raised the filler queue budget to **900 s**
     (`HORDE_FILLER_QUEUE_BUDGET_MS`, commit `67ef22c`).
   - Live-discovered fix: GrexLabs' short Cloudflare cooldown expired mid-run
     and the batch exited at 82/200 instead of trying GrexLabs again and then
     resuming Horde. `runDailyFillBatch` now continues the outer plan loop
     (commit `d0618db`), with a no-network regression test.
   - Live run: `node scripts/glm-deepseek-fill.mjs --family glm --until-done
     --concurrency 3 --slice-size 3 --slice-delay-ms 5000 --max-slices 200
     --max-zero-slices 8`. Horde went from 15 real answers at job start to
     **82** at the snapshot (+67 real Horde answers this job, including slices
     that survived transient queue timeouts). Anonymous queue ETA grew to
     672–933 s per 3-job slice, so the 100 Horde-call target was not reached
     before this report. Process PID 26109 was still running in the background
     writing `/tmp/glm-fill-live-round2c.log`, continuing toward 200/200 or a
     queue refusal.
4. **Honest `/routes usage` and `--json`.** Requests still gate provider caps;
   `answers` counters now record only usable non-truncated replies
   (`recordNoSignupUsage(..., { answer: true })`, `recordNoSignupAnswer`).
   Capacity `usedToday`/usage read real answers for counted rows; Horde/display
   fall back where no answer counter exists. JSON exposes top-level `glm` and
   `deepseek` with `leftTo200`; the CLI `--json` flag regex was fixed in three
   handlers. No configured-model names are printed.
5. **TokenBucket `is_empty` crash fixed.** Added `is_empty()` to the `C1_SCRAPER`
   fixture in `benchmarks/tasks-25/cases-01-05.mjs`, the live-row
   `scraper.py` and `token_bucket.py` (plus their backups), with a Python
   regression test.
6. **`daily capacity sum` test fixed** for the current UTC day in
   `tests/freeseek-vireonix-capacity-2026-12-28.test.mjs`.
7. **Prompt-key ban reset on compacted `continue`.** `slowPromptKeyFor` filters
   the compaction summary (`[Earlier conversation, compacted]`), uses only the
   section after `[Current]` when present, ignores continuation words, and
   falls back to the session id. The CLI passes the real prompt key through, and
   focused tests confirm bans and the per-slice cap survive compacted resumed
   `continue`.
8. **No-network tests.** Added `tests/glm-deepseek-200-round2-2026-12-28.test.mjs`
   (5 tests for tasks 1, 3, 4, 5, 7) to `package.json` `testFiles`; updated
   existing round-2 tests for 31 s pacing, real-answer accounting, and the
   current UTC day.

## Verification

- Focused tests after the final edits:
  `node --test tests/glm-deepseek-200-round2-2026-12-28.test.mjs tests/glm-deepseek-200-fill-2026-12-28.test.mjs tests/freeseek-vireonix-capacity-2026-12-28.test.mjs tests/no-signup-routes.test.mjs`
  → **30 pass, 0 fail**.
- Full suite on the final code:

  ```
  env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw3 VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TEST_CONCURRENCY=1 npm test
  ℹ tests 4960
  ℹ suites 631
  ℹ pass 4960
  ℹ fail 0
  ℹ cancelled 0
  ℹ skipped 0
  ℹ todo 0
  EXIT=0
  ```

- Commits pushed to `main`: `c79fa9d` (OVH pacing, Horde slicing/re-admission,
  real-answer usage, TokenBucket, prompt key, tests), `67ef22c` (900 s Horde
  queue budget), `d0618db` (keep fill batch running past faster-source
  cooldown; fill start timestamp). This report is committed on top.
- `git ls-remote` confirmation is recorded in the final reply.

## What the owner still has to do

1. **OVH 6-prompt proof (still short 0/6).** After `2027-01-01T00:00:00Z` on a
   phone/fresh IP with available OVH allowance (2/min per IP), run 6 real app
   prompts through the route, at least 31 s apart, and check each `[call]`
   line shows `route=ovh/DeepSeek-V4.1-Flash-1017` with the answer/latency.
   Do not retry this VM IP or switch IPs to multiply the cap.
2. **Horde GLM filler to 100/200.** Keep the background filler running or
   restart with the command above. At the snapshot Horde was at 82 real
   answers (GLM 85/200, 115 left); anonymous queue wait was ~11–15 minutes for
   each 3-job slice. It continues automatically in background slices until
   GLM used reaches 200 or the queue refuses.
3. **GrexLabs 100/day (GLM + DeepSeek shared).** Use the phone IP; the cloud
   VM still gets Cloudflare 403. At the snapshot its short cooldown had 43 min
   left and 0 of 100 used.
4. **AbliteratedAI public trial (20/day shared).** Verify in the Playground on
   the phone; today's requests returned HTTP 403 trial verification required.
5. **freeseek DeepSeek (30/day).** The shared enrolment pool returned HTTP 402
   `free_tier_exhausted`; retry later or keep using the paced OVH route when
   its allowance resets.
6. Keep the hard rules: keyless only, no signup/API keys/local weights, never
   bypass a provider cap or switch IPs to multiply one, and no changes to
   refusal/censorship/provider safety logic.
