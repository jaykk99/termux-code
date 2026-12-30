# Provider timeout + failover + 403 cooldown — round 11 (2026-12-29)

Follow-up to round 10 (`cc03e19d`) for the owner's phone session that looped
`provider unavailable (abliteratedai): no answer after 7s` and ended on
`Next: type continue`.

## What was found

- **Reasoning route cut short:** `routeTimeoutMsFor` in `lib/failover.mjs`
  applied the 12 s `FAST_DIRECT_ROUTE_WAIT_MS` cap to every non-Horde route
  under `fastRoutePreference`, including `abliteratedai/deepseek-v4.1-flash-abliterated`
  and `abliteratedai/glm-5.3-flash-abliterated`. `policyFor` in `lib/agent.mjs`
  also cut every no-signup route's buffered header wait to 15 s. The owner's
  live measurement at 17:25 UTC was DeepSeek answering `"OK"` in **2443 ms**
  with `max_tokens: 300`; with `max_tokens: 8` the same route returned
  `content: null` with reasoning text, proving reasoning answers need more
  than a tiny probe or a 12 s cap. The displayed `7s` in the phone report is
  the turn's elapsed provider time rounded, not a 7000 ms constant.
- **403 gate not persisted in the default race path:** sequential failover
  called `applyNoSignupRestForError`, but the default two-route `queueRace`
  path called `completeFn` directly. A `403 trial_verification_required`
  therefore did not mark AbliteratedAI capped in `no-signup-caps.json` on the
  default route, so the next auto-continue slice could re-hit the same gate.
- **Manual pin family filter blocked the uncensored fallback:** `directTurn`
  filtered `--uncensored-only` manual pins to the pinned family, excluding AI
  Horde GLM Steam. A non-uncensored manual pin could also fall to a filtered
  substitute (`vireonix/auto` returned an internal-guardrails refusal in the
  before probe).
- **Provider outage auto-continue had no backoff and repeated the same
  outage:** clean-screen endings always printed
  `Next: type continue...`, even for `provider_error` / `provider_wait_limit`.

## Before evidence

- Live probe on a fresh temporary HOME (`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`):
  - `--model abliteratedai/deepseek-v4.1-flash-abliterated` (pinned):
    `[route] pinned route abliteratedai/deepseek-v4.1-flash-abliterated failed (capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground or use a personal key; route rests until 00:00 UTC); answered by vireonix/auto.`
    Answer was `Unable to answer question due to internal guardrails` — wrong
    fallback, not uncensored.
  - `--uncensored-only --model abliteratedai/deepseek-v4.1-flash-abliterated`
    timed out at 75 s and only showed `Next: type continue` after retries.
  - Fresh temp HOME caps showed `requests:1, capped:true` only after the
    sequential timeout, not from the default race path.
- Focusing existing tests before the fix: `routeTimeoutMsFor({fastRoutePreference:true, routeTimeoutMs:55_000}, 0, abliteratedai/deepseek...)` returned `12000`, not `55000`.
- Round 11 VM live probe at 17:47 UTC retried the real AbliteratedAI endpoint
  with the short `OK` prompt and got HTTP 403 `trial_verification_required`
  from the VM egress. Therefore no fresh live uncensored answer from this VM;
  the 2443 ms measurement above is the owner's real-route measurement.

## Changes landed

- `lib/timeouts.mjs`: added `ABLITERATEDAI_ROUTE_WAIT_MS = 55_000` and
  `ABLITERATEDAI_CONNECT_MS = 45_000`, documented from the 2443 ms measured
  answer and the `max_tokens: 8` reasoning-only probe.
- `lib/failover.mjs`:
  - `routeTimeoutMsFor` excludes AbliteratedAI from the 12 s fast cap and keeps
    up to the 55 s measured-latency route budget (bounded by caller per-call
    wait); both `deepseek-v4.1-flash-abliterated` and
    `glm-5.3-flash-abliterated` keep their ids.
  - `queueRace` submit wraps no-signup errors with `applyNoSignupRestForError`,
    so a 403 gate persists the cap/cooldown even on the default race path.
  - Race timeout attempts park the route for the slice and model parks the
    timed-out route, preventing a same-route retry loop.
- `lib/agent.mjs`: AbliteratedAI's no-signup header/connect wait is 45 s
  instead of 15 s; other no-signup routes keep the existing 15 s cap.
