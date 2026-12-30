# Endless venice-guest endpoint — 2026-12-25

Owner request: make the `venice-guest` endpoint (three listed guest models,
default `deepseek-v4-1-flash-uncensored`) serve endlessly instead of stopping
after about 15 prompts for the browser switch; termux-code must fail over and
keep the task going, show a short plain switch line, add regression tests, and
report honestly.

Refusal/censorship logic was not changed. Everything stays keyless. No y/N
gates were added.

## 1. Where the ~15-prompt limit came from (old `main` = 2382192)

The number ~15 is the guest browser session ceiling observed on Venice's
guest page (about 8-15 prompts per browser session). The repository did not
hardcode "15"; it turned the first cap notice into a full stop until the next
UTC midnight:

- `workers/venice-guest/src/index.js` at 2382192:
  - line 83: `let cappedUntil = 0;` (one global value shared by all three models)
  - lines 156-158: `markCapped()` sets `cappedUntil = nextUtcMidnight()` and
    returns `cappedResult()`
  - lines 181, 230, 248, 291, 402: any cap-looking reply calls `markCapped()`
  - lines 252-260 (`chatAgent`) and 409-417 (`chatClassic`): while
    `cappedUntil > Date.now()`, every request returns `cappedResult()` at once
  - line 463 (`fetch` POST): same early `cappedResult()` return
  - lines 453-454: GET reported `capped` and `cappedUntil`
  - line 124: warm browser was disposed only when idle / dead (`lastUsed`,
    `pageAlive`, `browserAlive`); a capped browser/page was never disposed,
    and the model was never rotated. All models shared the same global cap.
- termux-code side at 2382192:
  - `lib/venice-guest.mjs` lines 53, 89-97, 108-110, 123-124: cap state saved
    with `cappedUntil = next UTC midnight`; status said "capped until ... parked"
  - `lib/agent.mjs` lines 1987-1991: while parked, `callVeniceGuest` refused
    without sending any request ("no request sent")
  - `lib/failover.mjs` line 583: `VENICE_GUEST_CAPPED_PARK_MS = 12h`;
    lines 2072-2079: on a capped attempt the whole `venice-guest` provider was
    parked for that cap; line 3038: generic quota branch called `parkQuota`;
    line 1761: fallbacks never included venice-guest (strict pin burned only
    one pinned model); line 2625: parked guest model skipped.

So one cap notice stopped all three models, left the capped browser open, and
termux-code parked the route for the rest of the day. That is the stop after
about 15 prompts.

## 2. What changed

### Worker (`workers/venice-guest/`)

- `src/core.js` (new, extracted from old `index.js`; `src/index.js` is now a
  thin Puppeteer wrapper):
  - no global `cappedUntil` / midnight park; GET reports `capped: false`,
    `cappedUntil: null`, `capStrategy: "fresh-browser-session"`,
    `sessionResets`, `lastCapAt`
  - on a cap inside `chatWithSwitch` (lines ~262-316): disposes the capped warm
    browser/page (`disposeWarm()` at ~299), counts a session reset, rotates to
    the next listed model via `nextModelId` (~311) and retries the same prompt
  - keeps a `preferredModelId` (~268, 286) after a switch so load spreads
    across DeepSeek V4.1, GLM 4.7 Heretic and Venice Uncensored 1.2 on later
    requests instead of snapping back to the default every time
  - `capSwitches` = 2 per request; if even those are capped, returns
    `{ ok:false, capped:true, switches }` and leaves no warm browser, so the
    next request starts fresh again (no midnight wait)
  - `POST { fresh:true }` drops the warm browser and starts a fresh session
  - warm browser reuse remains the fast path while a session works
- `src/helpers.js`: `WORKER_TIMING.capSwitches = 2`, added `nextModelId`;
  legacy `nextUtcMidnight` / `cappedResult` kept unchanged for existing tests.
- `src/index.js`: rewritten thin entry using real `@cloudflare/puppeteer` and
  `createVeniceGuestCore`.
- `README.md`: limits section updated to the new cap-switch behavior.

### termux-code

- `lib/agent.mjs`: removed persisted day-park refusal; `VENICE_GUEST_TIMEOUT_MS`
  240s; after a cap sets `err.sessionReset = true`, records cap state with
  `cappedUntil: Date.now()` (already expired), sets `veniceGuestFreshNext` so
  the next POST sends `fresh:true`, and returns Worker `switches` as
  `guestSwitches` (~1963, 2007-2014, 2031-2034, 2082-2087).
- `lib/failover.mjs`: `VENICE_GUEST_CAPPED_PARK_MS` legacy value 15m (unused
  for caps), route timeout 300s; capped guest attempt parks only that model
  30s and never parks the provider for the day; emits `guest-switch` events
  for Worker-internal switches and guest model switches; strict guest pin now
  expands on a cap to all sibling guest models plus a fresh retry of the
  current model (`guestExpanded`, lines ~3055-3066); `clearModelPark` added
  (~792) so the fresh retry round is not skipped as parked. Ordinary
  non-cap guest failures still keep the old exact-pin behavior.
- `lib/venice-guest.mjs`: added `guestSwitchLine`; default cap state now
  expired at once; status text says capped → next request switches fresh
  browser/model.
- `bin/termux-code.mjs`: removed persisted park seeding; prints the short line
  `venice guest capped; switching to <model> on a fresh browser session` on
  `guest-switch` events, including clean-screen/compact one-shot output
  (lines ~2573, ~2753).
