# termux-code — "run the whole app" sweep (2026-12-27)

- **Repository:** jaykk99/termux-code
- **Commit actually run:** `47a87060443b67362e8cf7f8f055e337a8639ad0` (short `47a8706`, `main` at pull time)
- **Host:** Linux x64 cloud container, Node v24.22.1, Python 3.12.3, git 2.43.0, tmux present, `gh` absent, no Chromium, not Android/Termux.
- **Isolation:** every run used a temp HOME and a temp workspace under `/tmp/tc-sweep-sgJk/`; the owner's real `~/.termux-code` and workspace were never touched. Product files in the repo were not changed; only this report was added.
- **Provider rule:** `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9` for every test, CLI and REPL run. Live calls used keyless models only (Inferway guest and AI Horde); no fake models, no keys invented, venice-guest never spent.
- **Note on main:** remote `main` advanced to `8b6ba00503b0006dd08ffb3429ad5abb7aad5ce3` while this sweep ran. This report covers only `47a8706`; the report commit was rebased onto the newer `main` before push.
- **Test tree isolation:** the 417 per-file test runs and the module sweep ran in a `git archive` copy; `tests/cli-once.test.mjs` and the full `npm test` were re-run in a git clone of the same commit (needed for the git build stamp).

## Counts

| Area | Ran | Passed | Failed / crashed | Skipped / not run here |
|---|---|---|---|---|
| Test files (package.json testFiles) | 417 / 417 | 416 | 1 | 0 |
| Tests inside those files | 4757 | 4756 | 1 | 0 skipped, 0 cancelled, 0 todo |
| Full `npm test` | 1 session, 4757 tests | 4757 pass, exit 0, 367 s | 0 | 0 |
| `.mjs` modules under lib/ + bin/ | 281 syntax-checked, 281 import-attempted | 281 syntax OK, 252 import OK | 29 import errors (27 template fragments expected, 1 real circular-import error, 1 CLI-by-design exit) | 0 |
| CLI flags / subcommands | 23 invocations | see table | 2 (see findings) | 0 |
| Interactive slash commands | 213 PTY steps in 10 sessions; 77 of 78 HELP command heads | see table | 4 real command bugs (crash + unknown commands + /browser misroute) | `/update`, live `/loop`, `/recon start|update`, live `/split switch` not run |
| Model tools (TOOL_SCHEMA) | 51 / 51 invoked (+4 process sub-calls) | 49 ok, 2 returned contextual errors | 0 crashed tools | 0 |
| Generated app + lanes | app_spec app, expand_app_spec app, payout lane, money lane | payout + money + compact app_spec app pass; expand_app_spec full-spec app suite FAILS 3/19 | see below | `/split together` second model did not get a turn |

**Bottom line:** 417 test files = 4757 tests, 1 environment-only failure (`cli-once` build stamp in a git-archive copy; passes 56/56 in a git clone); full `npm test` 4757/4757 pass in 367 s. All 281 modules pass `node --check`. The real defects found are in the app generator's own generated tests, `/vault show` (crashes the REPL), headless `run` result output, `/browser` routing, idle `/stop` + mid-task `/tasks`, and direct import of `lib/frontier.mjs`.

## 1. Test files (per file: VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test <file>)

All 417 files listed in package.json testFiles were run one by one. There are 417 .test.mjs files in tests/; **0 files exist in tests/ that are not in testFiles, and 0 listed files are absent**. No file had 0 tests; no skipped, cancelled or todo tests. One file exceeded 60 s: tests/horde.test.mjs (139.36 s, 58 pass; real-timer Horde retry tests with mocked fetch). Sum of per-file wall time: 753.4 s.

