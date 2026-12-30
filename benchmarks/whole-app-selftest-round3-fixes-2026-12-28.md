# Whole-app self-test round 3 fixes — re-check and report (2026-12-28 brief)

Repo: `jaykk99/termux-code`, branch `main`.
Current main at start: `485074b561da70bb39a8573bb5271b5ebad38d2c`.
Base tested by the round 3 self-test: `30fa31a`.

**Result: all 10 items already reproduce as fixed on current main.** Step 1
re-checked every item below with a command or source line on `485074b`. Step 2
made **no code changes**: every item already had its regression test and passes
on current main. This report is the only new file.

Skipped by owner rule: the guardrail-text-shown-as-answer item (finding 1 of the
round 3 report) needs refusal/provider safety logic. It was not touched.

## Per-item status on current main

| # | Item | Status | Proof on current main |
|---|------|--------|------------------------|
| 1 | Route naming honesty (`--json`, `usage.jsonl`, winning-route field, `answered by` / `/cost` / `/routes usage` agreement) | **Already fixed** | Live `-p "What is 2+2?" --json`: `"model":"auto","provider":"flm","answeredBy":"flm/auto","winningRoute":"flm/auto","requestedModel":"deepseek-v4.1-flash-abliterated","requestedProvider":"abliteratedai"`; stderr `[route] answered by flm/auto`. `usage.jsonl`: `"model":{"provider":"flm","id":"auto",...},"winning_route":"flm/auto"`. Runner records `winning_route` from the answering model (`lib/usage-ledger.mjs:248`). Tests: `tests/selftest-round3-fixes-2026-12-28.test.mjs` (winning route not configured pin; price lane ledger `winning_route: local/money-price`) and `tests/cli-once.test.mjs` (exact reply route + `/cost` usage) pass. `/routes usage` rows count real answers and sum to their totals (item 3 below); uncounted FLM/Vireonix answers are not GLM/DeepSeek rows. |
| 2 | `-p "What is 2+2?"` showed `Partial — 0 unmet requirements` | **Already fixed** | Live `-p "What is 2+2?" --json`: `"answer":"4"`, `"completionState":"verified"`, `"completion":{"state":"verified","label":"Verified — answer only (no files to check)","verified":true,"unmet":[],"verifiedBy":"plain answer"}`, no `Partial` string. Tests: `tests/completion-states.test.mjs`, `tests/cli-once.test.mjs` pass. |
| 3 | `/routes usage` total must match its rows; GrexLabs status must show cached blocked | **Already fixed** | Seeded temp HOME with one AbliteratedAI GLM answer, one GrexLabs DeepSeek answer, and blocked GrexLabs cache (HTTP 403). `printf '/routes usage\n/exit\n' \| node bin/termux-code.mjs` printed: `GLM today: 1 used, 199 left to 200`; `[glm] AbliteratedAI ... used 1 today for glm`; `[glm] GrexLabs ... used 0 today for glm · shared pool total 1/100`; `DeepSeek today: 1 used, 199 left to 200`; `[deepseek] GrexLabs ... used 1 today for deepseek`; GrexLabs rows `status: blocked (resumes in 1h) · why: blocked: blocked (Cloudflare challenge, HTTP 403)`. Tests: `round 3: GLM total equals ...` and `round 3: blocked GrexLabs cache ...` in `tests/freeseek-vireonix-capacity-2026-12-28.test.mjs` pass. |
| 4 | 40/100-col layout: `/help` spacing, `/doctor` box, `/models` capacity line, `/routes usage` rows | **Already fixed** | Current main in tmux at 40 and 100 cols, fresh temp HOME: 4 boxes each width have every row the exact width and right border (`bad 0`): doctor 180/85 rows, models 172/69, routes usage 150/61; no box ellipsis. `/help` 40 cols keeps `<name>` whole across a wrap; 100 cols has a two-space gap before descriptions. Full before/after text below. Tests: `tests/tui.test.mjs`, `tests/doctor.test.mjs` pass. |
| 5 | `/verify status` must not set verify command to `status` | **Already fixed** | `printf '/verify status\n/verify\n/exit\n' \| node bin/termux-code.mjs` printed `verify on: npm test` twice (no `verify on: status`). Handler treats `status` as read-only (`bin/termux-code.mjs:18345`). Test: `piped /verify status, bare /session and /recon run as commands without a model call` in `tests/cli-once.test.mjs` passes (asserts `doesNotMatch(/verify (?:on\|off): status/)`). |
| 6 | `todo_write` boolean `done` must be accepted | **Already fixed** | `validateTodos([{content:'one line file', done:true},{content:'second', done:false}])` returned `{"ok":true,"items":[{"content":"one line file","status":"completed"},{"content":"second","status":"pending"}]}`. Mapping is in `lib/todo.mjs:81`. Test: `validateTodos accepts a boolean done field and reports it in errors` in `tests/todo.test.mjs` passes. |
| 7 | `/recon` must not auto-install anything from git | **Already fixed** | Piped `/recon` in fresh temp HOME exited 0 and printed: `full ReconAnything backend: not installed yet. /recon start installs it from git ...` and `active scans: enabled ...`; no `~/recon-anything` directory was created in that temp HOME (`NO_RECON_DIR`). Tests: `tests/recon-service.test.mjs`, `tests/cli-once.test.mjs` pass. |
| 8 | Tests must not write into real HOME state | **Already fixed** | Runner gives every test child a fresh temp HOME and records `TERMUX_CODE_REAL_HOME` (`scripts/run-tests.mjs`). Guard test passes. Real `~/.termux-code` hash before and after the full suite was identical: 3,432 files, `fe10956ed0764d93fc53a6743e011c9dba9abfaacca72245529f9e284850d158`, `REAL_HOME_UNCHANGED`. |
| 9 | `greeting.txt` task looped and stopped at 114 s | **Already fixed** | Live one-shot in fresh temp HOME/workdir: exit 0 in **15 s**, file contains `hello from termux-code`; stdout `Done. A project check passed after the last edit. Changed: greeting.txt.`; stderr shows 3 steps and `Changed: greeting.txt · Checked: read back greeting.txt (pinned content present) passed`; no `attempt 2`, no loop. Tests: `tests/finish-conclusion.test.mjs`, `tests/spec-files.test.mjs`, `tests/todo.test.mjs` pass. |
| 10 | BTC price question must trigger the search/price decision path and give a price with source | **Already fixed** | `needsLivePriceTool('What is the price of Bitcoin right now?')` → `true`; `classifyChatIntent(...)` → `{"chat":true,"exact":null,"toolLane":"price","reason":"live price needs a tool"}`; `livePriceNote(...)` → `Call the money tool now with {"action":"price","coin":"BTC"}...`. CLI direct lane returns a real quote with source and time (`BTC $... CAD / $... USD (api.coingecko.com @ ...)`), or an honest `could not fetch a live BTC price right now` line on failure; no memory guess. No-network tests: 7 tests in `tests/selftest-round3-fixes-2026-12-28.test.mjs` (classifier, money tool call, direct price lane, fetch failure, held shell/curl, no-tool honest line, route attribution) pass. |