- `lib/models.mjs`: guest model comments/quota updated (keys/prices/refusal
  logic untouched); docs `docs/PROVIDER.md`, `docs/guest-endpoint.md` updated.

## 3. Regression tests

New file `tests/endless-guest.test.mjs` (added to `package.json` `testFiles`),
9 tests, all passing:

- Worker core: 25 prompts in a row with fake browser cap 8 → all 25 ok,
  fresh browser sessions, switches across all three models, no midnight cap
- Worker core: exhausted cap switches leave no parked endpoint; next request
  starts a fresh browser again
- Worker core: `fresh:true` drops the warm page
- Worker core: `nextModelId` cycles the three listed models
- failover: capped guest walks DeepSeek → GLM → Venice Uncensored and emits
  `guest-switch` events
- failover: single-model strict pin gets a fresh-session retry round and
  succeeds
- failover: capped errors are quota-classified but never day-parked
- agent: cap reply records an expired state, next call sends `fresh:true`,
  Worker switch list is returned
- agent: a legacy capped state file running to UTC midnight is ignored

These fail on old code: old Worker returns `capped:true`/no `switches` after
the first cap and keeps the global `cappedUntil`; old failover/day-park code
parks the provider for 10+ hours and never emits guest-switch events.

Existing tests updated where they asserted the old day-park behavior:
`tests/venice-guest.test.mjs`, `tests/all-routes-consistency.test.mjs`,
`tests/failover.test.mjs`, `tests/models.test.mjs`.

Focused run:
`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test tests/endless-guest.test.mjs tests/venice-guest.test.mjs tests/venice-guest-worker.test.mjs tests/all-routes-consistency.test.mjs tests/failover.test.mjs tests/agent.test.mjs tests/models.test.mjs tests/cli-once.test.mjs tests/clean-screen.test.mjs tests/narration.test.mjs`
→ 405 tests, 405 pass, 0 fail.

## 4. Real run proof (local stand-in vs live)

Live deployed Worker is still the OLD build at 2026-12-25T19:31:01Z:
`curl https://venice-guest.jayomer1234.workers.dev/` returns
`{"ok":true,"service":"venice-guest","model":"deepseek-v4-1-flash-uncensored"}`
(no `models` list, no `capStrategy`). No Cloudflare credentials or `wrangler`
are present in this workspace, so a live deploy and live 25-prompt / real
Venice multi-file run are blocked here. I did not spend any guest credit.

Local proof through an actual HTTP server running the real new
`createVeniceGuestCore` with a fake browser (each browser session caps at 8
prompts, matching the old ~15-prompt ceiling):

Command: `node benchmarks/endless-guest-proof.mjs`

Results (`PROOF OK`):

1. 30 plain prompts in a row through HTTP: 30/30 ok, 3 switches, 4 browser
   sessions, 30 page prompts. Models spread across all three: prompts 1-8
   DeepSeek, 9-16 GLM 4.7 Heretic, 17-24 Venice Uncensored 1.2, 25-30
   DeepSeek. Printed switch lines:
   - `venice guest capped; switching to GLM 4.7 Flash Heretic on a fresh browser session`
   - `venice guest capped; switching to Venice Uncensored 1.2 on a fresh browser session`
   - `venice guest capped; switching to DeepSeek V4.1 Flash Uncensored on a fresh browser session`
2. Real keyless termux-code CLI one-shot multi-file task with strict pin
   `--model venice-guest/deepseek-v4-1-flash-uncensored` through the same
   endpoint: wrote 20 `fileNN.txt` files, `test.mjs`, `package.json`, ran
   `run_tests` (`npm test` passed), exit 0, changed 23 files, 23 page prompts,
   3 fresh browser launches, and 3 switch lines shown in CLI output:
   - GLM 4.7 Flash Heretic (Venice guest) on a fresh browser session
   - Venice Uncensored 1.2 (Venice guest) on a fresh browser session
   - DeepSeek V4.1 Flash Uncensored (Venice guest) on a fresh browser session

Limits of this proof: the browser is a fake local browser and the endpoint is
a local HTTP server around the real Worker core, not the deployed Cloudflare
Worker. It proves the code path, cap handling, failover, spread, switch lines,
and task completion past the old limit; it does not prove live Venice behavior
or the old build on Cloudflare. Owner must deploy first (below).

### Exact deploy command the owner must run

```
cd workers/venice-guest && npm install && npx wrangler deploy
```

If wrangler is not logged in on that machine, run `npx wrangler login` first.
After deploy, `curl https://venice-guest.jayomer1234.workers.dev/` should show
the three-model list and `capStrategy:"fresh-browser-session"`. Then run the
real keyless task on the phone with the updated `main`.

## 5. Full test suite

Command: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`

Result: exit 0 — 4286 tests, 4286 pass, 0 fail. (The suite regenerated `benchmarks/pentest-report.md`; that test artifact was reverted and is not part of this change.)

`origin/main` advanced while this was being pushed (audit442/443 commits, up to 1ca20a1), so that tip was merged cleanly into `main`. After the merge the focused affected set (endless-guest, venice-guest, venice-guest-worker, all-routes-consistency, failover, agent, models, cli-once, clean-screen, narration, audit-442, audit-443) ran 418 tests, 418 pass, 0 fail, and the local proof script was rerun with the same PROOF OK result.
