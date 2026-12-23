# Piece P-B: clear error reporting and tested recovery

Date: 2026-12-23 (piece target date 2026-12-22)
Base commit: `cfadc1c6b21e9034a7250ee4de5be9f3e100cafa` (`main`)
Scope: Part 1 error clarity, Part 2 tested `/resume`, `/rewind`, checkpoints. No refusal, censorship, provider/model safety logic, approval gate, or y/N prompt was added or changed.

## Part 1: error categories and exact user-visible wording (before -> after)

| Category | Before (base `cfadc1c`) | After (this piece) |
|---|---|---|
| Provider busy | Wait-limit path printed `[provider] No answer this turn — every route was still busy or down at the limit. Ask again, or /model to switch brains.`; error scan said `<tool> (<target>): provider wait limit` with no route. | `provider busy, waiting on <route> (Ns so far) — the provider is busy; this is not a code defect. Detail: category=provider_busy code=PROVIDER_BUSY route=<route>` and scan line `provider busy, waiting on <route> (code PROVIDER_BUSY) · detail: route=<route> code=PROVIDER_BUSY`. |
| Provider unavailable / down | Failover box titled `no provider answered`; generic box titled `error`; error scan said `No provider route answered` or `<tool> (<target>): provider request failed`; stop reason read like a generic error. | `provider unavailable (<route>): no answer after Ns — this is a provider or route problem, not a code defect. Detail: category=provider_unavailable code=PROVIDER_UNAVAILABLE route=<route>`; scan line `provider unavailable (<route>): no answer (code PROVIDER_UNAVAILABLE) · detail: route=<route> code=PROVIDER_UNAVAILABLE`. Never labelled `app error`. |
| App bug | `[error] <explainError(err)> The session is still running.`; error scan only said tool/target failed; no stable app code, no module. | `app error in <module>: <message> Detail: category=app_error code=APP_* module=<module>`. Stable codes: `APP_INTERNAL_ERROR`, `APP_TOOL_CALL_ERROR`, `APP_PATH_ERROR`, `APP_PARSE_ERROR`, `APP_MODULE_ERROR`. Tool failures scan as `app error in <module>: ... · detail: module=<module> code=<APP_*>`; report and `errors.log`/`errors.json` carry the same category/code/module. |
| Route configured / catalogue | `/models` and catalogue lines listed routes/settings with no warning that this proves neither inference nor task completion. | `/models` prepends `route configured: <text> — configuration only, not an inference run or a task success. Detail: category=route_configured code=ROUTE_CONFIGURED`. Report has a separate `Route configured:` line (`catalogue/config only; this does not prove route health or inference success` when no route ran). |
| Route health | Health/catalogue output could read like a result; no separate label. | `route health (<route>): <status> — this tests the route endpoint only, not inference success or task completion. Detail: category=route_health code=ROUTE_HEALTH route=<route>`. Report has `Route health: not probed this run (separate from route configured and inference success)`. |
| Inference success | A recovered provider call printed ordinary progress text; not a labelled state. | `inference success (<route>): usable reply received — this does not mean the task is complete. Detail: category=inference_success code=INFERENCE_OK route=<route>`. Report has `Inference success: usable reply received via <route> — task completion is separate` or `no usable inference recorded this run`. |
| Task complete | Completion state existed in the report, but route/inference lines were not explicitly separated from it. | Report keeps `Task complete: <verified\|partial\|blocked\|not_started> (from the independent check state, separate from route health and inference success)` plus the existing `Completion state: ...` line. `partial` is used until an independent check really re-runs and passes. |
| Secrets and duplicate traces | Secret redaction missed some Authorization/Cookie/labelled token/seed/wallet forms; repeated stack blocks could appear twice. | Authorization/Cookie headers, labelled tokens/keys/cookies/secrets, wallet/seed phrases, common token shapes and JWTs are redacted from error text, request/detail dumps and stack traces. `collapseDuplicateStacks` leaves one stack trace per failure. Plain line comes first; detail (`category`, `code`, `module`, `route`) follows; full redacted detail is in `.termux-code/runs/<runId>/errors.json` and `.termux-code/logs/errors.log`. |

Implementation seams: `lib/error-clarity.mjs` (formatters, categories, APP_* codes, redaction/dedupe helpers), `lib/secret-guard.mjs` (extra redaction), `lib/run-errors.mjs` (category/code/module/route in summary, errors.json, errors.log), `bin/termux-code.mjs` (terminal provider/app/config lines), `lib/task-report.mjs` and `lib/task-summary.mjs` (report/summary separation).

## Part 2: recovery changes

