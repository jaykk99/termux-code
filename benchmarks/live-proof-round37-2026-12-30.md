# termux-code round 37: AbliteratedAI first pick and live counting on merged main — 2026-12-30/31

Starting main: `149d44bb24465d7f718d4b58e1d1b64bdd9debd8` (round 36 push). Scope: termux-code app code, tests, and this report under `benchmarks/` only. No files under `workers/` changed. No refusal/censorship logic changed. No key was requested or sent. No cap was bypassed or rotated.

## Result summary

- **Counted lines from AbliteratedAI: 0.** The route was put first and was picked first while its gate answered (`p3`: `Route gate: use abliteratedai/deepseek-v4.1-flash-abliterated (sentinel yes, 4326ms)`), but the real slice step got HTTP 403 `trial_verification_required` and fell through with the reason printed. After that the trial returned 403 for both models, including the short gate probes.
- **Counted lines on merged code (other routes): 144** (all from `p5`, slice counted by the app and verified by independent `node --test` 4/4 pass).
- **Running total: 8,640 + 144 = 8,784 / 20,000** (11,216 short). AbliteratedAI contributed 0.
- **Baseline (fresh checkout at `149d44b`):** exit 1, 5,285 tests, 643 suites, 5,284 pass, 1 fail (`tests/model-switch.test.mjs:113` timed out 90s under load; focused rerun in the same baseline worktree passed in 4.0s). Log `/tmp/r37baseline.log`.
- **Final full suite before the owner merge:** exit 0, **5,291 tests, 643 suites, 5,291 pass, 0 fail** (529.8s). Log `/tmp/r37full37.log`.
- **Final full suite after merging owner main `ee329fc` (PR #538):** exit 0, **5,298 tests, 643 suites, 5,298 pass, 0 fail** (640.0s). Log `/tmp/r37full37c.log`. Merge commit `12a0b17`.
- **Real HOME hash:** `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b` before and after (matches baseline).
- `git diff --stat -- workers/` empty.

## What changed (with regression tests)

1. **AbliteratedAI stays in the route gate and is first while it answers.** New `gateCandidateAllowed(model)` in `lib/route-precheck.mjs` allows both AbliteratedAI text-tool models (and horde text-only routes) and excludes the other text-only chat routes. `runRoutePrecheck(..., { prefer })` sorts passers by preference then latency. New `gateRoutePriority()` in `lib/slices.mjs` gives AbliteratedAI priority 0 and other routes 1. `createGateRouteState` / `pickGateRoute` pick zero-failure routes first, AbliteratedAI before other zero-failure routes, then gate ms; after a failure they fall through to the existing gate-ms order and drop a route at 2 failures.
2. **One larger slice per request.** `SLICE_DEFAULT_COUNT = 1`, `SLICE_TARGET_NEW_LINES = 600`; explicit `sliceCount` still splits up to 6. Default plans now use one slice even with 8 exports.
3. **Compact one-slice prompt and no start-note bloat.** `slicePrompt` uses a compact wrapper; in `turn()` slice mode skips the layered start notes and the big-build note. `compactAbliteratedSystem` is ~869 chars with tool names only (all 53 names still listed; full signatures were too long). This brought the real prompts under 3,500 chars (`p1` first step 3,421; `p3` ~2,781; `p4` ~2,899; `p5` ~2,521 measured by stub) after the first live `p1` buggy attempt sent 12,238 / 16,725 chars.
4. **Money-report false positive fixed.** `isMoneyReportTask` strips `TECH_CRYPTO_RE` and returns false for build tasks naming source and test files (the old check fired on `node:crypto` + README and on ledger/currency).
5. **Tests.** New `tests/round37-open-route-live-2026-12-30.test.mjs` (6 regression tests: gate candidates, abliterated priority and fall-through, gate prefer, prompt fits and keeps user prompt, money false positive, one larger slice). Updated `tests/round31-green-slices-2026-12-30.test.mjs`, `tests/round33-deterministic-fixers-2026-12-30.test.mjs`, `tests/abliterated-length-gate-round14-2026-12-30.test.mjs` for 600 target/one slice and the compact prompt. Added the new test file to `package.json`.

## Route gate on the four real prompts (fresh HOME + workspace per prompt, merged code)

Commands: `HOME=/tmp/r37live/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" --headless --all-models -m apiaifree/free-ai -C /tmp/r37live/ws/pN --output-format stream-json --max-turns 40 --timeout 300 --provider-wait 300 --outage-wait 0 --no-update-check`. `--wait-for-reset` OFF.

| Prompt | Gate passed | Chosen route | AbliteratedAI gate | Slice result | Counted / attempted | Independent `node --test` | CLI exit |
| --- | --- | --- | --- | --- | --- | --- | --- |
| p1 URL shortener | 12/24 | `apisfreellm/free-ai` (1717ms) | both models 0 answers (fresh HOME caps: 5 requests each, 0 answers total including side calls) | not counted: independent test failed (13 tests, 1 failed), repairs 3 | 0 / 278 | fail: `tests/shortener.test.js` assertion `out.includes("error: not found")` false | 1 |
| p3 dependency resolver | 11/24 | **`abliteratedai/deepseek-v4.1-flash-abliterated`** (4326ms) | DeepSeek gate 200 (1 answer, 4326ms); GLM 403; step 1 DeepSeek 403; 3 requests, 1 answer | not counted: independent test failed (4 tests, 1 failed), repairs 3 | 0 / 326 | fail: `tests/resolver.test.js:84` `ReferenceError: require is not defined` | 1 |
| p4 expense ledger | 8/24 | `flm/auto` (2734ms) | both models 0 answers (fresh HOME caps: 4 requests each, 0 answers total) | not counted: independent test failed (1 test, 1 failed), repairs 3 | 0 / 433 | fail: `tests/ledger.test.js:10` `ReferenceError: beforeAll is not defined` | 1 |
| p5 URL shortener | 9/24 | `apiaifree/free-ai` (2367ms) | both models 0 answers (fresh HOME caps: requests 4 DS / 3 GLM, 0 answers total) | **counted**: done/verified, test passed (4 tests), repairs 1 | **144 / 144** | **pass 4/4** | 1 (see below) |

Step routes used (app `[step]` lines, including repair steps): p1 23 `apisfreellm/free-ai`; p3 1 `abliteratedai/deepseek-v4.1-flash-abliterated` + 44 `apiaifree/free-ai`; p4 33 `flm/auto`; p5 29 `apiaifree/free-ai`.

p3 first pick and fall-through (real log):
- `[gate] 11/24 routes passed real coding gate`
- `Route gate: use abliteratedai/deepseek-v4.1-flash-abliterated (sentinel yes, 4326ms)`
- `[step] slice 1 step 1 · route abliteratedai/deepseek-v4.1-flash-abliterated · 140ms · failed: HTTP 403: capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground at https://abliteratedai.io/playground or use a personal key`
- `[route] step 1: failed abliteratedai/deepseek-v4.1-flash-abliterated — auth/access: ... · wait 0.14s`
- `slice resumed after step 1 (route abliteratedai/deepseek-v4.1-flash-abliterated failed: HTTP 403 ...)`
- Next step went to `apiaifree/free-ai`; the run continued to independent test and did not count (model test bug). Log `/tmp/r37live/log-p3.txt`.

### AbliteratedAI pool accounting and failures (real codes)

- Owner probe before this round: 2 requests, both HTTP 200 (per brief).
- First `p1` attempt on the un-fixed code (`/tmp/r37live/log-p1.txt`, not used for counting): gate 2 answers (200), then step 1/2 got HTTP 403 prompt-size gate with measured 12,238 / 16,725 chars (shown as `HTTP 500: AbliteratedAI trial refuses prompts longer than about 3,500 characters`). Local caps: 6 requests, 2 answers. This exposed the prompt bloat fixed above.
- `p3`: gate DeepSeek 200 (4326ms), GLM 403; step DeepSeek 403 at 140ms → `trial_verification_required`. Local caps 3 requests, 1 answer; route capped for the day at 01:31:20 UTC in that HOME.
- `p5` gate, `p1` fixed gate, `p4` gate: both AbliteratedAI models returned 403 (0 answers in 1–2ms at gate time), so the gate chose the other routes. The pool/trial verification was exhausted after `p3`; no further pump or reset wait was attempted.
- Observed side issue (not fixed in this round): after the gate dropped AbliteratedAI, repair/finish side calls still sent extra AbliteratedAI requests (fresh HOME caps totals: p5 7, p1 10, p4 8 requests, all 0 answers; `capped` stayed false because those calls did not record the short-body 403 as a cap). It did not change the counted result, but repair calls should honor the gate lease/cap state in a follow-up.

### Failure details for non-counted slices

- p3: app `Counted lines: 0 (workspace files: 326)` / `Attempted lines: 326`; independent test fails at `tests/resolver.test.js:84` with `ReferenceError: require is not defined` (test used CommonJS `require` in an ESM project). 3 repairs could not fix the protected test.
- p1: app `Counted lines: 0 (workspace files: 278)` / `Attempted lines: 278`; independent test fails one assertion: `assert.ok(out.includes("error: not found"))` was false at `tests/shortener.test.js:113` (app repair reported line 104 expected true, actual false). 3 repairs failed.
- p4: app `Counted lines: 0 (workspace files: 433)` / `Attempted lines: 433`; independent test fails at `tests/ledger.test.js:10` with `ReferenceError: beforeAll is not defined` (missing `node:test` import); 3 repairs failed.
- p5: app `Counted lines: 144 (workspace files: 144)`, `Slices: 1 planned · 1 counted · 144 counted lines`; independent `node --test tests/shortener.test.js` passes 4/4. The CLI still exited 1 with `stop_reason: open_errors` and a stale partial report from the repair sub-run (`tests/shortener.test.js` listed as missing even though the final files hold 144 lines and the test passes). Report this as observed; counted lines follow the brief's final-file + independent-test bar.

## Checks run

| Check | Command | Result |
| --- | --- | --- |
| Syntax | `node --check` on edited files | Pass. |
| Focused regression tests | `node scripts/run-tests.mjs` on 11 related test files | 79/79 pass (log `/tmp/r37focused.log`). |
| Baseline full suite | fresh temp worktree `/tmp/r37base` at `149d44b`, fresh HOME `/tmp/r37basehome` | Exit 1: 5,285 tests, 5,284 pass, 1 fail (`tests/model-switch.test.mjs:113` timeout; focused rerun passed 4.0s). Log `/tmp/r37baseline.log`. |
| Final full suite, pre-owner-merge | `env -u TMUX -u TMUX_PANE HOME=/tmp/r37full37 TMUX_TMPDIR=/tmp/r37full37 VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` | **Exit 0: 5,291 tests, 643 suites, 5,291 pass, 0 fail** (529.8s). Log `/tmp/r37full37.log`. |
| Focused tests on merged code | `node scripts/run-tests.mjs` on round37, round31, round33, round14, round36, and owner `exact-files-planner-failover` tests | 34/34 pass. |
| Final full suite after merging owner `ee329fc` | `env -u TMUX -u TMUX_PANE HOME=/tmp/r37full37c TMUX_TMPDIR=/tmp/r37full37c VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` | **Exit 0: 5,298 tests, 643 suites, 5,298 pass, 0 fail** (640.0s). Log `/tmp/r37full37c.log`. |
| Independent slice test p5 | `cd /tmp/r37live/ws/p5 && node --test tests/shortener.test.js` | Pass 4/4, 0 fail. |
| Real HOME isolation | `find "$HOME/.termux-code" -type f -print0 \| sort -z \| xargs -0 sha256sum \| sha256sum` | `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b` (matches baseline). |
| Workers untouched | `git diff --stat -- workers/` | Empty. |

## Honest limits

- Live counted lines from AbliteratedAI were not obtained: the one gate-200 real run (`p3`) got HTTP 403 `trial_verification_required` on step 1, then the trial returned 403 for both models.
- The live proof ran on the code in commit `8022002` (based on round 36 main `149d44b`). While this round was running, the owner pushed `ee329fc` (PR #538); it was merged in `12a0b17`, focused tests passed 34/34, and the post-merge full suite passed 5,298/5,298. Live prompts were not re-run after that owner merge; the merge kept the round 37 gate, priority and one-slice behavior.
- `p5` counted 144 lines but the CLI exit code/report was inconsistent (`open_errors` / stale repair report); not fixed here.
- Repair/side calls still probed AbliteratedAI after gate failure (observed, not fixed); follow-up needed to pin repair calls to the gate lease and record short-body 403 as a cap.
