# termux-code round 12: whole-app improvement sweep — 2026-12-29

Starting main: `453493c` (round 11 report). Fix commit: `962c53c`.

Scope: CLI commands, one-shot/JSON/stream output, web page/API endpoints, provider failure themes, temp-HOME probes. No changes under `workers/`, no model/provider cap bypass, no refusal/censorship changes.

## Checks run

| Check | Command | Result |
| --- | --- | --- |
| Remote start | `git fetch origin main`, `git ls-remote origin refs/heads/main` | Remote `main` was `453493c`; local `origin/main` ref was older (`72b2d9a`, an ancestor) and was not used as the start point. |
| CLI flags/offline programs | temp-HOME probes: `--help`, `--version`, `--list-models`, bad flag, `--doctor`, `--obd2 --simulate --once`, `--process-report` | Pass: flags clean; bad flag gives unknown option + exit 2; offline programs exit 0. Exact local-program names need exact `process.argv[2]` (documented behavior; no fix). |
| Slash-command batch 1 (before fix) | temp-HOME piped batch including `/help` | Found defect: batch containing `/help` was treated as one model prompt (49 s, real fallback calls in temp HOME). |
| Slash-command batch 2 | temp-HOME piped batch of REPL commands (`/models`, `/routes`, `/split list`, `/queue`, `/rewind --dry-run`, `/loop`, `/session 9999`, etc.) | Most pass; `/update --check` and `/cwd /definitely/no/such/path` printed `Unknown command. /help for the list.`; `/session 9999` printed `No such session. /sessions to list.` (clean). |
| Pinned capped AbliteratedAI probe (before fix) | temp HOME seeded with capped ledger + Horde filler; `--verbose -p ... -m abliteratedai/glm-5.3-flash-abliterated --uncensored-only --free-only --timeout 8 --provider-wait 5 --max-turns 1` | Found defects: route report said `abliteratedai/... — parked: Horde queue congested`; box showed `auth/access (HTTP 429)` for a 403 verification cap; cooldown line repeated `00:00 UTC`; wait-limit path said `provider busy` / `No completed provider failure was recorded` instead of the cap. |
| Pinned capped probe (after fix, `--outage-wait 0`) | same temp-HOME setup, `--verbose` | Pass in observed output: `route cooling down (abliteratedai/glm-5.3-flash-abliterated): AbliteratedAI trial verification required (HTTP 403); verify in the Playground or use a personal key; route rests until 00:00 UTC.`; failure list shows `abliteratedai: cap reached (HTTP 403)`; provider routes record capped AB and Horde `no answer before the provider wait limit`. |
| Pinned capped clean-screen probe (after fix) | same temp-HOME setup, no `--verbose`, `--outage-wait 0` | Pass: one clear cooldown line; `No answer: tried abliteratedai/... (cap reached), ... horde/... (no reply) ...`; `Next: ... /resume retries when it is back.` |
| Pinned capped `--json` probe (after fix) | same temp-HOME setup with `--json`, `--outage-wait 0` | Pass: stdout stays parseable JSON; top-level `error` is the cooldown line; `providerRoutes` lists capped AB routes and Horde wait-limit failure. |
| No-model `--json` probe (before fix) | temp HOME, `--json --verbose --uncensored-only --free-only --timeout 8 --provider-wait 5 --max-turns 1` | Found defect: JSON had no top-level `providerRoutes`/`providerFailures`; error was only `I stopped before finishing...`. |
| No-model `--json` regression test | `node --test tests/whole-app-round12-2026-12-29.test.mjs` | Pass after fix: `providerRoutes`, `providerFailures`, `providerAttemptDetails` present; no HTML/secret leak. |
| Failure theme (b): failing command + missing path + bad flag | real CLI with local stub gateway returning `bash` `exit 3`, `read_file missing-file.txt`, then answer; temp HOME | Pass observed: screen says `test failed, fixing it (sh -c "echo boom; exit 3") (boom).`; report records `failed · exit 3 · boom` and `failed · that file was not there (missing-file)...`; JSON `runErrors` has `COMMAND_FAILED` and `APP_PATH_ERROR`; exit 0 with plain answer (partial completion state). |
| Web backend/page at local port | `HOME=/tmp/r12-next-home TERMUX_CODE_NO_UPDATE=1 npm run dev -- -p 3123`; curl `/api/health`, `/api/models`, `/api/chat` POST `{}`, `/` | Pass as designed: health 200 `{"ok":true,"service":"termux-code-gateway",...}`; `/api/models` and `/api/chat` 401 `NO_KEY` without auth; root 200 14,774 bytes with `<title>termux-code</title>`. Next logged a non-blocking warning `Critical dependency: the request of a dependency is an expression` from `lib/import-check.mjs` via `app/api/chat/route.js`; no request failure. |
| Focused tests | `node --test tests/whole-app-round12-2026-12-29.test.mjs tests/clean-screen.test.mjs tests/provider-diagnostics.test.mjs tests/provider-timeout-failover-2026-12-29.test.mjs tests/no-signup-routes.test.mjs` | 43/43 pass. |
| Focused tests after wording fix | `node --test tests/whole-app-round12-2026-12-29.test.mjs tests/cli-turn.test.mjs` | 104/104 pass. |
| Full suite, first run | `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` | Exit 1: 5065 tests, 5063 pass, 2 fail in `cli-turn` because round-12 skip narration changed existing wording expectations (`Skipping quota-blocked routes`, `because its queue is too long`). Restored those wording branches; kept new plain reasons. |
| Full suite, final run | same command after wording fix | Exit 0: **5065 tests, 635 suites, 5065 pass, 0 fail**. Log: `/tmp/r12-full2.log`. |
| Real HOME isolation | `find "$HOME/.termux-code" -type f -print0 \| sort -z \| xargs -0 sha256sum \| sha256sum` | Final hash matches baseline: `590c6942f4d4fe1053b237b592eaa63d1845294d066e0513b9de654672bb437e`. A direct focused `node --test` run (outside `scripts/run-tests.mjs`) temporarily wrote 8 test requests into real `~/.termux-code/no-signup-caps.json`; restored from the pre-run copy and re-verified the exact baseline hash. Full suite runs always used the runner's temp HOME. |
| Workers untouched | `git diff b714c9c --stat -- workers/` | Empty. |