| Test file | Result | Sec | Tests | Pass | Fail | Skip |
|---|---|---:|---:|---:|---:|---:|
| tests/safe-path.test.mjs | PASS | 0.09 | 5 | 5 | 0 | 0 |
| tests/http.test.mjs | PASS | 0.14 | 16 | 16 | 0 | 0 |
| tests/models.test.mjs | PASS | 0.44 | 49 | 49 | 0 | 0 |
| tests/failover.test.mjs | PASS | 6.07 | 182 | 182 | 0 | 0 |
| tests/nn-availability.test.mjs | PASS | 0.33 | 4 | 4 | 0 | 0 |
| tests/sessions.test.mjs | PASS | 0.31 | 25 | 25 | 0 | 0 |
| tests/hf.test.mjs | PASS | 0.23 | 12 | 12 | 0 | 0 |
| tests/auth.test.mjs | PASS | 0.16 | 23 | 23 | 0 | 0 |
| tests/server-tools.test.mjs | PASS | 0.24 | 14 | 14 | 0 | 0 |
| tests/gate.test.mjs | PASS | 0.22 | 10 | 10 | 0 | 0 |
| tests/history.test.mjs | PASS | 0.10 | 17 | 17 | 0 | 0 |
| tests/gateway-chat.test.mjs | PASS | 0.18 | 8 | 8 | 0 | 0 |
| tests/patch-next-node-crypto.test.mjs | PASS | 0.09 | 4 | 4 | 0 | 0 |
| tests/rewrite-worker-requires.test.mjs | PASS | 0.09 | 6 | 6 | 0 | 0 |
| tests/rollback-installer-grounding.test.mjs | PASS | 0.27 | 9 | 9 | 0 | 0 |
| tests/horde.test.mjs | PASS | 139.36 | 58 | 58 | 0 | 0 |
| tests/composio-phone.test.mjs | PASS | 0.18 | 10 | 10 | 0 | 0 |
| tests/uncensored.test.mjs | PASS | 0.09 | 11 | 11 | 0 | 0 |
| tests/tools.test.mjs | PASS | 3.38 | 54 | 54 | 0 | 0 |
| tests/grep-ripgrep.test.mjs | PASS | 30.23 | 16 | 16 | 0 | 0 |
| tests/browser.test.mjs | PASS | 0.31 | 23 | 23 | 0 | 0 |
| tests/agent-upgrades.test.mjs | PASS | 0.37 | 51 | 51 | 0 | 0 |
| tests/bro.test.mjs | PASS | 6.90 | 10 | 10 | 0 | 0 |
| tests/cli-args.test.mjs | PASS | 0.10 | 35 | 35 | 0 | 0 |
| tests/cli-once.test.mjs | FAIL (archive; PASS 56/56 in git clone) | 53.98 | 56 | 55 | 1 | 0 |
| tests/context.test.mjs | PASS | 0.36 | 36 | 36 | 0 | 0 |
| tests/verify.test.mjs | PASS | 1.40 | 61 | 61 | 0 | 0 |
| tests/text-tools.test.mjs | PASS | 0.27 | 67 | 67 | 0 | 0 |
| tests/mcp.test.mjs | PASS | 0.14 | 27 | 27 | 0 | 0 |
| tests/mcp-manager.test.mjs | PASS | 0.14 | 18 | 18 | 0 | 0 |
| tests/patch.test.mjs | PASS | 0.09 | 26 | 26 | 0 | 0 |
| tests/tui.test.mjs | PASS | 0.11 | 39 | 39 | 0 | 0 |
| tests/gateway-tools.test.mjs | PASS | 0.09 | 13 | 13 | 0 | 0 |
| tests/audit.test.mjs | PASS | 0.12 | 9 | 9 | 0 | 0 |
| tests/token-store-fs.test.mjs | PASS | 0.15 | 10 | 10 | 0 | 0 |
| tests/agent.test.mjs | PASS | 23.85 | 39 | 39 | 0 | 0 |
| tests/cli-turn.test.mjs | PASS | 45.32 | 98 | 98 | 0 | 0 |
| tests/gateway-routes.test.mjs | PASS | 0.68 | 40 | 40 | 0 | 0 |
| tests/gateway-auth-routes.test.mjs | PASS | 0.31 | 15 | 15 | 0 | 0 |
| tests/live-smoke.test.mjs | PASS | 0.46 | 28 | 28 | 0 | 0 |
| tests/project-context.test.mjs | PASS | 0.50 | 13 | 13 | 0 | 0 |
| tests/repo-connector.test.mjs | PASS | 0.11 | 3 | 3 | 0 | 0 |
| tests/phone.test.mjs | PASS | 0.31 | 6 | 6 | 0 | 0 |
| tests/device.test.mjs | PASS | 0.31 | 14 | 14 | 0 | 0 |
| tests/phone-capabilities.test.mjs | PASS | 0.60 | 102 | 102 | 0 | 0 |
| tests/phone-auto-setup.test.mjs | PASS | 0.31 | 14 | 14 | 0 | 0 |
| tests/browser-diagnostic.test.mjs | PASS | 0.27 | 2 | 2 | 0 | 0 |
| tests/task-progress.test.mjs | PASS | 0.28 | 33 | 33 | 0 | 0 |
| tests/stage-flow.test.mjs | PASS | 0.30 | 39 | 39 | 0 | 0 |
| tests/citations.test.mjs | PASS | 0.26 | 20 | 20 | 0 | 0 |
| tests/tool-suggest.test.mjs | PASS | 0.13 | 7 | 7 | 0 | 0 |
| tests/multi-project-tools.test.mjs | PASS | 0.37 | 3 | 3 | 0 | 0 |
| tests/long-turn.test.mjs | PASS | 2.08 | 21 | 21 | 0 | 0 |
| tests/effort.test.mjs | PASS | 0.51 | 4 | 4 | 0 | 0 |
| tests/frontier.test.mjs | PASS | 1.17 | 35 | 35 | 0 | 0 |
| tests/prompt-matrix.test.mjs | PASS | 17.19 | 2 | 2 | 0 | 0 |
| tests/recon-local.test.mjs | PASS | 0.15 | 8 | 8 | 0 | 0 |
| tests/recon.test.mjs | PASS | 0.28 | 57 | 57 | 0 | 0 |
| tests/recon-service.test.mjs | PASS | 0.27 | 15 | 15 | 0 | 0 |
| tests/task-scenarios.test.mjs | PASS | 0.41 | 6 | 6 | 0 | 0 |
| tests/autopilot.test.mjs | PASS | 0.12 | 17 | 17 | 0 | 0 |
| tests/autocommit.test.mjs | PASS | 0.22 | 4 | 4 | 0 | 0 |
| tests/security-hardening.test.mjs | PASS | 0.64 | 10 | 10 | 0 | 0 |
| tests/reasoning.test.mjs | PASS | 0.35 | 29 | 29 | 0 | 0 |
| tests/local-verification.test.mjs | PASS | 3.08 | 9 | 9 | 0 | 0 |
| tests/free-inference.test.mjs | PASS | 0.33 | 2 | 2 | 0 | 0 |
| tests/termux-shell.test.mjs | PASS | 0.28 | 3 | 3 | 0 | 0 |
| tests/session-commands.test.mjs | PASS | 0.25 | 10 | 10 | 0 | 0 |
| tests/runtime-planning.test.mjs | PASS | 0.13 | 4 | 4 | 0 | 0 |
| tests/hooks-skills.test.mjs | PASS | 1.17 | 11 | 11 | 0 | 0 |
| tests/hooks-v2.test.mjs | PASS | 0.60 | 12 | 12 | 0 | 0 |
| tests/commands.test.mjs | PASS | 0.21 | 15 | 15 | 0 | 0 |
| tests/agents.test.mjs | PASS | 0.18 | 16 | 16 | 0 | 0 |
| tests/subagents.test.mjs | PASS | 0.10 | 4 | 4 | 0 | 0 |
| tests/parity-integration.test.mjs | PASS | 1.11 | 6 | 6 | 0 | 0 |
| tests/turn-quality.test.mjs | PASS | 2.78 | 16 | 16 | 0 | 0 |
| tests/bench.test.mjs | PASS | 0.40 | 23 | 23 | 0 | 0 |
| tests/pentest-bench.test.mjs | PASS | 1.39 | 3 | 3 | 0 | 0 |
| tests/plan-mode.test.mjs | PASS | 0.56 | 2 | 2 | 0 | 0 |
| tests/workspace-doctor.test.mjs | PASS | 0.17 | 3 | 3 | 0 | 0 |
| tests/guest.test.mjs | PASS | 0.23 | 23 | 23 | 0 | 0 |
| tests/init.test.mjs | PASS | 0.12 | 4 | 4 | 0 | 0 |
| tests/task-checkpoint.test.mjs | PASS | 1.18 | 32 | 32 | 0 | 0 |
| tests/provider-diagnostics.test.mjs | PASS | 0.10 | 12 | 12 | 0 | 0 |
| tests/prompt-scorecard.test.mjs | PASS | 0.17 | 11 | 11 | 0 | 0 |
| tests/destructive.test.mjs | PASS | 1.72 | 8 | 8 | 0 | 0 |
| tests/task-plan.test.mjs | PASS | 1.60 | 7 | 7 | 0 | 0 |
| tests/task-summary.test.mjs | PASS | 0.15 | 12 | 12 | 0 | 0 |
| tests/task-report.test.mjs | PASS | 2.58 | 11 | 11 | 0 | 0 |
| tests/brand-brief.test.mjs | PASS | 1.58 | 3 | 3 | 0 | 0 |
| tests/gateway-text-tools.test.mjs | PASS | 0.33 | 3 | 3 | 0 | 0 |
| tests/bash-timeout.test.mjs | PASS | 3.79 | 5 | 5 | 0 | 0 |
| tests/model-catalogue.test.mjs | PASS | 0.23 | 8 | 8 | 0 | 0 |
| tests/model-switch.test.mjs | PASS | 4.27 | 1 | 1 | 0 | 0 |
| tests/quota-fallback.test.mjs | PASS | 0.25 | 8 | 8 | 0 | 0 |
| tests/compaction-state.test.mjs | PASS | 0.20 | 3 | 3 | 0 | 0 |
| tests/parallel-tools.test.mjs | PASS | 0.22 | 6 | 6 | 0 | 0 |
| tests/edit-flow.test.mjs | PASS | 0.24 | 8 | 8 | 0 | 0 |
| tests/session-fork.test.mjs | PASS | 0.16 | 4 | 4 | 0 | 0 |
| tests/project-config.test.mjs | PASS | 0.12 | 9 | 9 | 0 | 0 |
| tests/background.test.mjs | PASS | 1.63 | 4 | 4 | 0 | 0 |
| tests/uncensored-default.test.mjs | PASS | 0.29 | 7 | 7 | 0 | 0 |
| tests/system-prompt.test.mjs | PASS | 0.23 | 3 | 3 | 0 | 0 |
| tests/errors.test.mjs | PASS | 0.20 | 72 | 72 | 0 | 0 |
| tests/tool-schema.test.mjs | PASS | 0.23 | 73 | 73 | 0 | 0 |
| tests/tool-loop.test.mjs | PASS | 1.00 | 12 | 12 | 0 | 0 |
| tests/doctor.test.mjs | PASS | 1.14 | 8 | 8 | 0 | 0 |
| tests/timeouts.test.mjs | PASS | 3.43 | 34 | 34 | 0 | 0 |
| tests/mcp-v2.test.mjs | PASS | 0.67 | 10 | 10 | 0 | 0 |
| tests/mcp-turn.test.mjs | PASS | 0.67 | 4 | 4 | 0 | 0 |
| tests/memory.test.mjs | PASS | 0.59 | 8 | 8 | 0 | 0 |
| tests/permission-modes.test.mjs | PASS | 0.14 | 11 | 11 | 0 | 0 |
| tests/permission-turn.test.mjs | PASS | 0.89 | 6 | 6 | 0 | 0 |
| tests/rewind.test.mjs | PASS | 0.65 | 8 | 8 | 0 | 0 |
| tests/todo.test.mjs | PASS | 0.98 | 16 | 16 | 0 | 0 |
| tests/headless.test.mjs | PASS | 0.14 | 5 | 5 | 0 | 0 |
| tests/git-workflow.test.mjs | PASS | 0.24 | 7 | 7 | 0 | 0 |
| tests/context-window.test.mjs | PASS | 0.22 | 8 | 8 | 0 | 0 |
| tests/prompt-input.test.mjs | PASS | 0.12 | 3 | 3 | 0 | 0 |
| tests/line-editor.test.mjs | PASS | 0.13 | 12 | 12 | 0 | 0 |
| tests/status-line.test.mjs | PASS | 0.30 | 7 | 7 | 0 | 0 |
| tests/tui-pty.test.mjs | PASS | 2.97 | 2 | 2 | 0 | 0 |
| tests/attachments.test.mjs | PASS | 0.92 | 7 | 7 | 0 | 0 |
| tests/usage-ledger.test.mjs | PASS | 0.16 | 7 | 7 | 0 | 0 |
| tests/update-check.test.mjs | PASS | 0.11 | 5 | 5 | 0 | 0 |
| tests/keymap.test.mjs | PASS | 0.10 | 2 | 2 | 0 | 0 |
| tests/doctor-tools.test.mjs | PASS | 0.47 | 2 | 2 | 0 | 0 |
| tests/attachments-cli.test.mjs | PASS | 0.33 | 5 | 5 | 0 | 0 |
| tests/streaming-tool-delta.test.mjs | PASS | 0.21 | 5 | 5 | 0 | 0 |
| tests/streaming-tool-sse.test.mjs | PASS | 0.24 | 1 | 1 | 0 | 0 |
| tests/cli-flags-batch6.test.mjs | PASS | 0.29 | 2 | 2 | 0 | 0 |
| tests/proxy.test.mjs | PASS | 1.01 | 23 | 23 | 0 | 0 |
| tests/task-routing.test.mjs | PASS | 5.48 | 36 | 36 | 0 | 0 |
| tests/local-server.test.mjs | PASS | 3.21 | 19 | 19 | 0 | 0 |
| tests/no-simulation.test.mjs | PASS | 1.50 | 15 | 15 | 0 | 0 |
| tests/web-reliability.test.mjs | PASS | 0.61 | 20 | 20 | 0 | 0 |
| tests/web-search-quality.test.mjs | PASS | 0.36 | 10 | 10 | 0 | 0 |
| tests/research-first.test.mjs | PASS | 1.60 | 20 | 20 | 0 | 0 |
| tests/invalid-tool-calls.test.mjs | PASS | 0.29 | 26 | 26 | 0 | 0 |
| tests/natural-stop.test.mjs | PASS | 2.70 | 19 | 19 | 0 | 0 |
| tests/research-how.test.mjs | PASS | 1.05 | 12 | 12 | 0 | 0 |
| tests/smarter-autoapprove.test.mjs | PASS | 0.27 | 8 | 8 | 0 | 0 |
| tests/smarter.test.mjs | PASS | 0.16 | 8 | 8 | 0 | 0 |
| tests/narration.test.mjs | PASS | 0.09 | 28 | 28 | 0 | 0 |
| tests/refusals.test.mjs | PASS | 0.24 | 12 | 12 | 0 | 0 |
| tests/outage.test.mjs | PASS | 1.96 | 26 | 26 | 0 | 0 |
| tests/catalogue-refresh.test.mjs | PASS | 0.17 | 12 | 12 | 0 | 0 |
| tests/spec-files.test.mjs | PASS | 0.11 | 23 | 23 | 0 | 0 |
| tests/repeat-guard.test.mjs | PASS | 0.68 | 10 | 10 | 0 | 0 |
| tests/local-check-blocked.test.mjs | PASS | 2.42 | 15 | 15 | 0 | 0 |
| tests/untrackable.test.mjs | PASS | 0.15 | 16 | 16 | 0 | 0 |
| tests/in-session.test.mjs | PASS | 1.73 | 11 | 11 | 0 | 0 |
| tests/chat-files.test.mjs | PASS | 54.12 | 26 | 26 | 0 | 0 |
| tests/read-write-misses.test.mjs | PASS | 1.08 | 12 | 12 | 0 | 0 |
| tests/always-full-tools.test.mjs | PASS | 1.71 | 6 | 6 | 0 | 0 |
| tests/message-queue.test.mjs | PASS | 19.51 | 12 | 12 | 0 | 0 |
| tests/large-file-writes.test.mjs | PASS | 2.42 | 22 | 22 | 0 | 0 |
| tests/big-build.test.mjs | PASS | 2.68 | 28 | 28 | 0 | 0 |
| tests/money.test.mjs | PASS | 0.22 | 10 | 10 | 0 | 0 |
| tests/task-drift.test.mjs | PASS | 0.89 | 3 | 3 | 0 | 0 |
| tests/secrets-vault.test.mjs | PASS | 0.48 | 14 | 14 | 0 | 0 |
| tests/append-seam-research-gate.test.mjs | PASS | 0.59 | 15 | 15 | 0 | 0 |
| tests/not-done-autocontinue.test.mjs | PASS | 1.23 | 11 | 11 | 0 | 0 |
| tests/popups-ratelimit.test.mjs | PASS | 1.29 | 9 | 9 | 0 | 0 |
| tests/slice-e.test.mjs | PASS | 0.32 | 13 | 13 | 0 | 0 |
| tests/stall.test.mjs | PASS | 1.64 | 15 | 15 | 0 | 0 |
| tests/research-verify-stall.test.mjs | PASS | 1.87 | 17 | 17 | 0 | 0 |
| tests/installer.test.mjs | PASS | 6.07 | 15 | 15 | 0 | 0 |
| tests/audit-residuals-361.test.mjs | PASS | 0.29 | 67 | 67 | 0 | 0 |
| tests/source-taint-race-366.test.mjs | PASS | 5.42 | 7 | 7 | 0 | 0 |
| tests/audit-p0-367.test.mjs | PASS | 0.20 | 5 | 5 | 0 | 0 |
| tests/consumed-checkpoint-longform-369.test.mjs | PASS | 0.23 | 8 | 8 | 0 | 0 |
| tests/long-explain-grounding-370.test.mjs | PASS | 0.20 | 2 | 2 | 0 | 0 |
| tests/audit-residuals-371.test.mjs | PASS | 0.20 | 5 | 5 | 0 | 0 |
| tests/chat-intent.test.mjs | PASS | 0.64 | 12 | 12 | 0 | 0 |
| tests/finish-conclusion.test.mjs | PASS | 2.05 | 7 | 7 | 0 | 0 |
| tests/secrets-case9.test.mjs | PASS | 0.56 | 7 | 7 | 0 | 0 |
| tests/work-status.test.mjs | PASS | 0.10 | 12 | 12 | 0 | 0 |
| tests/loop-breaker.test.mjs | PASS | 0.50 | 11 | 11 | 0 | 0 |
| tests/false-finish.test.mjs | PASS | 0.55 | 23 | 23 | 0 | 0 |
| tests/exchange.test.mjs | PASS | 0.16 | 9 | 9 | 0 | 0 |
| tests/cc-script.test.mjs | PASS | 0.71 | 11 | 11 | 0 | 0 |
| tests/grounding.test.mjs | PASS | 0.12 | 14 | 14 | 0 | 0 |
| tests/first-attempt.test.mjs | PASS | 0.15 | 7 | 7 | 0 | 0 |
| tests/session-guard.test.mjs | PASS | 0.23 | 11 | 11 | 0 | 0 |
| tests/efficiency.test.mjs | PASS | 0.56 | 11 | 11 | 0 | 0 |
| tests/local-lane-permissions.test.mjs | PASS | 2.53 | 4 | 4 | 0 | 0 |
| tests/app-gen.test.mjs | PASS | 0.37 | 14 | 14 | 0 | 0 |
| tests/spec-step.test.mjs | PASS | 2.88 | 6 | 6 | 0 | 0 |
| tests/feature-suite.test.mjs | PASS | 2.67 | 4 | 4 | 0 | 0 |
| tests/build-finish.test.mjs | PASS | 12.00 | 12 | 12 | 0 | 0 |
| tests/build-state-79.test.mjs | PASS | 9.96 | 3 | 3 | 0 | 0 |
| tests/queue-race.test.mjs | PASS | 0.45 | 28 | 28 | 0 | 0 |
| tests/provider-swarm.test.mjs | PASS | 0.48 | 13 | 13 | 0 | 0 |
| tests/tool-repair.test.mjs | PASS | 0.26 | 15 | 15 | 0 | 0 |
| tests/thinking-system.test.mjs | PASS | 0.63 | 25 | 25 | 0 | 0 |
| tests/termux-code-hooks.test.mjs | PASS | 0.84 | 6 | 6 | 0 | 0 |
| tests/quiet-startup.test.mjs | PASS | 0.43 | 6 | 6 | 0 | 0 |
| tests/full-task-autocontinue.test.mjs | PASS | 1.07 | 3 | 3 | 0 | 0 |
| tests/tool-recovery.test.mjs | PASS | 0.59 | 4 | 4 | 0 | 0 |
| tests/all-routes-consistency.test.mjs | PASS | 0.25 | 9 | 9 | 0 | 0 |
| tests/hookwatch-100k.test.mjs | PASS | 2.58 | 10 | 10 | 0 | 0 |
| tests/user-surface.test.mjs | PASS | 6.38 | 5 | 5 | 0 | 0 |
| tests/secret-guard.test.mjs | PASS | 0.20 | 4 | 4 | 0 | 0 |
| tests/tool-call-guard.test.mjs | PASS | 0.18 | 5 | 5 | 0 | 0 |
| tests/money-lane.test.mjs | PASS | 0.33 | 8 | 8 | 0 | 0 |
| tests/local-money.test.mjs | PASS | 0.09 | 2 | 2 | 0 | 0 |
| tests/long-run-autocontinue.test.mjs | PASS | 4.51 | 7 | 7 | 0 | 0 |
| tests/hookwatch-lite-phases.test.mjs | PASS | 2.58 | 11 | 11 | 0 | 0 |
| tests/run-never-stops.test.mjs | PASS | 0.23 | 15 | 15 | 0 | 0 |
| tests/module-swarm.test.mjs | PASS | 0.33 | 6 | 6 | 0 | 0 |
| tests/doc-from-source.test.mjs | PASS | 0.09 | 4 | 4 | 0 | 0 |
| tests/page-finish.test.mjs | PASS | 0.18 | 6 | 6 | 0 | 0 |
| tests/requirements-finish.test.mjs | PASS | 0.20 | 5 | 5 | 0 | 0 |
| tests/android-terminal.test.mjs | PASS | 3.12 | 8 | 8 | 0 | 0 |
| tests/owner-status.test.mjs | PASS | 0.41 | 4 | 4 | 0 | 0 |
| tests/scorecard-fair.test.mjs | PASS | 0.09 | 4 | 4 | 0 | 0 |
| tests/subagent-v2.test.mjs | PASS | 10.18 | 9 | 9 | 0 | 0 |
| tests/hooks-events-v2.test.mjs | PASS | 0.45 | 10 | 10 | 0 | 0 |
| tests/memory-v2.test.mjs | PASS | 0.40 | 8 | 8 | 0 | 0 |
| tests/plan-file-v2.test.mjs | PASS | 0.09 | 5 | 5 | 0 | 0 |
| tests/parity-d4.test.mjs | PASS | 0.31 | 6 | 6 | 0 | 0 |
| tests/headless-runs.test.mjs | PASS | 16.42 | 4 | 4 | 0 | 0 |
| tests/rewind-v2.test.mjs | PASS | 0.57 | 5 | 5 | 0 | 0 |
| tests/mcp-v3.test.mjs | PASS | 0.54 | 5 | 5 | 0 | 0 |
| tests/web-evidence.test.mjs | PASS | 0.20 | 6 | 6 | 0 | 0 |
| tests/audit-hardening.test.mjs | PASS | 0.27 | 12 | 12 | 0 | 0 |
| tests/defaults-guard.test.mjs | PASS | 0.10 | 1 | 1 | 0 | 0 |
| tests/d9-lite.test.mjs | PASS | 1.33 | 34 | 34 | 0 | 0 |
| tests/silent-stop-real-tx.test.mjs | PASS | 1.10 | 9 | 9 | 0 | 0 |
| tests/clean-screen.test.mjs | PASS | 0.09 | 8 | 8 | 0 | 0 |
| tests/hot-update.test.mjs | PASS | 0.08 | 3 | 3 | 0 | 0 |
| tests/update-run.test.mjs | PASS | 0.08 | 3 | 3 | 0 | 0 |
| tests/big-task-lane.test.mjs | PASS | 0.22 | 4 | 4 | 0 | 0 |
| tests/swarm-lane.test.mjs | PASS | 0.28 | 5 | 5 | 0 | 0 |
| tests/fast-verify.test.mjs | PASS | 0.86 | 5 | 5 | 0 | 0 |
| tests/claude-level.test.mjs | PASS | 0.31 | 16 | 16 | 0 | 0 |
| tests/flagship-role.test.mjs | PASS | 0.16 | 4 | 4 | 0 | 0 |
| tests/mechanical-lanes.test.mjs | PASS | 1.77 | 7 | 7 | 0 | 0 |
| tests/better-models-tasks-2026-12-23.test.mjs | PASS | 0.47 | 8 | 8 | 0 | 0 |
| tests/long-form-lane.test.mjs | PASS | 0.21 | 10 | 10 | 0 | 0 |
| tests/business-money-lane.test.mjs | PASS | 0.12 | 10 | 10 | 0 | 0 |
| tests/action-fallback.test.mjs | PASS | 0.50 | 7 | 7 | 0 | 0 |
| tests/big-prompt.test.mjs | PASS | 5.73 | 12 | 12 | 0 | 0 |
| tests/cc-crypto.test.mjs | PASS | 0.21 | 11 | 11 | 0 | 0 |
| tests/claude-level-4.test.mjs | PASS | 1.08 | 6 | 6 | 0 | 0 |
| tests/completion-states.test.mjs | PASS | 0.18 | 8 | 8 | 0 | 0 |
| tests/error-clarity.test.mjs | PASS | 0.17 | 6 | 6 | 0 | 0 |
| tests/error-handling-replies.test.mjs | PASS | 1.02 | 8 | 8 | 0 | 0 |
| tests/error-hardening.test.mjs | PASS | 0.25 | 29 | 29 | 0 | 0 |
| tests/evidence-wealth.test.mjs | PASS | 0.20 | 11 | 11 | 0 | 0 |
| tests/exact-decimal.test.mjs | PASS | 0.08 | 5 | 5 | 0 | 0 |
| tests/finish-checks.test.mjs | PASS | 2.13 | 17 | 17 | 0 | 0 |
| tests/full-total-report.test.mjs | PASS | 0.39 | 7 | 7 | 0 | 0 |
| tests/honesty-regression.test.mjs | PASS | 1.96 | 12 | 12 | 0 | 0 |
| tests/http-retry-delay.test.mjs | PASS | 0.11 | 2 | 2 | 0 | 0 |
| tests/model-waits.test.mjs | PASS | 0.73 | 4 | 4 | 0 | 0 |
| tests/money-hardening.test.mjs | PASS | 0.15 | 6 | 6 | 0 | 0 |
| tests/money-report-check.test.mjs | PASS | 0.14 | 11 | 11 | 0 | 0 |
| tests/permissions.test.mjs | PASS | 0.14 | 6 | 6 | 0 | 0 |
| tests/preflight-delivery.test.mjs | PASS | 0.55 | 6 | 6 | 0 | 0 |
| tests/provider-fault-injection.test.mjs | PASS | 1.27 | 4 | 4 | 0 | 0 |
| tests/recovery-roundtrip.test.mjs | PASS | 0.85 | 4 | 4 | 0 | 0 |
| tests/research-kit.test.mjs | PASS | 0.90 | 6 | 6 | 0 | 0 |
| tests/task-clarity.test.mjs | PASS | 0.25 | 5 | 5 | 0 | 0 |
| tests/tor-readiness.test.mjs | PASS | 0.27 | 2 | 2 | 0 | 0 |
| tests/venice-guest-worker.test.mjs | PASS | 0.08 | 9 | 9 | 0 | 0 |
| tests/venice-guest.test.mjs | PASS | 0.25 | 20 | 20 | 0 | 0 |
| tests/endless-guest.test.mjs | PASS | 0.21 | 6 | 6 | 0 | 0 |
| tests/audit-fixes-closed.test.mjs | PASS | 0.33 | 5 | 5 | 0 | 0 |
| tests/write-gate.test.mjs | PASS | 0.22 | 6 | 6 | 0 | 0 |
| tests/failed-hallucination-364.test.mjs | PASS | 0.17 | 6 | 6 | 0 | 0 |
| tests/failure-packet.test.mjs | PASS | 0.23 | 9 | 9 | 0 | 0 |
| tests/money-grounding-checkpoint2.test.mjs | PASS | 0.24 | 15 | 15 | 0 | 0 |
| tests/deliverable-grounding-queue.test.mjs | PASS | 0.25 | 6 | 6 | 0 | 0 |
| tests/update-race-deliverable2.test.mjs | PASS | 0.24 | 12 | 12 | 0 | 0 |
| tests/audit-372.test.mjs | PASS | 0.17 | 7 | 7 | 0 | 0 |
| tests/audit-373.test.mjs | PASS | 5.25 | 8 | 8 | 0 | 0 |
| tests/audit-374.test.mjs | PASS | 0.48 | 11 | 11 | 0 | 0 |
| tests/audit-375.test.mjs | PASS | 0.48 | 5 | 5 | 0 | 0 |
| tests/audit-376.test.mjs | PASS | 0.12 | 3 | 3 | 0 | 0 |
| tests/audit-377.test.mjs | PASS | 0.18 | 4 | 4 | 0 | 0 |
| tests/audit-378.test.mjs | PASS | 0.13 | 5 | 5 | 0 | 0 |
| tests/audit-379.test.mjs | PASS | 0.25 | 10 | 10 | 0 | 0 |
| tests/audit-380.test.mjs | PASS | 0.13 | 3 | 3 | 0 | 0 |
| tests/audit-381.test.mjs | PASS | 0.19 | 4 | 4 | 0 | 0 |
| tests/audit-382.test.mjs | PASS | 0.23 | 6 | 6 | 0 | 0 |
| tests/audit-384.test.mjs | PASS | 0.18 | 15 | 15 | 0 | 0 |
| tests/audit-385.test.mjs | PASS | 0.11 | 5 | 5 | 0 | 0 |
| tests/audit-386.test.mjs | PASS | 0.16 | 18 | 18 | 0 | 0 |
| tests/audit-387.test.mjs | PASS | 0.23 | 23 | 23 | 0 | 0 |
| tests/audit-388.test.mjs | PASS | 0.16 | 16 | 16 | 0 | 0 |
| tests/audit-389.test.mjs | PASS | 0.25 | 13 | 13 | 0 | 0 |
| tests/audit-390.test.mjs | PASS | 0.40 | 15 | 15 | 0 | 0 |
| tests/audit-391.test.mjs | PASS | 0.46 | 6 | 6 | 0 | 0 |
| tests/audit-392.test.mjs | PASS | 0.27 | 7 | 7 | 0 | 0 |
| tests/audit-393.test.mjs | PASS | 0.28 | 9 | 9 | 0 | 0 |
| tests/cc-real-mode.test.mjs | PASS | 0.32 | 6 | 6 | 0 | 0 |
| tests/snag-pair-394.test.mjs | PASS | 0.13 | 2 | 2 | 0 | 0 |
| tests/audit-396.test.mjs | PASS | 0.23 | 11 | 11 | 0 | 0 |
| tests/audit-397.test.mjs | PASS | 0.12 | 8 | 8 | 0 | 0 |
| tests/audit-398.test.mjs | PASS | 0.13 | 5 | 5 | 0 | 0 |
| tests/audit-399.test.mjs | PASS | 0.16 | 6 | 6 | 0 | 0 |
| tests/audit-400.test.mjs | PASS | 0.18 | 6 | 6 | 0 | 0 |
| tests/audit-401.test.mjs | PASS | 0.14 | 4 | 4 | 0 | 0 |
| tests/audit-402.test.mjs | PASS | 0.17 | 3 | 3 | 0 | 0 |
| tests/audit-403.test.mjs | PASS | 0.16 | 3 | 3 | 0 | 0 |
| tests/audit-404.test.mjs | PASS | 0.16 | 2 | 2 | 0 | 0 |
| tests/audit-405.test.mjs | PASS | 0.13 | 2 | 2 | 0 | 0 |
| tests/audit-406.test.mjs | PASS | 0.11 | 1 | 1 | 0 | 0 |
| tests/audit-407.test.mjs | PASS | 0.14 | 3 | 3 | 0 | 0 |
| tests/audit-408.test.mjs | PASS | 0.12 | 3 | 3 | 0 | 0 |
| tests/audit-409.test.mjs | PASS | 0.14 | 2 | 2 | 0 | 0 |
| tests/audit-410.test.mjs | PASS | 0.11 | 2 | 2 | 0 | 0 |
| tests/audit-411.test.mjs | PASS | 0.14 | 1 | 1 | 0 | 0 |
| tests/audit-412.test.mjs | PASS | 0.07 | 1 | 1 | 0 | 0 |
| tests/audit-413.test.mjs | PASS | 0.08 | 1 | 1 | 0 | 0 |
| tests/audit-414.test.mjs | PASS | 0.14 | 1 | 1 | 0 | 0 |
| tests/audit-415.test.mjs | PASS | 0.07 | 1 | 1 | 0 | 0 |
| tests/audit-416.test.mjs | PASS | 0.08 | 1 | 1 | 0 | 0 |
| tests/audit-417.test.mjs | PASS | 0.07 | 1 | 1 | 0 | 0 |
| tests/audit-418.test.mjs | PASS | 0.12 | 1 | 1 | 0 | 0 |
| tests/audit-419.test.mjs | PASS | 0.12 | 1 | 1 | 0 | 0 |
| tests/audit-421.test.mjs | PASS | 0.08 | 1 | 1 | 0 | 0 |
| tests/audit-422.test.mjs | PASS | 0.07 | 1 | 1 | 0 | 0 |
| tests/audit-424.test.mjs | PASS | 0.11 | 1 | 1 | 0 | 0 |
| tests/audit-426.test.mjs | PASS | 0.14 | 1 | 1 | 0 | 0 |
| tests/audit-427.test.mjs | PASS | 0.14 | 1 | 1 | 0 | 0 |
| tests/audit-428.test.mjs | PASS | 0.14 | 1 | 1 | 0 | 0 |
| tests/audit-429.test.mjs | PASS | 0.14 | 1 | 1 | 0 | 0 |
| tests/audit-430.test.mjs | PASS | 0.14 | 1 | 1 | 0 | 0 |
| tests/audit-431.test.mjs | PASS | 0.14 | 1 | 1 | 0 | 0 |
| tests/audit-432.test.mjs | PASS | 0.08 | 1 | 1 | 0 | 0 |
| tests/audit-433.test.mjs | PASS | 0.84 | 7 | 7 | 0 | 0 |
| tests/audit-434.test.mjs | PASS | 0.12 | 8 | 8 | 0 | 0 |
| tests/audit-435.test.mjs | PASS | 0.14 | 5 | 5 | 0 | 0 |
| tests/audit-436.test.mjs | PASS | 0.10 | 10 | 10 | 0 | 0 |
| tests/audit-437.test.mjs | PASS | 0.14 | 7 | 7 | 0 | 0 |
| tests/audit-438.test.mjs | PASS | 0.21 | 13 | 13 | 0 | 0 |
| tests/audit-439.test.mjs | PASS | 1.25 | 9 | 9 | 0 | 0 |
| tests/audit-440.test.mjs | PASS | 0.99 | 12 | 12 | 0 | 0 |
| tests/audit-441.test.mjs | PASS | 0.17 | 9 | 9 | 0 | 0 |
| tests/audit-442.test.mjs | PASS | 0.39 | 8 | 8 | 0 | 0 |
| tests/audit-443.test.mjs | PASS | 0.09 | 5 | 5 | 0 | 0 |
| tests/audit-444.test.mjs | PASS | 0.18 | 6 | 6 | 0 | 0 |
| tests/audit-446.test.mjs | PASS | 1.15 | 9 | 9 | 0 | 0 |
| tests/audit-447.test.mjs | PASS | 0.18 | 9 | 9 | 0 | 0 |
| tests/audit-448.test.mjs | PASS | 0.21 | 8 | 8 | 0 | 0 |
| tests/audit-449.test.mjs | PASS | 0.10 | 8 | 8 | 0 | 0 |
| tests/audit-450.test.mjs | PASS | 0.18 | 5 | 5 | 0 | 0 |
| tests/audit-451.test.mjs | PASS | 0.50 | 5 | 5 | 0 | 0 |
| tests/audit-452.test.mjs | PASS | 0.58 | 6 | 6 | 0 | 0 |
| tests/audit-453.test.mjs | PASS | 0.16 | 6 | 6 | 0 | 0 |
| tests/audit-454.test.mjs | PASS | 0.20 | 6 | 6 | 0 | 0 |
| tests/audit-455.test.mjs | PASS | 10.18 | 3 | 3 | 0 | 0 |
| tests/audit-456.test.mjs | PASS | 0.19 | 6 | 6 | 0 | 0 |
| tests/audit-457.test.mjs | PASS | 0.20 | 4 | 4 | 0 | 0 |
| tests/audit-458.test.mjs | PASS | 0.21 | 5 | 5 | 0 | 0 |
| tests/audit-459.test.mjs | PASS | 0.17 | 6 | 6 | 0 | 0 |
| tests/audit-460.test.mjs | PASS | 0.44 | 6 | 6 | 0 | 0 |
| tests/audit-461.test.mjs | PASS | 0.19 | 6 | 6 | 0 | 0 |
| tests/audit-462.test.mjs | PASS | 0.18 | 6 | 6 | 0 | 0 |
| tests/audit-463.test.mjs | PASS | 0.14 | 9 | 9 | 0 | 0 |
| tests/audit-464.test.mjs | PASS | 3.61 | 4 | 4 | 0 | 0 |
| tests/audit-465.test.mjs | PASS | 0.23 | 6 | 6 | 0 | 0 |
| tests/audit-466.test.mjs | PASS | 0.18 | 3 | 3 | 0 | 0 |
| tests/audit-467.test.mjs | PASS | 0.25 | 8 | 8 | 0 | 0 |
| tests/audit-468.test.mjs | PASS | 0.14 | 5 | 5 | 0 | 0 |
| tests/audit-469.test.mjs | PASS | 0.24 | 7 | 7 | 0 | 0 |
| tests/audit-470.test.mjs | PASS | 0.17 | 6 | 6 | 0 | 0 |
| tests/audit-471.test.mjs | PASS | 0.22 | 4 | 4 | 0 | 0 |
| tests/audit-472.test.mjs | PASS | 0.19 | 3 | 3 | 0 | 0 |
| tests/audit-473.test.mjs | PASS | 0.19 | 7 | 7 | 0 | 0 |
| tests/audit-474.test.mjs | PASS | 0.27 | 6 | 6 | 0 | 0 |
| tests/audit-475.test.mjs | PASS | 0.38 | 7 | 7 | 0 | 0 |
| tests/audit-476.test.mjs | PASS | 4.44 | 9 | 9 | 0 | 0 |
| tests/audit-477.test.mjs | PASS | 2.42 | 7 | 7 | 0 | 0 |
| tests/audit-478.test.mjs | PASS | 0.36 | 6 | 6 | 0 | 0 |
| tests/audit-479.test.mjs | PASS | 0.38 | 6 | 6 | 0 | 0 |
| tests/audit-480.test.mjs | PASS | 0.32 | 6 | 6 | 0 | 0 |
| tests/audit-481.test.mjs | PASS | 0.34 | 5 | 5 | 0 | 0 |
| tests/audit-482.test.mjs | PASS | 0.33 | 5 | 5 | 0 | 0 |
| tests/audit-483.test.mjs | PASS | 0.38 | 5 | 5 | 0 | 0 |
| tests/audit-484.test.mjs | PASS | 0.10 | 3 | 3 | 0 | 0 |
| tests/audit-484-money.test.mjs | PASS | 0.17 | 3 | 3 | 0 | 0 |
| tests/audit-484-pr.test.mjs | PASS | 0.41 | 5 | 5 | 0 | 0 |
| tests/audit-484-provider.test.mjs | PASS | 1.25 | 4 | 4 | 0 | 0 |
| tests/audit-484-tools.test.mjs | PASS | 0.19 | 6 | 6 | 0 | 0 |
| tests/audit-485.test.mjs | PASS | 0.22 | 9 | 9 | 0 | 0 |
| tests/audit-485-pr.test.mjs | PASS | 0.44 | 5 | 5 | 0 | 0 |
| tests/audit-486.test.mjs | PASS | 0.48 | 5 | 5 | 0 | 0 |
| tests/audit-487-money.test.mjs | PASS | 0.42 | 10 | 10 | 0 | 0 |
| tests/audit-487.test.mjs | PASS | 0.46 | 6 | 6 | 0 | 0 |
| tests/audit-2026-12-27-truth-money.test.mjs | PASS | 0.18 | 9 | 9 | 0 | 0 |
| tests/audit-488.test.mjs | PASS | 0.45 | 6 | 6 | 0 | 0 |
| tests/audit-489.test.mjs | PASS | 0.80 | 6 | 6 | 0 | 0 |
| tests/audit-490.test.mjs | PASS | 0.69 | 6 | 6 | 0 | 0 |
| tests/audit-491.test.mjs | PASS | 0.86 | 6 | 6 | 0 | 0 |
| tests/audit-492.test.mjs | PASS | 0.72 | 6 | 6 | 0 | 0 |
| tests/audit-493.test.mjs | PASS | 1.27 | 6 | 6 | 0 | 0 |
| tests/audit-494.test.mjs | PASS | 1.11 | 6 | 6 | 0 | 0 |
| tests/audit-495.test.mjs | PASS | 0.41 | 5 | 5 | 0 | 0 |
| tests/audit-496.test.mjs | PASS | 0.38 | 7 | 7 | 0 | 0 |
| tests/audit-497.test.mjs | PASS | 0.40 | 7 | 7 | 0 | 0 |
| tests/audit-498.test.mjs | PASS | 0.38 | 7 | 7 | 0 | 0 |
| tests/audit-499.test.mjs | PASS | 0.36 | 6 | 6 | 0 | 0 |
| tests/audit-500.test.mjs | PASS | 0.32 | 8 | 8 | 0 | 0 |
| tests/audit-501.test.mjs | PASS | 0.35 | 8 | 8 | 0 | 0 |
| tests/audit-502.test.mjs | PASS | 0.32 | 8 | 8 | 0 | 0 |
| tests/audit-503.test.mjs | PASS | 0.32 | 8 | 8 | 0 | 0 |
| tests/audit-route-wait.test.mjs | PASS | 0.36 | 7 | 7 | 0 | 0 |
| tests/hookwatch-one-file.test.mjs | PASS | 1.21 | 3 | 3 | 0 | 0 |
| tests/live-run-lock.test.mjs | PASS | 0.08 | 2 | 2 | 0 | 0 |
| tests/hookwatch-repeat-step.test.mjs | PASS | 2.29 | 3 | 3 | 0 | 0 |
| tests/hookwatch-live-fixes.test.mjs | PASS | 15.42 | 10 | 10 | 0 | 0 |
| tests/audit-hookwatch-live.test.mjs | PASS | 0.27 | 3 | 3 | 0 | 0 |
| tests/split-sessions.test.mjs | PASS | 24.71 | 11 | 11 | 0 | 0 |