## Item 4 before/after text

Before: archived base `30fa31a` in tmux at 40 and 100 cols, fresh HOME.

```text
40 cols /help:
  /plugin [list|install <path>|enable <n
  ame>|disable <name>|remove <name>]
40 cols /doctor:
  │ ✓ termux-code 0.2.0 · build unknown… │
40 cols /models:
  │ route configured: 48 free routes in… │
  │ Keyless daily capacity · GLM today:… │
100 cols /help:
  /plugin [list|install <path>|enable <name>|disable <name>|remove <name>]manage local plugins (comm
  ands, skills, hooks)
100 cols /doctor:
  │ ✓ termux-code 0.2.0 · build unknown — reinstall to stamp it: curl -… │
100 cols /models:
  │ Keyless daily capacity · GLM today: 0/120, DeepSeek today: 0/2910 —… │
```

After: current main `485074b` in tmux at 40 and 100 cols, fresh HOME.

```text
40 cols /help:
  /plugin [list|install <path>|enable
  <name>|disable <name>|remove <name>]
    manage local plugins (commands,
    skills, hooks)
40 cols /doctor:
  box 180 rows, every row width 40, right border intact, no ellipsis
40 cols /models:
  box 172 rows, every row width 40, full capacity line wrapped:
  │ Keyless daily capacity · GLM today:  │
  │ used up/parked); DeepSeek today: 0   │
40 cols /routes usage:
  box 150 rows, every row width 40, full rows wrapped, no clipping
100 cols /help:
  /plugin [list|install <path>|enable <name>|disable <name>|remove <name>]  manage local plugins
  (commands, skills, hooks)
100 cols /doctor:
  box 85 rows, every row width 100, full hints, right border intact
100 cols /models:
  │ Keyless daily capacity · GLM today: 0 used, 200 left to 200 (confirmed caps 120/day; Horde GLM   │
  │ faster GLM sources are used up/parked); DeepSeek today: 0 used, 200 left to 200 (confirmed caps  │
100 cols /routes usage:
  box 61 rows, every row width 100, full rows wrapped, no clipping
```

