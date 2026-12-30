# DeepSeek V4.1 Flash Uncensored pinned mode — 2026-12-25

Owner request: make `deepseek-v4-1-flash-uncensored` keep going instead of
stopping when the Venice guest cap is reached. Repo `jaykk99/termux-code`,
based on `main` `21ec29d`; fix commit `93f8368`.

Hard limit respected: **no proxies, IP rotation, VPN, egress tricks or visitor
identity changes were added.** Only honest browser-session switching and the
existing keyless guest route are used. Model/provider refusal and censorship
logic was not changed. No y/N gates were added. This turn stays keyless and
does not turn on an API-key path.

## 1. What happened on `21ec29d` when DeepSeek hit its cap

Before this change, on the new Worker core (`workers/venice-guest/src/core.js`):

- `CAP_SWITCHES` was 2 (initial session + 2 switches = 3 fresh sessions per
  request). `chatWithSwitch` started from the requested DeepSeek model (or
  `preferredModelId` when the default model was requested).
- On a DeepSeek cap, the Worker **did not retry DeepSeek first**. It closed
  the capped browser, opened a fresh browser session, and switched immediately
  to `olafangensan-glm-4.7-flash-heretic` for the same prompt.
- If GLM also capped, it closed that browser and opened another fresh session
  for `venice-uncensored-1-2`. If that capped too, it returned
  `{ ok: false, capped: true }` with the switch list. So DeepSeek got
  **zero fresh retries before the first model switch**; the default request
  tried at most 3 sessions across the 3 models.
- If GLM answered after a DeepSeek cap, the Worker returned GLM's reply as a
  success and set `preferredModelId = GLM`. A later default DeepSeek request
  then started on GLM. A pinned CLI request also went through the same
  `preferredModelId` override, so after a rotation the CLI could be served by
  GLM even though the user picked DeepSeek.
- On the CLI side (`lib/failover.mjs`), a strict guest pin that received a
  capped result expanded the plan to `[GLM, Venice Uncensored, DeepSeek]` and
  cleared the model park, so the CLI did one extra fresh round that tried the
  siblings first and DeepSeek last. Each Worker POST in that round could rotate
  through all three models again. So DeepSeek was not retried first, and when
  all models were capped this could make up to 4 POSTs / 12 browser-session
  attempts in one CLI step.
- The live deployed Worker is still the old build (section 3), whose code has
  the old global UTC-midnight cap and only knows DeepSeek.

## 2. What this change adds (`93f8368`)

### Worker (`workers/venice-guest/`)

- `helpers.js`: `WORKER_TIMING.pinnedCapRetries = 2` (initial session + 2 fresh
  retries = 3 fresh browser sessions maximum).
- `core.js`:
  - `POST { prompt, model?, fresh?, pinned: true }` (also accepts `pin` or
    `pinModel` as aliases) puts the request in pinned mode.
  - In pinned mode the requested model stays fixed: `preferredModelId` is not
    used for selection and is not changed by the reply.
  - On a cap, the Worker closes the browser (`disposeWarm()`), opens a fresh
    browser session, retries the **same** model, and records each fresh retry
    in `switches` as
    `{ from, to: same model, reason: "capped", retry: 1..2, total: 2, pinned: true }`.
  - After 2 fresh retries (3 capped sessions) it returns
    `{ ok: false, capped: true, pinned: true, switches, error: "Cap reached on
    this browser session; pinned to <label>: tried 3 fresh browser sessions and
    all were capped." }`.
  - Default (no `pinned`) is unchanged: it still rotates through DeepSeek,
    GLM 4.7 Flash Heretic and Venice Uncensored 1.2 on fresh browser sessions.
  - `GET /` and `health()` still report `capStrategy: "fresh-browser-session"`,
    now also with `pinnedCapRetries: 2`.

### termux-code

- `lib/agent.mjs`: `callVeniceGuest` sends `pinned: true` when
  `opts.pinned` (or `pinnedGuest`/`pinnedModel`) is passed. Capped responses
  mark `err.pinnedGuest = true`, keep `err.guestSwitches` including
  `retry`, `total` and `pinned`, and successful replies keep the same retry
  fields in `guestSwitches`.
