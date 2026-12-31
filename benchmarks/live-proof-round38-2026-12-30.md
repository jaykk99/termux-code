# Live proof — round 38 (route lease + honest exits)

Date: 2026-12-30/31 UTC · base main: `2918ad24041da7727b8f0b4a91c7b429a5d18c95` · work branch: `freebuff/0e2192963a62eb3eca0e0179`

## What changed

- **Route lease.** In `lib/agent.mjs`, a request error that means capped, trial-gated, or a short-body 403 is marked on the provider for the run and wrapped as `NO_SIGNUP_DAILY_CAP`. A capped route gets no further requests in that run, including repair, finish, report, and side calls. `shouldRestNoSignupOnError` in `lib/no-signup-routes.mjs` now only treats a 403 as the capped AbliteratedAI reason when the body has a cap/verification signal, not because the provider label contains the word "trial". Regression tests prove one request across gate, step, repair, finish, report, side and failover.
- **Trial spend.** `addReservedTrialRoutes` in `lib/route-precheck.mjs` reserves uncapped AbliteratedAI trial models for the first real slice instead of spending them on gate probes; capped providers are excluded via `noSignupCapsSnapshot` (also imported in `bin/termux-code.mjs`).
- **Honest exits and reports.** `applySliceRunConclusion` in `lib/slices.mjs` sets verified state, clears stale `open_errors`/unverified fields, restores the original prompt in `metrics.reportPrompt`, and keeps the report tied to this run. Nested slice repair/syntax turns use `subTurn: true` with separate metrics, and their reports/flushes are suppressed until the outer slice conclusion. The p5-shaped regression test (`every slice counted and test passed is verified, exits-ready and reports this run not stale repair`) passes.
- `tests/round38-route-lease-2026-12-30.test.mjs` added to `package.json` (`testFiles`).

## Live proof

Shared test HOME: `/tmp/r38live/home`; fresh workspace per prompt; no `--wait-for-reset`, no key signup, no cap bypass, no probe loops. Prompts are the round-37 p1/p3/p4/p5 prompts.

### AbliteratedAI trial pool

- On the first real slice step (p5, `deepseek-v4.1-flash-abliterated`), the route answered **HTTP 403 trial verification required in 167ms**. It was marked capped for the run immediately.
- Shared caps file after all runs: `abliteratedai`: **requests 1, answers 0, capped true**, reason `trial verification required (HTTP 403); verify in the Playground at https://abliteratedai.io/playground or use a personal key`.
- No further AbliteratedAI request was sent after that cap (no GLM request, no repair/finish/report/side request).
- Because the pool did not allow even one real slice, the counted DeepSeek slice requested by the brief could not be produced. No rotation or bypass was attempted.

### Prompt runs (final-file counting only, N <= M)

| prompt | final status | exit | counted lines | attempted final-file lines | model(s) that did the work / notes |
| --- | --- | --- | ---: | ---: | --- |
| p1 URL shortener | interrupted by external runner 420s cap (`EXIT=124`) after slice repair started | 124 | 0 | 320 | `apisfreellm/free-ai` (9 steps); not completed, so not counted |
| p3 ordered event resolver | completed, not counted: `README.md` missing, test file did not import `node:test`, 0 declared test cases and exact 4 required; independent run passed 1 test | 1 | 0 | 513 | `flm/auto` (26 steps); report Goal is the original prompt, no stale repair report |
| p4 ledger | interrupted by external runner 420s cap (`EXIT=124`) after 9 steps; no test file yet | 124 | 0 | 226 | `apiaifree/free-ai` (9 steps); not completed, so not counted |
| p5 URL shortener (final fresh run in `/tmp/r38live/ws/p5b`) | completed, not counted: `tests/shortener.test.js` declares 12 tests (exactly 3 required); independent run failed 2 of 12; 3 repairs exhausted | 1 | 0 | 261 | `apisfreellm/free-ai` (44 steps); report says incomplete, Goal is original prompt, `Slices: 1 planned · 0 counted · 0 counted lines` |

Earlier p5 attempts are repeats of the same prompt and were not counted (attempt 1 killed at step 20 after the DeepSeek 403; attempt 2/resume completed not counted: 11 tests vs exactly 3 required, 194 lines, exit 1). They are not added to totals.

- **Counted slices:** none in this round. **No model produced a counted slice** in these live runs; all completed runs counted 0.
- **Attempted lines (not counted):** 320 + 513 + 226 + 261 = **1,320** final-file lines across the four prompts.
- **Running total:** 8,784 + 0 = **8,784 / 20,000** (11,216 short of the target).
- **What was verified live:** the one-request cap lease (one real DeepSeek 403, then zero further AbliteratedAI requests), trial reservation not spending AbliteratedAI on gate probes, fallback runs' honest exit 1 and original-prompt report when a slice is not counted, final-file counting (`N <= M`), and the independent `node --test` bar.
- **What is partial:** no live counted slice or live exit-0 counted report was produced, because fallback models failed the test-count/README spec (p3, p5) or the external 420s runner cap interrupted the run (p1, p4). The exit-0 counted path is covered by the p5-shape regression test and the earlier round-37 counted p5 run, not by a new counted run here.

## Checks

- Focused: `node --test tests/round38-route-lease-2026-12-30.test.mjs tests/abliterated-length-gate-round14-2026-12-30.test.mjs tests/auto-uncensored-round13-2026-12-29.test.mjs tests/full-test-fixes.test.mjs` -> 23/23 pass.
- `node --test tests/split-sessions.test.mjs` -> 12/12 pass (the one full-suite failure seen under concurrent live load passed on rerun).
- Full suite (`env -u TMUX -u TMUX_PANE HOME=/tmp/r38suite2-home TMUX_TMPDIR=/tmp/r38suite2-tmux VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`): **5302 tests, 643 suites, 5302 pass, 0 fail, exit 0** (`/tmp/r38suite2.log`).

## HOME hash

- Current workspace HOME (`find "$HOME/.termux-code" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum`): **`f63e009c1a0643aa7b9effe4e517c71c79cd117fb82b8a12e7df9eb0c7d25b20`**.
- Note: this differs from the round-37 value `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b` because the workspace HOME's `no-signup-caps.json` was rewritten during local debugging/reset in this round. No source, config, or other HOME file was intentionally changed; the caps file currently shows the round-38 capped state above.

## Limits

- No signup, key, local weights, probe loop, or cap bypass was used.
- Refusal/censorship logic, `workers/`, other projects, and owner commits were not touched.