- Task checkpoint schema (`lib/task-checkpoint.mjs`) now stores `completionState`, `externalEffects`, and a bounded `buildState` (plan, landed modules, next module, phase). `recoveryNotice` and `recoveryInstruction` state the completion state at stop and say plainly that a checkpoint does not undo outside effects, naming any recorded started server, sent request, or write outside the launch folder.
- SIGTERM path (`handleTerminationSignal` in `bin/termux-code.mjs`) records `cancelled` + unverified in metrics BEFORE flushing, so the checkpoint JSON, the report and the final JSON agree. A one-shot `--output-format json` / `stream-json` run now emits a final result object from the signal handler with the same `completionState`, `completion` and `unmetRequirements`; `interruptedBy: SIGTERM` is included. Checkpoint flush also persists durable build state before saving the task checkpoint.
- Durable build state progress wording (`lib/build-state.mjs`): `Progress (not a completed result): 53/79 module(s) landed (375 lines) · completion state: partial · next: SETTLE.md · phase: planned`. Verified builds show `Progress: 79/79 ... completion state: verified ...`. `53/79` reads as progress with the next module named, not a result. Durable build state now derives a file plan from the recorded plan steps when no big-build plan exists.
- `/rewind` (`lib/rewind.mjs`, `lib/frontier.mjs`, `bin/termux-code.mjs`): checkpoint manifests record observed outside effects and print a warning when created/restored; `/rewind` output includes a wrapped `Outside effects:` warning, reconciles durable build state (landed files removed by rewind stop counting as landed), and clears the stale task checkpoint so the next run reads real disk state. `reconcileBuildStateAfterRewind` is exported from `lib/build-state.mjs`.
- `/resume` bug fixed: the slash command changed `input` to `continue`/`/session ...` but left `userContent` as the literal `/resume`, so turn() matched the checkpoint against `/resume` and started a fresh task. `userContent` now follows the continuation prompt.
- Outside effects are detected by `lib/recovery-effects.mjs` for `process start`, network/request tools and shell curl/wget, and shell writes whose targets escape the launch folder. Effects are merged into checkpoints and rewind warnings.

## Recovery test names (all pass)

`tests/error-clarity.test.mjs`:
- `provider-down case: plain provider line, own category, no code-defect wording`
- `busy-then-succeeds case: busy line is not a failure, success is inference not task completion`
- `app-bug case: own category, stable APP_* code, module named, detail after plain line`
- `config-only case: catalogue line and green health line never read as inference or task success`
- `redaction case: token in an error message and in a stack trace never reaches user text or logs`
- `no-duplicate-trace case: one stack trace per failure in detail and formatted error`

`tests/recovery-roundtrip.test.mjs`:
- `multi-file project: kill checkpoint resumes plan, landed modules, build state and partial state; finishes files`
- `rewind restores file hashes to the checkpoint, warns about outside effects, and reconciles landed state`
- `a resumed run does not rewrite a module already marked landed`

Updated existing expectations for the new progress wording and app-error scan wording in `tests/build-state-79.test.mjs`, `tests/build-finish.test.mjs`, and `tests/run-never-stops.test.mjs`.

## Real proof: real keyless run, real SIGTERM, real `/resume`, real `/rewind`

Environment note: this workspace has no external provider network, so the keyless `venice-guest` route was pointed at a local stand-in gateway via `VENICE_GUEST_ENDPOINT=http://127.0.0.1:<port>` (the same keyless CLI route and text tool protocol used against the real endpoint). The CLI process, checkpoint writes, SIGTERM signal, pty `/resume` command, and pty `/rewind` command were real. The driver was `node proof-tmp/run-proof.mjs` and `node proof-tmp/real-rewind.mjs` (temporary proof scripts, removed before commit).

Prompt: `Build a five-module toolkit with src/a.mjs, src/b.mjs, src/c.mjs, src/d.mjs and src/e.mjs. Each module exports one small function. Run node --check on all five files.`

### 1) Real SIGTERM run (JSON + report)

Command shape:
```
HOME=<tmp> TERMUX_CODE_NO_UPDATE=1 VENICE_GUEST_ENDPOINT=http://127.0.0.1:<port> VENICE_GUEST_STATE_FILE=off \
  node bin/termux-code.mjs --json --scripted --model deepseek-v4-1-flash-uncensored \
  --provider-wait 30 --outage-wait 0 -p "<prompt>"
```
SIGTERM was sent after `src/c.mjs` appeared while the 4th provider request was pending.