- `bin/termux-code.mjs`: in the direct provider call, a manually chosen guest
  model (`--model`, a saved `/model` pick, or `/model`) passes `pinned: true`.
  Both guest-switch event handlers pass retry fields to `guestSwitchLine`, so
  the CLI prints one short plain line per fresh retry, in normal and clean
  screen modes.
- `lib/failover.mjs`: a capped error marked `pinnedGuest` does not rotate to
  sibling guest models and does not expand the strict pin to GLM/Venice. It
  reports the Worker's fresh-retry switches, leaves the model unparked and not
  marked failed, and ends that pinned walk with the capped error. The next
  request still asks for DeepSeek. Default unpinned guest rotation behavior is
  unchanged.
- `lib/venice-guest.mjs`: `guestSwitchLine` gives
  `venice guest capped; retrying <model> on a fresh browser session (retry N of M)`
  for pinned fresh retries, and keeps the old `switching to ...` line for the
  3-model rotation.

### Docs

Updated `workers/venice-guest/README.md`, `docs/PROVIDER.md`,
`docs/guest-endpoint.md` and the guest model comment in `lib/models.mjs`.

## 3. True limit: live check and local proof

### Live Worker check (no credit spent)

On 2026-12-25 at 20:25:39Z, `GET https://venice-guest.jayomer1234.workers.dev/`
returned:

```json
{"ok":true,"service":"venice-guest","model":"deepseek-v4-1-flash-uncensored"}
```

This is the **old build**: there is no `models` array and no
`capStrategy: "fresh-browser-session"`. The owner's new Worker build is not
deployed there, so a live test of the new build was not possible. I sent
**zero POSTs** to the live Worker and spent **0 guest credits**. The deploy
command remains:

```
cd workers/venice-guest && npm install && npx wrangler deploy
```

### What the repository evidence says about the cap

- `workers/venice-guest/src/core.js` lines 36-40: "The guest budget is about
  **8 text prompts/day on the Worker's egress IP, shared by every model listed
  here**. When it is spent the page shows 'Daily limit reached' ... There is
  no identity rotation here: one egress IP, one budget, and a cap is a cap."
- `workers/venice-guest/src/helpers.js` `cappedResult()`: "Daily limit reached:
  the Venice guest budget on **this egress IP** is spent. Come back tomorrow
  or use another backend."
- `README.md` model table: "~8 prompts/day shared cap".
- `benchmarks/endless-guest-2026-12-25.md` (2026-12-25 earlier live
  observation on the old build): the guest page capped after about 8-15
  prompts per browser session, and the old Worker turned the first cap notice
  into a stop until the next UTC midnight.

The cap notice and Worker comments point to a **per-Worker-egress-IP, per-day
guest budget shared by all guest models**, not a per-browser-session budget.
The older live observation showed a browser-session ceiling too, but without a
live test on the new build I cannot prove whether fresh browser sessions from
the same Worker IP get any new prompts after the cap notice. That is an open
live-measurement item, not a proven reset.

### Local proof (real Worker core + fake browser; NOT live Venice proof)

Command: `node benchmarks/deepseek-pinned-proof.mjs`

Result: **LOCAL PROOF OK** (exit 0). This uses the real
`createVeniceGuestCore` and a **fake browser** whose fake session cap is 2
prompts. It is labeled local: it does not prove live Venice behavior, does not
measure the real cap, and spent 0 guest credit.

Observed:

1. Pinned DeepSeek, 5 prompts: all 5 ok, every `model` was
   `deepseek-v4-1-flash-uncensored`, 3 fake browser launches, 5 page prompts,
   2 fresh-retry lines printed:
   - `venice guest capped; retrying DeepSeek V4.1 Flash Uncensored on a fresh browser session (retry 1 of 2)` (twice, one per cap)