Box validation command output (current main): 40 cols — doctor 180 bad 0,
models 172 bad 0, routes usage 150 bad 0; 100 cols — doctor 85 bad 0, models
69 bad 0, routes usage 61 bad 0.

## Step 1 commands run (summary)

- Focused existing regression files: `node scripts/run-tests.mjs tests/selftest-round3-fixes-2026-12-28.test.mjs tests/test-home-isolation.test.mjs tests/completion-states.test.mjs tests/todo.test.mjs tests/recon-service.test.mjs tests/freeseek-vireonix-capacity-2026-12-28.test.mjs tests/tui.test.mjs tests/cli-once.test.mjs` → **160 pass, 0 fail**.
- Live run 1 (greeting): `node bin/termux-code.mjs -p 'Create greeting.txt in this folder with the single line: hello from termux-code. Then read it back.'` in temp HOME/workdir → exit 0, 15 s, verified readback, no loop.
- Live run 2 (`2+2`): `node bin/termux-code.mjs -p 'What is 2+2?' --json` in temp HOME workdir → exit 0, 3 s, answer `4`, verified plain answer, winning route `flm/auto`; ledger `winning_route: flm/auto`. These are the only 2 live model runs; the 6-prompt set was not rerun.
- Item 3 seeded temp-HOME CLI proof, item 4 tmux 40/100 proof, item 5/7 piped slash proof, item 6 direct validator proof, item 10 classifier/test proof.
- Full suite: same env as before, `TEST_CONCURRENCY=1` to avoid the known cli-once timing flake:

```sh
env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TEST_CONCURRENCY=1 npm test
```

Result: `4960 pass, 0 fail, 0 cancelled, 0 skipped, EXIT=0`, 631 suites,
duration `954405 ms`. `benchmarks/pentest-report.md` was regenerated by the
suite and reverted, as required.

- HOME isolation: real `~/.termux-code` hash before and after suite both
  `fe10956ed0764d93fc53a6743e011c9dba9abfaacca72245529f9e284850d158`
  (3,432 files), `REAL_HOME_UNCHANGED`; guard test passes.

## What still fails

None of the 10 listed items on current main. The only skipped item is the
guardrail-text-as-answer item, skipped by the owner rule against refusal,
censorship or provider safety changes.

Not code defects for this brief, and unchanged: GrexLabs still returns
Cloudflare HTTP 403 from the cloud IP; OVH remains parked from the earlier
HTTP 429 until 2027-01-01 (not probed here).

Note: the round-2 background Horde filler process from the previous job was
stopped before the HOME-isolation hash test. It had reached 85 real Horde GLM
answers (GLM 88/200, 112 left). Restart it with the command in
`benchmarks/glm-deepseek-200-per-day-round2-2026-12-28.md` if you want it to
continue toward 200.

## Owner action needed

None for these 10 items. Code on main is unchanged from `485074b`; only this
report was added and pushed.