### Full npm test

```
$ cd <git clone of 47a8706> && VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
exit=0 · 367 s · tests 4757 · pass 4757 · fail 0 · cancelled 0 · skipped 0 · todo 0
```
Note: the per-file tests/cli-once.test.mjs failure was only --version build stamp unknown because a git archive tree has no .git; in the git clone it passed 56/56. That is an environment artifact, not a product regression.

## 2. Modules (lib/ + bin/: node --check then dynamic import())

Files found: **281** (277 under lib/, 4 under bin/). node --check: **281/281 pass**. Import: **252/281 import cleanly**; 29 do not:

- **27 files under lib/app-gen/feature-templates/**: import fails with ERR_MODULE_NOT_FOUND for ./store.mjs, ../src/app.mjs, etc. These are template asset files copied/rewritten into generated apps, not directly runnable modules. The generator reads them with readFileSync(new URL('./feature-templates/<name>', import.meta.url)) (lib/app-gen/generate.mjs:42). Not dead code, but node --check passes and direct import does not.
- **bin/local-verify.mjs**: importing runs its top-level CLI and exits 2 with Usage: node bin/local-verify.mjs (from the local project directory) — by design, not a crash.
- **lib/frontier.mjs**: **REAL BUG.** Direct import throws ReferenceError: Cannot access 'FRONTIER_SCHEMA' before initialization at lib/tools.mjs:426 (TOOL_SCHEMA = applyToolDocs([..., ...FRONTIER_SCHEMA, ...])) because frontier.mjs and tools.mjs import each other and frontier.mjs is the entry point. The CLI works because bin/termux-code.mjs imports tools.mjs first.

**Dead-code candidates (never statically imported by CLI, lib, tests or scripts):** 13 files: 12 files in lib/app-gen/feature-templates/ (template assets, used as text, see above) and **lib/app-gen/spec-from-prompt.mjs** (compatibility re-export only; no caller anywhere). **Modules imported only by tests (8):** lib/server-tools.mjs, lib/bench-model-health.mjs, lib/auth.mjs, lib/guest.mjs, lib/live-run-lock.mjs, lib/money-evidence.mjs, lib/proxy-server.mjs, lib/heartbeat.mjs.

| Module | --check | Import | Note |
|---|---|---|---|
| bin/local-verify.mjs | OK | FAIL(2) | exits 2 with usage by design |
| bin/security-audit.mjs | OK | OK |  |
| bin/termux-code.mjs | OK | OK |  |
| bin/workspace-doctor.mjs | OK | OK |  |
| lib/action-fallback.mjs | OK | OK |  |
| lib/agent.mjs | OK | OK |  |
| lib/agents.mjs | OK | OK |  |
| lib/app-gen/feature-schema.mjs | OK | OK |  |
| lib/app-gen/feature-templates/api-handlers.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/api.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/api.test.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/audit.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/auth.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/auth.test.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/cli-auth-commands.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/cli-billing-commands.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/cli-data-commands.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/cli-features.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/cli-support.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/csv.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/csv.test.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/errors.mjs | OK | OK |  |
| lib/app-gen/feature-templates/inventory.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/inventory.test.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/invoices.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/invoices.test.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/middleware.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/migrations.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/money.mjs | OK | OK |  |
| lib/app-gen/feature-templates/money.test.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/payments.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/payments.test.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/query.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/reports.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/reports.test.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/services.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/feature-templates/services.test.mjs | OK | FAIL(1) | template asset (missing generated sibling) |
| lib/app-gen/gen-app.mjs | OK | OK |  |
| lib/app-gen/gen-cli.mjs | OK | OK |  |
| lib/app-gen/gen-domain.mjs | OK | OK |  |
| lib/app-gen/gen-persistence.mjs | OK | OK |  |
| lib/app-gen/gen-router.mjs | OK | OK |  |
| lib/app-gen/gen-search.mjs | OK | OK |  |
| lib/app-gen/gen-store.mjs | OK | OK |  |
| lib/app-gen/gen-validation.mjs | OK | OK |  |
| lib/app-gen/generate.mjs | OK | OK |  |
| lib/app-gen/padding-check.mjs | OK | OK |  |
| lib/app-gen/spec-from-prompt.mjs | OK | OK |  |
| lib/app-gen/spec-step.mjs | OK | OK |  |
| lib/app-gen/spec-util.mjs | OK | OK |  |
| lib/atomic-write.mjs | OK | OK |  |
| lib/attachments.mjs | OK | OK |  |
| lib/audit-trail.mjs | OK | OK |  |
| lib/audit.mjs | OK | OK |  |
| lib/auth.mjs | OK | OK |  |
| lib/auto-memory.mjs | OK | OK |  |
| lib/autocommit.mjs | OK | OK |  |
| lib/autopilot.mjs | OK | OK |  |
| lib/background.mjs | OK | OK |  |
| lib/batch-limit.mjs | OK | OK |  |
| lib/bench-live.mjs | OK | OK |  |
| lib/bench-model-health.mjs | OK | OK |  |
| lib/bench-write-gate.mjs | OK | OK |  |
| lib/bench.mjs | OK | OK |  |
| lib/big-build.mjs | OK | OK |  |
| lib/big-prompt-contract.mjs | OK | OK |  |
| lib/big-task-lane.mjs | OK | OK |  |
| lib/big-task/feature.mjs | OK | OK |  |
| lib/big-task/game.mjs | OK | OK |  |
| lib/big-task/parser.mjs | OK | OK |  |
| lib/big-task/tracker.mjs | OK | OK |  |
| lib/brand-studio.mjs | OK | OK |  |
| lib/browser.mjs | OK | OK |  |
| lib/build-budget.mjs | OK | OK |  |
| lib/build-finish.mjs | OK | OK |  |
| lib/build-info.mjs | OK | OK |  |
| lib/build-state.mjs | OK | OK |  |
| lib/business-money-lane.mjs | OK | OK |  |
| lib/catalogue-refresh.mjs | OK | OK |  |
| lib/cc-crypto.mjs | OK | OK |  |
| lib/cc-script.mjs | OK | OK |  |
| lib/chat-continuity.mjs | OK | OK |  |
| lib/chat-files.mjs | OK | OK |  |
| lib/chat-intent.mjs | OK | OK |  |
| lib/child-cleanup.mjs | OK | OK |  |
| lib/chunk-guard.mjs | OK | OK |  |
| lib/citations.mjs | OK | OK |  |
| lib/clean-screen.mjs | OK | OK |  |
| lib/cli-args.mjs | OK | OK |  |
| lib/commands.mjs | OK | OK |  |
| lib/completion-state.mjs | OK | OK |  |
| lib/context.mjs | OK | OK |  |
| lib/deliverable-discovery.mjs | OK | OK |  |
| lib/deliverable-text.mjs | OK | OK |  |
| lib/destructive.mjs | OK | OK |  |
| lib/device.mjs | OK | OK |  |
| lib/doc-from-source.mjs | OK | OK |  |
| lib/doctor.mjs | OK | OK |  |
| lib/edit-guard.mjs | OK | OK |  |
| lib/efficiency.mjs | OK | OK |  |
| lib/effort.mjs | OK | OK |  |
| lib/error-clarity.mjs | OK | OK |  |
| lib/errors.mjs | OK | OK |  |
| lib/eta-policy.mjs | OK | OK |  |
| lib/evidence.mjs | OK | OK |  |
| lib/exact-decimal.mjs | OK | OK |  |
| lib/exchange/amm.mjs | OK | OK |  |
| lib/exchange/audit.mjs | OK | OK |  |
| lib/exchange/decimal.mjs | OK | OK |  |
| lib/exchange/engine.mjs | OK | OK |  |
| lib/exchange/escrow.mjs | OK | OK |  |
| lib/exchange/ledger.mjs | OK | OK |  |
| lib/exchange/orderbook.mjs | OK | OK |  |
| lib/exchange/risk.mjs | OK | OK |  |
| lib/failover.mjs | OK | OK |  |
| lib/failure-packet.mjs | OK | OK |  |
| lib/fast-verify.mjs | OK | OK |  |
| lib/finish-checks.mjs | OK | OK |  |
| lib/finish-early.mjs | OK | OK |  |
| lib/first-attempt.mjs | OK | OK |  |
| lib/flagship-role.mjs | OK | OK |  |
| lib/frontier.mjs | OK | FAIL(1) | ReferenceError FRONTIER_SCHEMA circular import |
| lib/gateway-tools.mjs | OK | OK |  |
| lib/git-workflow.mjs | OK | OK |  |
| lib/grounding.mjs | OK | OK |  |
| lib/guest.mjs | OK | OK |  |
| lib/headless.mjs | OK | OK |  |
| lib/heartbeat.mjs | OK | OK |  |
| lib/history.mjs | OK | OK |  |
| lib/hooks-events.mjs | OK | OK |  |
| lib/hooks-http.mjs | OK | OK |  |
| lib/hooks.mjs | OK | OK |  |
| lib/hookwatch-server-fallback.mjs | OK | OK |  |
| lib/hot-update.mjs | OK | OK |  |
| lib/http-client.mjs | OK | OK |  |
| lib/http.mjs | OK | OK |  |
| lib/import-check.mjs | OK | OK |  |
| lib/init.mjs | OK | OK |  |
| lib/keymap.mjs | OK | OK |  |
| lib/large-write.mjs | OK | OK |  |
| lib/line-editor.mjs | OK | OK |  |
| lib/live-run-lock.mjs | OK | OK |  |
| lib/local-money.mjs | OK | OK |  |
| lib/local-verification.mjs | OK | OK |  |
| lib/long-form-lane.mjs | OK | OK |  |
| lib/loop-breaker.mjs | OK | OK |  |
| lib/mcp-manager.mjs | OK | OK |  |
| lib/mcp.mjs | OK | OK |  |
| lib/mechanical-lanes.mjs | OK | OK |  |
| lib/memory.mjs | OK | OK |  |
| lib/message-queue.mjs | OK | OK |  |
| lib/models.mjs | OK | OK |  |
| lib/module-swarm.mjs | OK | OK |  |
| lib/money-brief.mjs | OK | OK |  |
| lib/money-evidence.mjs | OK | OK |  |
| lib/money-lane.mjs | OK | OK |  |
| lib/money-report-check.mjs | OK | OK |  |
| lib/money.mjs | OK | OK |  |
| lib/narration.mjs | OK | OK |  |
| lib/natural-stop.mjs | OK | OK |  |
| lib/no-simulation.mjs | OK | OK |  |
| lib/not-done.mjs | OK | OK |  |
| lib/outage.mjs | OK | OK |  |
| lib/output-styles.mjs | OK | OK |  |
| lib/owner-status.mjs | OK | OK |  |
| lib/page-checks.mjs | OK | OK |  |
| lib/parallel-tools.mjs | OK | OK |  |
| lib/patch.mjs | OK | OK |  |
| lib/path-suggest.mjs | OK | OK |  |
| lib/payout-policy.mjs | OK | OK |  |
| lib/pending-effect.mjs | OK | OK |  |
| lib/permission-modes.mjs | OK | OK |  |
| lib/permissions.mjs | OK | OK |  |
| lib/phase-checkpoint.mjs | OK | OK |  |
| lib/phone-auto-setup.mjs | OK | OK |  |
| lib/phone-control.mjs | OK | OK |  |
| lib/phone-setup.mjs | OK | OK |  |
| lib/phone.mjs | OK | OK |  |
| lib/plan-file.mjs | OK | OK |  |
| lib/plan-mode.mjs | OK | OK |  |
| lib/plan-step-cap.mjs | OK | OK |  |
| lib/platform-paths.mjs | OK | OK |  |
| lib/plugins.mjs | OK | OK |  |
| lib/project-config.mjs | OK | OK |  |
| lib/project-context.mjs | OK | OK |  |
| lib/prompt-input.mjs | OK | OK |  |
| lib/prompt-path-guard.mjs | OK | OK |  |
| lib/provider-diagnostics.mjs | OK | OK |  |
| lib/provider-swarm.mjs | OK | OK |  |
| lib/proxy-server.mjs | OK | OK |  |
| lib/proxy.mjs | OK | OK |  |
| lib/queue-race.mjs | OK | OK |  |
| lib/rate-limit.mjs | OK | OK |  |
| lib/real-tx.mjs | OK | OK |  |
| lib/reasoning.mjs | OK | OK |  |
| lib/recon-local.mjs | OK | OK |  |
| lib/recon-service.mjs | OK | OK |  |
| lib/recon.mjs | OK | OK |  |
| lib/recovery-effects.mjs | OK | OK |  |
| lib/rename-lane.mjs | OK | OK |  |
| lib/repeat-guard.mjs | OK | OK |  |
| lib/reply-guard.mjs | OK | OK |  |
| lib/repo-connector.mjs | OK | OK |  |
| lib/requirements-check.mjs | OK | OK |  |
| lib/research-first.mjs | OK | OK |  |
| lib/research-gate.mjs | OK | OK |  |
| lib/research-how.mjs | OK | OK |  |
| lib/research-kit.mjs | OK | OK |  |
| lib/rewind-cli.mjs | OK | OK |  |
| lib/rewind.mjs | OK | OK |  |
| lib/route-health-store.mjs | OK | OK |  |
| lib/run-errors.mjs | OK | OK |  |
| lib/runs.mjs | OK | OK |  |
| lib/runtime-planning.mjs | OK | OK |  |
| lib/safe-path.mjs | OK | OK |  |
| lib/secret-guard.mjs | OK | OK |  |
| lib/secrets-vault.mjs | OK | OK |  |
| lib/security-audit.mjs | OK | OK |  |
| lib/server-tools.mjs | OK | OK |  |
| lib/session-children.mjs | OK | OK |  |
| lib/session-commands.mjs | OK | OK |  |
| lib/session-export.mjs | OK | OK |  |
| lib/session-guard.mjs | OK | OK |  |
| lib/sessions.mjs | OK | OK |  |
| lib/skills.mjs | OK | OK |  |
| lib/smarter.mjs | OK | OK |  |
| lib/spec-files.mjs | OK | OK |  |
| lib/split.mjs | OK | OK |  |
| lib/stage-flow.mjs | OK | OK |  |
| lib/staged-selfcheck.mjs | OK | OK |  |
| lib/stall.mjs | OK | OK |  |
| lib/startup.mjs | OK | OK |  |
| lib/stream-gate.mjs | OK | OK |  |
| lib/subagent-config.mjs | OK | OK |  |
| lib/subagent-runner.mjs | OK | OK |  |
| lib/subagents.mjs | OK | OK |  |
| lib/swarm-lane.mjs | OK | OK |  |
| lib/swarm/kinds-expression.mjs | OK | OK |  |
| lib/swarm/kinds-systems.mjs | OK | OK |  |
| lib/swarm/kinds-world.mjs | OK | OK |  |
| lib/swarm/manifest.mjs | OK | OK |  |
| lib/task-checkpoint.mjs | OK | OK |  |
| lib/task-drift.mjs | OK | OK |  |
| lib/task-plan.mjs | OK | OK |  |
| lib/task-progress.mjs | OK | OK |  |
| lib/task-report.mjs | OK | OK |  |
| lib/task-routing.mjs | OK | OK |  |
| lib/task-summary.mjs | OK | OK |  |
| lib/text-tools.mjs | OK | OK |  |
| lib/thinking-system.mjs | OK | OK |  |
| lib/timeouts.mjs | OK | OK |  |
| lib/todo.mjs | OK | OK |  |
| lib/token-store-fs.mjs | OK | OK |  |
| lib/tool-availability.mjs | OK | OK |  |
| lib/tool-call-guard.mjs | OK | OK |  |
| lib/tool-discipline.mjs | OK | OK |  |
| lib/tool-docs.mjs | OK | OK |  |
| lib/tool-repair.mjs | OK | OK |  |
| lib/tool-schema.mjs | OK | OK |  |
| lib/tool-suggest.mjs | OK | OK |  |
| lib/tools.mjs | OK | OK |  |
| lib/tor.mjs | OK | OK |  |
| lib/tui.mjs | OK | OK |  |
| lib/turn-outcome.mjs | OK | OK |  |
| lib/turn-quality.mjs | OK | OK |  |
| lib/uncensored.mjs | OK | OK |  |
| lib/untrackable.mjs | OK | OK |  |
| lib/update-check.mjs | OK | OK |  |
| lib/update-run.mjs | OK | OK |  |
| lib/update-smoke.mjs | OK | OK |  |
| lib/usage-ledger.mjs | OK | OK |  |
| lib/user-surface.mjs | OK | OK |  |
| lib/venice-guest.mjs | OK | OK |  |
| lib/verify.mjs | OK | OK |  |
| lib/web-evidence.mjs | OK | OK |  |
| lib/web.mjs | OK | OK |  |
| lib/work-status.mjs | OK | OK |  |
| lib/workflow-diagram.mjs | OK | OK |  |
| lib/workspace-doctor.mjs | OK | OK |  |
| lib/workspace-preflight.mjs | OK | OK |  |
| lib/write-gate.mjs | OK | OK |  |

## 3. CLI flags and subcommands

| Invocation | Exit | Sec | Result |
|---|---:|---:|---|
| --version | 0 | <1 | PASS — termux-code 0.2.0 · build 47a8706 |
| --help | 0 | <1 | PASS — 7173 bytes usage |
| --nonsense | 2 | 1 | PASS — termux-code: unknown option --nonsense |
| -p "Reply with the single word: hello" --free-only --max-turns 1 --no-update-check | 0 | 42 | PASS — stdout hello; stderr narration/cost lines; provider keyless inferway |
| printf "Reply with the single word: hello" \| -p --json --quiet -C <ws> --no-update-check | 0 | 11 | PASS with diagnostics quirks — one JSON object, answer:"hello"; model/provider says inferway while routesUsed/lastResponseRoute say horde/devstral; completionState:"partial" with 0 unmet |
| -p "Remember the word mango..." --session sweepsess --max-turns 1 | 124 (timeout 150s) | 150 | FAIL (timeout) — no answer output within 150 s; session still saved |
| --resume sweepsess -p "What word did I ask you to remember?" --max-turns 1 --json | 0 | 115 | PASS — JSON answer:"mango" remembered from prior session (slow provider) |
| --doctor | 0 | ~2 | PASS — 12 ok · 2 warning · 0 failed · 15 skipped; gh missing warning; AI Horde live 18 models; phone checks skipped |
| -p - with empty stdin | 2 | 0 | PASS — termux-code: no prompt was provided on stdin. |
| --verify-local (empty workspace) | 2 | 0 | JSON complete:false, stopReason:"no_supported_files" (no supported files in temp ws) |
| --process-report | 0 | 2 | PASS — JSON process sample |
| bench (no suite) | 3 | 1 | PASS — usage bench: missing suite (ten, 25 or pentest) |
| tasks | 0 | 0 | PASS — No background or in-flight runs. (later listed real runs) |
| runs | 0 | 1 | PASS — No background or in-flight runs. |
| status | 0 | 0 | PASS — build/node/workspace/route health text |
| status run-20250101-000000 | 1 | 0 | PASS — No run ... in .termux-code/runs |
| rewind / rewind list | 0 | 0 | PASS — No rewind checkpoints for this session yet. |
| audit (no run) | 1 | 0 | PASS — No audit file found under .termux-code/runs/<runId>/audit.jsonl. |
| audit rules | 0 | 0 | PASS — read-only deny-rule view, permission mode bypass/auto-approve-only |
| wait / stop with no id | 2 | 0 | PASS — usage lines |
| run "Reply with the single word: ok" --headless --max-turns 1 | 1 | 7 | FAIL — final JSON: type:"result", subtype:"success", is_error:false, ok:true, answer:""; assistant delta had "ok"; exit code 1 |
| run "Reply with the single word: ok" --headless --detach then tasks, status <id>, stop <id>, wait <id> | 0 | several | PASS — detach returns runId; tasks/status show running; stop sets state stopped exit 143; wait prints structured SIGTERM result |

## 4. Slash commands (real PTY sessions, temp HOME)

213 command steps across 10 PTY sessions; 77 of 78 unique HELP command heads exercised (only /update skipped). Custom project command /greet and a mock stdio MCP server prompt /demo:hello were also exercised. One line per HELP command head; quirks are in the findings.

| Command | Result | Evidence / note |
|---|---|---|
| /model [search] | PASS | Picker listed 21 models; ESC returned to prompt; selection via picker not completed |
| /models | PASS | 21 free models listed with context/tools |
| /resume | PASS | Reopened saved session (3 messages) and resumed unfinished task |
| /fork [title] | PASS | Forked to new session id |
| /cost [--total] | PASS | cost box; ledger path |
| /tools [filter] | PASS | 51 tools listed; filter read works |
| /doctor | PASS | 12 ok, 2 warning, 0 failed, 15 skipped |
| /update | SKIPPED | Would replace the install checkout / run self-update; not run in cloud |
| /ask <msg> | RAN-ERROR | With dummy eibx token: generic failed-request line (needs real Error Inbox token) |
| /inbox-key <t> | PASS | Saved dummy token |
| /plan <task> | PASS | Wrote plan file, pinned 1-step checklist, continued in auto-approve; task started then stopped |
| /plan check <id> <n> | PASS | Missing plan -> Could not write the plan file: plan not found |
| /tasks [wait <id>] | PARTIAL/FAIL | Idle: PASS (No background or in-flight tasks yet.). Mid-task: FAIL Unknown command. /help for the list. |
| /style [..] | PASS | concise/normal/detailed saved to settings.json |
| /plugin [list\|install\|enable\|disable\|remove] | PASS | list; bad path -> missing plugin.json; enable/disable/remove unknown -> message |
| /verbose [on\|off\|last] | PASS | Settings toggle + last failures message |
| /history [n] | PASS | No chat yet this session. |
| /gateway <url> | PASS | Saved; restart note |
| /gateway-token <t> | PASS | Saved note |
| /gateway off | PASS | Cleared |
| /bro <url> | PASS with bug | Saved; prints literal backslash-n |
| /bro off | PASS with bug | Cleared; prints literal backslash-n |
| /bro-code <c> | PASS with bug | Saved; prints literal backslash-n |
| /sessions | PASS | Listed saved sessions |
| /session <n> | PASS | Bad id -> No such session. /sessions to list. |
| /related <topic> | PASS | No related chats saved in this workspace. |
| /new | PASS | New untitled session |
| /manifest [clear] | PASS | None-saved messages; clear safe |
| /agents [show\|clear] | PASS | No agents / AGENTS.md messages |
| /loop <time> <goal> | PARTIAL | Usage errors tested; live autopilot run not run (would be long live task) |
| /model-info | PASS | Provenance and limits lines |
| /keys | PASS | Provider key box (TEST_API_KEY saved in session) |
| /vault list | PASS | Empty, then listed created name |
| /vault show <name> | FAIL — CRASH | TypeError vault(...).kindOf is not a function; whole REPL exits 1 with generic message (see crashes) |
| /vault add <name> | PASS | Hidden prompt, saved |
| /vault delete <name> | PASS | Deleted |
| /vault lock | PASS | Locked (reopens automatically) |
| /key NAME value | PASS | TEST_API_KEY set for this session and saved. |
| /allow <tool> | PASS | Saved read_file allow |
| /approve | PASS | Auto-approve only explanation |
| /proxy [on\|off\|require\|set\|add\|remove\|spawn\|stop\|test\|status] | PASS | all returned sane messages; local proxy spawned and stopped |
| /untrackable [on\|off\|status] | PASS (status/off) | on (Tor) not run in container |
| /deny <tool> | PASS | Saved bash deny |
| /unpermit <tool> | PASS | Cleared rule |
| /permits | PASS | Listed rules |
| /trace | PASS | trace on message |
| /rename <title> | PASS | Renamed session |
| /export [file] | PASS | Exported sweep-export.md |
| /failover | PASS | No failures; venice-guest not probed note |
| /routing [on\|off\|status] | PASS | Toggles on/off |
| /quiet [on\|off\|status] | PASS | Toggles |
| /verify [on\|off\|<cmd>] | PASS | Status/off/on |
| /compact [instructions] | PASS | [context] nothing old enough to compact yet |
| !<cmd> | PASS | !echo hi-from-slash ran, exit 0, hi-from-slash |
| @<file> | PASS with note | @hello.txt attached file and started a model task (not silent); task stopped later |
| /context [show] | PASS | Context usage lines |
| /status | PASS | Idle and mid-task status box/lines |
| /images | PASS | No images/PDFs message |
| /keymap | PASS | Keymap box |
| /clear | PASS | Conversation cleared. |
| /map | PASS | Stack/files/languages summary |
| /init [--force] | PASS | Refused overwrite; --force wrote TERMUX.md |
| /memory status\|remember\|on\|off\|(none) | PASS | Status, remember, off, on, memory box |
| /undo [id] | PASS | No checkpoints message |
| /rewind [code\|chat\|both] [n] | PASS | No rewinds message |
| /checkpoints [prune [n]] | PASS | None; prune 0 |
| /audit [n] [--json\|rules] | PASS | No audit file; rules view works |
| /permissions | PASS | Permissions box |
| /todos | PASS | No todos message |
| /details | PASS | No task report yet |
| /report | PASS | No task report yet |
| /diff [--stat] | PASS | Working tree diff and stat |
| /commit [--include-dirty] | PASS | Nothing to commit: this session has not changed a file. |
| /pr [base] | PASS (message) | No session commits yet. Run /commit first, then /pr. (gh also absent) |
| /worktree [clean] | PASS | No session worktree active |
| /cwd | PASS | Printed workspace root |
| /repo <owner/repo\|path> | PASS | Already connected message |
| /mcp | PASS | demo server ready: 1 tool, 1 resource, 1 prompt; /mcp test and /mcp reload work; /mcp add bad URL -> generic request-failed line; /mcp remove missing -> message; /mcp add live server not run (local mock used) |
| /mcp add <name> <url> | RAN-ERROR | /mcp add foo not-a-url printed generic The request failed... instead of URL error |
| /mcp test <name> | PASS | demo is up: 1 tools · 1 resources · 1 prompts. |
| /mcp remove <name> | PASS | Missing name message |
| /mcp reload | PASS | Listed server ready |
| /recon | PASS | Ready message; fetched/installed ReconAnything backend in temp HOME (background) |
| /recon start | SKIPPED | Would pip/git install backend; /recon already triggered that in temp HOME |
| /recon update | SKIPPED | Network git update; not run |
| /recon config | PASS | concurrency=8 rps=20 workers=16 |
| /recon url <url> | PASS | Saved URL |
| /recon code <code> | PASS | Saved access code (not shown) |
| /recon active on\|off | PASS | Toggled; background install log lines appeared |
| /browser | FAIL | Routed to /bro handler: printed Saved. Bro is tried first from the next restart. (literal backslash-n); never ran browser diagnostic |
| /device | PASS | Termux:API missing guidance box |
| /device battery | PASS (guidance) | termux-battery-status is not installed |
| /device torch on\|off | PASS (guidance) | termux-torch is not installed install guidance (Android-only hardware) |
| /queue [clear\|remove-last\|send] | PASS | Idle + mid-task: plain text queued, /queue listed, /stop held it, /queue clear dropped 1; note /queue <text> prints usage, queueing is by plain message |
| /split [prompt] | PASS | list/switch/close/default/note with args; /split together <prompt> opened session 2 in tmux; plain separate-mode live /split <prompt> not run |
| /split together [prompt] | PARTIAL | Main session (Qwen4 35B) ran live steps; session 2 (Qwen3.8 27B, inferway) started in tmux but stayed waiting for a handoff note for ~20 s until closed; second model never took a turn |
| /split default together\|separate | PASS | Saved together/separate |
| /stop | PARTIAL/FAIL | Mid-task: PASS ([interrupt] stopping this turn; session kept.). Idle: FAIL Unknown command. /help for the list. |
| /exit | PASS | Exits idle; while a task runs refuses with can't do that while a task runs, /stop first (expected) |
| custom /greet world | PASS | [command /greet · project] expanded hello world; started task; model reply not awaited (stopped) |
| MCP prompt /demo:hello Sweep | PASS | [mcp prompt demo:hello · args {"who":"Sweep"}]; task started; reply not awaited |
| MCP prompt /mcp prompt demo hello Sweep | PASS (validation) | Prompt arguments must be one JSON object... (needs JSON args at end) |

## 5. Tools (every tool in TOOL_SCHEMA, invoked for real in a temp workspace)

51 schema tools found in lib/tools.mjs TOOL_SCHEMA; all 51 invoked directly via runTool with a temp workspace seeded with files, a git repo, a skill folder, a PNG, a spec and a test. Plus process list/logs/stop after start. Results: 49 sane OK, 2 returned contextual error text (task with no spawn callback, read_skill fixture not recognised), 0 crashed, 0 hung.

| Tool | Result | Output / effect check |
|---|---|---|
| list_dir | OK | .termux-code/ app-spec.json appspec/ data.json expanded/ hello.txt package.json pixel.png sample.test.mjs spec.md src/ sub/ |
| project_map | OK | Workspace map (.): app-spec.json appspec/ data.json expanded/ hello.txt package.json pixel.png sample.test.mjs spec.md src/ sub/ expanded/app-spec.json src/app.js package.json scripts: {"test":"node --test sample.test.mj |
| read_spec_section | OK | [SECTION S01 of spec.md lines 1-2 — One] 1: one 2: two |
| read_files | OK | --- hello.txt --- 1: hello world 2: line two 3: line three 4:   --- src/app.js --- 1: export function add(a,b){return a+b;} 2: export const x = 1; 3:  |
| read_file | OK |     1	hello world     2	line two     3	line three     4	 |
| read_skill | OK | Unknown skill "hello". Available skills: (none). |
| write_file | OK | Wrote 2 lines (20 characters) to written.txt.  Diff: --- /dev/null +++ b/written.txt @@ -0,0 +1,3 @@ +hello written +line2 + |
| append_file | OK | Appended 1 lines (9 characters) to written.txt. Now 3 lines (29 characters) total. Looks complete (brackets/fences balanced) and the syntax check passed. If more sections remain, keep appending; otherwise verify the fina |
| edit_file | OK | Edited written.txt. Now on disk:     1	hello edited     2	line2     3	appended Backup: .termux-code/backups/written.txt.bak  Diff: --- a/written.txt +++ b/written.txt @@ -1,3 +1,3 @@ -hello written +hello edited  line2   |
| multi_edit | OK | Edited written.txt. Now on disk:     1	hello edited     2	LINE2     3	appended     4	 Backup: .termux-code/backups/written.txt.bak  Diff: --- a/written.txt +++ b/written.txt @@ -1,4 +1,4 @@  hello edited -line2 +LINE2  a |
| apply_patch | OK | Created patched.txt.     1	patched line     2	 --- /dev/null +++ b/patched.txt @@ -0,0 +1,2 @@ +patched line + |
| grep | OK | hello.txt:1: hello world written.txt:1: hello edited |
| bash | OK | exit 0 hi |
| secrets | OK | No secrets saved in the vault yet. |
| web_search | OK | Search results are leads, not facts: snippets are never evidence. The top pages below were read in full — cite their fetched URL verbatim and state the source date; take every number/date/price only from fetched or live  |
| fetch_url | OK | HTTP 200 https://example.com/ · Fetched: 2026-12-27T18:48:56.950Z · source: https://example.com/ · Source date: not stated (fetched: 2026-12-27) Example Domain This domain is for use in documentation examples without nee |
| proxy | OK | proxy: OFF, not configured setup: /proxy set http://user:pass@your-proxy-host:8080 then it stays on every startup. /proxy require on = never fall back direct. covers: model calls (gateway, direct Horde, venice-guest), ca |
| run_tests | OK | exit 0 > ws@1.0.0 test > node --test sample.test.mjs  ✔ ok (0.927654ms) ℹ tests 1 ℹ suites 0 ℹ pass 1 ℹ fail 0 ℹ cancelled 0 ℹ skipped 0 ℹ todo 0 ℹ duration_ms 76.083809  npm notice npm notice New major version of npm av |
| task | ERROR | Sub-agents are not available in this session. Do the work yourself inline with read_file, edit_file, bash and the other tools — do not call task again for this. |
| read_resource | OK | No MCP server named "none" is configured. |
| search_tools | OK | No MCP tool matched "memory". Try search_tools with another name or description, or check /mcp for loaded servers. |
| phone | OK | {"termuxApiInstalled":false,"smsAvailable":false,"telephonyInfoAvailable":false,"emailComposerAvailable":false,"note":"Android permissions and a configured SMS/email app are also required. A phone cannot manufacture a ne |
| browser | OK | (text-only read — no Chromium on this phone; click/type/scroll need it: pkg install -y chromium) HTTP 200 https://example.com/ · Fetched: 2026-12-27T18:48:57.492Z · source: https://example.com/ · Source date: not stated  |
| app_spec | OK | Wrote app-spec.json and expanded 11 files locally from your spec (action author): src/validation.mjs 161 lines, src/store.mjs 268 lines, src/persistence.mjs 204 lines, src/search.mjs 231 lines, src/domain.mjs 216 lines,  |
| expand_app_spec | OK | Expanded app-spec.json locally (no model step): wrote 11 files (src/validation.mjs 159 lines, src/store.mjs 268 lines, src/persistence.mjs 204 lines, src/search.mjs 231 lines, src/domain.mjs 216 lines, src/cli.mjs 226 li |
| recon_anything | OK | Recon ready: built-in plugins scan locally now. Full ReconAnything backend is not running yet at http://127.0.0.1:8000 (connection failed); it installs from git in the background on the first recon call and later calls u |
| money | OK | Address 0x0000000000000000000000000000000000000000 (0x0000…0000), checksum: none (all one case: no typo protection), ZERO address (burn). Eyeball first/last characters against the wallet and confirm the chain matches the |
| device | OK | termux-battery-status is not installed. Install both halves: (1) the Termux:API app from the same source as Termux (F-Droid or Play, they must match), open it once; (2) in Termux run: pkg install -y termux-api. Then gran |
| phone_control | OK | phone_control is not set up: no transport answered as shell uid=2000, so there is no shell identity to see/tap other apps. - adb: adb not found (auto-setup installs it with pkg install -y android-tools) Next: run /doctor |
| glob | OK | hello.txt patched.txt written.txt |
| read_range | OK |     1	hello world     2	line two ... hello.txt: lines 1-2 of 4 |
| file_info | OK | hello.txt type: file language: txt size: 32 B (32 bytes) modified: 2026-12-27T18:48:48.304Z mode: 644 sha256: c00df4d21dab9ba56f99728b616292c3095fb7c3b57975399b8867266277ab8f lines: 4 |
| read_image | OK | pixel.png: PNG 1x1, 68 B (68 bytes). data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII= |
| outline | OK | src/app.js (3 lines)     1	function add |
| repo_map | OK | repo: toolws files: 34 (161.6 KB) languages: .mjs 19, .json 7, .txt 3, .md 3, .png 1, .js 1 manifests: package.json name: ws 1.0.0 scripts: test directories:   expanded/ 12   appspec/ 12   expanded/src/ 8   appspec/src/  |
| move_file | OK | Moved written.txt -> moved.txt. |
| delete_file | OK | Deleted moved.txt. |
| make_dir | OK | Created directory newdir. |
| diff_files | OK | No changes. |
| git | OK | git status: exit 0 ?? .termux-code/backups/ ?? app-spec.json ?? appspec/ ?? expanded/ ?? patched.txt |
| http_request | OK | HTTP 200 OK content-type: text/html; charset=utf-8  <!doctype html><html lang=en><head><meta charset=utf-8><link rel=icon href=data:,><meta name=viewport content="width=device-width,initial-scale=1"><title>Example Domain |
| download_file | OK | Downloaded 577 B to example.html (sha256 25ddf2c883e0d195...). |
| json_query | OK | number 42 |
| todo | OK | Saved the task list. 0/2 done [ ] 1. one [ ] 2. two |
| todo_write | OK | ok |
| remember | OK | Remembered: Sweep test preference. |
| checkpoint | OK | Created checkpoint my67caoi (1 file(s), 32 B). /undo restores workspace files only; it does not undo outside effects (started servers, sent requests, or files written outside the launch folder). |
| process | OK | Started p-07c6bb3f (pid 23368) in the background; log .termux-code/proc/p-07c6bb3f.log. Read it with process logs, stop it with process stop. |
| ports | OK | listening TCP ports (1) 22022  cwd: toolws |
| sysinfo | OK | os: linux 7.0.0-38-generic (x64) node: v24.22.1 cpus: 2 x Intel(R) Xeon(R) E-2386G CPU @ 3.50GHz load: 0.77, 0.34, 0.17 memory: 3.3 GB free of 3.8 GB uptime: 0h shell: /bin/bash termux: no cwd: /tmp/tc-sweep-sgJk/toolws  |
| session_command | OK | context: 10% |
| process:list | OK | p-07c6bb3f running pid 23368 · sweep-job sleep 3 · log .termux-code/proc/p-07c6bb3f.log |

**Effect checks (EFFECTS):** {"write_edit":false,"written_deleted":true,"patched":true,"dir":true,"download":true,"app_spec_written":true,"expanded_files":true,"remember":true,"todo_file":true}

Effects verified on disk: written.txt created/appended/edited/multi-edited, moved.txt moved then deleted, patched.txt created by apply_patch, newdir created, example.html downloaded (577 B), expanded/ got 11 generated files, appspec/ got 11 generated files, .termux-code/memory.md written, .termux-code/todo.json written, checkpoint created, background process sleep 3 started (pid) and stopped. No tool claimed success while the effect was missing. task returned Sub-agents are not available in this session... because this direct call supplied no spawn callback; the real CLI sub-agent path is covered by passed tests/cli-once.test.mjs (runs the task tool as a sub-agent instead of throwing) and tests/subagents.test.mjs / tests/subagent-v2.test.mjs.

## 6. Generated apps, money/payout lane, split together

| Lane | Result | Detail |
|---|---|---|
| app_spec compact author -> generated app tests | PASS | Wrote app-spec.json + 11 files; generated suite node --test: 19 tests, 19 pass, 0 fail, 0.18 s |
| expand_app_spec full JSON spec -> generated app tests | **FAIL** | Wrote 11 files (159–268 lines each); generated suite: 19 tests, **16 pass, 3 fail** — cli export returns all collections (unknown command "export"), router dispatches CRUD, search and errors (job not found: search), router summary and validation error shapes (no route for GET /reports/summary). Reproduced in a fresh dir from the exact spec in tests/app-gen.test.mjs. |
| Repo test tests/app-gen.test.mjs "generated app passes its own suite" | **FALSE PASS** | The parent test runs under node --test with NODE_TEST_CONTEXT=child-v8; its execFile node --test inherits that env and Node prints `Warning: node:test run() is being called recursively within a test file. skipping running files.` and exits 0 without running any tests. Verified: NODE_TEST_CONTEXT=child-v8 node --test in the failing generated app exits 0 and skips files. |
| Money lane (runMoneyLane, transfer gas plan) | PASS | ok=true, mode=transfer, wrote transfer-plan.md, money-report-check ok=true, no issues |
| Payout lane end to end (temp dir) | PASS | Exact expected {"payouts":{"C001":"92.02","C002":"184.03"},"total_payout":"276.05"}. Wrong payouts.json rejected before write by runTool (Error: payouts.json rejected before write ...) and not created; correct file written; checkFinishDeliverables ok=true; tampered file fails with payouts-mismatch |
| /split together two live models on tiny job | PARTIAL | Created team, opened session 2 on second live model (inferway qwen3.8-27b) in tmux; main model ran live steps 1→2 and posted team note ok; session 2 stayed waiting for a handoff note from another session… for ~20 s and was closed with /split close 2. No second-model turn observed. |

## 7. Could not be run in this cloud container

- **Android/Termux-only phone paths:** /device, /device battery, /device torch on, and phone, device, phone_control tools. They correctly returned termux-battery-status / termux-torch / Termux:API missing guidance; no Android runtime here.
  - Owner on phone: pkg install -y termux-api, open Termux:API once, grant permissions, then termux-code --doctor, /device, /device battery, /device torch on; tests: node --test tests/device.test.mjs tests/phone.test.mjs tests/phone-capabilities.test.mjs tests/android-terminal.test.mjs.
- **/update self-update:** would replace the install checkout; skipped. Owner on phone: /update (or reinstall script).
- **/recon start and /recon update:** heavy git + pip backend install/update; /recon, /recon active on, /recon code already triggered a background fetch/venv setup in temp HOME. Owner: /recon start / /recon update.
- **Live /loop <time> <goal> autopilot:** usage/error paths tested; full timed autopilot not run. Owner: /loop 5m <small goal>.
- **Live /split switch 2:** would attach/interact with the tmux child; not run to avoid stealing the PTY. /split close 2 was run and closed the child.
- **/mcp add with a real network MCP server:** local stdio mock MCP server was used instead; /mcp list, /mcp test, /mcp reload, /mcp remove, prompt /demo:hello and tool dispatch were exercised.
- **Keyed providers, bills and real transactions:** no provider keys in the container; live calls only keyless Inferway guest and AI Horde. gh absent (so /pr only reached its no-commits message). No real crypto transaction was sent (money/payout lanes are deterministic/read-only and were verified offline).
- **Chromium GUI browser:** no Chromium; browser tool fell back to text-only read of https://example.com. --brand-studio, --obd2, --edit-media, --receipt-workbook local interactive/media programs were not run.