## Defects fixed in `962c53c`

1. **Piped command script containing `/help` became a model prompt.**
   - Cause: `commandOnly` only used `HELP` rows plus `/quit`/`/q`; `/help`, `/hooks`, `/secret` are handled but not separate `HELP` rows.
   - Fix: add `/help`, `/hooks`, `/secret` to piped command heads.
   - Regression test: `tests/whole-app-round12-2026-12-29.test.mjs` — `round12 piped /help, /cwd with a path and /update --check stay commands` (also asserts no usage file created).
2. **Skipped routes were mislabeled as Horde queue congestion; skip reasons were only recorded in verbose mode.**
   - Cause: CLI route-skipped handler mapped every reason except `quota`, `horde-network`, and `horde-queue-too-long` to `Horde queue congested — parked for this walk`, and recorded report routes after the `!agent.verbose` return.
   - Fix: new `routeSkipReportReason()` in `lib/task-report.mjs` maps `daily-cap`, `rate-limit`, `blocked`, `pool-empty`, `parked`, `slow-cap`, `slow-banned`, `capped`, `guest-failed-parked`, Horde reasons, and emits sanitized `reasonText`; CLI records every skip at every verbosity.
   - Regression test: `round12 skipped route reasons are plain and never mislabeled as Horde queue`.
3. **Capped verification routes showed HTTP 429 and `auth/access`.**
   - Cause: `noSignupCapError` set `err.status = 429` for all daily caps, including trial-verification 403; `safeFailureLabel` ignored `attempt.capped`.
   - Fix: status 403 for blocked/trial-verification gates (429 for ordinary daily/rate caps); capped attempts label as `cap reached`; `plainRouteReason` returns `cap reached`.
   - Regression tests: `round12 capped route line names the reset deadline once and keeps HTTP 403`; `round12 caps are shown as cap reached, not auth/access or quota-only`.