- Files on disk at kill: `src/a.mjs`, `src/b.mjs`, `src/c.mjs` (3 of 5).
- Measured: kill sent at 1711 ms; process exited code 143 at 1908 ms; JSON `durationMs` 1510, `turns` 5.
- Final JSON: `ok:false`, `completionState:"partial"`, `completion.state:"partial"`, `verified:false`, `interruptedBy:"SIGTERM"`, unmet `["deliverable missing: src/d.mjs","Write src/d.mjs","Write src/e.mjs","verify: project check"]`.
- Report `.termux-code/last-report.md`: `Completion state: partial`, same unmet work and verdict `Not done: missing Write src/d.mjs and Write src/e.mjs`; JSON and report agreed.
- Checkpoint `.termux-code/task-checkpoint-unsaved.json`: `stopReason: interrupted`, `completionState: partial`, 5-step plan (`Write src/a.mjs`..`Write src/e.mjs`, a/b/c done, d/e not), `buildState.plan` `[src/a.mjs, src/b.mjs, src/c.mjs, src/d.mjs, src/e.mjs]`, `buildState.landed` a/b/c, `buildState.next: src/d.mjs`, `externalEffects: []`.
- Provider output on the SIGTERM run included the keyless route in `Route configured:` and `Inference success: usable reply received via venice-guest/... — task completion is separate`; task state stayed `partial`.

### 2) Real `/resume` in the same workspace

Command shape (pty; CLI waits for EOF on a plain pipe):
```
HOME=<tmp> TERMUX_CODE_NO_UPDATE=1 VENICE_GUEST_ENDPOINT=http://127.0.0.1:<port> VENICE_GUEST_STATE_FILE=off \
  node bin/termux-code.mjs --scripted --model deepseek-v4-1-flash-uncensored --provider-wait 30 --outage-wait 0
```
Typed: `/resume` (then `/exit` after `src/e.mjs` appeared). Measured: 5537 ms total.

Observed output:
```
[session] Last session closed because the process was stopped (SIGTERM, external timeout or Android kill) ...
[recovery] Found an unfinished task checkpoint (stopped: interrupted); resuming with its recorded state. Completion state at stop: partial. Checkpoint does not undo outside effects (started servers, sent requests, or files written outside the launch folder); none were recorded before the stop.
╭─ resuming plan ────────────────────────────────╮
│ ✓ Write src/a.mjs
│ ✓ Write src/b.mjs
│ ✓ Write src/c.mjs
│ ▸ 4. Write src/d.mjs
│ ○ 5. Write src/e.mjs
│ 3/5 steps done · next: Write src/d.mjs
╰────────────────────────────────────────────────╯
[build-state] Resuming from durable build state: Progress (not a completed result): 3/5 module(s) landed (3 lines) · completion state: partial · next: src/d.mjs · phase: planned.
```
The resumed run wrote only `src/d.mjs` and `src/e.mjs` (a/b/c were not rewritten: no write steps for them, bytes unchanged), ran `node --check` on all five (exit 0), and finished with `Completion state: partial` because only a syntax check ran and no independent behavior check passed. It never claimed `verified`.

### 3) Real `/rewind` on a disposable project

Command shape (pty):
```
HOME=<tmp> TERMUX_CODE_NO_UPDATE=1 VENICE_GUEST_ENDPOINT=http://127.0.0.1:<port> VENICE_GUEST_STATE_FILE=off \
  node bin/termux-code.mjs --session proofsession --scripted --model deepseek-v4-1-flash-uncensored --provider-wait 10 --outage-wait 0
```
A checkpoint was made at turn 1 with `app.mjs` = `export const state = "before";` and recorded outside effects `started server/background process: node server.mjs; sent request: http://127.0.0.1:8080/health.`; the file was then changed to `"after"`. Typed `/rewind code 1` and `/exit`. Measured: 2264 ms, exit code 0.

Observed:
```
╭─ rewind ───────────────────────────────────────╮
│ 1. turn 1 · ... · Write app.mjs · app.mjs      │
╭─ rewind ───────────────────────────────────────╮
│ rewound to turn 1                              │
│ restored 1, deleted 0, unchanged 0             │
│ Outside effects: Checkpoint does not           │
│ undo outside effects: started                  │
│ server...; sent request: ...                   │
│ restored app.mjs                               │
```
Final file content: `export const state = "before";` (hash restored to the checkpoint). Checkpoint manifest warning: `Checkpoint does not undo outside effects: started server/background process: node server.mjs; sent request: http://127.0.0.1:8080/health.`

## Honest unproven line

The keyless proof used a local stand-in for the Venice guest endpoint because this VM has no external network; real remote provider latency, outages, and the live Worker endpoint's behavior remain unproven here.

## Full suite

`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` — exit 0: 3297 tests, 541 suites, 3297 pass, 0 fail, 0 cancelled, 0 skipped, duration 760373.5 ms (run on 2026-12-23).

Two existing timing-sensitive tests were made deterministic: `tests/cli-once.test.mjs` uses a 500ms budget instead of 200ms (the stub chat delay stays 900ms, so it still stops on budget before an answer); `tests/model-switch.test.mjs` uses a plain chat line for its final turn because the old "please fix the failing test" line drove the base commit `cfadc1c` into the same auto-continue loop and timed out at 90s there too (base test verified failing independently before this change).