## 8. Crashes, hangs and exact repro

### 8.1 CRASH — /vault show <name> kills the REPL (exit 1)
```
# in a PTY with a temp HOME, from bin/termux-code.mjs at 47a8706:
$ /vault add foo
  Value for foo (hidden):
$ secretvalue123
  Saved as foo in your vault.
$ /vault list
  Saved secrets: foo
$ /vault show foo
The request failed. Next: retry once; if it repeats, resume from the checkpoint on another route (/model switches brains). Check /verbose or .termux-code/logs for technical detail.
# child exited with status 1 (wait status 256 >> 8). errors.log:
2026-12-27T19:00:00.379Z [fatal] TypeError: vault(...).kindOf is not a function
```
Reproduced twice (fresh HOME and session 2). Stack detail: bin/termux-code.mjs handleSecretCommand -> vault().kindOf(resolved); SecretsVault has no kindOf method. handleSecretAsk also calls v.kindOf, so natural-language secret asks likely crash the same way.

### 8.2 FAILURE — termux-code run "<task>" --headless returns success-shaped result with empty answer and exit 1
```
$ node bin/termux-code.mjs run "Reply with the single word: ok" --headless --max-turns 1 --no-update-check
exit=1
# assistant event: {"type":"assistant","delta":true,"text":"ok","message":{"role":"assistant","content":[{"type":"text","text":"ok"}]}}
# final event: {"type":"result","subtype":"success","is_error":false,"ok":true,"answer":"","result":"",...,"stop_reason":"model_answer","completionState":"partial","completion":{"state":"partial","label":"Partial — 0 unmet requirements","verified":false,"unmet":[]},...}
```
Also observed in one-shot --json: result model/provider = inferway/qwen while routesUsed and lastResponseRoute = horde/lmstudio/devstral-small-2-24b-instruct-2512; completionState:"partial" with 0 unmet for a one-word answer.

