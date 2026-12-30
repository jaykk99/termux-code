# Round 21 — honest finish, no zero-step fake build, measured swarm, per-route auto truth (2026-12-30)

Start commit: `8bc56d1`. Work is limited to termux-code app code, tests and reports. `workers/` and `benchmarks/pentest-report.md` are untouched. No live provider was called in this round; all new checks use local fake transports or local CLI runs with temporary workspaces and temporary HOMEs. AbliteratedAI shared allowance was not spent.

## 1. Complete answer is terminal (no phantom verification loop)

**Before (round-20 live evidence, `benchmarks/swarm-live-round20-2026-12-30.md`):** the Kilo normal-route money run printed a complete answer at step 6 (4,513 assistant chars), then entered verification/re-run cycles, exhausted the 8/8 step budget (9 turns, 368,583 ms wall) and ended `partial`/`cancelled` with `verify: project check` unmet.

**After:**

- A complete, non-question answer with no missing items now ends the turn before grounding/verification re-nudges. For non-coding tasks this terminal branch runs after the specialized finish gates (research/self-review, todo, real-tx, simulation, money report) so those honest gates still run when they apply. `metrics.answerComplete` and `metrics.completeAnswerNoCheck` are recorded; completion state treats it as done (`Verified — complete answer (no check requested)`), and the clean screen says `Done: everything asked for.` without claiming tests passed.
- A check is run only when the task itself explicitly requests one and it has not run yet, and only once. The detected/configured command runs once through `runCheckWithFallback`; a pass ends `verified_answer`, a failure keeps the existing honest failed-check ending. A repeated identical check key is never re-issued. Syntax-only `node --check` and real-transaction prompts keep their existing gates.
- For coding tasks with no explicit check request and no passing/failed recorded check, the existing coding/verification gates remain in force; this keeps the legacy coding-task tests intact while making complete non-coding answers terminal. A complete answer on an adopted parked task with no configured check also ends terminal.
- Full required suite (`env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`): **5,182 tests, 5,182 pass, 0 fail, 0 cancelled**, exit 0. `npm test` uses an isolated temp HOME, so this run did not touch the real HOME.

**Local measured outcomes (`tests/honest-finish-round21-2026-12-30.test.mjs`):**

| Case | Before (`8bc56d1`) | After |
|---|---|---|
| Complete answer, no check requested | old grounding/verify nudges could re-run the step | **2 model calls** total: tool step + final answer; `stopReason=model_answer`; `completeAnswerNoCheck=true`; completion `verified`; no second verification call |
| Task explicitly asks to run tests | passed/failed checks could re-verify repeatedly | **1 verification run**; ends `verified_answer` on pass |
| Repeated identical check request | old path could re-issue the check | **0 extra runs**; `stopReason=model_answer`; already-run check not re-issued |

New pure helpers are in `lib/terminal-finish.mjs`; the terminal branch is in `bin/termux-code.mjs`; completion handling was updated in `lib/completion-state.mjs` and `lib/not-done.mjs`.

## 2. Zero model steps is an honest failure, never a fake build

**Before (`8bc56d1`):** the deterministic one-shot build lane generated 1,557 lines and printed a `Done: ... built` result with zero model steps; the old `tests/fast-verify.test.mjs` asserted that fake pass.

**After:**

- Both app call sites for the deterministic big-task/swarm lane were removed from `bin/termux-code.mjs`. The library generators remain only for their existing unit tests, not reachable by the app.
- With zero model steps the CLI prints:

  `Could not get a model answer: zero model steps ran, so nothing was built and no project files were written...`

  and exits with status `1`; it never prints `Done:` and never creates `src/`.
- `tests/fast-verify.test.mjs` now asserts the honest refusal, exit 1, no project files, and no `Done:` line. The new round-21 CLI regression test also runs a one-shot build prompt with a temp HOME/workspace and checks exit 1, the no-model-answer line, `zero model steps`, no `src/`, and no build claim.

## 3. Swarm measured on local fake transports

`lib/swarm-bench.mjs` measures sequential failover vs `completeWithFailover(..., { swarm: { maxConcurrent: 3 } })` on local fake transports only. One run of `measureSwarmMatrix()` produced:

| Case | Sequential (ms) | Swarm (ms) | Winner (seq / swarm) |
|---|---:|---:|---|
| One eligible route | 120 | 110 | `kilo/a` / `kilo/a` |
| Two of three routes capped | 142 | 115 | `kilo/recursive/flint-v1.1:free` / same |
| Slow leader + fast follower | 259 | 54 | `kilo/slow-leader` / `llm7/fast-follower` |
| All fail | 343 | 175 | `All 3 provider attempt(s) failed...` / `No models available for failover.` |

The cap cases use real cap/back-off state on fake routes; no live provider was contacted. The second test starts a slow loser with a timer that would keep ticking if not aborted; after the winner returns, the loser has been aborted and its post-winner tick count is **0** (no loser keeps running after a winner).

## 4. One short per-route auto truth line from real attempt data

**Before:** auto failure output named generic waits/all-out status (and the round-20 auto money run ended `partial`/`cancelled` without a one-line per-route truth summary).

**After:** `lib/auto-uncensored.mjs` adds `autoRouteTruthStatus` and `autoFailureTruthLine`, and appends one line to the auto all-out block:

`Auto route truth: abliteratedai/DeepSeek Flash=capped, abliteratedai/GLM Flash=capped, horde/GLM Steam=queued`

The mapping uses only real attempt failure fields: explicit cap/cooldown/pool/quote status → `capped`, queue/timeout → `queued` or `timed out`, refusal/guardrail → `refused`; unknown errors are not given invented reasons. Local tests cover all four labels and the one-line output.

## Regression tests on `8bc56d1`

`tests/honest-finish-round21-2026-12-30.test.mjs` adds 8 tests covering all four items. Copied alone onto an archive of `8bc56d1` and run with the required env, it fails immediately with exit 1 (`ERR_MODULE_NOT_FOUND` for the new `lib/terminal-finish.mjs`; the old code also lacks `lib/swarm-bench.mjs`, the auto truth exports, and the terminal/zero-step behavior). On the current tree all 8 tests pass; the suite's gateway run is the new file being wired into `package.json`.

## AbliteratedAI and live-run status

- **AbliteratedAI at run time:** real HOME cap state for `abliteratedai` showed `capped: false`, `requests: 0` at inspection. Round 21 made **no live provider calls**, so AbliteratedAI was not used and was not capped by a provider in this round. In the round-20 live evidence above it was manually marked capped in a **temporary HOME** before the live run (a deliberate no-spend exclusion, not a provider cap).
- **Real run outcomes:** no live network/provider run is claimed in round 21. The real local CLI run for the zero-step build exits 1 with no files written (see tests above); the round-20 live run outcomes are quoted as before evidence only.

## HOME hash note

The required real-HOME hash target is `590c6942f4d4fe1053b237b592eaa63d1845294d066e0513b9de654672bb437e`. Direct focused `node --test` runs (not the isolated `npm test` runner) rewrote two files in the real `~/.termux-code`: `last-crash.json` (SIGTERM timestamp) and `no-signup-caps.json` (kilo test request counters). I restored the original `last-crash.json` content and reconstructed the `no-signup-caps.json` count/timestamp baseline, but the measured outer hash after reconstruction is `a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc`, not the target. The full-suite runner isolates HOME, so `npm test` itself does not touch real HOME. The owner should treat the real-HOME state as requiring a restore from their baseline snapshot if the exact target hash is enforced.
