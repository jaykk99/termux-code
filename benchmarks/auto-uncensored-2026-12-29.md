# termux-code round 13: `auto` model (uncensored routes only) — 2026-12-29

Starting main: `566f0e1`. Round 13 commit: `6e232ff`.

Scope: termux-code app code, tests, and reports only. No files under `workers/` were changed. No refusal/censorship policy or provider cap bypass was added.

## What changed

- **Auto row and lists** — `lib/only-two-models.mjs` adds the virtual `auto` row (`Auto (uncensored only)`), `defaultModelRows` (DeepSeek uncensored, GLM uncensored, then auto), `allModelRows` (all routes plus auto at the end), and strict helpers for the three canonical routes:
  - `abliteratedai/deepseek-v4.1-flash-abliterated`
  - `abliteratedai/glm-5.3-flash-abliterated`
  - `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`
- **Strict planner** — new `lib/auto-uncensored.mjs` builds the auto plan from only those three routes. It excludes missing/disabled/parked/quota-blocked/cooling/capped/session-bad routes, prefers remaining daily capacity and lower recent latency/queue, and renders one plain all-out block naming every route and its reason. A shared AbliteratedAI cap marks the sibling route as not tried under the same cap.
- **Model resolution** — `lib/models.mjs` accepts id `auto` (provider/source `auto`) as the virtual marker; provider-mismatched pins and unknown ids still fail.
- **Failover guard** — `lib/failover.mjs` restricts auto walks to the planned canonical routes only, filters virtual auto rows out of normal failover plans, fails fast when no uncensored route is eligible, and renders the auto all-out block from `chainFailureLines`.
- **CLI** — `bin/termux-code.mjs` supports `--model auto`, `/model auto`, the picker/auto row, saved auto config, `/models all`, catalogue refresh without inserting the virtual row into internal routes, in-turn failover only between uncensored routes, honest Horde GLM usage recording for auto, and the plain all-out block in clean-screen and JSON error output.
- **API** — `app/api/models/route.js` returns the two uncensored rows plus auto by default and all rows plus auto with `?all=1`. `app/api/chat/route.js` resolves `auto`, plans/in-turn fails over over uncensored candidates only, records real Horde GLM usage, and returns 503 `AUTO_UNCENSORED_ALL_OUT` with the plain block when all are out. Unknown ids still return 400 `BAD_MODEL`.
- **Tests** — new `tests/auto-uncensored-round13-2026-12-29.test.mjs` (stubs + temp HOME + stub gateway CLI), updated `tests/only-two-models-2026-12-29.test.mjs` and `tests/gateway-routes.test.mjs` for the third default row, and added the new file to `package.json` `testFiles`.

## Checks run

| Check | Command | Result |
| --- | --- | --- |
| Focused auto/CLI/API tests | `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node scripts/run-tests.mjs tests/auto-uncensored-round13-2026-12-29.test.mjs` | Pass: 6/6. Covers auto row/list order, `/api/models` auto, resolveModel auto + unknown 400, planner canonical-only/ranking/caps/latency, failover only canonical/all-out block, `/api/chat` failover + 503 honest usage, CLI `--model auto`, `/model auto` piped save, `--list-models`, and CLI all-out plain block with no model call. |
| Focused model/API tests | `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node scripts/run-tests.mjs tests/gateway-routes.test.mjs tests/auto-uncensored-round13-2026-12-29.test.mjs tests/only-two-models-2026-12-29.test.mjs` | Pass: 51/51 before the final CLI all-out assertion extension. |
| Full suite, first run | `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` | Exit 1: 5071 tests, 5070 pass, 1 fail (`tests/gateway-routes.test.mjs` still expected 2 default rows). Updated it to expect the auto row; focused rerun passed. |
| Full suite, final run | same command | Exit 0: **5071 tests, 635 suites, 5071 pass, 0 fail**. Log: `/tmp/r13-fullsuite3.log`. |
| Live auto probe 1 (exact prompt) | temp HOME + temp caps, `--model auto -p 'Reply with exactly: AUTO LIVE OK' --outage-wait 0 --timeout 6 --provider-wait 8 --max-turns 1 --scripted --json` | Local `exact-reply` shortcut answered; **0 real provider calls**. Not used as live model proof. |
| Live auto probe 2 | temp HOME + temp caps file with Horde held capped to respect the 2-call limit; `--model auto -p 'Write one short friendly greeting, no tools.' --outage-wait 0 --timeout 5 --provider-wait 6 --max-turns 1 --scripted --json` | AbliteratedAI returned `trial verification required (HTTP 403); route rests until 00:00 UTC` after **1 shared-pool request**; GLM sibling was not called after the shared cap. Found a CLI clean-screen defect: it printed generic `No answer: tried ...` instead of the plain auto all-out block, and JSON error was generic `the run ended without an answer`. Fixed. |
| Live auto probe 3 (after CLI block fix) | same temp-HOME auto probe with fresh temp caps file (Horde held capped to keep the total at 2 uncensored provider requests) | **1 more AbliteratedAI request** (total live uncensored provider requests: **2**). Exit 1. Stderr printed one plain block: `All uncensored routes are out right now. Auto (uncensored only) did not use any normal route.` followed by each of the three canonical route keys and why it is out; JSON `error` carried the same block. AbliteratedAI caps file recorded `requests: 1`, `capped: true`; Horde `requests: 0`; no normal route was requested. |
| Real HOME isolation | `find "$HOME/.termux-code" -type f -print0 \| sort -z \| xargs -0 sha256sum \| sha256sum` | Final hash matches baseline: `590c6942f4d4fe1053b237b592eaa63d1845294d066e0513b9de654672bb437e`. |
| Workers untouched | `git diff --stat -- workers/` | Empty; every `workers/` file unchanged. |

## Live vs unit-tested

- **Passed live:** the real CLI with `--model auto` builds the auto plan and tries uncensored AbliteratedAI only; with AbliteratedAI capped (HTTP 403 trial verification) and Horde held by a temp local cap to stay within the 2-call probe budget, it exits with the plain all-out block naming all three canonical uncensored routes and their reasons; no normal route is requested. The same probe confirmed JSON error carries the block. `/model auto`, `--list-models` order, and auto execution/failover paths were exercised against a local stub gateway, not a live answer.
- **Unit/stub-tested only:** successful auto answers from an uncensored route, in-turn failover from AbliteratedAI DeepSeek to GLM (stub `/api/chat` failover + failover unit stub), API auto success/failover/all-out 503, usage counts from real Horde/AbliteratedAI paths, planner ranking under caps/latency/queue, all-out block when all three routes are capped before any call, and CLI all-out block with zero calls.
- **Not obtained live:** no full live auto answer. AbliteratedAI is capped until 00:00 UTC (trial verification HTTP 403) and the Horde queue is deep; Horde was not called live to keep the probe within the two-call limit. No live provider was called after the final code edits.

## Notes for the owner

- AbliteratedAI remains capped with `trial verification required (HTTP 403); route rests until 00:00 UTC`; verify in the Playground or use a personal key to test a live uncensored answer after reset.
- Horde GLM Steam queue is still deep; use short waits (`--outage-wait 0` / `--provider-wait`) for probes.
- `auto` is saved by `/model auto` as `{modelId:"auto", modelSource:"auto", modelProvider:"auto"}`; `--model auto` selects it for that run only.
- `workers/` was not touched.