### 8.3 FALSE PASS — generated app tests pass in repo suite only because nested node --test skips
```
$ node -e "generateToDisk(spec from tests/app-gen.test.mjs, tempdir)" && (cd tempdir && node --test)
exit=1 · tests 19 · pass 16 · fail 3
  ✖ cli export returns all collections — UsageError: unknown command "export"; commands: add, list, show, search, transition, low-stock, report
  ✖ router dispatches CRUD, search and errors without sockets — NotFoundError: job not found: search
  ✖ router summary and validation error shapes — HttpError: no route for GET /reports/summary
$ cd tempdir && NODE_TEST_CONTEXT=child-v8 node --test
exit=0
(node:...) Warning: node:test run() is being called recursively within a test file. skipping running files.
```
The generated test template always expects CLI export, route /<collection>/search and /reports/summary, but gen-cli.mjs / gen-router.mjs only emit what the spec lists (our spec had commands add,list,show,search,transition,low-stock,report and 5 routes). app_spec compact authoring adds/normalizes what the template needs; expand_app_spec with a raw full JSON spec does not.

### 8.4 MISROUTE — /browser is captured by /bro
```
$ /browser
  Saved. Bro is tried first from the next restart.\n    # literal backslash-n, and cfg.broBaseUrl="wser"
```
Cause: bin/termux-code.mjs:16241 checks if (input.startsWith('/bro')) before the /browser handler at line 17451. /bro, /bro-code, /bro off messages also contain literal \n in source strings instead of newlines.