4. **Cooldown line repeated the reset deadline.**
   - Cause: `formatRouteCooldown` always appended `; on cooldown until 00:00 UTC.` even when the reason already said `route rests until 00:00 UTC`.
   - Fix: detect an existing reset phrase and avoid duplicate suffix; strip `capped:`/`capped —` prefix.
   - Regression test: `round12 capped route line names the reset deadline once and keeps HTTP 403`.
5. **Wait-limit path hid a capped pinned model behind “provider busy”.**
   - Cause: skipped cap attempts were excluded from completed failures; `ProviderWaitLimitError` catch called `formatProviderBusy` and `No completed provider failure was recorded`.
   - Fix: CLI tracks `lastRouteAttempted`, records a wait-limit failure row when needed, detects a capped parked route, prints/returns its cooldown line with HTTP 403 and reset time, suppresses the misleading “no completed failure” line, and passes report route rows into the plain `No answer:`/JSON paths.
   - Verification: temp-HOME pinned capped probes after fix (`/tmp/r12-selftest/pinned-ab3.out`, `pinned-clean.out`, `pinned-json.out`); covered by the cooldown/reason regression tests above.
6. **`/cwd <path>` and `/update --check` were answered as unknown commands.**
   - Cause: handlers used exact `input === '/cwd'` / `input === '/update'` checks.
   - Fix: `/cwd` with an argument now prints the workspace root plus a plain note that `/cwd` only shows the root; `/update --check` checks without updating (cached/2 s timeout) and `/update <other>` prints usage.
   - Regression test: `round12 piped /help, /cwd with a path and /update --check stay commands`.
7. **`--json` and stream-json results had no top-level route/failure facts.**
   - Cause: route facts lived only inside `execution.reportRoutes`.
   - Fix: top-level `providerRoutes`, `providerFailures`, `providerAttemptDetails` on JSON and stream-json results.
   - Regression test: `round12 --json exposes provider routes and failure reasons when no model answers`.

## Live vs unit-tested

- **Live app probes (temp HOME, real CLI binary):** CLI flags/offline programs, piped command batches, pinned capped AbliteratedAI flow (`--verbose`, clean screen, `--json`), failing-command/missing-path stub-gateway turn, and local Next server page/API checks.
- **Live providers:** AbliteratedAI stayed capped with `trial verification required (HTTP 403); route rests until 00:00 UTC` for the whole run (no AbliteratedAI answer was possible). Horde GLM Steam queue was very deep; short waits (`--provider-wait 5`, `--outage-wait 0`) submitted jobs and got no answer, so no full real-model task result is claimed. No live provider was called after the final code commit; regression coverage is unit/scripted/stub-gateway plus the pre-push temp-HOME probes.
- **Unit/scripted suite:** 5065/5065 pass, including the new round-12 test file and the existing auto-continue (`not-done-autocontinue`, `run-never-stops`), plan/thinking (`task-plan`, `runtime-planning`), and failure-scanning tests. Auto-continue and plan/thinking were not re-run as full live-model tasks because no live model answered; those paths are covered by the suite's scripted/stub tests.

## Still failing / not checked

- No app test is failing in the final full suite.
- Not checked live: real-model multi-task auto-continue and real-model plan/thinking prose (blocked by capped/queued live routes); browser interaction/visual review of the web UI (only HTTP page/API checks were run).
- Non-blocking observed warning: Next dev logs `Critical dependency: the request of a dependency is an expression` for `lib/import-check.mjs` via `app/api/chat/route.js`; endpoints still return correctly. Not changed in this round.

## Notes for the owner

- AbliteratedAI remains capped until 00:00 UTC; verify in the Playground or use a personal key if you need it before then.
- Horde GLM Steam queue is still deep; for short probes pass `--outage-wait 0` (or use `--provider-wait`) so a one-shot command stops after the bounded wait instead of retrying for the default outage budget.
- `workers/` was not touched; all changes are termux-code app code, tests, and this report.