2. Pinned DeepSeek with fake cap 0: `ok=false`, `capped=true`, 3 fresh fake
   browser launches, 2 retry switches (both DeepSeek -> DeepSeek), error:
   `Cap reached on this browser session; pinned to DeepSeek V4.1 Flash Uncensored: tried 3 fresh browser sessions and all were capped.`
3. Default unpinned with fake cap 0: `ok=false`, `capped=true`, 3 launches,
   switches DeepSeek -> GLM 4.7 Flash Heretic -> Venice Uncensored 1.2
   (default 3-model rotation unchanged).

## 4. Honest verdict

If Venice's cap is tied to the Worker's egress IP or guest account per day (as
the cap notice and Worker comments say), then **DeepSeek alone cannot run
endless from one Worker without breaking Venice's rule**. Opening fresh
browser sessions from the same Worker egress IP does not change the visitor
identity; when the shared daily budget is spent, pinned retries will all get
"Daily limit reached" and the Worker will correctly report `capped` after 3
fresh sessions. The 3-model rotation also shares the same budget in that case;
it only helps if the cap is per model or per browser session. I did not add a
proxy, IP rotation, VPN, or any egress/identity trick to get around that rule.

Honest options:

1. **Own Venice API key / paid account with balance** — allowed only if the
   owner changes the earlier "no keys" rule; not added in this turn.
2. **Self-host the model** — run an available uncensored DeepSeek build on the
   owner's own hardware or a server the owner controls; no Venice guest cap.
3. **Keep the default 3-model rotation** — use the existing keyless guest
   route within Venice's cap (only helps where caps are per model/session, and
   still needs the new Worker deployed to get fresh-session switching).
4. **Wait for Venice's daily reset** for more guest prompts; not endless.

## 5. Regression tests

Added 5 tests to `tests/endless-guest.test.mjs` under
`pinned deepseek-v4-1-flash-uncensored mode (2026-12-25)`:

- Worker pinned request stays DeepSeek on a fresh browser retry and records
  retry count (`pinned`, `retry: 1`, `total: 2`, `pinnedCapRetries: 2`).
- Worker pinned request tries DeepSeek on 3 fresh sessions, then reports
  capped; default still rotates models.
- Agent sends `pinned: true` for a picked guest model, preserves retry fields,
  marks `err.pinnedGuest`, and leaves unpinned requests without a pinned flag.
- Failover keeps asking DeepSeek on a pinned cap, emits one plain retry line
  per fresh retry, never switches to GLM/Venice, keeps the model un-parked,
  and the next walk asks DeepSeek again.
- CLI picked DeepSeek sends `pinned: true` and prints one short plain line per
  fresh retry.

Focused runs:

- `tests/endless-guest.test.mjs tests/venice-guest.test.mjs tests/venice-guest-worker.test.mjs tests/all-routes-consistency.test.mjs tests/failover.test.mjs tests/task-routing.test.mjs tests/models.test.mjs tests/user-surface.test.mjs` → 324 tests, 324 pass, 0 fail.
- `tests/cli-once.test.mjs tests/clean-screen.test.mjs tests/narration.test.mjs` → 88 tests, 88 pass, 0 fail.

## 6. Full test suite

Command: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`

Result on the merged tree: exit 0 — 4326 tests, 4326 pass, 0 fail (308.8s). An earlier pre-merge run on `93f8368` was 4317 tests, 4317 pass, 0 fail. `origin/main` advanced to `7a84d52` (audit446 cc claim fix) while this was being pushed, so that tip was merged cleanly into `main` and the suite above is the post-merge run. After that run, `origin/main` advanced again to `e33b8b6` (audit447 money honesty fix); that tip was also merged cleanly, and the affected focused set (endless-guest, models, audit-446, audit-447, business-money-lane, cc-crypto, cc-script) ran 113 tests, 113 pass, 0 fail. The 4326-test full suite above was on the `786f6d8` tree before that last merge.

The suite regenerated `benchmarks/pentest-report.md` (run metadata only); that
artifact was reverted and is not part of this change.