### 8.5 UNKNOWN COMMAND — documented /stop at idle and /tasks mid-task
```
$ /stop                # idle
  Unknown command. /help for the list.
$ /tasks               # while a task was running
  Unknown command. /help for the list.
```
 /stop works mid-task ([interrupt] stopping this turn; session kept.); /tasks works idle. Both are listed in HELP and HELP_GROUPS.

### 8.6 IMPORT CRASH — lib/frontier.mjs direct import
```
$ node --input-type=module -e "await import('./lib/frontier.mjs')"
file:///.../lib/tools.mjs:426
export const TOOL_SCHEMA = applyToolDocs([...CORE_TOOL_SCHEMA, ...FRONTIER_SCHEMA, SESSION_COMMAND_TOOL]);
                                                                  ^
ReferenceError: Cannot access 'FRONTIER_SCHEMA' before initialization
```

### 8.7 SLOW / TIMEOUT — live provider latency
```
$ timeout 150 node bin/termux-code.mjs -p "Remember the word mango. Reply with just OK." --session sweepsess --max-turns 1 --no-update-check
exit=124 (150 s), stdout empty, stderr: "Step 1/1 ... Working on it... Continuing on it..."
$ node bin/termux-code.mjs --resume sweepsess -p "What word did I ask you to remember?..." --json
exit=0, 115 s, answer "mango" (session was saved).
```
No product test file hung; the slowest test file was tests/horde.test.mjs at 139.36 s (>60 s flag, mocked fetch with real timers). /split together child stayed waiting for handoff; no deadlock observed in the main session.

