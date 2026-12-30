# Route wait budget and automatic failover — real-task audit (2026-12-26)

Continuing audit 487 from main `8562c20`; merged current remote main `8658e6a`
(includes audit 489 and audit 490) with this piece.

## What was measured

Two real tasks, same prompts and independent deliverable checks before and after:

- **Money task:** `benchmarks/big-prompts/prompts/05-money-policy.txt` (102,550 chars).
  Deliverable `payouts.json` must contain all 90 exact payouts and `total_payout`
  `1709712.72`; the harness re-checks every value independently.
- **Multi-step task:** `benchmarks/big-prompts/prompts/03-data-analysis.txt` (102,550 chars).
  Deliverable `analyze.mjs` + `report.md`; the harness runs `node analyze.mjs` itself
  and checks exact JSON and the five report lines (`768`, `300122.60`, `128`,
  `52632.70`, `North`).

Both runs used the CLI with `--json --verbose --timeout 1860 --build-budget 1860`
(fresh workspace, `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`, no keys).
Wait and work seconds are the CLI's own `Provider wait:` / `app:` / `elapsed:`
measurements; wall seconds are the runner's real clock. Stop events were scanned
from every run log, including no-answer failures, outage waits and "type continue".

## Before and after (real seconds)

| Task | Sample | Result | Wall s | Provider wait s | App/work s | First action s | Route calls (wasted) | No-answer/stop events |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Data multi-step | before | pass, exit 0 | 165.4 | 162.0 | 2.4 | 51.4 | 7 (2) | 0 |
| Data multi-step | after | pass, exit 0 | **120.7** | **116.9** | 2.4 | **31.2** | 12 (8) | 0 |
| Money 90 payouts | before | pass, exit 0 | 334.0 | 329.2 | 3.7 | 39.1 | 16 (6) | 4 (2 failed routes) |
| Money 90 payouts | after | pass, exit 0 | **504.5** | **468.1** | 35.3 | **30.7** | 45 (30) | 8 (3 failed routes + 1 outage cycle) |

- **Data task:** 44.7s faster (−27%); first action 20.2s sooner. Served workers before:
  horde devstral + inferway qwen4. After: horde Qwen4-35B, devstral, **GLM-Steam-320B**,
  RPBizkit-Gemma4. GLM was included and served a step.
- **Money task:** both samples pass with exact 90 payouts `total_payout 1709712.72`.
  The after sample is slower than the before sample because the live walk needed more
  model steps (15 tool results vs 10) and hit one full-route outage cycle at step 3:
  three raced routes timed out together, the task checkpointed, waited 30s
  (`outage cycle 1/24`), walked again and finished. The full test suite also overlapped
  the last ~2.5 minutes of that run. No single call waited 1860s.
- **Pinned probe (extra):** data task pinned to `qwen/qwen4-35b-a3b-uncensored` passed
  before in 175.4s (provider wait 172.5s, app 1.9s, 3 route calls). The owner's silent
  pinned failure did not reproduce in this sample; the silent-pin path is covered by
  the new regression tests below.

## Fixes

1. **Race the best few working uncensored routes together** —
   `lib/queue-race.mjs`, `lib/failover.mjs`, `bin/termux-code.mjs`.
   Each CLI model call now races up to 3 routes at the same time (`maxConcurrent: 3`,
   `hedgeDelayMs: 0`) instead of starting one lead plus a delayed 2nd route. First valid
   reply wins; losers are aborted and Horde jobs cancelled server-side as before.
   Proven healthy named Horde workers (including `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`)
   stay race-eligible at warm queue eta up to 300s and are kept among the 3 racers.
   Venice-guest remains excluded from races and exact one-call capped.
2. **Automatic failover from a silent pinned route** —
   `lib/failover.mjs`, `bin/termux-code.mjs`.
   Non-guest `--model` / `/model` pins set `pinSilentFallback`: the uncensored fallback
   ladder joins the plan and can race the pin, so a silent pin moves to the next working
   route without user input. A parked pin no longer ends the task at attempt 2, and an
   all-parked silent pin carries a 30s wait so outage survival keeps retrying instead of
   stopping and asking the owner to type `continue`. Guest pins keep exact one-call
   semantics, and direct library strict-pin behavior without the new flag is unchanged.
3. **Per-call wait budget independent of whole-task timeout** —
   `lib/timeouts.mjs`, `lib/failover.mjs`, `bin/termux-code.mjs`.
   Added `callWaitMs` default **150,000 ms** (`TERMUX_CODE_CALL_WAIT_MS` or config
   `callWaitMs`), never above the request's first-token wait. Each model call uses
   `min(providerWaitMs, callWaitMs)` as its chain wait and `routeTimeoutMsFor` caps
   non-guest route attempts at `callWaitMs`. A long `--timeout 1860` still bounds the
   whole task but no longer lets one slow queue own a call; outage survival and the
   whole-task budget decide when every route has truly failed.

## Regression tests

`tests/audit-route-wait.test.mjs` (7 tests, added to `package.json` test list):

- Fix 1: 3 routes start together, first valid answer wins and stops losers; GLM at warm
  queue eta is preflight-eligible and included in the 3-route race.
- Fix 2: silent pin falls over to the next working route and stops the pin; parked pin
  still walks the fallback; all-parked silent pin is waitable, not an early stop.
- Fix 3: default/per-call cap is 150s even with `--timeout 1860`; env override works;
  guest exemption preserved; race timeout uses the cap not the long task timeout.

Focused tests: 7/7 new tests pass; `queue-race`, `timeouts`, `failover`, `audit-461`,
`audit-485`, `audit-487-money`, `hookwatch-lite-phases`, `audit-490` all pass.
Pre-merge full suite: exit 0, 4,610 tests, 4,610 pass, 0 fail, 618 suites (490.9s).
Final merged-tree full suite (with remote audit 490): exit 0, **4,616 tests, 4,616 pass, 0 fail, 618 suites** (418.2s).

## What still fails or waits

- Both same tasks pass after the change; no route silently stops the task or asks for
  `continue` inside the time limit. The money after run still spent 468.1s waiting across
  45 route calls because free Horde queues remained long; it rotated routes and recovered
  automatically instead of dying. That sample was slower wall-clock than the before
  sample, so this change is not claimed as a money-task speedup.
- If every route truly fails for the whole time limit, the CLI still ends with exit 1 and
  a saved checkpoint; that did not occur in these two reruns.
- Venice-guest stays last-resort/pin-only and is never raced or auto-spent.
- No provider limits were raised, no caps dodged, no keys/signup, no proxy/IP tricks,
  and no refusal/censorship/safety logic changed.

## Owner phone action

Pull latest `main` (`git pull`), no keys or signup needed. Nothing else is required to
use the new behavior. If a specific queue should be capped differently, set
`TERMUX_CODE_CALL_WAIT_MS` (default `150000`); to disable racing, set
`TERMUX_CODE_QUEUE_RACE=0`.