- `bin/termux-code.mjs`:
  - Manual-pinned direct turns prioritize uncensored fallbacks (including Horde
    GLM Steam when in the catalogue) after the pin; `--uncensored-only` no
    longer family-filters away eligible uncensored fallbacks.
  - 403/capped failures print cooldown wording via `formatRouteCooldown`
    instead of the generic provider line; no "not a code defect" on that path.
  - Provider-outage auto-continue sleeps a bounded backoff before its one
    retry (`1s`/`2s`/`4s`), skips the provider open-error as the continuation
    target, and stops once with a clear `/resume` reason.
  - Clean-screen `Next:` uses `cleanScreenNextLine`: provider outages show
    `Next: the free service stopped answering — stopped here instead of
    retrying the same outage; /resume retries when it is back.` instead of
    `Next: type continue` (wording avoids provider plumbing words so the clean
    screen invariant holds).
- `lib/not-done.mjs`: provider-stop decisions return `providerBackoffMs`, stop
  after one failed retry with a clear one-line reason, and expose
  `cleanScreenNextLine`.
- `lib/error-clarity.mjs`: added `formatRouteCooldown` (category
  `provider_unavailable`, code `PROVIDER_COOLDOWN`, route + cooldown wording,
  no code-defect phrase).
- `lib/only-two-models.mjs`: updated the family helper comment to document
  preferred family ordering without filtering provider-failure fallback.
- `tests/cli-once.test.mjs`: updated the provider wait-limit clean-screen
  expectation from `Next: type continue` to the outage stop line.
- Added `tests/provider-timeout-failover-2026-12-29.test.mjs` covering:
  1. measured-latency AbliteratedAI budget (55 s route, 45 s connect, both
     DeepSeek/GLM ids, 12 s fast route unaffected);
  2. failover on provider timeout to Horde GLM without retrying the dead route;
  3. 403 `trial_verification_required` -> caps/cooldown + failover + sibling
     skipped + no same-route retry;
  4. default race-path 403 persists the cap/cooldown and fails over;
  5. manual pinned uncensored route can fall through to Horde GLM;
  6. 403 cooldown wording (no "not a code defect");
  7. provider outage auto-continue: bounded backoff once, then stop with clear
     `/resume` reason and no `type continue` clean-screen line.

## After evidence

- Focused suite (round 11 file + round 10 + snag/error clarity):
  23 tests, 22 pass initially, 1 test regex bug fixed -> all pass.
- Focused suite (round 11 + auto-continue + audit 378/385/389/391/485 +
  task-report): **77 tests, 77 pass, 0 fail**.
- Focused suite (audit-route-wait + fast-routes + cli-once):
  **75 tests, 75 pass, 0 fail**.
- Focused suite after wording fix (round 11 + cli-turn): **106 tests, 106
  pass, 0 fail**.
- First full-suite run: 5019 tests, 5016 pass, 3 fail — the 3 failures were
  `tests/cli-turn.test.mjs` clean-screen assertions rejecting the words
  "provider route" in the new Next line; fixed in `cleanScreenNextLine`
  ("the free service stopped answering") and rerun cleanly (see below).
- Live VM probe after the fix on fresh temp HOME (`--model
  abliteratedai/deepseek-v4.1-flash-abliterated --uncensored-only
  --provider-wait 10 --outage-wait 0 -p "Reply with the single word OK."`):
  - exit 1, clear stop after one retry:
    `I stopped. provider route unavailable again after one retry; stopped
    instead of looping on the same outage. I saved the work; type /resume to
    retry when the provider is back.`
  - clean-screen ending:
    `Next: the free service stopped answering — stopped here instead of
    retrying the same outage; /resume retries when it is back. /details shows
    the full report.`
  - temp caps file persisted:
    `"abliteratedai": { "capped": true, "cappedReason": "trial verification
    required (HTTP 403); verify in the Playground or use a personal key; route
    rests until 00:00 UTC" }`
  - No uncensored model answered from this VM (AB 403), so this run is covered
    by regression tests plus the owner's earlier 2443 ms real DeepSeek answer;
    no new live uncensored answer is claimed.
- Real HOME `~/.termux-code` hash before and after: `3d7a7299eecc382a02c10c23e3a3ef61aae246d491a6586beea453c88fa1a8a6` (unchanged).

## Full suite

- Exact command:
  `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TEST_CONCURRENCY=1 npm test`
- Result after wording fix: **5019 tests, 5019 pass, 0 fail, 631 suites,
  937.9 s** (log `/tmp/round11-suite.log`; exact command above).
- Full-suite side effect: `benchmarks/pentest-report.md` was regenerated by the
  suite and reverted before commit; `~/.termux-code` hash stayed unchanged.