### 8.8 ERROR MESSAGE — /mcp add foo not-a-url
```
$ /mcp add foo not-a-url
The request failed. Next: retry once; if it repeats, resume from the checkpoint on another route (/model switches brains). Check /verbose or .termux-code/logs for technical detail.
```
No crash (session continued), but an invalid URL should be a plain validation message.

## 9. Top problems ranked

1. **/vault show <name> crashes the interactive process** (TypeError: vault(...).kindOf is not a function, exit 1, generic "request failed" shown). It loses the live session; any caller of handleSecretAsk is exposed too. (bin/termux-code.mjs handleSecretCommand/handleSecretAsk; lib/secrets-vault.mjs method name mismatch.)
2. **Leaked NODE_TEST_CONTEXT=child-v8 makes tests/app-gen.test.mjs falsely pass while generated apps fail their own tests.** runTool-generated compact app passes 19/19, but full-spec expand_app_spec/generateToDisk app fails 3/19 (missing export command, /jobs/search route shadowing, missing /reports/summary route). The repo test's execFile node --test inherits the test-runner env and Node skips the nested run with exit 0.
3. **Headless run emits result {subtype:"success", is_error:false, ok:true} with answer:"" while the assistant delta has "ok", and exits 1.** Automation reading ok/is_error or answer gets the wrong result.
4. **/browser is handled by /bro prefix check**, sets broBaseUrl="wser", and prints literal \n; the real browser diagnostic never runs. Same literal \n in /bro, /bro-code, /bro off messages.
5. **/stop at idle and /tasks mid-task say Unknown command. /help for the list.** although both are listed in HELP and work in the other state.
6. **lib/frontier.mjs cannot be imported directly** (ReferenceError: FRONTIER_SCHEMA before initialization via circular import with lib/tools.mjs); the CLI only works because it imports tools.mjs first.
7. **One-shot --session ... -p hit the 150 s timeout (exit 124) before answering**, while a resumed run took 115 s. Keyless Inferway/Horde latency can exceed typical one-shot/timeout settings; no answer was produced in 150 s.
8. **/mcp add with a bad URL shows the generic request-failed message** instead of a validation line; diagnostics also report model/provider = inferway while routesUsed/lastResponseRoute = horde in --json output.
9. **/split together second live model (qwen3.8-27b-uncensored) started but stayed waiting for a handoff note** until closed; two-model tiny job did not complete a second-model turn in ~20 s.

## 10. Changes made

Only this report file was written. No product file was modified. Tests/CLI/modules ran from temp copies with temp HOME and temp workspace; the repo's own benchmarks/pentest-report.md and session files were not touched.
